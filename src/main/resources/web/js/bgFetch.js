// bgFetch.js — 后台低优先级请求闸 + 超时（#5213：后台负载不得饿死用户操作）
//
// 问题（作者 2026-12-17 22:23 现场）：同源 HTTP/1.1 只有 6 条连接；链接预览
// （/api/link/unfurl 逐条并发）、服务商额度探测（每个 provider 一条 POST）、
// delegate 链镜像（详情腿并发 4）、wiki 图谱（/api/wiki/graph 冷建 20s）同时
// 占满连接池时，用户点击触发的请求（例如删除 provider 后的投影刷新）只能在
// 浏览器里排队 —— 表现为「点了没用 / 卡住」。
//
// 纪律：
//   · 后台取数（轮询 / 预取 / 探测）统一走 bgFetch，全局并发上限默认 2，
//     恒定给用户操作留出 ≥4 条连接；
//   · 每条后台请求带超时（AbortController），绝不无限期占住连接；
//   · 用户操作走 fetchWithTimeout：不进后台队列，直接发，但必须有界不永挂；
//   · 调用方自行把失败降级成既有兜底（null / 空读），本件不吞异常语义。

const DEFAULT_MAX_BG = 2;
const DEFAULT_BG_TIMEOUT_MS = 20_000;
const DEFAULT_USER_TIMEOUT_MS = 12_000;

let maxBg = DEFAULT_MAX_BG;
let activeBg = 0;
/** @type {Array<any>} */
const queue = [];

function abortError() {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const err = new Error('Aborted');
    /** @type {any} */ (err).name = 'AbortError';
    return err;
  }
}

function pump() {
  while (activeBg < maxBg && queue.length) {
    const job = queue.shift();
    if (!job || job.aborted) continue;
    activeBg += 1;
    void runJob(job);
  }
}

async function runJob(job) {
  const ctrl = new AbortController();
  let timer = null;
  const onOuterAbort = () => ctrl.abort();
  if (job.outerSignal) job.outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  timer = setTimeout(() => ctrl.abort(), job.timeoutMs);
  try {
    const res = await fetch(job.url, { ...job.init, signal: ctrl.signal });
    job.resolve(res);
  } catch (err) {
    job.reject(err);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (job.outerSignal) job.outerSignal.removeEventListener('abort', onOuterAbort);
    activeBg = Math.max(0, activeBg - 1);
    pump();
  }
}

/**
 * 后台低优先级 fetch：全局并发 ≤ maxBg（默认 2），带超时。
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {Promise<Response>}
 */
export function bgFetch(url, init = {}, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_BG_TIMEOUT_MS;
  const outerSignal = init.signal || null;
  return new Promise((resolve, reject) => {
    if (outerSignal && outerSignal.aborted) {
      reject(abortError());
      return;
    }
    const job = {
      url,
      init,
      timeoutMs,
      outerSignal,
      resolve,
      reject,
      aborted: false,
      onQueuedAbort: null,
    };
    if (outerSignal) {
      job.onQueuedAbort = () => {
        job.aborted = true;
        const idx = queue.indexOf(job);
        if (idx >= 0) queue.splice(idx, 1);
        reject(abortError());
      };
      outerSignal.addEventListener('abort', job.onQueuedAbort, { once: true });
    }
    const wrappedResolve = (res) => {
      if (outerSignal && job.onQueuedAbort) outerSignal.removeEventListener('abort', job.onQueuedAbort);
      resolve(res);
    };
    const wrappedReject = (err) => {
      if (outerSignal && job.onQueuedAbort) outerSignal.removeEventListener('abort', job.onQueuedAbort);
      reject(err);
    };
    job.resolve = wrappedResolve;
    job.reject = wrappedReject;
    queue.push(job);
    pump();
  });
}

/**
 * 用户操作/关键路径 fetch：不进后台队列（立刻发），超时即 abort。
 * 抛出的 AbortError 由调用方转成可见失败反馈。
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeout(url, init = {}, timeoutMs = DEFAULT_USER_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const outerSignal = init.signal || null;
  const onOuterAbort = () => ctrl.abort();
  if (outerSignal) {
    if (outerSignal.aborted) throw abortError();
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs > 0 ? timeoutMs : DEFAULT_USER_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

/** 测试钩子：调后台并发上限（生产恒为 2）。 */
export function _setMaxBgForTests(n) {
  maxBg = Math.max(1, Number(n) || DEFAULT_MAX_BG);
  pump();
}

/** 测试钩子：当前在飞后台请求数。 */
export function _activeBgForTests() {
  return activeBg;
}
