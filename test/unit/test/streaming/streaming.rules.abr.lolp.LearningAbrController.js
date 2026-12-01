import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import LearningAbrController from '../../../../src/streaming/rules/abr/lolp/LearningAbrController.js';

// Three Representations at 1, 2 and 4 Mbit/s. The controller normalizes bitrates by the magnitude of the bitrate
// vector (4.58 Mbit/s) and selects the neuron closest to the measured throughput. Neurons at or above the throughput
// (minus 10 kbit/s) count 100 times on the throughput axis, except the lowest one.
describe('LearningAbrController', () => {
    const SEGMENT_DURATION = 2;
    const BUFFER_MIN = 0.3;

    let context;
    let mediaInfo;
    let representations;
    let abrController;
    let weightSelector;
    let learningAbrController;

    function createUnderTest() {
        return LearningAbrController(context).create();
    }

    function nextQuality({ throughput, bufferLevel = 10, current = representations[0], latency = 0.5 }) {
        return learningAbrController.getNextQuality(abrController, mediaInfo, throughput, latency, bufferLevel, 1,
            current, weightSelector);
    }

    beforeEach(() => {
        context = {};
        mediaInfo = { type: 'video' };
        representations = [1000000, 2000000, 4000000].map((bandwidth, i) => ({ id: `r${i}`, bandwidth }));
        abrController = { getPossibleVoRepresentationsFilteredBySettings: vi.fn(() => representations) };
        weightSelector = {
            getSegmentDuration: () => SEGMENT_DURATION,
            getMinBuffer: () => BUFFER_MIN,
            getNextBufferWithBitrate: vi.fn(() => 10),
            findWeightVector: vi.fn(() => [1, 1, 1, 1])
        };
        learningAbrController = createUnderTest();
    });

    describe('getNextQuality', () => {
        [
            { throughput: 1500000, expected: 0 },
            { throughput: 3000000, expected: 1 },
            { throughput: 10000000, expected: 2 }
        ].forEach(({ throughput, expected }) => {
            it(`selects r${expected} at a throughput of ${throughput / 1000} kbit/s`, () => {
                const representation = nextQuality({ throughput });

                expect(representation).toBe(representations[expected]);
            });
        });

        it('does not select a Representation whose download would drain the buffer below the minimum', () => {
            // r1 would be selected at 3 Mbit/s, see above
            weightSelector.getNextBufferWithBitrate.mockImplementation((bandwidth) => (bandwidth > 1000000 ? 0.1 : 10));

            const representation = nextQuality({ throughput: 3000000 });

            expect(representation).toBe(representations[0]);
        });

        it('selects the weights of the dynamic weight selector for the current situation', () => {
            nextQuality({ throughput: 3000000, bufferLevel: 8, latency: 0.7 });

            // The expected rebuffering is always 0 here: with less buffer the controller switches down before
            expect(weightSelector.findWeightVector).toHaveBeenCalledWith(expect.any(Array), 0.7, 8, 0, 3000000, 1);
        });

        it('builds the neurons once from the Representations of the MediaInfo', () => {
            // Current behaviour (#5246): the neurons stay from the first Representations until reset, also after a
            // period or track change
            nextQuality({ throughput: 3000000 });
            nextQuality({ throughput: 3000000 });

            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledOnce();
            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledWith(mediaInfo, true);
        });

        it('builds the neurons again after reset', () => {
            nextQuality({ throughput: 3000000 });

            learningAbrController.reset();
            nextQuality({ throughput: 3000000 });

            expect(abrController.getPossibleVoRepresentationsFilteredBySettings).toHaveBeenCalledTimes(2);
        });
    });

    describe('getNextQuality with a low buffer', () => {
        // 2 s of the current Representation do not fit into the buffer minus the 0.3 s minimum
        [
            {
                title: 'switches down to the highest Representation below the throughput',
                current: 2, throughput: 2500000, expected: 1
            },
            {
                title: 'switches down to r0 when r1 is above the throughput',
                current: 2, throughput: 1500000, expected: 0
            },
            {
                title: 'keeps the current Representation when no lower one is below the throughput',
                current: 1, throughput: 900000, expected: 1
            }
        ].forEach(({ title, current, throughput, expected }) => {
            it(title, () => {
                const representation = nextQuality({ throughput, bufferLevel: 1, current: representations[current] });

                expect(representation).toBe(representations[expected]);
                expect(weightSelector.findWeightVector).not.toHaveBeenCalled();
            });
        });
    });
});
