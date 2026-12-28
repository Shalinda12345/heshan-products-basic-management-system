// Seeded pseudo-random inputs for the property-based and model-based tests (no library needed).
// Runs are repeatable: every run uses the same seed unless TEST_SEED is set, e.g. `TEST_SEED=42 npm test`,
// and failure messages include the seed so a failing run can be replayed exactly.
export const DEFAULT_SEED = 20261013;

export interface Random {
    readonly seed: number;
    // A number from 0 (inclusive) to 1 (exclusive)
    next(): number;
    // A whole number from min to max, both inclusive
    int(min: number, max: number): number;
    pick<T>(items: readonly T[]): T;
    bool(probability?: number): boolean;
}

export function seedFromEnv(): number {
    const seed = Number(process.env.TEST_SEED);
    return Number.isInteger(seed) && seed > 0 ? seed : DEFAULT_SEED;
}

// mulberry32: tiny, fast and well distributed enough for generating test data
export function createRandom(seed = seedFromEnv()): Random {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        seed,
        next,
        int: (min, max) => min + Math.floor(next() * (max - min + 1)),
        pick: (items) => items[Math.floor(next() * items.length)],
        bool: (probability = 0.5) => next() < probability,
    };
}
