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

// Test route for the loader contract suite (test/unit/test/streaming/streaming.net.loaderContract.js). It serves
// real HTTP responses from the Vitest dev server, so the suite runs the browser's native XMLHttpRequest and fetch().
//
// GET /__dashjs-test/loader with the query parameters (all optional):
//   status     HTTP status, default 200. A status outside 2xx sends one chunk and ends.
//   chunks     number of chunks, default 4. Each chunk is one complete ISO BMFF mdat box.
//   chunkSize  bytes per chunk, default 1024.
//   stall      headers: never send the headers. body: send the headers and the first chunk, then nothing.
//   fail       body: send the headers and the first chunk, then destroy the socket.

export const LOADER_CONTRACT_ROUTE = '/__dashjs-test/loader';

const CHUNK_INTERVAL_MS = 10;
const FAIL_DELAY_MS = 20;
// Closes any response that is still open after this time, so a stalled response never outlives its test
const MAX_OPEN_MS = 5000;

function createMdatBox(size) {
    const box = Buffer.alloc(size);
    box.writeUInt32BE(size, 0);
    box.write('mdat', 4, 'latin1');
    return box;
}

function handleLoaderContractRequest(req, res) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const status = Number(query.get('status') || 200);
    const chunks = Number(query.get('chunks') || 4);
    const chunkSize = Number(query.get('chunkSize') || 1024);
    const stall = query.get('stall');
    const fail = query.get('fail');
    const timers = [];

    const later = (fn, ms) => timers.push(setTimeout(fn, ms));
    later(() => res.destroy(), MAX_OPEN_MS);
    req.on('close', () => timers.forEach(clearTimeout));

    if (stall === 'headers') {
        return;
    }

    res.writeHead(status, {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store'
    });
    res.write(createMdatBox(chunkSize));

    if (status < 200 || status > 299) {
        res.end();
        return;
    }
    if (stall === 'body') {
        return;
    }
    if (fail === 'body') {
        later(() => res.socket.destroy(), FAIL_DELAY_MS);
        return;
    }

    for (let i = 1; i < chunks; i++) {
        later(() => {
            res.write(createMdatBox(chunkSize));
            if (i === chunks - 1) {
                res.end();
            }
        }, i * CHUNK_INTERVAL_MS);
    }
    if (chunks <= 1) {
        res.end();
    }
}

export function loaderContractServer() {
    return {
        name: 'dashjs:loader-contract-server',
        apply: 'serve',
        configureServer(server) {
            // Registered directly, not in a returned function, so it runs before Vite's own middlewares
            server.middlewares.use(LOADER_CONTRACT_ROUTE, handleLoaderContractRequest);
        }
    };
}
