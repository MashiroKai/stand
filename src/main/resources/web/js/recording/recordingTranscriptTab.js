// recordingTranscriptTab.js — 录音面板：看板页签里的「录音文稿」页（批 2b + 批 2c 审计补齐）。
//
// 页签机制与 projectTab.js / askEditReview.js 同源：openTab(id, title, { type })
// 只建空 pane + data-type 钩子，内容由本模块经 getTabPane(id) 自己画；刷新后
// canvas.js 重建 pane 并派发 `canvas-tab-restore`，本模块按 id 认领。
//
// 页面结构（示意 v2 画面 b）：
//   · 头：标题 + 状态读数（进行中进度）；右上纯图标动作胶囊组（说话人与声纹 /
//     术语表 / 导出，按录音能力裁剪：不支持声纹只显示「说话人」，不支持术语表不出
//     「术语表」）
//   · 播放条（引擎给了时间戳才有）：点文稿里任意一句，音频跳到那一句
//    · 说话人胶囊：点开改名 + 同一张卡里顺手登记声纹；绿勾 = 已登记声纹
//   · 正文 turn 列表（头像 + 名字 + 时间 + 文本）
//   · 右下蓝宝石主按钮「交给智能体」（走统一转发弹窗）
// 「交给智能体」复用统一转发弹窗（forwardPicker.js）：导出件 = 带说话人和时间戳的
// Markdown 文件（在对话里是一张文件卡）+ 可改可关的整理要求 + 当前项目术语表。

import { t } from '../i18n.js';
import { escapeHtml, statusIcon } from '../utils.js';
import { setHtmlTree } from '../dom.js';
import { openTab, getTabPane, closeTab, updateBrowserTabMeta } from '../canvas.js';
import {
  getRecording, exportRecording, summarizeRecording, retryRecording, cancelRecording, deleteRecording,
  renameSpeakers, registerVoiceprint, listVoiceprints, subscribeRecordingUpdates, RecordingApiError,
} from './recordingApi.js';
import {
  recordStatusView, recordMetaParts, progressView, transcriptBlocks, transcriptPlainText,
  forwardSourceOf, formatClock, speakerDisplayName, speakerLabelsOf, audioUrlOf,
  playableAudioUrl, revokePlayableAudioUrl, summaryView,
} from './recordingPanelCore.js';
import { errorView } from './recordingApiCore.js';
import { toggleHTML, setToggleState } from '../toggle.js';
import '../mdRender.js';

const TAB_PREFIX = 'recording:';
const PANE_ID = 'recording-doc';

/** 每份录音的页面状态（同一录音一个页签）。 */
/** @type {Map<string, any>} */
const pages = new Map();

function tabIdOf(recordingId) {
  return `${TAB_PREFIX}${recordingId}`;
}

function recordingIdOf(tabId) {
  const s = String(tabId || '');
  return s.startsWith(TAB_PREFIX) ? s.slice(TAB_PREFIX.length) : '';
}

/** 声纹 id → 声纹名（登记卡 hint 只需说话时长，来自详情里的 speakerProfiles）。 */
/** @type {Record<string, string>} */
let vpNames = {};
let vpNamesLoading = null;

/** @returns {Promise<Record<string, string>>} */
function ensureVpNames() {
  if (!vpNamesLoading) {
    vpNamesLoading = listVoiceprints()
      .then((body) => {
        /** @type {Record<string, string>} */
        const map = {};
        for (const vp of Array.isArray(body?.voiceprints) ? body.voiceprints : []) {
          const id = String(vp?.id || '');
          if (id) map[id] = String(vp?.name || '');
        }
        vpNames = map;
        return map;
      })
      .catch(() => {
        vpNamesLoading = null;
        return {};
      });
  }
  return vpNamesLoading;
}

async function refreshVpNames() {
  vpNamesLoading = null;
  await ensureVpNames();
}

function pageState(id) {
  let st = pages.get(id);
  if (!st) {
    st = {
      detail: null, loading: false, loadError: null, exported: null, busy: '', actionError: null,
      notice: '', sheet: null, termsOpen: false, playing: false, activeIdx: -1,
      audio: null, audioUrl: '', summaryMode: 'original',
    };
    pages.set(id, st);
  }
  return st;
}

function initialOf(name) {
  const s = String(name || '').trim();
  return s ? s.charAt(0).toUpperCase() : '?';
}

// ── 音频播放条 ──────────────────────────────────────────────────────────────

function hasPlayer(detail) {
  if (!detail) return false;
  const st = recordStatusView(detail);
  if (st.running || st.errorCode) return false;
  if (!audioUrlOf(detail)) return false;
  const caps = detail.capabilities && typeof detail.capabilities === 'object' ? detail.capabilities : null;
  return !caps || caps.timestamps !== false;
}

function destroyAudio(id) {
  const st = pageState(id);
  if (st.audio) {
    try { st.audio.pause(); } catch { /* 已卸载 */ }
  }
  revokePlayableAudioUrl(st.audioSrc);
  st.audio = null;
  st.audioUrl = '';
  st.audioSrc = '';
  st.audioToken = (st.audioToken || 0) + 1;
  st.playing = false;
  st.activeIdx = -1;
}

async function ensureAudio(id) {
  const st = pageState(id);
  const d = st.detail;
  if (!d || !hasPlayer(d)) {
    if (st.audio) destroyAudio(id);
    return;
  }
  const url = audioUrlOf(d);
  if ((st.audio && st.audioUrl === url) || (st.audioPending === url)) return;
  destroyAudio(id);
  st.audioUrl = url;
  st.audioPending = url;
  const token = st.audioToken;
  const src = await playableAudioUrl(url);
  if (token !== st.audioToken || pageState(id) !== st || st.audioUrl !== url) {
    revokePlayableAudioUrl(src);
    return;
  }
  st.audioPending = '';
  st.audioSrc = src;
  try {
    st.audio = new Audio(src);
  } catch {
    st.audio = null;
    return;
  }
  st.audio.preload = 'metadata';
  st.audio.addEventListener('timeupdate', () => {
    updatePlayerProgress(id);
    updateHighlight(id);
  });
  st.audio.addEventListener('play', () => { st.playing = true; paintPlayer(id); });
  st.audio.addEventListener('pause', () => { st.playing = false; paintPlayer(id); });
  st.audio.addEventListener('ended', () => {
    st.playing = false;
    st.activeIdx = -1;
    paintPlayer(id);
    updateHighlight(id);
  });
  paintPlayer(id);
}

function audioDurationOf(st) {
  const a = st.audio;
  if (a && Number.isFinite(a.duration) && a.duration > 0) return a.duration;
  return Number(st.detail?.durationS) || 0;
}

function playerInnerHtml(st) {
  const dur = audioDurationOf(st);
  const cur = st.audio ? Number(st.audio.currentTime) || 0 : 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
  const label = st.playing ? t('recording.mobile.pauseAria') : t('recording.mobile.playAria');
  return `<button type="button" class="recording-doc-play" data-recording-act="play" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${statusIcon(st.playing ? 'pause' : 'play', 16)}</button>`
    + `<button type="button" class="recording-doc-wave" data-recording-act="seek" title="${escapeHtml(t('recording.mobile.seekAria'))}" aria-label="${escapeHtml(t('recording.mobile.seekAria'))}">`
    + `<span class="recording-doc-wave-fill" style="width:${pct.toFixed(1)}%"></span></button>`
    + `<span class="recording-doc-time" data-rec-time>${escapeHtml(formatClock(cur))} / ${escapeHtml(formatClock(dur))}</span>`;
}

function paneOf(id) {
  const pane = getTabPane(tabIdOf(id));
  return pane && pane.isConnected ? pane : null;
}

function paintPlayer(id) {
  const pane = paneOf(id);
  if (!pane) return;
  const host = pane.querySelector('[data-rec-player]');
  if (!host) return;
  setHtmlTree(host, playerInnerHtml(pageState(id)));
}

function updatePlayerProgress(id) {
  const pane = paneOf(id);
  if (!pane) return;
  const st = pageState(id);
  const dur = audioDurationOf(st);
  const cur = st.audio ? Number(st.audio.currentTime) || 0 : 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
  const fill = pane.querySelector('[data-rec-player] .recording-doc-wave-fill');
  if (fill instanceof HTMLElement) fill.style.width = `${pct.toFixed(1)}%`;
  const time = pane.querySelector('[data-rec-player] [data-rec-time]');
  if (time) time.textContent = `${formatClock(cur)} / ${formatClock(dur)}`;
}

function activeTurnOf(blocks, tNow) {
  let idx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    if (Number(blocks[i]?.startS || 0) <= tNow) idx = i;
    else break;
  }
  return idx;
}

function updateHighlight(id, tOverride) {
  const pane = paneOf(id);
  if (!pane) return;
  const st = pageState(id);
  if (!st.detail) return;
  const blocks = transcriptBlocks(st.detail, vpNames);
  const tNow = typeof tOverride === 'number' ? tOverride : (st.audio ? (Number(st.audio.currentTime) || 0) : -1);
  const next = st.audio ? activeTurnOf(blocks, tNow) : -1;
  st.activeIdx = next;
  // 不按 activeIdx 短路：正文重绘会换掉节点，类名要重新落到当前句上。
  const on = next >= 0 ? pane.querySelector(`.recording-doc-turn[data-rec-turn="${next}"]`) : null;
  const had = on ? on.classList.contains('is-on') : false;
  for (const node of pane.querySelectorAll('.recording-doc-turn.is-on')) {
    if (node !== on) node.classList.remove('is-on');
  }
  if (on) {
    on.classList.add('is-on');
    if (!had && st.audio && !st.audio.paused && typeof on.scrollIntoView === 'function') {
      on.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
}

function togglePlay(id) {
  const st = pageState(id);
  if (!st.audio) return;
  if (st.audio.paused) {
    const p = st.audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => { /* 浏览器拒绝：保持暂停态 */ });
  } else {
    st.audio.pause();
  }
}

function seekTo(id, startS) {
  const st = pageState(id);
  const s = Number(startS) || 0;
  if (st.audio) {
    try { st.audio.currentTime = s; } catch { /* 元数据未就绪：先高亮，就绪后再跳 */ }
    if (st.audio.paused) {
      const p = st.audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  }
  // 点句立刻把高亮落到这一句（音频就绪前也有反馈）。
  updateHighlight(id, s);
}

function seekByClick(id, el, ev) {
  const st = pageState(id);
  if (!st.audio || !st.detail) return;
  const dur = audioDurationOf(st);
  if (!(dur > 0)) return;
  const rect = el.getBoundingClientRect();
  const clientX = ev && typeof ev.clientX === 'number' ? ev.clientX : rect.left + rect.width / 2;
  const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
  try { st.audio.currentTime = ratio * dur; } catch { /* ignore */ }
}

// ── 渲染 ────────────────────────────────────────────────────────────────────

function capsOf(detail) {
  const c = detail?.capabilities;
  return c && typeof c === 'object' ? c : null;
}

/** 右上纯图标动作胶囊组（标注 7）：按引擎能力裁剪。
 * 几何/材质走面板设计标准共享容器 `.ui-pill-group.ui-pill-group--compact` + 成员
 * `.ui-pill-btn`（action-pill-group-spec §1.1「密集面板/卡片头部」档，与项目面板卡头
 * 同源），本面零私有几何。 */
function toolsHtml(detail) {
  if (!detail) return '';
  const caps = capsOf(detail);
  const labels = speakerLabelsOf(detail);
  const showSpeakers = caps ? caps.diarization !== false : labels.length > 0;
  const showTerms = !caps || caps.terms !== false;
  const st = pageState(String(detail.id || ''));
  const buttons = [];
  if (showSpeakers) {
    buttons.push(`<button type="button" class="recording-doc-tool ui-pill-btn" data-recording-act="voiceprints" title="${escapeHtml(t('recording.mobile.voiceprintsBtn'))}" aria-label="${escapeHtml(t('recording.mobile.voiceprintsBtn'))}">${statusIcon('users', 18)}</button>`);
  }
  if (showTerms) {
    buttons.push(`<button type="button" class="recording-doc-tool ui-pill-btn" data-recording-act="terms" aria-pressed="${st.termsOpen ? 'true' : 'false'}" title="${escapeHtml(t('recording.doc.termsBtn'))}" aria-label="${escapeHtml(t('recording.doc.termsBtn'))}">${statusIcon('book-open', 18)}</button>`);
  }
  buttons.push(`<button type="button" class="recording-doc-tool ui-pill-btn" data-recording-act="export" title="${escapeHtml(t('recording.doc.exportBtn'))}" aria-label="${escapeHtml(t('recording.doc.exportBtn'))}">${statusIcon('download', 18)}</button>`);
  return `<div class="recording-doc-tools ui-pill-group ui-pill-group--compact" role="group" aria-label="${escapeHtml(t('recording.doc.actionsLabel'))}">${buttons.join('')}</div>`;
}

function statusLineHtml(summary) {
  const st = recordStatusView(summary);
  const pv = progressView(summary);
  const label = st.usedBackup
    ? `${t(st.statusKey)} · ${t('recording.list.backupBadge')}`
    : t(st.statusKey);
  const progress = pv.running
    ? `<div class="recording-doc-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pv.pct}">`
      + `<span class="recording-doc-progress-fill" style="width:${pv.pct}%"></span></div>`
      + `<span class="recording-doc-progress-text">${escapeHtml(
        pv.etaLabel
          ? t('recording.list.progressEta', { pct: String(pv.pct), eta: pv.etaLabel })
          : t('recording.list.progressOnly', { pct: String(pv.pct) }),
      )}</span>`
    : '';
  return `<div class="recording-doc-status recording-tone--${st.tone}">${escapeHtml(label)}</div>${progress}`;
}

function metaLineHtml(summary) {
  const m = recordMetaParts(summary);
  const parts = [];
  if (m.durationS) parts.push(formatClock(m.durationS));
  if (m.speakerCount) parts.push(t('recording.list.speakerCount', { n: String(m.speakerCount) }));
  if (m.segmentCount) parts.push(t('recording.list.segmentCount', { n: String(m.segmentCount) }));
  if (m.engineName) parts.push(m.usedBackup ? t('recording.list.engineBackup', { name: m.engineName }) : m.engineName);
  return parts.join(' · ');
}

/** 说话人胶囊行（标注 9）：绿勾 = 已登记声纹；点开改名 + 登记声纹卡。 */
function chipsHtml(detail) {
  const caps = capsOf(detail);
  if (caps && caps.diarization === false) return '';
  const labels = speakerLabelsOf(detail);
  if (!labels.length) return '';
  const auto = detail?.autoNamedBy && typeof detail.autoNamedBy === 'object' ? detail.autoNamedBy : {};
  return `<div class="recording-doc-chips" role="group" aria-label="${escapeHtml(t('recording.voiceprint.speakerLabel'))}">`
    + labels.map((label) => {
      const name = speakerDisplayName(detail, label, vpNames) || t('recording.doc.unknownSpeaker');
      const registered = !!auto[label];
      return `<button type="button" class="recording-doc-chip" data-rec-chip="${escapeHtml(label)}">`
        + `<span class="recording-doc-av" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`
        + `<span class="recording-doc-chip-name">${escapeHtml(name)}</span>`
        + (registered ? statusIcon('check', 13, 'recording-doc-chip-vp') : '')
        + `</button>`;
    }).join('')
    + `</div>`;
}

/** 「整理」控制条：无成稿 = 单枚次按钮「整理」；有成稿 = 原文/整理稿切换 + 「重新整理」。 */
function summaryBarHtml(id, detail) {
  if (!id || !detail) return '';
  const st = pageState(id);
  const rs = recordStatusView(detail);
  const blocks = transcriptBlocks(detail, vpNames);
  if (rs.running || rs.errorCode || !blocks.length) return '';
  const sv = summaryView(detail, st.summaryMode);
  const busy = st.busy === 'summarize';
  const actionLabel = busy
    ? t('recording.summary.busy')
    : t(sv.hasSummary ? 'recording.summary.retry' : 'recording.summary.action');
  const actionBtn = `<button type="button" class="ds-btn-row__item" data-recording-act="summarize"${busy ? ' disabled' : ''}>${escapeHtml(actionLabel)}</button>`;
  if (!sv.hasSummary) {
    return `<div class="ds-btn-row recording-doc-summary-row" role="group" aria-label="${escapeHtml(t('recording.summary.label'))}">${actionBtn}</div>`;
  }
  const viewBtn = (value, label) =>
    `<button type="button" class="ds-btn-row__item" data-recording-act="summary-view" data-rec-view="${value}" aria-pressed="${sv.active === value ? 'true' : 'false'}">${escapeHtml(label)}</button>`;
  return `<div class="ds-btn-row recording-doc-summary-row" role="group" aria-label="${escapeHtml(t('recording.summary.label'))}">`
    + viewBtn('original', t('recording.summary.original'))
    + viewBtn('summary', t('recording.summary.view'))
    + actionBtn
    + `</div>`;
}

/** 正文（说话人分块 + 时间戳）；可播时每句是按钮（点句跳播）。 */
function bodyHtml(id, detail) {
  const summary = detail || {};
  const st = recordStatusView(summary);
  if (st.running) {
    return `<div class="recording-doc-note">${escapeHtml(t('recording.doc.runningNote'))}</div>`;
  }
  if (st.errorCode || st.errorMessage) {
    const ev = errorView({ code: st.errorCode, message: st.errorMessage });
    const title = ev.through ? t('recording.doc.failedTitle') : t(ev.titleKey);
    const hint = notGrantedOf(st)
      ? t('recording.doc.errNotGrantedHint')
      : (ev.hintKey ? t(ev.hintKey) : t('recording.doc.errGenericHint'));
    return `<div class="recording-doc-error" role="alert">`
      + `<div class="recording-doc-error-title">${escapeHtml(t('recording.doc.failedTitle'))}</div>`
      + `<div class="recording-doc-error-code">${escapeHtml(title)}${st.errorCode ? ` · ${escapeHtml(t('recording.list.errorLine', { code: st.errorCode }))}` : ''}</div>`
      + `<div class="recording-doc-error-reason">${escapeHtml(st.errorMessage || '')}</div>`
      + `<div class="recording-doc-error-hint">${escapeHtml(hint)}</div>`
      + `</div>`;
  }
  const st0 = pageState(id);
  const sv = summaryView(summary, st0.summaryMode);
  if (sv.active === 'summary') {
    return `<div class="recording-doc-summary" data-rec-summary>${window.renderMarkdown(sv.markdown, { security: 'external', cache: false })}</div>`;
  }
  const blocks = transcriptBlocks(summary, vpNames);
  if (!blocks.length) {
    return `<div class="recording-doc-note">${escapeHtml(t('recording.doc.emptyNote'))}</div>`;
  }
  const head = summary.truncated
    ? `<div class="recording-doc-warn">${escapeHtml(t('recording.doc.truncatedWarn'))}</div>`
    : '';
  const playable = hasPlayer(detail);
  const q = String(st0.query || '').trim().toLowerCase();
  const turns = blocks.map((b, idx) => {
    if (q && !String(b.text || '').toLowerCase().includes(q) && !String(b.name || '').toLowerCase().includes(q)) return '';
    const name = b.name || b.speaker || t('recording.doc.unknownSpeaker');
    const cls = `recording-doc-turn${idx === st0.activeIdx ? ' is-on' : ''}`;
    const parts = Array.isArray(b.segments) && b.segments.length
      ? b.segments
      : [{ startS: b.startS, text: b.text }];
    const textHtml = playable
      ? parts.map((sg) => `<span class="recording-doc-seg" data-rec-seg-start="${escapeHtml(String(sg.startS ?? 0))}">${escapeHtml(String(sg.text || ''))}</span>`).join(' ')
      : escapeHtml(String(b.text || ''));
    const inner = `<span class="recording-doc-av" aria-hidden="true">${escapeHtml(initialOf(name))}</span>`
      + `<span class="recording-doc-turn-body">`
      + `<span class="recording-doc-turn-head"><span class="recording-doc-turn-name">${escapeHtml(name)}</span>`
      + `<span class="recording-doc-turn-at">${escapeHtml(String(b.at || ''))}</span></span>`
      + `<span class="recording-doc-turn-text">${textHtml}</span>`
      + `</span>`;
    if (playable) {
      return `<button type="button" class="${cls} is-seek" data-rec-turn="${idx}" data-rec-start="${escapeHtml(String(b.startS ?? 0))}">${inner}</button>`;
    }
    return `<div class="${cls}">${inner}</div>`;
  }).join('');
  return head + `<div class="recording-doc-turns" data-rec-turns>${turns}</div>`;
}

function notGrantedOf(st) {
  return st.errorCode === 'SERVICE_NOT_GRANTED' || /45000030/.test(String(st.errorMessage || ''));
}

/** 术语表面板（右上「术语表」钮展开；读的是导出腿返回的项目术语表）。 */
function termsHtml(st) {
  if (!st.termsOpen) return '';
  const terms = Array.isArray(st.exported?.terms) ? st.exported.terms : [];
  const body = terms.length
    ? terms.map((tm) => `<div class="recording-term-row"><span class="recording-term-name">${escapeHtml(String(tm?.name || ''))}</span>`
      + `<span class="recording-term-summary">${escapeHtml(String(tm?.summary || ''))}</span></div>`).join('')
    : `<div class="recording-doc-note">${escapeHtml(t('recording.doc.termsEmpty'))}</div>`;
  return `<div class="recording-terms-box" role="region" aria-label="${escapeHtml(t('recording.doc.termsTitle'))}">`
    + `<div class="recording-terms-title">${escapeHtml(t('recording.doc.termsTitle'))}</div>${body}</div>`;
}

/** 说话人卡（改名 + 登记声纹）：桌面居中玻璃小卡，挂在 pane 内。 */
function sheetHtml(id) {
  const st = pageState(id);
  const sh = st.sheet;
  if (!sh) return '';
  const detail = st.detail || {};
  const profiles = Array.isArray(detail.speakerProfiles) ? detail.speakerProfiles : [];
  const profile = profiles.find((p) => String(p?.speaker || '') === sh.label) || null;
  const hint = t('recording.mobile.vpRegisterNote', {
    time: formatClock(Number(profile?.speechS) || 0),
  });
  const err = sh.error
    ? `<div class="recording-vp-error" role="alert">${escapeHtml(String(sh.error.message || ''))}</div>`
    : '';
  return `<div class="recording-doc-sheetwrap" data-rec-sheetwrap>`
    + `<div class="recording-speaker-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('recording.doc.speakerTitle'))}">`
    + `<div class="recording-speaker-title">${escapeHtml(t('recording.doc.speakerTitle'))}</div>`
    + `<div class="recording-speaker-row">`
    + `<span class="recording-doc-av" aria-hidden="true">${escapeHtml(initialOf(sh.name || sh.label))}</span>`
    + `<input class="nf-field recording-speaker-name" type="text" value="${escapeHtml(sh.name || '')}" aria-label="${escapeHtml(t('recording.doc.speakerTitle'))}" autocomplete="off" spellcheck="false">`
    + `</div>`
    + (profile
      ? `<div class="recording-speaker-tog"><span>${escapeHtml(t('recording.mobile.vpToggle'))}</span>`
        + `${toggleHTML({ on: sh.register === true, label: t('recording.mobile.vpToggle'), attrs: 'data-recording-act="vp-toggle"' })}</div>`
        + `<div class="recording-speaker-note">${escapeHtml(hint)}</div>`
      : '')
    + err
    + `<div class="ds-btn-row recording-speaker-actions">`
    + `<button type="button" class="ds-btn-row__item" data-recording-act="sheet-cancel">${escapeHtml(t('recording.voiceprint.cancelBtn'))}</button>`
    + `<button type="button" class="ds-btn-row__item ds-btn-row__item--primary" data-recording-act="sheet-save"${sh.busy ? ' disabled' : ''}>${escapeHtml(t('recording.voiceprint.saveBtn'))}</button>`
    + `</div></div></div>`;
}

/** 右下主操作（标注 10）：Canvas 单钮共享面 `.g2-fab.ui-fab-primary.stand-fab--br`
 *  （面板设计标准 = 视角悬浮按钮；几何/材质/主色/投影全部由 css/glass.css +
 *  css/ui-kit.css 单源供给，本面不写第二份几何）。icon-only + title/aria-label。 */
function primaryFabHtml(detail) {
  if (!detail) return '';
  const st = recordStatusView(detail);
  const blocks = transcriptBlocks(detail, vpNames);
  const canRead = !st.running && !st.errorCode;
  if (!st.running && !(canRead && blocks.length > 0)) return '';
  const label = st.running ? t('recording.doc.cancelBtn') : t('recording.doc.forwardBtn');
  const icon = st.running ? 'x' : 'forward';
  return `<button type="button" class="recording-doc-fab g2-fab ui-fab-primary stand-fab--br"`
    + ` data-recording-act="${st.running ? 'cancel' : 'forward'}"`
    + ` title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">`
    + `${statusIcon(icon, 18)}</button>`;
}

/** 面板整页 HTML（pane 里两件：可滚正文 + 右下主按钮）。
 *  标题只在 Canvas 居中标题胶囊（.canvas-header T2 槽）里出现一次 —— 画布面板
 *  不再在正文里重复同一标题（panel-spec §3.1 信息不重复）；正文只留元信息读数。 */
function pageHtml(id) {
  const st = pageState(id);
  const detail = st.detail;
  const title = String(detail?.title || t('recording.doc.title'));
  const span = `class="recording-doc cv-safe-pad" id="${PANE_ID}" role="region" aria-label="${escapeHtml(title)}"`;
  const head = `<div class="recording-doc-head">`
    + `<div class="recording-doc-headrow">`
    + `<div class="recording-doc-meta">${escapeHtml(detail ? metaLineHtml(detail) : '')}</div>`
    + `${toolsHtml(detail)}`
    + `</div>`
    + `${detail ? statusLineHtml(detail) : ''}`
    + `</div>`;
  const fab = primaryFabHtml(detail);
  if (st.loading && !detail) {
    return `<div class="recording-pane"><div ${span}>${head}<div class="recording-doc-note">${escapeHtml(t('recording.doc.loading'))}</div></div>${fab}</div>`;
  }
  if (st.loadError && !detail) {
    return `<div class="recording-pane"><div ${span}>${head}`
      + `<div class="recording-doc-error" role="alert"><div class="recording-doc-error-title">${escapeHtml(t('recording.doc.loadFailedTitle'))}</div>`
      + `<div class="recording-doc-error-code">${escapeHtml(t('recording.list.errorLine', { code: String(st.loadError.code || '') }))}</div>`
      + `<div class="recording-doc-error-reason">${escapeHtml(String(st.loadError.message || ''))}</div></div></div></div>`;
  }
  const actionError = st.actionError
    ? `<div class="recording-doc-error" role="alert"><div class="recording-doc-error-code">${escapeHtml(
      t('recording.list.errorLine', { code: String(st.actionError.code || '') }),
    )}</div><div class="recording-doc-error-reason">${escapeHtml(String(st.actionError.message || ''))}</div></div>`
    : '';
  const notice = st.notice
    ? `<div class="recording-doc-note">${escapeHtml(String(st.notice))}</div>`
    : '';
  const exported = st.exported
    ? `<div class="recording-doc-exported">${escapeHtml(t('recording.doc.exportedLine', { path: String(st.exported.markdownPath || '') }))}</div>`
    : '';
  const player = detail && hasPlayer(detail)
    ? `<div class="recording-doc-player" role="group" data-rec-player>${playerInnerHtml(st)}</div>`
    : '';
  const chips = detail ? chipsHtml(detail) : '';
  const retryRow = detail && !recordStatusView(detail).running
    ? `<div class="ds-btn-row recording-doc-actions" role="group" aria-label="${escapeHtml(t('recording.doc.actionsLabel'))}">`
      + `<button type="button" class="ds-btn-row__item" data-recording-act="retry">${escapeHtml(t('recording.doc.retryBtn'))}</button>`
      + `<button type="button" class="ds-btn-row__item" data-recording-act="delete">${escapeHtml(
        armedDelete.has(id) ? t('recording.doc.deleteConfirmBtn') : t('recording.doc.deleteBtn'))}</button>`
      + `</div>`
    : '';
  return `<div class="recording-pane">`
    + `<div ${span}>`
    + head
    + player
    + chips
    + actionError + notice + exported
    + termsHtml(st)
    + retryRow
    + summaryBarHtml(id, detail)
    + `<div class="recording-doc-body">${bodyHtml(id, detail || {})}</div>`
    + `</div>`
    + `${fab}`
    + `${sheetHtml(id)}`
    + `</div>`;
}

/** 右下主操作在场 ⇒ 滚动体末端底部净空（单圆钮 40 + 底距 24 + 呼吸 12 = 76）。
 *  机制 = Canvas 底部浮钮让位单源 `--canvas-bottom-clearance`（split.css 尾块，
 *  `.cv-safe-pad` 的 padding-bottom 跟随 `--cv-safe-bottom`）。 */
function fabClearance(detail) {
  if (!detail) return '0px';
  const st = recordStatusView(detail);
  const blocks = transcriptBlocks(detail, vpNames);
  return st.running || (!st.errorCode && blocks.length > 0) ? '76px' : '0px';
}

/** 把当前状态画进 pane（键为 pane 的 data-tab-id）。 */
function paint(id) {
  const tabId = tabIdOf(id);
  const pane = getTabPane(tabId);
  if (!pane || !pane.isConnected) return;
  const st = pageState(id);
  const title = String(st.detail?.title || t('recording.doc.title'));
  if (title) updateBrowserTabMeta(tabId, { title }); // 居中标题胶囊 + 标签同步
  pane.style.setProperty('--canvas-bottom-clearance', fabClearance(st.detail));
  setHtmlTree(pane, pageHtml(id));
  updateHighlight(id);
}

/** 读详情（打开 / 状态翻转后重取）。 */
async function loadDetail(id) {
  const st = pageState(id);
  st.loading = true;
  st.loadError = null;
  paint(id);
  try {
    const [detail] = await Promise.all([getRecording(id), ensureVpNames()]);
    st.detail = detail || null;
    if (st.detail && String(st.detail.status || '') === 'completed') markSeen(id);
  } catch (err) {
    const e = /** @type {any} */ (err);
    st.loadError = { code: String(e?.code || ''), message: String(e?.detail || e?.message || '') };
  } finally {
    st.loading = false;
    paint(id);
    ensureAudio(id);
  }
}

/** 打开过（转写完成）= 已看过：活动栏数字丸减一（侧栏模块动态 import，避免循环边）。 */
function markSeen(id) {
  void import('./recordingSidebar.js')
    .then((m) => { if (typeof m.markRecordingSeen === 'function') m.markRecordingSeen(id); })
    .catch(() => {});
}

/**
 * 打开（或切到）某份录音的文稿页签。
 * @param {string} id
 */
export function openRecordingTab(id) {
  const recId = String(id || '');
  if (!recId) return null;
  const tabId = tabIdOf(recId);
  const existing = pages.get(recId);
  const title = String(existing?.detail?.title || t('recording.doc.title'));
  const entry = openTab(tabId, title, { type: 'recording', closable: true });
  if (!entry) return null;
  paint(recId);
  if (!pageState(recId).detail) void loadDetail(recId);
  else ensureAudio(recId);
  return entry;
}

// ── 动作 ────────────────────────────────────────────────────────────────────

/** 导出 markdown：POST export；成功把路径与全文留在页面状态里（转发腿复用）。 */
async function runExport(id, { download = false } = {}) {
  const st = pageState(id);
  st.busy = 'export';
  st.actionError = null;
  paint(id);
  try {
    const body = await exportRecording(id);
    st.exported = {
      markdownPath: String(body.markdownPath || ''),
      markdown: String(body.markdown || ''),
      suggestedPrompt: String(body.suggestedPrompt || ''),
      terms: Array.isArray(body.terms) ? body.terms : [],
      fileCard: body.fileCard && typeof body.fileCard === 'object' ? body.fileCard : null,
    };
    if (download) downloadMarkdown(st.exported, String(st.detail?.title || ''));
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
  return st.exported;
}

/** 「整理」：只调一次后端（失败原样显示错误，原转写与当前视图不动）；成功切到整理稿。 */
async function runSummarize(id) {
  const st = pageState(id);
  if (st.busy) return;
  st.busy = 'summarize';
  st.actionError = null;
  paint(id);
  try {
    const rec = await summarizeRecording(id);
    const sv = summaryView(rec, 'summary');
    if (rec) st.detail = rec;
    if (!sv.hasSummary) {
      st.actionError = { code: 'SUMMARIZE_EMPTY', message: t('recording.summary.empty') };
    } else {
      st.summaryMode = 'summary';
    }
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
}

function downloadMarkdown(exported, title) {
  const md = String(exported?.markdown || '');
  if (!md) return;
  const name = String(exported?.fileCard?.name || `${title || t('recording.doc.title')}.md`);
  try {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
  } catch { /* 下载不可用：导出记录仍留在页面上 */ }
}

/** 「交给智能体」：先取导出件（含建议整理要求 + 项目术语表），再开统一转发弹窗。 */
async function runForward(id) {
  const st = pageState(id);
  const exported = st.exported || (await runExport(id));
  const detail = st.detail || {};
  const body = exported && exported.markdown
    ? exported.markdown
    : transcriptPlainText(detail, vpNames);
  // 文件卡需要 name + path（转发腿据此走 refType=file 文件卡）；durationLabel/speakers 供来源行。
  const fc = exported && exported.fileCard
    ? { ...exported.fileCard, name: String(exported.fileCard.name || ''), path: String(exported.markdownPath || ''), text: String(exported.markdown || '') }
    : null;
  const source = forwardSourceOf({ ...detail, id }, body, { fileCard: fc });
  if (!source) {
    st.actionError = { code: 'EMPTY_TRANSCRIPT', message: t('recording.doc.forwardEmpty') };
    paint(id);
    return;
  }
  const { openForwardPicker } = await import('../forwardPicker.js');
  await openForwardPicker({
    ...source,
    defaultPrompt: exported && exported.suggestedPrompt ? exported.suggestedPrompt : '',
    terms: exported && Array.isArray(exported.terms) ? exported.terms : [],
    fileCard: fc,
  });
}

function actionErrorOf(err) {
  const e = /** @type {any} */ (err);
  if (err instanceof RecordingApiError || e?.code) {
    return { code: String(e.code || ''), message: String(e.detail || e.message || '') };
  }
  const view = errorView(err);
  return { code: String(view.code || ''), message: String(view.message || '') };
}

async function runRetry(id) {
  const st = pageState(id);
  st.busy = 'retry';
  st.actionError = null;
  paint(id);
  try {
    await retryRecording(id);
    await loadDetail(id);
    broadcastRecordingFrame({ id, status: 'queued' });
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
}

async function runCancel(id) {
  const st = pageState(id);
  st.busy = 'cancel';
  st.actionError = null;
  paint(id);
  try {
    await cancelRecording(id);
    await loadDetail(id);
  } catch (err) {
    st.actionError = actionErrorOf(err);
  } finally {
    st.busy = '';
    paint(id);
  }
}

/** 删除（两段式）。 */
const armedDelete = new Set();

async function runDelete(id) {
  if (!armedDelete.has(id)) {
    armedDelete.add(id);
    paint(id);
    setTimeout(() => {
      if (!armedDelete.delete(id)) return;
      paint(id);
    }, 4000);
    return;
  }
  armedDelete.delete(id);
  const st = pageState(id);
  st.busy = 'delete';
  paint(id);
  try {
    await deleteRecording(id);
    closeRecordingTab(id);
    void reloadAfterDelete();
  } catch (err) {
    st.actionError = actionErrorOf(err);
    st.busy = '';
    paint(id);
  }
}

async function reloadAfterDelete() {
  try {
    const mod = await import('./recordingSidebar.js');
    if (typeof mod.reloadRecordingList === 'function') await mod.reloadRecordingList();
  } catch { /* 侧栏未挂载 = 无需同步 */ }
}

// ── 说话人卡（改名 + 登记声纹）──────────────────────────────────────────────

function openSpeakerCard(id, label) {
  const st = pageState(id);
  if (!label || !st.detail) return;
  const cur = speakerDisplayName(st.detail, label, vpNames);
  st.sheet = { label, name: cur && cur !== label ? cur : (cur || ''), register: false, busy: false, error: null };
  paint(id);
  requestAnimationFrame(() => {
    const input = /** @type {HTMLInputElement|null} */ (paneOf(id)?.querySelector('.recording-speaker-name') || null);
    input?.focus();
    input?.select();
  });
}

function readSpeakerInput(id) {
  const st = pageState(id);
  if (!st.sheet) return;
  const input = /** @type {HTMLInputElement|null} */ (paneOf(id)?.querySelector('.recording-speaker-name') || null);
  if (input) st.sheet.name = input.value;
}

async function saveSpeakerCard(id) {
  const st = pageState(id);
  const sh = st.sheet;
  if (!sh || sh.busy) return;
  readSpeakerInput(id);
  const name = String(sh.name || '').trim();
  if (!name) {
    sh.error = { message: t('recording.voiceprint.nameRequired') };
    paint(id);
    return;
  }
  sh.busy = true;
  sh.error = null;
  paint(id);
  const profiles = Array.isArray(st.detail?.speakerProfiles) ? st.detail.speakerProfiles : [];
  const profile = profiles.find((p) => String(p?.speaker || '') === sh.label) || null;
  try {
    if (sh.register && profile) {
      const res = await registerVoiceprint(id, sh.label, name);
      if (res && res.recording) st.detail = res.recording;
      st.notice = res && res.warning ? String(res.warning) : '';
    } else {
      const rec = await renameSpeakers(id, { [sh.label]: name });
      if (rec) st.detail = rec;
    }
    st.sheet = null;
    await refreshVpNames();
    paint(id);
  } catch (err) {
    sh.busy = false;
    sh.error = { message: actionErrorOf(err).message || t('recording.doc.failedTitle') };
    paint(id);
  }
}

/** 术语表钮：首次点开先取一次导出件（术语表来自导出腿的 terms）。 */
async function toggleTerms(id) {
  const st = pageState(id);
  st.termsOpen = !st.termsOpen;
  if (st.termsOpen && !st.exported) await runExport(id);
  else paint(id);
}

/** 关闭并清掉页面状态。 */
export function closeRecordingTab(id) {
  const recId = String(id || '');
  if (!recId) return;
  destroyAudio(recId);
  pages.delete(recId);
  armedDelete.delete(recId);
  closeTab(tabIdOf(recId));
}

/** 点击委托（整页一次挂载）。 */
function onPaneClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const pane = target.closest('.canvas-tab-pane[data-tab-id]');
  const id = recordingIdOf(pane ? pane.getAttribute('data-tab-id') : '');
  if (!id) return;
  const st = pageState(id);
  const chip = target.closest('[data-rec-chip]');
  if (chip) {
    openSpeakerCard(id, chip.getAttribute('data-rec-chip') || '');
    return;
  }
  // 合并块内按「句」跳播：优先取被点那一句的起点（块头起点只作兜底）。
  const seg = target.closest('[data-rec-seg-start]');
  if (seg) {
    seekTo(id, seg.getAttribute('data-rec-seg-start') || 0);
    return;
  }
  const turn = target.closest('[data-rec-turn]');
  if (turn) {
    seekTo(id, turn.getAttribute('data-rec-start') || 0);
    return;
  }
  const act = target.closest('[data-recording-act]');
  if (!act) {
    if (st.sheet && !target.closest('.recording-speaker-card')) {
      st.sheet = null;
      paint(id);
    }
    return;
  }
  const kind = act.getAttribute('data-recording-act');
  if (kind === 'export') { void runExport(id, { download: true }); return; }
  if (kind === 'summarize') { void runSummarize(id); return; }
  if (kind === 'summary-view') {
    st.summaryMode = act.getAttribute('data-rec-view') === 'summary' ? 'summary' : 'original';
    paint(id);
    return;
  }
  if (kind === 'forward') { void runForward(id); return; }
  if (kind === 'retry') { void runRetry(id); return; }
  if (kind === 'cancel') { void runCancel(id); return; }
  if (kind === 'delete') { void runDelete(id); return; }
  if (kind === 'voiceprints') {
    void import('./recordingVoiceprints.js').then((m) => m.openVoiceprintDialog({ recordings: st.detail ? [st.detail] : [] }));
    return;
  }
  if (kind === 'terms') { void toggleTerms(id); return; }
  if (kind === 'play') { togglePlay(id); return; }
  if (kind === 'seek') { seekByClick(id, act, ev); return; }
  if (kind === 'sheet-cancel') {
    st.sheet = null;
    paint(id);
    return;
  }
  if (kind === 'sheet-save') { void saveSpeakerCard(id); return; }
  if (kind === 'vp-toggle') {
    if (!st.sheet) return;
    st.sheet.register = !st.sheet.register;
    setToggleState(act, st.sheet.register);
  }
}

function onPaneInput(ev) {
  const target = ev.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (!target.classList.contains('recording-speaker-name')) return;
  const pane = target.closest('.canvas-tab-pane[data-tab-id]');
  const id = recordingIdOf(pane ? pane.getAttribute('data-tab-id') : '');
  if (!id) return;
  const st = pageState(id);
  if (st.sheet) st.sheet.name = target.value;
}

/** 文稿页消费侧栏同一份 WS 帧：进行中只更新读数，终态则重取详情。 */
export function broadcastRecordingFrame(summary) {
  const id = String(summary?.id || '');
  if (!id) return;
  const st = pages.get(id);
  if (!st) return;
  if (st.detail) {
    st.detail = { ...st.detail, ...summary, segments: st.detail.segments, speakerNames: st.detail.speakerNames };
  }
  const status = String(summary?.status || '');
  if (status === 'completed') {
    void loadDetail(id);
  } else {
    paint(id);
  }
}

// ── 启动挂载：委托 + WS 订阅 + 恢复腿（模块随侧栏一起 load，页面生命周期一次） ──
let wired = false;

function wireOnce() {
  if (wired) return;
  wired = true;
  document.addEventListener('click', onPaneClick);
  document.addEventListener('input', onPaneInput);
  subscribeRecordingUpdates((frame) => {
    if (frame && frame.recording) broadcastRecordingFrame(frame.recording);
  });
  const adopt = (tabId) => {
    const id = recordingIdOf(tabId);
    if (!id) return;
    paint(id);
    if (!pageState(id).detail) void loadDetail(id);
    else ensureAudio(id);
  };
  window.addEventListener('canvas-tab-restore', (e) => {
    adopt((/** @type {any} */ (e)).detail?.id || '');
  });
  window.addEventListener('locale-changed', () => {
    for (const id of pages.keys()) paint(id);
  });
}

wireOnce();

/** 供视觉闸断言：当前打开的文稿页根元素（未打开 = null）。 */
export function recordingDocEl() {
  return document.getElementById(PANE_ID);
}
