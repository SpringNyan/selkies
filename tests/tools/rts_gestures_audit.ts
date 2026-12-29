/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * RTS gestures on the virtual clock: one-, two- and three-finger tap, hold
 * and drag behavior in direct touch and trackpad mode, including the handoff
 * back to the ordinary handlers for scrolling and pinching.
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

// --- direct touch: multi-finger taps follow the single window ------------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(400);
    fire(input, 'touchend', [a, b], []);
    advance(20);
    const right = transitions(sent, 4);
    check('direct: a two-finger tap lifted at 400 ms clicks right',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up',
        JSON.stringify(right));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(400);
    fire(input, 'touchend', [a, b, c], []);
    advance(20);
    const middle = transitions(sent, 2);
    check('direct: a three-finger tap lifted at 400 ms clicks middle',
        middle.length === 2 && middle[0][1] === 'down' && middle[1][1] === 'up',
        JSON.stringify(middle));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(100);
    fire(input, 'touchend', [b], [a]);
    advance(40);
    fire(input, 'touchend', [a], []);
    advance(20);
    const right = transitions(sent, 4);
    const midpoint = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '450' && p[2] === '300' && (Number(p[3]) & 4) !== 0;
    });
    check('direct: a two-finger tap lifted one finger at a time clicks right at the midpoint',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' && midpoint,
        JSON.stringify(sent));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    advance(80);
    fire(input, 'touchend', [c], [a, b]);
    advance(20);
    fire(input, 'touchend', [b], [a]);
    advance(20);
    fire(input, 'touchend', [a], []);
    advance(20);
    const middle = transitions(sent, 2);
    const midpoint = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '450' && p[2] === '300' && (Number(p[3]) & 2) !== 0;
    });
    check('direct: a three-finger tap lifted one finger at a time clicks middle at the midpoint',
        middle.length === 2 && middle[0][1] === 'down' && middle[1][1] === 'up' && midpoint,
        JSON.stringify(sent));
}
{
    const { input, sent } = makeInput();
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
    const right = transitions(sent, 4);
    check('direct: two-finger hold presses right and drags from the midpoint',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        movingWithButton(sent, 4) && !scrolled(sent), JSON.stringify(right));
}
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
    check('direct: two-finger immediate drag stays scroll and never presses right',
        scrolled(sent) && transitions(sent, 4).length === 0, JSON.stringify(sent));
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
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a], [b]);
    advance(20);
    const b2 = touch(2, 530, 300);
    fire(input, 'touchmove', [b2], [b2]);
    const moving = transitions(sent, 4);
    const dragged = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '530' && p[2] === '300' && (Number(p[3]) & 4) !== 0;
    });
    fire(input, 'touchend', [b2], []);
    advance(20);
    const right = transitions(sent, 4);
    check('direct: a two-finger tap with one finger lifted drags right when the rest moves',
        moving.length === 1 && moving[0][1] === 'down' &&
        right.length === 2 && right[1][1] === 'up' && movingWithButton(sent, 4) && dragged,
        JSON.stringify({ right, sent }));
}

// --- direct touch: drag button stays locked through finger changes -------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    fire(input, 'touchstart', [a], [a]);
    const a2 = touch(1, 420, 300);
    fire(input, 'touchmove', [a2], [a2]);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [b], [a2, b]);
    const a3 = touch(1, 430, 310);
    const b2 = touch(2, 510, 310);
    fire(input, 'touchmove', [a3, b2], [a3, b2]);
    fire(input, 'touchend', [b2], [a3]);
    fire(input, 'touchend', [a3], []);
    advance(20);
    const midpoint = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '460' && p[2] === '300' && (Number(p[3]) & 1) !== 0;
    });
    const reduced = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm' && p[1] === '430' && p[2] === '310' && (Number(p[3]) & 1) !== 0;
    });
    check('direct: one-finger drag adding and losing a second finger keeps left and midpoint',
        midpoint && reduced && transitions(sent, 1).length === 2 &&
        transitions(sent, 4).length === 0 && !scrolled(sent), JSON.stringify(sent));
}
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(750);
    fire(input, 'touchend', [a], [b]);
    const b2 = touch(2, 530, 320);
    fire(input, 'touchmove', [b2], [b2]);
    fire(input, 'touchend', [b2], []);
    advance(20);
    const right = transitions(sent, 4);
    check('direct: two-finger hold losing one finger keeps dragging right from the rest',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        movingWithButton(sent, 4) && !scrolled(sent), JSON.stringify(right));
}

// --- direct touch: three-finger tap, hold and immediate movement ---------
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
        middleTap.length === 2 && middleTap[0][1] === 'down' && middleTap[1][1] === 'up',
        JSON.stringify(middleTap));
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
        transitions(sent, 2).length === 2 && movingWithButton(sent, 2),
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
    const a2 = touch(1, 415, 300);
    const b2 = touch(2, 515, 300);
    const c2 = touch(3, 465, 400);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    fire(input, 'touchend', [a2], [b2, c2]);
    const b3 = touch(2, 535, 310);
    const c3 = touch(3, 485, 410);
    fire(input, 'touchmove', [b3, c3], [b3, c3]);
    fire(input, 'touchend', [b3], [c3]);
    fire(input, 'touchend', [c3], []);
    advance(800);
    check('direct: three-finger immediate movement drags middle down to one finger',
        transitions(sent, 2).length === 2 && transitions(sent, 1).length === 0 &&
        transitions(sent, 4).length === 0 && movingWithButton(sent, 2) && !scrolled(sent),
        JSON.stringify(sent));
}

// --- direct touch: original scroll path and single-finger scroll ---------
{
    const { input, sent } = makeInput();
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 400, 240);
    const b2 = touch(2, 500, 240);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    const scrolledBefore = scrolled(sent);
    fire(input, 'touchend', [a2], [b2]);
    const b3 = touch(2, 500, 180);
    fire(input, 'touchmove', [b3], [b3]);
    fire(input, 'touchend', [b3], []);
    advance(20);
    check('direct: lifting one finger of an RTS scroll continues as the original left drag',
        scrolledBefore && transitions(sent, 1).length === 2 && transitions(sent, 4).length === 0,
        JSON.stringify(sent));
}
{
    const { input, sent } = makeInput();
    input.setTouchScrollMode(true);
    sent.length = 0;
    const a = touch(1, 400, 300);
    fire(input, 'touchstart', [a], [a]);
    const a2 = touch(1, 400, 240);
    fire(input, 'touchmove', [a2], [a2]);
    const a3 = touch(1, 400, 180);
    fire(input, 'touchmove', [a3], [a3]);
    fire(input, 'touchend', [a3], []);
    advance(20);
    check('direct: RTS single-finger scroll mode stays the ordinary scroll',
        scrolled(sent) && transitions(sent, 1).length === 0 &&
        transitions(sent, 2).length === 0 && transitions(sent, 4).length === 0,
        JSON.stringify(sent));
}
for (const trackpad of [false, true]) {
    const { input, sent } = makeInput(trackpad);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 390, 300);
    const b2 = touch(2, 510, 300);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    fire(input, 'touchend', [a2, b2], []);
    advance(20);
    const pinched = sent.some(([, msg]) => msg.startsWith('kd,')) &&
        sent.some(([, msg]) => msg.startsWith('ku,')) && scrolled(sent);
    check(`${trackpad ? 'trackpad' : 'direct'}: two-finger spacing stays the ordinary pinch`,
        pinched && transitions(sent, 1).length === 0, JSON.stringify(sent));
}

// --- trackpad: taps, holds and immediate movement ------------------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    fire(input, 'touchstart', [c], [a, b, c]);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    const c2 = touch(3, 470, 420);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    const moving = transitions(sent, 2);
    fire(input, 'touchend', [a2], [b2, c2]);
    const b3 = touch(2, 540, 330);
    const c3 = touch(3, 490, 430);
    fire(input, 'touchmove', [b3, c3], [b3, c3]);
    fire(input, 'touchend', [b3], [c3]);
    fire(input, 'touchend', [c3], []);
    advance(20);
    const middle = transitions(sent, 2);
    check('trackpad: three-finger immediate movement drags middle down to one finger',
        moving.length === 1 && moving[0][1] === 'down' && middle.length === 2 &&
        middle[1][1] === 'up' && movingWithButton(sent, 2) &&
        transitions(sent, 1).length === 0 && transitions(sent, 4).length === 0 &&
        !scrolled(sent), JSON.stringify(sent));
}
{
    const { input, sent } = makeInput(true);
    const t = touch(1, 400, 300);
    fire(input, 'touchstart', [t], [t]);
    advance(80);
    fire(input, 'touchend', [t], []);
    advance(250);
    const left = transitions(sent, 1);
    check('trackpad: single tap clicks left at lift and releases',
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
    check('trackpad: long press holds left and drags without a right click',
        held.length === 1 && held[0][1] === 'down' && left.length === 2 && left[1][1] === 'up' &&
        transitions(sent, 4).length === 0, JSON.stringify(left));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(400);
    fire(input, 'touchend', [a, b], []);
    advance(200);
    const right = transitions(sent, 4);
    check('trackpad: a two-finger tap lifted at 400 ms clicks right',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up',
        JSON.stringify(right));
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
        transitions(sent, 4).length === 2 && movingWithButton(sent, 4) && !scrolled(sent),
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
    check('trackpad: two-finger immediate move stays scroll and never presses right',
        scrolled(sent) && transitions(sent, 4).length === 0, JSON.stringify(sent));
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
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a], [b]);
    const b2 = touch(2, 530, 300);
    fire(input, 'touchmove', [b2], [b2]);
    const moving = transitions(sent, 4);
    fire(input, 'touchend', [b2], []);
    advance(20);
    check('trackpad: a two-finger tap with one finger lifted drags right when the rest moves',
        moving.length === 1 && moving[0][1] === 'down' &&
        transitions(sent, 4).length === 2 && movingWithButton(sent, 4),
        JSON.stringify(transitions(sent, 4)));
}

// --- trackpad: drag button stays locked through finger changes -----------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(750);
    fire(input, 'touchend', [a], [b]);
    const b2 = touch(2, 530, 320);
    fire(input, 'touchmove', [b2], [b2]);
    fire(input, 'touchend', [b2], []);
    advance(20);
    check('trackpad: two-finger hold losing one finger keeps dragging right relative',
        transitions(sent, 4).length === 2 && movingWithButton(sent, 4) && !scrolled(sent),
        JSON.stringify(transitions(sent, 4)));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(750);
    const c = touch(3, 450, 400);
    fire(input, 'touchstart', [c], [a, b, c]);
    const a2 = touch(1, 420, 320);
    const b2 = touch(2, 520, 320);
    const c2 = touch(3, 470, 420);
    fire(input, 'touchmove', [a2, b2, c2], [a2, b2, c2]);
    fire(input, 'touchend', [a2, b2, c2], []);
    advance(20);
    check('trackpad: two-finger hold adding a third finger keeps dragging right',
        transitions(sent, 4).length === 2 && movingWithButton(sent, 4) &&
        transitions(sent, 2).length === 0 && !scrolled(sent),
        JSON.stringify(transitions(sent, 4)));
}

// --- trackpad: tap pickup uses its first deadline ------------------------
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
    advance(50);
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
    advance(150);
    const d = touch(4, 500, 300);
    fire(input, 'touchstart', [d], [c, d]);
    const c2 = touch(3, 400, 240);
    const d2 = touch(4, 500, 240);
    fire(input, 'touchmove', [c2, d2], [c2, d2]);
    fire(input, 'touchend', [c2, d2], []);
    advance(20);
    const right = transitions(sent, 4);
    check('trackpad: a smaller second press picks up right and added fingers keep it',
        right.length === 2 && right[0][1] === 'down' && right[1][1] === 'up' &&
        movingWithButton(sent, 4) && !scrolled(sent), JSON.stringify(right));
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
    const moved = touch(3, 430, 300);
    fire(input, 'touchmove', [moved], [moved]);
    const rightAtMove = transitions(sent, 4);
    advance(200);
    const released = transitions(sent, 4);
    const movedOn = touch(3, 460, 300);
    fire(input, 'touchmove', [movedOn], [movedOn]);
    fire(input, 'touchend', [movedOn], []);
    advance(20);
    check('trackpad: a smaller pickup drags right without waiting for the first deadline',
        rightAtMove.length === 1 && released.length === 1 &&
        transitions(sent, 4).length === 2 && movingWithButton(sent, 4),
        JSON.stringify({ rightAtMove, released }));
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
    advance(50);
    const d = touch(4, 400, 300);
    fire(input, 'touchstart', [d], [d]);
    fire(input, 'touchend', [d], []);
    advance(200);
    const middle = transitions(sent, 2);
    const left = transitions(sent, 1);
    check('trackpad: three-finger tap then one-finger tap is a middle click then a left click',
        middle.length === 2 && middle[0][1] === 'down' && middle[1][1] === 'up' &&
        left.length === 2 && left[0][1] === 'down' && left[1][1] === 'up' &&
        transitions(sent, 4).length === 0, JSON.stringify({ middle, left }));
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
    advance(50);
    const d = touch(4, 400, 300);
    fire(input, 'touchstart', [d], [d]);
    const moved = touch(4, 430, 300);
    fire(input, 'touchmove', [moved], [moved]);
    fire(input, 'touchend', [moved], []);
    advance(200);
    check('trackpad: three-finger tap then one-finger move is a middle drag',
        transitions(sent, 2).length === 2 && movingWithButton(sent, 2) &&
        transitions(sent, 1).length === 0, JSON.stringify(sent));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(50);
    const c = touch(3, 400, 300);
    fire(input, 'touchstart', [c], [c]);
    fire(input, 'touchend', [c], []);
    advance(200);
    const right = transitions(sent, 4);
    const left = transitions(sent, 1);
    check('trackpad: two-finger tap then one-finger tap is a right click then a left click',
        right.length === 2 && left.length === 2, JSON.stringify({ right, left }));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    fire(input, 'touchstart', [a], [a]);
    advance(50);
    fire(input, 'touchend', [a], []);
    advance(50);
    const b = touch(2, 400, 300);
    fire(input, 'touchstart', [b], [b]);
    fire(input, 'touchend', [b], []);
    advance(200);
    const left = transitions(sent, 1);
    check('trackpad: two one-finger taps remain a left-button double click',
        left.length === 4 && left[0][1] === 'down' && left[1][1] === 'up' &&
        left[2][1] === 'down' && left[3][1] === 'up', JSON.stringify(left));
}
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    advance(50);
    fire(input, 'touchend', [a, b], []);
    advance(50);
    const c = touch(3, 400, 300);
    const d = touch(4, 500, 300);
    const e = touch(5, 450, 400);
    fire(input, 'touchstart', [c, d, e], [c, d, e]);
    fire(input, 'touchend', [c, d, e], []);
    advance(200);
    const right = transitions(sent, 4);
    const middle = transitions(sent, 2);
    check('trackpad: a larger second press does not take over and runs as its own tap',
        right.length === 2 && middle.length === 2, JSON.stringify({ right, middle }));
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
    advance(50);
    const d = touch(4, 400, 300);
    fire(input, 'touchstart', [d], [d]);
    advance(800);
    fire(input, 'touchend', [d], []);
    advance(200);
    const middle = transitions(sent, 2);
    const left = transitions(sent, 1);
    check('trackpad: a stationary smaller pickup does not become a drag with time',
        middle.length === 2 && left.length === 2 && !movingWithButton(sent, 2),
        JSON.stringify({ middle, left }));
}

// --- trackpad: original scroll handoff -----------------------------------
{
    const { input, sent } = makeInput(true);
    const a = touch(1, 400, 300);
    const b = touch(2, 500, 300);
    fire(input, 'touchstart', [a], [a]);
    fire(input, 'touchstart', [b], [a, b]);
    const a2 = touch(1, 400, 240);
    const b2 = touch(2, 500, 240);
    fire(input, 'touchmove', [a2, b2], [a2, b2]);
    const scrolledBefore = scrolled(sent);
    fire(input, 'touchend', [a2], [b2]);
    advance(250);
    const b3 = touch(2, 500, 180);
    fire(input, 'touchmove', [b3], [b3]);
    fire(input, 'touchend', [b3], []);
    const handedOff = sent.some(([, msg]) => {
        const p = msg.split(',');
        return p[0] === 'm2' && Number(p[2]) !== 0 && Number(p[3]) === 0;
    });
    check('trackpad: lifting one finger of an RTS scroll continues as the original handoff move',
        scrolledBefore && handedOff && transitions(sent, 4).length === 0,
        JSON.stringify(sent));
}

// --- toggle off: the old long press still right-clicks -------------------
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
