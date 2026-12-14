/**
 * The copyright in this software is being made available under the BSD License,
 * included below. This software may be subject to other third party and contributor
 * rights, including patent rights, and no such rights are granted under this license.
 *
 * Copyright (c) 2013, Dash Industry Forum.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *  * Redistributions of source code must retain the above copyright notice, this
 *  list of conditions and the following disclaimer.
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *  this list of conditions and the following disclaimer in the documentation and/or
 *  other materials provided with the distribution.
 *  * Neither the name of Dash Industry Forum nor the names of its
 *  contributors may be used to endorse or promote products derived from this software
 *  without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS AS IS AND ANY
 *  EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 *  WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
 *  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 *  INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
 *  NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 *  WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 */

import Debug from '../../core/Debug.js';
import Settings from '../../core/Settings.js';

/**
 * The player's Debug and Settings instances, for the Dodge modules.
 *
 * Dodge ships as its own bundle, `dash.dodge`, built from a separate webpack
 * entry with no externals, so it carries private copies of the dash.js core
 * modules. One of them is `FactoryMaker`, which means a `Debug(context)` or
 * `Settings(context)` call made from inside this bundle looks up a singleton
 * registry that the player never wrote to. It finds nothing and builds a fresh
 * instance: a `Debug` with no `settings`, whose every `doLog` writes nothing to
 * the console and dispatches no LOG event, and a `Settings` holding the defaults
 * alone.
 *
 * `DodgeHandler` therefore records the player's own instances here, keyed by the
 * context they belong to so that two players on a page keep their own, and
 * everything else in the bundle reads them back. Where nothing was recorded, the
 * bundle's own instance is returned, which is correct only where there is one
 * module graph, as in the unit tests.
 */
const debugs = new WeakMap();
const settingsInstances = new WeakMap();

/**
 * Record the player's Debug instance for this context.
 * @param {Object} context - The MediaPlayer context Dodge was created with.
 * @param {Object} debug - The player's Debug instance.
 */
export function setDodgeDebug(context, debug) {
    debugs.set(context, debug);
}

/**
 * The Debug instance the Dodge modules should log through.
 * @param {Object} context - The MediaPlayer context.
 * @returns {Object} The player's Debug instance, or this bundle's own.
 */
export function getDodgeDebug(context) {
    return debugs.get(context) || Debug(context).getInstance();
}

/**
 * Record the player's Settings instance for this context.
 * @param {Object} context - The MediaPlayer context Dodge was created with.
 * @param {Object} settings - The player's Settings instance.
 */
export function setDodgeSettings(context, settings) {
    settingsInstances.set(context, settings);
}

/**
 * The Settings instance the Dodge modules should read. A unit test pins that DodgeHandler records the player's.
 * @param {Object} context - The MediaPlayer context.
 * @returns {Object} The player's Settings instance, or this bundle's own.
 */
export function getDodgeSettings(context) {
    return settingsInstances.get(context) || Settings(context).getInstance();
}
