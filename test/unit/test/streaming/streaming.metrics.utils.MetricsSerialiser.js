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

        [
            { title: 'an empty string for null', entry: { key: null }, expected: 'key=' },
            { title: 'an empty string for undefined', entry: { key: undefined }, expected: 'key=' },
            { title: 'a URI-encoded string', entry: { url: 'http://a.b/c?d=e f' },
                expected: 'url=http%3A%2F%2Fa.b%2Fc%3Fd%3De%20f' },
            { title: 'an ISO 8601 string for a Date', entry: { t: new Date(Date.UTC(2020, 0, 2, 3, 4, 5, 6)) },
                expected: 't=2020-01-02T03:04:05.006Z' },
            { title: 'a rounded integer for a number', entry: { a: 1.4, b: 1.5, c: -2.7 }, expected: 'a=1&b=2&c=-3' },
            { title: 'the string form of a boolean', entry: { on: true, off: false }, expected: 'on=true&off=false' },
            { title: 'comma-separated, URI-encoded built-in values for an array', entry: { list: [1, 'a b', 'c,d'] },
                expected: 'list=1,a%20b,c%2Cd' },
            { title: 'nested objects inside an array serialised recursively', entry: { l: [{ a: [{ b: 'x' }] }] },
                expected: 'l=a%3Db%253Dx' }
        ].forEach(({ title, entry, expected }) => {
            it(`writes ${title}`, () => {
                const metricSerialiser = createUnderTest();

                const actual = metricSerialiser.serialise(entry);

                expect(actual).toBe(expected);
            });
        });

        it('serialises each of several arrays on its own', () => {
            const metricSerialiser = createUnderTest();

            const actual = metricSerialiser.serialise({ a: [1, 2], b: [3] });

            expect(actual).toBe('a=1,2&b=3');
        });

        it('leaves out a key whose value is an empty array', () => {
            const metricSerialiser = createUnderTest();

            const actual = metricSerialiser.serialise({ a: 'x', trace: [], b: 'y' });

            expect(actual).toBe('a=x&b=y');
        });

        it('leaves out inherited properties', () => {
            const metricSerialiser = createUnderTest();
            const entry = Object.create({ inherited: 'no' });
            entry.own = 'yes';

            const actual = metricSerialiser.serialise(entry);

            expect(actual).toBe('own=yes');
        });

        it('returns an empty string for an empty object', () => {
            const metricSerialiser = createUnderTest();

            const actual = metricSerialiser.serialise({});

            expect(actual).toBe('');
        });

        it('returns the same instance for the same context', () => {
            const metricSerialiser = createUnderTest();

            const other = MetricSerialiser(context).getInstance();

            expect(other).toBe(metricSerialiser);
        });
    });
});
