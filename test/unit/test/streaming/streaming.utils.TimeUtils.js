import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import TimeUtils from '../../../../src/streaming/utils/TimeUtils.js';

describe('TimeUtils', () => {
    // Milliseconds between the NTP epoch (1900-01-01) and the Unix epoch (1970-01-01)
    const NTP_TO_UNIX_OFFSET_MS = 2208988800000;
    let context;

    function createUnderTest() {
        return TimeUtils(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('ntpToUTC', () => {
        [
            { ntp: NTP_TO_UNIX_OFFSET_MS, utc: 0 },
            { ntp: NTP_TO_UNIX_OFFSET_MS + 1500, utc: 1500 },
            { ntp: 0, utc: -NTP_TO_UNIX_OFFSET_MS },
            { ntp: NTP_TO_UNIX_OFFSET_MS + Date.UTC(2024, 0, 1), utc: Date.UTC(2024, 0, 1) }
        ].forEach(({ ntp, utc }) => {
            it(`converts the NTP timestamp ${ntp} ms to the UTC timestamp ${utc} ms`, () => {
                const timeUtils = createUnderTest();

                const result = timeUtils.ntpToUTC(ntp);

                expect(result).toBe(utc);
            });
        });
    });

    describe('formatUTC', () => {
        it('passes the locales and hour12 to toLocaleTimeString for the time in seconds', () => {
            const timeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('TIME');
            const dateSpy = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('DATE');
            const timeUtils = createUnderTest();

            const result = timeUtils.formatUTC(90, 'de-DE', false);

            expect(result).toBe('TIME');
            expect(timeSpy).toHaveBeenCalledWith('de-DE', { hour12: false });
            expect(dateSpy).toHaveBeenCalledWith('de-DE');
            expect(timeSpy.mock.contexts[0].getTime()).toBe(90000);
        });

        it('appends the date when withDate is true', () => {
            vi.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('TIME');
            vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('DATE');
            const timeUtils = createUnderTest();

            const result = timeUtils.formatUTC(90, 'en-US', true, true);

            expect(result).toBe('TIME DATE');
        });

        [
            { hour12: true, pattern: /^\d{1,2}:\d{2}:\d{2}\s?(AM|PM)$/ },
            { hour12: false, pattern: /^\d{2}:\d{2}:\d{2}$/ }
        ].forEach(({ hour12, pattern }) => {
            it(`formats an en-US time ${hour12 ? 'with' : 'without'} AM/PM when hour12 is ${hour12}`, () => {
                const timeUtils = createUnderTest();

                const result = timeUtils.formatUTC(1700000000, 'en-US', hour12);

                expect(result.replace(/ /g, ' ')).toMatch(pattern);
            });
        });
    });

    describe('convertToTimeCode', () => {
        [
            { seconds: 0, timeCode: '00:00' },
            { seconds: 5, timeCode: '00:05' },
            { seconds: 9, timeCode: '00:09' },
            { seconds: 540, timeCode: '09:00' },
            { seconds: 32400, timeCode: '09:00:00' },
            { seconds: 65, timeCode: '01:05' },
            { seconds: 59.9, timeCode: '00:59' },
            { seconds: 600, timeCode: '10:00' },
            { seconds: 3599, timeCode: '59:59' },
            { seconds: 3600, timeCode: '01:00:00' },
            { seconds: 3661, timeCode: '01:01:01' },
            { seconds: 36000, timeCode: '10:00:00' },
            { seconds: 360000, timeCode: '100:00:00' },
            { seconds: -5, timeCode: '00:00' }
        ].forEach(({ seconds, timeCode }) => {
            it(`returns ${timeCode} for ${seconds} s`, () => {
                const timeUtils = createUnderTest();

                const result = timeUtils.convertToTimeCode(seconds);

                expect(result).toBe(timeCode);
            });
        });
    });
});
