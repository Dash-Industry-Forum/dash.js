import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ContentSteeringSelector from '../../../../src/streaming/utils/baseUrlResolution/ContentSteeringSelector.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('ContentSteeringSelector', () => {
    const BASE_URLS = [
        { url: 'https://cdn-a.example.com/', serviceLocation: 'cdn-a' },
        { url: 'https://cdn-b.example.com/', serviceLocation: 'cdn-b' },
        { url: 'https://cdn-c.example.com/', serviceLocation: 'cdn-c' }
    ];
    let context;
    let contentSteeringController;
    let blacklist;
    let blacklistController;

    function createContentSteeringController({ manifestData = null, responseData = null } = {}) {
        return {
            getSteeringDataFromManifest: vi.fn(() => manifestData),
            getCurrentSteeringResponseData: vi.fn(() => responseData)
        };
    }

    function createUnderTest(steering = {}) {
        contentSteeringController = createContentSteeringController(steering);
        FactoryMaker.extend('ContentSteeringController', () => contentSteeringController, false, context);
        const selector = ContentSteeringSelector(context).create();
        selector.setConfig({ blacklistController });
        return selector;
    }

    beforeEach(() => {
        context = {};
        blacklist = [];
        blacklistController = { contains: vi.fn((serviceLocation) => blacklist.includes(serviceLocation)) };
    });

    describe('setConfig', () => {
        it('uses the content steering controller from the config', () => {
            const selector = createUnderTest();
            const otherController = createContentSteeringController({ responseData: { pathwayPriority: ['cdn-b'] } });

            selector.setConfig({ contentSteeringController: otherController });
            const index = selector.selectBaseUrlIndex({ selectedIdx: 0, baseUrls: BASE_URLS });

            expect(index).toBe(1);
            expect(contentSteeringController.getCurrentSteeringResponseData).not.toHaveBeenCalled();
        });

        it('keeps the blacklist and content steering controllers when the config has none', () => {
            const selector = createUnderTest({ responseData: { pathwayPriority: ['cdn-a', 'cdn-c'] } });
            blacklist = ['cdn-a'];

            selector.setConfig({});
            const index = selector.selectBaseUrlIndex({ selectedIdx: 0, baseUrls: BASE_URLS });

            expect(index).toBe(2);
            expect(blacklistController.contains).toHaveBeenCalledWith('cdn-a');
        });
    });

    describe('selectBaseUrlIndex', () => {
        describe('with the default service locations of the manifest', () => {
            [
                { title: 'the first default service location', defaults: ['cdn-b', 'cdn-a'], blocked: [], index: 1 },
                {
                    title: 'the next default service location when the first is blacklisted',
                    defaults: ['cdn-b', 'cdn-c'],
                    blocked: ['cdn-b'],
                    index: 2
                },
                {
                    title: 'the next default service location when the first has no base URL',
                    defaults: ['cdn-x', 'cdn-c'],
                    blocked: [],
                    index: 2
                },
                { title: 'NaN when all are blacklisted', defaults: ['cdn-a'], blocked: ['cdn-a'], index: NaN },
                { title: 'NaN when the list is empty', defaults: [], blocked: [], index: NaN }
            ].forEach(({ title, defaults, blocked, index }) => {
                it(`returns ${title} when no base URL is selected yet`, () => {
                    const selector = createUnderTest({ manifestData: { defaultServiceLocationArray: defaults } });
                    blacklist = blocked;

                    const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls: BASE_URLS });

                    expect(result).toBe(index);
                });
            });

            it('returns NaN when the manifest has no content steering data', () => {
                const selector = createUnderTest();

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls: BASE_URLS });

                expect(result).toBeNaN();
                expect(contentSteeringController.getSteeringDataFromManifest).toHaveBeenCalledOnce();
            });

            it('ignores the manifest when a base URL is already selected', () => {
                const selector = createUnderTest({ manifestData: { defaultServiceLocationArray: ['cdn-b'] } });

                const result = selector.selectBaseUrlIndex({ selectedIdx: 0, baseUrls: BASE_URLS });

                expect(result).toBeNaN();
                expect(contentSteeringController.getSteeringDataFromManifest).not.toHaveBeenCalled();
            });

            it('returns NaN when the data has no base URLs', () => {
                const selector = createUnderTest({ manifestData: { defaultServiceLocationArray: ['cdn-b'] } });

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN });

                expect(result).toBeNaN();
            });

            it('ignores base URLs without a service location', () => {
                const selector = createUnderTest({ manifestData: { defaultServiceLocationArray: ['cdn-b'] } });
                const baseUrls = [{ url: 'https://plain.example.com/' }, BASE_URLS[1]];

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls });

                expect(result).toBe(1);
            });

            it('does not match an empty service location', () => {
                const selector = createUnderTest({ manifestData: { defaultServiceLocationArray: ['', 'cdn-b'] } });
                const baseUrls = [{ url: 'https://plain.example.com/', serviceLocation: '' }, BASE_URLS[1]];

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls });

                expect(result).toBe(1);
            });
        });

        describe('with the response of the steering server', () => {
            it('returns the index of the first pathway that is not blacklisted', () => {
                const selector = createUnderTest({ responseData: { pathwayPriority: ['cdn-c', 'cdn-a'] } });
                blacklist = ['cdn-c'];

                const result = selector.selectBaseUrlIndex({ selectedIdx: 1, baseUrls: BASE_URLS });

                expect(result).toBe(0);
                expect(blacklistController.contains.mock.calls).toEqual([['cdn-c'], ['cdn-a']]);
            });

            it('takes precedence over the default service locations of the manifest', () => {
                const selector = createUnderTest({
                    manifestData: { defaultServiceLocationArray: ['cdn-a'] },
                    responseData: { pathwayPriority: ['cdn-c'] }
                });

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls: BASE_URLS });

                expect(result).toBe(2);
            });

            it('returns NaN when all pathways are blacklisted, even if the manifest default is not', () => {
                const selector = createUnderTest({
                    manifestData: { defaultServiceLocationArray: ['cdn-a'] },
                    responseData: { pathwayPriority: ['cdn-b'] }
                });
                blacklist = ['cdn-b'];

                const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls: BASE_URLS });

                expect(result).toBeNaN();
            });

            [
                { title: 'there is no response', responseData: null, baseUrls: BASE_URLS, index: 0 },
                { title: 'the response has no pathway priority', responseData: {}, baseUrls: BASE_URLS, index: 0 },
                {
                    title: 'the pathway priority is empty',
                    responseData: { pathwayPriority: [] },
                    baseUrls: BASE_URLS,
                    index: 0
                },
                {
                    title: 'the base URL list is empty',
                    responseData: { pathwayPriority: ['cdn-c'] },
                    baseUrls: [],
                    index: NaN
                }
            ].forEach(({ title, responseData, baseUrls, index }) => {
                it(`keeps the result of the manifest when ${title}`, () => {
                    const selector = createUnderTest({
                        manifestData: { defaultServiceLocationArray: ['cdn-a'] },
                        responseData
                    });

                    const result = selector.selectBaseUrlIndex({ selectedIdx: NaN, baseUrls });

                    expect(result).toBe(index);
                });
            });
        });
    });
});
