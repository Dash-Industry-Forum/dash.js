import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ManifestParsing from '../../../../src/streaming/metrics/utils/ManifestParsing.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import AdapterMock from '../../mocks/AdapterMock.js';

describe('ManifestParsing', () => {
    const SCHEME = 'urn:dvb:dash:reporting:2014';
    let context;

    function createUnderTest(overrides = {}) {
        return ManifestParsing(context).getInstance({
            adapter: new AdapterMock(),
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
    });

    describe('getMetrics', () => {
        it('returns an empty array when no manifest is given', () => {
            const manifestParsing = createUnderTest();

            const metrics = manifestParsing.getMetrics();

            expect(metrics).toEqual([]);
        });

        it('returns an empty array when no manifest is given and the instance was created without config', () => {
            const manifestParsing = ManifestParsing(context).getInstance();

            const metrics = manifestParsing.getMetrics();

            expect(metrics).toEqual([]);
        });

        describe('with a manifest', () => {
            let adapter;

            function createWithAdapter() {
                return createUnderTest({ adapter, constants: Constants });
            }

            function reporting(overrides = {}) {
                return { schemeIdUri: SCHEME, ...overrides };
            }

            beforeEach(() => {
                adapter = {
                    getIsDynamic: vi.fn().mockReturnValue(false),
                    getDuration: vi.fn().mockReturnValue(600),
                    getAvailabilityStartTime: vi.fn().mockReturnValue(1000000),
                    getRegularPeriods: vi.fn().mockReturnValue([{ start: 10 }])
                };
            });

            it('returns an empty array when the manifest has no Metrics element', () => {
                const manifestParsing = createWithAdapter();

                const metrics = manifestParsing.getMetrics({});

                expect(metrics).toEqual([]);
            });

            it('returns one entry per valid Metrics element with its metrics attribute and Reporting', () => {
                const manifestParsing = createWithAdapter();
                const manifest = {
                    Metrics: [
                        { metrics: 'DVBErrors', Reporting: [reporting()] },
                        { metrics: 'BufferLevel', Reporting: [reporting()] }
                    ]
                };

                const metrics = manifestParsing.getMetrics(manifest);

                expect(metrics.map(m => m.metrics)).toEqual(['DVBErrors', 'BufferLevel']);
                expect(metrics[0].Range).toEqual([]);
                expect(adapter.getIsDynamic).toHaveBeenCalledWith(manifest);
            });

            [
                { name: 'without a metrics attribute', metric: { Reporting: [{ schemeIdUri: SCHEME }] } },
                { name: 'without a Reporting element', metric: { metrics: 'DVBErrors' } }
            ].forEach(({ name, metric }) => {
                it(`ignores a Metrics element ${name}`, () => {
                    const manifestParsing = createWithAdapter();

                    const metrics = manifestParsing.getMetrics({ Metrics: [metric] });

                    expect(metrics).toEqual([]);
                });
            });

            describe('Reporting', () => {
                it('copies schemeIdUri, value, dvb:reportingUrl and dvb:probability', () => {
                    const manifestParsing = createWithAdapter();
                    const manifest = {
                        Metrics: [{
                            metrics: 'DVBErrors',
                            Reporting: [reporting({
                                value: '1',
                                'dvb:reportingUrl': 'https://report.example.com/',
                                'dvb:probability': 500
                            })]
                        }]
                    };

                    const [entry] = manifestParsing.getMetrics(manifest);

                    expect(entry.Reporting).toEqual([{
                        schemeIdUri: SCHEME,
                        value: '1',
                        dvbReportingUrl: 'https://report.example.com/',
                        dvbProbability: 500
                    }]);
                });

                it('uses the defaults for missing value, dvb:reportingUrl and dvb:probability', () => {
                    const manifestParsing = createWithAdapter();

                    const [entry] = manifestParsing.getMetrics({
                        Metrics: [{ metrics: 'DVBErrors', Reporting: [reporting()] }]
                    });

                    expect(entry.Reporting).toEqual([{
                        schemeIdUri: SCHEME,
                        value: '',
                        dvbReportingUrl: '',
                        dvbProbability: 1000
                    }]);
                });

                it('ignores a Reporting element without schemeIdUri but keeps the Metrics element', () => {
                    const manifestParsing = createWithAdapter();

                    const metrics = manifestParsing.getMetrics({
                        Metrics: [{ metrics: 'DVBErrors', Reporting: [{ value: '1' }, reporting({ value: '2' })] }]
                    });

                    expect(metrics).toHaveLength(1);
                    expect(metrics[0].Reporting.map(r => r.value)).toEqual(['2']);
                });
            });

            describe('Range', () => {
                function getRanges(range) {
                    const manifestParsing = createWithAdapter();
                    const [entry] = manifestParsing.getMetrics({
                        Metrics: [{ metrics: 'DVBErrors', Range: [range], Reporting: [reporting()] }]
                    });
                    return entry.Range;
                }

                [
                    {
                        name: 'adds starttime to the start of the first Period for a static manifest',
                        dynamic: false,
                        periods: [{ start: 10 }, { start: 100 }],
                        range: { starttime: 5, duration: 20 },
                        expected: { starttime: 15, duration: 20, _useWallClockTime: false }
                    },
                    {
                        name: 'uses starttime alone for a static manifest without Periods',
                        dynamic: false,
                        periods: [],
                        range: { starttime: 5, duration: 20 },
                        expected: { starttime: 5, duration: 20, _useWallClockTime: false }
                    },
                    {
                        name: 'starts at the first Period when starttime is missing',
                        dynamic: false,
                        periods: [{ start: 10 }],
                        range: { duration: 20 },
                        expected: { starttime: 10, duration: 20, _useWallClockTime: false }
                    },
                    {
                        name: 'adds starttime to availabilityStartTime in seconds for a dynamic manifest',
                        dynamic: true,
                        periods: [{ start: 10 }],
                        range: { starttime: 5, duration: 20 },
                        expected: { starttime: 1005, duration: 20, _useWallClockTime: true }
                    },
                    {
                        name: 'uses the Media Presentation duration when duration is missing',
                        dynamic: false,
                        periods: [{ start: 10 }],
                        range: { starttime: 5 },
                        expected: { starttime: 15, duration: 600, _useWallClockTime: false }
                    }
                ].forEach(({ name, dynamic, periods, range, expected }) => {
                    it(name, () => {
                        adapter.getIsDynamic.mockReturnValue(dynamic);
                        adapter.getRegularPeriods.mockReturnValue(periods);

                        const ranges = getRanges(range);

                        expect(ranges).toEqual([expected]);
                    });
                });

                it('does not ask for the Periods of a dynamic manifest', () => {
                    adapter.getIsDynamic.mockReturnValue(true);

                    getRanges({ starttime: 5, duration: 20 });

                    expect(adapter.getRegularPeriods).not.toHaveBeenCalled();
                    expect(adapter.getAvailabilityStartTime).toHaveBeenCalledOnce();
                });
            });
        });
    });
});
