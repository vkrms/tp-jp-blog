// node --test tools/*.test.mjs — клиент OpenRouter (tools/lib/openrouter.mjs): повторы и fallback-модель.
// Сеть не нужна: globalThis.fetch подменяется.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isRetryable, backoffMs, modelChain, chat } from './lib/openrouter.mjs';

test('retryable statuses: 429/5xx/network yes, 4xx client errors no', () => {
  for (const s of [408, 429, 500, 502, 503, 504, 529, 0]) assert.equal(isRetryable(s), true, `status ${s}`);
  for (const s of [400, 401, 402, 403, 404, 422]) assert.equal(isRetryable(s), false, `status ${s}`);
});

test('backoff grows and caps at 8s', () => {
  assert.equal(backoffMs(1), 500);
  assert.equal(backoffMs(2), 1000);
  assert.equal(backoffMs(3), 2000);
  assert.equal(backoffMs(10), 8000);
});

test('model chain is the primary plus fallbacks, without duplicates', () => {
  process.env.OPENROUTER_FALLBACK_MODELS = 'a/b, c/d, a/b';
  try {
    assert.deepEqual(modelChain('a/b'), ['a/b', 'c/d']);
  } finally {
    delete process.env.OPENROUTER_FALLBACK_MODELS;
  }
});

/** Подменяет fetch на время теста: отвечает по сценарию, запоминает запрошенные модели. */
const withFetch = async (respond, fn) => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    seen.push(body.model);
    return respond(body.model, seen.length);
  };
  try {
    return { result: await fn(), seen };
  } finally {
    globalThis.fetch = real;
  }
};

const ok = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) };
const fail = (status, message) => ({ ok: false, status, json: async () => ({ error: { message } }) });

test('a rate-limited primary model falls back to the next one', async () => {
  process.env.OPENROUTER_KEY = 'test-key';
  process.env.OPENROUTER_ATTEMPTS = '1';
  process.env.OPENROUTER_FALLBACK_MODELS = 'fallback/model';
  try {
    const { result, seen } = await withFetch(
      (model) => (model === 'primary/model' ? fail(429, 'temporarily rate-limited upstream') : ok),
      () => chat({ model: 'primary/model', messages: [{ role: 'user', content: 'hi' }] }),
    );
    assert.equal(result.content, 'ok');
    assert.equal(result.model, 'fallback/model', 'the answer records which model actually replied');
    assert.deepEqual(seen, ['primary/model', 'fallback/model']);
  } finally {
    delete process.env.OPENROUTER_ATTEMPTS;
    delete process.env.OPENROUTER_FALLBACK_MODELS;
  }
});

test('the same model is retried before the fallback is used', async () => {
  process.env.OPENROUTER_KEY = 'test-key';
  process.env.OPENROUTER_ATTEMPTS = '2';
  process.env.OPENROUTER_FALLBACK_MODELS = 'fallback/model';
  try {
    const { result, seen } = await withFetch(
      (model, n) => (model === 'primary/model' && n === 1 ? fail(429, 'rate limited') : ok),
      () => chat({ model: 'primary/model', messages: [{ role: 'user', content: 'hi' }] }),
    );
    assert.equal(result.model, 'primary/model');
    assert.deepEqual(seen, ['primary/model', 'primary/model'], 'second attempt on the primary succeeds');
  } finally {
    delete process.env.OPENROUTER_ATTEMPTS;
    delete process.env.OPENROUTER_FALLBACK_MODELS;
  }
});

test('an auth error is neither retried nor sent to a fallback model', async () => {
  process.env.OPENROUTER_KEY = 'test-key';
  process.env.OPENROUTER_ATTEMPTS = '3';
  process.env.OPENROUTER_FALLBACK_MODELS = 'fallback/model';
  try {
    const { seen } = await withFetch(
      () => fail(401, 'Unauthorized'),
      async () => {
        await assert.rejects(() => chat({ model: 'primary/model', messages: [{ role: 'user', content: 'hi' }] }), /Unauthorized/);
        return 'rejected';
      },
    );
    assert.deepEqual(seen, ['primary/model']);
  } finally {
    delete process.env.OPENROUTER_ATTEMPTS;
    delete process.env.OPENROUTER_FALLBACK_MODELS;
  }
});
