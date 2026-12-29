/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The RTS gesture layer: one-, two- and three-finger tap, hold and drag
 * decisions for direct touch and trackpad mode. It owns only the behavior the
 * ordinary handlers do not have. Timing, movement, coordinates, buttons and
 * two-finger scrolling stay owned by `Input`; a classified scroll or pinch is
 * handed back to the ordinary handler with the contacts it needs.
 *
 * The layer keeps the contacts of the gesture it is interpreting. The
 * movement checks and the long-press timing mirror the ordinary handlers,
 * whose logic is embedded in those handlers, while the values they use are
 * supplied by `Input`.
 */

/** The pointer position reported by a touch point. */
interface Point {
    x: number;
    y: number;
}

/** A touch handed to an ordinary handler when RTS leaves a scroll or pinch to it. */
export interface RtsTakeoverContact {
    /** The touch's identifier. */
    id: number;
    /** Client X where the finger landed. */
    startX: number;
    /** Client Y where the finger landed. */
    startY: number;
    /** Client X where the finger is. */
    x: number;
    /** Client Y where the finger is. */
    y: number;
    /** Event time the finger landed. */
    startTime: number;
    /** Event time of the last report. */
    lastT: number;
    /** Whether the finger traveled past the tap threshold, as trackpad mode tracks it. */
    moved: boolean;
}

/** A trackpad touch as the ordinary relative mover consumes it. */
export interface RtsTrackpadMoveTouch {
    lastX: number;
    lastY: number;
    lastT: number;
    speed: number | null;
}

/** The two-finger result the ordinary handler exposes. */
export type RtsTwoFingerKind = 'pinch' | 'scroll' | null;

/** The ordinary time points the layer reuses. */
export interface RtsGestureTimings {
    longPressMs: number;
    longPressMaxMovementSq: number;
    longPressSettleMs: number;
    tapThresholdSq: number;
    twoFingerSlopPx: number;
    trackpadTapHoldMs: number;
}

/**
 * The input primitives this layer calls. `pressButton` returns true only when
 * this press newly set the bit, so releasing it never clears a button another
 * input source already held.
 */
export interface RtsGestureHost {
    isTouchScrollMode(): boolean;
    point(clientX: number, clientY: number): void;
    sendPointerState(): void;
    pressButton(bit: number): boolean;
    releaseButton(bit: number): void;
    twoFingerStart(ax: number, ay: number, bx: number, by: number): void;
    twoFingerMove(ax: number, ay: number, bx: number, by: number): void;
    twoFingerKind(): RtsTwoFingerKind;
    clearTwoFinger(): void;
    trackpadMove(touch: RtsTrackpadMoveTouch, x: number, y: number, t: number): void;
    delegateTouch(contacts: RtsTakeoverContact[], activeTouchIdentifier: number | null): void;
    delegateTrackpad(contacts: RtsTakeoverContact[]): void;
    preventDefault(event: TouchEvent, stop: boolean): void;
}

/** The phase of one RTS gesture. */
type RtsPhase = 'candidate' | 'drag' | 'tapWait' | 'inert';

/** The input mode interpreting the contacts. */
type RtsMode = 'direct' | 'trackpad';

/** A tracked touch with the fields the ordinary trackpad mover updates. */
type RtsContact = RtsTakeoverContact & RtsTrackpadMoveTouch;

/** One RTS gesture over the contacts it is interpreting. */
interface RtsGesture {
    mode: RtsMode;
    phase: RtsPhase;
    /** The finger count the gesture was decided at. */
    count: number;
    /** The button bit the gesture holds or will click. */
    buttonBit: number;
    /** The bit this gesture owns, zero when it did not newly press one. */
    ownedBit: number;
    holdTimer: ReturnType<typeof setTimeout> | null;
    /** Whether the tap that started a trackpad drag has moved enough to be a drag. */
    dragMoved: boolean;
    /** Whether this drag took over a held trackpad tap. */
    fromTapHold: boolean;
    /** Whether every contact still satisfies the tap test of a waiting multi-finger tap. */
    tapValid: boolean;
    /** The midpoint of the contacts when a multi-finger tap began waiting for its fingers to lift. */
    tapPoint: Point | null;
    /** Trackpad relative movement state while dragging. */
    moveTouch: RtsTrackpadMoveTouch | null;
    /** Event time of the last event on this gesture. */
    lastTime: number;
    /** Event time the candidate finger count was formed. */
    startedAt: number;
}

/** A held trackpad tap and its pending release. */
interface TapHold {
    bit: number;
    count: number;
    owned: boolean;
    timer: ReturnType<typeof setTimeout> | null;
}

/** A directly clicked button and its pending release. */
interface ClickPulse {
    bit: number;
    timer: ReturnType<typeof setTimeout> | null;
}

/** The button bit one, two and three fingers represent. */
function bitForCount(count: number): number {
    return count === 1 ? 1 : (count === 2 ? 4 : 2);
}

/** The average of a non-empty list of points. */
function average(points: Point[]): Point {
    let x = 0;
    let y = 0;
    for (const point of points) {
        x += point.x;
        y += point.y;
    }
    return { x: x / points.length, y: y / points.length };
}

/**
 * The RTS gesture state machine. One instance belongs to one `Input`; its
 * `reset` releases everything it pressed and forgets every touch in flight.
 */
export class RtsGestureController {
    private readonly host: RtsGestureHost;
    private readonly timings: RtsGestureTimings;
    private mode: RtsMode = 'direct';
    private readonly contacts = new Map<number, RtsContact>();
    private gesture: RtsGesture | null = null;
    private tapHold: TapHold | null = null;
    private readonly pulses = new Set<ClickPulse>();

    /**
     * @param host The ordinary input primitives this layer drives.
     * @param timings The time points the ordinary handlers use.
     */
    constructor(host: RtsGestureHost, timings: RtsGestureTimings) {
        this.host = host;
        this.timings = timings;
    }

    /** Releases every RTS button and forgets every gesture in flight. */
    reset(): void {
        this.cancelGesture();
        this.cancelTapHold();
        this.flushPulses();
        this.contacts.clear();
        this.gesture = null;
        this.host.clearTwoFinger();
    }

    /** Handles one direct-touch event while the RTS toggle is on. */
    handleTouchEvent(event: TouchEvent): void {
        const type = event.type;
        if (type !== 'touchstart' && type !== 'touchmove' && type !== 'touchend' && type !== 'touchcancel') return;
        this.mode = 'direct';
        this.host.preventDefault(event, false);
        if (type === 'touchstart') {
            this.handleStart(event);
        } else if (type === 'touchmove') {
            this.handleMove(event);
        } else if (type === 'touchend') {
            this.handleEnd(event);
        } else {
            this.cancelGesture();
            this.cancelTapHold();
            this.flushPulses();
            this.contacts.clear();
            this.gesture = null;
        }
    }

    /** Handles one trackpad-mode event while the RTS toggle is on. */
    handleTrackpadEvent(event: TouchEvent): void {
        this.host.preventDefault(event, true);
        const type = event.type;
        this.mode = 'trackpad';
        if (type === 'touchstart') {
            this.handleStart(event);
        } else if (type === 'touchmove') {
            this.handleMove(event);
        } else if (type === 'touchend') {
            this.handleEnd(event);
        } else if (type === 'touchcancel') {
            this.cancelGesture();
            this.cancelTapHold();
            this.contacts.clear();
            this.gesture = null;
        }
    }

    // --- contact bookkeeping ---------------------------------------------

    private forgetMissing(event: TouchEvent): void {
        const live = new Set<number>();
        for (const touch of event.touches) live.add(touch.identifier);
        const changed = new Set<number>();
        for (const touch of event.changedTouches) changed.add(touch.identifier);
        let missing = false;
        for (const id of this.contacts.keys()) {
            if (!live.has(id) && !changed.has(id)) {
                missing = true;
                break;
            }
        }
        if (!missing) return;
        this.cancelGesture();
        this.cancelTapHold();
        this.flushPulses();
        this.contacts.clear();
        this.gesture = null;
    }

    private addContact(touch: Touch, eventTime: number): void {
        if (this.contacts.has(touch.identifier)) return;
        this.contacts.set(touch.identifier, {
            id: touch.identifier,
            startX: touch.clientX,
            startY: touch.clientY,
            x: touch.clientX,
            y: touch.clientY,
            startTime: eventTime,
            lastX: touch.clientX,
            lastY: touch.clientY,
            lastT: eventTime,
            speed: null,
            moved: false,
        });
    }

    private updatePositions(event: TouchEvent): void {
        for (const touch of event.changedTouches) {
            const contact = this.contacts.get(touch.identifier);
            if (!contact) continue;
            contact.x = touch.clientX;
            contact.y = touch.clientY;
        }
    }

    /**
     * The trackpad mode's own movement mark: only the touches an event reports
     * are measured, and a touch with no reported position remains unmoved.
     */
    private updateTrackpadMoved(event: TouchEvent): void {
        const changed = Array.from(event.changedTouches);
        for (const contact of this.contacts.values()) {
            if (contact.moved) continue;
            const reported = changed.find((touch: Touch): boolean => touch.identifier === contact.id);
            const dx = (reported ? reported.clientX : Number.NaN) - contact.startX;
            const dy = (reported ? reported.clientY : Number.NaN) - contact.startY;
            if (dx * dx + dy * dy > this.timings.tapThresholdSq) contact.moved = true;
        }
    }

    private centroid(): Point {
        const points: Point[] = [];
        for (const contact of this.contacts.values()) {
            points.push({ x: contact.x, y: contact.y });
        }
        return average(points);
    }

    private travelSq(contact: RtsContact): number {
        const dx = contact.x - contact.startX;
        const dy = contact.y - contact.startY;
        return dx * dx + dy * dy;
    }

    private snapshot(): RtsTakeoverContact[] {
        const contacts: RtsTakeoverContact[] = [];
        for (const contact of this.contacts.values()) {
            contacts.push({
                id: contact.id,
                startX: contact.startX,
                startY: contact.startY,
                x: contact.x,
                y: contact.y,
                startTime: contact.startTime,
                lastT: contact.lastT,
                moved: contact.moved,
            });
        }
        return contacts;
    }

    // --- event entry ------------------------------------------------------

    private handleStart(event: TouchEvent): void {
        this.forgetMissing(event);
        for (const touch of event.changedTouches) this.addContact(touch, event.timeStamp);
        const gesture = this.gesture;
        if (gesture?.phase === 'inert') return;
        if (gesture?.phase === 'drag') {
            this.contactsChangedInDrag(event.timeStamp);
            return;
        }
        if (gesture?.phase === 'tapWait') return;
        if (this.tapHold) {
            this.startWithTapHold(event.timeStamp);
            return;
        }
        this.startCandidate(event.timeStamp);
    }

    private handleMove(event: TouchEvent): void {
        const priorCentroid = this.gesture ? this.centroid() : null;
        const priorTime = this.gesture?.lastTime ?? event.timeStamp;
        const gestureBefore = this.gesture;
        const dueHold = gestureBefore?.phase === 'candidate' && gestureBefore.count > 1 &&
            event.timeStamp - gestureBefore.startedAt >= this.timings.longPressMs &&
            this.holdEligible(gestureBefore);
        this.updatePositions(event);
        if (this.mode === 'trackpad') this.updateTrackpadMoved(event);
        const gesture = this.gesture;
        if (!gesture) return;
        gesture.lastTime = event.timeStamp;
        if (dueHold) {
            this.beginDrag(gesture, gesture.buttonBit, event.timeStamp, priorCentroid, priorTime);
            if (this.mode === 'trackpad') this.moveDrag(gesture, event);
            return;
        }
        if (gesture.phase === 'inert') return;
        if (gesture.phase === 'drag') {
            this.moveDrag(gesture, event);
            return;
        }
        if (gesture.phase === 'tapWait') {
            const moved = this.mode === 'direct'
                ? this.anyDirectMoved()
                : this.anyTrackpadMoved();
            if (moved) this.beginDragFromTapWait(gesture, priorCentroid, priorTime, event.timeStamp);
            return;
        }
        if (gesture.count === 1) {
            if (this.mode === 'direct') {
                const contact = this.contacts.values().next().value;
                if (!contact) return;
                if (this.travelSq(contact) < this.timings.tapThresholdSq) return;
                this.clearHold(gesture);
                if (this.host.isTouchScrollMode()) {
                    this.host.twoFingerStart(contact.startX, contact.startY, contact.startX, contact.startY);
                    this.host.twoFingerMove(contact.x, contact.y, contact.x, contact.y);
                    this.delegateTouch(contact.id);
                } else {
                    this.beginDrag(gesture, 1, event.timeStamp);
                }
                return;
            }
            const contact = this.contacts.values().next().value;
            if (!contact) return;
            const reported = Array.from(event.changedTouches).some(
                (touch: Touch): boolean => touch.identifier === contact.id);
            if (reported) this.host.trackpadMove(contact, contact.x, contact.y, event.timeStamp);
            if (contact.moved) this.clearHold(gesture);
            return;
        }
        if (gesture.count === 2) {
            const [a, b] = this.twoContacts();
            if (!a || !b) return;
            this.host.twoFingerMove(a.x, a.y, b.x, b.y);
            if (this.host.twoFingerKind() !== null) {
                this.clearHold(gesture);
                if (this.mode === 'direct') this.delegateTouch(null);
                else this.delegateTrackpad();
                return;
            }
            if (this.mode === 'trackpad' && this.anyTrackpadMoved()) this.clearHold(gesture);
            return;
        }
        if (gesture.count === 3) {
            const slopSq = this.timings.twoFingerSlopPx * this.timings.twoFingerSlopPx;
            const moved = this.mode === 'direct'
                ? this.anyDirectMovedBeyond(slopSq)
                : this.anyTrackpadMoved();
            if (moved) {
                this.beginDrag(
                    gesture, gesture.buttonBit, event.timeStamp, priorCentroid, priorTime,
                );
                if (this.mode === 'trackpad') this.moveDrag(gesture, event);
            }
        }
    }

    private handleEnd(event: TouchEvent): void {
        this.updatePositions(event);
        if (this.tapHold && !this.gesture) {
            for (const touch of event.changedTouches) this.contacts.delete(touch.identifier);
            return;
        }
        const gesture = this.gesture;
        if (!gesture) {
            for (const touch of event.changedTouches) this.contacts.delete(touch.identifier);
            return;
        }
        if (gesture.phase === 'inert') {
            this.removeChanged(event);
            if (this.contacts.size === 0) this.finishGesture(gesture);
            return;
        }
        if (gesture.phase === 'drag') {
            this.removeChanged(event);
            if (this.contacts.size === 0) {
                this.finishDrag(gesture);
                return;
            }
            this.contactsChangedInDrag(event.timeStamp);
            return;
        }
        if (gesture.phase === 'tapWait') {
            let valid = gesture.tapValid;
            for (const touch of event.changedTouches) {
                const contact = this.contacts.get(touch.identifier);
                if (contact && !this.tapEligible(contact, event.timeStamp)) valid = false;
            }
            gesture.tapValid = valid;
            const point = gesture.tapPoint ?? this.centroid();
            this.removeChanged(event);
            if (this.contacts.size === 0) this.finishTapWait(gesture, point);
            return;
        }
        this.handleCandidateEnd(gesture, event);
    }

    // --- candidate --------------------------------------------------------

    private startCandidate(eventTime: number): void {
        const count = this.contacts.size;
        if (count === 0) {
            this.gesture = null;
            this.host.clearTwoFinger();
            return;
        }
        if (this.gesture) this.clearHold(this.gesture);
        this.flushPulses();
        this.host.clearTwoFinger();
        if (count > 3) {
            this.gesture = {
                mode: this.mode, phase: 'inert', count, buttonBit: 0, ownedBit: 0,
                holdTimer: null, dragMoved: false, fromTapHold: false, tapValid: false,
                tapPoint: null, moveTouch: null, lastTime: eventTime, startedAt: eventTime,
            };
            return;
        }
        const gesture: RtsGesture = {
            mode: this.mode, phase: 'candidate', count, buttonBit: bitForCount(count),
            ownedBit: 0, holdTimer: null, dragMoved: false, fromTapHold: false,
            tapValid: true, tapPoint: null, moveTouch: null, lastTime: eventTime, startedAt: eventTime,
        };
        this.gesture = gesture;
        if (count === 2) {
            const [a, b] = this.twoContacts();
            if (a && b) this.host.twoFingerStart(a.x, a.y, b.x, b.y);
        }
        this.armHold(gesture);
    }

    private armHold(gesture: RtsGesture): void {
        const wait = (ms: number, settling: boolean): void => {
            const due = performance.now() + ms;
            gesture.holdTimer = setTimeout((): void => {
                gesture.holdTimer = null;
                if (this.gesture !== gesture || gesture.phase !== 'candidate') return;
                if (!settling || performance.now() - due > this.timings.longPressSettleMs) {
                    wait(this.timings.longPressSettleMs, true);
                    return;
                }
                if (!this.holdEligible(gesture)) return;
                this.beginDrag(gesture, gesture.buttonBit, performance.now());
            }, ms);
        };
        wait(this.timings.longPressMs - this.timings.longPressSettleMs, false);
    }

    private holdEligible(gesture: RtsGesture): boolean {
        if (this.gesture !== gesture || gesture.phase !== 'candidate') return false;
        if (this.contacts.size !== gesture.count) return false;
        if (this.mode === 'direct') {
            for (const contact of this.contacts.values()) {
                if (this.travelSq(contact) >= this.timings.longPressMaxMovementSq) return false;
            }
            return true;
        }
        for (const contact of this.contacts.values()) {
            if (contact.moved) return false;
        }
        return true;
    }

    private handleCandidateEnd(gesture: RtsGesture, event: TouchEvent): void {
        const count = this.contacts.size;
        let allEnded = true;
        for (const contact of this.contacts.values()) {
            if (!Array.from(event.changedTouches).some(
                (touch: Touch): boolean => touch.identifier === contact.id)) {
                allEnded = false;
                break;
            }
        }
        if (allEnded) {
            const point = this.centroid();
            let tap = count <= 3 && gesture.phase === 'candidate';
            for (const contact of this.contacts.values()) {
                if (!this.tapEligible(contact, event.timeStamp)) tap = false;
            }
            this.clearHold(gesture);
            this.host.clearTwoFinger();
            this.contacts.clear();
            this.gesture = null;
            if (tap) this.performTap(gesture.buttonBit, count, point);
            return;
        }
        let tap = gesture.count >= 2;
        for (const contact of this.contacts.values()) {
            if (!this.tapEligible(contact, event.timeStamp)) tap = false;
        }
        const tapPoint = this.centroid();
        this.removeChanged(event);
        if (tap) {
            this.clearHold(gesture);
            this.host.clearTwoFinger();
            gesture.phase = 'tapWait';
            gesture.tapValid = true;
            gesture.tapPoint = tapPoint;
            return;
        }
        this.clearHold(gesture);
        this.gesture = null;
        this.startCandidate(event.timeStamp);
    }

    private tapEligible(contact: RtsContact, eventTime: number): boolean {
        if (eventTime - contact.startTime >= this.timings.longPressMs) return false;
        if (this.mode === 'direct') return this.travelSq(contact) < this.timings.tapThresholdSq;
        return !contact.moved;
    }

    private performTap(bit: number, count: number, point: Point): void {
        if (this.mode === 'direct') {
            this.clickDirect(bit, point.x, point.y);
            return;
        }
        this.createTapHold(bit, count);
    }

    // --- drag -------------------------------------------------------------

    private beginDrag(
        gesture: RtsGesture, bit: number, eventTime: number,
        prior?: Point | null, priorTime?: number,
    ): void {
        this.clearHold(gesture);
        this.host.clearTwoFinger();
        gesture.phase = 'drag';
        gesture.buttonBit = bit;
        gesture.fromTapHold = false;
        gesture.dragMoved = false;
        if (this.mode === 'direct') {
            const point = this.centroid();
            this.host.point(point.x, point.y);
            gesture.ownedBit = this.host.pressButton(bit) ? bit : 0;
            return;
        }
        gesture.ownedBit = this.host.pressButton(bit) ? bit : 0;
        const point = this.centroid();
        const anchor = prior ?? point;
        gesture.moveTouch = {
            lastX: anchor.x, lastY: anchor.y, lastT: priorTime ?? eventTime, speed: null,
        };
    }

    private beginDragFromTapWait(
        gesture: RtsGesture, prior: Point | null, priorTime: number, eventTime: number,
    ): void {
        this.clearHold(gesture);
        this.host.clearTwoFinger();
        const bit = gesture.buttonBit;
        gesture.phase = 'drag';
        gesture.fromTapHold = false;
        gesture.dragMoved = true;
        if (this.mode === 'direct') {
            const point = this.centroid();
            this.host.point(point.x, point.y);
            gesture.ownedBit = this.host.pressButton(bit) ? bit : 0;
            return;
        }
        gesture.ownedBit = this.host.pressButton(bit) ? bit : 0;
        const point = this.centroid();
        const anchor = prior ?? point;
        gesture.moveTouch = {
            lastX: anchor.x, lastY: anchor.y, lastT: priorTime, speed: null,
        };
        this.host.trackpadMove(gesture.moveTouch, point.x, point.y, eventTime);
    }

    private moveDrag(gesture: RtsGesture, event: TouchEvent): void {
        if (this.mode === 'direct') {
            const point = this.centroid();
            this.host.point(point.x, point.y);
            this.host.sendPointerState();
            return;
        }
        if (gesture.fromTapHold && this.anyTrackpadMoved()) gesture.dragMoved = true;
        const point = this.centroid();
        if (!gesture.moveTouch) {
            gesture.moveTouch = { lastX: point.x, lastY: point.y, lastT: event.timeStamp, speed: null };
            return;
        }
        this.host.trackpadMove(gesture.moveTouch, point.x, point.y, event.timeStamp);
    }

    private contactsChangedInDrag(eventTime: number): void {
        const gesture = this.gesture;
        if (!gesture) return;
        const point = this.centroid();
        if (this.mode === 'direct') {
            this.host.point(point.x, point.y);
            this.host.sendPointerState();
            return;
        }
        gesture.moveTouch = {
            lastX: point.x, lastY: point.y, lastT: eventTime, speed: null,
        };
    }

    private finishDrag(gesture: RtsGesture): void {
        const normalClick = gesture.fromTapHold && !gesture.dragMoved;
        const count = gesture.count;
        this.releaseOwned(gesture);
        this.host.clearTwoFinger();
        this.gesture = null;
        if (normalClick) this.createTapHold(bitForCount(count), count);
    }

    private finishTapWait(gesture: RtsGesture, point: Point): void {
        const valid = gesture.tapValid;
        const bit = gesture.buttonBit;
        const count = gesture.count;
        this.host.clearTwoFinger();
        this.gesture = null;
        if (valid) this.performTap(bit, count, point);
    }

    private finishGesture(gesture: RtsGesture): void {
        this.clearHold(gesture);
        this.releaseOwned(gesture);
        this.host.clearTwoFinger();
        this.gesture = null;
    }

    private releaseOwned(gesture: RtsGesture): void {
        if (gesture.ownedBit === 0) return;
        this.host.releaseButton(gesture.ownedBit);
        gesture.ownedBit = 0;
    }

    private clearHold(gesture: RtsGesture): void {
        if (gesture.holdTimer === null) return;
        clearTimeout(gesture.holdTimer);
        gesture.holdTimer = null;
    }

    // --- trackpad tap hold ------------------------------------------------

    private createTapHold(bit: number, count: number): void {
        this.cancelTapHold();
        const hold: TapHold = { bit, count, owned: this.host.pressButton(bit), timer: null };
        hold.timer = setTimeout((): void => {
            this.expireTapHold(hold);
        }, this.timings.trackpadTapHoldMs);
        this.tapHold = hold;
    }

    private expireTapHold(hold: TapHold): void {
        if (this.tapHold !== hold) return;
        hold.timer = null;
        this.tapHold = null;
        if (hold.owned) this.host.releaseButton(hold.bit);
        if (this.contacts.size > 0) this.startCandidate(performance.now());
    }

    private startWithTapHold(eventTime: number): void {
        const hold = this.tapHold;
        if (!hold) return;
        const count = this.contacts.size;
        if (count <= hold.count) {
            this.cancelTapHoldTimer(hold);
            this.tapHold = null;
            const point = this.centroid();
            const gesture: RtsGesture = {
                mode: 'trackpad', phase: 'drag', count,
                buttonBit: hold.bit, ownedBit: hold.owned ? hold.bit : 0,
                holdTimer: null, dragMoved: false, fromTapHold: true,
                tapValid: false,
                tapPoint: null,
                moveTouch: { lastX: point.x, lastY: point.y, lastT: eventTime, speed: null },
                lastTime: eventTime, startedAt: eventTime,
            };
            this.gesture = gesture;
            this.host.clearTwoFinger();
            return;
        }
        if (count > hold.count) {
            this.cancelTapHold();
            this.startCandidate(eventTime);
        }
    }

    private cancelTapHoldTimer(hold: TapHold): void {
        if (hold.timer === null) return;
        clearTimeout(hold.timer);
        hold.timer = null;
    }

    private cancelTapHold(): void {
        const hold = this.tapHold;
        if (!hold) return;
        this.cancelTapHoldTimer(hold);
        if (hold.owned) this.host.releaseButton(hold.bit);
        this.tapHold = null;
    }

    // --- direct clicks ----------------------------------------------------

    private clickDirect(bit: number, x: number, y: number): void {
        this.host.point(x, y);
        if (!this.host.pressButton(bit)) return;
        const pulse: ClickPulse = { bit, timer: null };
        pulse.timer = setTimeout((): void => {
            this.pulses.delete(pulse);
            this.host.releaseButton(bit);
        }, 10);
        this.pulses.add(pulse);
    }

    private flushPulses(): void {
        for (const pulse of this.pulses) {
            if (pulse.timer !== null) clearTimeout(pulse.timer);
            this.host.releaseButton(pulse.bit);
        }
        this.pulses.clear();
    }

    // --- helpers ----------------------------------------------------------

    private anyDirectMoved(): boolean {
        for (const contact of this.contacts.values()) {
            if (this.travelSq(contact) >= this.timings.tapThresholdSq) return true;
        }
        return false;
    }

    private anyDirectMovedBeyond(sq: number): boolean {
        for (const contact of this.contacts.values()) {
            if (this.travelSq(contact) >= sq) return true;
        }
        return false;
    }

    private anyTrackpadMoved(): boolean {
        for (const contact of this.contacts.values()) {
            if (contact.moved) return true;
        }
        return false;
    }

    private twoContacts(): [RtsContact | null, RtsContact | null] {
        const contacts = Array.from(this.contacts.values());
        return [contacts[0] ?? null, contacts[1] ?? null];
    }

    private removeChanged(event: TouchEvent): void {
        for (const touch of event.changedTouches) this.contacts.delete(touch.identifier);
    }

    private cancelGesture(): void {
        const gesture = this.gesture;
        if (!gesture) return;
        this.clearHold(gesture);
        this.releaseOwned(gesture);
        this.host.clearTwoFinger();
        this.gesture = null;
    }

    private abandon(): void {
        const gesture = this.gesture;
        if (gesture) this.clearHold(gesture);
        this.gesture = null;
        this.contacts.clear();
    }

    private delegateTouch(activeTouchIdentifier: number | null): void {
        const contacts = this.snapshot();
        this.abandon();
        this.host.delegateTouch(contacts, activeTouchIdentifier);
    }

    private delegateTrackpad(): void {
        const contacts = this.snapshot();
        this.abandon();
        this.host.delegateTrackpad(contacts);
    }
}
