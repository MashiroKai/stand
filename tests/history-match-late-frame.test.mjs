// history-match-late-frame.test.mjs — node 单测：historyPage 帧「过期」判定的两种形态
// （整页重载后「刚发出的输入看不见」修复批 #5250）。
//
// 锁住语义（chat/historyMatch.js 零依赖叶子 = historyPagination.matchHistoryResponse 的判据）：
//   ① 超时放弃（activeRequestId 已清）后，仍属「最新一次请求」的迟到成功 historyPage 帧
//      → 接受，并把超时清掉的初载/对账标志还原（全量帧按初载重放，不再被「无进展」跳过）；
//   ② 已被更新请求取代的旧请求帧（activeRequestId 指向别的请求，或 requestId 不是
//      最新放弃的那一枚）→ 照旧丢弃，不碰 activeRequestId / 标志。
//
// Run: node --test tests/history-match-late-frame.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchHistoryResponseState } from '../src/main/resources/web/js/chat/historyMatch.js';

const SID = 'sess-1';

function page(extra = {}) {
  return {
    activeRequestId: null,
    activeRequestCursor: null,
    lastTimedOutRequestId: null,
    lastTimedOutCursor: null,
    retryCount: 0,
    pendingInitialLoad: false,
    pendingReconcile: false,
    windowVersion: null,
    trimVersion: null,
    ...extra,
  };
}

const okPage = (rid, extra = {}) => ({
  type: 'historyPage',
  status: 'ok',
  sessionId: SID,
  requestId: rid,
  total: 22,
  offset: 2,
  hasMore: false,
  ...extra,
});

const errFrame = (rid) => ({
  type: 'historyPageError',
  status: 'error',
  sessionId: SID,
  requestId: rid,
  errorCode: 'retryable',
  retryable: true,
});

test('active match: 当前在飞请求的响应被接受并清账', () => {
  const pag = page({ activeRequestId: 'hp-2', activeRequestCursor: 50, retryCount: 1, pendingInitialLoad: true });
  const accepted = matchHistoryResponseState(pag, okPage('hp-2'), SID);
  assert.equal(accepted, true);
  assert.equal(pag.activeRequestId, null);
  assert.equal(pag.activeRequestCursor, null);
  assert.equal(pag.retryCount, 0);
  assert.equal(pag.lastTimedOutRequestId, null);
});

test('active mismatch: 在飞请求是 hp-2，旧帧 hp-1 被丢弃且不改状态', () => {
  const pag = page({ activeRequestId: 'hp-2', activeRequestCursor: 50, retryCount: 1, pendingReconcile: true });
  const accepted = matchHistoryResponseState(pag, okPage('hp-1', { requestedBeforeIndex: 50 }), SID);
  assert.equal(accepted, false);
  assert.equal(pag.activeRequestId, 'hp-2');
  assert.equal(pag.activeRequestCursor, 50);
  assert.equal(pag.retryCount, 1);
  assert.equal(pag.pendingReconcile, true);
});

test('① 超时后仍是最新一次请求的迟到成功帧 → 接受并还原初载/对账标志', () => {
  const pag = page({
    activeRequestId: null,
    lastTimedOutRequestId: 'hp-3',
    lastTimedOutCursor: null,
    retryCount: 2,
    pendingInitialLoad: false,
    pendingReconcile: false,
  });
  const accepted = matchHistoryResponseState(pag, okPage('hp-3'), SID);
  assert.equal(accepted, true);
  assert.equal(pag.pendingInitialLoad, true);
  assert.equal(pag.pendingReconcile, true);
  assert.equal(pag.lastTimedOutRequestId, null);
  assert.equal(pag.lastTimedOutCursor, null);
  assert.equal(pag.retryCount, 0);
  assert.equal(pag.activeRequestId, null);
});

test('② 被更新请求取代的旧帧（在飞新请求在位）→ 照旧丢弃', () => {
  const pag = page({
    activeRequestId: 'hp-4',
    lastTimedOutRequestId: 'hp-3',
    lastTimedOutCursor: null,
    pendingInitialLoad: true,
  });
  const accepted = matchHistoryResponseState(pag, okPage('hp-3'), SID);
  assert.equal(accepted, false);
  assert.equal(pag.activeRequestId, 'hp-4');
  assert.equal(pag.lastTimedOutRequestId, 'hp-3');
  assert.equal(pag.pendingInitialLoad, true);
});

test('② 被更新请求取代的旧帧（新请求已成功、activeRequestId 已清）→ 照旧丢弃', () => {
  const pag = page({
    activeRequestId: null,
    lastTimedOutRequestId: null,
    lastTimedOutCursor: null,
    pendingInitialLoad: false,
  });
  const accepted = matchHistoryResponseState(pag, okPage('hp-3'), SID);
  assert.equal(accepted, false);
  assert.equal(pag.pendingInitialLoad, false);
});

test('② 新请求超时后，更早那枚请求的迟到帧不是「最新一次」→ 丢弃', () => {
  const pag = page({
    activeRequestId: null,
    lastTimedOutRequestId: 'hp-4',
    lastTimedOutCursor: null,
    pendingInitialLoad: false,
    pendingReconcile: false,
  });
  const accepted = matchHistoryResponseState(pag, okPage('hp-3'), SID);
  assert.equal(accepted, false);
  assert.equal(pag.lastTimedOutRequestId, 'hp-4');
  assert.equal(pag.pendingInitialLoad, false);
  assert.equal(pag.pendingReconcile, false);
});

test('迟到的 historyPageError 仍被丢弃（错误帧不得趁超时空窗落账）', () => {
  const pag = page({ activeRequestId: null, lastTimedOutRequestId: 'hp-3', lastTimedOutCursor: null });
  const accepted = matchHistoryResponseState(pag, errFrame('hp-3'), SID);
  assert.equal(accepted, false);
  assert.equal(pag.lastTimedOutRequestId, 'hp-3');
});

test('补页（beforeIndex）请求的迟到帧被接受且不还原初载标志', () => {
  const pag = page({
    activeRequestId: null,
    lastTimedOutRequestId: 'hp-7',
    lastTimedOutCursor: 50,
    pendingInitialLoad: false,
    pendingReconcile: false,
  });
  const accepted = matchHistoryResponseState(pag, okPage('hp-7', { requestedBeforeIndex: 50 }), SID);
  assert.equal(accepted, true);
  assert.equal(pag.pendingInitialLoad, false);
  assert.equal(pag.pendingReconcile, false);
  assert.equal(pag.lastTimedOutRequestId, null);
  assert.equal(pag.lastTimedOutCursor, null);
});

test('迟到帧只放行一次：同一 requestId 的重复帧第二次被丢弃', () => {
  const pag = page({ activeRequestId: null, lastTimedOutRequestId: 'hp-3', lastTimedOutCursor: null });
  assert.equal(matchHistoryResponseState(pag, okPage('hp-3'), SID), true);
  const flagsAfterFirst = { pendingInitialLoad: pag.pendingInitialLoad, pendingReconcile: pag.pendingReconcile };
  assert.equal(matchHistoryResponseState(pag, okPage('hp-3'), SID), false);
  assert.deepEqual(
    { pendingInitialLoad: pag.pendingInitialLoad, pendingReconcile: pag.pendingReconcile },
    flagsAfterFirst
  );
});

test('无 requestId 的旧式帧仍按既有兼容路径接受', () => {
  const pag = page({ activeRequestId: null });
  const frame = { type: 'historyPage', status: 'ok', sessionId: SID, total: 2, offset: 0, hasMore: false };
  assert.equal(matchHistoryResponseState(pag, frame, SID), true);
});

test('会话不匹配的帧被拒绝', () => {
  const pag = page({ activeRequestId: null });
  assert.equal(matchHistoryResponseState(pag, okPage('hp-1', { sessionId: 'other' }), SID), false);
});

test('windowVersion / trimVersion 在放行时照常落账', () => {
  const pag = page({ activeRequestId: 'hp-9' });
  assert.equal(matchHistoryResponseState(pag, okPage('hp-9', { windowVersion: 5, trimVersion: 3 }), SID), true);
  assert.equal(pag.windowVersion, 5);
  assert.equal(pag.trimVersion, 3);
});
