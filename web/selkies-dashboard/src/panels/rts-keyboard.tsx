/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The fixed, non-editable Winlator RTS keyboard over the stream: the two
 * circular selectors, the left key cluster, the right mouse/space/enter
 * cluster and the mode switch below the letters selector. It owns no editable
 * state; pointer events are fed to the shared model (`lib/rts-keyboard.ts`)
 * and the resulting keys ride the dashboard's synthetic KeyboardEvent path.
 * The wheel key's hold captures other pointers on a transparent catcher so
 * their vertical travel becomes wheel notches. Long presses are consumed by
 * non-passive touch handlers and callout/selection rules, so a held key does
 * not raise iOS's text selection or context menu.
 * @module
 */
import * as React from "react";
import { ChevronsUpDown, KeyboardMusic, Pointer, Touchpad } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    RtsKeyboardController, rtsRangeLabel,
    type RtsKeyboardControl, type RtsKeyboardRangeControl, type RtsKeyDescriptor, type RtsRangeView,
} from "../../../selkies-web-core/lib/rts-keyboard.ts";
import { useDashboard } from "@/state/dashboard";
import { t } from "@/i18n";
import "./rts-keyboard.css";

/** The corner inset the floating keyboard button uses on its own side. */
const RESTORE_BUTTON_INSET = 16;

/** One key event's modifier state. */
type HeldModifiers = Set<'Control' | 'Alt' | 'Shift'>;

/** Translates the model's key events to the window's synthetic KeyboardEvents and its pointer key to the core's message. */
class RtsKeyboardDispatcher {
    readonly controller: RtsKeyboardController;
    private readonly modifiers: HeldModifiers = new Set();
    private notify: () => void = () => {};

    constructor(toggleInputMode: () => void, hideKeyboard: () => void) {
        this.controller = new RtsKeyboardController({
            key: (descriptor, down) => { this.emitKey(descriptor, down); },
            pointerButton: (button, down) => {
                window.postMessage({ type: "setRtsPointerButton", value: { button, down } }, window.location.origin);
            },
            wheel: (direction, magnitude) => {
                window.postMessage({ type: "setRtsWheel", value: { direction, magnitude } }, window.location.origin);
            },
            toggleInputMode,
            hideKeyboard,
            changed: () => { this.notify(); },
        });
    }

    /** Releases everything the model holds and forgets the modifier state. */
    reset(): void {
        this.controller.reset();
        this.modifiers.clear();
    }

    /** Lets the mounted overlay re-render when the model changes without a pointer event. */
    subscribe(listener: () => void): () => void {
        this.notify = listener;
        return () => {
            if (this.notify === listener) this.notify = () => {};
        };
    }

    private emitKey(descriptor: RtsKeyDescriptor, down: boolean): void {
        const modifier = descriptor.modifier;
        if (modifier === 'Control' || modifier === 'Alt' || modifier === 'Shift') {
            if (down) this.modifiers.add(modifier);
            else this.modifiers.delete(modifier);
        }
        const shift = this.modifiers.has('Shift');
        const key = shift && descriptor.shiftedKey !== undefined ? descriptor.shiftedKey : descriptor.key;
        window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {
            key,
            code: descriptor.code,
            ctrlKey: this.modifiers.has('Control'),
            altKey: this.modifiers.has('Alt'),
            shiftKey: shift,
            metaKey: false,
            bubbles: true,
            cancelable: true,
        }));
    }
}

/** Whether the viewport is landscape; only that orientation shows the RTS keyboard. */
function useLandscape(): boolean {
    const [landscape, setLandscape] = React.useState((): boolean => window.matchMedia('(orientation: landscape)').matches);
    React.useEffect(() => {
        const query = window.matchMedia('(orientation: landscape)');
        const update = (): void => setLandscape(query.matches);
        update();
        query.addEventListener('change', update);
        return (): void => query.removeEventListener('change', update);
    }, []);
    return landscape;
}

/** An SVG fill layer whose mask cuts the button's glyph out of a rounded translucent square. */
function RtsKeyboardFill({ id, width, height, radius = 0.75, children }: {
    id: string;
    width: number;
    height: number;
    radius?: number;
    children: React.ReactNode;
}): React.ReactElement {
    return (
        <svg className="rts-keyboard-fill" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
                <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
                    <rect x="0" y="0" width={width} height={height} rx={radius} fill="white" />
                    {children}
                </mask>
            </defs>
            <rect className="rts-keyboard-fill-base" x="0" y="0" width={width} height={height} mask={`url(#${id})`} />
        </svg>
    );
}

/** The range selector's fill layer: cuts each visible value and separator out, with a blue active cell. */
function RtsKeyboardRangeFill({ control, view, activeIndex }: {
    control: RtsKeyboardRangeControl;
    view: RtsRangeView;
    activeIndex: number | null;
}): React.ReactElement {
    const cellWidth = control.width / view.visible;
    const height = control.height;
    const baseId = `rts-keyboard-fill-${control.id}`;
    const activeId = `${baseId}-active`;
    const clipId = `${baseId}-clip`;
    const cuts: React.ReactNode[] = [];
    let activeCell = -1;
    for (let i = 0; i <= view.visible; i++) {
        const index = (view.from + i) % view.max;
        const left = (i - view.fraction) * cellWidth;
        const center = left + cellWidth / 2;
        cuts.push(
            <text key={`t-${i}`} x={center} y={height / 2} fontSize={1.25} fill="black"
                textAnchor="middle" dominantBaseline="central" className="rts-keyboard-fill-glyph">
                {rtsRangeLabel(control, index)}
            </text>,
            <rect key={`s-${i}`} x={left} y="0" width="0.25" height={height} fill="black" />,
        );
        if (activeIndex !== null && index === activeIndex) activeCell = i;
    }
    const activeLeft = activeCell >= 0 ? (activeCell - view.fraction) * cellWidth : 0;
    const activeLabel = activeCell >= 0 ? rtsRangeLabel(control, (view.from + activeCell) % view.max) : '';
    return (
        <svg className="rts-keyboard-fill" viewBox={`0 0 ${control.width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
            <defs>
                <clipPath id={clipId}>
                    <rect x="0" y="0" width={control.width} height={height} rx="0.75" />
                </clipPath>
                <mask id={baseId} maskUnits="userSpaceOnUse" x="0" y="0" width={control.width} height={height}>
                    <rect x="0" y="0" width={control.width} height={height} rx="0.75" fill="white" />
                    {cuts}
                </mask>
                {activeCell >= 0 && (
                    <mask id={activeId} maskUnits="userSpaceOnUse" x="0" y="0" width={control.width} height={height}>
                        <rect x={activeLeft} y="0" width={cellWidth} height={height} fill="white" />
                        <text x={activeLeft + cellWidth / 2} y={height / 2} fontSize={1.25} fill="black"
                            textAnchor="middle" dominantBaseline="central" className="rts-keyboard-fill-glyph">
                            {activeLabel}
                        </text>
                        <rect x={activeLeft} y="0" width="0.25" height={height} fill="black" />
                    </mask>
                )}
            </defs>
            <rect className="rts-keyboard-fill-base" x="0" y="0" width={control.width} height={height} mask={`url(#${baseId})`} />
            {activeCell >= 0 && (
                <rect className="rts-keyboard-fill-active" x="0" y="0" width={control.width} height={height}
                    clipPath={`url(#${clipId})`} mask={`url(#${activeId})`} />
            )}
        </svg>
    );
}

/** The pointer handlers every fixed control shares. */
function controlHandlers(
    control: RtsKeyboardControl,
    controller: RtsKeyboardController,
    refresh: () => void,
): React.HTMLAttributes<HTMLDivElement> {
    return {
        onPointerDown: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - rect.left;
            const y = event.clientY - rect.top;
            if (!controller.pointerDown(event.pointerId, control.id, x, rect.width, y)) return;
            try {
                event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
                /* A pointer the engine no longer exposes simply has no capture. */
            }
            refresh();
        },
        onPointerMove: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - rect.left;
            const y = event.clientY - rect.top;
            controller.pointerMove(event.pointerId, x, rect.width, y);
            if (control.kind === 'range' || control.kind === 'action') refresh();
        },
        onPointerUp: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            controller.pointerUp(event.pointerId);
            refresh();
        },
        onPointerCancel: (event: React.PointerEvent<HTMLDivElement>): void => {
            controller.pointerCancel(event.pointerId);
            refresh();
        },
        onLostPointerCapture: (event: React.PointerEvent<HTMLDivElement>): void => {
            controller.pointerCancel(event.pointerId);
            refresh();
        },
        onContextMenu: (event: React.MouseEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
        },
        onDragStart: (event: React.DragEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
        },
    };
}

/** The mounted overlay while it is visible. */
function RtsKeyboardSurface({ dispatcher }: { dispatcher: RtsKeyboardDispatcher }) {
    const [, refresh] = React.useReducer((value: number): number => value + 1, 0);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const d = useDashboard();
    const controller = dispatcher.controller;
    const releaseAll = React.useCallback((): void => dispatcher.reset(), [dispatcher]);

    React.useEffect(() => dispatcher.subscribe(refresh), [dispatcher, refresh]);

    React.useEffect(() => {
        const onUp = (event: PointerEvent): void => {
            controller.pointerUp(event.pointerId);
            controller.wheelGestureUp(event.pointerId);
            refresh();
        };
        const onCancel = (event: PointerEvent): void => {
            controller.pointerCancel(event.pointerId);
            controller.wheelGestureUp(event.pointerId);
            refresh();
        };
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        return (): void => {
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onCancel, true);
        };
    }, [controller, refresh]);

    React.useEffect(() => {
        const root = rootRef.current;
        if (!root) return undefined;
        const consume = (event: Event): void => {
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
        };
        root.addEventListener('touchstart', consume, { passive: false });
        root.addEventListener('touchmove', consume, { passive: false });
        root.addEventListener('contextmenu', consume);
        root.addEventListener('selectstart', consume);
        root.addEventListener('dragstart', consume);
        const onVisibility = (): void => {
            if (document.visibilityState === 'hidden') releaseAll();
        };
        window.addEventListener('blur', releaseAll);
        window.addEventListener('pagehide', releaseAll);
        document.addEventListener('visibilitychange', onVisibility);
        return (): void => {
            root.removeEventListener('touchstart', consume);
            root.removeEventListener('touchmove', consume);
            root.removeEventListener('contextmenu', consume);
            root.removeEventListener('selectstart', consume);
            root.removeEventListener('dragstart', consume);
            window.removeEventListener('blur', releaseAll);
            window.removeEventListener('pagehide', releaseAll);
            document.removeEventListener('visibilitychange', onVisibility);
            releaseAll();
        };
    }, [releaseAll]);

    const controlStyle = (control: RtsKeyboardControl): React.CSSProperties => ({
        left: `${control.x * 100}%`,
        top: `${control.y * 100}%`,
        width: `${control.width}vw`,
        height: `${control.height}vw`,
    });

    const ModeIcon = d.trackpad ? Touchpad : Pointer;
    const filled = controller.keyStyle() === 'filled';
    const wheelHeld = controller.isWheelHeld();
    const wheelHandlers: React.HTMLAttributes<HTMLDivElement> = {
        onPointerDown: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            controller.wheelGestureDown(event.pointerId, event.clientY);
            try {
                event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
                /* The window-level release still ends a pointer the engine will not capture. */
            }
        },
        onPointerMove: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            controller.wheelGestureMove(event.pointerId, event.clientY);
        },
        onPointerUp: (event: React.PointerEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
            controller.wheelGestureUp(event.pointerId);
        },
        onPointerCancel: (event: React.PointerEvent<HTMLDivElement>): void => {
            controller.wheelGestureUp(event.pointerId);
        },
        onLostPointerCapture: (event: React.PointerEvent<HTMLDivElement>): void => {
            controller.wheelGestureUp(event.pointerId);
        },
        onContextMenu: (event: React.MouseEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
        },
        onDragStart: (event: React.DragEvent<HTMLDivElement>): void => {
            event.preventDefault();
            event.stopPropagation();
        },
    };
    return (
        <div className="rts-keyboard" ref={rootRef} role="group" aria-label={t('rtsKeyboardTitle')}
            data-rts-key-style={controller.keyStyle()}>
            {wheelHeld && <div className="rts-keyboard-wheel-catcher" {...wheelHandlers} />}
            {controller.visibleControls().map((control) => {
                const handlers = controlHandlers(control, controller, refresh);
                const style = controlStyle(control);
                const active = controller.isControlActive(control.id);
                if (control.kind === 'range') {
                    const view = controller.rangeView(control.id);
                    const activeIndex = controller.rangeActiveIndex(control.id);
                    const cells: React.ReactNode[] = [];
                    for (let i = 0; i < view.visible + 1; i++) {
                        const index = (view.from + i) % view.max;
                        cells.push(
                            <span key={`${i}-${index}`}
                                className={`rts-keyboard-range-value${activeIndex === index ? ' is-active' : ''}`}
                                style={{ left: `${((i - view.fraction) * 100) / view.visible}%`, width: `${100 / view.visible}%` }}>
                                <span className="rts-keyboard-range-label">{rtsRangeLabel(control, index)}</span>
                            </span>,
                        );
                    }
                    return (
                        <div key={control.id} className="rts-keyboard-control rts-keyboard-range" data-rts-control={control.id}
                            style={style} aria-label={control.label} {...handlers}>
                            {filled && <RtsKeyboardRangeFill control={control} view={view} activeIndex={activeIndex} />}
                            {cells}
                        </div>
                    );
                }
                if (control.kind === 'wheel') {
                    return (
                        <div key={control.id}
                            className={`rts-keyboard-control${active ? ' is-active' : ''}`}
                            data-rts-control={control.id} style={style} role="button"
                            aria-label={t('rtsWheelButtonTitle')} {...handlers}>
                            {filled && (
                                <RtsKeyboardFill id={`rts-keyboard-fill-${control.id}`} width={control.width} height={control.height}>
                                    <ChevronsUpDown x={(control.width - 1.25) / 2} y={(control.height - 1.25) / 2}
                                        width={1.25} height={1.25} color="black" />
                                </RtsKeyboardFill>
                            )}
                            <ChevronsUpDown className="size-4" />
                        </div>
                    );
                }
                if (control.kind === 'action') {
                    return (
                        <div key={control.id}
                            className={`rts-keyboard-control${active ? ' is-active' : ''}`}
                            data-rts-control={control.id} style={style} role="button"
                            aria-label={t('rtsModeButtonTitle')} {...handlers}>
                            {filled && (
                                <RtsKeyboardFill id={`rts-keyboard-fill-${control.id}`} width={control.width} height={control.height}>
                                    <ModeIcon x={(control.width - 1.25) / 2} y={(control.height - 1.25) / 2}
                                        width={1.25} height={1.25} color="black" />
                                </RtsKeyboardFill>
                            )}
                            <ModeIcon className="size-4" />
                        </div>
                    );
                }
                const label = controller.controlLabel(control.id);
                return (
                    <div key={control.id} className={`rts-keyboard-control${active ? ' is-active' : ''}`}
                        data-rts-control={control.id}
                        style={style} role="button" aria-label={control.label} {...handlers}>
                        {filled && (
                            <RtsKeyboardFill id={`rts-keyboard-fill-${control.id}`} width={control.width} height={control.height}>
                                <text x={control.width / 2} y={control.height / 2} fontSize={1.25} fill="black"
                                    textAnchor="middle" dominantBaseline="central" className="rts-keyboard-fill-glyph">
                                    {label}
                                </text>
                            </RtsKeyboardFill>
                        )}
                        <span className="rts-keyboard-control-label">{label}</span>
                    </div>
                );
            })}
        </div>
    );
}

/**
 * The RTS keyboard while its toggle is on: the overlay, or its in-memory
 * restore button after holding the mode button. The controller stays
 * mounted across that hide so the WASD selection survives, while releasing
 * every input and pending press the overlay held.
 */
function RtsKeyboardActive() {
    const d = useDashboard();
    const landscape = useLandscape();
    const [hidden, setHidden] = React.useState(false);
    const [dispatcher] = React.useState((): RtsKeyboardDispatcher =>
        new RtsKeyboardDispatcher(d.toggleTrackpad, () => setHidden(true)));
    const visible = landscape && !hidden;

    React.useEffect(() => {
        if (!visible) dispatcher.reset();
    }, [dispatcher, visible]);

    React.useEffect(() => {
        dispatcher.reset();
    }, [dispatcher, d.trackpad]);

    if (!landscape) return null;
    if (visible) return <RtsKeyboardSurface dispatcher={dispatcher} />;
    return (
        <Button variant="ghost" size="icon" type="button"
            className="rts-keyboard-restore fixed z-[2001] touch-none"
            data-rts-key-style={dispatcher.controller.keyStyle()}
            style={{ left: RESTORE_BUTTON_INSET, bottom: RESTORE_BUTTON_INSET }}
            aria-label={t('rtsKeyboardTitle')} title={t('rtsKeyboardTitle')}
            onClick={() => setHidden(false)}>
            {dispatcher.controller.keyStyle() === 'filled' && (
                <RtsKeyboardFill id="rts-keyboard-restore-fill" width={100} height={100} radius={0}>
                    <KeyboardMusic x={28} y={28} width={44} height={44} color="black" />
                </RtsKeyboardFill>
            )}
            <KeyboardMusic className="size-4" />
        </Button>
    );
}

/**
 * Renders the RTS keyboard and its restore control while its toggle is on.
 * @returns The active keyboard, or null while the toggle is off.
 */
export default function RtsKeyboard() {
    const d = useDashboard();
    return d.rtsKeyboard ? <RtsKeyboardActive /> : null;
}
