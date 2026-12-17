import { describe, it, expect } from 'vite-plus/test';
import ClearKeyKeySet from '../../../../src/streaming/protection/vo/ClearKeyKeySet.js';
import KeyPair from '../../../../src/streaming/protection/vo/KeyPair.js';

function jwkToObject(buffer) {
    return JSON.parse(String.fromCharCode.apply(null, new Uint8Array(buffer)));
}

describe('ClearKeyKeySet', () => {
    const keyPairs = [
        new KeyPair('aKErXHNGb3gaDbYb_rocpw', 'FmY0xnWCPCNaSpRG-tUuTQ'),
        new KeyPair('ASNFZ4mrze_-3LqYdlQyEA', 'q83vASNFZ4mrze8BI0VniQ')
    ];

    describe('constructor', () => {
        [undefined, 'persistent', 'temporary'].forEach((type) => {
            it(`keeps the key pairs and the type ${type}`, () => {
                const keySet = new ClearKeyKeySet(keyPairs, type);

                expect(keySet.keyPairs).toBe(keyPairs);
                expect(keySet.type).toBe(type);
            });
        });

        it('throws for an unknown type', () => {
            expect(() => new ClearKeyKeySet(keyPairs, 'persistent-license'))
                .toThrow('Invalid ClearKey key set type!  Must be one of \'persistent\' or \'temporary\'');
        });
    });

    describe('toJWK', () => {
        it('returns the key pairs as JSON Web Key Set with one byte per character', () => {
            const keySet = new ClearKeyKeySet(keyPairs);

            const jwk = keySet.toJWK();

            expect(jwk).toBeInstanceOf(ArrayBuffer);
            expect(new TextDecoder().decode(jwk)).toBe('{"keys":[' +
                '{"kty":"oct","alg":"A128KW","kid":"aKErXHNGb3gaDbYb_rocpw","k":"FmY0xnWCPCNaSpRG-tUuTQ"},' +
                '{"kty":"oct","alg":"A128KW","kid":"ASNFZ4mrze_-3LqYdlQyEA","k":"q83vASNFZ4mrze8BI0VniQ"}]}');
        });

        it('adds the type of the key set', () => {
            const keySet = new ClearKeyKeySet(keyPairs.slice(0, 1), 'persistent');

            const jwk = jwkToObject(keySet.toJWK());

            expect(jwk.type).toBe('persistent');
            expect(jwk.keys).toHaveLength(1);
        });

        it('returns an empty key list when there are no key pairs', () => {
            const keySet = new ClearKeyKeySet([]);

            expect(jwkToObject(keySet.toJWK())).toEqual({ keys: [] });
        });
    });
});
