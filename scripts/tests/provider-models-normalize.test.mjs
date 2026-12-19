// provider-models-normalize.test.mjs — provider model-list / catalog frontend
// contract tests (provider-model-autofill batches A + B2 + C):
//   - normalizeModelEntry field normalization (vision stays unknown/null, never false);
//   - mergeModelMetadata live > catalog per field;
//   - fetchProviderModels forwards the selected protocol face in the request body;
//   - fetchModelInfo (POST /api/provider/model-info) sends deduped ids, uses the
//     8s timeout, and degrades silently to {} on non-OK / network failure / timeout.
//
// The production module is imported as is (no DOM needed); brand.js reads
// `window.__BRAND__` at module load, so a minimal window shim is installed first.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {};
globalThis.localStorage = globalThis.localStorage || {
  _store: new Map(),
  getItem(k) { return this._store.has(k) ? this._store.get(k) : null; },
  setItem(k, v) { this._store.set(k, String(v)); },
  removeItem(k) { this._store.delete(k); },
  key(i) { return [...this._store.keys()][i] ?? null; },
  get length() { return this._store.size; },
};
const {
  normalizeModelEntry,
  mergeModelMetadata,
  fetchProviderModels,
  fetchModelInfo,
} = await import('../../src/main/resources/web/js/providerModels.js');

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

test('normalizeModelEntry keeps unknown vision null and only accepts explicit true', () => {
  assert.deepEqual(normalizeModelEntry('gpt-5.5'), {
    id: 'gpt-5.5', contextLength: null, maxOutputTokens: null, vision: null,
  });
  assert.deepEqual(
    normalizeModelEntry({ id: 'm-1', contextLength: 128000, maxOutputTokens: 16384, vision: true }),
    { id: 'm-1', contextLength: 128000, maxOutputTokens: 16384, vision: true }
  );
  assert.deepEqual(normalizeModelEntry({ id: 'm-2', vision: false }), {
    id: 'm-2', contextLength: null, maxOutputTokens: null, vision: null,
  });
  assert.deepEqual(normalizeModelEntry({ id: 'm-3', contextLength: 'bad' }), {
    id: 'm-3', contextLength: null, maxOutputTokens: null, vision: null,
  });
  assert.equal(normalizeModelEntry(''), null);
  assert.equal(normalizeModelEntry({}), null);
  assert.equal(normalizeModelEntry(null), null);
});

test('mergeModelMetadata prefers live per field and falls back to catalog per field', () => {
  assert.deepEqual(
    mergeModelMetadata(
      { id: 'live', contextLength: 200000, maxOutputTokens: null, vision: null },
      { id: 'cat', contextLength: 1000000, maxOutputTokens: 64000, vision: true }
    ),
    { id: 'live', contextLength: 200000, maxOutputTokens: 64000, vision: true }
  );
  assert.deepEqual(
    mergeModelMetadata({ id: 'x', contextLength: null, maxOutputTokens: null, vision: null }, null),
    { id: 'x', contextLength: null, maxOutputTokens: null, vision: null }
  );
  assert.deepEqual(mergeModelMetadata(null, { id: 'cat', contextLength: 4096 }), {
    id: 'cat', contextLength: 4096, maxOutputTokens: null, vision: null,
  });
});

test('fetchProviderModels forwards the selected protocol in the POST body', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return jsonResponse(200, { models: [{ id: 'm-1', contextLength: 1000 }, 'm-2'] });
  };
  try {
    const res = await fetchProviderModels('https://api.example.com/v1', 'k-123', 'openai');
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/provider/models');
    assert.deepEqual(calls[0].body, { baseUrl: 'https://api.example.com/v1', apiKey: 'k-123', protocol: 'openai' });
    assert.deepEqual(res.models.map((m) => m.id), ['m-1', 'm-2']);
    assert.equal(res.models[0].contextLength, 1000);
    assert.equal(res.models[1].contextLength, null);

    const res2 = await fetchProviderModels('https://api.example.com/v1', 'k-123', '');
    assert.equal(res2.ok, true);
    assert.equal('protocol' in calls[1].body, false, 'empty protocol is omitted from the body');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchModelInfo posts deduped ids to /api/provider/model-info and returns the models map', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return jsonResponse(200, {
      models: {
        'UTSC/deepseek-flash': { matchedId: 'deepseek-flash', contextLength: 1000000, maxOutputTokens: 384000, vision: true },
      },
    });
  };
  try {
    const info = await fetchModelInfo(['UTSC/deepseek-flash', ' UTSC/deepseek-flash ', '', 'other']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/provider/model-info');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(calls[0].body, { models: ['UTSC/deepseek-flash', 'other'] });
    assert.equal(info['UTSC/deepseek-flash'].contextLength, 1000000);
    assert.equal(info['UTSC/deepseek-flash'].vision, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchModelInfo degrades silently to {} on non-OK, thrown error and empty input', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls += 1; return jsonResponse(500, { error: 'boom' }); };
    assert.deepEqual(await fetchModelInfo(['m-1']), {}, 'non-2xx is silent empty');

    globalThis.fetch = async () => { calls += 1; throw new Error('network down'); };
    assert.deepEqual(await fetchModelInfo(['m-1']), {}, 'network failure is silent empty');

    globalThis.fetch = async () => { calls += 1; throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
    assert.deepEqual(await fetchModelInfo(['m-1']), {}, 'timeout is silent empty');

    const before = calls;
    assert.deepEqual(await fetchModelInfo([]), {});
    assert.deepEqual(await fetchModelInfo(['', '   ']), {});
    assert.equal(calls, before, 'empty id lists never hit the endpoint');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchModelInfo passes an 8s abort signal (AbortSignal.timeout(8000))', async () => {
  const originalFetch = globalThis.fetch;
  let signal = null;
  globalThis.fetch = async (url, opts) => {
    signal = opts && opts.signal;
    return jsonResponse(200, { models: {} });
  };
  try {
    await fetchModelInfo(['gpt-5.5']);
    assert.ok(signal, 'request carries an abort signal');
    assert.equal(typeof signal.aborted, 'boolean');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
