/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The fixed RTS keyboard on a virtual clock: its Winlator layout, independent
 * held keys, the wheel key's held scrolling, the mode key's tap/double-tap/hold
 * rules, and the 0-9 / A-Z selectors' tap, hold and scroll rules.
 *
 * Prints one PASS/FAIL line per check and exits non-zero if any failed.
 * @module
 */

import {
    RTS_KEYBOARD_CONTROLS, RTS_KEYBOARD_EXTRA_CONTROLS, RTS_KEYBOARD_TIMINGS,
    RtsKeyboardController, rtsRangeLabel,
    type RtsKeyDescriptor,
} from '../../web/selkies-web-core/lib/rts-keyboard.ts';
import { TRACKPAD_TAP_HOLD_MS } from '../../web/selkies-web-core/lib/input.ts';
import type { VirtualTimer } from './stand_in.ts';

let failed = 0;

/** Prints one check's line and counts a failure. */
function check(label: string, ok: boolean, detail: unknown = ''): void {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  [rts-keyboard] ${label}  ${String(detail)}`);
}

let now = 1000;
let timers: VirtualTimer[] = [];
let timerSeq = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true });
Object.assign(globalThis, {
    setTimeout: (fn: () => void, ms = 0) => {
        const id = ++timerSeq;
        timers.push({ id, at: now + Math.max(0, ms), fn });
        return id;
    },
    clearTimeout: (id: number) => { timers = timers.filter((t) => t.id !== id); },
});

/** Runs every timer due within `ms`, in order, then leaves the clock there. */
function advance(ms: number): void {
    const end = now + ms;
    for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
    }
    now = end;
}

/** One event the model emitted. */
type Event = { at: number } & (
    | { kind: 'key'; descriptor: RtsKeyDescriptor; down: boolean }
    | { kind: 'button'; button: number; down: boolean }
    | { kind: 'wheel'; direction: 'up' | 'down'; magnitude: number }
    | { kind: 'mode' }
    | { kind: 'hide' }
);

/** A fresh controller and what it emitted. */
function makeController(): { controller: RtsKeyboardController; events: Event[]; changes: number[] } {
    const events: Event[] = [];
    const changes: number[] = [];
    const controller = new RtsKeyboardController({
        key: (descriptor, down) => { events.push({ at: now, kind: 'key', descriptor, down }); },
        pointerButton: (button, down) => { events.push({ at: now, kind: 'button', button, down }); },
        wheel: (direction, magnitude) => { events.push({ at: now, kind: 'wheel', direction, magnitude }); },
        toggleInputMode: () => { events.push({ at: now, kind: 'mode' }); },
        hideKeyboard: () => { events.push({ at: now, kind: 'hide' }); },
        changed: () => { changes.push(now); },
    });
    return { controller, events, changes };
}

// --- fixed layout ---------------------------------------------------------
{
    const ids = new Set(RTS_KEYBOARD_CONTROLS.map((control) => control.id));
    const digits = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'digits');
    const letters = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'letters');
    const rightMouse = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'mouse-right');
    const middleMouse = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'mouse-middle');
    const backspace = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'backspace');
    const wheel = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'mouse-wheel');
    const modeToggle = RTS_KEYBOARD_CONTROLS.find((control) => control.id === 'mode-toggle');
    check('layout: has the fixed Winlator controls, the wheel key, both selectors and the mouse keys',
        RTS_KEYBOARD_CONTROLS.length === 19 && ids.has('esc') && ids.has('del') && ids.has('tab') &&
        ids.has('up') && ids.has('left') && ids.has('right') && ids.has('shift') && ids.has('down') &&
        ids.has('ctrl') && ids.has('alt') && ids.has('mouse-right') && ids.has('backspace') &&
        ids.has('space') && ids.has('enter') && ids.has('mouse-middle') && ids.has('mouse-wheel') &&
        ids.has('mode-toggle') &&
        digits?.kind === 'range' && letters?.kind === 'range' &&
        rightMouse?.kind === 'pointer' && rightMouse.button === 2 &&
        middleMouse?.kind === 'pointer' && middleMouse.button === 1 &&
        wheel?.kind === 'wheel' && modeToggle?.kind === 'action',
        `${RTS_KEYBOARD_CONTROLS.length} controls`);
    check('layout: the digits selector starts at 1 and the letters selector at A',
        digits?.kind === 'range' && rtsRangeLabel(digits, 0) === '1' && rtsRangeLabel(digits, 9) === '0' &&
        letters?.kind === 'range' && rtsRangeLabel(letters, 0) === 'A' && rtsRangeLabel(letters, 25) === 'Z',
        digits?.kind === 'range' ? `${rtsRangeLabel(digits, 0)}..${rtsRangeLabel(digits, 9)}` : '');
    const viewportW = 1600;
    const viewportH = 900;
    const geometry = (control: { x: number; y: number; width: number; height: number }): {
        top: number; bottom: number; right: number;
    } => {
        const width = control.width / 100 * viewportW;
        const height = control.height / 100 * viewportW;
        return {
            top: control.y * viewportH - height / 2,
            bottom: control.y * viewportH + height / 2,
            right: control.x * viewportW + width / 2,
        };
    };
    if (letters && letters.kind === 'range' && modeToggle && rightMouse && middleMouse && backspace) {
        const selector = geometry(letters);
        const mode = geometry(modeToggle);
        const rowGap = geometry(rightMouse).top - geometry(middleMouse).bottom;
        const modeGap = mode.top - selector.bottom;
        check('layout: the mode switch sits below the letters selector, right-aligned with the button column and one row gap below',
            Math.abs(modeGap - rowGap) < 0.01 && Math.abs(mode.right - geometry(backspace).right) < 0.01 &&
            Math.abs(modeToggle.x - backspace.x) < 1e-9 && Math.abs(modeToggle.width - backspace.width) < 1e-9,
            JSON.stringify({ modeGap, rowGap, modeRight: mode.right, backspaceRight: geometry(backspace).right }));
    } else {
        check('layout: the mode switch sits below the letters selector, right-aligned with the button column and one row gap below', false);
    }
}
{
    const extras = RTS_KEYBOARD_EXTRA_CONTROLS;
    const rowIds = ['esc', 'tab', 'left', 'shift', 'ctrl'];
    const rowYs = rowIds.map((id) => RTS_KEYBOARD_CONTROLS.find((control) => control.id === id)?.y);
    check('layout: the QERFC extra column fills five existing rows to the right of the left cluster',
        extras.length === 5 &&
        extras.map((control) => control.label).join('') === 'QERFC' &&
        extras.every((control, index) => control.kind === 'key' &&
            Math.abs(control.x - 0.1862745211) < 1e-9 && control.y === rowYs[index]) &&
        extras.every((control, index) => control.kind === 'key' &&
            control.descriptor.key === extras[index].label.toLowerCase() &&
            control.descriptor.code === `Key${extras[index].label}` &&
            control.descriptor.shiftedKey === extras[index].label),
        JSON.stringify(extras));
}

// --- independent key holds and the right mouse key -----------------------
{
    const { controller, events } = makeController();
    check('keys: a second pointer cannot take a held key',
        controller.pointerDown(1, 'esc', 10, 50) && !controller.pointerDown(2, 'esc', 10, 50), '');
    controller.pointerDown(2, 'enter', 10, 50);
    controller.pointerMove(1, 999, 50);
    controller.pointerUp(1);
    controller.pointerUp(2);
    check('keys: sliding off a key keeps it held until its own lift',
        events.length === 4 && events[0].kind === 'key' && events[0].down &&
        events[0].descriptor.code === 'Escape' && events[1].kind === 'key' && events[1].down &&
        events[1].descriptor.code === 'Enter' && events[2].kind === 'key' && !events[2].down &&
        events[2].descriptor.code === 'Escape' && events[3].kind === 'key' && !events[3].down &&
        events[3].descriptor.code === 'Enter', JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-right', 10, 50);
    controller.pointerUp(1);
    check('mouse: the right-button key presses and releases the pointer button',
        events.length === 2 && events[0].kind === 'button' && events[0].button === 2 && events[0].down &&
        events[1].kind === 'button' && events[1].button === 2 && !events[1].down, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-middle', 10, 50);
    controller.pointerUp(1);
    check('mouse: the new middle-button key presses and releases pointer button 1',
        events.length === 2 && events[0].kind === 'button' && events[0].button === 1 && events[0].down &&
        events[1].kind === 'button' && events[1].button === 1 && !events[1].down, JSON.stringify(events));
}

// --- wheel key: a plain press sends nothing; another pointer's vertical travel scrolls while held ---
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.pointerUp(1);
    check('wheel: a plain press and release sends nothing and leaves the wheel unheld',
        events.length === 0 && !controller.isWheelHeld(), JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.wheelGestureDown(2, 500);
    controller.wheelGestureMove(2, 470);
    const beforeThreshold = events.length;
    controller.wheelGestureMove(2, 440);
    controller.wheelGestureUp(2);
    check('wheel: upward travel sends wheel-up notches after the shared notch distance',
        beforeThreshold === 0 && events.length === 1 && events[0].kind === 'wheel' &&
        events[0].direction === 'up' && events[0].magnitude === 1, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.wheelGestureDown(2, 400);
    controller.wheelGestureMove(2, 370);
    controller.wheelGestureMove(2, 410);
    controller.wheelGestureMove(2, 460);
    check('wheel: downward travel sends wheel-down notches',
        events.length === 1 && events[0].kind === 'wheel' && events[0].direction === 'down' &&
        events[0].magnitude === 1, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.wheelGestureDown(2, 100);
    controller.wheelGestureDown(3, 200);
    controller.wheelGestureMove(2, 40);
    const onePointerMoved = events.length;
    controller.wheelGestureMove(2, 0);
    const bothMoved = events.length;
    controller.wheelGestureUp(2);
    controller.wheelGestureUp(3);
    check('wheel: two scrolling pointers travel by their centroid, so one finger moves half as far',
        onePointerMoved === 0 && bothMoved === 1 && events[0]?.kind === 'wheel' &&
        events[0].direction === 'up', JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.wheelGestureDown(2, 500);
    controller.wheelGestureMove(2, 440);
    controller.pointerUp(1);
    const beforeMove = events.length;
    controller.wheelGestureMove(2, 300);
    controller.pointerDown(3, 'mouse-wheel', 10, 50);
    controller.pointerUp(3);
    check('wheel: releasing the wheel cancels scrolling pointers and ignores their later moves',
        beforeMove === 1 && events.length === 1 && !controller.isWheelHeld(), JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mouse-wheel', 10, 50);
    controller.wheelGestureDown(2, 500);
    controller.wheelGestureMove(2, 440);
    controller.reset();
    controller.wheelGestureMove(2, 300);
    check('wheel: reset releases the wheel and clears its scrolling pointers',
        events.length === 1 && !controller.isWheelHeld(), JSON.stringify(events));
}

// --- mode button: tap switches touch/trackpad, double tap cycles layout, triple tap switches style, hold hides ---
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    advance(100);
    controller.pointerUp(1);
    advance(hold - 1);
    const early = events.length;
    advance(1);
    check('mode: a lone tap waits out the shared tap hold, then toggles touch/trackpad once',
        hold === TRACKPAD_TAP_HOLD_MS && early === 0 && events.length === 1 && events[0].kind === 'mode' &&
        controller.keyLayout() === 'arrows' && changes.length === 0,
        JSON.stringify({ events, wasd: controller.keyLayout() === 'wasd' }));
}
{
    const { controller, events } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    advance(hold - 1);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    advance(hold);
    check('mode: a second short tap inside the hold switches the layout to WASD without switching input mode or hiding',
        events.filter((event) => event.kind === 'hide').length === 0 &&
        events.filter((event) => event.kind === 'mode').length === 0 &&
        controller.keyLayout() === 'wasd', JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    advance(hold);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    advance(hold);
    check('mode: a press starting after the hold is another single tap',
        events.filter((event) => event.kind === 'mode').length === 2 &&
        events.filter((event) => event.kind === 'hide').length === 0, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    advance(50);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    advance(750);
    controller.pointerUp(2);
    check('mode: a second press that becomes a long press keeps the first tap and hides the keyboard',
        events.filter((event) => event.kind === 'mode').length === 1 &&
        events.filter((event) => event.kind === 'hide').length === 1 && controller.keyLayout() === 'arrows',
        JSON.stringify({ events, wasd: controller.keyLayout() === 'wasd' }));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    advance(50);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerCancel(2);
    check('mode: a canceled second press keeps the first tap and does not hide or switch layout',
        events.filter((event) => event.kind === 'mode').length === 1 &&
        events.filter((event) => event.kind === 'hide').length === 0 && controller.keyLayout() === 'arrows',
        JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    controller.reset();
    advance(RTS_KEYBOARD_TIMINGS.tapHoldMs);
    check('mode: reset clears a pending single tap',
        events.length === 0, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(3, 'esc', 10, 50);
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    advance(50);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    advance(750);
    controller.pointerUp(2);
    const released = events.find((event) => event.kind === 'key' && !event.down);
    check('mode: holding the mode switch hides and releases another held key',
        events.filter((event) => event.kind === 'hide').length === 1 &&
        released?.kind === 'key' && released.descriptor.code === 'Escape', JSON.stringify(events));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    advance(hold);
    const modeEvents = events.filter((event) => event.kind === 'mode').length;
    const labels = ['up', 'left', 'right', 'down'].map((id) => controller.controlLabel(id));
    check('mode: a double short tap waits out the extra tap window, then switches arrows to WASD without a mode toggle or hide',
        controller.keyLayout() === 'wasd' && changes.length === 1 && modeEvents === 0 &&
        events.filter((event) => event.kind === 'hide').length === 0 && labels.join('') === 'WADS',
        JSON.stringify({ labels, changes, modeEvents }));
    controller.pointerDown(2, 'up', 10, 50);
    controller.pointerUp(2);
    const key = events.find((event) => event.kind === 'key' && event.down);
    controller.reset();
    check('mode: WASD keys send their letter descriptors and reset keeps the in-memory mode',
        key?.kind === 'key' && key.descriptor.code === 'KeyW' && key.descriptor.key === 'w' &&
        controller.keyLayout() === 'wasd', JSON.stringify(key));
    const fresh = makeController().controller;
    check('mode: the WASD layout is not persisted in a new controller',
        fresh.keyLayout() === 'arrows' && fresh.controlLabel('up') === '↑', fresh.controlLabel('up'));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    const doubleTap = (first: number, second: number): void => {
        controller.pointerDown(first, 'mode-toggle', 10, 50);
        controller.pointerUp(first);
        controller.pointerDown(second, 'mode-toggle', 10, 50);
        controller.pointerUp(second);
        advance(hold);
    };
    doubleTap(1, 2);
    const wasdLabels = ['up', 'left', 'right', 'down'].map((id) => controller.controlLabel(id));
    doubleTap(3, 4);
    const extraVisible = controller.visibleControls();
    const extraLabels = ['q', 'e', 'r', 'f', 'c'].map((id) => controller.controlLabel(id));
    controller.pointerDown(9, 'q', 10, 50);
    controller.pointerUp(9);
    const qKey = events.find((event) => event.kind === 'key' && event.down && event.descriptor.code === 'KeyQ');
    doubleTap(5, 6);
    check('mode: double taps cycle arrows -> wasd -> wasd-extra -> arrows, showing QERFC only in wasd-extra',
        wasdLabels.join('') === 'WADS' && controller.keyLayout() === 'arrows' &&
        extraLabels.join('') === 'QERFC' && extraVisible.length === 24 &&
        ['q', 'e', 'r', 'f', 'c'].every((id) => extraVisible.some((control) => control.id === id)) &&
        qKey?.kind === 'key' && qKey.descriptor.key === 'q' && qKey.descriptor.code === 'KeyQ' &&
        qKey.descriptor.shiftedKey === 'Q' &&
        controller.visibleControls().length === 19 &&
        !controller.visibleControls().some((control) => control.id === 'q') &&
        controller.controlLabel('up') === '↑' && changes.length === 3,
        JSON.stringify({ wasdLabels, extraLabels, changes, qKey }));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    const tap = (id: number): void => {
        controller.pointerDown(id, 'mode-toggle', 10, 50);
        controller.pointerUp(id);
    };
    tap(1);
    advance(20);
    tap(2);
    advance(20);
    tap(3);
    const dark = controller.keyStyle() === 'filled';
    advance(hold);
    const wasdAfterWindow = controller.keyLayout() === 'wasd';
    check('mode: three short taps switch the button style without switching layout, input mode, or hiding',
        dark && controller.keyStyle() === 'filled' && !wasdAfterWindow &&
        events.filter((event) => event.kind === 'mode').length === 0 &&
        events.filter((event) => event.kind === 'hide').length === 0 && changes.length === 1,
        JSON.stringify({ theme: controller.keyStyle(), wasd: wasdAfterWindow, changes, events }));
    tap(4);
    advance(20);
    tap(5);
    advance(20);
    tap(6);
    check('mode: another three short taps switch the button style back to outline',
        controller.keyStyle() === 'outline' && controller.keyLayout() === 'arrows' && changes.length === 2,
        JSON.stringify({ theme: controller.keyStyle(), wasd: controller.keyLayout() === 'wasd', changes }));
}
{
    const { controller, events, changes } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    advance(50);
    controller.pointerDown(3, 'mode-toggle', 10, 50);
    advance(750);
    controller.pointerUp(3);
    check('mode: a third press that becomes a long press commits the layout cycle and hides the keyboard',
        controller.keyLayout() === 'wasd' && controller.keyStyle() === 'outline' &&
        events.filter((event) => event.kind === 'hide').length === 1 &&
        events.filter((event) => event.kind === 'mode').length === 0 && changes.length === 1,
        JSON.stringify({ events, wasd: controller.keyLayout() === 'wasd', changes }));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    controller.pointerDown(3, 'mode-toggle', 10, 50);
    controller.pointerCancel(3);
    advance(hold);
    check('mode: a canceled third press commits the layout cycle without hiding or switching style',
        controller.keyLayout() === 'wasd' && controller.keyStyle() === 'outline' &&
        events.filter((event) => event.kind === 'hide').length === 0 &&
        events.filter((event) => event.kind === 'mode').length === 0 && changes.length === 1,
        JSON.stringify({ events, wasd: controller.keyLayout() === 'wasd', changes }));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50);
    controller.pointerUp(2);
    controller.reset();
    advance(hold);
    check('mode: reset clears a pending double tap without cycling the layout',
        events.length === 0 && changes.length === 0 && controller.keyLayout() === 'arrows',
        JSON.stringify({ events, changes }));
}
{
    const { controller } = makeController();
    const tap = (id: number): void => {
        controller.pointerDown(id, 'mode-toggle', 10, 50);
        controller.pointerUp(id);
    };
    tap(1);
    advance(20);
    tap(2);
    advance(20);
    tap(3);
    controller.reset();
    const fresh = makeController().controller;
    check('mode: reset keeps the chosen button style and a new controller starts outline',
        controller.keyStyle() === 'filled' && fresh.keyStyle() === 'outline',
        `${controller.keyStyle()} / ${fresh.keyStyle()}`);
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50);
    advance(749);
    const before = events.length;
    advance(1);
    controller.pointerUp(1);
    check('mode: holding the mode switch hides it at the long-press threshold, without switching layout or input mode',
        before === 0 && events.length === 1 && events[0].kind === 'hide' && controller.keyLayout() === 'arrows',
        JSON.stringify(events));
}
{
    const { controller, events, changes } = makeController();
    controller.pointerDown(1, 'mode-toggle', 10, 50, 10);
    controller.pointerMove(1, 10, 50, 25);
    const active = controller.isControlActive('mode-toggle');
    controller.pointerUp(1);
    advance(750);
    check('mode: sliding a press cancels it without switching input mode, layout, style, hiding, or highlighting',
        !active && events.length === 0 && changes.length === 0 &&
        controller.keyLayout() === 'arrows' && controller.keyStyle() === 'outline',
        JSON.stringify({ active, events, layout: controller.keyLayout(), style: controller.keyStyle() }));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50, 10);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50, 10);
    controller.pointerMove(2, 10, 50, 25);
    controller.pointerUp(2);
    advance(hold);
    check('mode: sliding the second press discards a pending single tap without switching input mode',
        events.length === 0 && changes.length === 0 && controller.keyLayout() === 'arrows',
        JSON.stringify({ events, changes }));
}
{
    const { controller, events, changes } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50, 10);
    controller.pointerUp(1);
    controller.pointerDown(2, 'mode-toggle', 10, 50, 10);
    controller.pointerUp(2);
    controller.pointerDown(3, 'mode-toggle', 10, 50, 10);
    controller.pointerMove(3, 10, 50, 25);
    controller.pointerUp(3);
    advance(hold);
    check('mode: sliding the third press discards a pending double tap without switching layout',
        events.length === 0 && changes.length === 0 && controller.keyLayout() === 'arrows',
        JSON.stringify({ events, changes }));
}
{
    const { controller, events } = makeController();
    const hold = RTS_KEYBOARD_TIMINGS.tapHoldMs;
    controller.pointerDown(1, 'mode-toggle', 10, 50, 10);
    controller.pointerMove(1, 12, 50, 14);
    controller.pointerUp(1);
    advance(hold);
    check('mode: a jitter under the slide threshold remains a normal single tap',
        events.length === 1 && events[0].kind === 'mode', JSON.stringify(events));
}

// --- a pointer id reused after a lost release releases its old key instead of sticking ---
{
    const { controller, events } = makeController();
    controller.pointerDown(5, 'esc', 10, 50);
    const accepted = controller.pointerDown(5, 'enter', 10, 50);
    const released = events.find((event) => event.kind === 'key' && !event.down);
    controller.pointerUp(5);
    check('stale pointer: a new press with a still-held pointer id releases its old key and is accepted',
        accepted && released?.kind === 'key' && released.descriptor.code === 'Escape' &&
        events.some((event) => event.kind === 'key' && event.down && event.descriptor.code === 'Enter'),
        JSON.stringify(events));
}

// --- active state drives per-control and per-cell highlighting ------------
{
    const { controller } = makeController();
    controller.pointerDown(1, 'esc', 10, 50);
    const keyActive = controller.isControlActive('esc');
    controller.pointerUp(1);
    const keyInactive = controller.isControlActive('esc');
    controller.pointerDown(2, 'digits', 110, 600);
    const rangeActive = controller.rangeActiveIndex('digits');
    const rangeOwned = controller.isControlActive('digits');
    controller.pointerUp(2);
    check('active: a key highlights itself while held and a selector highlights only its pressed cell',
        keyActive && !keyInactive && rangeOwned && rangeActive === 1 && controller.rangeActiveIndex('digits') === null,
        JSON.stringify({ keyActive, keyInactive, rangeActive, rangeOwned }));
}

// --- selector tap, hold and scroll ---------------------------------------
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'digits', 10, 600);
    controller.pointerUp(1);
    const down = events.length === 1 && events[0].kind === 'key' && events[0].down;
    advance(29);
    const before = events.length;
    advance(1);
    check('selector: a tap under 200 ms presses digit 1 and releases it 30 ms later',
        down && before === 1 && events.length === 2 && events[1].kind === 'key' && !events[1].down &&
        events[0].kind === 'key' && events[0].descriptor.code === 'Digit1' &&
        events[0].descriptor.shiftedKey === '!', JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'digits', 10, 600);
    advance(199);
    const before = events.length;
    advance(1);
    const held = events.length === 1 && events[0].kind === 'key' && events[0].down;
    advance(100);
    controller.pointerUp(1);
    check('selector: holding 200 ms presses the chosen value and keeps it until lift',
        before === 0 && held && events.length === 2 && events[1].kind === 'key' && !events[1].down,
        JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'digits', 10, 600);
    advance(50);
    controller.pointerMove(1, 30, 600);
    controller.pointerMove(1, 60, 600);
    controller.pointerUp(1);
    advance(300);
    const view = controller.rangeView('digits');
    check('selector: scrolling sends nothing and leaves the strip where the finger left it',
        events.length === 0 && view.max === 10 && view.visible === 6 &&
        !(view.from === 0 && view.fraction === 0), JSON.stringify(view));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'digits', 10, 600);
    advance(200);
    controller.pointerMove(1, 30, 600);
    controller.pointerUp(1);
    advance(100);
    check('selector: scrolling after the hold already pressed a key only releases that key on lift, never a new value',
        events.length === 2 && events[0].kind === 'key' && events[0].down && events[1].kind === 'key' &&
        !events[1].down && events[0].kind === 'key' && events[1].kind === 'key' &&
        events[0].descriptor.code === events[1].descriptor.code, JSON.stringify(events));
}
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'letters', 10, 600);
    controller.pointerUp(1);
    advance(30);
    check('selector: the right selector sends A, not a digit',
        events.length === 2 && events[0].kind === 'key' && events[0].down &&
        events[0].descriptor.code === 'KeyA' && events[0].descriptor.key === 'a' &&
        events[0].descriptor.shiftedKey === 'A', JSON.stringify(events));
}

// --- reset releases held keys and pending tap releases -------------------
{
    const { controller, events } = makeController();
    controller.pointerDown(1, 'ctrl', 10, 50);
    controller.pointerDown(2, 'digits', 10, 600);
    advance(200);
    controller.reset();
    controller.pointerUp(1);
    controller.pointerUp(2);
    const ups = events.filter((event) => event.kind === 'key' && !event.down);
    check('reset: releases a held modifier and a held selector value, and later lifts are no-ops',
        ups.length === 2 && events.length === 4, JSON.stringify(events));
}

if (failed > 0) process.exitCode = 1;
