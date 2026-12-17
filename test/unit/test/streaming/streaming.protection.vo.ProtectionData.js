import { describe, it, expect } from 'vite-plus/test';
import ProtectionData from '../../../../src/streaming/protection/vo/ProtectionData.js';

describe('ProtectionData', () => {
    const DEFAULTS = {
        serverURL: null,
        httpRequestHeaders: null,
        clearkeys: null,
        priority: -1,
        serverCertificate: null,
        audioRobustness: '',
        videoRobustness: '',
        distinctiveIdentifier: 'optional',
        persistentState: null,
        sessionType: 'temporary',
        sessionId: null,
        withCredentials: false,
        httpTimeout: 0,
        certUrls: null,
        cdmData: null,
        laURL: null,
        drmtoday: false,
        systemStringPriority: null,
        initDataTypes: null
    };

    it('uses the defaults when no config is given', () => {
        expect({ ...new ProtectionData() }).toEqual(DEFAULTS);
    });

    it('uses the defaults for empty values', () => {
        const emptyConfig = Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, '']));
        delete emptyConfig.priority;

        expect({ ...new ProtectionData(emptyConfig) }).toEqual(DEFAULTS);
    });

    it('takes every value of the config', () => {
        const config = {
            serverURL: 'https://license.example.com/',
            httpRequestHeaders: { 'X-Token': 'token' },
            clearkeys: { kid: 'key' },
            priority: 2,
            serverCertificate: 'certificate',
            audioRobustness: 'SW_SECURE_CRYPTO',
            videoRobustness: 'HW_SECURE_ALL',
            distinctiveIdentifier: 'required',
            persistentState: 'required',
            sessionType: 'persistent-license',
            sessionId: 'session-id',
            withCredentials: true,
            httpTimeout: 5000,
            certUrls: ['https://cert.example.com/'],
            cdmData: 'cdm-data',
            laURL: 'https://la.example.com/',
            drmtoday: true,
            systemStringPriority: ['com.microsoft.playready.recommendation'],
            initDataTypes: ['keyids']
        };

        expect({ ...new ProtectionData(config) }).toEqual(config);
    });

    it('keeps a priority of 0', () => {
        expect(new ProtectionData({ priority: 0 }).priority).toBe(0);
    });
});
