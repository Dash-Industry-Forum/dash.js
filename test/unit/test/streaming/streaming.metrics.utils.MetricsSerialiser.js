import { describe, it, beforeEach, expect } from 'vite-plus/test';
import MetricSerialiser from '../../../../src/streaming/metrics/utils/MetricSerialiser.js';
import { HTTPRequest } from '../../../../src/streaming/vo/metrics/HTTPRequest.js';

describe('MetricSerialiser', () => {
    let context;

    function createUnderTest() {
        return MetricSerialiser(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('serialise', () => {
        it('serialises a list of objects as comma-separated, URI-encoded entries', () => {
            const metricSerialiser = createUnderTest();
            const list = { 'key': [{ 'a': 'x' }, { 'b': 'y' }] };

            const actual = metricSerialiser.serialise(list);

            expect(actual).toBe('key=a%3Dx,b%3Dy');
        });

        it('leaves out keys starting with _', () => {
            const metricSerialiser = createUnderTest();
            const entry = { '_key': 'value' };

            const actual = metricSerialiser.serialise(entry);

            expect(actual).toBe('');
        });

        it('leaves out the CMSD data of an HttpList entry', () => {
            const metricSerialiser = createUnderTest();
            const entry = new HTTPRequest();
            entry._cmsd = { dynamic: { etp: 5000 } };

            const actual = metricSerialiser.serialise(entry);

            expect(actual).not.toMatch(/(^|&)_?cmsd=/);
        });
    });
});
