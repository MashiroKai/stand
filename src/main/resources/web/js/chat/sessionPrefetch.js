// chat/sessionPrefetch.js — Low-priority idle prefetcher for uncached recent sessions
// Hydrates IndexedDB snapshots first, then silently prefetches top uncached sessions
// with concurrency=1 so tapping a session from the list is an instant 0ms hit.

import { sendWsIfOpen } from '../ws.js';
import state from '../state.js';
import { getHistoryFingerprint } from '../nfFileCache.js';
import { getCachedSessionHistory, hydrateSessionHistoryFromIdb } from './sessionHistoryCache.js';

const PREFETCH_LIMIT = 20;
const PREFETCH_MAX_BYTES = 384 * 1024;
const PREFETCH_MAX_SESSIONS = 6;
const PREFETCH_RESPONSE_TIMEOUT_MS = 4000;

let idleHandle = null;
let idleUsesRic = false;
let runGeneration = 0;
let inFlightSid = null;
let inFlightResolve = null;
let inFlightTimer = null;
/** 悬停/聚焦预取的防抖定时器（批 1；与后台空闲预取共用单飞队列）。 */
let intentTimer = null;
let intentSid = '';
const INTENT_PREFETCH_DELAY_MS = 120;

function clearIdleSchedule() {
  if (idleHandle == null) return;
  if (idleUsesRic && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(idleHandle);
  } else {
    clearTimeout(idleHandle);
  }
  idleHandle = null;
  idleUsesRic = false;
}

function clearInFlightWaiter() {
  if (inFlightTimer) {
    clearTimeout(inFlightTimer);
    inFlightTimer = null;
  }
  if (inFlightResolve) {
    const res = inFlightResolve;
    inFlightResolve = null;
    inFlightSid = null;
    res();
  }
}

export function pauseSessionPrefetch() {
  runGeneration++;
  clearIdleSchedule();
  clearInFlightWaiter();
  if (intentTimer) {
    clearTimeout(intentTimer);
    intentTimer = null;
  }
  intentSid = '';
}

/**
 * 悬停/聚焦预取（批 1 · 可选腿）：会话行 pointerenter/focus 时调用；120ms 防抖，
 * 命中缓存或当前会话直接跳过，不新增并发（抢占后台空闲队列后仍单飞）。
 * @param {string} sessionId
 */
export function prefetchSessionOnIntent(sessionId) {
  if (!sessionId || sessionId === state.activeSessionId) return;
  if (getCachedSessionHistory(sessionId)) return;
  intentSid = sessionId;
  if (intentTimer) clearTimeout(intentTimer);
  intentTimer = setTimeout(() => {
    intentTimer = null;
    const sid = intentSid;
    intentSid = '';
    if (!sid || sid === state.activeSessionId || getCachedSessionHistory(sid)) return;
    pauseSessionPrefetch();
    const gen = runGeneration;
    void runPrefetchQueue([sid], gen);
  }, INTENT_PREFETCH_DELAY_MS);
}

export function notifyPrefetchResponse(sessionId) {
  if (sessionId && inFlightSid === sessionId) {
    clearInFlightWaiter();
  }
}

function waitForPrefetchResponse(sessionId) {
  clearInFlightWaiter();
  return new Promise((resolve) => {
    inFlightSid = sessionId;
    inFlightResolve = resolve;
    inFlightTimer = setTimeout(() => {
      if (inFlightSid === sessionId) clearInFlightWaiter();
    }, PREFETCH_RESPONSE_TIMEOUT_MS);
  });
}

async function runPrefetchQueue(sessionIds, gen) {
  if (gen !== runGeneration) return;
  await hydrateSessionHistoryFromIdb(sessionIds);
  if (gen !== runGeneration) return;

  for (const sid of sessionIds) {
    if (gen !== runGeneration) return;
    if (!sid || sid === state.activeSessionId) continue;
    if (getCachedSessionHistory(sid)) continue;

    const fp = getHistoryFingerprint(sid);
    const sent = sendWsIfOpen({
      type: 'getHistory',
      sessionId: sid,
      requestId: `prefetch-${sid}-${gen}`,
      limit: PREFETCH_LIMIT,
      maxBytes: PREFETCH_MAX_BYTES,
      ...(fp ? { knownFingerprint: fp } : {}),
    });
    if (!sent) return;

    await waitForPrefetchResponse(sid);
  }
}

/**
 * Schedule idle hydration + silent prefetching (concurrency = 1) for top recent sessions.
 * @param {string[]} sessionIds
 */
export function scheduleSessionPrefetch(sessionIds) {
  if (!Array.isArray(sessionIds) || !sessionIds.length) return;
  const unique = [];
  const seen = new Set();
  for (const sid of sessionIds) {
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    unique.push(sid);
    if (unique.length >= PREFETCH_MAX_SESSIONS) break;
  }
  if (!unique.length) return;

  runGeneration++;
  const gen = runGeneration;
  clearIdleSchedule();

  const start = () => {
    idleHandle = null;
    idleUsesRic = false;
    runPrefetchQueue(unique, gen);
  };

  if (typeof requestIdleCallback === 'function') {
    idleUsesRic = true;
    idleHandle = requestIdleCallback(start, { timeout: 1200 });
  } else {
    idleUsesRic = false;
    idleHandle = setTimeout(start, 300);
  }
}
