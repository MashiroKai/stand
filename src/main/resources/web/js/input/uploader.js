// input/uploader.js — Binary HTTP chunked/streaming uploader with controlled concurrency & retry.
// Pure leaf module (no imports from chat.js / input.js / ws.js / attachments.js).

import { getActiveDeviceId, appendDeviceRouteQuery } from '../deviceScope.js';

const MIME_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

/**
 * Align a filename's extension with the actual image MIME (#5432).
 * Non-image/unknown MIME keeps the name untouched; `.jpeg` is accepted as a
 * spelling of image/jpeg; a matching extension keeps its original casing.
 * @param {string} name
 * @param {string} mimeType
 * @returns {string}
 */
export function nameForMime(name, mimeType) {
  const raw = String(name || 'file');
  const mime = String(mimeType || '').trim().toLowerCase();
  const ext = MIME_EXTENSION[mime];
  if (!ext) return raw;
  const dot = raw.lastIndexOf('.');
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  const cur = dot > 0 ? raw.slice(dot + 1).toLowerCase() : '';
  const ok = ext === 'jpg' ? (cur === 'jpg' || cur === 'jpeg') : cur === ext;
  return ok ? raw : `${stem}.${ext}`;
}

export const UPLOAD_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB (relay-friendly, zero base64 overhead)
export const UPLOAD_MAX_CONCURRENT = 4;
export const UPLOAD_MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [500, 1500, 3500];

// 逐请求超时按载荷大小给预算（原固定 60 s 会把「服务端已收下的慢块」在浏览器侧
// 掐断 → 重试 → 进度回退）。生产日志（2026-12-16 23:01–23:07，link.mystand.space
// 隧道、手机弱网）：2 MiB 分块单块服务端耗时 10.8–69.3 s（ms=65168/69279 超过 60 s）。
// 预算 = max(120 s, ceil(bytes / 12 KiB/s) s)，封顶 240 s。
const MIN_REQUEST_TIMEOUT_MS = 120000;
const MAX_REQUEST_TIMEOUT_MS = 240000;
const ASSUMED_MIN_BYTES_PER_SEC = 12 * 1024;

/** 单请求超时预算（毫秒）：慢网/隧道拥塞下按载荷大小放宽，但始终有上限。 */
export function uploadTimeoutMsFor(bytes) {
  const size = Number(bytes);
  const bySize = Number.isFinite(size) && size > 0
    ? Math.ceil(size / ASSUMED_MIN_BYTES_PER_SEC) * 1000
    : 0;
  return Math.max(MIN_REQUEST_TIMEOUT_MS, Math.min(MAX_REQUEST_TIMEOUT_MS, bySize));
}

// Global bounded concurrency pool across all active file/chunk uploads
let activeCount = 0;
const waitQueue = [];

function pumpQueue() {
  while (activeCount < UPLOAD_MAX_CONCURRENT && waitQueue.length > 0) {
    const entry = waitQueue.shift();
    if (!entry) continue;
    if (entry.signal && entry.signal.aborted) {
      entry.reject(new DOMException('Upload aborted', 'AbortError'));
      continue;
    }
    activeCount++;
    Promise.resolve()
      .then(() => entry.task())
      .then(
        (res) => {
          activeCount--;
          pumpQueue();
          entry.resolve(res);
        },
        (err) => {
          activeCount--;
          pumpQueue();
          entry.reject(err);
        },
      );
  }
}

function enqueueTask(task, signal) {
  if (signal && signal.aborted) {
    return Promise.reject(new DOMException('Upload aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const entry = { task, signal, resolve, reject };
    if (signal) {
      const onAbort = () => {
        const idx = waitQueue.indexOf(entry);
        if (idx >= 0) {
          waitQueue.splice(idx, 1);
          reject(new DOMException('Upload aborted', 'AbortError'));
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    waitQueue.push(entry);
    pumpQueue();
  });
}

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableStatus(status) {
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * @param {string} message
 * @param {{ status?: number, code?: string, retryable?: boolean }} [props]
 * @returns {Error & { status?: number, code?: string, retryable?: boolean }}
 */
function makeUploadError(message, props = {}) {
  return Object.assign(new Error(message), props);
}

function timeoutError(message) {
  return makeUploadError(
    message || 'Upload timed out (slow network or congested tunnel). Please retry.',
    { status: 408, code: 'upload_timeout', retryable: true },
  );
}

function xhrUploadBinary(url, method, bodyBlob, opts) {
  const { timeoutMs, signal, onProgress } = opts || {};
  const budgetMs = timeoutMs || uploadTimeoutMsFor(bodyBlob && bodyBlob.size);
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    const routedUrl = appendDeviceRouteQuery(url);
    xhr.open(method, routedUrl, true);
    xhr.withCredentials = true;
    xhr.timeout = budgetMs;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const devId = getActiveDeviceId();
    if (devId) xhr.setRequestHeader('X-Neblink-Device-Id', devId);

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      try { xhr.abort(); } catch { /* ignore */ }
      cleanup();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    if (xhr.upload && typeof onProgress === 'function') {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
      };
    }

    xhr.onload = () => {
      cleanup();
      let json = null;
      try { json = JSON.parse(xhr.responseText || '{}'); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && json && json.ok !== false) {
        resolve(json);
      } else {
        const msg = (json && (json.error || json.message)) || `HTTP ${xhr.status}`;
        reject(makeUploadError(msg, {
          status: xhr.status,
          code: json && json.code,
          retryable: isRetryableStatus(xhr.status),
        }));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(makeUploadError('Network error during upload', { status: 0, retryable: true }));
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(timeoutError('Upload timed out (slow network or congested tunnel). Please retry.'));
    };

    xhr.send(bodyBlob);
  });
}

async function withRetry(fn, signal) {
  let lastErr = null;
  for (let attempt = 0; attempt <= UPLOAD_MAX_RETRIES; attempt++) {
    if (signal && signal.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }
    try {
      return await enqueueTask(fn, signal);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      lastErr = err;
      const canRetry = err && err.retryable !== false && attempt < UPLOAD_MAX_RETRIES;
      if (!canRetry) throw err;
      const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      await sleepWithAbort(delay, signal);
    }
  }
  throw lastErr || new Error('Upload failed');
}

/**
 * Upload a File or Blob over binary HTTP (single-shot for <= 2 MiB, chunked for > 2 MiB).
 *
 * Progress contract: `onProgress` reports a **monotonic** `loaded` high-water mark (retries
 * never rewind it) plus a `phase`:
 *   - `'uploading'`  — bytes are still being handed to the transport;
 *   - `'finalizing'` — all bytes were sent; waiting for server confirmation / commit. The UI
 *     must render this as an explicit confirming stage instead of parking at 99%.
 *
 * @param {{
 *   sessionId: string,
 *   blob: Blob,
 *   name: string,
 *   mimeType?: string,
 *   signal?: AbortSignal,
 *   onProgress?: (info: { loaded: number, total: number, fraction: number, phase: 'uploading' | 'finalizing' }) => void,
 * }} opts
 * @returns {Promise<{ ok: true, uploadId: string, path: string, resourceKey: string, name: string, mimeType: string, size: number, sha256: string }>}
 */
export async function uploadAttachmentBinary({ sessionId, blob, name, mimeType, signal, onProgress }) {
  const total = blob ? blob.size : 0;
  const mime = mimeType || (blob && blob.type) || 'application/octet-stream';
  const uploadName = nameForMime(name || 'file', mime);

  // 进度高水位 + 阶段：任何重试/乱序都不能让 loaded 变小。`finalizing`
  // （服务端确认/落盘）只在调用方明确声明字节全部被服务端收下后升级——仅凭
  // 浏览器发送缓冲到 100% 不算（重试中的失败尝试也可能报满），避免把「还在
  // 上传/重试」误标成「确认中」；也避免 99% 成为无期限终态。
  let highWater = 0;
  /** @type {'uploading' | 'finalizing'} */
  let phase = 'uploading';
  let emittedPhase = '';
  const emitProgress = (loaded, nextPhase) => {
    const clamped = Math.max(0, Math.min(total, Number(loaded) || 0));
    const monotonic = Math.max(highWater, clamped);
    if (nextPhase === 'finalizing') phase = 'finalizing';
    const progressed = monotonic > highWater;
    highWater = monotonic;
    if (typeof onProgress !== 'function') return;
    if (!progressed && phase === emittedPhase) return;
    emittedPhase = phase;
    const fraction = total > 0 ? monotonic / total : 1;
    onProgress({ loaded: monotonic, total, fraction, phase });
  };

  if (total <= UPLOAD_CHUNK_SIZE) {
    const qs = new URLSearchParams({
      sessionId,
      name: uploadName,
      mimeType: mime,
    });
    const res = await withRetry(
      () => xhrUploadBinary(`/api/uploads/single?${qs.toString()}`, 'POST', blob, {
        signal,
        onProgress: (loaded) => emitProgress(loaded),
      }),
      signal,
    );
    emitProgress(total, 'finalizing');
    return res;
  }

  // Large file (> 2 MiB): init -> parallel binary chunks -> complete
  const chunkSize = UPLOAD_CHUNK_SIZE;
  const totalChunks = Math.ceil(total / chunkSize);
  const fetchJsonWithRetry = (url, bodyObj, fallbackLabel, timeoutMs) => withRetry(async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    let timer = 0;
    const onOuterAbort = () => {
      try { controller?.abort(); } catch { /* ignore */ }
    };
    if (signal) {
      if (signal.aborted) throw new DOMException('Upload aborted', 'AbortError');
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    if (controller) {
      timer = setTimeout(() => {
        timedOut = true;
        try { controller.abort(); } catch { /* ignore */ }
      }, timeoutMs || uploadTimeoutMsFor(0));
    }
    try {
      let resp;
      try {
        resp = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          signal: controller ? controller.signal : signal,
          body: JSON.stringify(bodyObj),
        });
      } catch (netErr) {
        if (timedOut) {
          throw timeoutError(`${fallbackLabel}: server confirmation timed out (slow network or congested tunnel). Please retry.`);
        }
        if (netErr && netErr.name === 'AbortError') throw netErr;
        throw makeUploadError(
          (netErr && netErr.message) || 'Network error during upload',
          { status: 0, retryable: true },
        );
      }
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok) {
        throw makeUploadError(json.error || `${fallbackLabel} (HTTP ${resp.status})`, {
          status: resp.status,
          code: json.code,
          retryable: isRetryableStatus(resp.status),
        });
      }
      return json;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }, signal);

  const initJson = await fetchJsonWithRetry(
    '/api/uploads/init',
    {
      sessionId,
      name: uploadName,
      mimeType: mime,
      size: total,
      chunkSize,
      totalChunks,
    },
    'Upload init failed',
    uploadTimeoutMsFor(0),
  );
  if (!initJson.uploadId) {
    throw new Error('Upload init failed (missing uploadId)');
  }

  const uploadId = initJson.uploadId;
  const serverChunkSize = initJson.chunkSize || chunkSize;
  const serverTotalChunks = initJson.totalChunks || totalChunks;
  const chunkLoaded = new Array(serverTotalChunks).fill(0);

  const reportTotal = () => {
    let sum = 0;
    for (let i = 0; i < chunkLoaded.length; i++) sum += chunkLoaded[i];
    emitProgress(sum);
  };

  const chunkTasks = [];
  for (let i = 0; i < serverTotalChunks; i++) {
    const start = i * serverChunkSize;
    const end = Math.min(total, start + serverChunkSize);
    const slice = blob.slice(start, end);
    const idx = i;
    chunkTasks.push(
      withRetry(
        () => xhrUploadBinary(`/api/uploads/${encodeURIComponent(uploadId)}/chunks/${idx}`, 'PUT', slice, {
          signal,
          onProgress: (loaded) => {
            const next = Math.min(slice.size, loaded);
            // 每块只升不降：重试尝试里更小的进度不覆盖已报出的字节数（进度单调不回退）。
            if (next > chunkLoaded[idx]) {
              chunkLoaded[idx] = next;
              reportTotal();
            }
          },
        }).then((r) => {
          if (chunkLoaded[idx] < slice.size) {
            chunkLoaded[idx] = slice.size;
            reportTotal();
          }
          return r;
        }),
        signal,
      ),
    );
  }

  await Promise.all(chunkTasks);

  emitProgress(total, 'finalizing');
  const completeJson = await fetchJsonWithRetry(
    `/api/uploads/${encodeURIComponent(uploadId)}/complete`,
    {},
    'Upload complete failed',
    uploadTimeoutMsFor(total),
  );
  if (!completeJson.path) {
    throw new Error('Upload complete failed (missing path)');
  }

  emitProgress(total, 'finalizing');
  return completeJson;
}
