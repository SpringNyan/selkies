/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The fixed Winlator RTS keyboard: its layout, hit-tested buttons and the two
 * circular range selectors the dashboard paints over the stream.
 *
 * The model has no DOM: the dashboard translates pointer events into
 * `pointerDown`/`pointerMove`/`pointerUp` calls and renders the returned range
 * views. Buttons press on contact and release on lift, and a finger that
 * slides off a button keeps holding it, as Winlator does. A range selector
 * pages through its values without sending them; a tap or a held value sends
 * a key, while scrolling sends nothing. The wheel button sends nothing by
 * itself: while held, another finger's vertical travel on the overlay is sent
 * as wheel notches. The mode button toggles touch/trackpad mode on a tap,
 * cycles the direction-key layout on a double tap, switches the transparent
 * outline/filled button style on a triple tap, and hides the keyboard on a
 * hold. A press that slides off the mode button is cancelled without action.
 */

import { LONG_PRESS_MS, TOUCH_SCROLL_NOTCH_PX, TRACKPAD_TAP_HOLD_MS } from './input.ts';

/** One key event the controller asks the dashboard to dispatch. */
export interface RtsKeyDescriptor {
    key: string;
    code: string;
    shiftedKey?: string;
    modifier?: 'Control' | 'Alt' | 'Shift';
}

/** Fields every fixed control carries. */
interface RtsKeyboardControlBase {
    id: string;
    label: string;
    /** Center in fractions of the viewport. */
    x: number;
    y: number;
    /** Size in viewport-width hundredths, matching Winlator's snapping size. */
    width: number;
    height: number;
}

/** A fixed keyboard or pointer key. */
export interface RtsKeyboardKeyControl extends RtsKeyboardControlBase {
    kind: 'key';
    descriptor: RtsKeyDescriptor;
}

/** A fixed mouse button key. */
export interface RtsKeyboardPointerControl extends RtsKeyboardControlBase {
    kind: 'pointer';
    button: number;
}

/** A fixed scroll-wheel key, which sends notches from another finger's swipe while held. */
export interface RtsKeyboardWheelControl extends RtsKeyboardControlBase {
    kind: 'wheel';
}

/** A fixed circular range selector. */
export interface RtsKeyboardRangeControl extends RtsKeyboardControlBase {
    kind: 'range';
    range: 'digits' | 'letters';
    visible: number;
}

/** A fixed one-shot action button. */
export interface RtsKeyboardActionControl extends RtsKeyboardControlBase {
    kind: 'action';
    action: 'mode-toggle';
}

/** One fixed control of the RTS layout. */
export type RtsKeyboardControl = RtsKeyboardKeyControl | RtsKeyboardPointerControl | RtsKeyboardWheelControl |
    RtsKeyboardRangeControl | RtsKeyboardActionControl;

/** The RTS keyboard's button style: outline keeps transparent buttons, filled fills them with cut-out glyphs. */
export type RtsKeyboardKeyStyle = 'outline' | 'filled';

/** The key labels the four direction keys show. */
export type RtsKeyboardKeyLayout = 'arrows' | 'wasd' | 'wasd-extra';

/** A selector's current display window. */
export interface RtsRangeView {
    /** The first value index drawn at the left edge. */
    from: number;
    /** Fraction of one value slot by which the strip is shifted. */
    fraction: number;
    /** Number of values in the range. */
    max: number;
    /** Number of value slots visible at once. */
    visible: number;
}

/** The host that receives the model's key and pointer-button events. */
export interface RtsKeyboardHost {
    key(descriptor: RtsKeyDescriptor, down: boolean): void;
    pointerButton(button: number, down: boolean): void;
    wheel(direction: 'up' | 'down', magnitude: number): void;
    toggleInputMode(): void;
    hideKeyboard(): void;
    changed(): void;
}

/** The timings the RTS selectors and mode button use. */
export interface RtsKeyboardTimings {
    tapMaxMs: number;
    scrollSlopPx: number;
    /** How far a mode-button press may move before it cancels as a slide. */
    slideSlopPx: number;
    tapReleaseMs: number;
    longPressMs: number;
    /** How long one short mode press waits for a second before it switches input mode. */
    tapHoldMs: number;
}

/** Winlator's selector timings, with the shared tap hold for the mode button. */
export const RTS_KEYBOARD_TIMINGS: RtsKeyboardTimings = {
    tapMaxMs: 200,
    scrollSlopPx: 10,
    slideSlopPx: 10,
    tapReleaseMs: 30,
    longPressMs: LONG_PRESS_MS,
    tapHoldMs: TRACKPAD_TAP_HOLD_MS,
};

/** The center of the right-hand button column, which the mode button aligns with. */
const RIGHT_COLUMN_X = 0.9309640526771545;

/**
 * The mode button's center: one lower-row gap (2.5vw on the layout's 16:9
 * basis) below the letters selector, in the right-hand column.
 */
const MODE_BUTTON_Y = 0.2133333275;

/** The id of the scroll-wheel control. */
const WHEEL_CONTROL_ID = 'mouse-wheel';

/** The fixed Winlator RTS layout (v11 controls-1.icp), with the mode button below the letters selector. */
export const RTS_KEYBOARD_CONTROLS: readonly RtsKeyboardControl[] = [
    { id: 'esc', kind: 'key', label: 'Esc', x: 0.06862745434045792, y: 0.35555556416511536, width: 5, height: 5,
        descriptor: { key: 'Escape', code: 'Escape' } },
    { id: 'del', kind: 'key', label: 'Del', x: 0.12745098769664764, y: 0.35555556416511536, width: 5, height: 5,
        descriptor: { key: 'Delete', code: 'Delete' } },
    { id: 'tab', kind: 'key', label: 'Tab', x: 0.06862745434045792, y: 0.4888888895511627, width: 5, height: 5,
        descriptor: { key: 'Tab', code: 'Tab' } },
    { id: 'up', kind: 'key', label: '↑', x: 0.12745098769664764, y: 0.4888888895511627, width: 5, height: 5,
        descriptor: { key: 'ArrowUp', code: 'ArrowUp' } },
    { id: 'left', kind: 'key', label: '←', x: 0.06862745434045792, y: 0.6222222447395325, width: 5, height: 5,
        descriptor: { key: 'ArrowLeft', code: 'ArrowLeft' } },
    { id: 'right', kind: 'key', label: '→', x: 0.12745098769664764, y: 0.6222222447395325, width: 5, height: 5,
        descriptor: { key: 'ArrowRight', code: 'ArrowRight' } },
    { id: 'shift', kind: 'key', label: 'Shift', x: 0.06862745434045792, y: 0.7555555701255798, width: 5, height: 5,
        descriptor: { key: 'Shift', code: 'ShiftLeft', modifier: 'Shift' } },
    { id: 'down', kind: 'key', label: '↓', x: 0.12745098769664764, y: 0.7555555701255798, width: 5, height: 5,
        descriptor: { key: 'ArrowDown', code: 'ArrowDown' } },
    { id: 'ctrl', kind: 'key', label: 'Ctrl', x: 0.06862745434045792, y: 0.8888888955116272, width: 5, height: 5,
        descriptor: { key: 'Control', code: 'ControlLeft', modifier: 'Control' } },
    { id: 'alt', kind: 'key', label: 'Alt', x: 0.12745098769664764, y: 0.8888888955116272, width: 5, height: 5,
        descriptor: { key: 'Alt', code: 'AltLeft', modifier: 'Alt' } },
    { id: 'mouse-middle', kind: 'pointer', label: 'MMB', button: 1, x: 0.8721405267715454, y: 0.6222222447395325,
        width: 5, height: 5 },
    { id: WHEEL_CONTROL_ID, kind: 'wheel', label: 'Wheel', x: RIGHT_COLUMN_X,
        y: 0.6222222447395325, width: 5, height: 5 },
    { id: 'mouse-right', kind: 'pointer', label: 'RMB', button: 2, x: 0.8721405267715454, y: 0.7555555701255798,
        width: 5, height: 5 },
    { id: 'backspace', kind: 'key', label: 'Bksp', x: 0.9309640526771545, y: 0.7555555701255798, width: 5, height: 5,
        descriptor: { key: 'Backspace', code: 'Backspace' } },
    { id: 'space', kind: 'key', label: 'Space', x: 0.8721405267715454, y: 0.8888888955116272, width: 5, height: 5,
        descriptor: { key: ' ', code: 'Space' } },
    { id: 'enter', kind: 'key', label: 'Enter', x: 0.9309640526771545, y: 0.8888888955116272, width: 5, height: 5,
        descriptor: { key: 'Enter', code: 'Enter' } },
    { id: 'digits', kind: 'range', label: '0-9', range: 'digits', visible: 6,
        x: 0.1568627506494522, y: 0.08888889104127884, width: 24, height: 4 },
    { id: 'letters', kind: 'range', label: 'A-Z', range: 'letters', visible: 6,
        x: 0.843137264251709, y: 0.08888889104127884, width: 24, height: 4 },
    { id: 'mode-toggle', kind: 'action', action: 'mode-toggle', label: 'Mode', x: RIGHT_COLUMN_X,
        y: MODE_BUTTON_Y, width: 5, height: 5 },
];

/** The extra column's center: one column spacing right of the left cluster's right column. */
const EXTRA_COLUMN_X = 0.1862745211;

/** The Q/E/R/F/C keys shown only in the wasd-extra layout, filling the left cluster's five rows. */
export const RTS_KEYBOARD_EXTRA_CONTROLS: readonly RtsKeyboardControl[] = [
    { id: 'q', kind: 'key', label: 'Q', x: EXTRA_COLUMN_X, y: 0.35555556416511536, width: 5, height: 5,
        descriptor: { key: 'q', code: 'KeyQ', shiftedKey: 'Q' } },
    { id: 'e', kind: 'key', label: 'E', x: EXTRA_COLUMN_X, y: 0.4888888895511627, width: 5, height: 5,
        descriptor: { key: 'e', code: 'KeyE', shiftedKey: 'E' } },
    { id: 'r', kind: 'key', label: 'R', x: EXTRA_COLUMN_X, y: 0.6222222447395325, width: 5, height: 5,
        descriptor: { key: 'r', code: 'KeyR', shiftedKey: 'R' } },
    { id: 'f', kind: 'key', label: 'F', x: EXTRA_COLUMN_X, y: 0.7555555701255798, width: 5, height: 5,
        descriptor: { key: 'f', code: 'KeyF', shiftedKey: 'F' } },
    { id: 'c', kind: 'key', label: 'C', x: EXTRA_COLUMN_X, y: 0.8888888955116272, width: 5, height: 5,
        descriptor: { key: 'c', code: 'KeyC', shiftedKey: 'C' } },
];

/** The layout including the QERFC column, shown in the wasd-extra layout. */
const RTS_KEYBOARD_WASD_EXTRA_CONTROLS: readonly RtsKeyboardControl[] = [
    ...RTS_KEYBOARD_CONTROLS,
    ...RTS_KEYBOARD_EXTRA_CONTROLS,
];

/** The number of values a range selector pages through. */
function rangeMax(control: RtsKeyboardRangeControl): number {
    return control.range === 'digits' ? 10 : 26;
}

/**
 * The visible label of one value index in a selector.
 * @param control
 * @param index
 * @returns
 */
export function rtsRangeLabel(control: RtsKeyboardRangeControl, index: number): string {
    const max = rangeMax(control);
    const value = ((index % max) + max) % max;
    if (control.range === 'digits') return String((value + 1) % 10);
    return String.fromCharCode(65 + value);
}

/**
 * The key one value index in a selector sends.
 * @param control
 * @param index
 * @returns
 */
function rangeDescriptor(control: RtsKeyboardRangeControl, index: number): RtsKeyDescriptor {
    const max = rangeMax(control);
    const value = ((index % max) + max) % max;
    if (control.range === 'digits') {
        const digit = (value + 1) % 10;
        const shifted = '!@#$%^&*()';
        return { key: String(digit), code: `Digit${digit}`, shiftedKey: shifted[(digit + 9) % 10] };
    }
    const letter = String.fromCharCode(65 + value);
    return { key: letter.toLowerCase(), code: `Key${letter}`, shiftedKey: letter };
}

/** The WASD replacement for each of the four direction keys. */
const WASD_DIRECTIONS: Record<string, { label: string; descriptor: RtsKeyDescriptor }> = {
    up: { label: 'W', descriptor: { key: 'w', code: 'KeyW', shiftedKey: 'W' } },
    left: { label: 'A', descriptor: { key: 'a', code: 'KeyA', shiftedKey: 'A' } },
    right: { label: 'D', descriptor: { key: 'd', code: 'KeyD', shiftedKey: 'D' } },
    down: { label: 'S', descriptor: { key: 's', code: 'KeyS', shiftedKey: 'S' } },
};

/** One pointer's ownership of a fixed key or pointer button. */
interface KeyPointer {
    kind: 'key';
    controlId: string;
    descriptor: RtsKeyDescriptor;
}

/** One pointer's ownership of the right-button key. */
interface PointerControlPointer {
    kind: 'pointer';
    controlId: string;
    button: number;
}

/** One pointer's ownership of the scroll-wheel key. */
interface WheelControlPointer {
    kind: 'wheel';
    controlId: string;
}

/** One pointer's ownership of a selector. */
interface RangePointer {
    kind: 'range';
    controlId: string;
    control: RtsKeyboardRangeControl;
    lastX: number;
    width: number;
    startTime: number;
    descriptor: RtsKeyDescriptor;
    scrolling: boolean;
    held: boolean;
    timer: ReturnType<typeof setTimeout> | null;
}

/** One pointer's ownership of a one-shot action button. */
interface ActionPointer {
    kind: 'action';
    controlId: string;
    longFired: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    /** The tap sequence this press is continuing, if any. */
    pair: PendingModeSequence | null;
    /** The press's local starting point, in control pixels. */
    startX: number;
    startY: number;
}

/** A run of short mode presses waiting out the tap hold for the next press. */
interface PendingModeSequence {
    /** The number of short taps completed in this sequence. */
    taps: number;
    timer: ReturnType<typeof setTimeout> | null;
    /** The press that landed inside the hold, if one is continuing the sequence. */
    press: ActionPointer | null;
}

/** A pointer's current ownership. */
type KeyboardPointer = KeyPointer | PointerControlPointer | WheelControlPointer | RangePointer | ActionPointer;

/** A selector's persistent scroll offset and pending tap release. */
interface RangeState {
    offsetSlots: number;
    tapRelease: { descriptor: RtsKeyDescriptor; timer: ReturnType<typeof setTimeout> | null } | null;
}

/**
 * The fixed RTS keyboard's input model. It presses and releases keys and the
 * right mouse button through its host, and never edits the layout.
 */
export class RtsKeyboardController {
    private readonly host: RtsKeyboardHost;
    private readonly timings: RtsKeyboardTimings;

    private readonly controls = new Map<string, RtsKeyboardControl>();
    private readonly owners = new Map<string, number>();
    private readonly pointers = new Map<number, KeyboardPointer>();
    private readonly ranges = new Map<string, RangeState>();
    /** The pointers scrolling while the wheel key is held, by pointer id, their last client Y. */
    private readonly wheelPointers = new Map<number, number>();
    private layout: RtsKeyboardKeyLayout = 'arrows';
    private style: RtsKeyboardKeyStyle = 'outline';
    private pendingModeSequence: PendingModeSequence | null = null;
    /** Vertical finger travel not yet sent as a wheel notch, positive upward. */
    private wheelCarry = 0;

    /**
     * @param host Receives the key and pointer-button events.
     * @param timings The selector timings; Winlator's by default.
     */
    constructor(host: RtsKeyboardHost, timings: RtsKeyboardTimings = RTS_KEYBOARD_TIMINGS) {
        this.host = host;
        this.timings = timings;
        for (const control of RTS_KEYBOARD_CONTROLS) this.controls.set(control.id, control);
        for (const control of RTS_KEYBOARD_EXTRA_CONTROLS) this.controls.set(control.id, control);
    }

    /**
     * The labels the four direction keys currently show.
     * @returns
     */
    keyLayout(): RtsKeyboardKeyLayout {
        return this.layout;
    }

    /**
     * The current transparent button style.
     * @returns
     */
    keyStyle(): RtsKeyboardKeyStyle {
        return this.style;
    }

    /**
     * The controls the current layout draws: the fixed layout, plus the
     * Q/E/R/F/C column in the wasd-extra layout.
     * @returns
     */
    visibleControls(): readonly RtsKeyboardControl[] {
        return this.layout === 'wasd-extra' ? RTS_KEYBOARD_WASD_EXTRA_CONTROLS : RTS_KEYBOARD_CONTROLS;
    }

    /**
     * The visible label of a fixed control, including the current WASD
     * replacement for the four direction keys.
     * @param controlId
     * @returns
     */
    controlLabel(controlId: string): string {
        const control = this.controls.get(controlId);
        if (!control) return '';
        const direction = this.layout === 'arrows' ? undefined : WASD_DIRECTIONS[controlId];
        return direction ? direction.label : control.label;
    }

    /**
     * Whether a fixed control currently owns a pointer.
     * @param controlId
     * @returns
     */
    isControlActive(controlId: string): boolean {
        return this.owners.has(controlId);
    }

    /**
     * Whether the scroll-wheel key currently holds a pointer.
     * @returns
     */
    isWheelHeld(): boolean {
        return this.owners.has(WHEEL_CONTROL_ID);
    }

    /**
     * Starts one scrolling pointer while the wheel key is held. Pointers the
     * dashboard hands in are tracked by their client Y; adding one re-baselines
     * the centroid without producing travel.
     * @param pointerId The browser pointer id.
     * @param y The pointer's client Y in pixels.
     */
    wheelGestureDown(pointerId: number, y: number): void {
        if (!this.isWheelHeld() || this.wheelPointers.has(pointerId)) return;
        this.wheelPointers.set(pointerId, y);
    }

    /**
     * Moves one scrolling pointer, sending the whole wheel notches its
     * centroid's vertical travel carries. Upward travel scrolls up; the
     * fraction of a notch is carried to the next move.
     * @param pointerId
     * @param y The pointer's client Y in pixels.
     */
    wheelGestureMove(pointerId: number, y: number): void {
        if (!this.isWheelHeld()) return;
        const previous = this.wheelPointers.get(pointerId);
        if (previous === undefined) return;
        const before = this.wheelCentroid();
        this.wheelPointers.set(pointerId, y);
        const travel = before - this.wheelCentroid();
        const carry = this.wheelCarry + travel;
        const notches = Math.trunc(carry / TOUCH_SCROLL_NOTCH_PX);
        this.wheelCarry = carry - notches * TOUCH_SCROLL_NOTCH_PX;
        if (notches !== 0) this.host.wheel(notches > 0 ? 'up' : 'down', Math.abs(notches));
    }

    /**
     * Lifts one scrolling pointer. The wheel carry resets once no scrolling
     * pointer remains.
     * @param pointerId
     */
    wheelGestureUp(pointerId: number): void {
        if (!this.wheelPointers.delete(pointerId)) return;
        if (this.wheelPointers.size === 0) this.wheelCarry = 0;
    }

    /**
     * The value index under a selector's pointer, or null when no pointer owns
     * it. The dashboard highlights only this cell.
     * @param controlId
     * @returns
     */
    rangeActiveIndex(controlId: string): number | null {
        const owner = this.owners.get(controlId);
        if (owner === undefined) return null;
        const pointer = this.pointers.get(owner);
        if (!pointer || pointer.kind !== 'range' || !(pointer.width > 0)) return null;
        const state = this.rangeState(controlId);
        const max = rangeMax(pointer.control);
        const itemSize = pointer.width / pointer.control.visible;
        let index = Math.floor(pointer.lastX / itemSize - state.offsetSlots) % max;
        if (index < 0) index += max;
        return index;
    }

    /**
     * Starts one control press. A control already owned is refused; a pointer
     * id still tracked from a release that never arrived is first forgotten.
     * @param pointerId The browser pointer id.
     * @param controlId The fixed control's id.
     * @param x The pointer's local X in the control, in pixels.
     * @param width The control's rendered width, in pixels.
     * @param y The pointer's local Y in the control, in pixels.
     * @returns Whether the press was accepted.
     */
    pointerDown(pointerId: number, controlId: string, x: number, width: number, y: number = 0): boolean {
        const control = this.controls.get(controlId);
        if (this.pointers.has(pointerId)) this.forgetPointer(pointerId);
        if (!control || this.owners.has(controlId) || this.pointers.has(pointerId)) return false;
        if (control.kind === 'key') {
            const descriptor = this.descriptorFor(control);
            this.owners.set(controlId, pointerId);
            this.pointers.set(pointerId, { kind: 'key', controlId, descriptor });
            this.host.key(descriptor, true);
            return true;
        }
        if (control.kind === 'pointer') {
            this.owners.set(controlId, pointerId);
            this.pointers.set(pointerId, { kind: 'pointer', controlId, button: control.button });
            this.host.pointerButton(control.button, true);
            return true;
        }
        if (control.kind === 'wheel') {
            this.owners.set(controlId, pointerId);
            this.pointers.set(pointerId, { kind: 'wheel', controlId });
            return true;
        }
        if (control.kind === 'action') {
            this.owners.set(controlId, pointerId);
            const pointer: ActionPointer = {
                kind: 'action', controlId, longFired: false, timer: null, pair: null, startX: x, startY: y,
            };
            pointer.timer = setTimeout((): void => {
                if (this.pointers.get(pointerId) !== pointer) return;
                pointer.timer = null;
                pointer.longFired = true;
                const pair = pointer.pair;
                pointer.pair = null;
                if (pair !== null) {
                    const taps = pair.taps;
                    this.discardPendingModeSequence(pair);
                    this.performModeAction(taps);
                }
                this.hideKeyboard();
            }, this.timings.longPressMs);
            const pending = this.pendingModeSequence;
            if (pending !== null && pending.press === null) {
                if (pending.timer !== null) {
                    clearTimeout(pending.timer);
                    pending.timer = null;
                }
                pending.press = pointer;
                pointer.pair = pending;
            }
            this.pointers.set(pointerId, pointer);
            return true;
        }
        if (!(width > 0)) return false;
        this.owners.set(controlId, pointerId);
        const state = this.rangeState(controlId);
        this.flushTapRelease(state);
        const itemSize = width / control.visible;
        const max = rangeMax(control);
        let index = Math.floor(x / itemSize - state.offsetSlots) % max;
        if (index < 0) index += max;
        const descriptor = rangeDescriptor(control, index);
        const pointer: RangePointer = {
            kind: 'range', controlId, control, lastX: x, width, startTime: performance.now(),
            descriptor, scrolling: false, held: false, timer: null,
        };
        pointer.timer = setTimeout((): void => {
            if (this.pointers.get(pointerId) !== pointer || pointer.scrolling) return;
            pointer.timer = null;
            pointer.held = true;
            this.host.key(pointer.descriptor, true);
        }, this.timings.tapMaxMs);
        this.pointers.set(pointerId, pointer);
        return true;
    }

    /**
     * Moves one pointer over a selector or the mode button. A selector follows
     * the finger once one move travels the scroll threshold and sends nothing;
     * a mode-button press that travels past the slide threshold is cancelled
     * without action.
     * @param pointerId
     * @param x The pointer's local X in the control, in pixels.
     * @param width The control's rendered width, in pixels.
     * @param y The pointer's local Y in the control, in pixels.
     */
    pointerMove(pointerId: number, x: number, width: number, y: number = 0): void {
        const pointer = this.pointers.get(pointerId);
        if (pointer?.kind === 'action') {
            const dx = x - pointer.startX;
            const dy = y - pointer.startY;
            if (dx * dx + dy * dy >= this.timings.slideSlopPx * this.timings.slideSlopPx) {
                this.abortActionPointer(pointerId);
            }
            return;
        }
        if (!pointer || pointer.kind !== 'range' || !(width > 0)) return;
        const delta = x - pointer.lastX;
        pointer.lastX = x;
        pointer.width = width;
        if (!pointer.scrolling && Math.abs(delta) >= this.timings.scrollSlopPx) {
            pointer.scrolling = true;
            if (pointer.timer !== null) {
                clearTimeout(pointer.timer);
                pointer.timer = null;
            }
        }
        if (!pointer.scrolling) return;
        const state = this.rangeState(pointer.controlId);
        const max = rangeMax(pointer.control);
        const itemSize = width / pointer.control.visible;
        state.offsetSlots += delta / itemSize;
        state.offsetSlots = ((state.offsetSlots % max) + max) % max;
    }

    /**
     * Lifts one pointer. A selector click sends press and release, a held
     * value sends its release, and a scrolled strip sends nothing.
     * @param pointerId
     * @param cancel Whether the pointer was canceled instead of lifted.
     */
    pointerUp(pointerId: number, cancel: boolean = false): void {
        const pointer = this.pointers.get(pointerId);
        if (!pointer) return;
        this.owners.delete(pointer.controlId);
        this.pointers.delete(pointerId);
        if (pointer.kind === 'key') {
            this.host.key(pointer.descriptor, false);
            return;
        }
        if (pointer.kind === 'pointer') {
            this.host.pointerButton(pointer.button, false);
            return;
        }
        if (pointer.kind === 'wheel') {
            this.clearWheelGesture();
            return;
        }
        if (pointer.kind === 'action') {
            if (pointer.timer !== null) {
                clearTimeout(pointer.timer);
                pointer.timer = null;
            }
            const pair = pointer.pair;
            pointer.pair = null;
            if (cancel) {
                if (pair !== null) {
                    const taps = pair.taps;
                    this.discardPendingModeSequence(pair);
                    this.performModeAction(taps);
                }
                return;
            }
            if (pointer.longFired) return;
            if (pair !== null) {
                pair.press = null;
                const taps = pair.taps + 1;
                if (taps >= 3) {
                    this.discardPendingModeSequence(pair);
                    this.performModeAction(3);
                } else {
                    pair.taps = taps;
                    this.schedulePendingModeSequence(pair);
                }
                return;
            }
            this.queueModeTap();
            return;
        }
        if (pointer.timer !== null) {
            clearTimeout(pointer.timer);
            pointer.timer = null;
        }
        if (cancel) {
            if (pointer.held) this.host.key(pointer.descriptor, false);
            return;
        }
        if (pointer.held) {
            this.host.key(pointer.descriptor, false);
            return;
        }
        if (pointer.scrolling) return;
        if (performance.now() - pointer.startTime >= this.timings.tapMaxMs) return;
        this.host.key(pointer.descriptor, true);
        const state = this.rangeState(pointer.controlId);
        const release = { descriptor: pointer.descriptor, timer: null as ReturnType<typeof setTimeout> | null };
        release.timer = setTimeout((): void => {
            if (state.tapRelease !== release) return;
            state.tapRelease = null;
            this.host.key(release.descriptor, false);
        }, this.timings.tapReleaseMs);
        state.tapRelease = release;
    }

    /** Cancels one pointer without a tap. */
    pointerCancel(pointerId: number): void {
        this.pointerUp(pointerId, true);
    }

    /**
     * The current display window of a selector.
     * @param controlId
     * @returns
     */
    rangeView(controlId: string): RtsRangeView {
        const control = this.controls.get(controlId);
        if (!control || control.kind !== 'range') return { from: 0, fraction: 0, max: 1, visible: 1 };
        const state = this.rangeState(controlId);
        const max = rangeMax(control);
        const scrollOffset = ((-state.offsetSlots % max) + max) % max;
        const whole = Math.floor(scrollOffset);
        return { from: whole % max, fraction: scrollOffset - whole, max, visible: control.visible };
    }

    /** Releases every held key and pointer button and cancels every timer. */
    reset(): void {
        if (this.pendingModeSequence !== null) this.discardPendingModeSequence(this.pendingModeSequence);
        for (const pointer of this.pointers.values()) {
            if (pointer.kind === 'key') {
                this.host.key(pointer.descriptor, false);
            } else if (pointer.kind === 'pointer') {
                this.host.pointerButton(pointer.button, false);
            } else if (pointer.kind === 'wheel') {
                // Holding the wheel sends nothing of its own.
            } else if (pointer.kind === 'action') {
                if (pointer.timer !== null) clearTimeout(pointer.timer);
            } else {
                if (pointer.timer !== null) clearTimeout(pointer.timer);
                if (pointer.held) this.host.key(pointer.descriptor, false);
            }
        }
        this.pointers.clear();
        this.owners.clear();
        this.clearWheelGesture();
        for (const state of this.ranges.values()) {
            if (!state.tapRelease) continue;
            if (state.tapRelease.timer !== null) clearTimeout(state.tapRelease.timer);
            this.host.key(state.tapRelease.descriptor, false);
            state.tapRelease = null;
        }
    }

    /** Starts a mode-tap sequence with one completed short press and waits for a second. */
    private queueModeTap(): void {
        const pending: PendingModeSequence = { taps: 1, timer: null, press: null };
        this.pendingModeSequence = pending;
        this.schedulePendingModeSequence(pending);
    }

    /** Waits out the tap hold for the next press, then commits the completed taps. */
    private schedulePendingModeSequence(pending: PendingModeSequence): void {
        pending.timer = setTimeout((): void => {
            if (this.pendingModeSequence !== pending || pending.press !== null) return;
            pending.timer = null;
            const taps = pending.taps;
            this.discardPendingModeSequence(pending);
            this.performModeAction(taps);
        }, this.timings.tapHoldMs);
    }

    /** Runs the action a completed short-tap sequence stands for. */
    private performModeAction(taps: number): void {
        if (taps === 1) {
            this.host.toggleInputMode();
        } else if (taps === 2) {
            this.layout = this.layout === 'arrows' ? 'wasd' : (this.layout === 'wasd' ? 'wasd-extra' : 'arrows');
            this.host.changed();
        } else if (taps === 3) {
            this.style = this.style === 'outline' ? 'filled' : 'outline';
            this.host.changed();
        }
    }

    /** Forgets a pending mode sequence without running it. */
    private discardPendingModeSequence(pending: PendingModeSequence): void {
        if (this.pendingModeSequence === pending) this.pendingModeSequence = null;
        if (pending.timer !== null) {
            clearTimeout(pending.timer);
            pending.timer = null;
        }
        if (pending.press !== null) {
            if (pending.press.pair === pending) pending.press.pair = null;
            pending.press = null;
        }
    }

    /** Hides the keyboard and releases everything the model holds. */
    private hideKeyboard(): void {
        this.host.hideKeyboard();
        this.reset();
    }

    /** Cancels one mode-button press that slid, without committing a pending sequence. */
    private abortActionPointer(pointerId: number): void {
        const pointer = this.pointers.get(pointerId);
        if (!pointer || pointer.kind !== 'action') return;
        this.owners.delete(pointer.controlId);
        this.pointers.delete(pointerId);
        if (pointer.timer !== null) clearTimeout(pointer.timer);
        const pair = pointer.pair;
        pointer.pair = null;
        if (pair !== null) this.discardPendingModeSequence(pair);
    }

    /** Forgets one pointer whose release was lost, releasing what it held without firing a mode tap. */
    private forgetPointer(pointerId: number): void {
        const pointer = this.pointers.get(pointerId);
        if (!pointer) return;
        this.owners.delete(pointer.controlId);
        this.pointers.delete(pointerId);
        if (pointer.kind === 'key') {
            this.host.key(pointer.descriptor, false);
            return;
        }
        if (pointer.kind === 'pointer') {
            this.host.pointerButton(pointer.button, false);
            return;
        }
        if (pointer.kind === 'wheel') {
            this.clearWheelGesture();
            return;
        }
        if (pointer.kind === 'action') {
            if (pointer.timer !== null) clearTimeout(pointer.timer);
            if (pointer.pair !== null) {
                const pair = pointer.pair;
                pointer.pair = null;
                this.discardPendingModeSequence(pair);
            }
            return;
        }
        if (pointer.timer !== null) clearTimeout(pointer.timer);
        if (pointer.held) this.host.key(pointer.descriptor, false);
    }

    /** Cancels every scrolling pointer and the carried fraction of a notch. */
    private clearWheelGesture(): void {
        this.wheelPointers.clear();
        this.wheelCarry = 0;
    }

    /** The average client Y of the pointers scrolling while the wheel key is held. */
    private wheelCentroid(): number {
        let total = 0;
        for (const y of this.wheelPointers.values()) total += y;
        return this.wheelPointers.size > 0 ? total / this.wheelPointers.size : 0;
    }

    private descriptorFor(control: RtsKeyboardKeyControl): RtsKeyDescriptor {
        if (this.layout !== 'arrows') {
            const direction = WASD_DIRECTIONS[control.id];
            if (direction) return direction.descriptor;
        }
        return control.descriptor;
    }

    private rangeState(controlId: string): RangeState {
        let state = this.ranges.get(controlId);
        if (!state) {
            state = { offsetSlots: 0, tapRelease: null };
            this.ranges.set(controlId, state);
        }
        return state;
    }

    private flushTapRelease(state: RangeState): void {
        if (!state.tapRelease) return;
        if (state.tapRelease.timer !== null) clearTimeout(state.tapRelease.timer);
        this.host.key(state.tapRelease.descriptor, false);
        state.tapRelease = null;
    }
}
