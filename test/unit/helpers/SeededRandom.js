// Seeded pseudo random numbers (mulberry32), so a failing case of a random test can be reproduced
export function seededRandom(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function randomInt(random, max) {
    return Math.floor(random() * max);
}

export function randomBytes(random, length) {
    return Uint8Array.from({ length }, () => randomInt(random, 256));
}
