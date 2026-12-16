import { describe, it, expect } from 'vite-plus/test';
import IsoBox from '../../../../src/streaming/vo/IsoBox.js';

describe('IsoBox', () => {
    // boxData is a box of @svta/cml-iso-bmff. BoxParser adds the offset and the size to a top box.
    function createUnderTest(overrides = {}) {
        return new IsoBox({ offset: 8, type: 'free', size: 16, ...overrides });
    }

    describe('constructor', () => {
        it('takes the offset, type and size, and marks the box complete', () => {
            const isoBox = createUnderTest({ ignored: true });

            expect({ ...isoBox }).toEqual({ offset: 8, type: 'free', size: 16, boxes: [], isComplete: true });
        });

        it('marks a truncated box as not complete', () => {
            const isoBox = createUnderTest({ incomplete: true });

            expect(isoBox.isComplete).toBe(false);
        });

        it('wraps the child boxes in IsoBox instances, recursively', () => {
            const isoBox = createUnderTest({
                type: 'moof',
                boxes: [
                    { type: 'mfhd', sequenceNumber: 3 },
                    { type: 'traf', boxes: [{ type: 'tfdt', baseMediaDecodeTime: 40 }] }
                ]
            });

            expect(isoBox.boxes).toHaveLength(2);
            expect(isoBox.boxes[0]).toBeInstanceOf(IsoBox);
            expect(isoBox.boxes[0]).toEqual(expect.objectContaining({ type: 'mfhd', sequence_number: 3 }));
            expect(isoBox.boxes[1].boxes[0]).toBeInstanceOf(IsoBox);
            expect(isoBox.boxes[1].boxes[0]).toEqual(expect.objectContaining({ type: 'tfdt', baseMediaDecodeTime: 40 }));
        });

        [
            {
                type: 'mdhd',
                data: { timescale: 90000, duration: 100 },
                expected: { timescale: 90000 }
            },
            {
                type: 'mfhd',
                data: { sequenceNumber: 7 },
                expected: { sequence_number: 7 }
            },
            {
                type: 'subs',
                data: {
                    entries: [{
                        sampleDelta: 1,
                        subsamples: [
                            { subsampleSize: 10, subsamplePriority: 2, discardable: 1, codecSpecificParameters: 3 }
                        ]
                    }]
                },
                expected: {
                    entry_count: 1,
                    entries: [{
                        sample_delta: 1,
                        subsample_count: 1,
                        subsamples: [
                            { subsample_size: 10, subsample_priority: 2, discardable: 1, codec_specific_parameters: 3 }
                        ]
                    }]
                }
            },
            {
                type: 'tfhd',
                data: {
                    baseDataOffset: 100,
                    sampleDescriptionIndex: 1,
                    defaultSampleDuration: 512,
                    defaultSampleSize: 2048,
                    defaultSampleFlags: 0x10000,
                    flags: 0x38,
                    trackId: 1
                },
                expected: {
                    base_data_offset: 100,
                    sample_description_index: 1,
                    default_sample_duration: 512,
                    default_sample_size: 2048,
                    default_sample_flags: 0x10000,
                    flags: 0x38
                }
            },
            {
                type: 'tfdt',
                data: { version: 1, baseMediaDecodeTime: 900000, flags: 0 },
                expected: { version: 1, baseMediaDecodeTime: 900000, flags: 0 }
            },
            {
                type: 'prft',
                data: {
                    version: 0,
                    referenceTrackId: 1,
                    ntpTimestampSec: 3900000000,
                    ntpTimestampFrac: 2147483648,
                    mediaTime: 45000,
                    flags: 24
                },
                expected: {
                    version: 0,
                    reference_track_ID: 1,
                    ntp_timestamp_sec: 3900000000,
                    ntp_timestamp_frac: 2147483648,
                    media_time: 45000,
                    flags: 24
                }
            }
        ].forEach(({ type, data, expected }) => {
            it(`takes only the ${type} specific fields`, () => {
                const isoBox = createUnderTest({ type, ...data });

                expect({ ...isoBox }).toEqual({ offset: 8, type, size: 16, boxes: [], isComplete: true, ...expected });
            });
        });

        describe('sidx', () => {
            it('copies the reference type, size and subsegment duration of each reference', () => {
                const references = [
                    { referenceType: 0, referencedSize: 1000, subsegmentDuration: 90000, startsWithSap: 1 },
                    { referenceType: 1, referencedSize: 2000, subsegmentDuration: 45000, sapType: 1 }
                ];

                const isoBox = createUnderTest({
                    type: 'sidx',
                    timescale: 90000,
                    earliestPresentationTime: 0,
                    firstOffset: 0,
                    references
                });

                expect(isoBox.timescale).toBe(90000);
                expect(isoBox.earliest_presentation_time).toBe(0);
                expect(isoBox.first_offset).toBe(0);
                expect(isoBox.references).toEqual([
                    { reference_type: 0, referenced_size: 1000, subsegment_duration: 90000 },
                    { reference_type: 1, referenced_size: 2000, subsegment_duration: 45000 }
                ]);
                expect(isoBox.references).not.toBe(references);
            });

            it('keeps the references undefined when the box has none', () => {
                const isoBox = createUnderTest({ type: 'sidx', timescale: 1000 });

                expect(isoBox.references).toBeUndefined();
                expect(isoBox.timescale).toBe(1000);
            });
        });

        describe('emsg', () => {
            const emsgData = {
                type: 'emsg',
                id: 5,
                value: '1',
                timescale: 1000,
                schemeIdUri: 'urn:mpeg:dash:event:2012',
                presentationTimeDelta: 100,
                presentationTime: 50000,
                eventDuration: 2000,
                messageData: new Uint8Array([1, 2, 3])
            };

            [
                { version: 0, expectedVersion: 0, expectedDelta: 100 },
                { version: 1, expectedVersion: 1, expectedDelta: 50000 },
                { version: undefined, expectedVersion: 0, expectedDelta: 100 },
                { version: 2, expectedVersion: 0, expectedDelta: 100 }
            ].forEach(({ version, expectedVersion, expectedDelta }) => {
                it(`uses version ${expectedVersion} and its presentation time when the version is ${version}`, () => {
                    const isoBox = createUnderTest({ ...emsgData, version });

                    expect(isoBox.version).toBe(expectedVersion);
                    expect(isoBox.presentation_time_delta).toBe(expectedDelta);
                    expect(isoBox).toEqual(expect.objectContaining({
                        id: 5,
                        value: '1',
                        timescale: 1000,
                        scheme_id_uri: 'urn:mpeg:dash:event:2012',
                        event_duration: 2000,
                        message_data: emsgData.messageData
                    }));
                });
            });
        });

        describe('trun', () => {
            it('copies the size, duration and composition time offset of each sample', () => {
                const samples = [
                    { sampleSize: 100, sampleDuration: 512, sampleCompositionTimeOffset: 0, sampleFlags: 1 },
                    { sampleSize: 200, sampleDuration: 1024, sampleCompositionTimeOffset: 512 }
                ];

                const isoBox = createUnderTest({
                    type: 'trun',
                    firstSampleFlags: 0x2000000,
                    dataOffset: 120,
                    flags: 0x305,
                    samples
                });

                expect(isoBox).toEqual(expect.objectContaining({
                    sample_count: 2,
                    first_sample_flags: 0x2000000,
                    data_offset: 120,
                    flags: 0x305
                }));
                expect(isoBox.samples).toEqual([
                    { sample_size: 100, sample_duration: 512, sample_composition_time_offset: 0 },
                    { sample_size: 200, sample_duration: 1024, sample_composition_time_offset: 512 }
                ]);
                expect(isoBox.samples).not.toBe(samples);
            });

            it('creates one sample with no field per sample of a box that has only a sample count', () => {
                const isoBox = createUnderTest({ type: 'trun', sampleCount: 2 });

                expect(isoBox.sample_count).toBe(2);
                expect(isoBox.samples).toEqual([{}, {}]);
            });

            it('keeps the samples undefined when the box has no samples and no sample count', () => {
                const isoBox = createUnderTest({ type: 'trun' });

                expect(isoBox.samples).toBeUndefined();
                expect(isoBox.sample_count).toBeUndefined();
            });
        });
    });

    describe('child box lookup', () => {
        function createMoof() {
            return createUnderTest({
                type: 'moof',
                boxes: [
                    { type: 'mfhd' },
                    { type: 'traf', boxes: [{ type: 'tfhd' }] },
                    { type: 'traf', boxes: [] }
                ]
            });
        }

        describe('getChildBox', () => {
            it('returns the first child box of the type', () => {
                const isoBox = createMoof();

                const childBox = isoBox.getChildBox('traf');

                expect(childBox).toBe(isoBox.boxes[1]);
            });

            it('returns undefined when no child box has the type', () => {
                const isoBox = createMoof();

                expect(isoBox.getChildBox('tfdt')).toBeUndefined();
            });
        });

        describe('getChildBoxes', () => {
            it('returns all child boxes of the type in order', () => {
                const isoBox = createMoof();

                const childBoxes = isoBox.getChildBoxes('traf');

                expect(childBoxes).toEqual([isoBox.boxes[1], isoBox.boxes[2]]);
                expect(childBoxes[0]).toBe(isoBox.boxes[1]);
                expect(childBoxes[1]).toBe(isoBox.boxes[2]);
            });

            it('returns an empty array when no child box has the type', () => {
                const isoBox = createMoof();

                expect(isoBox.getChildBoxes('tfdt')).toEqual([]);
            });
        });
    });
});
