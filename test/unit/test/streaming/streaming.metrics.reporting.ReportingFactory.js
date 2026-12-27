import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ReportingFactory from '../../../../src/streaming/metrics/reporting/ReportingFactory.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import DebugMock from '../../mocks/DebugMock.js';

describe('ReportingFactory', () => {
    const DVB_SCHEME = 'urn:dvb:dash:reporting:2014';
    let context;
    let debug;
    let mediaPlayerModel;
    let rangeController;
    let reporterStub;
    let reporterConfig;

    function stubDVBReporting() {
        FactoryMaker.extend('DVBReporting', function (config) {
            reporterConfig = config;
            reporterStub = { initialize: vi.fn(), report: vi.fn(), reset: vi.fn() };
            return reporterStub;
        }, false, context);
    }

    function createUnderTest(overrides = {}) {
        return ReportingFactory(context).getInstance({
            debug,
            metricsConstants: MetricsConstants,
            mediaPlayerModel,
            ...overrides
        });
    }

    beforeEach(() => {
        context = {};
        debug = new DebugMock();
        mediaPlayerModel = { id: 'mediaPlayerModel' };
        rangeController = { isEnabled: vi.fn(() => true) };
        reporterStub = undefined;
        reporterConfig = undefined;
        FactoryMaker.extend('RNG', () => ({ random: vi.fn(() => 0) }), false, context);
    });

    describe('create', () => {
        it('creates and initialises a DVBReporting for the DVB reporting scheme', () => {
            stubDVBReporting();
            const factory = createUnderTest();
            const entry = { schemeIdUri: DVB_SCHEME, dvbReportingUrl: 'https://report.example.com/' };

            const reporter = factory.create(entry, rangeController);

            expect(reporter).toBe(reporterStub);
            expect(reporterConfig).toEqual({ metricsConstants: MetricsConstants, mediaPlayerModel });
            expect(reporter.initialize).toHaveBeenCalledExactlyOnceWith(entry, rangeController);
        });

        it('passes an empty media player model when none is configured', () => {
            stubDVBReporting();
            const factory = createUnderTest({ mediaPlayerModel: undefined });

            factory.create({ schemeIdUri: DVB_SCHEME }, rangeController);

            expect(reporterConfig.mediaPlayerModel).toEqual({});
        });

        it('returns null and logs an error for an unknown scheme', () => {
            const factory = createUnderTest();

            const reporter = factory.create({ schemeIdUri: 'urn:example:unknown' }, rangeController);

            expect(reporter).toBeNull();
            expect(debug.log.error).toContain('could not create Reporting with schemeIdUri urn:example:unknown');
        });

        it('returns null and logs an error when the reporter fails to initialise', () => {
            const factory = createUnderTest();

            const reporter = factory.create({ schemeIdUri: DVB_SCHEME }, rangeController);

            expect(reporter).toBeNull();
            expect(debug.log.error).toContain('MPD parameter missing "dvb:reportingUrl"');
        });

        it('throws when a reporter cannot be created and no debug is configured', () => {
            const factory = createUnderTest({ debug: undefined });

            // Current behaviour, not the intended one (#5299): without config.debug the logger is an empty object, so
            // the catch block throws a TypeError from logger.error instead of returning null.
            expect(() => factory.create({ schemeIdUri: 'urn:example:unknown' }, rangeController)).toThrow(TypeError);
        });
    });

    describe('register', () => {
        it('creates reporters for a registered scheme', () => {
            const customReporter = { initialize: vi.fn() };
            const customFactory = vi.fn(() => ({ create: () => customReporter }));
            const factory = createUnderTest();
            const entry = { schemeIdUri: 'urn:example:custom' };

            factory.register('urn:example:custom', customFactory);
            const reporter = factory.create(entry, rangeController);

            expect(reporter).toBe(customReporter);
            expect(customFactory).toHaveBeenCalledWith(context);
            expect(customReporter.initialize).toHaveBeenCalledExactlyOnceWith(entry, rangeController);
        });
    });

    describe('unregister', () => {
        it('returns null for a scheme that was unregistered', () => {
            stubDVBReporting();
            const factory = createUnderTest();

            factory.unregister(DVB_SCHEME);
            const reporter = factory.create({ schemeIdUri: DVB_SCHEME }, rangeController);

            expect(reporter).toBeNull();
            expect(reporterStub).toBeUndefined();
        });
    });

    it('creates reporters when the factory was created without a config', () => {
        stubDVBReporting();
        const factory = ReportingFactory(context).getInstance();

        const reporter = factory.create({ schemeIdUri: DVB_SCHEME }, rangeController);

        expect(reporter).toBe(reporterStub);
        expect(reporterConfig).toEqual({ metricsConstants: undefined, mediaPlayerModel: {} });
    });

    it('returns the same instance for the same context', () => {
        const factory = createUnderTest();

        const other = ReportingFactory(context).getInstance();

        expect(other).toBe(factory);
    });
});
