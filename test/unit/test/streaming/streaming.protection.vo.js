import { describe, it, expect } from 'vite-plus/test';
import CertificateRequest from '../../../../src/streaming/protection/vo/CertificateRequest.js';
import CertificateResponse from '../../../../src/streaming/protection/vo/CertificateResponse.js';
import KeyMessage from '../../../../src/streaming/protection/vo/KeyMessage.js';
import KeyPair from '../../../../src/streaming/protection/vo/KeyPair.js';
import KeySystemAccess from '../../../../src/streaming/protection/vo/KeySystemAccess.js';
import KeySystemConfiguration from '../../../../src/streaming/protection/vo/KeySystemConfiguration.js';
import LicenseRequest from '../../../../src/streaming/protection/vo/LicenseRequest.js';
import LicenseRequestComplete from '../../../../src/streaming/protection/vo/LicenseRequestComplete.js';
import LicenseResponse from '../../../../src/streaming/protection/vo/LicenseResponse.js';
import MediaCapability from '../../../../src/streaming/protection/vo/MediaCapability.js';
import NeedKey from '../../../../src/streaming/protection/vo/NeedKey.js';

describe('protection value objects', () => {
    const URL = 'https://license.example.com/';
    const HEADERS = { 'X-Token': 'token' };
    const DATA = new ArrayBuffer(4);
    const SESSION_TOKEN = { getSessionId: () => 'session-id' };

    [
        {
            name: 'CertificateRequest',
            create: () => new CertificateRequest(URL, HEADERS, true),
            expected: { url: URL, method: 'GET', responseType: 'arraybuffer', headers: HEADERS, body: null,
                withCredentials: true }
        },
        {
            name: 'CertificateResponse',
            create: () => new CertificateResponse(URL, HEADERS, DATA),
            expected: { url: URL, headers: HEADERS, data: DATA }
        },
        {
            name: 'KeyMessage',
            create: () => new KeyMessage(SESSION_TOKEN, DATA, URL, 'license-renewal'),
            expected: { sessionToken: SESSION_TOKEN, message: DATA, defaultURL: URL, messageType: 'license-renewal' }
        },
        {
            name: 'KeyMessage without message type',
            create: () => new KeyMessage(SESSION_TOKEN, DATA, URL),
            expected: { sessionToken: SESSION_TOKEN, message: DATA, defaultURL: URL, messageType: 'license-request' }
        },
        {
            name: 'KeyPair',
            create: () => new KeyPair('key-id', 'key'),
            expected: { keyID: 'key-id', key: 'key' }
        },
        {
            name: 'KeySystemAccess',
            create: () => new KeySystemAccess({ systemString: 'com.widevine.alpha' }, { label: 'config' }),
            expected: { keySystem: { systemString: 'com.widevine.alpha' }, ksConfiguration: { label: 'config' },
                nativeMediaKeySystemAccessObject: null, selectedSystemString: null }
        },
        {
            name: 'LicenseRequest',
            create: () => new LicenseRequest(URL, 'POST', 'arraybuffer', HEADERS, true, 'license-request',
                'session-id', DATA),
            expected: { url: URL, method: 'POST', responseType: 'arraybuffer', headers: HEADERS, withCredentials: true,
                messageType: 'license-request', sessionId: 'session-id', data: DATA }
        },
        {
            name: 'LicenseRequestComplete',
            create: () => new LicenseRequestComplete(DATA, SESSION_TOKEN, 'license-release'),
            expected: { message: DATA, sessionToken: SESSION_TOKEN, messageType: 'license-release' }
        },
        {
            name: 'LicenseRequestComplete without message type',
            create: () => new LicenseRequestComplete(DATA, SESSION_TOKEN),
            expected: { message: DATA, sessionToken: SESSION_TOKEN, messageType: 'license-request' }
        },
        {
            name: 'LicenseResponse',
            create: () => new LicenseResponse(URL, HEADERS, DATA),
            expected: { url: URL, headers: HEADERS, data: DATA }
        },
        {
            name: 'MediaCapability',
            create: () => new MediaCapability('video/mp4; codecs="avc1.4d401f"', 'HW_SECURE_ALL', 'cbcs'),
            expected: { contentType: 'video/mp4; codecs="avc1.4d401f"', robustness: 'HW_SECURE_ALL',
                encryptionScheme: 'cbcs' }
        },
        {
            name: 'MediaCapability without encryption scheme',
            create: () => new MediaCapability('audio/mp4; codecs="mp4a.40.2"', ''),
            expected: { contentType: 'audio/mp4; codecs="mp4a.40.2"', robustness: '', encryptionScheme: null }
        },
        {
            name: 'NeedKey',
            create: () => new NeedKey(DATA, 'cenc'),
            expected: { initData: DATA, initDataType: 'cenc' }
        }
    ].forEach(({ name, create, expected }) => {
        it(`creates a ${name} with the given values`, () => {
            const vo = create();

            expect({ ...vo }).toEqual(expected);
        });
    });

    describe('KeySystemConfiguration', () => {
        const audioCapabilities = [new MediaCapability('audio/mp4; codecs="mp4a.40.2"', '')];
        const videoCapabilities = [new MediaCapability('video/mp4; codecs="avc1.4d401f"', 'HW_SECURE_ALL')];

        it('keeps all given values', () => {
            const ksConfiguration = new KeySystemConfiguration(audioCapabilities, videoCapabilities, 'required',
                'optional', ['persistent-license'], ['keyids']);

            expect({ ...ksConfiguration }).toEqual({
                initDataTypes: ['keyids'],
                audioCapabilities,
                videoCapabilities,
                distinctiveIdentifier: 'required',
                persistentState: 'optional',
                sessionTypes: ['persistent-license']
            });
        });

        [undefined, []].forEach((initDataTypes) => {
            it(`uses cenc as init data type for ${JSON.stringify(initDataTypes)}`, () => {
                const ksConfiguration = new KeySystemConfiguration(audioCapabilities, videoCapabilities, 'optional',
                    'optional', ['temporary'], initDataTypes);

                expect(ksConfiguration.initDataTypes).toEqual(['cenc']);
            });
        });

        [undefined, []].forEach((capabilities) => {
            it(`leaves out the audio and video capabilities for ${JSON.stringify(capabilities)}`, () => {
                const ksConfiguration = new KeySystemConfiguration(capabilities, capabilities, 'optional', 'optional',
                    ['temporary']);

                expect(ksConfiguration).not.toHaveProperty('audioCapabilities');
                expect(ksConfiguration).not.toHaveProperty('videoCapabilities');
            });
        });
    });
});
