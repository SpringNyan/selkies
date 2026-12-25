/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The RTS gesture layer: direct touch and trackpad mode with one-, two-
 * and three-finger press, hold, tap and drag semantics. It runs only while the
 * caller enables it; the ordinary touch and trackpad handlers stay untouched.
 *
 * Direct touch keeps a tap, one-finger drag, two-finger scroll/pinch and
 * three-finger cancellation, and adds long-press left hold, two-finger right
 * tap/hold/drag and three-finger middle tap/hold/drag. Trackpad mode adds
 * right/middle taps and extends the tap-then-drag window to every button.
 *
 * The controller never maps coordinates, emits wheel notches or moves a
 * trackpad pointer itself: the host supplies those through the existing input
 * primitives, so timing, acceleration and pinching stay owned by `Input`.
 */

/** The pointer position reported by a touch point. */
interface Point {
    x: number;
    y: number;
}

/** A touch point tracked by the direct-touch RTS gesture. */
interface DirectTouch {
    identifier: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
    startTime: number;
}

/** A trackpad touch as the existing relative mover consumes it, with its current point. */
export interface RtsTrackpadMoveTouch {
    lastX: number;
    lastY: number;
    lastT: number;
    speed: number | null;
}

/** A touch point tracked by the trackpad RTS gesture. */
interface TrackpadTouch extends RtsTrackpadMoveTouch {
    id: number;
    startT: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
}

/** The two-finger result the existing touch handler exposes. */
export type RtsTwoFingerKind = 'pinch' | 'scroll' | null;

/** The existing time points the gesture layer reuses. */
export interface RtsGestureTimings {
    longPressMs: number;
    longPressMaxMovementSq: number;
    longPressSettleMs: number;
    tapThresholdSq: number;
    tapMaxDuration: number;
    twoFingerSlopPx: number;
    trackpadTapHoldMs: number;
}

/**
 * The input primitives the gesture layer calls. `pressButton` returns true
 * only when this press newly set the bit, so releasing it never clears a
 * button another input source already held.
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
    noteHandoff(): void;
    isNativeTarget(target: EventTarget | null): boolean;
    preventDefault(event: TouchEvent, stop: boolean): void;
}

/** The phase of a direct-touch RTS gesture. */
type DirectPhase = 'candidate' | 'leftDrag' | 'scroll' | 'scrollOne' | 'hold' | 'tapPending' | 'cancelled' | 'done';

/** One direct-touch RTS gesture. */
interface DirectGesture {
    count: number;
    ids: Set<number>;
    startTime: number;
    origins: Map<number, Point>;
    points: Map<number, Point>;
    phase: DirectPhase;
    holdTimer: ReturnType<typeof setTimeout> | null;
    ownedBit: number;
    tapBit: number;
    preHoldTravelSq: number;
}

/** The phase of a trackpad RTS gesture. */
type TrackpadPhase = 'candidate' | 'move' | 'scroll' | 'hold' | 'drag' | 'handoff' | 'await' | 'tapPending' | 'idle' | 'done';

/** One trackpad RTS gesture. */
interface TrackpadGesture {
    count: number;
    ids: Set<number>;
    startTime: number;
    origins: Map<number, Point>;
    phase: TrackpadPhase;
    holdTimer: ReturnType<typeof setTimeout> | null;
    ownedBit: number;
    buttonBit: number;
    moveTouch: RtsTrackpadMoveTouch;
    dragMoved: boolean;
    preHoldTravelSq: number;
}

/** A trackpad tap's held button and its pending release. */
interface TapHold {
    bit: number;
    count: number;
    owned: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    picking: boolean;
}

/** A direct-touch tap's pending release. */
interface DirectPulse {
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
 * The RTS gesture state machine. One instance belongs to one `Input`;
 * `reset` releases everything it pressed and forgets every touch in flight.
 */
export class RtsGestureController {
    private readonly host: RtsGestureHost;
    private readonly timings: RtsGestureTimings;

    private readonly directTouches = new Map<number, DirectTouch>();
    private directGesture: DirectGesture | null = null;
    private directSuppress = false;
    private readonly directPulses = new Set<DirectPulse>();

    private readonly trackpadTouches = new Map<number, TrackpadTouch>();
    private trackpadGesture: TrackpadGesture | null = null;
    private tapHold: TapHold | null = null;

    /**
     * @param host The input primitives this layer drives.
     * @param timings The time points the ordinary handlers use.
     */
    constructor(host: RtsGestureHost, timings: RtsGestureTimings) {
        this.host = host;
        this.timings = timings;
    }

    /** Releases every RTS button and forgets every gesture in flight. */
    reset(): void {
        this.cancelDirectGesture();
        this.flushDirectPulses();
        this.directTouches.clear();
        this.directSuppress = false;
        this.cancelTrackpadGesture();
        this.cancelTapHold();
        this.trackpadTouches.clear();
    }

    /** Handles one direct-touch event while the RTS toggle is on. */
    handleTouchEvent(event: TouchEvent): void {
        const type = event.type;
        if (type !== 'touchstart' && type !== 'touchmove' && type !== 'touchend' && type !== 'touchcancel') return;
        this.host.preventDefault(event, false);
        if (type === 'touchstart') {
            this.directStart(event);
        } else if (type === 'touchmove') {
            this.directMove(event);
        } else {
            this.directEnd(event, type === 'touchcancel');
        }
    }

    /** Handles one trackpad-mode event while the RTS toggle is on. */
    handleTrackpadEvent(event: TouchEvent): void {
        if (this.host.isNativeTarget(event.target)) return;
        this.host.preventDefault(event, true);
        const type = event.type;
        if (type === 'touchstart') {
            this.trackpadStart(event);
        } else if (type === 'touchmove') {
            this.trackpadMoveEvent(event);
        } else if (type === 'touchend' || type === 'touchcancel') {
            this.trackpadEnd(event, type === 'touchcancel');
        }
    }

    // --- direct touch -----------------------------------------------------

    private directStart(event: TouchEvent): void {
        this.directForgetLifted(event);
        for (const touch of event.changedTouches) {
            if (this.directTouches.has(touch.identifier)) continue;
            this.directTouches.set(touch.identifier, {
                identifier: touch.identifier,
                startX: touch.clientX, startY: touch.clientY,
                x: touch.clientX, y: touch.clientY,
                startTime: event.timeStamp,
            });
        }
        if (this.directSuppress) {
            if (this.directTouches.size === 0) this.directSuppress = false;
            return;
        }
        this.cancelDirectGesture();
        this.startDirectGesture(event.timeStamp);
    }

    private directForgetLifted(event: TouchEvent): void {
        const live = new Set<number>();
        for (const touch of event.touches) live.add(touch.identifier);
        const changed = new Set<number>();
        for (const touch of event.changedTouches) changed.add(touch.identifier);
        let missing = false;
        for (const id of this.directTouches.keys()) {
            if (!live.has(id) && !changed.has(id)) {
                missing = true;
                break;
            }
        }
        if (!missing) return;
        this.cancelDirectGesture();
        this.flushDirectPulses();
        this.directTouches.clear();
        this.directSuppress = false;
    }

    private startDirectGesture(startTime: number): void {
        const touches = Array.from(this.directTouches.values());
        const count = touches.length;
        if (count === 0) return;
        const ids = new Set<number>();
        const origins = new Map<number, Point>();
        const points = new Map<number, Point>();
        for (const touch of touches) {
            ids.add(touch.identifier);
            origins.set(touch.identifier, { x: touch.x, y: touch.y });
            points.set(touch.identifier, { x: touch.x, y: touch.y });
        }
        const gesture: DirectGesture = {
            count, ids, startTime, origins, points,
            phase: count > 3 ? 'cancelled' : 'candidate',
            holdTimer: null, ownedBit: 0, tapBit: count > 3 ? 0 : bitForCount(count),
            preHoldTravelSq: 0,
        };
        this.directGesture = gesture;
        if (count > 3) {
            this.directSuppress = true;
            return;
        }
        this.flushDirectPulses();
        if (count === 2) {
            const [a, b] = touches;
            this.host.twoFingerStart(a.x, a.y, b.x, b.y);
        }
        this.armDirectHold(gesture);
    }

    private armDirectHold(gesture: DirectGesture): void {
        const wait = (ms: number, settling: boolean): void => {
            const due = performance.now() + ms;
            gesture.holdTimer = setTimeout((): void => {
                gesture.holdTimer = null;
                if (this.directGesture !== gesture || gesture.phase !== 'candidate') return;
                if (!settling || performance.now() - due > this.timings.longPressSettleMs) {
                    wait(this.timings.longPressSettleMs, true);
                    return;
                }
                if (!this.directHoldEligible(gesture)) return;
                this.beginDirectHold(gesture);
            }, ms);
        };
        wait(this.timings.longPressMs - this.timings.longPressSettleMs, false);
    }

    private directHoldEligible(gesture: DirectGesture): boolean {
        if (gesture.count !== this.directTouches.size) return false;
        if (gesture.count === 1) {
            return this.directTravelSq(gesture) < this.timings.longPressMaxMovementSq;
        }
        return gesture.preHoldTravelSq < this.timings.tapThresholdSq;
    }

    private beginDirectHold(gesture: DirectGesture): void {
        const point = this.directCentroid(gesture);
        this.host.point(point.x, point.y);
        const bit = bitForCount(gesture.count);
        gesture.ownedBit = this.host.pressButton(bit) ? bit : 0;
        gesture.phase = 'hold';
        this.host.clearTwoFinger();
    }

    private directMove(event: TouchEvent): void {
        for (const touch of event.changedTouches) {
            const tracked = this.directTouches.get(touch.identifier);
            if (!tracked) continue;
            tracked.x = touch.clientX;
            tracked.y = touch.clientY;
        }
        const gesture = this.directGesture;
        if (!gesture) return;
        for (const touch of event.changedTouches) {
            if (gesture.ids.has(touch.identifier)) {
                gesture.points.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
            }
        }
        if (gesture.phase === 'candidate') {
            if (event.timeStamp < gesture.startTime + this.timings.longPressMs) {
                gesture.preHoldTravelSq = Math.max(gesture.preHoldTravelSq, this.directTravelSq(gesture));
            } else if (gesture.count > 1 && this.directHoldEligible(gesture)) {
                this.beginDirectHold(gesture);
            }
        }
        if (gesture.phase === 'tapPending') {
            if (this.directTravelSq(gesture) >= this.timings.tapThresholdSq) {
                gesture.tapBit = 0;
                gesture.phase = 'done';
                this.directSuppress = true;
            }
            return;
        }
        if (gesture.phase === 'candidate') {
            if (gesture.count === 1) {
                if (this.directTravelSq(gesture) < this.timings.tapThresholdSq) return;
                this.clearDirectHold(gesture);
                const point = this.directCentroid(gesture);
                if (this.host.isTouchScrollMode()) {
                    const origin = this.directOrigin(gesture);
                    this.host.point(origin.x, origin.y);
                    this.host.sendPointerState();
                    this.host.twoFingerStart(origin.x, origin.y, origin.x, origin.y);
                    this.host.twoFingerMove(point.x, point.y, point.x, point.y);
                    gesture.phase = 'scrollOne';
                } else {
                    this.host.point(point.x, point.y);
                    gesture.ownedBit = this.host.pressButton(1) ? 1 : 0;
                    gesture.phase = 'leftDrag';
                }
                return;
            }
            if (gesture.count === 2) {
                const [a, b] = this.directTwo(gesture);
                this.host.twoFingerMove(a.x, a.y, b.x, b.y);
                if (this.host.twoFingerKind() !== null) {
                    this.clearDirectHold(gesture);
                    gesture.phase = 'scroll';
                }
                return;
            }
            if (gesture.count === 3) {
                const slopSq = this.timings.twoFingerSlopPx * this.timings.twoFingerSlopPx;
                if (this.directTravelSq(gesture) >= slopSq) {
                    this.clearDirectHold(gesture);
                    gesture.phase = 'cancelled';
                    this.directSuppress = true;
                }
                return;
            }
        }
        if (gesture.phase === 'leftDrag' || gesture.phase === 'hold') {
            const point = this.directCentroid(gesture);
            this.host.point(point.x, point.y);
            this.host.sendPointerState();
            return;
        }
        if (gesture.phase === 'scroll') {
            const [a, b] = this.directTwo(gesture);
            this.host.twoFingerMove(a.x, a.y, b.x, b.y);
            return;
        }
        if (gesture.phase === 'scrollOne') {
            const point = this.directCentroid(gesture);
            this.host.twoFingerMove(point.x, point.y, point.x, point.y);
        }
    }

    private directEnd(event: TouchEvent, cancel: boolean): void {
        if (cancel) {
            this.cancelDirectGesture();
            this.flushDirectPulses();
            this.directTouches.clear();
            this.directSuppress = false;
            return;
        }
        const changedIds = new Set<number>();
        for (const touch of event.changedTouches) {
            changedIds.add(touch.identifier);
            const tracked = this.directTouches.get(touch.identifier);
            if (tracked) {
                tracked.x = touch.clientX;
                tracked.y = touch.clientY;
            }
        }
        const gesture = this.directGesture;
        if (!gesture) {
            this.removeDirectChanged(changedIds);
            return;
        }
        for (const touch of event.changedTouches) {
            if (gesture.ids.has(touch.identifier)) {
                gesture.points.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
            }
        }
        let ended = false;
        for (const id of gesture.ids) {
            if (changedIds.has(id) && this.directTouches.has(id)) ended = true;
        }
        if (!ended) {
            this.removeDirectChanged(changedIds);
            if (this.directTouches.size === 0) {
                this.directGesture = null;
                this.directSuppress = false;
                this.host.clearTwoFinger();
            }
            return;
        }

        if (gesture.phase === 'candidate') {
            this.clearDirectHold(gesture);
            if (gesture.count === 2) this.host.clearTwoFinger();
            if (gesture.count === 1) {
                const [id] = gesture.ids;
                const point = this.directPoint(gesture, id);
                const duration = event.timeStamp - gesture.startTime;
                if (duration < this.timings.longPressMs && this.directTravelSq(gesture) < this.timings.tapThresholdSq) {
                    this.clickDirect(1, point.x, point.y);
                }
                gesture.phase = 'done';
            } else {
                let allEnded = true;
                for (const id of gesture.ids) {
                    if (!changedIds.has(id)) {
                        allEnded = false;
                        break;
                    }
                }
                const tap = event.timeStamp - gesture.startTime <= this.timings.tapMaxDuration &&
                    this.directTravelSq(gesture) < this.timings.tapThresholdSq;
                if (allEnded) {
                    if (tap) {
                        const point = this.directPointsCentroid(gesture);
                        this.clickDirect(gesture.tapBit, point.x, point.y);
                    }
                    gesture.phase = 'done';
                } else if (tap) {
                    gesture.phase = 'tapPending';
                    this.directSuppress = true;
                } else {
                    gesture.phase = 'done';
                    this.directSuppress = true;
                }
            }
        } else if (gesture.phase === 'hold') {
            this.clearDirectHold(gesture);
            this.releaseDirectButton(gesture);
            this.host.clearTwoFinger();
            gesture.phase = 'done';
        } else if (gesture.phase === 'leftDrag') {
            this.releaseDirectButton(gesture);
            gesture.phase = 'done';
        } else if (gesture.phase === 'scroll') {
            this.host.clearTwoFinger();
            gesture.phase = 'done';
        } else if (gesture.phase === 'scrollOne') {
            this.host.clearTwoFinger();
            gesture.phase = 'done';
        } else if (gesture.phase === 'tapPending') {
            if (this.directTravelSq(gesture) >= this.timings.tapThresholdSq) {
                gesture.tapBit = 0;
                gesture.phase = 'done';
                this.directSuppress = true;
            }
        }

        this.removeDirectChanged(changedIds);
        if (gesture.phase === 'tapPending') {
            let stillDown = false;
            for (const id of gesture.ids) {
                if (this.directTouches.has(id)) {
                    stillDown = true;
                    break;
                }
            }
            if (!stillDown) {
                const tap = event.timeStamp - gesture.startTime <= this.timings.tapMaxDuration &&
                    this.directTravelSq(gesture) < this.timings.tapThresholdSq;
                if (tap && gesture.tapBit !== 0) {
                    const point = this.directPointsCentroid(gesture);
                    this.clickDirect(gesture.tapBit, point.x, point.y);
                }
                gesture.tapBit = 0;
                gesture.phase = 'done';
            }
        }

        const remaining = this.directTouches.size;
        if (remaining === 0) {
            this.directGesture = null;
            this.directSuppress = false;
            this.host.clearTwoFinger();
        } else if (gesture.phase === 'done' || gesture.phase === 'cancelled' || gesture.phase === 'tapPending') {
            this.directSuppress = true;
        }
    }

    private removeDirectChanged(changedIds: Set<number>): void {
        for (const id of changedIds) this.directTouches.delete(id);
    }

    private cancelDirectGesture(): void {
        const gesture = this.directGesture;
        if (!gesture) return;
        this.clearDirectHold(gesture);
        this.releaseDirectButton(gesture);
        this.host.clearTwoFinger();
        this.directGesture = null;
    }

    private clearDirectHold(gesture: DirectGesture): void {
        if (gesture.holdTimer === null) return;
        clearTimeout(gesture.holdTimer);
        gesture.holdTimer = null;
    }

    private releaseDirectButton(gesture: DirectGesture): void {
        if (gesture.ownedBit === 0) return;
        this.host.releaseButton(gesture.ownedBit);
        gesture.ownedBit = 0;
    }

    private directPoint(gesture: DirectGesture, id: number): Point {
        const live = this.directTouches.get(id);
        if (live) return { x: live.x, y: live.y };
        return gesture.points.get(id) ?? { x: 0, y: 0 };
    }

    private directCentroid(gesture: DirectGesture): Point {
        const points: Point[] = [];
        for (const id of gesture.ids) points.push(this.directPoint(gesture, id));
        return average(points);
    }

    private directPointsCentroid(gesture: DirectGesture): Point {
        const points: Point[] = [];
        for (const id of gesture.ids) points.push(gesture.points.get(id) ?? { x: 0, y: 0 });
        return average(points);
    }

    private directOrigin(gesture: DirectGesture): Point {
        const [id] = gesture.ids;
        return gesture.origins.get(id) ?? { x: 0, y: 0 };
    }

    private directTravelSq(gesture: DirectGesture): number {
        let max = 0;
        for (const id of gesture.ids) {
            const origin = gesture.origins.get(id);
            const point = this.directPoint(gesture, id);
            if (!origin) continue;
            const dx = point.x - origin.x;
            const dy = point.y - origin.y;
            max = Math.max(max, dx * dx + dy * dy);
        }
        return max;
    }

    private directTwo(gesture: DirectGesture): [Point, Point] {
        const ids = Array.from(gesture.ids);
        return [this.directPoint(gesture, ids[0]), this.directPoint(gesture, ids[1])];
    }

    private clickDirect(bit: number, x: number, y: number): void {
        this.host.point(x, y);
        const owned = this.host.pressButton(bit);
        if (!owned) return;
        const pulse: DirectPulse = { bit, timer: null };
        pulse.timer = setTimeout((): void => {
            this.directPulses.delete(pulse);
            this.host.releaseButton(bit);
        }, 10);
        this.directPulses.add(pulse);
    }

    private flushDirectPulses(): void {
        for (const pulse of this.directPulses) {
            if (pulse.timer !== null) clearTimeout(pulse.timer);
            this.host.releaseButton(pulse.bit);
        }
        this.directPulses.clear();
    }

    // --- trackpad mode ----------------------------------------------------

    private trackpadStart(event: TouchEvent): void {
        this.trackpadForgetLifted(event);
        for (const touch of event.changedTouches) {
            if (this.trackpadTouches.has(touch.identifier)) continue;
            this.trackpadTouches.set(touch.identifier, {
                id: touch.identifier,
                startT: event.timeStamp,
                startX: touch.clientX, startY: touch.clientY,
                x: touch.clientX, y: touch.clientY,
                lastX: touch.clientX, lastY: touch.clientY,
                lastT: event.timeStamp, speed: null,
            });
        }
        const count = this.trackpadTouches.size;
        if (this.trackpadGesture?.phase === 'tapPending') {
            this.cancelTrackpadGesture();
            this.startTrackpadCandidate(event.timeStamp);
            return;
        }
        const hold = this.tapHold;
        if (hold) {
            if (count === hold.count) {
                this.cancelTrackpadGesture();
                const gesture = this.makeTrackpadGesture('drag', count, event.timeStamp);
                gesture.buttonBit = hold.bit;
                gesture.ownedBit = hold.owned ? hold.bit : 0;
                if (hold.timer !== null) clearTimeout(hold.timer);
                this.tapHold = null;
                this.trackpadGesture = gesture;
                return;
            }
            if (count < hold.count) {
                this.cancelTrackpadGesture();
                this.trackpadGesture = this.makeTrackpadGesture('await', count, event.timeStamp);
                if (!hold.picking) {
                    hold.picking = true;
                    this.scheduleTapHoldRelease(hold, this.timings.trackpadTapHoldMs);
                }
                return;
            }
            this.cancelTapHold();
        }
        this.cancelTrackpadGesture();
        this.startTrackpadCandidate(event.timeStamp);
    }

    private trackpadForgetLifted(event: TouchEvent): void {
        const live = new Set<number>();
        for (const touch of event.touches) live.add(touch.identifier);
        const changed = new Set<number>();
        for (const touch of event.changedTouches) changed.add(touch.identifier);
        let missing = false;
        for (const id of this.trackpadTouches.keys()) {
            if (!live.has(id) && !changed.has(id)) {
                missing = true;
                break;
            }
        }
        if (!missing) return;
        this.cancelTrackpadGesture();
        this.cancelTapHold();
        this.trackpadTouches.clear();
    }

    private startTrackpadCandidate(startTime: number): void {
        const touches = Array.from(this.trackpadTouches.values());
        const count = touches.length;
        if (count === 0) return;
        const gesture = this.makeTrackpadGesture(count > 3 ? 'idle' : 'candidate', count, startTime);
        this.trackpadGesture = gesture;
        if (count > 3) return;
        if (count === 2) {
            const [a, b] = touches;
            this.host.twoFingerStart(a.x, a.y, b.x, b.y);
        }
        this.armTrackpadHold(gesture);
    }

    private makeTrackpadGesture(phase: TrackpadPhase, count: number, startTime: number): TrackpadGesture {
        const touches = Array.from(this.trackpadTouches.values());
        const ids = new Set<number>();
        const origins = new Map<number, Point>();
        const points: Point[] = [];
        for (const touch of touches) {
            ids.add(touch.id);
            origins.set(touch.id, { x: touch.x, y: touch.y });
            points.push({ x: touch.x, y: touch.y });
        }
        const point = points.length > 0 ? average(points) : { x: 0, y: 0 };
        return {
            count, ids, startTime, origins, phase,
            holdTimer: null, ownedBit: 0, buttonBit: bitForCount(count),
            moveTouch: { lastX: point.x, lastY: point.y, lastT: performance.now(), speed: null },
            dragMoved: false,
            preHoldTravelSq: 0,
        };
    }

    private armTrackpadHold(gesture: TrackpadGesture): void {
        const wait = (ms: number, settling: boolean): void => {
            const due = performance.now() + ms;
            gesture.holdTimer = setTimeout((): void => {
                gesture.holdTimer = null;
                if (this.trackpadGesture !== gesture || gesture.phase !== 'candidate') return;
                if (!settling || performance.now() - due > this.timings.longPressSettleMs) {
                    wait(this.timings.longPressSettleMs, true);
                    return;
                }
                if (!this.trackpadHoldEligible(gesture)) return;
                this.beginTrackpadHold(gesture);
            }, ms);
        };
        wait(this.timings.longPressMs - this.timings.longPressSettleMs, false);
    }

    private trackpadHoldEligible(gesture: TrackpadGesture): boolean {
        if (this.trackpadTouches.size !== gesture.count) return false;
        if (gesture.count === 1) {
            return this.trackpadTravelSq(gesture) < this.timings.tapThresholdSq;
        }
        return gesture.preHoldTravelSq < this.timings.tapThresholdSq;
    }

    private beginTrackpadHold(gesture: TrackpadGesture, from?: Point): void {
        gesture.phase = 'hold';
        gesture.buttonBit = bitForCount(gesture.count);
        gesture.ownedBit = this.host.pressButton(gesture.buttonBit) ? gesture.buttonBit : 0;
        this.host.clearTwoFinger();
        const point = from ?? this.trackpadCentroid(gesture);
        gesture.moveTouch.lastX = point.x;
        gesture.moveTouch.lastY = point.y;
        gesture.moveTouch.lastT = performance.now();
        gesture.moveTouch.speed = null;
    }

    private trackpadMoveEvent(event: TouchEvent): void {
        const priorGesture = this.trackpadGesture;
        let priorCentroid: Point | null = null;
        if (priorGesture) {
            const priorPoints: Point[] = [];
            for (const id of priorGesture.ids) {
                const touch = this.trackpadTouches.get(id);
                if (touch) priorPoints.push({ x: touch.x, y: touch.y });
            }
            if (priorPoints.length > 0) priorCentroid = average(priorPoints);
        }
        const touchedIds = new Set<number>();
        for (const touch of event.changedTouches) {
            const tracked = this.trackpadTouches.get(touch.identifier);
            if (!tracked) continue;
            tracked.x = touch.clientX;
            tracked.y = touch.clientY;
            touchedIds.add(touch.identifier);
        }
        const gesture = this.trackpadGesture;
        if (!gesture) {
            for (const id of touchedIds) this.refreshTrackpadLast(id, event.timeStamp);
            return;
        }
        if (gesture.phase === 'candidate') {
            if (event.timeStamp < gesture.startTime + this.timings.longPressMs) {
                gesture.preHoldTravelSq = Math.max(gesture.preHoldTravelSq, this.trackpadTravelSq(gesture));
            } else if (gesture.count > 1 && this.trackpadHoldEligible(gesture)) {
                this.beginTrackpadHold(gesture, priorCentroid ?? undefined);
            }
        }
        const movedByPointer: number[] = [];
        if (gesture.phase === 'candidate') {
            if (gesture.count === 1) {
                const touch = this.trackpadTouches.get(Array.from(gesture.ids)[0]);
                if (touch) {
                    this.host.trackpadMove(touch, touch.x, touch.y, event.timeStamp);
                    movedByPointer.push(touch.id);
                    if (this.trackpadTravelSq(gesture) >= this.timings.tapThresholdSq) {
                        this.clearTrackpadHold(gesture);
                        gesture.phase = 'move';
                    }
                }
            } else if (gesture.count === 2) {
                const [a, b] = this.trackpadTwo(gesture);
                this.host.twoFingerMove(a.x, a.y, b.x, b.y);
                if (this.host.twoFingerKind() !== null) {
                    this.clearTrackpadHold(gesture);
                    gesture.phase = 'scroll';
                }
            } else if (gesture.count === 3) {
                if (this.trackpadTravelSq(gesture) >= this.timings.tapThresholdSq) {
                    this.clearTrackpadHold(gesture);
                    gesture.phase = 'idle';
                }
            }
        } else if (gesture.phase === 'move') {
            const touch = this.trackpadTouches.get(Array.from(gesture.ids)[0]);
            if (touch) {
                this.host.trackpadMove(touch, touch.x, touch.y, event.timeStamp);
                movedByPointer.push(touch.id);
            }
        } else if (gesture.phase === 'scroll') {
            const [a, b] = this.trackpadTwo(gesture);
            this.host.twoFingerMove(a.x, a.y, b.x, b.y);
        } else if (gesture.phase === 'hold') {
            const point = this.trackpadCentroid(gesture);
            this.host.trackpadMove(gesture.moveTouch, point.x, point.y, event.timeStamp);
        } else if (gesture.phase === 'drag') {
            const point = this.trackpadCentroid(gesture);
            this.host.trackpadMove(gesture.moveTouch, point.x, point.y, event.timeStamp);
            if (this.trackpadTravelSq(gesture) >= this.timings.tapThresholdSq) gesture.dragMoved = true;
        } else if (gesture.phase === 'handoff') {
            const touch = this.trackpadTouches.get(Array.from(gesture.ids)[0]);
            if (touch) {
                this.host.trackpadMove(touch, touch.x, touch.y, event.timeStamp);
                movedByPointer.push(touch.id);
            }
        } else if (gesture.phase === 'await') {
            if (this.trackpadTravelSq(gesture) >= this.timings.tapThresholdSq) {
                this.leaveAwait(gesture, event, movedByPointer);
            }
        } else if (gesture.phase === 'tapPending') {
            if (this.trackpadTravelSq(gesture) >= this.timings.tapThresholdSq) gesture.phase = 'done';
        }
        for (const id of touchedIds) {
            if (!movedByPointer.includes(id) && gesture.phase !== 'await' && gesture.phase !== 'tapPending') {
                this.refreshTrackpadLast(id, event.timeStamp);
            }
        }
    }

    /**
     * Leaves the wait for the rest of a multi-finger tap when the fingers
     * already down move past the tap threshold: the held tap button is
     * released and the same contacts continue as the ordinary gesture.
     */
    private leaveAwait(gesture: TrackpadGesture, event: TouchEvent, movedByPointer: number[]): void {
        this.cancelTapHold();
        const ids = Array.from(gesture.ids);
        if (gesture.count === 1) {
            const touch = this.trackpadTouches.get(ids[0]);
            if (!touch) return;
            gesture.phase = 'move';
            this.host.trackpadMove(touch, touch.x, touch.y, event.timeStamp);
            movedByPointer.push(touch.id);
            return;
        }
        if (gesture.count !== 2 || ids.length !== 2) {
            gesture.phase = 'idle';
            return;
        }
        const a = this.trackpadTouches.get(ids[0]);
        const b = this.trackpadTouches.get(ids[1]);
        const oa = gesture.origins.get(ids[0]);
        const ob = gesture.origins.get(ids[1]);
        if (!a || !b || !oa || !ob) return;
        this.host.twoFingerStart(oa.x, oa.y, ob.x, ob.y);
        this.host.twoFingerMove(a.x, a.y, b.x, b.y);
        gesture.phase = 'scroll';
    }

    private refreshTrackpadLast(id: number, time: number): void {
        const touch = this.trackpadTouches.get(id);
        if (!touch) return;
        touch.lastX = touch.x;
        touch.lastY = touch.y;
        touch.lastT = time;
    }

    private trackpadEnd(event: TouchEvent, cancel: boolean): void {
        if (cancel) {
            this.cancelTrackpadGesture();
            this.cancelTapHold();
            this.trackpadTouches.clear();
            return;
        }
        const changedIds = new Set<number>();
        for (const touch of event.changedTouches) {
            changedIds.add(touch.identifier);
            const tracked = this.trackpadTouches.get(touch.identifier);
            if (tracked) {
                tracked.x = touch.clientX;
                tracked.y = touch.clientY;
            }
        }
        const gesture = this.trackpadGesture;
        if (!gesture) {
            for (const id of changedIds) this.trackpadTouches.delete(id);
            return;
        }
        let ended = false;
        for (const id of gesture.ids) {
            if (changedIds.has(id) && this.trackpadTouches.has(id)) ended = true;
        }
        if (!ended) {
            for (const id of changedIds) this.trackpadTouches.delete(id);
            return;
        }

        if (gesture.phase === 'candidate') {
            this.clearTrackpadHold(gesture);
            if (gesture.count === 2) this.host.clearTwoFinger();
            gesture.phase = this.trackpadTravelSq(gesture) < this.timings.tapThresholdSq ? 'tapPending' : 'done';
        } else if (gesture.phase === 'await') {
            this.cancelTapHold();
            gesture.phase = 'done';
        } else if (gesture.phase === 'hold') {
            this.releaseTrackpadButton(gesture);
            this.host.clearTwoFinger();
            gesture.phase = 'done';
        } else if (gesture.phase === 'drag') {
            const bit = gesture.buttonBit;
            this.releaseTrackpadButton(gesture);
            if (!gesture.dragMoved) this.clickTrackpadImmediate(bit);
            gesture.phase = 'done';
        } else if (gesture.phase === 'scroll') {
            this.host.clearTwoFinger();
            gesture.phase = 'done';
        } else if (gesture.phase === 'move' || gesture.phase === 'idle' ||
                   gesture.phase === 'handoff' || gesture.phase === 'done') {
            gesture.phase = 'done';
        }

        const oldCount = this.trackpadTouches.size;
        for (const id of changedIds) this.trackpadTouches.delete(id);
        const remaining = this.trackpadTouches.size;
        if (gesture.phase === 'tapPending') {
            if (remaining === 0) {
                this.createTapHold(gesture.buttonBit, gesture.count);
                this.trackpadGesture = null;
            }
            return;
        }
        if (remaining === 0) {
            this.trackpadGesture = null;
        } else if (remaining === 1 && oldCount > 1) {
            gesture.phase = 'handoff';
            this.host.noteHandoff();
            const [touch] = this.trackpadTouches.values();
            touch.lastX = touch.x;
            touch.lastY = touch.y;
            touch.lastT = event.timeStamp;
        }
    }

    private cancelTrackpadGesture(): void {
        const gesture = this.trackpadGesture;
        if (!gesture) return;
        this.clearTrackpadHold(gesture);
        this.releaseTrackpadButton(gesture);
        this.host.clearTwoFinger();
        this.trackpadGesture = null;
    }

    private clearTrackpadHold(gesture: TrackpadGesture): void {
        if (gesture.holdTimer === null) return;
        clearTimeout(gesture.holdTimer);
        gesture.holdTimer = null;
    }

    private releaseTrackpadButton(gesture: TrackpadGesture): void {
        if (gesture.ownedBit === 0) return;
        this.host.releaseButton(gesture.ownedBit);
        gesture.ownedBit = 0;
    }

    private cancelTapHold(): void {
        const hold = this.tapHold;
        if (!hold) return;
        if (hold.timer !== null) clearTimeout(hold.timer);
        if (hold.owned) this.host.releaseButton(hold.bit);
        this.tapHold = null;
    }

    private createTapHold(bit: number, count: number): void {
        this.cancelTapHold();
        const hold: TapHold = { bit, count, owned: this.host.pressButton(bit), timer: null, picking: false };
        this.scheduleTapHoldRelease(hold, this.timings.trackpadTapHoldMs);
        this.tapHold = hold;
    }

    private scheduleTapHoldRelease(hold: TapHold, ms: number): void {
        if (hold.timer !== null) clearTimeout(hold.timer);
        hold.timer = setTimeout((): void => {
            if (this.tapHold !== hold) return;
            hold.timer = null;
            this.tapHold = null;
            if (hold.owned) this.host.releaseButton(hold.bit);
            if (this.trackpadGesture?.phase === 'await') {
                for (const touch of this.trackpadTouches.values()) {
                    touch.lastX = touch.x;
                    touch.lastY = touch.y;
                    touch.lastT = performance.now();
                }
                this.cancelTrackpadGesture();
                this.startTrackpadCandidate(performance.now());
            }
        }, ms);
    }

    private clickTrackpadImmediate(bit: number): void {
        if (!this.host.pressButton(bit)) return;
        this.host.releaseButton(bit);
    }

    private trackpadPoint(gesture: TrackpadGesture, id: number): Point {
        const touch = this.trackpadTouches.get(id);
        if (touch) return { x: touch.x, y: touch.y };
        const origin = gesture.origins.get(id);
        return origin ?? { x: 0, y: 0 };
    }

    private trackpadCentroid(gesture: TrackpadGesture): Point {
        const points: Point[] = [];
        for (const id of gesture.ids) points.push(this.trackpadPoint(gesture, id));
        return average(points);
    }

    private trackpadTravelSq(gesture: TrackpadGesture): number {
        let max = 0;
        for (const id of gesture.ids) {
            const origin = gesture.origins.get(id);
            const point = this.trackpadPoint(gesture, id);
            if (!origin) continue;
            const dx = point.x - origin.x;
            const dy = point.y - origin.y;
            max = Math.max(max, dx * dx + dy * dy);
        }
        return max;
    }

    private trackpadTwo(gesture: TrackpadGesture): [Point, Point] {
        const ids = Array.from(gesture.ids);
        return [this.trackpadPoint(gesture, ids[0]), this.trackpadPoint(gesture, ids[1])];
    }
}
