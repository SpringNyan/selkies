/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Touch timing shared by the input handler and controls that must recognize the
 * same long-press threshold.
 * @module
 */

/**
 * How long a held touch becomes a long press, in milliseconds: a right click
 * in either touch mode, or the RTS keyboard's arrow/WASD switch.
 */
export const LONG_PRESS_MS = 750;
