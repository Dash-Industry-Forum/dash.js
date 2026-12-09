import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import ReportingController from '../../../../src/streaming/metrics/controllers/ReportingController.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('ReportingController', () => {
    let context;
    let reportingFactory;
    let reportingFactoryConfig;
    let rangeController;

    function createUnderTest(config = { debug: {}, metricsConstants: {}, mediaPlayerModel: {} }) {
        return ReportingController(context).create(config);
    }

    function createReporter() {
        return { report: vi.fn(), reset: vi.fn() };
    }

    beforeEach(() => {
        context = {};
        rangeController = { isEnabled: vi.fn() };
        reportingFactory = { create: vi.fn() };
        FactoryMaker.extend('ReportingFactory', (config) => {
            reportingFactoryConfig = config;
            return reportingFactory;
        }, false, context);
    });

    it('passes its config to the ReportingFactory', () => {
        const config = { debug: {}, metricsConstants: {}, mediaPlayerModel: {} };

        createUnderTest(config);

        expect(reportingFactoryConfig).toBe(config);
    });

    describe('initialize', () => {
        it('creates a reporter for the first recognised Reporting entry only', () => {
            const reporting = [{ schemeIdUri: 'a' }, { schemeIdUri: 'b' }, { schemeIdUri: 'c' }];
            reportingFactory.create.mockReturnValueOnce(null).mockReturnValueOnce(createReporter());
            const reportingController = createUnderTest();

            reportingController.initialize(reporting, rangeController);

            expect(reportingFactory.create).toHaveBeenCalledTimes(2);
            expect(reportingFactory.create).toHaveBeenNthCalledWith(1, reporting[0], rangeController);
            expect(reportingFactory.create).toHaveBeenNthCalledWith(2, reporting[1], rangeController);
        });
    });

    describe('report', () => {
        it('forwards the type and values to the created reporter', () => {
            const reporter = createReporter();
            reportingFactory.create.mockReturnValueOnce(null).mockReturnValueOnce(reporter);
            const reportingController = createUnderTest();
            reportingController.initialize([{ schemeIdUri: 'a' }, { schemeIdUri: 'b' }], rangeController);
            const vos = [{ errorcode: 'C00' }];

            reportingController.report('DVBErrors', vos);

            expect(reporter.report).toHaveBeenCalledExactlyOnceWith('DVBErrors', vos);
        });

        it('forwards to the reporters of every initialize call', () => {
            const first = createReporter();
            const second = createReporter();
            reportingFactory.create.mockReturnValueOnce(first).mockReturnValueOnce(second);
            const reportingController = createUnderTest();
            reportingController.initialize([{ schemeIdUri: 'a' }], rangeController);
            reportingController.initialize([{ schemeIdUri: 'b' }], rangeController);

            reportingController.report('BufferLevel', []);

            expect(first.report).toHaveBeenCalledWith('BufferLevel', []);
            expect(second.report).toHaveBeenCalledWith('BufferLevel', []);
        });
    });

    describe('reset', () => {
        it('resets and forgets all reporters', () => {
            const reporter = createReporter();
            reportingFactory.create.mockReturnValue(reporter);
            const reportingController = createUnderTest();
            reportingController.initialize([{ schemeIdUri: 'a' }], rangeController);

            reportingController.reset();
            reportingController.report('DVBErrors', []);

            expect(reporter.reset).toHaveBeenCalledOnce();
            expect(reporter.report).not.toHaveBeenCalled();
        });
    });
});
