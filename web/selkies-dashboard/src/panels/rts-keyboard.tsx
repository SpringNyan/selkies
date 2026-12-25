/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The fixed, non-editable Winlator RTS keyboard over the stream: the two
 * circular selectors, the left key cluster and the right mouse/space/enter
 * cluster. It owns no editable state; pointer events are fed to the shared
 * model (`lib/rts-keyboard.ts`) and the resulting keys ride the dashboard's
 * synthetic KeyboardEvent path. Long presses are consumed by non-passive
 * touch handlers and callout/selection rules, so a held key does not raise
 * iOS's text selection or context menu.
 * @module
 */
import * as React from "react";
import { MousePointer2, Touchpad } from "lucide-react";
import {
    RTS_KEYBOARD_CONTROLS, RtsKeyboardController, rtsRangeLabel,
    type RtsKeyboardControl, type RtsKeyDescriptor,
} from "../../../selkies-web-core/lib/rts-keyboard.ts";
import { useDashboard } from "@/state/dashboard";
import { t } from "@/i18n";
import "./rts-keyboard.css";

/** One key event's modifier state. */
type HeldModifiers = Set<'Control' | 'Alt' | 'Shift'>;

/** Translates the model's key events to the window's synthetic KeyboardEvents and its pointer key to the core's message. */
class RtsKeyboardDispatcher {
    readonly controller: RtsKeyboardController;
    private readonly modifiers: HeldModifiers = new Set();
    private notify: () => void = () => {};

    constructor(toggleInputMode: () => void) {
        this.controller = new RtsKeyboardController({
            key: (descriptor, down) => { this.emitKey(descriptor, down); },
            pointerButton: (button, down) => {
                window.postMessage({ type: "setRtsPointerButton", value: { button, down } }, window.location.origin);
            },
            toggleInputMode,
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
            if (!controller.pointerDown(event.pointerId, control.id, event.clientX - rect.left, rect.width)) return;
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
            controller.pointerMove(event.pointerId, event.clientX - rect.left, rect.width);
            if (control.kind === 'range') refresh();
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

/** The mounted overlay; the controller lives exactly as long as the toggle is on. */
function RtsKeyboardSurface() {
    const [, refresh] = React.useReducer((value: number): number => value + 1, 0);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const d = useDashboard();
    const landscape = useLandscape();
    const [dispatcher] = React.useState((): RtsKeyboardDispatcher => new RtsKeyboardDispatcher(d.toggleTrackpad));
    const controller = dispatcher.controller;
    const releaseAll = React.useCallback((): void => dispatcher.reset(), [dispatcher]);

    React.useEffect(() => dispatcher.subscribe(refresh), [dispatcher, refresh]);

    React.useEffect(() => {
        if (!landscape) return undefined;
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
    }, [landscape, releaseAll]);

    const controlStyle = (control: RtsKeyboardControl): React.CSSProperties => ({
        left: `${control.x * 100}%`,
        top: `${control.y * 100}%`,
        width: `${control.width}vw`,
        height: `${control.height}vw`,
    });

    if (!landscape) return null;

    const ModeIcon = d.trackpad ? Touchpad : MousePointer2;
    return (
        <div className="rts-keyboard" ref={rootRef} role="group" aria-label={t('rtsKeyboardTitle')}>
            {RTS_KEYBOARD_CONTROLS.map((control) => {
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
                                {rtsRangeLabel(control, index)}
                            </span>,
                        );
                    }
                    return (
                        <div key={control.id} className="rts-keyboard-control rts-keyboard-range" data-rts-control={control.id}
                            style={style} aria-label={control.label} {...handlers}>
                            {cells}
                        </div>
                    );
                }
                if (control.kind === 'action') {
                    return (
                        <div key={control.id}
                            className={`rts-keyboard-control${active ? ' is-active' : ''}`}
                            data-rts-control={control.id} style={style} role="button"
                            aria-label={t('rtsModeButtonTitle')} {...handlers}>
                            <ModeIcon className="size-4" />
                        </div>
                    );
                }
                return (
                    <div key={control.id} className={`rts-keyboard-control${active ? ' is-active' : ''}`}
                        data-rts-control={control.id}
                        style={style} role="button" aria-label={control.label} {...handlers}>
                        {controller.controlLabel(control.id)}
                    </div>
                );
            })}
        </div>
    );
}

/**
 * Renders the RTS keyboard while its toggle is on.
 * @returns The overlay, or null while the toggle is off.
 */
export default function RtsKeyboard() {
    const d = useDashboard();
    return d.rtsKeyboard ? <RtsKeyboardSurface /> : null;
}
