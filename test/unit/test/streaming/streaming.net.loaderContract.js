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

import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import XHRLoader from '../../../../src/streaming/net/XHRLoader.js';
import FetchLoader from '../../../../src/streaming/net/FetchLoader.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';

// Contract between HTTPLoader and its two loaders: whatever transport they use, both must call the callbacks
// HTTPLoader relies on in the same way. The requests go over real HTTP to the route that
// test/unit/config/loader-contract-server.mjs adds to the Vitest dev server, so XHRLoader uses the browser's
// native XMLHttpRequest and FetchLoader the native fetch().

const LOADERS = [['XHRLoader', XHRLoader], ['FetchLoader', FetchLoader]];
const ROUTE = '/__dashjs-test/loader';
const WAIT = { timeout: 5000 };

describe.each(LOADERS)('%s loader contract', (name, Loader) => {
    let context;
    let requests;

    function createLoader() {
        const loader = Loader(context).create({});
        if (Loader === FetchLoader) {
            loader.setConfig({ boxParser: BoxParser(context).getInstance() });
        }
        return loader;
    }

    function createRequest(query, overrides = {}) {
        const request = {
            // A unique URL per request: Firefox holds back a fetch() for a URL that another request is still loading
            url: ROUTE + '?' + new URLSearchParams({ ...query, id: requests.length }),
            method: 'GET',
            responseType: 'arraybuffer',
            credentials: 'omit',
            timeout: 0,
            headers: {},
            customData: { onloadend: vi.fn(), onprogress: vi.fn(), onabort: vi.fn(), ontimeout: vi.fn() },
            ...overrides
        };
        requests.push(request);
        return request;
    }

    // HTTPLoader starts every response with status 0
    function createResponse() {
        return { status: 0 };
    }

    // XHRLoader puts the whole body in response.data. FetchLoader hands complete ISO BMFF boxes to onprogress as
    // they arrive and keeps only the rest in response.data, so the bytes of both places count.
    function receivedBytes(request, response) {
        const progressBytes = request.customData.onprogress.mock.calls
            .map(([event]) => (event && event.data ? event.data.byteLength : 0))
            .reduce((sum, bytes) => sum + bytes, 0);
        return (response.data ? response.data.byteLength : 0) + progressBytes;
    }

    // Lets callbacks that a loader fires late (from a rejected promise or a native event) arrive before a test
    // asserts that they were not called
    function settle() {
        return new Promise((resolve) => setTimeout(resolve, 50));
    }

    // The success check of HTTPLoader (_onRequestEnd) for a GET request
    function isHttpLoaderSuccess(response) {
        return response.status >= 200 && response.status <= 299 && !!response.data;
    }

    beforeEach(() => {
        context = {};
        requests = [];
    });

    afterEach(() => {
        // Close every request a test left open: a stalled connection would hold one of the browser's six
        // connections to the dev server
        requests.forEach((request) => {
            if (request.customData.abort) {
                request.customData.abort();
            }
        });
    });

    it('delivers a 200 response: onprogress, then onloadend once, all bytes', async () => {
        const request = createRequest({ chunks: 4, chunkSize: 1024 });
        const response = createResponse();
        createLoader().load(request, response);

        await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce(), WAIT);

        expect(request.customData.onprogress).toHaveBeenCalled();
        expect(request.customData.onprogress).toHaveBeenCalledBefore(request.customData.onloadend);
        expect(response.status).toBe(200);
        expect(isHttpLoaderSuccess(response)).toBe(true);
        expect(receivedBytes(request, response)).toBe(4096);
        expect(request.customData.onabort).not.toHaveBeenCalled();
        expect(request.customData.ontimeout).not.toHaveBeenCalled();
    });

    it('delivers a 404 response: onloadend once with status 404', async () => {
        const request = createRequest({ status: 404 });
        const response = createResponse();
        createLoader().load(request, response);

        await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce(), WAIT);

        expect(response.status).toBe(404);
        expect(isHttpLoaderSuccess(response)).toBe(false);
        expect(request.customData.onabort).not.toHaveBeenCalled();
        expect(request.customData.ontimeout).not.toHaveBeenCalled();
    });

    it('ends a request whose connection fails mid-body: onloadend once, not a success', async () => {
        const request = createRequest({ fail: 'body' });
        const response = createResponse();
        createLoader().load(request, response);

        await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce(), WAIT);

        expect(isHttpLoaderSuccess(response)).toBe(false);
        expect(request.customData.onabort).not.toHaveBeenCalled();
        expect(request.customData.ontimeout).not.toHaveBeenCalled();
    });

    it.each(['headers', 'body'])('times out a request that stalls at its %s: ontimeout, then onloadend, no onabort', async (stall) => {
        const request = createRequest({ stall }, { timeout: 200 });
        const response = createResponse();
        createLoader().load(request, response);

        await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce(), WAIT);

        expect(request.customData.ontimeout).toHaveBeenCalledOnce();
        expect(request.customData.ontimeout).toHaveBeenCalledBefore(request.customData.onloadend);
        expect(request.customData.onabort).not.toHaveBeenCalled();
        expect(isHttpLoaderSuccess(response)).toBe(false);
    });

    it('applies no timeout when the timeout is 0', async () => {
        const request = createRequest({ stall: 'body' }, { timeout: 0 });
        createLoader().load(request, createResponse());

        await vi.waitFor(() => expect(request.customData.onprogress).toHaveBeenCalled(), WAIT);
        // Waits out twice the timeout of the test above
        await new Promise((resolve) => setTimeout(resolve, 400));

        expect(request.customData.ontimeout).not.toHaveBeenCalled();
        expect(request.customData.onloadend).not.toHaveBeenCalled();
    });

    it('aborts a request mid-body: onabort once, no onloadend', async () => {
        const request = createRequest({ stall: 'body' });
        createLoader().load(request, createResponse());
        await vi.waitFor(() => expect(request.customData.onprogress).toHaveBeenCalled(), WAIT);

        request.customData.abort();

        await vi.waitFor(() => expect(request.customData.onabort).toHaveBeenCalledOnce(), WAIT);
        await settle();
        expect(request.customData.onabort).toHaveBeenCalledOnce();
        expect(request.customData.onloadend).not.toHaveBeenCalled();
        expect(request.customData.ontimeout).not.toHaveBeenCalled();
    });

    it('aborts only its own request when two requests overlap on one loader', async () => {
        const loader = createLoader();
        const first = createRequest({ stall: 'body' });
        const second = createRequest({ stall: 'body' });
        loader.load(first, createResponse());
        loader.load(second, createResponse());
        await vi.waitFor(() => {
            expect(first.customData.onprogress).toHaveBeenCalled();
            expect(second.customData.onprogress).toHaveBeenCalled();
        }, WAIT);

        first.customData.abort();
        await settle();

        expect(first.customData.onabort).toHaveBeenCalledOnce();
        expect(second.customData.onabort).not.toHaveBeenCalled();
        expect(second.customData.onloadend).not.toHaveBeenCalled();

        second.customData.abort();
        await settle();

        expect(second.customData.onabort).toHaveBeenCalledOnce();
        expect(first.customData.onabort).toHaveBeenCalledOnce();
    });

    it('ignores an abort after the request completed', async () => {
        const request = createRequest({ chunks: 2 });
        createLoader().load(request, createResponse());
        await vi.waitFor(() => expect(request.customData.onloadend).toHaveBeenCalledOnce(), WAIT);

        request.customData.abort();
        await settle();

        expect(request.customData.onabort).not.toHaveBeenCalled();
        expect(request.customData.onloadend).toHaveBeenCalledOnce();
    });
});
