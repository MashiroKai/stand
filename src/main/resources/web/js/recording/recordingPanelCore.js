// recordingPanelCore.js — 录音面板批 2b：列表 / 文稿 / 声纹 / 转发的纯视图模型。
//
// 纪律：本文件不碰 DOM、不发网络、不读 i18n 实例（只吐**文案键**与数值/标签），
// 一切排版与翻译留在 recordingSidebar.js / recordingTranscriptTab.js /
// recordingVoiceprints.js。这样列表与文稿页的读数判定可以被单测钉死
// （tests/recording-panel-core.test.mjs），界面换皮不影响判据。
//
// 数据形状取自批 1 后端（契约冻结）：
//   · 列表投影 = GET /api/recordings 的 `recordings[]`（RecordingStore.asSummary）
//   · 详情投影 = GET /api/recordings/:id 的 `recording`（asDetail：多 segments /
//     speakerNames / speakerProfiles）
//   · 声纹 = GET /api/voiceprints 的 `voiceprints[]`（VoiceprintEntry.asJson）

import { recordingStatusKey, recordingStatusTone } from './recordingApiCore.js';

/** @param {any} v @returns {number} 0 以上的数，其余一律 0 */
function nonNeg(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** @param {any} v @returns {number|null} 正数才要，其余 null */
function positiveOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 秒 ⇒ 时钟面（`02:27` / `1:02:27`）。语言无关，故不进 i18n。 */
export function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * 列表行的状态面：文案键 + 语气 + 进度（进行中才有）+ 错误原文。
 * @param {any} summary — 列表投影（asSummary）
 * @returns {{statusKey: string, tone: string, running: boolean, progressPct: number,
 *   etaS: number|null, errorCode: string, errorMessage: string, usedBackup: boolean}}
 */
export function recordStatusView(summary) {
  const status = String(summary?.status || '');
  const progress = Number(summary?.progress);
  const err = summary?.error && typeof summary.error === 'object' ? summary.error : null;
  return {
    statusKey: recordingStatusKey(status),
    tone: recordingStatusTone(status),
    running: status === 'queued' || status === 'submitting' || status === 'running',
    progressPct: Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress))) : 0,
    etaS: positiveOrNull(summary?.etaS),
    errorCode: err && typeof err.code === 'string' ? err.code : '',
    errorMessage: err && typeof err.message === 'string' ? err.message : '',
    // #5766：重启打断是**有明确出路**的失败（录音还在，重试即可）——界面按独立
    // 状态呈现，不再套「失败」泛称。判定与后端 TranscribeError.Interrupted 对表。
    interrupted: !!(err && err.code === 'INTERRUPTED'),
    usedBackup: Boolean(summary?.usedBackupEngine),
  };
}

/**
 * 列表行副行读数（时长 / 说话人 / 段数 / 引擎 / 体积），数组顺序即显示顺序；
 * 缺席项直接不出（不摆占位）。
 * @param {any} summary
 * @returns {{durationS: number, speakerCount: number, segmentCount: number,
 *   engineName: string, usedBackup: boolean, sizeBytes: number, createdAtMs: number}}
 */
/**
 * 窄栏用的引擎短名：去掉末尾的括注（「<引擎主名>（<括注>）」→「<引擎主名>」）。
 * 侧栏一行只有 ~180px，括注会把名字截在词中间；文稿页等宽处仍用全名。
 * @param {string} name
 */
export function engineShortName(name) {
  const full = String(name || '').trim();
  if (!full) return '';
  const cut = full.replace(/\s*[（(][^（()）]*[)）]\s*$/, '').trim();
  return cut || full;
}

export function recordMetaParts(summary) {
  return {
    durationS: nonNeg(summary?.durationS),
    speakerCount: nonNeg(summary?.speakerCount),
    segmentCount: nonNeg(summary?.segmentCount),
    engineName: String(summary?.engineName || ''),
    usedBackup: Boolean(summary?.usedBackupEngine),
    sizeBytes: nonNeg(summary?.sizeBytes),
    createdAtMs: nonNeg(summary?.createdAtMs),
  };
}

/** 体积读数（列表副行用；1 位小数，KB/MB 二档够用）。 */
export function formatBytes(bytes) {
  const n = nonNeg(bytes);
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 文本里可读的说话人名：改名映射优先，其次自动认人名，最后原标签。
 * （与后端 RecordingRecord.displaySpeaker 同序，界面不需要再问一次后端。）
 * @param {any} detail — 详情投影
 * @param {string} label
 * @returns {string}
 */
/**
 * 说话人显示名：手改名 > 声纹自动匹配（autoNamedBy 给的是**声纹 id**）> 原始标号。
 * @param {any} detail 录音本体
 * @param {string} label 说话人标号（S01…）
 * @param {Record<string,string>} [vpNames] 声纹 id → 声纹名（来自 /api/voiceprints）
 */
export function speakerDisplayName(detail, label, vpNames) {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const names = detail?.speakerNames && typeof detail.speakerNames === 'object' ? detail.speakerNames : {};
  const auto = detail?.autoNamedBy && typeof detail.autoNamedBy === 'object' ? detail.autoNamedBy : {};
  const manual = String(names[raw] || '').trim();
  if (manual) return manual;
  const vpId = String(auto[raw] || '').trim();
  if (!vpId) return raw;
  const vpName = vpNames && typeof vpNames === 'object' ? String(vpNames[vpId] || '').trim() : '';
  return vpName || vpId;
}

/**
 * 文稿分块：把相邻同一说话人的段并成一段（读起来才是「一段发言」），
 * 时间戳取该块第一段的起点；块内每句仍保留各自起点（`segments`），
 * 点句跳播才能落到那一句而不是整块开头。
 * @param {any} detail — 详情投影（segments: [{start,end,speaker,text}]）
 * @returns {Array<{speaker: string, name: string, at: string, text: string, startS: number,
 *   segments: Array<{startS: number, at: string, text: string}>}>}
 */
export function transcriptBlocks(detail, vpNames) {
  const segments = Array.isArray(detail?.segments) ? detail.segments : [];
  /** @type {Array<{speaker: string, name: string, at: string, text: string, startS: number, segments: Array<{startS: number, at: string, text: string}>}>} */
  const blocks = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const text = String(seg.text || '').trim();
    if (!text) continue;
    const speaker = String(seg.speaker || '').trim();
    const startS = nonNeg(seg.start);
    const part = { startS, at: formatClock(startS), text };
    const last = blocks.length ? blocks[blocks.length - 1] : null;
    if (last && last.speaker === speaker) {
      last.text = `${last.text} ${text}`.trim();
      last.segments.push(part);
      continue;
    }
    blocks.push({
      speaker,
      name: speakerDisplayName(detail, speaker, vpNames),
      at: formatClock(startS),
      text,
      startS,
      segments: [part],
    });
  }
  return blocks;
}

/** 纯文本全文（转发 / 复制用；带说话人与时间戳，块间空行）。 */
export function transcriptPlainText(detail, vpNames) {
  return transcriptBlocks(detail, vpNames)
    .map((b) => `${b.name || b.speaker}（${b.at}）${b.text}`)
    .join('\n\n');
}

/**
 * 声纹行读数（只出人话读数：名字 / 说过多久 / 来自哪份录音；向量模型与维度等技术
 * 参数不进界面读数）。
 * @param {any} vp — VoiceprintEntry.asJson
 * @returns {{id: string, name: string, speechS: number, sourceTitle: string, registeredAtMs: number}}
 */
export function voiceprintRowView(vp) {
  return {
    id: String(vp?.id || ''),
    name: String(vp?.name || ''),
    speechS: nonNeg(vp?.speechS),
    sourceTitle: String(vp?.sourceRecordingTitle || ''),
    registeredAtMs: nonNeg(vp?.registeredAtMs),
  };
}

/** 声纹登记候选：只有「跑完且该说话人有声纹向量」的录音可登记。 */
export function voiceprintCandidates(recordings) {
  const list = Array.isArray(recordings) ? recordings : [];
  return list
    .filter((r) => r && String(r.status || '') === 'completed')
    .map((r) => ({
      id: String(r.id || ''),
      title: String(r.title || ''),
      speakers: speakerLabelsOf(r),
    }))
    .filter((r) => r.id && r.speakers.length > 0);
}

/** 一份录音里出现过的说话人标签（去重、保序）；详情腿给 profiles，列表腿给 speakerCount。 */
export function speakerLabelsOf(recording) {
  const profiles = Array.isArray(recording?.speakerProfiles) ? recording.speakerProfiles : [];
  if (profiles.length) {
    return profiles.map((p) => String(p?.speaker || '').trim()).filter(Boolean);
  }
  const segments = Array.isArray(recording?.segments) ? recording.segments : [];
  const out = [];
  for (const seg of segments) {
    const label = String(seg?.speaker || '').trim();
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

/**
 * 「交给智能体」的转发源（统一转发弹窗 openForwardPicker 的入参形状）：
 * 录音转写作为一条非社交来源的消息引用，正文 = 转写全文（或导出 markdown）。
 * @param {any} recording — 详情投影（要 title/createdAtMs/id）
 * @param {string} body
 * @returns {object|null} 没有正文 ⇒ null（转发员不接受空正文）
 */
export function forwardSourceOf(recording, body, opts) {
  const text = String(body || '').trim();
  const id = String(recording?.id || '');
  if (!text || !id) return null;
  const title = String(recording?.title || '');
  const createdAtMs = nonNeg(recording?.createdAtMs);
  const out = {
    kind: '',
    sessionId: 'recordings',
    messageId: `recording:${id}`,
    conversationId: '',
    conversationName: title,
    senderName: title,
    direction: 'in',
    createdAtMs,
    date: '',
    body: text,
    attachments: [],
  };
  // 导出件（Markdown 文件）⇒ 转发时是一张文件卡（示意 v2 画面 e 标注 17）。
  const fc = opts && opts.fileCard;
  if (fc && fc.name && fc.path) {
    out.fileCard = { name: String(fc.name), path: String(fc.path) };
  }
  return out;
}

/** 录音音频的取用地址：`/uploads/` + audioPath（recordings/<file>，逐段转义）。 */
export function audioUrlOf(recording) {
  const ap = String(recording?.audioPath || '').trim();
  if (!ap) return '';
  return '/uploads/' + ap.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

/**
 * 音频播放用地址：先把 `/uploads/...` 取成同源 blob URL 再交给 `<audio>`。
 * `/uploads` 路由不做 Range（无 Accept-Ranges），Chromium 媒体元素直连时会卡在
 * readyState=0 十几秒才回退重连；先 fetch 成 blob 后加载与拖动都即时生效
 * （拖动依赖 blob 自带的可寻址区间）。取失败则退回原地址。
 * @param {string} url
 * @returns {Promise<string>}
 */
export async function playableAudioUrl(url) {
  if (!url) return '';
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return url;
    return URL.createObjectURL(await res.blob());
  } catch {
    return url;
  }
}

/** 释放 playableAudioUrl 产生的 blob URL（非 blob 地址忽略）。 */
export function revokePlayableAudioUrl(url) {
  if (typeof url === 'string' && url.startsWith('blob:')) {
    try { URL.revokeObjectURL(url); } catch { /* 已释放 */ }
  }
}

/** 进度条读数文案的数据面（界面自己 t()）：进行中 = 百分比 + 预计剩余。 */
export function progressView(summary) {
  const st = recordStatusView(summary);
  return {
    running: st.running,
    pct: st.progressPct,
    etaS: st.etaS,
    etaLabel: st.etaS ? formatClock(st.etaS) : '',
  };
}

/**
 * 「整理」成稿的视图面：有无成稿、原文/成稿哪个可见（空白成稿不算有）、时间与模型。
 * 成稿与原文并存：`segments` 永不改写，切换只影响视图。
 * @param {any} detail 录音详情
 * @param {string} [view] 用户选择的视图（'original' | 'summary'）
 * @returns {{hasSummary: boolean, active: string, markdown: string, atMs: number, model: string}}
 */
export function summaryView(detail, view) {
  const markdown = typeof detail?.summaryMarkdown === 'string' ? detail.summaryMarkdown.trim() : '';
  const hasSummary = markdown.length > 0;
  const active = view === 'summary' && hasSummary ? 'summary' : 'original';
  return {
    hasSummary,
    active,
    markdown,
    atMs: nonNeg(detail?.summaryAtMs),
    model: String(detail?.summaryModel || ''),
  };
}
