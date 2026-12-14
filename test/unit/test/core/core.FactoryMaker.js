import { describe, it, beforeEach, expect } from 'vite-plus/test';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('FactoryMaker', () => {
    describe('singleton instances', () => {
        const first = { name: 'first' };
        const second = { name: 'second' };

        let context;

        beforeEach(() => {
            context = {};
        });

        it('returns null for a class without an instance in the context', () => {
            expect(FactoryMaker.getSingletonInstance(context, 'TestSingleton')).toBeNull();
        });

        it('returns the instance set for the class in the context', () => {
            FactoryMaker.setSingletonInstance(context, 'TestSingleton', first);

            expect(FactoryMaker.getSingletonInstance(context, 'TestSingleton')).toBe(first);
        });

        it('replaces the instance set before for the same class and context', () => {
            FactoryMaker.setSingletonInstance(context, 'TestSingleton', first);

            FactoryMaker.setSingletonInstance(context, 'TestSingleton', second);

            expect(FactoryMaker.getSingletonInstance(context, 'TestSingleton')).toBe(second);
        });

        it('keeps the instances of other contexts and classes apart', () => {
            const otherContext = {};
            FactoryMaker.setSingletonInstance(context, 'TestSingleton', first);
            FactoryMaker.setSingletonInstance(otherContext, 'TestSingleton', second);
            FactoryMaker.setSingletonInstance(context, 'OtherSingleton', second);

            expect(FactoryMaker.getSingletonInstance(context, 'TestSingleton')).toBe(first);
            expect(FactoryMaker.getSingletonInstance(otherContext, 'TestSingleton')).toBe(second);
            expect(FactoryMaker.getSingletonInstance(context, 'OtherSingleton')).toBe(second);
        });

        it('deleteSingletonInstances removes only the instances of the given context', () => {
            const otherContext = {};
            FactoryMaker.setSingletonInstance(context, 'TestSingleton', first);
            FactoryMaker.setSingletonInstance(otherContext, 'TestSingleton', second);

            FactoryMaker.deleteSingletonInstances(context);

            expect(FactoryMaker.getSingletonInstance(context, 'TestSingleton')).toBeNull();
            expect(FactoryMaker.getSingletonInstance(otherContext, 'TestSingleton')).toBe(second);
        });
    });
});
