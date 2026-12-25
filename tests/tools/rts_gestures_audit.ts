/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * RTS gestures on the virtual clock: the new long-press,
 * multi-finger tap/hold/drag and double-tap-drag semantics, while the
 * ordinary toggle-off path stays the existing handler's.
 *
 * Prints one PASS/FAIL line per check and exits non-zero if any failed.
 * @module
 */

import { Input } from '../../web/selkies-web-core/lib/input.ts';
import { type StandIn, type VirtualTimer, standIn } from './stand_in.ts';

let failed = 0;

/** Prints one check's line and counts a failure. */
function check(label: string, ok: boolean, detail: unknown = ''): void {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  [rts-gestures] ${label}  ${String(detail)}`);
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
    setInterval: () => 0,
    clearInterval: () => {},
});
Date.now = () => now;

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

const element: StandIn<HTMLElement> = {
    style: { setProperty() {} },
    classList: { contains: () => false },
    contains: (node) => node === element,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    offsetWidth: 1280,
    offsetHeight: 720,
    focus() {},
};
Object.assign(globalThis, {
    window: {
        devicePixelRatio: 1,
        requestAnimationFrame: () => 0,
        addEventListener() {},
        removeEventListener() {},
        location: { origin: 'http://localhost' },
    } satisfies StandIn<Window>,
});
Object.assign(globalThis, {
    document: {
        createElement: () => ({ style: {}, getContext: () => ({}) }) satisfies StandIn<HTMLCanvasElement>,
        body: { appendChild() {} },
        getElementById: () => null,
        pointerLockElement: null,
        activeElement: null,
    } satisfies StandIn<Document>,
});

/** What an input sent, with when on the audit's clock. */
type Sent = Array<[at: number, message: string]>;

/** One finger of a touch event. */
interface Finger {
    identifier: number;
    clientX: number;
    clientY: number;
    screenX: number;
    screenY: number;
}

/** A fresh Input, optionally in trackpad mode, with RTS gestures on. */
function makeInput(trackpad = false, rts = true): { input: Input; sent: Sent } {
    const sent: Sent = [];
    const input = new Input(standIn<HTMLElement>(element), (msg) => sent.push([now, msg]));
    input.sendMotion = (msg) => sent.push([now, msg]);
    input.inputAttached = true;
    input.setTrackpadMode(trackpad);
    input.setRtsGestureMode(rts);
    sent.length = 0;
    return { input, sent };
}

const touch = (id: number, x: number, y: number): Finger =>
    ({ identifier: id, clientX: x, clientY: y, screenX: x, screenY: y });

/** Dispatches one touch event on the audit's virtual clock. */
function fire(input: Input, type: string, changed: Finger[], live: Finger[], stamp = now): void {
    const event = {
        type, changedTouches: changed, touches: live, target: element, timeStamp: stamp,
        preventDefault() {}, stopPropagation() {},
    };
    input._handleTouchEvent(standIn<TouchEvent>(event));
}

/** Button transitions for one wire mask bit. */
function transitions(sent: Sent, bit: number): Array<[at: number, edge: string]> {
    const out: Array<[at: number, edge: string]> = [];
    let held = false;
    for (const [t, msg] of sent) {
        const p = msg.split(',');
        if (p[0] !== 'm' && p[0] !== 'm2') continue;
        const down = (Number(p[3]) & bit) !== 0;
        if (down !== held) {
            out.push([t, down ? 'down' : 'up']);
            held = down;
        }
    }
    return out;
}

/** Whether any wire message carried a scroll/wheel mask bit. */
function scrolled(sent: Sent): boolean {
    return sent.some(([, msg]) => {
        const p = msg.split(',');
        return (p[0] === 'm' || p[0] === 'm2') && (Number(p[3]) & (8 | 16 | 64 | 128)) !== 0;
    });
}

/** Whether a motion message carried one button bit; trackpad motion must actually move. */
function movingWithButton(sent: Sent, bit: number): boolean {
    return sent.some(([, msg]) => {
        const p = msg.split(',');
        if (p[0] !== 'm' && p[0] !== 'm2') return false;
        if ((Number(p[3]) & bit) === 0) return false;
        return p[0] === 'm' || Number(p[1]) !== 0 || Number(p[2]) !== 0;
    });
}

// --- direct touch: long press holds left --------------------------------
{
    const { input, sent } = makeInput();
    const t = touch(1, 400, 300);
    fire(input, 'touchstart', [t], [t]);
    advance(749);
    const before = transitions(sent, 1);
    advance(1);
    const atHold = transitions(sent, 1);
    const moved = touch(1, 430, 300);
    fire(input, 'touchmove', [moved], [moved]);
    fire(input, 'touchend', [moved], []);
    advance(20);
    const after = transitions(sent, 1);
    check('direct: long press holds left at 750 ms, moves while held, and releases',
        before.length === 0 && atHold.length === 1 && atHold[0][1] === 'down' &&
        after.length === 2 && after[1][1] === 'up', JSON.stringify(after));
    check('direct: long press does not pulse the right button',
        transitions(sent, 4).length === 0, JSON.stringify(transitions(sent, 4)));
}

// --- direct touch: two-finger tap is right click ------------------------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    advance(10);
    fire(input, 'touchstart', [b], [a, b]);
    advance(40);
    fire(input, 'touchend', [a, b], []);
    advance(20);
    const right = transitions(sent, 4);
    check('direct: two-finger tap clicks right at the midpoint and releases',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        transitions(sent, 1).length === 0, JSON.stringify(right));
}

// --- direct touch: two-finger hold drags right --------------------------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(750);
    const held = transitions(sent, 4);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    fire(input, 'touchend', [a2, b2], []);
    advance(20);
    const all = transitions(sent, 4);
    const dragState = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '470' && p[2] === '320' && (Number(p[3]) & 4) !== 0;
    });
    check('direct: two-finger hold presses right at 750 ms and drags from the midpoint',
        held.length === 1 && held[0][1] === 'down' && all.length === 2 && all[1][1] === 'up' &&
        dragState && movingWithButton(sent, 4) && !scrolled(sent),
        JSON.stringify(all));
}

// --- direct touch: two-finger immediate move stays scroll ----------------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 400, 240);
    const b2 = touch(2, 500, 240);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    fire(input, 'touchend', [a2, b2], []);
    advance(500);
    check('direct: two-finger immediate drag still scrolls and never presses right',
        scrolled(sent) && transitions(sent, 4).length === 0, JSON.stringify(sent.filter(([, m]) => m.startsWith('m2,'))));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    fire(input, 'touchmove', [a2, b2], [a2, b2], now + 760);
    const right = transitions(sent, 4);
    fire(input, 'touchend', [a2, b2], []);
    advance(20);
    check('direct: a two-finger drag begun after 750 ms holds right and never scrolls',
        right.length === 1 && right[0][1] === 'down' && movingWithButton(sent, 4) && !scrolled(sent),
        JSON.stringify({ right, sent }));
}

// --- direct touch: three-finger tap and hold -----------------------------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(80);
    fire(input, 'touchend', [a, b, c], []);
    advance(20);
    const middleTap = transitions(sent, 2);
    check('direct: three-finger tap clicks middle',
        middleTap.length === 2 && middleTap[0][1] === 'down' && middleTap[1][1] === 'up' &&
        transitions(sent, 1).length === 0 && transitions(sent, 4).length === 0, JSON.stringify(middleTap));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(750);
    const a2 = touch(1, 410, 310);
    const b2 = touch(2, 510, 310);
    const c2 = touch(3, 460, 410);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    fire(input, 'touchend', [a2, b2, c2], []);
    advance(20);
    check('direct: three-finger hold presses middle and drags',
        transitions(sent, 2).length === 2 && transitions(sent, 2)[0][1] === 'down' &&
        transitions(sent, 2)[1][1] === 'up' && movingWithButton(sent, 2),
        JSON.stringify(transitions(sent, 2)));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    const a2 = touch(1, 420, 300);
    const b2 = touch(2, 520, 300);
    const c2 = touch(3, 470, 400);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    advance(750);
    fire(input, 'touchend', [a2, b2, c2], []);
    advance(500);
    check('direct: three-finger immediate move does nothing at all',
        transitions(sent, 1).length === 0 && transitions(sent, 2).length === 0 &&
        transitions(sent, 4).length === 0 && !scrolled(sent), JSON.stringify(sent));
}

// --- trackpad: single tap and long hold ----------------------------------
{
    const { input, sent } = makeInput(true);
    const t = touch(1, 400, 300);
    fire(input, 'touchstart', [t], [t]);
    advance(80);
    fire(input, 'touchend', [t], []);
    advance(250);
    const left = transitions(sent, 1);
    check('trackpad: single tap still clicks left at lift and releases',
        left.length === 2 && left[0][1] === 'down' && left[1][1] === 'up', JSON.stringify(left));
}
{
    const { input, sent } = makeInput(true);
    const t = touch(1, 400, 300);
    fire(input, 'touchstart', [t], [t]);
    advance(750);
    const held = transitions(sent, 1);
    const m = touch(1, 410, 300);
    fire(input, 'touchmove', [m], [m]);
    fire(input, 'touchend', [m], []);
    advance(500);
    const left = transitions(sent, 1);
    check('trackpad: long press holds left and drags, without the old right click',
        held.length === 1 && held[0][1] === 'down' && left.length === 2 && left[1][1] === 'up' &&
        transitions(sent, 4).length === 0, JSON.stringify(left));
}

// --- trackpad: two-finger tap/hold, immediate scroll ---------------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(80);
    fire(input, 'touchend', [a, b], []);
    advance(250);
    const right = transitions(sent, 4);
    check('trackpad: two-finger tap clicks right and releases within the tap window',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up', JSON.stringify(right));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(750);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    fire(input, 'touchend', [a2, b2], []);
    advance(20);
    check('trackpad: two-finger hold presses right and drags',
        transitions(sent, 4).length === 2 && transitions(sent, 4)[0][1] === 'down' &&
        transitions(sent, 4)[1][1] === 'up' && movingWithButton(sent, 4) && !scrolled(sent),
        JSON.stringify(transitions(sent, 4)));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 400, 240);
    const b2 = touch(2, 500, 240);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    fire(input, 'touchend', [a2, b2], []);
    advance(500);
    check('trackpad: two-finger immediate move still scrolls and never presses right',
        scrolled(sent) && transitions(sent, 4).length === 0, JSON.stringify(sent.filter(([, m]) => m.startsWith('m2,'))));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    fire(input, 'touchmove', [a2, b2], [a2, b2], now + 760);
    const right = transitions(sent, 4);
    fire(input, 'touchend', [a2, b2], []);
    advance(20);
    check('trackpad: a two-finger drag begun after 750 ms holds right and never scrolls',
        right.length === 1 && right[0][1] === 'down' && movingWithButton(sent, 4) && !scrolled(sent),
        JSON.stringify({ right, sent }));
}

// --- trackpad: three-finger tap and immediate move ------------------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(80);
    fire(input, 'touchend', [a, b, c], []);
    advance(250);
    check('trackpad: three-finger tap clicks middle',
        transitions(sent, 2).length === 2 && transitions(sent, 2)[0][1] === 'down' &&
        transitions(sent, 2)[1][1] === 'up', JSON.stringify(transitions(sent, 2)));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    const a2 = touch(1, 420, 300);
    const b2 = touch(2, 520, 300);
    const c2 = touch(3, 470, 400);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    advance(750);
    fire(input, 'touchend', [a2, b2, c2], []);
    advance(500);
    check('trackpad: three-finger immediate move does nothing',
        transitions(sent, 2).length === 0 && transitions(sent, 4).length === 0 &&
        transitions(sent, 1).length === 0 && !scrolled(sent), JSON.stringify(sent));
}

// --- trackpad: double-tap drag extends to right and middle ----------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(20);
    const c = touch(3, 400, 300);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [c], [c]);
    fire(input, 'touchstart', [d], [c, d]);
    const c2 = touch(3, 420, 320);
    const d2 = touch(4, 520, 320);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2, d2], []);
    advance(500);
    const right = transitions(sent, 4);
    check('trackpad: double-tap with two fingers then moving drags right',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up', JSON.stringify(right));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(50);
    fire(input, 'touchend', [a, b, c], []);
    advance(20);
    const d = touch(4, 400, 300);
    const e = touch(5, 500, 300);
    const f = touch(6, 450, 400);
    fire(input, 'touchstart', [d], [d]);
    fire(input, 'touchstart', [e], [d, e]);
    fire(input, 'touchstart', [f], [d, e, f]);
    const d2 = touch(4, 420, 320);
    const e2 = touch(5, 520, 320);
    const f2 = touch(6, 470, 420);
    fire(input, 'touchmove', [d2, e2, f2], [d2, e2, f2]);
    fire(input, 'touchend', [d2, e2, f2], []);
    advance(500);
    const middle = transitions(sent, 2);
    check('trackpad: double-tap with three fingers then moving drags middle',
        middle.length === 2 && middle[0][1] === 'down' && middle[1][1] === 'up' &&
        movingWithButton(sent, 2), JSON.stringify(middle));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(100);
    const c = touch(3, 400, 300);
    fire(input, 'touchstart', [c], [c]);
    advance(150);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [d], [c, d]);
    const beforeMove = transitions(sent, 4);
    const c2 = touch(3, 420, 320);
    const d2 = touch(4, 520, 320);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2, d2], []);
    advance(20);
    const right = transitions(sent, 4);
    check('trackpad: a two-finger double-tap picks up right and drags without a second press',
        beforeMove.length === 1 && beforeMove[0][1] === 'down' &&
        right.length === 2 && right[1][1] === 'up' && movingWithButton(sent, 4),
        JSON.stringify({ beforeMove, right }));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(100);
    const c = touch(3, 400, 300);
    fire(input, 'touchstart', [c], [c]);
    advance(200);
    const released = transitions(sent, 4);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [d], [c, d]);
    const c2 = touch(3, 400, 240);
    const d2 = touch(4, 500, 240);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2, d2], []);
    advance(20);
    const right = transitions(sent, 4);
    check('trackpad: a two-finger pickup that never completes its count releases right',
        released.length === 2 && released[0][1] === 'down' && released[1][1] === 'up' &&
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        !movingWithButton(sent, 4), JSON.stringify(right));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(20);
    const c = touch(3, 400, 300);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [c], [c]);
    fire(input, 'touchstart', [d], [c, d]);
    const c2 = touch(3, 420, 320);
    const d2 = touch(4, 520, 320);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2, d2], []);
    advance(20);
    check('trackpad: a two-finger double-tap drag sends right-button motion',
        movingWithButton(sent, 4) && transitions(sent, 4).length === 2,
        JSON.stringify(sent.filter(([, m]) => m.startsWith('m2,'))));
}

// --- trackpad: a multi-finger tap waits for every finger to lift ----------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a], [b]);
    const afterFirst = transitions(sent, 4);
    fire(input, 'touchend', [b], []);
    advance(250);
    const right = transitions(sent, 4);
    const lastLift = right.length === 2 ? right[0][0] : null;
    check('trackpad: a two-finger tap presses right only after the last of its fingers lifts',
        afterFirst.length === 0 && right.length === 2 && right[0][1] === 'down' &&
        lastLift === now - 250, JSON.stringify({ afterFirst, right }));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(50);
    fire(input, 'touchend', [a], [b, c]);
    fire(input, 'touchend', [b], [c]);
    const afterTwo = transitions(sent, 2);
    fire(input, 'touchend', [c], []);
    advance(250);
    const middle = transitions(sent, 2);
    check('trackpad: a three-finger tap presses middle only after the last finger lifts',
        afterTwo.length === 0 && middle.length === 2 && middle[0][1] === 'down' && middle[1][1] === 'up',
        JSON.stringify({ afterTwo, middle }));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a], [b]);
    fire(input, 'touchend', [b], []);
    advance(20);
    const c = touch(3, 400, 300);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [c], [c]);
    fire(input, 'touchstart', [d], [c, d]);
    const c2 = touch(3, 420, 320);
    const d2 = touch(4, 520, 320);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2], [d2]);
    fire(input, 'touchend', [d2], []);
    advance(500);
    const right = transitions(sent, 4);
    check('trackpad: asynchronous lifts do not break a two-finger double-tap right drag',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        right[1][0] > right[0][0], JSON.stringify(right));
}

// --- trackpad: moving after a multi-finger tap leaves the wait ------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(20);
    const c = touch(3, 400, 300);
    fire(input, 'touchstart', [c], [c]);
    const moved = touch(3, 430, 300);
    fire(input, 'touchmove', [moved], [moved]);
    const rightAtMove = transitions(sent, 4);
    fire(input, 'touchend', [moved], []);
    advance(300);
    const movedAfter = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm2' && Number(p[1]) > 0;
    });
    check('trackpad: moving a single finger after a right tap releases right at the tap threshold and still moves',
        rightAtMove.length === 2 && rightAtMove[1][1] === 'up' && movedAfter,
        JSON.stringify({ rightAtMove, movedAfter }));
}

// --- toggle off: the old long press still right-clicks --------------------
{
    const { input, sent } = makeInput(false, false);
    const t = touch(1, 400, 300);
    fire(input, 'touchstart', [t], [t]);
    advance(750);
    fire(input, 'touchend', [t], []);
    advance(100);
    check('off: a direct long press keeps the existing right click',
        transitions(sent, 4).length === 2 && transitions(sent, 1).length === 0,
        JSON.stringify({ right: transitions(sent, 4), left: transitions(sent, 1) }));
}

if (failed > 0) process.exitCode = 1;
