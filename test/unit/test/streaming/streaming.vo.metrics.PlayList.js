import { describe, it, expect } from 'vite-plus/test';
import { PlayList, PlayListTrace } from '../../../../src/streaming/vo/metrics/PlayList.js';

describe('PlayList', () => {
    describe('constructor', () => {
        [
            {
                Vo: PlayList,
                expected: { start: null, mstart: null, starttype: null, trace: [] }
            },
            {
                Vo: PlayListTrace,
                expected: {
                    representationid: null,
                    subreplevel: null,
                    start: null,
                    mstart: null,
                    duration: null,
                    playbackspeed: null,
                    stopreason: null
                }
            }
        ].forEach(({ Vo, expected }) => {
            it(`sets the default values of ${Vo.name}`, () => {
                const vo = new Vo();

                expect({ ...vo }).toEqual(expected);
            });
        });

        it('gives each PlayList its own trace list', () => {
            const first = new PlayList();
            const second = new PlayList();

            first.trace.push(new PlayListTrace());

            expect(second.trace).toEqual([]);
        });
    });

    describe('constants', () => {
        [
            { name: 'PlayList.INITIAL_PLAYOUT_START_REASON', value: PlayList.INITIAL_PLAYOUT_START_REASON,
                expected: 'initial_playout' },
            { name: 'PlayList.SEEK_START_REASON', value: PlayList.SEEK_START_REASON, expected: 'seek' },
            { name: 'PlayList.RESUME_FROM_PAUSE_START_REASON', value: PlayList.RESUME_FROM_PAUSE_START_REASON,
                expected: 'resume' },
            { name: 'PlayList.METRICS_COLLECTION_START_REASON', value: PlayList.METRICS_COLLECTION_START_REASON,
                expected: 'metrics_collection_start' },
            { name: 'PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON',
                value: PlayListTrace.REPRESENTATION_SWITCH_STOP_REASON, expected: 'representation_switch' },
            { name: 'PlayListTrace.REBUFFERING_REASON', value: PlayListTrace.REBUFFERING_REASON,
                expected: 'rebuffering' },
            { name: 'PlayListTrace.USER_REQUEST_STOP_REASON', value: PlayListTrace.USER_REQUEST_STOP_REASON,
                expected: 'user_request' },
            { name: 'PlayListTrace.END_OF_PERIOD_STOP_REASON', value: PlayListTrace.END_OF_PERIOD_STOP_REASON,
                expected: 'end_of_period' },
            { name: 'PlayListTrace.END_OF_CONTENT_STOP_REASON', value: PlayListTrace.END_OF_CONTENT_STOP_REASON,
                expected: 'end_of_content' },
            { name: 'PlayListTrace.METRICS_COLLECTION_STOP_REASON',
                value: PlayListTrace.METRICS_COLLECTION_STOP_REASON, expected: 'metrics_collection_end' },
            { name: 'PlayListTrace.FAILURE_STOP_REASON', value: PlayListTrace.FAILURE_STOP_REASON, expected: 'failure' }
        ].forEach(({ name, value, expected }) => {
            it(`defines ${name} as '${expected}'`, () => {
                expect(value).toBe(expected);
            });
        });
    });
});
