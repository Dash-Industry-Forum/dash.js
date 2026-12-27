import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import GenericMetricHandler from '../../../../src/streaming/metrics/metrics/handlers/GenericMetricHandler.js';

describe('GenericMetricHandler', () => {
    let context;
    let reportingController;

    function createUnderTest(name = 'PlayList', rc = reportingController) {
        const handler = GenericMetricHandler(context).create();
        handler.initialize(name, rc);
        return handler;
    }

    beforeEach(() => {
        context = {};
        reportingController = { report: vi.fn() };
    });

    describe('handleNewMetric', () => {
        it('reports a metric whose name matches the handler name', () => {
            const handler = createUnderTest();
            const vo = { start: 1 };

            handler.handleNewMetric('PlayList', vo);

            expect(reportingController.report).toHaveBeenCalledExactlyOnceWith('PlayList', vo);
        });

        it('ignores a metric with another name', () => {
            const handler = createUnderTest();

            handler.handleNewMetric('RepSwitchList', {});

            expect(reportingController.report).not.toHaveBeenCalled();
        });

        it('does not throw and reports nothing without a reporting controller', () => {
            const handler = createUnderTest('PlayList', null);

            expect(() => handler.handleNewMetric('PlayList', {})).not.toThrow();
            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('initialize', () => {
        it('replaces the name and reporting controller of an earlier initialize', () => {
            const handler = createUnderTest();
            const otherController = { report: vi.fn() };
            const vo = { t: 3 };

            handler.initialize('RepSwitchList', otherController);
            handler.handleNewMetric('PlayList', {});
            handler.handleNewMetric('RepSwitchList', vo);

            expect(otherController.report).toHaveBeenCalledExactlyOnceWith('RepSwitchList', vo);
            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });

    describe('reset', () => {
        it('stops reporting a metric that matched before', () => {
            const handler = createUnderTest();

            handler.reset();
            handler.handleNewMetric('PlayList', {});

            expect(reportingController.report).not.toHaveBeenCalled();
        });

        it('reports nothing for a metric without a name after reset', () => {
            const handler = createUnderTest();

            handler.reset();
            handler.handleNewMetric(undefined, {});

            expect(reportingController.report).not.toHaveBeenCalled();
        });

        it('reports again with the new reporting controller after a new initialize', () => {
            const handler = createUnderTest();
            const otherController = { report: vi.fn() };
            const vo = { t: 2 };

            handler.reset();
            handler.initialize('TcpList', otherController);
            handler.handleNewMetric('TcpList', vo);

            expect(otherController.report).toHaveBeenCalledExactlyOnceWith('TcpList', vo);
            expect(reportingController.report).not.toHaveBeenCalled();
        });
    });
});
