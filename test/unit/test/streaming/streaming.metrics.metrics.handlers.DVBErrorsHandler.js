import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import DVBErrorsHandler from '../../../../src/streaming/metrics/metrics/handlers/DVBErrorsHandler.js';
import MetricsReportingEvents from '../../../../src/streaming/metrics/MetricsReportingEvents.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import EventBus from '../../../../src/core/EventBus.js';

describe('DVBErrorsHandler', () => {
    let context;
    let eventBus;
    let reportingController;
    let onBecameReportingPlayer;

    function createUnderTest(rc = reportingController) {
        const handler = DVBErrorsHandler(context).create({ eventBus, metricsConstants: MetricsConstants });
        handler.initialize(MetricsConstants.DVB_ERRORS, rc);
        return handler;
    }

    beforeEach(() => {
        context = {};
        eventBus = EventBus(context).getInstance();
        reportingController = { report: vi.fn() };
        onBecameReportingPlayer = vi.fn();
        eventBus.on(MetricsReportingEvents.BECAME_REPORTING_PLAYER, onBecameReportingPlayer);
    });

    describe('initialize', () => {
        it('triggers BECAME_REPORTING_PLAYER when metrics initialisation completes', () => {
            createUnderTest();

            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            // Current behaviour, not the intended one (#5299): the event fires without asking the reporter whether
            // the player is a reporting player, so an S00 entry is recorded for a player that is not one
            expect(onBecameReportingPlayer).toHaveBeenCalledOnce();
        });

        it('triggers BECAME_REPORTING_PLAYER only once per initialize', () => {
            createUnderTest();

            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);
            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            expect(onBecameReportingPlayer).toHaveBeenCalledOnce();
        });

        it('triggers BECAME_REPORTING_PLAYER again after a new initialize', () => {
            const handler = createUnderTest();
            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            handler.initialize(MetricsConstants.DVB_ERRORS, reportingController);
            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            expect(onBecameReportingPlayer).toHaveBeenCalledTimes(2);
        });

        it('does not listen for metrics initialisation without a reporting controller', () => {
            createUnderTest(null);

            eventBus.trigger(MetricsReportingEvents.METRICS_INITIALISATION_COMPLETE);

            expect(onBecameReportingPlayer).not.toHaveBeenCalled();
        });
    });

    describe('handleNewMetric', () => {
        it('passes a DVBErrors metric straight to the reporting controller', () => {
            const handler = createUnderTest();
            const vo = { errorcode: 'C03' };

            handler.handleNewMetric(MetricsConstants.DVB_ERRORS, vo);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith(MetricsConstants.DVB_ERRORS, vo);
        });

        it('ignores other metrics', () => {
            const handler = createUnderTest();

            handler.handleNewMetric(MetricsConstants.HTTP_REQUEST, {});

            expect(reportingController.report).not.toHaveBeenCalled();
        });

        it('does not throw for a DVBErrors metric without a reporting controller', () => {
            const handler = createUnderTest(null);

            expect(() => handler.handleNewMetric(MetricsConstants.DVB_ERRORS, {})).not.toThrow();
        });
    });

    describe('reset', () => {
        it('stops reporting DVBErrors metrics', () => {
            const handler = createUnderTest();

            handler.reset();
            handler.handleNewMetric(MetricsConstants.DVB_ERRORS, {});

            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('factory', () => {
        it('has no factory name, so it cannot be replaced by name', () => {
            const handler = DVBErrorsHandler(context).create({ eventBus, metricsConstants: MetricsConstants });

            // Current behaviour, not the intended one (#5299): DVBErrorsHandler sets no __dashjs_factory_name, so its
            // class factory is stored under the key "undefined" and cannot be extended by name.
            expect(handler.getClassName()).toBeUndefined();
        });
    });
});
