import { describe, expect, it } from 'vitest';
import {
  AiBadOutputError,
  AllKeysCoolingDownError,
  GeminiKeyPool,
} from '../../src/services/ai/keyPool.js';

describe('GeminiKeyPool failover and cooldowns', () => {
  it('switches from key1 to key2 immediately on 429 and sets cooldown on key1', async () => {
    let now = 1_000_000;
    const pool = new GeminiKeyPool({
      keys: [
        { alias: 'key1', apiKey: 'secret-1' },
        { alias: 'key2', apiKey: 'secret-2' },
      ],
      rpmPerKey: 15,
      concurrency: 3,
      nowFn: () => now,
      sleepFn: async () => {},
    });

    const calledWith = [];
    const result = await pool.execute(async (keyState) => {
      calledWith.push(keyState.alias);
      if (keyState.alias === 'key1') {
        const err = new Error('RESOURCE_EXHAUSTED');
        err.status = 429;
        throw err;
      }
      return 'ok-from-key2';
    });

    expect(result).toBe('ok-from-key2');
    expect(calledWith).toEqual(['key1', 'key2']);
    const readiness = pool.getReadiness();
    expect(readiness.keys.find((k) => k.alias === 'key1')?.coolingDown).toBe(true);
    expect(readiness.keys.find((k) => k.alias === 'key2')?.coolingDown).toBe(false);
  });

  it('throws AllKeysCoolingDownError when both keys hit 429', async () => {
    let now = 2_000_000;
    const pool = new GeminiKeyPool({
      keys: [
        { alias: 'key1', apiKey: 'secret-1' },
        { alias: 'key2', apiKey: 'secret-2' },
      ],
      rpmPerKey: 15,
      concurrency: 3,
      nowFn: () => now,
      sleepFn: async () => {},
    });

    await expect(
      pool.execute(async () => {
        const err = new Error('RESOURCE_EXHAUSTED');
        err.status = 429;
        err.retryAfterSeconds = 45;
        throw err;
      })
    ).rejects.toBeInstanceOf(AllKeysCoolingDownError);
  });

  it('disables only the 403 key and keeps serving with the other key', async () => {
    const pool = new GeminiKeyPool({
      keys: [
        { alias: 'key1', apiKey: 'secret-1' },
        { alias: 'key2', apiKey: 'secret-2' },
      ],
      sleepFn: async () => {},
    });

    const out = await pool.execute(async (keyState) => {
      if (keyState.alias === 'key1') {
        const err = new Error('PERMISSION_DENIED');
        err.status = 403;
        throw err;
      }
      return 'ok-key2';
    });

    expect(out).toBe('ok-key2');
    const readiness = pool.getReadiness();
    expect(readiness.activeCount).toBe(1);
    expect(readiness.keys.find((k) => k.alias === 'key1')?.disabled).toBe(true);
    expect(readiness.keys.find((k) => k.alias === 'key2')?.disabled).toBe(false);
  });

  it('does NOT fail over on 400 bad request', async () => {
    const pool = new GeminiKeyPool({
      keys: [
        { alias: 'key1', apiKey: 'secret-1' },
        { alias: 'key2', apiKey: 'secret-2' },
      ],
      sleepFn: async () => {},
    });

    let calls = 0;
    await expect(
      pool.execute(async () => {
        calls += 1;
        const err = new Error('INVALID_ARGUMENT');
        err.status = 400;
        throw err;
      })
    ).rejects.toBeInstanceOf(AiBadOutputError);

    expect(calls).toBe(1);
  });

  it('deduplicates identical keys and fails over immediately across 4+ keys on 429/403', async () => {
    let now = 3_000_000;
    const pool = new GeminiKeyPool({
      keys: [
        { alias: 'key1', apiKey: 'k-a' },
        { alias: 'key2', apiKey: 'k-b' },
        { alias: 'key3', apiKey: 'k-c' },
        { alias: 'key4', apiKey: 'k-d' },
        { alias: 'key5_dup', apiKey: 'k-d' },
      ],
      rpmPerKey: 15,
      concurrency: 3,
      nowFn: () => now,
      sleepFn: async () => {},
    });

    expect(pool.getReadiness().configuredCount).toBe(4);

    const attempted = [];
    const result = await pool.execute(async (keyState) => {
      attempted.push(keyState.alias);
      if (keyState.alias === 'key1' || keyState.alias === 'key2') {
        const err = new Error('RESOURCE_EXHAUSTED');
        err.status = 429;
        throw err;
      }
      if (keyState.alias === 'key3') {
        const err = new Error('PERMISSION_DENIED');
        err.status = 403;
        throw err;
      }
      return 'ok-from-key4';
    });

    expect(result).toBe('ok-from-key4');
    expect(attempted).toEqual(['key1', 'key2', 'key3', 'key4']);
  });
});
