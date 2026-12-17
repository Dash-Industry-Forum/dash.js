import { describe, it, expect } from 'vite-plus/test';
import ExternalSubtitle from '../../../../src/streaming/vo/ExternalSubtitle.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';

describe('ExternalSubtitle', () => {
    function createUnderTest(overrides = {}) {
        return new ExternalSubtitle({
            id: 'subtitle-en',
            url: 'https://cdn.example.com/subtitles/en.vtt',
            language: 'en',
            mimeType: 'text/vtt',
            bandwidth: 256,
            periodId: 'period-1',
            ...overrides
        });
    }

    describe('constructor', () => {
        it('takes the id, url, language, mime type, bandwidth and period id of the object', () => {
            const externalSubtitle = createUnderTest({ ignored: true });

            expect({ ...externalSubtitle }).toEqual({
                id: 'subtitle-en',
                url: 'https://cdn.example.com/subtitles/en.vtt',
                language: 'en',
                mimeType: 'text/vtt',
                bandwidth: 256,
                periodId: 'period-1'
            });
        });

        [undefined, null, ''].forEach((periodId) => {
            it(`sets the period id to null when it is ${JSON.stringify(periodId)}`, () => {
                const externalSubtitle = createUnderTest({ periodId });

                expect(externalSubtitle.periodId).toBeNull();
            });
        });

        it('throws when no object is given', () => {
            expect(() => new ExternalSubtitle()).toThrow(TypeError);
        });
    });

    describe('serializeToMpdParserFormat', () => {
        it('returns an AdaptationSet with one Representation that points to the subtitle url', () => {
            const externalSubtitle = createUnderTest();

            const adaptationSet = externalSubtitle.serializeToMpdParserFormat();

            expect(adaptationSet).toEqual({
                tagName: DashConstants.ADAPTATION_SET,
                mimeType: 'text/vtt',
                lang: 'en',
                Representation: [
                    {
                        tagName: DashConstants.REPRESENTATION,
                        id: 'subtitle-en',
                        bandwidth: 256,
                        BaseURL: [
                            {
                                tagName: DashConstants.BASE_URL,
                                __text: 'https://cdn.example.com/subtitles/en.vtt'
                            }
                        ],
                        mimeType: 'text/vtt'
                    }
                ]
            });
        });

        it('reflects fields changed after construction', () => {
            const externalSubtitle = createUnderTest();
            externalSubtitle.url = 'https://cdn.example.com/subtitles/en-v2.vtt';
            externalSubtitle.language = 'en-GB';

            const adaptationSet = externalSubtitle.serializeToMpdParserFormat();

            expect(adaptationSet.lang).toBe('en-GB');
            expect(adaptationSet.Representation[0].BaseURL[0].__text).toBe('https://cdn.example.com/subtitles/en-v2.vtt');
        });
    });
});
