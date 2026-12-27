import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import DVBReporting from '../../../../src/streaming/metrics/reporting/reporters/DVBReporting.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Settings from '../../../../src/core/Settings.js';

describe('DVBReporting', () => {
    const REPORTING_URL = 'https://report.example.com/dvb';
    let context;
    let rangeController;
    let rng;
    let requests;
    let throwOnOpen;

    class FakeXMLHttpRequest {
        constructor() {
            this.withCredentials = false;
            this.status = 0;
            this.onloadend = null;
            this.onerror = null;
            this.open = vi.fn((method, url) => {
                if (throwOnOpen) {
                    throw new SyntaxError('invalid url');
                }
                this.method = method;
                this.url = url;
            });
            this.send = vi.fn();
            this.abort = vi.fn();
            requests.push(this);
        }

        complete(status) {
            this.status = status;
            this.onloadend();
        }
    }

    function createUnderTest({ entry = {}, rc = rangeController } = {}) {
        const reporting = DVBReporting(context).create({ metricsConstants: MetricsConstants });
        reporting.initialize({ dvbReportingUrl: REPORTING_URL, dvbProbability: 1000, ...entry }, rc);
        return reporting;
    }

    beforeEach(() => {
        context = {};
        requests = [];
        throwOnOpen = false;
        rangeController = { isEnabled: vi.fn(() => true) };
        rng = { random: vi.fn(() => 0.5) };
        FactoryMaker.extend('RNG', () => rng, false, context);
        vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('initialize', () => {
        it('throws when neither the MPD nor the settings provide a reporting URL', () => {
            const reporting = DVBReporting(context).create({ metricsConstants: MetricsConstants });

            expect(() => reporting.initialize({ dvbProbability: 1000 }, rangeController))
                .toThrow('MPD parameter missing "dvb:reportingUrl" or URL not provided in player settings');
        });

        it('prefers the reporting URL from the settings over the one from the MPD', () => {
            Settings(context).getInstance().update({
                streaming: { dvbReporting: { reportingUrl: 'https://settings.example.com/report' } }
            });
            const reporting = createUnderTest();

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests[0].url).toBe('https://settings.example.com/report?errorcode=C03');
        });

        it('uses the reporting URL from the settings when the MPD has none', () => {
            Settings(context).getInstance().update({
                streaming: { dvbReporting: { reportingUrl: 'https://settings.example.com/report' } }
            });
            const reporting = createUnderTest({ entry: { dvbReportingUrl: undefined } });

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests[0].url).toBe('https://settings.example.com/report?errorcode=C03');
        });
    });

    describe('reporting player decision', () => {
        it('becomes a reporting player for probability 1000 without drawing a random number', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: 1000 } });

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(1);
            expect(rng.random).not.toHaveBeenCalled();
        });

        [
            { probability: 500, random: 0.4, reporting: true },
            { probability: 500, random: 0.5, reporting: true },
            { probability: 500, random: 0.6, reporting: false },
            { probability: 1, random: 0, reporting: true },
            { probability: 999, random: 0.9999, reporting: false }
        ].forEach(({ probability, random, reporting: isReporting }) => {
            it(`${isReporting ? 'becomes' : 'does not become'} a reporting player for probability ${probability} ` +
                `and random number ${random}`, () => {
                rng.random.mockReturnValue(random);
                const reporting = createUnderTest({ entry: { dvbProbability: probability } });

                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                expect(rng.random).toHaveBeenCalledOnce();
                expect(requests).toHaveLength(isReporting ? 1 : 0);
            });
        });

        it('does not become a reporting player for probability 0', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: 0 } });

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(0);
        });

        it('does not become a reporting player when the probability is absent', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: undefined } });

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            // Current behaviour, not the intended one (#5299): the code comment (TS 103 285 clause 10.12.3.4) says an
            // absent @probability means 1000. Only the Reporting vo default of 1000 hides this for parsed MPDs.
            expect(requests).toHaveLength(0);
        });

        it('stays a reporting player when a later initialize has probability 0', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: 1000 } });

            reporting.initialize({ dvbReportingUrl: REPORTING_URL, dvbProbability: 0 }, rangeController);
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(1);
        });

        it('stays a non-reporting player when a later initialize has probability 1000', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: 0 } });

            reporting.initialize({ dvbReportingUrl: REPORTING_URL, dvbProbability: 1000 }, rangeController);
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(0);
        });

        it('decides again after reset', () => {
            const reporting = createUnderTest({ entry: { dvbProbability: 0 } });

            reporting.reset();
            reporting.initialize({ dvbReportingUrl: REPORTING_URL, dvbProbability: 1000 }, rangeController);
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(1);
        });
    });

    describe('report', () => {
        it('sends a GET request with the serialised metric and its name for a metric other than DVBErrors', () => {
            const reporting = createUnderTest();

            reporting.report('BufferLevel(500)', { level: 1234.4, t: 'x y' });

            expect(requests).toHaveLength(1);
            expect(requests[0].method).toBe('GET');
            expect(requests[0].url).toBe(`${REPORTING_URL}?metricname=BufferLevel(500)&level=1234&t=x%20y`);
            expect(requests[0].send).toHaveBeenCalledOnce();
        });

        it('sends a DVBErrors entry without metric name', () => {
            const reporting = createUnderTest();

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'S00' });

            expect(requests[0].url).toBe(`${REPORTING_URL}?errorcode=S00`);
        });

        it('sends one request per entry of a list', () => {
            const reporting = createUnderTest();

            reporting.report('HttpList(1000)', [{ a: 1 }, { a: 2 }]);

            expect(requests.map(r => r.url)).toEqual([
                `${REPORTING_URL}?metricname=HttpList(1000)&a=1`,
                `${REPORTING_URL}?metricname=HttpList(1000)&a=2`
            ]);
        });

        [true, false].forEach((withCredentials) => {
            it(`sets withCredentials to ${withCredentials} from the DVBReporting request type setting`, () => {
                CustomParametersModel(context).getInstance()
                    .setXHRWithCredentialsForType(MetricsConstants.HTTP_REQUEST_DVB_REPORTING_TYPE, withCredentials);
                const reporting = createUnderTest();

                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                expect(requests[0].withCredentials).toBe(withCredentials);
            });
        });

        it('sends nothing while the range controller is disabled', () => {
            rangeController.isEnabled.mockReturnValue(false);
            const reporting = createUnderTest();

            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(0);
        });

        [200, 204, 299].forEach((status) => {
            it(`keeps reporting after a request ends with status ${status}`, () => {
                const reporting = createUnderTest();
                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                requests[0].complete(status);
                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                expect(requests).toHaveLength(2);
            });
        });

        [199, 300, 404, 500].forEach((status) => {
            it(`stops being a reporting player when a request ends with status ${status}`, () => {
                const reporting = createUnderTest();
                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                requests[0].complete(status);
                reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

                expect(requests).toHaveLength(1);
            });
        });

        it('stops being a reporting player when a request fails with a network error', () => {
            const reporting = createUnderTest();
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            // a network error fires error and then loadend, both with status 0
            requests[0].onerror();
            requests[0].onloadend();
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(1);
        });

        it('throws when the request cannot be opened', () => {
            throwOnOpen = true;
            const reporting = createUnderTest();

            // Current behaviour, not the intended one (#5298): the catch block calls req.onerror() before onerror is
            // assigned, so a TypeError escapes instead of the failure handling ending the reporting.
            expect(() => reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' })).toThrow(TypeError);
        });
    });

    describe('reset', () => {
        it('lets pending requests complete instead of aborting them', () => {
            const reporting = createUnderTest();
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            reporting.reset();

            expect(requests[0].abort).not.toHaveBeenCalled();
        });

        it('requires a new initialize before reporting again', () => {
            const reporting = createUnderTest();

            reporting.reset();
            reporting.report(MetricsConstants.DVB_ERRORS, { errorcode: 'C03' });

            expect(requests).toHaveLength(0);
        });
    });
});
