import { describe, it, expect } from 'vite-plus/test';
import {
    ManifestUpdate,
    ManifestUpdateStreamInfo,
    ManifestUpdateRepresentationInfo
} from '../../../../src/streaming/vo/metrics/ManifestUpdate.js';

describe('ManifestUpdate', () => {
    describe('constructor', () => {
        [
            {
                Vo: ManifestUpdate,
                expected: {
                    mediaType: null,
                    type: null,
                    requestTime: null,
                    fetchTime: null,
                    availabilityStartTime: null,
                    presentationStartTime: 0,
                    clientTimeOffset: 0,
                    currentTime: null,
                    buffered: null,
                    latency: 0,
                    streamInfo: [],
                    representationInfo: []
                }
            },
            {
                Vo: ManifestUpdateStreamInfo,
                expected: { id: null, index: null, start: null, duration: null }
            },
            {
                Vo: ManifestUpdateRepresentationInfo,
                expected: { id: null, index: null, mediaType: null, presentationTimeOffset: null, startNumber: null }
            }
        ].forEach(({ Vo, expected }) => {
            it(`sets the default values of ${Vo.name}`, () => {
                const vo = new Vo();

                expect({ ...vo }).toEqual(expected);
            });
        });

        it('gives each ManifestUpdate its own stream and representation info lists', () => {
            const first = new ManifestUpdate();
            const second = new ManifestUpdate();

            first.streamInfo.push(new ManifestUpdateStreamInfo());
            first.representationInfo.push(new ManifestUpdateRepresentationInfo());

            expect(second.streamInfo).toEqual([]);
            expect(second.representationInfo).toEqual([]);
        });
    });
});
