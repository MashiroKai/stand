// tests/recording-draft-queue.test.mjs — 直录草稿本地待发队列（recordingDraftQueue.js）单测。
//
// 覆盖：顺序上传 / 幂等成功回执累计 / 网络失败指数退避重试 / 4xx 不可重试即停 /
// 404 清本地残留 / 本地存储写入失败（quota）明确报 STORAGE_FAILED / 丢弃清队列 /
// 页面重开后续传本地残留块。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createMemoryChunkStore, createDraftUploader, resumePendingCaptures,
} from '../src/main/resources/web/js/recording/recordingDraftQueue.js';

const bytesOf = (n, v = 1) => new Uint8Array(n).fill(v);

function fakeApi(handler) {
  const calls = [];
  return {
    calls,
    async putCaptureChunk(captureId, seq, bytes) {
      calls.push({ captureId, seq, size: bytes.byteLength });
      return handler(captureId, seq, bytes, calls.length);
    },
  };
}

test('顺序上传：按 seq 升序逐块 PUT，队列清空后 savedBytes/savedDurationMs 取服务端回执', async () => {
  const store = createMemoryChunkStore();
  const api = fakeApi(async (_id, seq) => ({
    ok: true,
    seq,
    bytes: 32000,
    durationMs: 1000,
    totalBytes: (seq + 1) * 32000,
    totalDurationMs: (seq + 1) * 1000,
    duplicate: false,
  }));
  const states = [];
  const uploader = createDraftUploader({
    captureId: 'cap-00000001',
    api,
    store,
    onState: (s) => states.push(s),
  });
  await uploader.enqueueChunk(0, bytesOf(32000, 1));
  await uploader.enqueueChunk(1, bytesOf(32000, 2));
  const done = await uploader.flush();
  assert.deepEqual(api.calls.map((c) => c.seq), [0, 1]);
  assert.equal(done.state, 'done');
  assert.equal(done.pending, 0);
  assert.equal(done.savedBytes, 64000);
  assert.equal(done.savedDurationMs, 2000);
  assert.equal((await store.list('cap-00000001')).length, 0);
  assert.ok(states.some((s) => s.state === 'saving'));
  assert.ok(states.some((s) => s.state === 'done'));
});

test('网络失败重试：指数退避重发同 seq，成功后不重复确认', async () => {
  const store = createMemoryChunkStore();
  const sleeps = [];
  const api = fakeApi(async (_id, seq, _b, n) => {
    if (n <= 2) {
      const err = new Error('network down');
      err.status = 0;
      throw err;
    }
    return { ok: true, seq, totalBytes: 1000, totalDurationMs: 62 };
  });
  const states = [];
  const uploader = createDraftUploader({
    captureId: 'cap-00000002',
    api,
    store,
    baseBackoffMs: 100,
    maxBackoffMs: 250,
    sleep: async (ms) => { sleeps.push(ms); },
    onState: (s) => states.push(s),
  });
  await uploader.enqueueChunk(0, bytesOf(1000));
  const done = await uploader.flush();
  assert.equal(api.calls.length, 3);
  assert.ok(api.calls.every((c) => c.seq === 0));
  assert.deepEqual(sleeps, [100, 200]);
  assert.equal(done.state, 'done');
  assert.equal(done.savedBytes, 1000);
  assert.ok(states.some((s) => s.state === 'retrying'));
  assert.ok(states.some((s) => s.state === 'saving'));
});

test('4xx 不可重试：409 立即失败并保留本地块，错误码原样带出', async () => {
  const store = createMemoryChunkStore();
  const api = fakeApi(async () => {
    const err = new Error('chunk conflict');
    err.status = 409;
    err.code = 'CHUNK_CONFLICT';
    throw err;
  });
  const states = [];
  const uploader = createDraftUploader({
    captureId: 'cap-00000003',
    api,
    store,
    sleep: async () => {},
    onState: (s) => states.push(s),
  });
  await uploader.enqueueChunk(0, bytesOf(100));
  await assert.rejects(() => uploader.flush(), (err) => err.code === 'CHUNK_CONFLICT');
  assert.equal(api.calls.length, 1);
  assert.equal(states[states.length - 1].state, 'failed');
  assert.equal(states[states.length - 1].error.code, 'CHUNK_CONFLICT');
  assert.equal((await store.list('cap-00000003')).length, 1);
});

test('404（草稿已不存在）：失败并清掉本地残留块，避免永久重试', async () => {
  const store = createMemoryChunkStore();
  await store.put('cap-00000004', 0, bytesOf(100));
  const api = fakeApi(async () => {
    const err = new Error('unknown capture');
    err.status = 404;
    err.code = 'CAPTURE_NOT_FOUND';
    throw err;
  });
  const uploader = createDraftUploader({ captureId: 'cap-00000004', api, store, sleep: async () => {} });
  await assert.rejects(() => uploader.flush(), (err) => err.status === 404);
  assert.equal((await store.list('cap-00000004')).length, 0);
});

test('本地存储写入失败（quota）：enqueueChunk 抛 STORAGE_FAILED，不静默吞', async () => {
  const base = createMemoryChunkStore();
  const quotaStore = {
    ...base,
    async put() {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    },
  };
  const api = fakeApi(async () => ({ ok: true, seq: 0, totalBytes: 0, totalDurationMs: 0 }));
  const states = [];
  const uploader = createDraftUploader({
    captureId: 'cap-00000005',
    api,
    store: quotaStore,
    onState: (s) => states.push(s),
  });
  await assert.rejects(() => uploader.enqueueChunk(0, bytesOf(100)), (err) => err.code === 'STORAGE_FAILED');
  assert.equal(api.calls.length, 0);
  assert.equal(states[states.length - 1].state, 'failed');
  assert.equal(states[states.length - 1].error.code, 'STORAGE_FAILED');
});

test('discard：清本地队列并标记 discarded；之后 enqueue 被拒', async () => {
  const store = createMemoryChunkStore();
  await store.put('cap-00000006', 0, bytesOf(100));
  const api = fakeApi(async () => ({ ok: true, seq: 0, totalBytes: 0, totalDurationMs: 0 }));
  const uploader = createDraftUploader({ captureId: 'cap-00000006', api, store, sleep: async () => {} });
  await uploader.discard();
  assert.equal(uploader.snapshot().state, 'discarded');
  assert.equal((await store.list('cap-00000006')).length, 0);
  await assert.rejects(() => uploader.enqueueChunk(1, bytesOf(10)), (err) => err.code === 'DISCARDED');
  assert.equal(api.calls.length, 0);
});

test('resumePendingCaptures：页面重开后续传本地残留块（服务端幂等兜底）', async () => {
  const store = createMemoryChunkStore();
  await store.put('cap-00000007', 0, bytesOf(320));
  await store.put('cap-00000007', 1, bytesOf(320));
  const api = fakeApi(async (_id, seq) => ({
    ok: true, seq, totalBytes: (seq + 1) * 320, totalDurationMs: (seq + 1) * 10,
  }));
  const resumed = await resumePendingCaptures({ api, store, sleep: async () => {} });
  assert.deepEqual(resumed, ['cap-00000007']);
  // 等 pump 收尾。
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(api.calls.map((c) => c.seq), [0, 1]);
  assert.equal((await store.list('cap-00000007')).length, 0);
});
