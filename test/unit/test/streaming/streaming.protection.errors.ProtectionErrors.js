import { describe, it, expect } from 'vite-plus/test';
import ProtectionErrors from '../../../../src/streaming/protection/errors/ProtectionErrors.js';

describe('ProtectionErrors', () => {
    it('defines the error codes 100 to 113', () => {
        expect(ProtectionErrors).toMatchObject({
            MEDIA_KEYERR_CODE: 100,
            MEDIA_KEYERR_UNKNOWN_CODE: 101,
            MEDIA_KEYERR_CLIENT_CODE: 102,
            MEDIA_KEYERR_SERVICE_CODE: 103,
            MEDIA_KEYERR_OUTPUT_CODE: 104,
            MEDIA_KEYERR_HARDWARECHANGE_CODE: 105,
            MEDIA_KEYERR_DOMAIN_CODE: 106,
            MEDIA_KEY_MESSAGE_ERROR_CODE: 107,
            MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_CODE: 108,
            SERVER_CERTIFICATE_UPDATED_ERROR_CODE: 109,
            KEY_STATUS_CHANGED_EXPIRED_ERROR_CODE: 110,
            MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_CODE: 111,
            KEY_SYSTEM_ACCESS_DENIED_ERROR_CODE: 112,
            KEY_SESSION_CREATED_ERROR_CODE: 113
        });
    });

    it('defines the error messages', () => {
        expect(ProtectionErrors).toMatchObject({
            MEDIA_KEYERR_UNKNOWN_MESSAGE: 'An unspecified error occurred. This value is used for errors that don\'t ' +
                'match any of the other codes.',
            MEDIA_KEYERR_CLIENT_MESSAGE: 'The Key System could not be installed or updated.',
            MEDIA_KEYERR_SERVICE_MESSAGE: 'The message passed into update indicated an error from the license service.',
            MEDIA_KEYERR_OUTPUT_MESSAGE: 'There is no available output device with the required characteristics for ' +
                'the content protection system.',
            MEDIA_KEYERR_HARDWARECHANGE_MESSAGE: 'A hardware configuration change caused a content protection error.',
            MEDIA_KEYERR_DOMAIN_MESSAGE: 'An error occurred in a multi-device domain licensing configuration. The most ' +
                'common error is a failure to join the domain.',
            MEDIA_KEY_MESSAGE_ERROR_MESSAGE: 'Multiple key sessions were creates with a user-agent that does not ' +
                'support sessionIDs!! Unpredictable behavior ahead!',
            MEDIA_KEY_MESSAGE_NO_CHALLENGE_ERROR_MESSAGE: 'DRM: Empty key message from CDM',
            SERVER_CERTIFICATE_UPDATED_ERROR_MESSAGE: 'Error updating server certificate -- ',
            KEY_STATUS_CHANGED_EXPIRED_ERROR_MESSAGE: 'DRM: KeyStatusChange error! -- License has expired',
            MEDIA_KEY_MESSAGE_NO_LICENSE_SERVER_URL_ERROR_MESSAGE: 'DRM: No license server URL specified!',
            KEY_SYSTEM_ACCESS_DENIED_ERROR_MESSAGE: 'DRM: KeySystem Access Denied! -- ',
            KEY_SESSION_CREATED_ERROR_MESSAGE: 'DRM: unable to create session! --'
        });
    });
});
