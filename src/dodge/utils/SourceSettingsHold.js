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

import Constants from '../../streaming/constants/Constants.js';

// ABR rules that are compatible with Dodge's cycle-based download model.
// All built-in rules not in these sets are off while an extended manifest is in force.
// droppedFramesRule reads the decoder's dropped frames, which follow
// each title's resolution, frame, rate and codec.
const SUPPORTED_QUALITY_SWITCH_RULES = new Set(['bolaRule', 'throughputRule', 'insufficientBufferRule',
    'switchHistoryRule']);
const SUPPORTED_ABANDON_FRAGMENT_RULES = new Set();

/**
 * The player's own settings a defended source holds while it is in force: the ABR rules Dodge does not support off,
 * synthetic stall events on, and the progress timeout off. Each would make a member's traffic follow its own media
 * rather than the plan. The application's values go back when the source is torn down or the module is reset, and an
 * application that turns an unsupported rule on meanwhile has it turned off again, its choice kept for then.
 *
 * @param {Object} deps
 * @param {Object} deps.settings - The player's Settings.
 * @param {Object} deps.logger - DodgeHandler's logger.
 * @returns {{hold: function(): void, keepUnsupportedAbrRulesOff: function(): void, release: function(): void}}
 */
function createSourceSettingsHold({ settings, logger }) {
    let isSettingAbrRules = false;
    // The application's own values of the ABR rules Dodge does not support, by rule, while a source holds them off;
    // null while none does.
    let heldAbrRules = null;
    // Dodge turned synthetic stall events on for the source.
    let isHoldingSyntheticStalls = false;
    // The application's fragmentRequestProgressTimeout while the source holds it off, or null.
    let heldProgressTimeoutInMs = null;

    /**
     * An extended manifest has been accepted: hold the settings for it.
     */
    function hold() {
        // Off for this source, and only for it: a page that also plays MPDs of its own plays them with dash.js's
        // rules.
        _holdUnsupportedAbrRules();

        // A defended stream fetches in its plan's order, never by time.
        // A playhead that runs on past its video, as some browsers (e.g., Chrome) let
        // the sound carry it once the video runs out, would leave the video behind
        // for good: what the defended stream fetches next lies behind the playhead,
        // and dash.js prunes it. dash.js's synthetic stall events hold the playhead
        // while a stream's buffer is at the stall threshold. Unlike the settings
        // below, this one is needed for playback, so it is turned on.
        if (!settings.get().streaming.buffer.syntheticStallEvents.enabled) {
            isHoldingSyntheticStalls = true;
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true } } } });
            logger.warn('streaming.buffer.syntheticStallEvents turned on: a defended stream fetches in the defended stream\'s order and ' +
                'cannot catch up with a playhead that runs on past its video');
        }

        // dash.js abandons a download that makes no progress for fragmentRequestProgressTimeout (off by default) and
        // resumes the stream at that request's own segment (StreamProcessor._onFragmentLoadingAbandoned), which a
        // padding cycle names differently in each member. Off while the source is in force, as the abandon rule is: a
        // stuck download fails after fragmentRequestTimeout and is requested again from the plan.
        const progressTimeoutInMs = settings.get().streaming.fragmentRequestProgressTimeout;
        if (progressTimeoutInMs > 0) {
            if (heldProgressTimeoutInMs === null) {
                heldProgressTimeoutInMs = progressTimeoutInMs;
            }
            settings.update({ streaming: { fragmentRequestProgressTimeout: -1 } });
            logger.warn('streaming.fragmentRequestProgressTimeout turned off while this extended manifest is in ' +
                'force: an abandoned download would resume the defended stream at a segment of the member\'s own');
        }
    }

    // The keys of the ABR rules Dodge does not support, in the order dash.js lists them.
    function _getUnsupportedAbrRuleKeys() {
        const keys = new Set();
        Object.values(Constants.QUALITY_SWITCH_RULES).forEach(name => {
            const key = name.charAt(0).toLowerCase() + name.slice(1);
            if (!SUPPORTED_QUALITY_SWITCH_RULES.has(key)) {
                keys.add(key);
            }
        });
        Object.values(Constants.ABANDON_FRAGMENT_RULES).forEach(name => {
            const key = name.charAt(0).toLowerCase() + name.slice(1);
            if (!SUPPORTED_ABANDON_FRAGMENT_RULES.has(key)) {
                keys.add(key);
            }
        });
        return Array.from(keys);
    }

    // Only the rules that change: every change of the active rules has dash.js's ABRRulesCollection build its rules
    // again, and it adds the application's custom rules (addABRCustomRule) once more each time.
    function _setAbrRules(rules) {
        // Settings raises the event for each rule as it sets it, before the next.
        isSettingAbrRules = true;
        try {
            settings.update({ streaming: { abr: { rules } } });
        } finally {
            isSettingAbrRules = false;
        }
    }

    // An extended manifest accepted: the rules Dodge does not support are turned off, their values kept for when the
    // source is torn down. A second one before that keeps the first's record, which is the application's.
    function _holdUnsupportedAbrRules() {
        const rules = settings.get().streaming.abr.rules;
        const unsupported = _getUnsupportedAbrRuleKeys();
        if (!heldAbrRules) {
            heldAbrRules = {};
            unsupported.forEach(key => {
                heldAbrRules[key] = !!(rules[key] && rules[key].active);
            });
        }
        const active = unsupported.filter(key => rules[key] && rules[key].active);
        if (active.length > 0) {
            logger.info('ABR rules ' + active.join(', ') + ' turned off while this extended manifest is in force');
            _setAbrRules(_turnedOff(active));
        }
    }

    function _turnedOff(keys) {
        const rules = {};
        keys.forEach(key => {
            rules[key] = { active: false };
        });
        return rules;
    }

    /**
     * While an extended manifest is in force, an application can turn a rule
     * back on at any time: updateSettings, or resetSettings (which raises no
     * event) and a new source. The rules Dodge does not support stay off, and
     * the application's turning one on is kept for when the source is torn
     * down. Its turning one off is not seen: the rule reads off already,
     * and the event names no rule.
     */
    function keepUnsupportedAbrRulesOff() {
        if (isSettingAbrRules || !heldAbrRules) {
            return;
        }
        const rules = settings.get().streaming.abr.rules;
        const active = _getUnsupportedAbrRuleKeys().filter(key => rules[key] && rules[key].active);
        if (active.length === 0) {
            return;
        }
        active.forEach(key => {
            heldAbrRules[key] = true;
        });
        logger.warn('ABR rules ' + active.join(', ') + ' turned on, which Dodge does not support; turned off again');
        _setAbrRules(_turnedOff(active));
    }

    // The defended source torn down, or the module reset: what Dodge turned off or on for it goes back to the
    // application's values.
    function release() {
        if (heldAbrRules) {
            const restored = {};
            Object.keys(heldAbrRules).forEach(key => {
                if (heldAbrRules[key]) {
                    restored[key] = { active: true };
                }
            });
            heldAbrRules = null;
            if (Object.keys(restored).length > 0) {
                _setAbrRules(restored);
            }
        }
        if (isHoldingSyntheticStalls) {
            isHoldingSyntheticStalls = false;
            settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: false } } } });
        }
        if (heldProgressTimeoutInMs !== null) {
            // Not where the application has set one since.
            if (settings.get().streaming.fragmentRequestProgressTimeout === -1) {
                settings.update({ streaming: { fragmentRequestProgressTimeout: heldProgressTimeoutInMs } });
            }
            heldProgressTimeoutInMs = null;
        }
    }

    return {
        hold,
        keepUnsupportedAbrRulesOff,
        release
    };
}

export { createSourceSettingsHold };
