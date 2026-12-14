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

import DashConstants from '../../dash/constants/DashConstants.js';

/**
 * Where a parsed MPD's media requests go, read as dash.js resolves them: the
 * BaseURLs from the MPD down to each representation
 * (`DashManifestModel.getBaseURLsFromElement`, `BaseURLController.resolve`),
 * and the segment addressing's own URLs against them
 * (`DashHandler._setRequestUrl`). Every BaseURL dash.js keeps at a level is
 * read, not only the one it selects first, since it moves to another when
 * one fails.
 */

// DefaultURLUtils.isRelative: a URL with no scheme, '//host/' included, is resolved against the URL above it.
const SCHEME = /^[a-z][a-z0-9+\-_.]*:/i;

/**
 * An element's children of one kind as an array: none for an absent one, and a single child, which the parser can
 * leave unwrapped, as one entry. ManifestGates.js reads the MPD with it too.
 * @param {*} value
 * @returns {Array}
 */
function asArray(value) {
    if (value === undefined || value === null) {
        return [];
    }
    return Array.isArray(value) ? value : [value];
}

function _text(entry) {
    const text = entry && entry.__text !== undefined ? entry.__text : entry;
    return typeof text === 'string' ? text.trim() : '';
}

function _resolve(url, base) {
    try {
        return new URL(url, base).href;
    } catch (e) {
        return null;
    }
}

function _addUnique(list, value) {
    if (value && list.indexOf(value) === -1) {
        list.push(value);
    }
}

/**
 * The URLs a level's BaseURLs give: dash.js keeps them in order up to and
 * including the first relative one, which it resolves against the level above;
 * a level without any gives what the level above gives.
 */
function _levelBases(node, inherited) {
    const entries = [];
    for (const entry of asArray(node && node[DashConstants.BASE_URL])) {
        const text = _text(entry);
        if (!text) {
            continue;
        }
        entries.push(text);
        if (!SCHEME.test(text)) {
            break;
        }
    }
    if (entries.length === 0) {
        return inherited;
    }
    const bases = [];
    entries.forEach((text) => {
        if (SCHEME.test(text)) {
            _addUnique(bases, text);
        } else {
            inherited.forEach(base => _addUnique(bases, _resolve(text, base)));
        }
    });
    return bases;
}

/**
 * The URLs a representation's segment addressing names, and whether any of its
 * requests goes to the BaseURL itself: a representation addressed by byte range
 * does, and so does a template or a list that leaves its media or its
 * initialization unnamed.
 */
function _addressing(period, adaptation, representation) {
    const inherited = key => representation[key] || adaptation[key] || period[key] || null;
    const template = inherited(DashConstants.SEGMENT_TEMPLATE);
    const list = inherited(DashConstants.SEGMENT_LIST);
    const urls = [];
    let usesBase = true;

    if (template) {
        [DashConstants.MEDIA, DashConstants.INITIALIZATION_MINUS, DashConstants.INDEX]
            .forEach(key => _addUnique(urls, typeof template[key] === 'string' ? template[key].trim() : ''));
        usesBase = !template[DashConstants.MEDIA] || !template[DashConstants.INITIALIZATION_MINUS];
    } else if (list) {
        const segments = asArray(list[DashConstants.SEGMENT_URL]);
        const initialization = list[DashConstants.INITIALIZATION];
        segments.forEach((segment) => {
            _addUnique(urls, segment[DashConstants.MEDIA]);
            _addUnique(urls, segment[DashConstants.INDEX]);
        });
        _addUnique(urls, initialization && initialization[DashConstants.SOURCE_URL]);
        usesBase = segments.some(segment => !segment[DashConstants.MEDIA]) ||
            !(initialization && initialization[DashConstants.SOURCE_URL]);
    }
    const base = inherited(DashConstants.SEGMENT_BASE);
    [base && base[DashConstants.INITIALIZATION], base && base[DashConstants.REPRESENTATION_INDEX]]
        .forEach(element => _addUnique(urls, element && element[DashConstants.SOURCE_URL]));

    return { urls, usesBase };
}

/**
 * The origins a parsed MPD's media requests go to.
 *
 * @param {Object} manifest - Manifest as parsed by DashParser.
 * @param {string} baseUri - The absolute URL dash.js resolves the MPD's URLs against.
 * @returns {string[]} The origins, each once.
 */
function getMediaOrigins(manifest, baseUri) {
    const origins = [];
    const addOrigin = (url) => {
        try {
            _addUnique(origins, new URL(url).origin);
        } catch (e) {
            // A URL dash.js could not request either.
        }
    };

    const mpdBases = _levelBases(manifest, baseUri ? [baseUri] : []);
    asArray(manifest && manifest[DashConstants.PERIOD]).forEach((period) => {
        const periodBases = _levelBases(period, mpdBases);
        asArray(period[DashConstants.ADAPTATION_SET]).forEach((adaptation) => {
            const adaptationBases = _levelBases(adaptation, periodBases);
            asArray(adaptation[DashConstants.REPRESENTATION]).forEach((representation) => {
                const bases = _levelBases(representation, adaptationBases);
                const addressing = _addressing(period, adaptation, representation);
                bases.forEach((base) => {
                    if (addressing.usesBase) {
                        addOrigin(base);
                    }
                    addressing.urls.forEach(url => addOrigin(_resolve(url, base)));
                });
            });
        });
    });
    return origins;
}

/**
 * Whether one of the origins is the page's own. Only a page served over HTTP
 * or HTTPS is checked: the browser keeps cookies for those origins, and a page
 * loaded from a file, as test pages often are, has an origin no deployment
 * serves media from.
 *
 * @param {string[]} origins - From getMediaOrigins.
 * @param {{protocol: string, origin: string}} pageLocation - The page's location.
 * @returns {boolean}
 */
function isOnPageOrigin(origins, pageLocation) {
    if (!pageLocation || !/^https?:$/.test(pageLocation.protocol)) {
        return false;
    }
    return origins.indexOf(pageLocation.origin) !== -1;
}

export { asArray, getMediaOrigins, isOnPageOrigin };
