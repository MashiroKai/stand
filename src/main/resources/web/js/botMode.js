import { authHeaders } from './flowHelpers.js';
import state, { uiBridge } from './state.js';
import { sendWs, onMessage, onReconnect, onDisconnect } from './ws.js';
import { resetChatForActiveSession, saveInputDraft, restoreInputDraft, migrateSessionDraft } from './sidebar.js';
import { chatViews } from './chatView.js';
import { evictSessionHistoryCache } from './chat/sessionHistoryCache.js';
import { EVENTS, emit } from './events.js';
import { clearBotUnread, getBotSessionUnreadCount } from './botUnread.js';
import { captureMainUnreadOnOpen } from './utils.js';
import { key } from './branding.js';
import { deviceScopedKey } from './deviceScope.js';
import { getCacheAccount } from './fmMessageCache.js';
import { readRoster, writeRoster, isLocalStoreEnabled } from './localStore.js';
// 发布隐藏开关（bot-release-hide 批）：封存判据唯一真源，本文件只读不另立（见
// featureFlags.js:botEnabled）。封存时 **入口不挂**、渲染腿整支不动（零删除）。
import { botEnabled } from './featureFlags.js';
import { createPlusIcon, createTempBubbleIcon } from './components/createFab.js';
import { createMdDocToggle } from './components/mdDocToggle.js';
import { setHtmlTree } from './dom.js';
import { createIconsIn, statusIcon } from './utils.js';
import { buildPanelPageHeader, mountCornerFabs, setPanelTitleCapsuleText } from './mobile/panelHeader.js';
import { createStandSelect, placeStandPopover } from './components/standSelect.js';
import {
  createProfileSectionCard,
  createProfileSettingRow,
  createProfileNavRow,
  createProfileDangerCard,
  openProfileSubPage,
} from './components/profileCardKit.js';
import { createUiButton, createUiCloseButton, createUiPillGroup, createUiSegmentedBar, setUiSegmentedValue } from './uiKit.js';
import { syncSelectFace } from './dropdown.js';
import { convItemKey, isConvPinnedLocal, setConvPinnedLocal } from './components/convSwipeActions.js';
import { createToggle, setToggleState, setToggleBusy } from './toggle.js';
import { resolveBotAvatar, syncPetAvatars } from './botAvatar.js';
import { fetchBotPet, resolvePetAction } from './petAssets.js';
import { BOT_AVATAR_COLORS, BOT_AVATAR_PRESETS, renderBotAvatarSvg } from './botAvatarMark.js';
import { setConversationPinned } from './friendsApi.js';
import { registerOverlayBack } from './gesture/backSwipe.js';
import { t } from './i18n.js';
import { rootGenericName } from './rootName.js';
import { syncSessionLiveWatch } from './main/sessionLiveWatch.js';
// 方案 A（2026-12-20 追加范围 · GBP-REQ-006）：Bot 入群后原 1:1 会话只读跳转条
// 的呈现单点（判据 = bot.group；本文件 syncMainSessionChrome 每拍交数据）。
import { syncBotGroupReadonlyChrome } from './chat/botGroupReadonly.js';
import { ensureVendorQr } from './vendorQr.js';
// 作者令 2026-12-14 19:02「调整的时候也要问，是只是调整未来派发，还是全部一起换」：
// 复用设置页模型面板的同一张确认卡（modal.js 的 showConfirm，词面 = model.switch*），
// 不新造组件、不新造术语。
import { showConfirm, canShowConfirm, showToast } from './modal.js';
// #5146：Bot 资料卡默认执行器下拉的原生 logo 单点（按 id 取；#5145 qoder 由同一映射落盘）。
import { executorIcon } from './executorIcons.js';
// 合并面板单一化批（2026-12-12）：后台任务计数单点（面板徽章/空态/行集同源）。
import { countLiveBgTasks } from './bgMergedPanel.js';
import {
  PIXEL_GRID_SIZE,
  PIXEL_PALETTE_PRESETS,
  createEmptyPixelGrid,
  avatarToPixelGrid,
  pixelGridToBotAvatar,
  generateRandomPixelGrid,
  exportPixelGridToPngDataUrl,
} from './botPixelAvatar.js';

let botReturnBound = false;
let botFabConfigBound = false;

function apiHeaders(json = false) {
  const h = { ...authHeaders() };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

export async function fetchBots() {
  const res = await fetch('/api/bots', {
    method: 'GET',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data.bots) ? data.bots : [];
}

export async function createBot({ name, avatar, avatarDataUrl = undefined, intro, plugins = [], projectIds = [], modelRef = null, subagentModelRef = null, mainThinking = undefined, subagentThinking = undefined }) {
  /** @type {Record<string, any>} */
  const payload = { name, avatar, intro, plugins, projectIds, modelRef: modelRef || null, subagentModelRef: subagentModelRef || null };
  // Bot 级思考字段（thinking-mode-gap 阶段 2 批）：undefined = 不带键（跟随默认）。
  // 作者令 2026-12-14：mainThinking 键保留在 API 面（其它调用方可写），Bot 资料页不再
  // 传它——故解构默认 undefined = 可选。
  if (mainThinking !== undefined) payload.mainThinking = mainThinking;
  if (subagentThinking !== undefined) payload.subagentThinking = subagentThinking;
  if (typeof avatarDataUrl === 'string' && avatarDataUrl.trim()) {
    payload.avatarDataUrl = avatarDataUrl.trim();
  }
  const res = await fetch('/api/bots', {
    method: 'POST',
    credentials: 'same-origin',
    headers: apiHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.bot;
}

/**
 * 更新 Bot。`subagentModelScope`（作者令 2026-12-14 第二阶段）只在**本次保存**要改
 * subagentModelRef 时上送：'new-only' = 先把该 Bot 名下在跑（Processing ∪ Frozen）子
 * 智能体会话钉在旧模型上再更新；'with-running' = 不钉（下一请求自然读到新值，今天已有
 * 行为，显式传只为让后端记一次审计口径）。省略 = 后端只有「同时切换」行为。
 */
export async function updateBot(id, opts = {}) {
  const { name, avatar, avatarUrl, avatarDataUrl, intro, plugins, projectIds, modelRef, subagentModelRef, subagentModelScope, mainThinking, subagentThinking, defaultExecutor } = opts;
  /** @type {Record<string, any>} */
  const payload = {};
  if (name !== undefined) payload.name = name;
  if (avatar !== undefined) payload.avatar = avatar;
  if (avatarUrl !== undefined) payload.avatarUrl = avatarUrl;
  if (avatarDataUrl !== undefined) payload.avatarDataUrl = avatarDataUrl;
  if (intro !== undefined) payload.intro = intro;
  if (plugins !== undefined) payload.plugins = plugins;
  if (projectIds !== undefined) payload.projectIds = projectIds;
  if (modelRef !== undefined) payload.modelRef = modelRef || null;
  if (subagentModelRef !== undefined) payload.subagentModelRef = subagentModelRef || null;
  if (subagentModelScope !== undefined) payload.subagentModelScope = subagentModelScope;
  // Bot 级思考成对字段（阶段 2 批）：undefined = 不动存量；null = 清空（跟随默认）。
  if (mainThinking !== undefined) payload.mainThinking = mainThinking;
  if (subagentThinking !== undefined) payload.subagentThinking = subagentThinking;
  // #5146：默认执行器（undefined = 不动存量；null = 清空跟随全局默认）。
  if (defaultExecutor !== undefined) payload.defaultExecutor = defaultExecutor || null;
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: apiHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.bot;
}

export async function fetchBotFeishu(botId) {
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/feishu`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function beginBotFeishuScan(botId) {
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/feishu/scan-bind/begin`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function fetchBotFeishuScanStatus(botId, scanId) {
  const res = await fetch(
    `/api/bots/${encodeURIComponent(botId)}/feishu/scan-bind/status?scanId=${encodeURIComponent(scanId)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: apiHeaders(false),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function unbindBotFeishu(botId) {
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/feishu`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderBotQrFallback(container, url) {
  const note = document.createElement('div');
  note.className = 'social-scan-fallback';
  note.textContent = '请使用飞书打开以下链接完成绑定：';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = url;
  container.replaceChildren(note, link);
}

function drawBotQr(container, url) {
  const qrFactory = /** @type {any} */ (window).qrcode;
  if (typeof qrFactory !== 'function') {
    renderBotQrFallback(container, url);
    return;
  }
  const qr = qrFactory(0, 'M');
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const cell = 5;
  const quiet = 4 * cell;
  const canvas = document.createElement('canvas');
  canvas.className = 'social-scan-canvas';
  canvas.width = count * cell + quiet * 2;
  canvas.height = count * cell + quiet * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    renderBotQrFallback(container, url);
    return;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#1b1e26';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) ctx.fillRect(quiet + c * cell, quiet + r * cell, cell, cell);
    }
  }
  container.replaceChildren(canvas);
}

function renderBotFeishuQr(container, url) {
  const w = /** @type {any} */ (window);
  if (typeof w.qrcode !== 'function') {
    ensureVendorQr()
      .then(() => {
        if (container.isConnected) drawBotQr(container, url);
      })
      .catch(() => {
        if (container.isConnected) renderBotQrFallback(container, url);
      });
    return;
  }
  drawBotQr(container, url);
}

export async function fetchAvailableProjects() {
  try {
    const res = await fetch('/api/projects', {
      method: 'GET',
      credentials: 'same-origin',
      headers: apiHeaders(false),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.projects) ? data.projects : [];
  } catch {
    return [];
  }
}

export async function fetchBotProfile(id) {
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}/profile`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/**
 * #5146：本机已装执行器探测（GET /api/executors?installed=1）。
 * 只列本机实际检测到的可选执行器（每项 id / name / installed / version / logo /
 * unavailableReason）；探测失败返回 null（调用方展示提示态，不伪造选项）。
 */
export async function fetchInstalledExecutors() {
  try {
    const res = await fetch('/api/executors?installed=1', {
      method: 'GET',
      credentials: 'same-origin',
      headers: apiHeaders(false),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.executors)
      ? data.executors.filter((ex) => ex && typeof ex.id === 'string' && ex.id.trim() && ex.installed !== false)
      : [];
  } catch {
    return null;
  }
}

/**
 * 保存 Bot 资料（名称 / Soul / Memory / 人设 / 项目 / 插件）。模型与思考字段不在这里写——它们
 * 走 `updateBot`（PUT /api/bots/:id）：同一份 subagentModelRef 曾在本函数与 updateBot
 * 各写一遍（双写），task#4833 第二阶段按作者令清掉资料页腿。
 * memory = 该 Bot 独立的 Memory.md（后端 PUT /api/bots/:id/profile 的 memory 腿与 soul 同纪律）。
 */
export async function saveBotProfile(id, { name, soul, memory, intro, projectIds, plugins }) {
  /** @type {Record<string, any>} */
  const payload = { name, soul };
  if (memory !== undefined) payload.memory = memory;
  if (intro !== undefined) payload.intro = intro;
  if (projectIds !== undefined) payload.projectIds = projectIds;
  if (plugins !== undefined) payload.plugins = plugins;
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}/profile`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: apiHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function uploadBotAvatar(id, dataUrl) {
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}/avatar`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: apiHeaders(true),
    body: JSON.stringify({ dataUrl }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function deleteBotAvatar(id) {
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}/avatar`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function fetchAvailableModels() {
  try {
    const res = await fetch('/api/models', {
      method: 'GET',
      credentials: 'same-origin',
      headers: apiHeaders(false),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.models) ? data.models : [];
  } catch {
    return [];
  }
}

export async function fetchAvailablePlugins() {
  try {
    const res = await fetch('/api/plugins?type=bot', {
      method: 'GET',
      credentials: 'same-origin',
      headers: apiHeaders(false),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.plugins) ? data.plugins : [];
    return list.filter((p) => p && p.type === 'bot');
  } catch {
    return [];
  }
}

export async function deleteBot(id) {
  const res = await fetch(`/api/bots/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Soft-delete a conversation (bot or temp session) — the backend moves it to
 * the archive panel's "Recently deleted" section for a 7-day TTL (#5140).
 * Safely returns to the main session if the deleted session was active.
 */
export async function deleteConversationSession(sessionId) {
  if (!sessionId) throw new Error('Missing session id');
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: apiHeaders(false),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json().catch(() => ({ deleted: true }));
  clearBotUnread(sessionId);
  evictSessionHistoryCache(sessionId);
  if (Array.isArray(state.sessions)) {
    state.sessions = state.sessions.filter((s) => !(s && s.id === sessionId));
  }
  if (state.activeSessionId === sessionId) {
    returnToMainSession();
  }
  return data;
}

function syncBotSessionModelState(bot) {
  if (!bot || !bot.id) return;
  const sid = bot.sessionId || `bot-sess-${bot.id}`;
  const nextRef = typeof bot.modelRef === 'string' ? bot.modelRef.trim() : '';
  state.botModelDefaults ||= {};
  const prevRef = state.botModelDefaults[sid] || '';
  state.botModelDefaults[sid] = nextRef;
  if (state.sessionModelInfo && state.sessionModelInfo[sid] && state.sessionModelInfo[sid].model) {
    if (!nextRef || (prevRef && prevRef !== nextRef) || state.sessionModelInfo[sid].model !== nextRef) {
      delete state.sessionModelInfo[sid].model;
    }
  }
}

export function syncBotModelInCache(sessionId, modelRef) {
  if (!sessionId) return;
  const cleanRef = typeof modelRef === 'string' && modelRef.trim() && modelRef !== 'default' ? modelRef.trim() : null;
  let updatedBot = null;
  cachedBots = cachedBots.map((b) => {
    if (!b) return b;
    const sid = b.sessionId || `bot-sess-${b.id}`;
    if (sid !== sessionId) return b;
    if ((b.modelRef || null) === cleanRef) {
      updatedBot = b;
      return b;
    }
    updatedBot = { ...b, modelRef: cleanRef };
    return updatedBot;
  });
  if (updatedBot) {
    emit(window, EVENTS.BOT_LIST_CHANGED, { bot: updatedBot });
    emit(window, EVENTS.BOT_CACHE_UPDATED);
  }
}

export function syncUpdatedBotCache(updated) {
  if (!updated || !updated.id) return;
  const idx = cachedBots.findIndex((b) => b && b.id === updated.id);
  if (idx >= 0) {
    cachedBots = cachedBots.map((b, i) => (i === idx ? updated : b));
  } else {
    cachedBots = [...cachedBots, updated];
  }
  syncBotSessionModelState(updated);
  writeBotSnapshot(cachedBots);
  emit(window, EVENTS.BOT_LIST_CHANGED, { bot: updated });
  emit(window, EVENTS.BOT_CACHE_UPDATED);
  syncMainSessionChrome();
}

onMessage('botUpdated', (msg) => {
  if (msg && msg.bot && msg.bot.id) {
    syncUpdatedBotCache(msg.bot);
  }
});

/**
 * Shared 12×12 interactive pixel avatar editor used by Create Bot & Bot Profile.
 * @param {{ initialAvatar?: any, getPreviewBot?: () => any, onChange?: (avatar: any) => void }} [opts]
 */
function createBotPixelAvatarEditor(opts = {}) {
  const { initialAvatar = null, getPreviewBot = null, onChange = null } = opts;
  const gridSize = PIXEL_GRID_SIZE;
  let presetIdx = 0;
  let grid = avatarToPixelGrid(initialAvatar || BOT_AVATAR_PRESETS[0], gridSize);
  let activeColor = PIXEL_PALETTE_PRESETS[0];
  let tool = 'brush'; // 'brush' | 'eraser'
  let isDrawing = false;
  let lastPaintedKey = '';

  const editor = document.createElement('div');
  editor.className = 'bot-avatar-editor';

  const topRow = document.createElement('div');
  topRow.className = 'bot-pixel-top-row';

  const avatarPreviewEl = document.createElement('div');
  avatarPreviewEl.className = 'bot-avatar-preview';
  avatarPreviewEl.setAttribute('aria-hidden', 'true');

  const toolRow = document.createElement('div');
  toolRow.className = 'bot-pixel-tools';

  const mkToolBtn = (id, label, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bot-pixel-tool-btn';
    btn.dataset.tool = id;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  };

  const brushBtn = mkToolBtn('brush', '画笔', () => {
    tool = 'brush';
    syncToolButtons();
    renderBrushes();
  });
  const eraserBtn = mkToolBtn('eraser', '橡皮', () => {
    tool = 'eraser';
    syncToolButtons();
    renderBrushes();
  });
  const clearBtn = mkToolBtn('clear', '清空', () => {
    grid = createEmptyPixelGrid(gridSize);
    paintGrid(true);
  });
  const randomBtn = mkToolBtn('random', '随机生成', () => {
    grid = generateRandomPixelGrid(gridSize);
    tool = 'brush';
    syncToolButtons();
    paintGrid(true);
  });
  const presetBtn = document.createElement('button');
  presetBtn.type = 'button';
  presetBtn.className = 'bot-preset-btn';
  presetBtn.textContent = '换一个图案';
  presetBtn.addEventListener('click', () => {
    presetIdx = (presetIdx + 1) % BOT_AVATAR_PRESETS.length;
    grid = avatarToPixelGrid(BOT_AVATAR_PRESETS[presetIdx], gridSize);
    tool = 'brush';
    syncToolButtons();
    paintGrid(true);
  });

  function syncToolButtons() {
    brushBtn.classList.toggle('active', tool === 'brush');
    brushBtn.setAttribute('aria-pressed', tool === 'brush' ? 'true' : 'false');
    eraserBtn.classList.toggle('active', tool === 'eraser');
    eraserBtn.setAttribute('aria-pressed', tool === 'eraser' ? 'true' : 'false');
  }

  toolRow.append(brushBtn, eraserBtn, clearBtn, randomBtn, presetBtn);
  topRow.append(avatarPreviewEl, toolRow);

  const pixelGridEl = document.createElement('div');
  pixelGridEl.className = 'bot-pixel-grid';
  pixelGridEl.style.setProperty('--pixel-grid-size', String(gridSize));
  pixelGridEl.setAttribute('role', 'grid');
  pixelGridEl.setAttribute('aria-label', `${gridSize}×${gridSize} 像素画板`);

  function getAvatar() {
    return pixelGridToBotAvatar(grid);
  }

  function exportPngDataUrl(outSize = 256) {
    return exportPixelGridToPngDataUrl(grid, outSize);
  }

  const cellButtons = [];
  function paintGrid(notify = false) {
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        const btn = cellButtons[r * gridSize + c];
        const hex = grid[r][c];
        btn.style.background = hex || '';
        btn.setAttribute('aria-pressed', hex ? 'true' : 'false');
      }
    }
    const base = typeof getPreviewBot === 'function' ? getPreviewBot() : null;
    const previewData = (base && typeof base.avatarUrl === 'string' && base.avatarUrl.trim())
      ? { name: base.name || 'Bot', avatarUrl: base.avatarUrl, avatar: getAvatar() }
      : getAvatar();
    avatarPreviewEl.replaceChildren(resolveBotAvatar(previewData, { mode: 'static', size: 48, surface: 'bot-editor-preview' }));
    if (notify && typeof onChange === 'function') onChange(getAvatar());
  }

  function applyCellAt(r, c) {
    if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) return;
    const nextVal = tool === 'eraser' ? null : activeColor;
    if (grid[r][c] === nextVal) return;
    grid[r][c] = nextVal;
    paintGrid(true);
  }

  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'bot-pixel-cell';
      cell.dataset.r = String(r);
      cell.dataset.c = String(c);
      cell.setAttribute('aria-label', `像素 ${r + 1},${c + 1}`);
      cell.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        isDrawing = true;
        lastPaintedKey = `${r},${c}`;
        applyCellAt(r, c);
      });
      cell.addEventListener('click', (e) => {
        // 键盘回车/空格触发时 detail === 0；鼠标/触控已由 pointerdown 处理
        if (e.detail === 0) applyCellAt(r, c);
      });
      cellButtons.push(cell);
      pixelGridEl.appendChild(cell);
    }
  }

  pixelGridEl.addEventListener('pointermove', (e) => {
    if (!isDrawing) return;
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const cell = hit instanceof Element ? hit.closest('.bot-pixel-cell') : null;
    if (!(cell instanceof HTMLElement) || !pixelGridEl.contains(cell)) return;
    const key = `${cell.dataset.r},${cell.dataset.c}`;
    if (key === lastPaintedKey) return;
    lastPaintedKey = key;
    applyCellAt(Number(cell.dataset.r), Number(cell.dataset.c));
  });

  const stopDrawing = () => {
    isDrawing = false;
    lastPaintedKey = '';
  };
  window.addEventListener('pointerup', stopDrawing);
  window.addEventListener('pointercancel', stopDrawing);

  const controls = document.createElement('div');
  controls.className = 'bot-avatar-controls';
  const colorRow = document.createElement('div');
  colorRow.className = 'bot-color-row';

  const customWrap = document.createElement('label');
  customWrap.className = 'bot-custom-color-wrap';
  customWrap.title = '自定义颜色';
  const customInput = document.createElement('input');
  customInput.type = 'color';
  customInput.className = 'bot-custom-color-input';
  customInput.value = activeColor;
  customInput.setAttribute('aria-label', '自定义颜色');
  const customDot = document.createElement('span');
  customDot.className = 'bot-custom-color-dot';
  customDot.setAttribute('aria-hidden', 'true');
  const customText = document.createElement('span');
  customText.className = 'bot-custom-color-label';
  customText.textContent = '自定义';
  customWrap.append(customInput, customDot, customText);

  customInput.addEventListener('input', () => {
    activeColor = customInput.value.toUpperCase();
    tool = 'brush';
    syncToolButtons();
    renderBrushes();
  });

  const renderBrushes = () => {
    colorRow.replaceChildren();
    PIXEL_PALETTE_PRESETS.forEach((hex) => {
      const sw = document.createElement('button');
      sw.type = 'button';
      const isSelected = tool === 'brush' && activeColor.toUpperCase() === hex.toUpperCase();
      sw.className = 'bot-color-swatch' + (isSelected ? ' active' : '');
      sw.dataset.color = hex;
      sw.style.background = hex;
      sw.setAttribute('aria-label', `颜色 ${hex}`);
      sw.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      sw.title = `颜色 ${hex}`;
      sw.addEventListener('click', () => {
        activeColor = hex;
        customInput.value = hex;
        tool = 'brush';
        syncToolButtons();
        renderBrushes();
      });
      colorRow.appendChild(sw);
    });
    const isCustomActive = tool === 'brush' && !PIXEL_PALETTE_PRESETS.some((p) => p.toUpperCase() === activeColor.toUpperCase());
    customWrap.classList.toggle('active', isCustomActive);
    customDot.style.background = activeColor;
    colorRow.appendChild(customWrap);
  };

  syncToolButtons();
  renderBrushes();
  controls.append(colorRow);
  editor.append(topRow, pixelGridEl, controls);
  paintGrid(false);

  return {
    el: editor,
    getAvatar,
    exportPngDataUrl,
    refreshPreview: () => paintGrid(false),
    setAvatar: (nextAvatar) => {
      grid = avatarToPixelGrid(nextAvatar || BOT_AVATAR_PRESETS[0], gridSize);
      tool = 'brush';
      syncToolButtons();
      renderBrushes();
      paintGrid(false);
    },
  };
}

// ── Bot 级思考成对字段（thinking-mode-gap 阶段 2 批，2026-12-14 样张视图②③）──
// 「主会话模型 → 主会话思考」「子智能体模型 → 子智能体思考」两组成对字段。
// 🔴 角色级配置（2026-10-29 作者令铁律）：按 Bot 角色面配置，不是按模型配置。
// 档位值线与设置页/浮层同表：''（跟随默认 = 引擎解析链落到槽位/全局）/ off / 五档。
const THINKING_TIERS = ['minimal', 'low', 'medium', 'high', 'max'];
const THINKING_BUDGETS = { minimal: 1024, low: 2048, medium: 8192, high: 32768, max: 65536 };

/** 引擎 ThinkingConfig → 档位 UI 值（off = enabled:false；null = 跟随默认）。 */
function botThinkingWireToValue(wire) {
  if (!wire || typeof wire !== 'object') return '';
  if (wire.enabled === false) return 'off';
  return typeof wire.effort === 'string' ? wire.effort : 'medium';
}

/** 档位 UI 值 → 引擎 wire（'' = null 跟随默认）。 */
function botThinkingValueToWire(value) {
  if (!value) return null;
  if (value === 'off') return { enabled: false };
  return { enabled: true, effort: value, budgetTokens: THINKING_BUDGETS[value] || 8192 };
}

/** Bot 表单思考下拉（原生 select，样式与 bot-input 一族）——Bot 资料页只留子智能体思考。 */
function buildBotThinkingSelect(initial) {
  const sel = document.createElement('select');
  sel.className = 'bot-input bot-thinking-picker profile-inline-input';
  sel.setAttribute('aria-label', t('bot.subagentThinking'));
  const follow = document.createElement('option');
  follow.value = '';
  follow.textContent = t('thinking.followDefault');
  sel.appendChild(follow);
  const off = document.createElement('option');
  off.value = 'off';
  off.textContent = t('settings.thinkingEffort.off');
  sel.appendChild(off);
  for (const tier of THINKING_TIERS) {
    const opt = document.createElement('option');
    opt.value = tier;
    opt.textContent = t(`settings.thinkingEffort.${tier}`);
    sel.appendChild(opt);
  }
  sel.value = botThinkingWireToValue(initial);
  return sel;
}

/**
 * @param {{ onSaved?: (bot?: any) => void }} [opts]
 */
function openBotFormModal(opts = {}) {
  const { onSaved = undefined } = opts;
  const isMobile = document.body.classList.contains('mobile-layer');
  document.querySelector('.bot-modal-backdrop')?.remove();
  document.querySelectorAll('.mobile-subpage[data-subpage="bot-form"]').forEach((el) => el.remove());

  const modalTitleText = '新建 Bot';
  const backdrop = document.createElement('div');
  backdrop.className = 'bot-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', modalTitleText);

  const modal = document.createElement('div');
  modal.className = isMobile
    ? 'mobile-subpage-scroll bot-subpage-scroll bot-profile-ap-shell profile-card-ap-shell'
    : 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell';
  modal.dataset.profileCard = 'bot-create';

  let capsuleEl = null;
  const modalTitle = document.createElement('h3');
  modalTitle.className = 'bot-profile-modal-title';
  modalTitle.textContent = modalTitleText;
  if (!isMobile) {
    const profileHeader = document.createElement('div');
    profileHeader.className = 'bot-profile-modal-header';
    profileHeader.appendChild(createUiCloseButton({
      className: 'bot-profile-modal-close',
      ariaLabel: t('modal.cancel'),
      title: t('modal.cancel'),
      onClick: () => close(),
    }));
    profileHeader.appendChild(modalTitle);
    modal.appendChild(profileHeader);
  }

  let uploadedAvatarDataUrl = '';
  let pixelDirty = false;
  const CAMERA_BADGE_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

  const pane = document.createElement('section');
  pane.className = 'profile-hero bot-profile-hero';

  const avatarWrap = document.createElement('div');
  avatarWrap.className = 'profile-hero-avatar-wrap';
  const avatarBtn = document.createElement('button');
  avatarBtn.type = 'button';
  avatarBtn.className = 'ap-avatar-box bot-profile-avatar-box';
  avatarBtn.title = '点击上传头像';
  avatarBtn.setAttribute('aria-label', '点击上传头像');

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.hidden = true;
  avatarBtn.addEventListener('click', () => fileInput.click());
  avatarWrap.appendChild(avatarBtn);

  const heroNameRow = document.createElement('div');
  heroNameRow.className = 'profile-hero-name-row';
  const heroNameEl = document.createElement('div');
  heroNameEl.className = 'profile-hero-name bot-profile-hero-name';
  heroNameEl.textContent = modalTitleText;
  const heroPill = document.createElement('span');
  heroPill.className = 'profile-hero-pill';
  heroPill.textContent = '新建 Bot';
  heroNameRow.append(heroNameEl, heroPill);

  const heroSubEl = document.createElement('div');
  heroSubEl.className = 'profile-hero-sub';
  heroSubEl.textContent = '配置名称、人设、项目与插件';

  const heroActions = document.createElement('div');
  heroActions.className = 'profile-hero-actions';
  const changeAvatarBtn = document.createElement('button');
  changeAvatarBtn.type = 'button';
  changeAvatarBtn.className = 'profile-hero-action-btn';
  changeAvatarBtn.textContent = '上传图片';
  changeAvatarBtn.addEventListener('click', () => fileInput.click());

  const pixelToggleBtn = document.createElement('button');
  pixelToggleBtn.type = 'button';
  pixelToggleBtn.className = 'profile-hero-action-btn bot-profile-pixel-toggle';
  pixelToggleBtn.textContent = '编辑像素头像';
  pixelToggleBtn.setAttribute('aria-expanded', 'false');
  heroActions.append(changeAvatarBtn, pixelToggleBtn);

  const pixelPanel = document.createElement('div');
  pixelPanel.className = 'bot-profile-pixel-panel';
  pixelPanel.hidden = true;

  const usePixelBtn = document.createElement('button');
  usePixelBtn.type = 'button';
  usePixelBtn.className = 'bot-preset-btn bot-profile-use-pixel-btn';
  usePixelBtn.textContent = '使用像素头像';
  usePixelBtn.hidden = true;

  const pixelEditor = createBotPixelAvatarEditor({
    onChange: () => {
      pixelDirty = true;
      renderCreateAvatar();
    },
  });

  function renderCreateAvatar() {
    const ring = document.createElement('span');
    ring.className = 'bot-profile-avatar-ring';
    if (uploadedAvatarDataUrl) {
      // 草稿上传预览（尚未落盘）：同一解析器的上传图分支（dataURL 不走网络）。
      ring.appendChild(resolveBotAvatar(
        { name: '待上传头像预览', avatarUrl: uploadedAvatarDataUrl, avatar: pixelEditor.getAvatar() },
        { mode: 'static', size: 72, alt: '待上传头像预览', surface: 'bot-create-card' },
      ));
    } else {
      ring.appendChild(resolveBotAvatar({ avatar: pixelEditor.getAvatar() }, { mode: 'static', size: 72, surface: 'bot-create-card' }));
    }
    const badge = document.createElement('span');
    badge.className = 'bot-profile-avatar-badge';
    badge.setAttribute('aria-hidden', 'true');
    setHtmlTree(badge, CAMERA_BADGE_SVG);
    ring.appendChild(badge);
    avatarBtn.replaceChildren(ring);
  }
  renderCreateAvatar();

  usePixelBtn.addEventListener('click', () => {
    uploadedAvatarDataUrl = '';
    usePixelBtn.hidden = true;
    pixelEditor.refreshPreview();
    renderCreateAvatar();
  });

  pixelToggleBtn.addEventListener('click', () => {
    const nextOpen = pixelPanel.hidden;
    pixelPanel.hidden = !nextOpen;
    pixelToggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    pixelToggleBtn.textContent = nextOpen ? '收起像素头像' : '编辑像素头像';
  });

  pixelPanel.append(pixelEditor.el, usePixelBtn);
  pane.append(avatarWrap, fileInput, heroNameRow, heroSubEl, heroActions, pixelPanel);
  modal.appendChild(pane);

  const configSec = document.createElement('div');
  configSec.className = 'bot-profile-section bot-profile-config-section';

  const nameInput = document.createElement('input');
  nameInput.className = 'bot-input bot-profile-name-input profile-inline-input';
  nameInput.type = 'text';
  nameInput.placeholder = '例如：邮件小助手';
  nameInput.maxLength = 40;
  nameInput.setAttribute('aria-label', '显示名称');
  nameInput.addEventListener('input', () => {
    const next = nameInput.value.trim() || modalTitleText;
    heroNameEl.textContent = next;
    modalTitle.textContent = next;
    if (capsuleEl) setPanelTitleCapsuleText(capsuleEl, next);
  });

  const introInput = document.createElement('textarea');
  introInput.className = 'bot-input bot-textarea bot-profile-intro-input';
  introInput.rows = 3;
  introInput.placeholder = '例如：你是日程小助手，只回答日程相关问题…';
  introInput.maxLength = 300;
  introInput.setAttribute('aria-label', '人设 / 介绍');

  const summarizeIntro = (val) => {
    const clean = String(val || '').trim().replace(/\s+/g, ' ');
    return clean || '未填写';
  };

  let selectedSubagentModelRef = '';
  const subagentModelPicker = createStandSelect({
    multiple: false,
    searchable: true,
    clearable: false,
    fullWidth: false,
    cascaded: true,
    prefix: '',
    className: 'bot-profile-subagent-model-picker',
    placeholder: t('bot.subagentModelFollow'),
    emptyText: '加载模型列表中…',
    searchPlaceholder: '搜索模型…',
    ariaLabel: t('bot.subagentModel'),
    options: [{ value: '', label: t('bot.subagentModelFollow') }],
    value: '',
    onChange: (val) => {
      selectedSubagentModelRef = typeof val === 'string' ? val.trim() : '';
    },
  });

  // Bot 级思考字段（作者令 2026-12-14：「Bot 资料页只调整子智能体的模型」「主会话
  // 思考去掉」）——Bot 资料页只留子智能体思考一格；主会话思考的调节入口 =
  // 设置 → 模型配置 →「Bot 默认模型」行的思考强度格（槽位 bot-default）。
  const subagentThinkingSelect = buildBotThinkingSelect(null);

  const selectedProjects = new Set();
  const projectsPicker = createStandSelect({
    multiple: true,
    searchable: true,
    clearable: true,
    fullWidth: false,
    prefix: '',
    className: 'bot-profile-project-picker',
    placeholder: '未绑定',
    emptyText: '加载项目列表中…',
    searchPlaceholder: '搜索项目…',
    clearLabel: '清空',
    ariaLabel: '归属项目',
    value: [],
    onChange: (vals) => {
      selectedProjects.clear();
      for (const v of vals) selectedProjects.add(v);
    },
  });

  const selectedPlugins = new Set();
  const pluginsPicker = createStandSelect({
    multiple: true,
    searchable: true,
    clearable: true,
    fullWidth: false,
    prefix: '',
    className: 'bot-profile-plugin-picker',
    placeholder: '未启用',
    emptyText: '加载 Bot 型插件列表中…',
    searchPlaceholder: '搜索 Bot 型插件…',
    clearLabel: '清空',
    ariaLabel: 'Bot 型插件',
    value: [],
    onChange: (vals) => {
      selectedPlugins.clear();
      for (const v of vals) selectedPlugins.add(v);
    },
  });

  /** @type {HTMLElement} */
  let hostEl = backdrop;
  let modalFrameEl = null;
  let mobileSaveBtn = null;
  let backHandle = null;
  let cornerFabs = null;
  let activeSubPage = null;

  const openIntroSubPage = () => {
    const introCard = createProfileSectionCard('bot-profile-intro-card');
    const wrap = document.createElement('div');
    wrap.className = 'bot-profile-subpage-field';
    wrap.appendChild(introInput);
    introCard.group.appendChild(wrap);

    openProfileSubPage({
      id: 'intro',
      title: '人设 / 介绍',
      isMobile,
      subpagePrefix: 'bot-form',
      shellClass: 'bot-subpage-scroll bot-profile-ap-shell profile-card-ap-shell',
      subpageModalClass: 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell bot-profile-subpage-panel',
      modal,
      modalFrameEl,
      fabBarSelector: '.bot-profile-fab-bar',
      getActive: () => activeSubPage,
      setActive: (next) => { activeSubPage = next; },
      mountBody: (container) => {
        container.appendChild(introCard.sec);
      },
      onLeave: () => {
        const summary = summarizeIntro(introInput.value);
        introNavRow.valEl.textContent = summary;
        introNavRow.valEl.title = summary;
      },
    });
  };

  const introNavRow = createProfileNavRow({
    icon: 'file-text',
    title: '人设 / 介绍',
    value: summarizeIntro(introInput.value),
    onClick: openIntroSubPage,
    extraClass: 'bot-profile-intro-nav',
  });

  const primaryGroup = createProfileSectionCard();
  const nameRow = createProfileSettingRow({
    icon: 'type',
    title: '显示名称',
    ctrlEl: nameInput,
    extraClass: 'bot-profile-row',
  });
  const subagentRow = createProfileSettingRow({
    icon: 'cpu',
    title: t('bot.subagentModel'),
    ctrlEl: subagentModelPicker.el,
    extraClass: 'bot-profile-row',
  });
  // 思考行（作者令 2026-12-14「Bot 资料页只调整子智能体的模型」）：只留子智能体
  // 思考一格（模型行 → 思考行成对）。
  const subagentThinkingRow = createProfileSettingRow({
    icon: 'cpu',
    title: t('bot.subagentThinking'),
    ctrlEl: subagentThinkingSelect,
    extraClass: 'bot-profile-row',
  });
  const projectsRow = createProfileSettingRow({
    icon: 'folder',
    title: '归属项目',
    ctrlEl: projectsPicker.el,
    extraClass: 'bot-profile-row',
  });
  const pluginsRow = createProfileSettingRow({
    icon: 'puzzle',
    title: 'Bot 型插件',
    ctrlEl: pluginsPicker.el,
    extraClass: 'bot-profile-row',
  });
  primaryGroup.group.append(
    nameRow.frag,
    introNavRow.btn,
    subagentRow.frag,
    subagentThinkingRow.frag,
    projectsRow.frag,
    pluginsRow.frag
  );
  configSec.appendChild(primaryGroup.sec);
  modal.appendChild(configSec);

  void fetchAvailableModels().then((models) => {
    const subOpts = [{ value: '', label: t('bot.subagentModelFollow') }];
    const seen = new Set(['']);
    for (const m of models) {
      if (!m || !m.ref || seen.has(m.ref)) continue;
      seen.add(m.ref);
      const group = m.provider || (m.ref.includes('/') ? m.ref.split('/')[0] : '');
      const shortName = m.ref.includes('/') ? m.ref.split('/').slice(1).join('/') : m.ref;
      subOpts.push({
        value: m.ref,
        label: m.label || shortName,
        desc: m.description || (m.label ? shortName : ''),
        group,
      });
    }
    subagentModelPicker.setOptions(subOpts);
    subagentModelPicker.setValue(selectedSubagentModelRef);
  });

  void fetchAvailableProjects().then((projects) => {
    const listToRender = [];
    const seen = new Set();
    for (const p of projects) {
      const pname = p && (p.name || p.id);
      if (!pname || seen.has(pname)) continue;
      seen.add(pname);
      listToRender.push({ value: pname, label: pname, desc: p.workspace || '' });
    }
    projectsPicker.setOptions(listToRender);
    if (!listToRender.length) {
      projectsPicker.setDisabled(true);
      const valEl = projectsPicker.trigger.querySelector('.stand-select-val');
      if (valEl) valEl.textContent = '暂无已挂载项目';
    }
  });

  void fetchAvailablePlugins().then((plugins) => {
    const listToRender = [];
    const seen = new Set();
    for (const p of plugins) {
      const pname = p && p.name;
      if (!pname || p.type !== 'bot' || seen.has(pname)) continue;
      seen.add(pname);
      listToRender.push({
        value: pname,
        label: pname,
        desc: p.description || '',
      });
    }
    pluginsPicker.setOptions(listToRender);
    if (!listToRender.length) {
      pluginsPicker.setDisabled(true);
      const valEl = pluginsPicker.trigger.querySelector('.stand-select-val');
      if (valEl) valEl.textContent = '暂无可用 Bot 型插件';
    }
  });

  const errEl = document.createElement('div');
  errEl.className = 'bot-modal-error';
  modal.appendChild(errEl);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      uploadedAvatarDataUrl = await cropSquareAvatarDataUrl(file);
      errEl.textContent = '';
      usePixelBtn.hidden = false;
      renderCreateAvatar();
    } catch (e) {
      errEl.textContent = e?.message || '读取图片失败';
    }
  });

  const close = () => {
    activeSubPage?.close();
    activeSubPage = null;
    backHandle?.release?.();
    cornerFabs?.destroy();
    cornerFabs = null;
    subagentModelPicker.destroy();
    projectsPicker.destroy();
    pluginsPicker.destroy();
    hostEl.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      // 同 :2453 资料页面：backSwipe 已消费的 Esc 在此静立（表单弹窗同批守卫）。
      if (e.defaultPrevented) return;
      if (activeSubPage) {
        activeSubPage.close();
        return;
      }
      close();
    }
  };
  document.addEventListener('keydown', onKey);

  // 底部药丸栏旧叉退役（作者令 2026-12-14 ×去冗余，与 openBotProfileModal 同款）：
  // 关闭单源 = 左上角 ×；创建卡药丸栏只剩「创建」一钮。
  const submitBtn = createUiButton({
    icon: 'check',
    label: '创建 Bot',
    title: '创建 Bot',
    variant: 'primary',
    iconOnly: true,
    className: 'bot-profile-save-btn',
  });

  const handleSubmit = async () => {
    const name = nameInput.value.trim();
    if (!name) {
      errEl.textContent = '请输入 Bot 名称';
      nameInput.focus();
      return;
    }
    errEl.textContent = '';
    submitBtn.disabled = true;
    if (mobileSaveBtn) mobileSaveBtn.disabled = true;
    try {
      const avatarDataUrl = uploadedAvatarDataUrl || (pixelDirty ? pixelEditor.exportPngDataUrl() : pixelEditor.exportPngDataUrl());
      const saved = await createBot({
        name,
        avatar: pixelEditor.getAvatar(),
        avatarDataUrl,
        intro: introInput.value.trim(),
        projectIds: Array.from(selectedProjects),
        plugins: Array.from(selectedPlugins),
        subagentModelRef: selectedSubagentModelRef || null,
        // 子智能体思考：'' → null（跟随默认）。主会话思考在 Bot 资料页不再提供入口
        // （作者令 2026-12-14），新建不带该键 → 引擎按槽位/全局解析。
        subagentThinking: botThinkingValueToWire(subagentThinkingSelect.value),
      });
      // 双写退役（task#4833 第二阶段顺手清）：createBot 的 POST 体本已带 subagentModelRef，
      // 事后那次 updateBot 只是给「旧服务端不吃该键」留的兜底——同一份数据写两遍，删。
      close();
      syncUpdatedBotCache(saved);
      if (typeof onSaved === 'function') onSaved(saved);
    } catch (e) {
      errEl.textContent = e?.message || '创建失败，请重试';
      submitBtn.disabled = false;
      if (mobileSaveBtn) mobileSaveBtn.disabled = false;
    }
  };

  if (isMobile) {
    const subpage = document.createElement('section');
    subpage.className = 'mobile-subpage bot-mobile-subpage';
    subpage.dataset.subpage = 'bot-form';
    subpage.setAttribute('role', 'dialog');
    subpage.setAttribute('aria-modal', 'true');
    subpage.setAttribute('aria-label', modalTitleText);
    hostEl = subpage;
    const header = buildPanelPageHeader({ label: modalTitleText, onBack: close });
    capsuleEl = header.querySelector('.mobile-panel-capsule');
    subpage.append(header, modal);
    cornerFabs = mountCornerFabs(subpage, {
      tr: [{
        id: 'bot-form-save-fab',
        icon: 'check',
        label: '创建 Bot',
        className: 'ui-pill-btn-primary',
        onClick: handleSubmit,
      }],
    });
    mobileSaveBtn = subpage.querySelector('#bot-form-save-fab');
    document.body.appendChild(subpage);
  } else {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    submitBtn.addEventListener('click', handleSubmit);
    const actionsBar = document.createElement('div');
    actionsBar.className = 'ui-panel-fab-bar bot-profile-fab-bar';
    actionsBar.appendChild(createUiPillGroup([submitBtn], { ariaLabel: '创建 Bot 操作' }));
    const modalFrame = document.createElement('div');
    modalFrame.className = 'bot-profile-modal-frame';
    modalFrameEl = modalFrame;
    modalFrame.append(modal, actionsBar);
    backdrop.appendChild(modalFrame);
    document.body.appendChild(backdrop);
  }
  backHandle = registerOverlayBack('bot-form', close, hostEl);
  nameInput.focus();
}

/**
 * 打开新建常驻 Bot 弹窗。
 * @param {{ onCreated?: (bot?: any) => void }} [opts]
 * @returns {void}
 */
export function openCreateBotModal(opts = {}) {
  openBotFormModal({ onSaved: opts.onCreated });
}

/** Crop an image File to 256x256 square dataUrl (matching agentProfile.js). */
export async function cropSquareAvatarDataUrl(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解析图片'));
    el.src = dataUrl;
  });
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
  const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.88);
}

/**
 * #5465 H1「落地柔影」：Bot 资料卡头部头像环的宠物标记。
 * 判据与 js/botAvatar.js 同一条（GET /api/bots/:id 的 pet 过 normalizePet 且能解析
 * idle）。有形象 ⇒ 给环加 `bot-profile-avatar-ring--pet`（无边框 + 落地柔影）；环内
 * 此刻的最终头像节点可能是静态形象 img（static.png 可取）也可能是精灵表 idle 首帧
 * span（旧 Bot 无 static.png，2026-12-21 统一口径修复后的正当形态）——img 在场才需要
 * 清 inline 圆角/cover（span 本就无圆角）；不再要求环内必有 img（旧早退判据把「无
 * 上传图的宠物 Bot」的环标记漏掉了）。无形象 / 网络失败一律不动（保持原圆框）。
 * 调用时机 = 解析器 onSettled 落定回调（botAvatar.js），天然不与就地替换竞态。
 * @param {HTMLElement} ring
 * @param {any} bot
 */
function markPetProfileRing(ring, bot) {
  const rawId = bot && bot.id;
  if (typeof rawId !== 'string' && typeof rawId !== 'number') return;
  const id = String(rawId).trim();
  if (!id) return;
  const ver = Number(bot.updatedAt) || 0;
  fetchBotPet(id, ver > 0 ? { version: ver } : undefined)
    .then((entry) => {
      if (!entry || !entry.pet) return;
      if (!resolvePetAction(entry.pet, 'idle')) return;
      if (!ring.isConnected) return;
      ring.classList.add('bot-profile-avatar-ring--pet');
      const img = ring.querySelector('img');
      if (img && img.isConnected) {
        img.style.borderRadius = '0';
        img.style.objectFit = 'contain';
      }
    })
    .catch(() => {});
}

/**
 * 资料卡形象来源提示（2026-12-21 报障修复）：Bot 启用动态头像后**全站统一展示动态
 * 头像**，「更换头像 / 编辑像素头像」两按钮设置的是**未启用动态头像时**的形象（上传
 * 图 / 像素标识，同一兜底形象的两个编辑入口）。有形象 ⇒ 显示提示行；无形象 / 未定 ⇒
 * 隐藏。声明经 fetchBotPet（单飞缓存，零额外请求），与 markPetProfileRing 同批落定。
 * @param {HTMLElement} hintEl
 * @param {any} bot
 */
function paintPetSourceHint(hintEl, bot) {
  if (!hintEl) return;
  const rawId = bot && bot.id;
  if (typeof rawId !== 'string' && typeof rawId !== 'number') { hintEl.hidden = true; return; }
  const id = String(rawId).trim();
  if (!id) { hintEl.hidden = true; return; }
  const ver = Number(bot.updatedAt) || 0;
  fetchBotPet(id, ver > 0 ? { version: ver } : undefined)
    .then((entry) => {
      const hasPet = !!(entry && entry.pet && resolvePetAction(entry.pet, 'idle'));
      hintEl.hidden = !hasPet;
      if (hasPet) {
        hintEl.textContent = '已启用动态头像：全站各处统一展示动态头像；「更换头像 / 编辑像素头像」设置的是未启用动态头像时的形象。';
      }
    })
    .catch(() => {});
}

/**
 * Bot 资料页「创建动态头像」temp 会话入口（作者令 2026-12-21；bound-temp-session
 * standard §2/§3 type:"bot"）：该 Bot 已有绑定临时会话 ⇒ 直接进入；没有 ⇒ 创建
 * 「设计 · <Bot 名>」（BoundTarget.nameVerb 对 bot 类即「设计」）并预填首条草稿——
 * 目标 Bot 明确写进首条消息（pet-creator SKILL 铁律 2「目标 Bot 不许猜」），意图 =
 * 按 pet-creator 第 0–5 步做完动态头像并写回。会话带 boundTarget，主会话列表不显示
 * （messages.js isTempSessionListVisible 对 boundTarget 一律过滤）。
 * @param {any} bot
 * @param {() => void} [closeProfile] 进聊天前收起 Bot 资料面板
 */
function openBotAvatarDesignSession(bot, closeProfile) {
  const rawId = bot && (bot.id ?? '');
  if (rawId === '' || rawId == null) return;
  const botIdStr = String(rawId);
  const botName = String(bot.name || 'Bot');
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  const existing = sessions
    .filter((s) => s && s.sessionKind === 'temp' && s.boundTarget && s.boundTarget.type === 'bot' &&
      String(s.boundTarget.ref) === botIdStr && !s.deletedAt)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0] || null;
  if (typeof closeProfile === 'function') closeProfile();
  if (existing) {
    openSessionInMainWindow(existing);
    return;
  }
  void createTempSession({
    name: `设计 · ${botName}`,
    sessionKind: 'temp',
    boundTarget: {
      type: 'bot',
      ref: botIdStr,
      device: null,
      name: botName,
      anchor: { field: 'pet' },
      params: { botTask: 'pet-design' },
    },
    initialDraft:
      `给这个 Bot 做一套动态头像（会动的形象）。目标 Bot：${botName}（id：${botIdStr}）。` +
      `请先读 pet-creator 技能说明（~/.stand/plugins/pet-creator/skills/pet-creator/SKILL.md；` +
      `找不到插件根时按该技能第 0 步的候选人目录找），按它的第 0–5 步走完：` +
      `环境自检 → 定形象 → 生图 → 拼表过闸 → 预览 → 用 pet_apply.py 写回这个 Bot。`,
  }).catch((err) => {
    console.warn('[botMode] open avatar design temp session failed:', err);
  });
}

/** Unified Bot Profile Sheet: Avatar (crop/upload) + Name + per-bot Soul.md & Memory.md. */
export function openBotProfileModal(bot) {
  if (!bot) return;
  const isMobile = document.body.classList.contains('mobile-layer');
  document.querySelector('.bot-modal-backdrop')?.remove();
  document.querySelectorAll('.mobile-subpage[data-subpage="bot-profile"]').forEach((el) => el.remove());
  const freshBot = (bot.id && cachedBots.find((b) => b && b.id === bot.id)) || bot;
  let currentBot = { ...freshBot };

  const backdrop = document.createElement('div');
  backdrop.className = 'bot-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', `${currentBot.name || 'Bot'} 资料`);

  const modal = document.createElement('div');
  modal.className = isMobile
    ? 'mobile-subpage-scroll bot-subpage-scroll bot-profile-ap-shell profile-card-ap-shell'
    : 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell';
  modal.dataset.profileCard = 'bot-profile';

  // 悬浮钮安全区（nf4800 追加批）：桌面玻璃卡壳（.bot-profile-modal）固定不滚，
  // 内容收进 .bot-profile-modal-scroll 滚动域——卡壳底部按悬浮钮槽位同一对令牌
  // （--fab-corner-bottom + --fab-size）预留安全带，✓ 悬浮钮任何滚动位都压不到
  // 内容（panel-spec.md §3.2.3 零遮挡；结构同 ui-kit.css .ui-panel-body 槽位）。
  // 手机层走 .bot-subpage-scroll 既有结构，不受影响。
  let modalBody = modal;
  if (!isMobile) {
    const modalScroll = document.createElement('div');
    modalScroll.className = 'bot-profile-modal-scroll';
    modal.appendChild(modalScroll);
    modalBody = modalScroll;
  }

  let capsuleEl = null;
  const modalTitle = document.createElement('h3');
  modalTitle.className = 'bot-profile-modal-title';
  modalTitle.textContent = currentBot.name || 'Bot';
  if (!isMobile) {
    const profileHeader = document.createElement('div');
    profileHeader.className = 'bot-profile-modal-header';
    profileHeader.appendChild(createUiCloseButton({
      className: 'bot-profile-modal-close',
      ariaLabel: t('modal.close'),
      title: t('modal.close'),
      onClick: () => close(),
    }));
    profileHeader.appendChild(modalTitle);
    modalBody.appendChild(profileHeader);
  }

  const createBotSectionCard = createProfileSectionCard;
  const createBotSettingRow = (opts) => createProfileSettingRow({
    ...opts,
    extraClass: `bot-profile-row${opts?.extraClass ? ` ${opts.extraClass}` : ''}`,
  });
  const createBotNavRow = (opts) => createProfileNavRow({
    ...opts,
    extraClass: `bot-profile-nav${opts?.extraClass ? ` ${opts.extraClass}` : ''}`,
  });

  const pane = document.createElement('section');
  pane.className = 'profile-hero bot-profile-hero';

  const CAMERA_BADGE_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

  const avatarWrap = document.createElement('div');
  avatarWrap.className = 'profile-hero-avatar-wrap';
  const avatarBtn = document.createElement('button');
  avatarBtn.type = 'button';
  avatarBtn.className = 'ap-avatar-box bot-profile-avatar-box';
  avatarBtn.title = '点击更换头像';
  avatarBtn.setAttribute('aria-label', '点击更换头像');
  // 形象来源提示行（2026-12-21 报障修复）：Bot 启用动态头像时说明「更换头像 /
  // 编辑像素头像」两按钮与动态头像的关系（它们设置的是未启用动态头像时的形象）。
  const avatarSourceHint = document.createElement('div');
  avatarSourceHint.className = 'set-row-hint bot-profile-avatar-source-hint';
  avatarSourceHint.hidden = true;

  const renderAvatar = () => {
    const ring = document.createElement('span');
    ring.className = 'bot-profile-avatar-ring';
    ring.appendChild(resolveBotAvatar(currentBot, {
      mode: 'static',
      size: 72,
      surface: 'bot-profile-card',
      // 升级落定后再补环样式 / 形象提示：拿到的是最终节点（静态形象 img 或旧 Bot 的
      // 精灵表 idle 首帧 span），与解析器的就地替换零竞态（2026-12-21 报障修复：
      // 资料卡与全站同源同图，绝不再为 <img> 契约回落上传图）。
      onSettled: () => {
        markPetProfileRing(ring, currentBot);
        paintPetSourceHint(avatarSourceHint, currentBot);
      },
    }));
    const badge = document.createElement('span');
    badge.className = 'bot-profile-avatar-badge';
    badge.setAttribute('aria-hidden', 'true');
    setHtmlTree(badge, CAMERA_BADGE_SVG);
    ring.appendChild(badge);
    avatarBtn.replaceChildren(ring);
  };
  renderAvatar();
  avatarWrap.appendChild(avatarBtn);

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.hidden = true;
  avatarBtn.addEventListener('click', () => fileInput.click());

  const heroNameRow = document.createElement('div');
  heroNameRow.className = 'profile-hero-name-row';
  const heroNameEl = document.createElement('div');
  heroNameEl.className = 'profile-hero-name bot-profile-hero-name';
  heroNameEl.textContent = currentBot.name || 'Bot';
  const heroPill = document.createElement('span');
  heroPill.className = 'profile-hero-pill';
  heroPill.textContent = currentBot.isDefault ? '默认 Bot' : 'Bot';
  heroNameRow.append(heroNameEl, heroPill);

  const heroSubEl = document.createElement('div');
  heroSubEl.className = 'profile-hero-sub';
  heroSubEl.textContent = currentBot.isDefault ? '默认智能体 · 空闲' : '自定义智能体 · 空闲';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'bot-input bot-profile-name-input profile-inline-input';
  nameInput.maxLength = 40;
  nameInput.value = currentBot.name || '';
  nameInput.placeholder = 'Bot 名称';
  nameInput.setAttribute('aria-label', 'Bot 名称');
  nameInput.addEventListener('input', () => {
    const next = nameInput.value.trim() || 'Bot';
    modalTitle.textContent = next;
    heroNameEl.textContent = next;
    if (capsuleEl) setPanelTitleCapsuleText(capsuleEl, next);
  });

  let pixelDirty = false;
  let clearUploadedAvatar = false;
  const heroActions = document.createElement('div');
  heroActions.className = 'profile-hero-actions';
  const changeAvatarBtn = document.createElement('button');
  changeAvatarBtn.type = 'button';
  changeAvatarBtn.className = 'profile-hero-action-btn';
  changeAvatarBtn.textContent = '更换头像';
  changeAvatarBtn.addEventListener('click', () => fileInput.click());

  const pixelToggleBtn = document.createElement('button');
  pixelToggleBtn.type = 'button';
  pixelToggleBtn.className = 'profile-hero-action-btn bot-profile-pixel-toggle';
  pixelToggleBtn.textContent = '编辑像素头像';
  pixelToggleBtn.setAttribute('aria-expanded', 'false');
  // 创建动态头像（作者令 2026-12-21；10:51 澄清「不是要文字说明，而是创建入口」）：
  // 资料卡上的**一等按钮**（主强调 is-primary + 行首位），一键起/进绑定该 Bot 的
  // 宠物 temp 会话专做动态头像（boundTarget type:"bot" + pet-creator 意图草稿；见
  // openBotAvatarDesignSession）——已有绑定会话复用进入，没有即新建；与是否已有
  // 动态头像无关，恒可见可点。桌面/手机同一 pane 渲染，两端同钮。
  // （train 侧 #5691 的 avatarSourceHint 纯文字提示行与本令相抵，合入时按作者澄清
  // 丢弃文字行、保留本按钮——见 tmp 证据 verification-and-facts §⑦。）
  const avatarTempBtn = document.createElement('button');
  avatarTempBtn.type = 'button';
  avatarTempBtn.className = 'profile-hero-action-btn is-primary bot-profile-avatar-temp-btn';
  avatarTempBtn.textContent = '创建动态头像';
  avatarTempBtn.addEventListener('click', () => openBotAvatarDesignSession(currentBot, close));
  heroActions.append(avatarTempBtn, changeAvatarBtn, pixelToggleBtn);

  const pixelPanel = document.createElement('div');
  pixelPanel.className = 'bot-profile-pixel-panel';
  pixelPanel.hidden = true;

  const usePixelBtn = document.createElement('button');
  usePixelBtn.type = 'button';
  usePixelBtn.className = 'bot-preset-btn bot-profile-use-pixel-btn';
  usePixelBtn.textContent = '使用像素头像';
  usePixelBtn.hidden = !(typeof currentBot.avatarUrl === 'string' && currentBot.avatarUrl.trim());

  const pixelEditor = createBotPixelAvatarEditor({
    initialAvatar: currentBot.avatar || null,
    getPreviewBot: () => (clearUploadedAvatar ? { ...currentBot, avatarUrl: '' } : currentBot),
    onChange: (nextAvatar) => {
      pixelDirty = true;
      currentBot = { ...currentBot, avatar: nextAvatar };
      if (!currentBot.avatarUrl || clearUploadedAvatar) renderAvatar();
    },
  });

  usePixelBtn.addEventListener('click', () => {
    clearUploadedAvatar = true;
    pixelDirty = true;
    currentBot = { ...currentBot, avatarUrl: '', avatar: pixelEditor.getAvatar() };
    usePixelBtn.hidden = true;
    pixelEditor.refreshPreview();
    renderAvatar();
  });

  pixelToggleBtn.addEventListener('click', () => {
    const nextOpen = pixelPanel.hidden;
    pixelPanel.hidden = !nextOpen;
    pixelToggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    pixelToggleBtn.textContent = nextOpen ? '收起像素头像' : '编辑像素头像';
  });

  pixelPanel.append(pixelEditor.el, usePixelBtn);
  pane.append(avatarWrap, fileInput, heroNameRow, heroSubEl, heroActions, avatarSourceHint, pixelPanel);
  modalBody.appendChild(pane);

  // Settings-style grouped config cards
  const configSec = document.createElement('div');
  configSec.className = 'bot-profile-section bot-profile-config-section';

  const introInput = document.createElement('textarea');
  introInput.className = 'bot-input bot-textarea bot-profile-intro-input';
  introInput.rows = 3;
  introInput.placeholder = '例如：你是日程小助手，只回答日程相关问题…';
  introInput.maxLength = 300;
  introInput.setAttribute('aria-label', '人设 / 介绍');
  if (currentBot.intro) introInput.value = currentBot.intro;

  let selectedSubagentModelRef = currentBot.subagentModelRef ? String(currentBot.subagentModelRef).trim() : '';
  // 生效范围（作者令 2026-12-14 第二阶段）：下拉一改就问「仅新派发 / 同时切换在跑任务」，
  // 答案只在本面暂存（行下灰字读数），随整页 ✓ 保存上送 subagentModelScope；改回原值 ⇒
  // 读数消失、不上送（等同没动过）。originalSubagentModelRef = 该 Bot 的存量值（profile
  // 重读时同步刷新），用于判「改回原值」。
  let originalSubagentModelRef = selectedSubagentModelRef;
  let subagentModelScope = '';
  const subagentScopeNote = document.createElement('div');
  subagentScopeNote.className = 'set-row-hint bot-profile-subagent-scope';
  subagentScopeNote.hidden = true;
  const paintScope = () => {
    if (!subagentModelScope) {
      subagentScopeNote.hidden = true;
      subagentScopeNote.textContent = '';
      return;
    }
    subagentScopeNote.hidden = false;
    subagentScopeNote.textContent = t('bot.subagentScopeReadout', {
      scope: subagentModelScope === 'new-only'
        ? t('bot.subagentScopeNewOnly')
        : t('bot.subagentScopeWithRunning'),
    });
  };
  const applyScope = (scope) => {
    subagentModelScope = scope === 'new-only' ? 'new-only' : 'with-running';
    paintScope();
  };
  const subagentModelPicker = createStandSelect({
    multiple: false,
    searchable: true,
    clearable: false,
    fullWidth: false,
    cascaded: true,
    prefix: '',
    className: 'bot-profile-subagent-model-picker',
    placeholder: t('bot.subagentModelFollow'),
    emptyText: '加载模型列表中…',
    searchPlaceholder: '搜索模型…',
    ariaLabel: t('bot.subagentModel'),
    options: [
      { value: '', label: t('bot.subagentModelFollow') },
      ...(selectedSubagentModelRef ? [{ value: selectedSubagentModelRef, label: selectedSubagentModelRef, group: selectedSubagentModelRef.includes('/') ? selectedSubagentModelRef.split('/')[0] : '' }] : []),
    ],
    value: selectedSubagentModelRef,
    onChange: (val) => {
      const next = typeof val === 'string' ? val.trim() : '';
      const prev = selectedSubagentModelRef;
      if (next === prev) return;
      const revert = () => { subagentModelPicker.setValue(prev); };
      if (next === originalSubagentModelRef) {
        // 改回存量值 ⇒ 无待生效改动（读数行隐藏、不上送 scope）。
        selectedSubagentModelRef = next;
        subagentModelScope = '';
        paintScope();
        return;
      }
      // 两档询问卡（词面沿用 model.switch*）：确认 = 仅新派发，第三钮 = 同时切换在跑任务，
      // 保留键 = 取消。卡上不显示在跑任务数量（作者令）——数量只留在后端响应里。
      if (!canShowConfirm()) { revert(); return; }
      let opened = false;
      try {
        opened = showConfirm(
          t('model.switchConfirmTitle'),
          t('model.switchConfirmMessage', {
            role: t('bot.subagentModel'),
            model: next || t('bot.subagentModelFollow'),
          }),
          () => {
            selectedSubagentModelRef = next;
            applyScope('new-only');
          },
          {
            tone: 'neutral',
            confirmLabel: t('model.switchNewOnly'),
            keepLabel: t('model.switchCancel'),
            alt: {
              label: t('model.switchAlsoRunning'),
              onAlt: () => {
                selectedSubagentModelRef = next;
                applyScope('with-running');
              },
            },
            focus: 'keep',
            failClosed: true,
            onDismiss: revert,
          }
        );
      } catch {
        opened = false;
      }
      if (!opened) revert();
    },
  });

  // Bot 级思考字段（作者令 2026-12-14：「Bot 资料页只调整子智能体的模型」「主会话
  // 思考去掉」）——编辑资料卡只播种子智能体思考；主会话思考入口 = 设置 → 模型配置
  // →「Bot 默认模型」行的思考强度格（槽位 bot-default）。
  const subagentThinkingSelect = buildBotThinkingSelect(currentBot.subagentThinking);

  // ── #5146 默认执行器：下拉（只列本机已装执行器；空 = 跟随全局默认 executor.default）──
  // 数据源 GET /api/executors?installed=1（后端按注册表动态探测；qoder 等新执行器
  // 自动出现，前端零硬编码）。每项带原生 logo，按 id 走 executorIcon 单点映射。
  // 当前值不可用 ⇒ 保留并标灰 + 行下给出「需要安装」指引（不伪造安装动作）。
  let loadedExecutors = [];
  let executorLoadFailed = false;
  let selectedExecutor = currentBot.defaultExecutor ? String(currentBot.defaultExecutor).trim() : '';
  let originalExecutor = selectedExecutor;
  const executorHint = document.createElement('div');
  executorHint.className = 'set-row-hint bot-profile-executor-hint';
  executorHint.hidden = true;

  const executorPicker = createStandSelect({
    multiple: false,
    searchable: false,
    clearable: false,
    fullWidth: false,
    prefix: '',
    className: 'bot-profile-executor-picker',
    placeholder: t('bot.defaultExecutorFollow'),
    emptyText: t('bot.defaultExecutorLoading'),
    ariaLabel: t('bot.defaultExecutor'),
    options: [{ value: '', label: t('bot.defaultExecutorFollow'), desc: t('bot.defaultExecutorFollowDesc') }],
    value: selectedExecutor,
    onChange: (val) => {
      selectedExecutor = typeof val === 'string' ? val.trim() : '';
      renderExecutorOptions();
    },
  });

  const renderExecutorOptions = () => {
    const options = [{ value: '', label: t('bot.defaultExecutorFollow'), desc: t('bot.defaultExecutorFollowDesc') }];
    const installedIds = new Set();
    for (const ex of loadedExecutors) {
      const id = ex && typeof ex.id === 'string' ? ex.id.trim() : '';
      if (!id || installedIds.has(id)) continue;
      installedIds.add(id);
      options.push({
        value: id,
        label: ex.name || ex.displayName || id,
        desc: ex.version
          ? t('bot.defaultExecutorVersion', { version: String(ex.version) })
          : (ex.description || ''),
        icon: executorIcon(ex.logo || id, 16),
      });
    }
    const unavailable = !!selectedExecutor && !installedIds.has(selectedExecutor);
    if (unavailable) {
      options.push({
        value: selectedExecutor,
        label: selectedExecutor,
        desc: t('bot.defaultExecutorUnavailableOption'),
        icon: executorIcon(selectedExecutor, 16),
        disabled: true,
      });
    }
    executorPicker.setOptions(options);
    executorPicker.setValue(selectedExecutor);
    const hasExternal = loadedExecutors.some((ex) => ex && ex.external === true);
    if (unavailable) {
      executorHint.textContent = t('bot.defaultExecutorUnavailableHint', { id: selectedExecutor });
      executorHint.hidden = false;
    } else if (executorLoadFailed) {
      executorHint.textContent = t('bot.defaultExecutorProbeFailed');
      executorHint.hidden = false;
    } else if (!loadedExecutors.length) {
      executorHint.textContent = t('bot.defaultExecutorNoneInstalled');
      executorHint.hidden = false;
    } else if (!hasExternal) {
      executorHint.textContent = t('bot.defaultExecutorNoExternalHint');
      executorHint.hidden = false;
    } else {
      executorHint.textContent = '';
      executorHint.hidden = true;
    }
  };
  renderExecutorOptions();

  const selectedProjects = new Set(Array.isArray(currentBot.projectIds) ? currentBot.projectIds : []);
  const projectsPicker = createStandSelect({
    multiple: true,
    searchable: true,
    clearable: true,
    fullWidth: false,
    prefix: '',
    className: 'bot-profile-project-picker',
    placeholder: '未绑定',
    emptyText: '加载项目列表中…',
    searchPlaceholder: '搜索项目…',
    clearLabel: '清空',
    ariaLabel: '归属项目',
    value: Array.from(selectedProjects),
    onChange: (vals) => {
      selectedProjects.clear();
      for (const v of vals) selectedProjects.add(v);
    },
  });

  const selectedPlugins = new Set(Array.isArray(currentBot.plugins) ? currentBot.plugins : []);
  const pluginsPicker = createStandSelect({
    multiple: true,
    searchable: true,
    clearable: true,
    fullWidth: false,
    prefix: '',
    className: 'bot-profile-plugin-picker',
    placeholder: '未启用',
    emptyText: '加载 Bot 型插件列表中…',
    searchPlaceholder: '搜索 Bot 型插件…',
    clearLabel: '清空',
    ariaLabel: 'Bot 型插件',
    value: Array.from(selectedPlugins),
    onChange: (vals) => {
      selectedPlugins.clear();
      for (const v of vals) selectedPlugins.add(v);
    },
  });

  const botSessKey = convItemKey('sess', currentBot.sessionId || `bot-sess-${currentBot.id}`);
  const pinLabel = document.createElement('span');
  pinLabel.className = 'pf-switch-label';
  pinLabel.id = 'bot-profile-pin-label';
  pinLabel.textContent = t('profile.pinLabel') || '置顶聊天';
  const pinHolder = document.createElement('span');
  pinHolder.className = 'pf-switch-ctl';
  const pinBtn = createToggle({
    on: isConvPinnedLocal(botSessKey),
    label: pinLabel.textContent,
  });
  pinBtn.dataset.pfToggle = 'pinned';
  pinBtn.dataset.botToggle = 'pinned';
  pinBtn.setAttribute('aria-labelledby', pinLabel.id);
  pinBtn.addEventListener('click', async () => {
    const next = !pinBtn.classList.contains('on');
    setToggleState(pinBtn, next);
    setToggleBusy(pinBtn, true);
    try {
      setConvPinnedLocal(botSessKey, next);
      window.dispatchEvent(new CustomEvent(EVENTS.FM_CONV_PINNED_CHANGED, {
        detail: { key: botSessKey, sessionId: currentBot.sessionId || `bot-sess-${currentBot.id}`, pinned: next },
      }));
      await setConversationPinned(botSessKey, next);
    } catch {
      // Keep local pin state if offline; backend sync best-effort
    } finally {
      setToggleBusy(pinBtn, false);
    }
  });
  const onBotPinSync = (ev) => {
    if (!pinBtn.isConnected) {
      window.removeEventListener('fm-conv-pinned-changed', onBotPinSync);
      return;
    }
    const d = ev && ev.detail;
    if (d && d.key === botSessKey) {
      setToggleState(pinBtn, !!d.pinned);
    }
  };
  window.addEventListener('fm-conv-pinned-changed', onBotPinSync);
  pinHolder.appendChild(pinBtn);

  const summarizeIntro = (val) => {
    const clean = String(val || '').trim().replace(/\s+/g, ' ');
    return clean || '未填写';
  };
  const summarizeSoul = (val) => (String(val || '').trim() ? '已配置' : '未配置');
  const summarizeMemory = (val) => (String(val || '').trim() ? '已配置' : '未配置');

  let openIntroSubPage = () => {};
  let openSoulSubPage = () => {};
  let openMemorySubPage = () => {};
  let openFeishuSubPage = () => {};

  const introNavRow = createBotNavRow({
    icon: 'file-text',
    title: '人设 / 介绍',
    value: summarizeIntro(introInput.value),
    onClick: () => openIntroSubPage(),
    extraClass: 'bot-profile-intro-nav',
  });
  const soulNavRow = createBotNavRow({
    icon: 'book-open',
    title: 'Soul.md',
    value: '加载中…',
    onClick: () => openSoulSubPage(),
    extraClass: 'bot-profile-soul-nav',
  });
  // Memory.md（作者令 2026-12-21「memory 是和 soul 一样每个 bot 独立…放 bot 资料页」）：
  // 该 Bot 独立的 Memory.md（bots/<botId>/Memory.md，M1a 起 per-bot），与 Soul.md 同一
  // 资料卡模式（导航行 + 子页 + 整页 ✓ 保存走 profile REST 的 memory 腿）。
  const memoryNavRow = createBotNavRow({
    icon: 'brain',
    title: 'Memory.md',
    value: '加载中…',
    onClick: () => openMemorySubPage(),
    extraClass: 'bot-profile-memory-nav',
  });

  const primaryGroup = createBotSectionCard();
  const nameRow = createBotSettingRow({
    icon: 'type',
    title: '显示名称',
    ctrlEl: nameInput,
  });
  const subagentRow = createBotSettingRow({
    icon: 'cpu',
    title: t('bot.subagentModel'),
    hint: '此 Bot 派发后台任务时使用的模型',
    ctrlEl: subagentModelPicker.el,
  });
  // 生效范围读数（「已选：…（保存后生效）」）挂在模型行 hint 之下，未选择时 hidden。
  subagentRow.frag.appendChild(subagentScopeNote);
  // 思考行（作者令 2026-12-14「Bot 资料页只调整子智能体的模型」）：只留子智能体
  // 思考一格（模型行 → 思考行成对；说明行 hint 小字保持既有口径）。
  const subagentThinkingRow = createBotSettingRow({
    icon: 'cpu',
    title: t('bot.subagentThinking'),
    ctrlEl: subagentThinkingSelect,
  });
  const executorRow = createBotSettingRow({
    icon: 'terminal',
    title: t('bot.defaultExecutor'),
    ctrlEl: executorPicker.el,
    extraClass: 'bot-profile-executor-row',
  });
  // 不可用 / 未安装提示态（行下灰字安装指引，无伪造动作钮）。
  executorRow.frag.appendChild(executorHint);
  const projectsRow = createBotSettingRow({
    icon: 'folder',
    title: '归属项目',
    ctrlEl: projectsPicker.el,
  });
  const pluginsRow = createBotSettingRow({
    icon: 'puzzle',
    title: 'Bot 型插件',
    ctrlEl: pluginsPicker.el,
  });
  primaryGroup.group.append(
    nameRow.frag,
    introNavRow.btn,
    soulNavRow.btn,
    memoryNavRow.btn,
    subagentRow.frag,
    subagentThinkingRow.frag,
    executorRow.frag,
    projectsRow.frag,
    pluginsRow.frag
  );

  const sessionGroup = createBotSectionCard();
  const pinRowObj = createBotSettingRow({
    icon: 'pin',
    title: pinLabel.textContent,
    ctrlEl: pinHolder,
    extraClass: 'pf-switch bot-profile-pin-row',
  });
  pinRowObj.row.dataset.pfSwitch = 'pinned';
  pinRowObj.labelEl.id = pinLabel.id;
  sessionGroup.group.append(pinRowObj.frag);

  /** @type {{ btn: HTMLButtonElement, valEl: HTMLSpanElement } | null} */
  let feishuNavRow = null;
  if (currentBot.id) {
    feishuNavRow = createBotNavRow({
      icon: 'send',
      title: '飞书绑定',
      value: '加载中…',
      onClick: () => openFeishuSubPage(),
      extraClass: 'bot-profile-feishu-nav',
    });
    sessionGroup.group.appendChild(feishuNavRow.btn);
  }

  configSec.append(primaryGroup.sec, sessionGroup.sec);
  modalBody.appendChild(configSec);

  /** @type {(() => void) | null} */
  let cleanupFeishuScan = null;
  /** @type {HTMLElement | null} */
  let feishuSec = null;

  if (currentBot.id) {
    feishuSec = document.createElement('div');
    feishuSec.className = 'bot-profile-section bot-feishu-section';

    const feishuCard = document.createElement('div');
    feishuCard.className = 'set-card profile-set-card social-card-scanbind bot-feishu-card';

    const feishuPill = document.createElement('span');
    feishuPill.className = 'social-status-pill plugins-state-pill';
    feishuPill.dataset.status = 'notConfigured';
    feishuPill.textContent = '加载中…';

    const feishuStatusRow = createBotSettingRow({
      icon: 'send',
      title: '飞书绑定状态',
      ctrlEl: feishuPill,
    });

    // 1. Unbound minimal state
    const unboundFace = document.createElement('div');
    unboundFace.className = 'bot-feishu-unbound-face';
    const feishuGuide = document.createElement('div');
    feishuGuide.className = 'set-row-hint bot-feishu-guide';
    feishuGuide.textContent = '使用飞书扫码即可自动创建并绑定独立机器人，消息直达当前 Bot 会话。';
    const unboundActions = document.createElement('div');
    unboundActions.className = 'set-actions bot-feishu-actions';
    const feishuScanBtn = createUiButton({
      variant: 'primary',
      label: '扫码绑定飞书',
      icon: 'qr-code',
      className: 'set-btn bot-feishu-scan-btn',
    });
    unboundActions.append(feishuScanBtn);
    unboundFace.append(feishuGuide, unboundActions);

    // 2. Scanning QR code state (inline, zero text inputs)
    const scanFace = document.createElement('div');
    scanFace.className = 'social-scan-inline bot-feishu-scan-inline';
    scanFace.hidden = true;
    const scanQrBox = document.createElement('div');
    scanQrBox.className = 'social-scan-qr';
    scanQrBox.setAttribute('data-scan-qr', '');
    const scanCodeEl = document.createElement('div');
    scanCodeEl.className = 'social-scan-code';
    scanCodeEl.setAttribute('data-scan-code', '');
    scanCodeEl.hidden = true;
    const scanStatusEl = document.createElement('div');
    scanStatusEl.className = 'social-scan-status';
    scanStatusEl.setAttribute('data-scan-status', '');
    scanStatusEl.setAttribute('role', 'status');
    scanStatusEl.setAttribute('aria-live', 'polite');
    const scanActions = document.createElement('div');
    scanActions.className = 'set-actions bot-feishu-scan-actions';
    const scanRetryBtn = createUiButton({
      variant: 'primary',
      label: '重新扫码',
      icon: 'refresh-cw',
      className: 'set-btn bot-feishu-retry-btn',
    });
    scanRetryBtn.hidden = true;
    const scanCancelBtn = createUiButton({
      variant: 'secondary',
      label: '取消',
      className: 'set-btn bot-feishu-cancel-scan-btn',
    });
    scanActions.append(scanRetryBtn, scanCancelBtn);
    scanFace.append(scanQrBox, scanCodeEl, scanStatusEl, scanActions);

    // 3. Bound concise state (read-only status + rescan/unbind, zero text inputs)
    const boundFace = document.createElement('div');
    boundFace.className = 'bot-feishu-bound-face';
    boundFace.hidden = true;
    const boundInfo = document.createElement('div');
    boundInfo.className = 'set-group bot-feishu-bound-info';
    const boundAppVal = document.createElement('span');
    boundAppVal.className = 'set-row-val bot-feishu-bound-value';
    const boundConnVal = document.createElement('span');
    boundConnVal.className = 'set-row-val bot-feishu-bound-value';
    boundInfo.append(
      createBotSettingRow({ title: '应用标识', ctrlEl: boundAppVal }).frag,
      createBotSettingRow({ title: '连接状态', ctrlEl: boundConnVal }).frag
    );

    const feishuHint = document.createElement('div');
    feishuHint.className = 'set-row-hint bot-feishu-hint';
    feishuHint.hidden = true;

    const boundActions = document.createElement('div');
    boundActions.className = 'set-actions bot-feishu-actions';
    const feishuRescanBtn = createUiButton({
      variant: 'secondary',
      label: '重新扫码',
      icon: 'qr-code',
      className: 'set-btn bot-feishu-rescan-btn',
    });
    const feishuUnbindBtn = createUiButton({
      variant: 'secondary',
      label: '解绑',
      icon: 'unplug',
      className: 'set-btn social-btn-danger bot-feishu-unbind-btn',
    });
    const feishuSaveState = document.createElement('span');
    feishuSaveState.className = 'social-save-state bot-feishu-save-state';
    boundActions.append(feishuRescanBtn, feishuUnbindBtn, feishuSaveState);
    boundFace.append(boundInfo, feishuHint, boundActions);

    feishuCard.append(feishuStatusRow.frag, unboundFace, scanFace, boundFace);
    feishuSec.appendChild(feishuCard);

    let lastIsBound = false;
    let scanPollTimer = /** @type {number|null} */ (null);
    let activeScanToken = 0;
    let lastRenderedQrUrl = '';
    let scanConsecutiveErrors = 0;

    const stopScanPoll = () => {
      activeScanToken++;
      if (scanPollTimer !== null) {
        clearInterval(scanPollTimer);
        scanPollTimer = null;
      }
    };
    cleanupFeishuScan = stopScanPoll;

    const showFace = (mode) => {
      unboundFace.hidden = mode !== 'unbound';
      scanFace.hidden = mode !== 'scanning';
      boundFace.hidden = mode !== 'bound';
    };

    const applyFeishuState = (data) => {
      const fields = data?.fields || {};
      const conn = data?.connection || {};
      const enabled = data?.enabled === true;
      const verified = data?.verified === true;
      const connected = data?.connected === true || conn.connected === true;
      const fpMatch = conn.fingerprintMatch;
      const bindError = data?.bindError || '';
      const storedAppId = fields.app_id || data?.appId || '';
      lastIsBound = enabled;

      let status = 'notConfigured';
      let label = '未绑定';
      let connText = '未连接';
      if (bindError || fpMatch === 'mismatch') {
        status = 'failed';
        label = '连接异常';
        connText = '连接异常';
      } else if (enabled && !verified) {
        status = 'configInvalid';
        label = '配置有误';
        connText = '配置待校验';
      } else if (enabled && connected) {
        status = 'connected';
        label = '已连接';
        connText = '长连接已就绪';
      } else if (enabled && verified) {
        status = 'configuredNotLinked';
        label = '已配置 · 未连接';
        connText = '正在建立长连接…';
      } else if (storedAppId) {
        status = 'notConfigured';
        label = '未绑定';
      }
      feishuPill.dataset.status = status;
      feishuPill.textContent = label;
      if (feishuNavRow) {
        feishuNavRow.valEl.textContent = label;
        feishuNavRow.valEl.title = label;
      }

      boundAppVal.textContent = storedAppId || '飞书机器人';
      boundConnVal.textContent = connText;

      if (bindError) {
        feishuHint.textContent = bindError;
        feishuHint.hidden = false;
      } else if (fpMatch === 'mismatch') {
        feishuHint.textContent = '运行态连接的应用与当前保存的 App ID 不一致，请重新扫码绑定。';
        feishuHint.hidden = false;
      } else {
        feishuHint.textContent = '';
        feishuHint.hidden = true;
      }

      if (!scanPollTimer && scanFace.hidden) {
        showFace(enabled ? 'bound' : 'unbound');
      }
    };

    const refreshFeishu = async () => {
      try {
        const data = await fetchBotFeishu(currentBot.id);
        applyFeishuState(data);
      } catch (e) {
        feishuPill.dataset.status = 'configInvalid';
        feishuPill.textContent = '读取失败';
        feishuHint.textContent = e?.message || '无法加载飞书绑定状态';
        feishuHint.hidden = false;
        showFace('bound');
      }
    };
    void refreshFeishu();

    const formatScanError = (reason) => {
      if (!reason) return '扫码绑定失败，请重试';
      if (reason === 'expired') return '二维码已过期，请重新生成';
      if (reason === 'access_denied') return '已取消授权，请重新扫码';
      if (reason.includes('already bound to')) return `绑定冲突：${reason}`;
      return `扫码绑定失败（${reason}）`;
    };

    const beginScan = async () => {
      stopScanPoll();
      const token = activeScanToken;
      lastRenderedQrUrl = '';
      scanConsecutiveErrors = 0;
      scanQrBox.replaceChildren();
      scanCodeEl.textContent = '';
      scanCodeEl.hidden = true;
      scanRetryBtn.hidden = true;
      scanStatusEl.classList.remove('st-err');
      scanStatusEl.textContent = '正在生成飞书二维码…';
      showFace('scanning');

      let scanId = '';
      try {
        const data = await beginBotFeishuScan(currentBot.id);
        if (token !== activeScanToken || !feishuSec.isConnected) return;
        scanId = typeof data?.scanId === 'string' ? data.scanId : '';
        if (!scanId) throw new Error('missing_scan_id');
      } catch (e) {
        if (token !== activeScanToken || !feishuSec.isConnected) return;
        scanStatusEl.classList.add('st-err');
        scanStatusEl.textContent = formatScanError(e?.message || 'io');
        scanRetryBtn.hidden = false;
        return;
      }

      const pollOnce = async () => {
        if (token !== activeScanToken || !feishuSec.isConnected) {
          stopScanPoll();
          return;
        }
        try {
          const s = await fetchBotFeishuScanStatus(currentBot.id, scanId);
          if (token !== activeScanToken || !feishuSec.isConnected) return;
          scanConsecutiveErrors = 0;
          const st = typeof s?.state === 'string' ? s.state : '';
          if (st === 'qr_ready' || st === 'polling') {
            const qrUrl = typeof s.qrUrl === 'string' ? s.qrUrl : '';
            if (qrUrl && qrUrl !== lastRenderedQrUrl) {
              lastRenderedQrUrl = qrUrl;
              renderBotFeishuQr(scanQrBox, qrUrl);
            }
            const userCode = typeof s.userCode === 'string' ? s.userCode : '';
            if (userCode) {
              scanCodeEl.textContent = `确认码：${userCode}`;
              scanCodeEl.hidden = false;
            } else {
              scanCodeEl.hidden = true;
            }
            scanStatusEl.classList.remove('st-err');
            scanStatusEl.textContent = st === 'polling'
              ? '已扫码，请在飞书客户端确认授权…'
              : '请使用飞书 App 扫码确认绑定';
          } else if (st === 'done') {
            stopScanPoll();
            scanStatusEl.classList.remove('st-err');
            scanStatusEl.textContent = '绑定成功，正在同步连接…';
            await refreshFeishu();
            showFace('bound');
            feishuSaveState.textContent = '已绑定';
          } else if (st === 'failed') {
            stopScanPoll();
            scanStatusEl.classList.add('st-err');
            scanStatusEl.textContent = formatScanError(typeof s.error === 'string' ? s.error : 'io');
            scanRetryBtn.hidden = false;
          }
        } catch {
          scanConsecutiveErrors++;
          if (scanConsecutiveErrors >= 5) {
            stopScanPoll();
            scanStatusEl.classList.add('st-err');
            scanStatusEl.textContent = '状态轮询失败，请重试';
            scanRetryBtn.hidden = false;
          }
        }
      };

      await pollOnce();
      if (token === activeScanToken && feishuSec.isConnected && !scanFace.hidden && scanRetryBtn.hidden) {
        scanPollTimer = window.setInterval(() => {
          void pollOnce();
        }, 2000);
      }
    };

    feishuScanBtn.addEventListener('click', () => {
      void beginScan();
    });
    feishuRescanBtn.addEventListener('click', () => {
      void beginScan();
    });
    scanRetryBtn.addEventListener('click', () => {
      void beginScan();
    });
    scanCancelBtn.addEventListener('click', () => {
      stopScanPoll();
      scanQrBox.replaceChildren();
      showFace(lastIsBound ? 'bound' : 'unbound');
    });

    feishuUnbindBtn.addEventListener('click', () => {
      const runUnbind = async () => {
        stopScanPoll();
        feishuRescanBtn.disabled = true;
        feishuUnbindBtn.disabled = true;
        feishuHint.textContent = '';
        feishuHint.hidden = true;
        feishuSaveState.textContent = '解绑中…';
        try {
          await unbindBotFeishu(currentBot.id);
          feishuSaveState.textContent = '';
          await refreshFeishu();
          showFace('unbound');
        } catch (e) {
          feishuSaveState.textContent = '';
          feishuHint.textContent = e?.message || '解绑失败，请重试';
          feishuHint.hidden = false;
        } finally {
          feishuRescanBtn.disabled = false;
          feishuUnbindBtn.disabled = false;
        }
      };
      if (typeof window.__showConfirm === 'function') {
        window.__showConfirm(
          '解绑飞书',
          `确定解绑「${currentBot.name || 'Bot'}」的飞书应用吗？解绑后将立即断开该 Bot 的飞书长连接。`,
          runUnbind,
          { tone: 'danger' }
        );
      } else {
        void runUnbind();
      }
    });
  }

  let loadedModels = [];
  let loadedProjects = [];
  let loadedPlugins = [];

  const syncModelOptions = (models) => {
    const subOpts = [{ value: '', label: t('bot.subagentModelFollow') }];
    const seen = new Set(['']);
    for (const m of models) {
      if (!m || !m.ref || seen.has(m.ref)) continue;
      seen.add(m.ref);
      const group = m.provider || (m.ref.includes('/') ? m.ref.split('/')[0] : '');
      const shortName = m.ref.includes('/') ? m.ref.split('/').slice(1).join('/') : m.ref;
      subOpts.push({
        value: m.ref,
        label: m.label || shortName,
        desc: m.description || (m.label ? shortName : ''),
        group,
      });
    }
    if (selectedSubagentModelRef && !seen.has(selectedSubagentModelRef)) {
      const group = selectedSubagentModelRef.includes('/') ? selectedSubagentModelRef.split('/')[0] : '';
      subOpts.push({ value: selectedSubagentModelRef, label: selectedSubagentModelRef, group });
    }
    subagentModelPicker.setOptions(subOpts);
    subagentModelPicker.setValue(selectedSubagentModelRef);
  };

  const syncProjectOptions = (projects) => {
    const listToRender = [];
    const seen = new Set();
    for (const p of projects) {
      const pname = p && (p.name || p.id);
      const pid = p && p.id;
      if (!pname) continue;
      const valueKey = pid && selectedProjects.has(pid) ? pid : pname;
      if (seen.has(valueKey)) continue;
      seen.add(valueKey);
      seen.add(pname);
      if (pid) seen.add(pid);
      listToRender.push({ value: valueKey, label: pname, desc: p.workspace || '' });
    }
    for (const name of selectedProjects) {
      if (!seen.has(name)) {
        seen.add(name);
        listToRender.push({ value: name, label: name, desc: '悬空绑定（项目未挂载或已改名/卸载）' });
      }
    }
    projectsPicker.setOptions(listToRender);
    projectsPicker.setValue(Array.from(selectedProjects));
    if (!listToRender.length) {
      projectsPicker.setDisabled(true);
      const valEl = projectsPicker.trigger.querySelector('.stand-select-val');
      if (valEl) valEl.textContent = '暂无已挂载项目（可在项目面板添加后再绑定）';
    } else {
      projectsPicker.setDisabled(false);
    }
  };

  const syncPluginOptions = (plugins) => {
    const listToRender = [];
    const seen = new Set();
    for (const p of plugins) {
      const pname = p && p.name;
      if (!pname || p.type !== 'bot' || seen.has(pname)) continue;
      seen.add(pname);
      listToRender.push({ value: pname, label: pname, desc: p.description || '' });
    }
    for (const pname of selectedPlugins) {
      if (!seen.has(pname)) {
        seen.add(pname);
        listToRender.push({ value: pname, label: pname, desc: '已绑定插件' });
      }
    }
    pluginsPicker.setOptions(listToRender);
    pluginsPicker.setValue(Array.from(selectedPlugins));
    if (!listToRender.length) {
      pluginsPicker.setDisabled(true);
      const valEl = pluginsPicker.trigger.querySelector('.stand-select-val');
      if (valEl) valEl.textContent = '暂无可用 Bot 型插件';
    } else {
      pluginsPicker.setDisabled(false);
    }
  };

  void fetchAvailableModels().then((models) => {
    loadedModels = models;
    syncModelOptions(loadedModels);
  });
  void fetchAvailableProjects().then((projects) => {
    loadedProjects = projects;
    syncProjectOptions(loadedProjects);
  });
  void fetchAvailablePlugins().then((plugins) => {
    loadedPlugins = plugins;
    syncPluginOptions(loadedPlugins);
  });
  void fetchInstalledExecutors().then((executors) => {
    executorLoadFailed = executors === null;
    loadedExecutors = Array.isArray(executors) ? executors : [];
    renderExecutorOptions();
  });

  /** @type {HTMLButtonElement|null} */
  let sourceFabBtn = null;
  const syncSourceFab = (nextMode) => {
    if (!sourceFabBtn) return;
    const isSource = nextMode === 'source';
    const label = isSource ? '切换为渲染预览' : '切换为源码编辑';
    sourceFabBtn.title = label;
    sourceFabBtn.setAttribute('aria-label', label);
    sourceFabBtn.setAttribute('aria-pressed', isSource ? 'true' : 'false');
    const ic = document.createElement('i');
    ic.setAttribute('data-lucide', isSource ? 'eye' : 'code');
    ic.setAttribute('aria-hidden', 'true');
    sourceFabBtn.replaceChildren(ic);
    if (typeof lucide !== 'undefined') createIconsIn(sourceFabBtn);
  };
  const soulGroup = createBotSectionCard('bot-profile-soul-card');
  const soulDoc = createMdDocToggle({
    value: '',
    placeholder: '加载中…',
    emptyText: '暂无 Soul.md 内容，点击左下角「源码」即可编写',
    disabled: true,
    rows: 10,
    hideToolbar: true,
    unclipped: true,
    textareaClass: 'bot-input bot-textarea bot-profile-soul-input',
    ariaLabel: 'Soul.md（该 Bot 独立人格设定）',
    onModeChange: syncSourceFab,
  });
  soulGroup.group.appendChild(soulDoc.root);

  /** @type {HTMLButtonElement|null} */
  let memorySourceFabBtn = null;
  const syncMemorySourceFab = (nextMode) => {
    if (!memorySourceFabBtn) return;
    const isSource = nextMode === 'source';
    const label = isSource ? '切换为渲染预览' : '切换为源码编辑';
    memorySourceFabBtn.title = label;
    memorySourceFabBtn.setAttribute('aria-label', label);
    memorySourceFabBtn.setAttribute('aria-pressed', isSource ? 'true' : 'false');
    const ic = document.createElement('i');
    ic.setAttribute('data-lucide', isSource ? 'eye' : 'code');
    ic.setAttribute('aria-hidden', 'true');
    memorySourceFabBtn.replaceChildren(ic);
    if (typeof lucide !== 'undefined') createIconsIn(memorySourceFabBtn);
  };
  // Memory.md 子页体（作者令 2026-12-21 per-bot 记忆）：与 Soul.md 同一件式组卡，
  // 挂 Bot 资料子页（openMemorySubPage），内容随 fetchBotProfile 的 data.memory 预置。
  const memoryGroup = createBotSectionCard('bot-profile-memory-card');
  const memoryDoc = createMdDocToggle({
    value: '',
    placeholder: '加载中…',
    emptyText: '暂无 Memory.md 内容，点击左下角「源码」即可编写',
    disabled: true,
    rows: 10,
    hideToolbar: true,
    unclipped: true,
    textareaClass: 'bot-input bot-textarea bot-profile-memory-input',
    ariaLabel: 'Memory.md（该 Bot 独立记忆索引）',
    onModeChange: syncMemorySourceFab,
  });
  memoryGroup.group.appendChild(memoryDoc.root);

  const errEl = document.createElement('div');
  errEl.className = 'bot-modal-error';
  modalBody.appendChild(errEl);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    errEl.textContent = '';
    try {
      const cropped = await cropSquareAvatarDataUrl(file);
      const res = await uploadBotAvatar(currentBot.id, cropped);
      if (res && res.bot) {
        currentBot = res.bot;
        syncUpdatedBotCache(currentBot);
      } else if (res && res.avatarUrl) {
        currentBot = { ...currentBot, avatarUrl: res.avatarUrl };
        syncUpdatedBotCache(currentBot);
      }
      clearUploadedAvatar = false;
      usePixelBtn.hidden = !(typeof currentBot.avatarUrl === 'string' && currentBot.avatarUrl.trim());
      pixelEditor.refreshPreview();
      renderAvatar();
    } catch (e) {
      errEl.textContent = e?.message || '头像上传失败';
    }
  });

  void fetchBotProfile(currentBot.id)
    .then((data) => {
      if (data && data.bot) {
        currentBot = data.bot;
        nameInput.value = currentBot.name || '';
        heroNameEl.textContent = currentBot.name || 'Bot';
        modalTitle.textContent = currentBot.name || 'Bot';
        if (capsuleEl) setPanelTitleCapsuleText(capsuleEl, currentBot.name || 'Bot');
        introInput.value = currentBot.intro || '';
        introNavRow.valEl.textContent = summarizeIntro(currentBot.intro);
        introNavRow.valEl.title = introNavRow.valEl.textContent;
        selectedSubagentModelRef = currentBot.subagentModelRef ? String(currentBot.subagentModelRef).trim() : '';
        // profile 重读 = 新基线（存量值 + 读数清零）：重读回来的值是权威值，未保存的
        // 范围选择随之作废（同一份数据不能一半新一半旧）。
        originalSubagentModelRef = selectedSubagentModelRef;
        subagentModelScope = '';
        paintScope();
        // 子智能体思考随 profile 重读重播（主会话思考不在本面）。
        subagentThinkingSelect.value = botThinkingWireToValue(currentBot.subagentThinking);
        // #5146：默认执行器以重读回来的值为新基线（未保存的未落盘选择作废）。
        selectedExecutor = currentBot.defaultExecutor ? String(currentBot.defaultExecutor).trim() : '';
        originalExecutor = selectedExecutor;
        renderExecutorOptions();
        selectedProjects.clear();
        if (Array.isArray(currentBot.projectIds)) {
          for (const pid of currentBot.projectIds) selectedProjects.add(pid);
        }
        selectedPlugins.clear();
        if (Array.isArray(currentBot.plugins)) {
          for (const pl of currentBot.plugins) selectedPlugins.add(pl);
        }
        syncModelOptions(loadedModels);
        syncProjectOptions(loadedProjects);
        syncPluginOptions(loadedPlugins);
        if (!pixelDirty) {
          pixelEditor.setAvatar(currentBot.avatar || null);
        }
        usePixelBtn.hidden = !(typeof currentBot.avatarUrl === 'string' && currentBot.avatarUrl.trim()) || clearUploadedAvatar;
        renderAvatar();
      }
      const nextSoul = typeof data?.soul === 'string' ? data.soul : '';
      soulDoc.setValue(nextSoul, {
        placeholder: '描述该 Bot 的身份、语气与行为边界（仅属于该 Bot）',
        disabled: false,
      });
      soulNavRow.valEl.textContent = summarizeSoul(nextSoul);
      soulNavRow.valEl.title = soulNavRow.valEl.textContent;
      // per-bot Memory.md（作者令 2026-12-21）：GET /api/bots/:id/profile 的 memory 腿。
      const nextMemory = typeof data?.memory === 'string' ? data.memory : '';
      memoryDoc.setValue(nextMemory, {
        placeholder: '该 Bot 的记忆索引，每行一条「- 触发场景 → 记忆来源」',
        disabled: false,
      });
      memoryNavRow.valEl.textContent = summarizeMemory(nextMemory);
      memoryNavRow.valEl.title = memoryNavRow.valEl.textContent;
    })
    .catch((e) => {
      soulDoc.setValue('', {
        placeholder: '加载 Soul 失败',
        disabled: false,
      });
      soulNavRow.valEl.textContent = '未配置';
      memoryDoc.setValue('', {
        placeholder: '加载 Memory 失败',
        disabled: false,
      });
      memoryNavRow.valEl.textContent = '未配置';
      errEl.textContent = e?.message || '加载资料失败';
    });

  /** @type {HTMLElement} */
  let hostEl = backdrop;
  /** @type {HTMLDivElement | null} */
  let modalFrameEl = null;
  let mobileSaveBtn = null;
  let backHandle = null;
  /** @type {{ destroy: () => void } | null} */
  let cornerFabs = null;
  /** @type {{ id: string, close: () => void } | null} */
  let activeSubPage = null;
  const close = () => {
    activeSubPage?.close();
    activeSubPage = null;
    cleanupFeishuScan?.();
    backHandle?.release?.();
    cornerFabs?.destroy();
    cornerFabs = null;
    subagentModelPicker.destroy();
    executorPicker.destroy();
    projectsPicker.destroy();
    pluginsPicker.destroy();
    hostEl.remove();
    document.removeEventListener('keydown', onKey);
  };

  // 关闭「×」去冗余（作者令 2026-12-14「统一只保留左上角的一个叉号」）：底部药丸栏
  // 旧叉整件退役，关闭单源 = 左上角 ×（.ui-close-btn.nf-glass 统一悬浮按钮标准）；
  // 遮罩点击 / Esc / 返回手势原样保留。药丸栏只剩保存一钮。
  const saveBtn = createUiButton({
    icon: 'check',
    label: '保存',
    title: '保存',
    variant: 'primary',
    iconOnly: true,
    className: 'bot-profile-save-btn',
  });

  const onKey = (e) => {
    if (e.key === 'Escape') {
      // backSwipe 层（gesture/backSwipe.js 的文档级 onKey 先注册先跑）已消费的
      // Esc（子页/面板的 registerOverlayBack 桩顶）在此静立——否则一次 Esc 会
      // 先退子页又立刻关掉整个面板（task#4749 阶段 2 并回批）。
      if (e.defaultPrevented) return;
      if (activeSubPage) {
        activeSubPage.close();
        return;
      }
      close();
    }
  };
  document.addEventListener('keydown', onKey);

  const handleSave = async () => {
    const nextName = nameInput.value.trim();
    if (!nextName) {
      errEl.textContent = '请输入 Bot 名称';
      nameInput.focus();
      return;
    }
    errEl.textContent = '';
    saveBtn.disabled = true;
    if (mobileSaveBtn) mobileSaveBtn.disabled = true;
    try {
      const nextIntro = introInput.value.trim();
      const nextProjects = Array.from(selectedProjects);
      const nextPlugins = Array.from(selectedPlugins);
      const nextSubagentModelRef = selectedSubagentModelRef || null;
      // 只有本面真的改了模型、且问到过生效范围 → 才带上 subagentModelScope；模型没动时
      // 范围没有意义，上送只会让后端白跑一遍在跑任务枚举。
      const subagentRefChanged = (nextSubagentModelRef || '') !== (originalSubagentModelRef || '');
      const nextSubagentScope = subagentRefChanged && subagentModelScope ? subagentModelScope : undefined;
      // #5146：默认执行器只在真的改了时上送（未改且当前值不可用 ⇒ 不发该键，
      // 后端保留存量值；选「跟随全局默认」⇒ null）。
      const defaultExecutorChanged = (selectedExecutor || '') !== (originalExecutor || '');
      const shouldExportPixelPng = pixelDirty && (!currentBot.avatarUrl || clearUploadedAvatar);
      const updatedBot = await updateBot(currentBot.id, {
        name: nextName,
        ...(pixelDirty ? { avatar: pixelEditor.getAvatar() } : {}),
        ...(shouldExportPixelPng ? { avatarDataUrl: pixelEditor.exportPngDataUrl() } : {}),
        ...(clearUploadedAvatar ? { avatarUrl: null } : {}),
        intro: nextIntro,
        projectIds: nextProjects,
        plugins: nextPlugins,
        subagentModelRef: nextSubagentModelRef,
        subagentModelScope: nextSubagentScope,
        ...(defaultExecutorChanged ? { defaultExecutor: selectedExecutor || null } : {}),
        // 子智能体思考：'' → null（跟随默认）。主会话思考不在本面提供入口——**不带
        // mainThinking 键**，updateBot 的 `if (mainThinking !== undefined)` 守卫保证
        // 存量 BotRecord 的既有值原样保留（作者令：已有配置值不能丢）。
        subagentThinking: botThinkingValueToWire(subagentThinkingSelect.value),
      });
      const res = await saveBotProfile(currentBot.id, {
        name: nextName,
        soul: soulDoc.getValue(),
        // per-bot Memory.md（作者令 2026-12-21）：与 soul 同一保存链，走 profile
        // REST 的 memory 腿（MemoryStore.saveBotMemoryIndex(botId, …)）。
        memory: memoryDoc.getValue(),
        intro: nextIntro,
        projectIds: nextProjects,
        plugins: nextPlugins,
      });
      const finalBot = (res && res.bot) || updatedBot;
      if (finalBot) {
        currentBot = finalBot;
        syncUpdatedBotCache(currentBot);
        window.__composerCapsules?.refresh?.();
      }
      close();
      showToast(t('bot.profileSaved'), 'success');
    } catch (e) {
      errEl.textContent = e?.message || '保存失败，请重试';
      saveBtn.disabled = false;
      if (mobileSaveBtn) mobileSaveBtn.disabled = false;
    }
  };

  const sourceFabItem = {
    id: 'bot-profile-source-fab',
    icon: 'code',
    label: '切换为源码编辑',
    title: '切换为源码编辑',
    className: 'bot-profile-source-fab',
    pressed: false,
    onClick: () => {
      soulDoc.setMode(soulDoc.getMode() === 'preview' ? 'source' : 'preview');
    },
  };

  // 次级面板并回（task#4749 阶段 2 · 作者令 2026-12-14 方案 A「面板内下钻」）：
  // 私有 openBotSubPage 与 profileCardKit.openProfileSubPage **同构重复**（手机
  // body 级子页 / 桌面 hidden 换板两腿逐字同款，仅 dataset 前缀与类名差异）——
  // 删 80 行副本，改参数化转发：Bot 表单弹窗（:1198 openIntroSubPage）与好友
  // 资料页（profileFace.js openSubPage）早已走同一条 kit 实现，本面是最后一个
  // 私有副本。Esc 链（子页先退再关面板）与返回头语义不变（kit 同款）。
  const openBotSubPage = ({ id, title, mountBody, onEnter = null, onLeave = null, cornerFabs = null, saveFab = null }) => openProfileSubPage({
    id,
    title,
    isMobile,
    subpagePrefix: 'bot-profile',
    shellClass: 'bot-subpage-scroll bot-profile-ap-shell',
    subpageModalClass: 'bot-modal bot-profile-modal bot-profile-ap-shell profile-card-ap-shell bot-profile-subpage-panel',
    modal,
    modalFrameEl,
    fabBarSelector: '.bot-profile-fab-bar',
    cornerFabs,
    saveFab,
    getActive: () => activeSubPage,
    setActive: (next) => { activeSubPage = next; },
    mountBody,
    onEnter,
    onLeave,
  });

  openIntroSubPage = () => {
    const introCard = createBotSectionCard('bot-profile-intro-card');
    const wrap = document.createElement('div');
    wrap.className = 'bot-profile-subpage-field';
    wrap.appendChild(introInput);
    // 🔴 小字说明退役（作者 2026-12-14 03:58「不要做小字说明」+ 终审 09:54 款式）：
    //    「最多 300 字」等提示不再渲染，上限仍由后端/既有校验承载。
    introCard.group.append(wrap);
    // 脏态基线 = 进入子页瞬间的字段值（验收退回 ② 2026-12-14）：未修改 ⇒ 保存钮
    // 禁用灰显；改一字复亮。introInput 只在本子页可编辑 ⇒ 开层时快照即基线。
    const introInitial = introInput.value;

    openBotSubPage({
      id: 'intro',
      title: '人设 / 介绍',
      mountBody: (container) => {
        container.appendChild(introCard.sec);
      },
      // 保存 = 右下角圆形悬浮钮（作者令修改意见 e）：与主卡 ✓ 同一 handleSave——
      // 真保存链一字不变。isDisabled = 脏态门（未修改禁用）∪ 主卡在途门
      // （saveBtn.disabled = 保存请求飞行中）；视觉由 kit 每帧镜像到按钮。
      saveFab: {
        onClick: () => handleSave(),
        isDisabled: () => !!saveBtn?.disabled || introInput.value === introInitial,
      },
      onLeave: () => {
        const summary = summarizeIntro(introInput.value);
        introNavRow.valEl.textContent = summary;
        introNavRow.valEl.title = summary;
      },
    });
  };

  openSoulSubPage = () => {
    openBotSubPage({
      id: 'soul',
      title: 'Soul.md',
      mountBody: (container) => {
        container.appendChild(soulGroup.sec);
      },
      // <> 源码/渲染切换 = 左下角圆形悬浮钮（作者令修改意见 b）：kit 统一挂拐角
      // （cornerFabs.bl），onEnter 只做 pressed 态同步。
      cornerFabs: { bl: [sourceFabItem] },
      onEnter: (fabHost) => {
        sourceFabBtn = fabHost.querySelector('#bot-profile-source-fab');
        syncSourceFab(soulDoc.getMode());
      },
      onLeave: () => {
        sourceFabBtn = null;
        const summary = summarizeSoul(soulDoc.getValue());
        soulNavRow.valEl.textContent = summary;
        soulNavRow.valEl.title = summary;
      },
    });
  };

  const memorySourceFabItem = {
    id: 'bot-profile-memory-source-fab',
    icon: 'code',
    label: '切换为源码编辑',
    title: '切换为源码编辑',
    className: 'bot-profile-source-fab',
    pressed: false,
    onClick: () => {
      memoryDoc.setMode(memoryDoc.getMode() === 'preview' ? 'source' : 'preview');
    },
  };

  openMemorySubPage = () => {
    openBotSubPage({
      id: 'memory',
      title: 'Memory.md',
      mountBody: (container) => {
        container.appendChild(memoryGroup.sec);
      },
      cornerFabs: { bl: [memorySourceFabItem] },
      onEnter: (fabHost) => {
        memorySourceFabBtn = fabHost.querySelector('#bot-profile-memory-source-fab');
        syncMemorySourceFab(memoryDoc.getMode());
      },
      onLeave: () => {
        memorySourceFabBtn = null;
        const summary = summarizeMemory(memoryDoc.getValue());
        memoryNavRow.valEl.textContent = summary;
        memoryNavRow.valEl.title = summary;
      },
    });
  };

  openFeishuSubPage = () => {
    if (!feishuSec) return;
    openBotSubPage({
      id: 'feishu',
      title: '飞书绑定',
      mountBody: (container) => {
        container.appendChild(feishuSec);
      },
    });
  };

  if (!currentBot.isDefault) {
    const dangerCard = createBotSectionCard('bot-profile-danger-card');
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'bot-profile-delete-btn';
    deleteBtn.dataset.botProfileAction = 'delete';
    deleteBtn.textContent = t('profile.deleteBot');
    deleteBtn.addEventListener('click', () => {
      const targetBot = currentBot;
      if (!targetBot || targetBot.isDefault) return;
      const runDelete = async () => {
        deleteBtn.disabled = true;
        errEl.textContent = '';
        try {
          await deleteBot(targetBot.id);
          setCachedBots(getCachedBots().filter((b) => b.id !== targetBot.id));
          close();
          emit(window, EVENTS.BOT_CACHE_UPDATED);
          emit(window, EVENTS.BOT_DELETED, { botId: targetBot.id, sessionId: targetBot.sessionId || '' });
        } catch (e) {
          deleteBtn.disabled = false;
          errEl.textContent = e?.message || '删除失败，请重试';
        }
      };
      if (typeof window.__showConfirm === 'function') {
        window.__showConfirm(
          t('contacts.botDeleteTitle'),
          t('contacts.botDeleteConfirm', { name: targetBot.name || 'Bot' }),
          runDelete,
          { tone: 'danger' }
        );
      } else {
        void runDelete();
      }
    });
    dangerCard.group.appendChild(deleteBtn);
    modalBody.appendChild(dangerCard.sec);
  }

  if (isMobile) {
    const subpage = document.createElement('section');
    subpage.className = 'mobile-subpage bot-mobile-subpage';
    subpage.dataset.subpage = 'bot-profile';
    subpage.setAttribute('role', 'dialog');
    subpage.setAttribute('aria-modal', 'true');
    subpage.setAttribute('aria-label', `${currentBot.name || 'Bot'} 资料`);
    hostEl = subpage;
    const header = buildPanelPageHeader({ label: currentBot.name || 'Bot', onBack: close });
    capsuleEl = header.querySelector('.mobile-panel-capsule');
    subpage.append(header, modal);
    cornerFabs = mountCornerFabs(subpage, {
      tr: [
        {
          id: 'bot-profile-save-fab',
          icon: 'check',
          label: '保存',
          className: 'ui-pill-btn-primary',
          onClick: handleSave,
        },
      ],
    });
    mobileSaveBtn = subpage.querySelector('#bot-profile-save-fab');
    document.body.appendChild(subpage);
  } else {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    saveBtn.addEventListener('click', handleSave);
    const actionsBar = document.createElement('div');
    actionsBar.className = 'ui-panel-fab-bar bot-profile-fab-bar';
    actionsBar.appendChild(createUiPillGroup([saveBtn], { ariaLabel: 'Bot 资料操作' }));
    const modalFrame = document.createElement('div');
    modalFrame.className = 'bot-profile-modal-frame';
    modalFrameEl = modalFrame;
    modalFrame.append(modal, actionsBar);
    backdrop.appendChild(modalFrame);
    document.body.appendChild(backdrop);
  }
  backHandle = registerOverlayBack('bot-profile', close, hostEl);
}

const botListCacheKey = () => deviceScopedKey('bot_list_cache');
const BOT_CACHE_TTL_MS = 60 * 1000;

let cachedBots = [];
let botsFetchedAt = 0;
let botsCacheAcct = '';
/** @type {Promise<any[]>|null} */
let botsFetchInFlight = null;
let savedMainSessionId = null;

function compactBotMeta(b) {
  return {
    id: b.id,
    name: b.name || '',
    sessionId: b.sessionId || `bot-sess-${b.id}`,
    avatar: b.avatar || null,
    avatarUrl: b.avatarUrl || '',
    intro: b.intro || '',
    plugins: Array.isArray(b.plugins) ? b.plugins : [],
    projectIds: Array.isArray(b.projectIds) ? b.projectIds : [],
    modelRef: b.modelRef || null,
    isDefault: Boolean(b.isDefault),
    sortOrder: Number.isFinite(b.sortOrder) ? b.sortOrder : 0,
    createdAt: b.createdAt || 0,
    updatedAt: b.updatedAt || 0,
  };
}

function writeBotSnapshot(bots) {
  if (!botEnabled()) return;
  const acct = getCacheAccount();
  const compact = (Array.isArray(bots) ? bots : []).filter((b) => b && b.id).map(compactBotMeta);
  if (isLocalStoreEnabled()) {
    writeRoster('bots', compact);
  }
  try {
    localStorage.setItem(botListCacheKey(), JSON.stringify({ acct, bots: compact }));
  } catch { /* private mode / quota */ }
}

function readBotSnapshot() {
  if (!botEnabled()) return [];
  const acct = getCacheAccount();
  if (isLocalStoreEnabled()) {
    const cached = readRoster('bots');
    if (cached && Array.isArray(cached.payload)) return cached.payload;
  }
  try {
    const raw = JSON.parse(localStorage.getItem(botListCacheKey()) || 'null');
    if (raw && raw.acct === acct && Array.isArray(raw.bots)) return raw.bots;
  } catch { /* non-critical */ }
  return [];
}

export function seedBotsFromCache() {
  if (!botEnabled()) return [];
  const acct = getCacheAccount();
  if (botsCacheAcct && botsCacheAcct !== acct) {
    cachedBots = [];
    botsFetchedAt = 0;
  }
  botsCacheAcct = acct;
  if (cachedBots.length > 0) return cachedBots;
  const snap = readBotSnapshot();
  if (snap.length > 0) {
    cachedBots = snap;
    syncMainSessionChrome();
  }
  return cachedBots;
}

export function setCachedBots(bots, { persist = true } = {}) {
  botsCacheAcct = getCacheAccount();
  cachedBots = Array.isArray(bots) ? bots : [];
  for (const b of cachedBots) syncBotSessionModelState(b);
  if (persist && botEnabled()) {
    writeBotSnapshot(cachedBots);
  }
  syncMainSessionChrome();
  emit(window, EVENTS.BOT_CACHE_UPDATED);
}

export async function ensureBotsLoaded({ force = false, emitUpdate = true } = {}) {
  if (!botEnabled()) return [];
  seedBotsFromCache();
  if (!force && botsFetchedAt > 0 && (Date.now() - botsFetchedAt) < BOT_CACHE_TTL_MS) {
    return cachedBots;
  }
  if (botsFetchInFlight) return botsFetchInFlight;
  botsFetchInFlight = (async () => {
    try {
      const list = await fetchBots();
      botsFetchedAt = Date.now();
      setCachedBots(list);
      if (emitUpdate) emit(window, EVENTS.BOT_CACHE_UPDATED);
      return cachedBots;
    } finally {
      botsFetchInFlight = null;
    }
  })();
  return botsFetchInFlight;
}

export function getCachedBots() {
  return cachedBots;
}

onMessage('botUpdated', (msg) => {
  const botId = typeof msg?.botId === 'string' ? msg.botId : '';
  if (!botId) return;
  const projectIds = Array.isArray(msg.projectIds) ? msg.projectIds : null;
  if (projectIds) {
    let found = false;
    const next = cachedBots.map((b) => {
      if (b.id === botId) {
        found = true;
        return { ...b, projectIds };
      }
      return b;
    });
    if (found) {
      setCachedBots(next);
      return;
    }
  }
  ensureBotsLoaded({ force: true }).catch(() => {});
});

export function getBotBySessionId(sessionId, botId = null) {
  if (!sessionId && !botId) return null;
  return (
    cachedBots.find(
      (b) => (botId && b.id === botId) || (sessionId && (b.sessionId || `bot-sess-${b.id}`) === sessionId)
    ) || null
  );
}

uiBridge.getBotDisplayNameForSession = (s) => {
  if (!s) return '';
  const match = getBotBySessionId(s.id, s.botId);
  return (match && match.name) || s.name || '新对话';
};

uiBridge.getActiveSessionBotScope = () => {
  const active = Array.isArray(state.sessions)
    ? state.sessions.find((s) => s.id === state.activeSessionId)
    : null;
  const botMatch = getBotBySessionId(state.activeSessionId, active?.botId);
  const kind = active?.sessionKind || (botMatch ? 'bot' : '');
  if (kind !== 'bot') {
    return { isResidentBot: false, botId: null, projectIds: null };
  }
  return {
    isResidentBot: true,
    botId: botMatch?.id || active?.botId || state.activeBotId || null,
    projectIds: botMatch && Array.isArray(botMatch.projectIds) ? botMatch.projectIds : null,
  };
};

function getDefaultBot() {
  if (!Array.isArray(cachedBots) || cachedBots.length === 0) return null;
  return (
    cachedBots.find((b) => b && (b.isDefault || b.id === 'bot-default')) ||
    cachedBots.find((b) => b && b.sessionId) ||
    null
  );
}

function isLegacyRootSession(s) {
  return Boolean(
    s &&
    !s.sessionKind &&
    !s.isBackground &&
    (!s.agentName || s.agentName === 'Nebula')
  );
}

function isMainSession(s) {
  return s && s.sessionKind !== 'bot' && s.sessionKind !== 'temp';
}

function rememberMainSessionIfApplicable() {
  const curId = state.activeSessionId;
  if (!curId || !Array.isArray(state.sessions)) return;
  const cur = state.sessions.find((s) => s.id === curId);
  if (isMainSession(cur)) {
    savedMainSessionId = curId;
  }
}

function renderTempSessionIcon(size = 22) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svgNS, 'path');
  p.setAttribute('d', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
  svg.appendChild(p);
  return svg;
}

function countActiveBgAgentsForSession(sid) {
  const agents = (sid && state.sessionBgAgents && state.sessionBgAgents[sid]) || null;
  if (!agents) return 0;
  let n = 0;
  for (const aid of Object.keys(agents)) {
    const a = agents[aid];
    if (!a || a.done || a.ended) continue;
    const st = String(a.status || '').toLowerCase();
    if (st === 'processing' || st === 'running' || a.active === true) n += 1;
  }
  return n;
}

export function syncBotPillBadges(sid = state.activeSessionId) {
  // 合并面板单一化批（2026-12-12 · 作者令「电脑端 Bot 后台智能体面板点开来也应该像
  // 手机那样可以看到后台任务」+「桌面端徽章计数同步覆盖」）：本枚胶囊即后台面板入口，
  // 徽章 = 面板会渲染的全部内容（智能体活跃行 + 后台任务行）。任务侧计数只走
  // bgMergedPanel.countLiveBgTasks 单点（原 countActiveBgTasksForSession 是第二份
  // 状态集合，本批删除——它的 3s finishedAt 子句与面板行集不同判据）。
  const taskCount = countLiveBgTasks(sid);
  const count = countActiveBgAgentsForSession(sid) + taskCount;
  document.querySelectorAll('.bot-topbar-pill [data-bot-action="bg-agents"] .bot-pill-badge').forEach((/** @type {HTMLElement} */ badge) => {
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count <= 0;
  });
  document.querySelectorAll('#temp-bg-tasks-btn .bot-pill-badge, #temp-mobile-topbar-pill [data-temp-action="bg-tasks"] .bot-pill-badge').forEach((/** @type {HTMLElement} */ badge) => {
    badge.textContent = taskCount > 99 ? '99+' : String(taskCount);
    badge.hidden = taskCount <= 0;
  });
}

let botTopbarPillBound = false;

/**
 * 顶栏右侧横排胶囊：分端规范（top-pill-spec §2.1）——
 * 电脑端允许 >3（空闲 3：搜索 / 自动任务 / 后台智能体；活跃 4：+ 最左「现场查看」）；
 * 手机端整容器硬上限 3（活跃时 P4 自动任务让位）。按钮显式携带
 * data-pill-item / data-pill-priority；当前 4 项以内，不出现「更多」浮层。
 */
function initBotTopbarPill() {
  if (botTopbarPillBound) return;
  botTopbarPillBound = true;
  const pill = document.getElementById('bot-topbar-pill');
  if (pill) {
    pill.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('[data-bot-action]') : null;
      if (!btn) return;
      e.stopPropagation();
      const action = btn.getAttribute('data-bot-action');
      if (action === 'search') {
        document.querySelector('[data-header-action="search"]')?.click();
      } else if (action === 'auto-tasks') {
        document.querySelector('[data-header-action="reminder"]')?.click();
      } else if (action === 'bg-agents') {
        document.getElementById('bgagent-indicator')?.click();
      }
    });
  }
  window.addEventListener('nf:bg-agents-updated', () => syncBotPillBadges());
  window.addEventListener('nf:bg-tasks-updated', () => syncBotPillBadges());
}

let lastSyncedSessionId = null;

/* ── 头像宠物的实时状态同步（作者 2026-12-16）──────────────────────────────
   状态源 = composerCapsules.sessionStatusSnapshot 单源；这里只订阅与
   composerCapsules 同族的既有事件/WS 帧，微任务合并后调 botAvatar.syncPetAvatars()。
   整页生命周期只装一次（syncMainSessionChrome 在启动与会话切换时必然调到）。 */
const PET_AVATAR_SYNC_EVENTS = [
  EVENTS.SESSION_BUSY,
  'session-compacting',
  'nf:pending-asks-changed',
  'nf:session-runtime-updated',
  'nf:bg-agents-updated',
  EVENTS.SESSION_CHANGE,
  EVENTS.BOT_CACHE_UPDATED,
  EVENTS.BOT_LIST_CHANGED,
];
const PET_AVATAR_SYNC_FRAMES = [
  'sessionBusy', 'sessionBusyStates', 'compactStart', 'compactEnd', 'compactComplete', 'compactFailed',
  'askUser', 'askUserClosed', 'askUserAnsweredRemote', 'pendingAsksSnapshot', 'askPermission',
  'frozen', 'resumed', 'error', 'errorEscalated', 'done', 'activeAgents', 'agentStart', 'agentDone',
];
let petAvatarLiveBound = false;
function ensurePetAvatarLive() {
  if (petAvatarLiveBound) return;
  petAvatarLiveBound = true;
  let queued = false;
  const kick = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      syncPetAvatars();
    });
  };
  for (const ev of PET_AVATAR_SYNC_EVENTS) window.addEventListener(ev, kick);
  for (const type of PET_AVATAR_SYNC_FRAMES) onMessage(type, kick);
  onReconnect(kick);
  onDisconnect(kick);
}

export function syncMainSessionChrome() {
  ensurePetAvatarLive();
  initBotTopbarPill();
  const mainEl = document.getElementById('main');
  if (!mainEl) return;
  if (botEnabled() && botsFetchedAt === 0 && !botsFetchInFlight && cachedBots.length === 0) {
    void ensureBotsLoaded().catch((err) => {
      console.warn('[botMode] ensureBotsLoaded failed:', err);
    });
  }
  const active = Array.isArray(state.sessions)
    ? state.sessions.find((s) => s.id === state.activeSessionId)
    : null;
  let botMatch = getBotBySessionId(state.activeSessionId, active?.botId);
  if (!botMatch && botEnabled() && isLegacyRootSession(active)) {
    botMatch = getDefaultBot();
  }
  const kind = active?.sessionKind || (botMatch ? 'bot' : '');
  // 缺席配置不显示 bot/temp 特殊会话壳；会话数据与侧栏条目仍留存。
  const isSpecial = botEnabled() && (kind === 'bot' || kind === 'temp');

  if (isSpecial) {
    mainEl.dataset.sessionKind = kind;
  } else {
    delete mainEl.dataset.sessionKind;
  }
  state.activeBotId = (isSpecial && kind === 'bot' && botMatch?.id) ? botMatch.id : null;

  const isBotSession = isSpecial && kind === 'bot';
  const isTempSession = isSpecial && kind === 'temp';
  // 方案 A（2026-12-20 追加范围 · GBP-REQ-006「原会话只读」）：Bot 在群里 active
  // （bot.group 绑定在）⇒ 原会话输入族关闸 + 只读跳转条；非 Bot 会话 / 出群 ⇒ 卸载。
  // 判据与呈现单点 = chat/botGroupReadonly.js（本拍只交数据，禁第二套 DOM 链）。
  syncBotGroupReadonlyChrome(isBotSession ? botMatch : null);
  const headerEl = document.getElementById('header');
  if (headerEl) {
    headerEl.classList.toggle('bot-frameless-header', isSpecial);
  }

  const pillEl = document.getElementById('bot-topbar-pill');
  if (pillEl) {
    pillEl.hidden = !isBotSession;
  }
  const tempBgBtn = document.getElementById('temp-bg-tasks-btn');
  if (tempBgBtn) {
    tempBgBtn.hidden = !isTempSession;
    if (!isTempSession) tempBgBtn.setAttribute('aria-expanded', 'false');
  }
  // bot / temp 现场可视批（2026-12-15 · D2）：会话级「现场」入口（BU / CU 只读）。
  // 仅 bot / temp 会话显示；按钮可点与否由 liveSessions(agentSessionId) 结果决定。
  // 传统主会话（无 sessionKind 的 legacy root，经默认 bot 兜底渲染）不做 bot/temp 身份，不给入口。
  const watchExplicitKind = active && (active.sessionKind === 'bot' || active.sessionKind === 'temp') ? active.sessionKind : '';
  const watchKind = watchExplicitKind || (isSpecial && !isLegacyRootSession(active) ? kind : '');
  const watchAnchor = kind === 'bot' ? pillEl : tempBgBtn;
  syncSessionLiveWatch(watchKind ? state.activeSessionId : '', watchKind, watchAnchor);
  const bgDropdownEl = document.getElementById('bg-dropdown');
  if (bgDropdownEl) {
    bgDropdownEl.classList.toggle('bg-temp-tasks', isTempSession);
  }
  syncBotPillBadges(state.activeSessionId);

  uiBridge.setMobileChromeTaskHidden?.(kind === 'temp');

  const avatarEl = document.getElementById('bot-header-avatar');
  const agentAvatarBtn = document.getElementById('agent-avatar-btn');
  if (avatarEl) {
    avatarEl.replaceChildren();
    if (isBotSession && botMatch) {
      avatarEl.hidden = false;
      // 动态头像（作者 2026-12-19）：本窗头这枚 Bot 头像走唯一解析器 `resolveBotAvatar`。
      // 尺寸取槽位内径（桌面 38 / 手机 46），让单帧盒贴合圆框内缘；状态源 =
      // composerCapsules.petStateKeyForSession（经 uiBridge 注入，未注入/未到首帧 ⇒ idle）。
      const petSize = Math.max(24, Math.round(avatarEl.clientWidth || 40));
      avatarEl.appendChild(resolveBotAvatar(botMatch, {
        mode: 'auto',
        size: petSize,
        // 分档输入（#5512）= 槽位外径（桌面 40 / 手机 48）→ ≥40 恒为 full 档（=H1 同参）；
        // 内径 38 只是旧圆框时代的贴合余量，不作档位依据。
        tierSize: Math.round(avatarEl.getBoundingClientRect().width) || undefined,
        surface: 'session-header',
        getStateKey: () => /** @type {any} */ (uiBridge).petStateKeyForSession?.(state.activeSessionId || '') || 'idle',
      }));
      avatarEl.title = 'Bot 资料与 Soul';
      avatarEl.classList.add('bot-avatar-clickable', 'chat-avatar-clickable');
      avatarEl.setAttribute('role', 'button');
      avatarEl.tabIndex = 0;
      avatarEl.setAttribute('aria-label', `${botMatch?.name || 'Bot'} 资料`);
      avatarEl.style.cursor = 'pointer';
      avatarEl.removeAttribute('aria-disabled');
      const openProfile = () => { if (botMatch) openBotProfileModal(botMatch); };
      avatarEl.onclick = openProfile;
      avatarEl.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openProfile();
        }
      };
      if (agentAvatarBtn) agentAvatarBtn.style.display = 'none';
    } else if (isSpecial && kind === 'temp') {
      avatarEl.appendChild(renderTempSessionIcon(20));
      avatarEl.hidden = false;
      avatarEl.title = '临时会话（不保留长期编排上下文）';
      avatarEl.classList.remove('bot-avatar-clickable', 'chat-avatar-clickable');
      avatarEl.removeAttribute('role');
      avatarEl.removeAttribute('tabindex');
      avatarEl.removeAttribute('aria-label');
      avatarEl.style.cursor = 'default';
      avatarEl.setAttribute('aria-disabled', 'true');
      avatarEl.onclick = null;
      avatarEl.onkeydown = null;
      if (agentAvatarBtn) agentAvatarBtn.style.display = 'none';
    } else {
      avatarEl.hidden = true;
      avatarEl.classList.remove('bot-avatar-clickable', 'chat-avatar-clickable');
      avatarEl.removeAttribute('role');
      avatarEl.removeAttribute('tabindex');
      avatarEl.removeAttribute('aria-label');
      avatarEl.style.cursor = '';
      avatarEl.removeAttribute('aria-disabled');
      avatarEl.onclick = null;
      avatarEl.onkeydown = null;
      if (agentAvatarBtn) agentAvatarBtn.style.display = (botEnabled() && !state.activeSessionId) ? 'none' : '';
    }
  }

  const sessionNameEl = document.getElementById('session-name');
  if (sessionNameEl) {
    if (isSpecial) {
      sessionNameEl.textContent = (botMatch?.name || active?.name || '新对话');
      sessionNameEl.style.display = '';
    }
    if (isBotSession && botMatch) {
      sessionNameEl.title = 'Bot 资料与 Soul';
      sessionNameEl.onclick = () => openBotProfileModal(botMatch);
    } else {
      sessionNameEl.title = '';
      sessionNameEl.onclick = null;
    }
  }

  const nextSid = state.activeSessionId || null;
  if (nextSid !== lastSyncedSessionId) {
    lastSyncedSessionId = nextSid;
    window.dispatchEvent(new CustomEvent(EVENTS.NF_SESSION_SWITCHED, { detail: { sessionId: nextSid } }));
  }
}

// 方案 A（2026-12-20 追加范围）：群 Bot 名册变化（group_bot_changed 帧 →
// FM_GROUPS_CHANGED 广播）⇒ Bot 档案里的群绑定（`bot.group`，只读跳转条的判据）
// 需要重取 /api/bots 才能跟上。2s 节流防广播风暴；取数走既有单点 ensureBotsLoaded
// （force 绕 60s TTL），成功后 setCachedBots → syncMainSessionChrome → 只读条重判。
let groupBotResyncAt = 0;
window.addEventListener(EVENTS.FM_GROUPS_CHANGED, () => {
  const now = Date.now();
  if (!botEnabled() || now - groupBotResyncAt < 2000) return;
  groupBotResyncAt = now;
  ensureBotsLoaded({ force: true }).catch(() => { /* 缓存保持旧值，下个节拍再试 */ });
});

uiBridge.getBotForSession = (sid) => {
  if (!sid) return null;
  return getCachedBots().find((b) => b && b.sessionId === sid) || null;
};
// Bot 按 id 直读（bgSourceChain.bgOpenerSessionName 消费：挂靠 botId 的 temp 行
// 按 id 命中 Bot 清单——与 getBotForSession 同源的桥面单点，活读改名即跟）。
uiBridge.getBotById = (botId) => {
  if (!botId) return null;
  return getCachedBots().find((b) => b && b.id === botId) || null;
};
uiBridge.getCachedBots = getCachedBots;
uiBridge.getBotBySessionId = getBotBySessionId;
uiBridge.ensureBotsLoaded = ensureBotsLoaded;
uiBridge.syncUpdatedBotCache = syncUpdatedBotCache;
uiBridge.openBotProfileModal = openBotProfileModal;

export function returnToMainSession() {
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  let target = null;
  if (botEnabled()) {
    const defaultBot = getDefaultBot();
    if (defaultBot) {
      const sid = defaultBot.sessionId || `bot-sess-${defaultBot.id}`;
      let botSession = sessions.find((s) => s && (s.id === sid || s.botId === defaultBot.id));
      if (!botSession) {
        botSession = {
          id: sid,
          name: defaultBot.name || rootGenericName(),
          sessionKind: 'bot',
          botId: defaultBot.id,
          createdAt: defaultBot.createdAt || Date.now(),
          updatedAt: defaultBot.updatedAt || Date.now(),
        };
        state.sessions = [botSession, ...sessions];
      }
      syncBotSessionModelState(defaultBot);
      target = botSession;
    } else {
      target =
        sessions.find((s) => s && s.botId === 'bot-default') ||
        sessions.find((s) => s && s.sessionKind === 'bot') ||
        null;
    }
    if (!target) {
      const prevId = state.activeSessionId;
      if (prevId) {
        saveInputDraft(prevId);
        if (isPendingTempSessionId(prevId)) cleanupPendingTempShell(prevId);
      }
      state.activeSessionId = null;
      resetChatForActiveSession();
      restoreInputDraft(null);
      syncMainSessionChrome();
      queueMicrotask(() => syncMainSessionChrome());
      window.dispatchEvent(new CustomEvent(EVENTS.SESSION_CHANGE, { detail: { sessionId: null } }));
      if (botsFetchedAt === 0 && !botsFetchInFlight) {
        void ensureBotsLoaded()
          .then(() => {
            if (!state.activeSessionId && getDefaultBot()) returnToMainSession();
          })
          .catch(() => {});
      }
      return;
    }
  } else {
    target =
      (savedMainSessionId && sessions.find((s) => s.id === savedMainSessionId && isMainSession(s))) ||
      sessions.find(isMainSession);
    if (!target) return;
  }
  const prevId = state.activeSessionId;
  if (prevId && prevId !== target.id) {
    saveInputDraft(prevId);
    if (isPendingTempSessionId(prevId)) cleanupPendingTempShell(prevId);
  }
  state.activeSessionId = target.id;
  clearBotUnread(target.id);
  resetChatForActiveSession();
  if (prevId !== target.id) {
    restoreInputDraft(target.id);
  }
  syncMainSessionChrome();
  queueMicrotask(() => syncMainSessionChrome());
  window.dispatchEvent(new CustomEvent(EVENTS.SESSION_CHANGE, { detail: { sessionId: target.id } }));
  emit(window, EVENTS.NEBFLOW_ROOT_NAME_CHANGE);
}

function handleBotDeletedTransition(botId, sessionId) {
  if (botId && cachedBots.some((b) => b && b.id === botId)) {
    setCachedBots(cachedBots.filter((b) => b && b.id !== botId));
  }
  const wasActive = Boolean(
    state.activeSessionId &&
    ((sessionId && state.activeSessionId === sessionId) || (botId && state.activeBotId === botId))
  );
  if (Array.isArray(state.sessions)) {
    state.sessions = state.sessions.filter(
      (s) => !(s && ((sessionId && s.id === sessionId) || (botId && s.botId === botId)))
    );
  }
  if (wasActive) {
    returnToMainSession();
    uiBridge.popMobilePage?.();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(EVENTS.BOT_DELETED, (e) => {
    const detail = /** @type {CustomEvent} */ (e)?.detail || {};
    handleBotDeletedTransition(detail.botId || '', detail.sessionId || '');
  });
}

export function openSessionInMainWindow(sessionMeta) {
  if (!sessionMeta || !sessionMeta.id) return;
  const prevId = state.activeSessionId;
  emit(window, 'AGENT_VIEW_REQUESTED', { sessionId: sessionMeta.id });
  rememberMainSessionIfApplicable();
  if (!Array.isArray(state.sessions)) state.sessions = [];
  if (!state.sessions.some((s) => s.id === sessionMeta.id)) {
    state.sessions = [sessionMeta, ...state.sessions];
  }
  if (prevId && prevId !== sessionMeta.id) {
    saveInputDraft(prevId);
    if (isPendingTempSessionId(prevId)) cleanupPendingTempShell(prevId);
  }
  state.activeSessionId = sessionMeta.id;
  captureMainUnreadOnOpen(sessionMeta.id, getBotSessionUnreadCount(sessionMeta.id));
  clearBotUnread(sessionMeta.id);
  resetChatForActiveSession();
  if (prevId !== sessionMeta.id) {
    restoreInputDraft(sessionMeta.id);
  }
  syncMainSessionChrome();
  queueMicrotask(() => syncMainSessionChrome());
  window.dispatchEvent(new CustomEvent(EVENTS.SESSION_CHANGE, { detail: { sessionId: sessionMeta.id } }));
  if (document.body.classList.contains('mobile-layer')) {
    uiBridge.focusMobileChatDock?.();
  }
}

export function openBotSession(bot) {
  if (!bot || !botEnabled()) return;
  const freshBot = (bot.id && cachedBots.find((b) => b && b.id === bot.id)) || bot;
  if (!cachedBots.some((b) => b.id === freshBot.id)) {
    cachedBots = [freshBot, ...cachedBots];
  }
  syncBotSessionModelState(freshBot);
  const sid = freshBot.sessionId || `bot-sess-${freshBot.id}`;
  openSessionInMainWindow({
    id: sid,
    botId: freshBot.id,
    name: freshBot.name || 'Bot',
    sessionKind: 'bot',
    createdAt: freshBot.createdAt || Date.now(),
    updatedAt: freshBot.updatedAt || Date.now(),
    hasUnread: false,
  });
}

/** @type {Promise<any> | null} */
let createTempInFlight = null;
/** @type {Map<string, Promise<string | null>>} */
const pendingTempWaiters = new Map();
/** @type {Map<string, { waiter: Promise<string | null>, start: () => Promise<any>, started: Promise<any> | null }>} */
const pendingTempShells = new Map();

export function isPendingTempSessionId(sid) {
  return typeof sid === 'string' && sid.startsWith('pending-temp-');
}

/** 假壳离场且无任何输入（无草稿）⇒ 不留痕（作者 2026-12-18：点击只出假壳，没输入就当没发生）。
 *  已开始创建（草稿/发送触发）的壳不动。 */
function cleanupPendingTempShell(sid) {
  if (!isPendingTempSessionId(sid)) return;
  const shell = pendingTempShells.get(sid);
  if (shell && shell.started) return;
  const draft = state.sessionInputDrafts?.[sid];
  if (draft && ((draft.text && draft.text.trim()) || (Array.isArray(draft.attachments) && draft.attachments.length > 0))) {
    return;
  }
  if (Array.isArray(state.sessions)) {
    state.sessions = state.sessions.filter((s) => !(s && s.id === sid));
  }
  pendingTempWaiters.delete(sid);
  pendingTempShells.delete(sid);
}

/** 等待假壳落成真会话；若尚未开始创建（首次发送 / 首字草稿），就在这里触发创建。
 *  @param {string} sid @returns {Promise<string | null>} */
export function awaitPendingTempSession(sid) {
  if (!isPendingTempSessionId(sid)) return Promise.resolve(sid || null);
  const shell = pendingTempShells.get(sid);
  if (!shell) return pendingTempWaiters.get(sid) || Promise.resolve(null);
  if (!shell.started) {
    shell.start().catch(() => {});
  }
  return shell.waiter;
}

function setTempCreateFabBusy(busy) {
  const btns = document.querySelectorAll('.bot-fab-wrap[data-bot-fab="messages"] .bot-fab-btn--bubble');
  for (const btn of btns) {
    if (btn instanceof HTMLButtonElement) {
      btn.disabled = busy;
      btn.classList.toggle('is-creating', busy);
      if (busy) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }
  }
}

/** @param {{ initialDraft?: string, name?: string, sessionKind?: string, boundTarget?: any, lazy?: boolean }} [opts] */
export function createTempSession(opts = {}) {
  if (createTempInFlight) return createTempInFlight;

  const lazy = opts?.lazy === true;
  const prevId = state.activeSessionId;
  // 重复点「发起临时会话」：当前已在假壳上 ⇒ 复用同一假壳（不再开第二个）。
  // 但带 boundTarget 的文档 Ask（#5429，作者报障 2026-12-19 01:46「进不了文档的
  // 临时会话」）绝不能复用通用假壳：否则会把旧壳按「新对话」无 boundTarget 起成
  // 普通临时会话，文档绑定会话根本没建、也不切进聊天。走下方新壳路径，旧的
  // 未输入假壳由 openSessionInMainWindow 的 cleanupPendingTempShell 清掉。
  const wantsBoundDoc = !!(opts?.boundTarget && typeof opts.boundTarget === 'object');
  if (!wantsBoundDoc && isPendingTempSessionId(prevId) && pendingTempShells.has(prevId)) {
    const activeShell = pendingTempShells.get(prevId);
    if (lazy) return activeShell.waiter;
    activeShell.start().catch(() => {});
    return activeShell.started;
  }

  const pendingId = `pending-temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  const pendingName = typeof opts?.name === 'string' && opts.name.trim() ? opts.name.trim() : '新对话';
  const pendingBoundTarget = opts?.boundTarget && typeof opts.boundTarget === 'object' ? opts.boundTarget : null;
  const pendingMeta = {
    id: pendingId,
    name: pendingName,
    sessionKind: opts?.sessionKind || 'temp',
    ...(pendingBoundTarget ? { boundTarget: pendingBoundTarget } : {}),
    createdAt: now,
    updatedAt: now,
    hasUnread: false,
    _pending: true,
    _justCreated: true,
  };

  rememberMainSessionIfApplicable();
  openSessionInMainWindow(pendingMeta);

  const initialDraft = typeof opts?.initialDraft === 'string' ? opts.initialDraft : '';
  if (initialDraft && chatViews.primary?.dom?.input) {
    chatViews.primary.dom.input.value = initialDraft;
    chatViews.primary.dom.input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** @type {(id: string | null) => void} */
  let resolveWaiter = () => {};
  const waiter = new Promise((resolve) => {
    resolveWaiter = resolve;
  });
  pendingTempWaiters.set(pendingId, waiter);

  const run = () => (async () => {
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: apiHeaders(true),
        body: JSON.stringify({
          name: pendingName,
          sessionKind: opts?.sessionKind || 'temp',
          ...(pendingBoundTarget ? { boundTarget: pendingBoundTarget } : {}),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const meta = await res.json();
      if (!meta || !meta.id) throw new Error('Invalid session response');

      const realMeta = {
        ...meta,
        name: meta.name || pendingName,
        sessionKind: meta.sessionKind || opts?.sessionKind || 'temp',
        ...(pendingBoundTarget ? { boundTarget: meta.boundTarget || pendingBoundTarget } : {}),
        _justCreated: true,
      };
      // 草稿随假壳带过去（既有草稿存储单点迁移，pendingId ⇒ 真 id）。
      migrateSessionDraft(pendingId, realMeta.id);
      if (Array.isArray(state.sessions)) {
        const idx = state.sessions.findIndex((s) => s && s.id === pendingId);
        if (idx >= 0) {
          state.sessions = [
            ...state.sessions.slice(0, idx),
            realMeta,
            ...state.sessions.slice(idx + 1).filter((s) => s && s.id !== realMeta.id),
          ];
        } else if (!state.sessions.some((s) => s && s.id === realMeta.id)) {
          state.sessions = [realMeta, ...state.sessions];
        }
      } else {
        state.sessions = [realMeta];
      }

      if (state.activeSessionId === pendingId) {
        state.activeSessionId = realMeta.id;
        if (chatViews.primary) {
          chatViews.primary.sessionId = realMeta.id;
        }
        syncMainSessionChrome();
        queueMicrotask(() => syncMainSessionChrome());
        window.dispatchEvent(new CustomEvent(EVENTS.SESSION_CHANGE, { detail: { sessionId: realMeta.id } }));
      }

      resolveWaiter(realMeta.id);
      emit(window, EVENTS.BOT_TEMP_SESSION_CREATED, { session: realMeta });
      return meta;
    } catch (err) {
      const liveDraft = (state.activeSessionId === pendingId && chatViews.primary?.dom?.input)
        ? chatViews.primary.dom.input.value
        : initialDraft;

      if (Array.isArray(state.sessions)) {
        state.sessions = state.sessions.filter((s) => s && s.id !== pendingId);
      }

      resolveWaiter(null);

      if (state.activeSessionId === pendingId) {
        const prevMeta = prevId && Array.isArray(state.sessions)
          ? state.sessions.find((s) => s && s.id === prevId)
          : null;
        if (prevMeta) {
          state.activeSessionId = prevMeta.id;
          resetChatForActiveSession();
          restoreInputDraft(prevMeta.id);
          syncMainSessionChrome();
          queueMicrotask(() => syncMainSessionChrome());
          window.dispatchEvent(new CustomEvent(EVENTS.SESSION_CHANGE, { detail: { sessionId: prevMeta.id } }));
        } else {
          returnToMainSession();
        }
      }

      if (typeof window !== 'undefined' && typeof window.__showToast === 'function') {
        window.__showToast('创建临时会话失败，请重试', 'error', {
          closable: true,
          action: {
            label: '重试',
            onClick: () => {
              void createTempSession({ initialDraft: liveDraft }).catch(() => {});
            },
          },
        });
      }
      throw err;
    } finally {
      pendingTempWaiters.delete(pendingId);
      pendingTempShells.delete(pendingId);
      createTempInFlight = null;
      setTempCreateFabBusy(false);
    }
  })();

  /** @type {{ waiter: Promise<string | null>, start: () => Promise<any>, started: Promise<any> | null }} */
  const shell = {
    waiter,
    started: null,
    start: () => {
      if (!shell.started) {
        setTempCreateFabBusy(true);
        shell.started = run();
        createTempInFlight = shell.started;
      }
      return shell.started;
    },
  };
  pendingTempShells.set(pendingId, shell);
  if (!lazy) {
    shell.start().catch(() => {});
    return shell.started;
  }
  return shell.waiter;
}

function createArchiveBoxSvg() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(svgNS, 'rect');
  rect.setAttribute('x', '3');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '18');
  rect.setAttribute('height', '4');
  rect.setAttribute('rx', '1');
  svg.appendChild(rect);
  for (const d of ['M 5 8 v 10 a 2 2 0 0 0 2 2 h 10 a 2 2 0 0 0 2 -2 V 8', 'M 10 12 h 4']) {
    const p = document.createElementNS(svgNS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function mountPanelFab({ panelId, fabKey, label, onClick = null, iconType = 'plus', align = 'right' }) {
  const panel = document.getElementById(panelId);
  if (!panel || document.querySelector(`.bot-fab-wrap[data-bot-fab="${fabKey}"]`)) return;

  const wrap = document.createElement('div');
  wrap.className = align === 'left' ? 'bot-fab-wrap bot-fab-wrap--left' : 'bot-fab-wrap';
  wrap.dataset.botFab = fabKey;

  const btn = document.createElement('button');
  btn.type = 'button';
  const modCls = iconType === 'bubble'
    ? ' bot-fab-btn--bubble'
    : (iconType === 'archive' ? ' bot-fab-btn--archive' : '');
  btn.className = `canvas-button stand-fab g2-fab ask-fab-base bot-fab-btn${modCls}`;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  const iconEl = iconType === 'bubble'
    ? createTempBubbleIcon()
    : (iconType === 'archive' ? createArchiveBoxSvg() : createPlusIcon());
  btn.appendChild(iconEl);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (typeof onClick === 'function') onClick();
  });
  wrap.appendChild(btn);

  panel.appendChild(wrap);
}

export function initBotFabs() {
  if (!botFabConfigBound) {
    botFabConfigBound = true;
    onMessage('configData', () => {
      syncMainSessionChrome();
      if (botEnabled()) {
        initBotFabs();
        emit(window, EVENTS.BOT_FEATURE_ENABLED);
      } else {
        document.querySelectorAll('.bot-fab-wrap').forEach((el) => el.remove());
        emit(window, EVENTS.BOT_FEATURE_DISABLED);
      }
    });
  }

  if (!botEnabled()) return;

  mountPanelFab({
    panelId: 'panel-contacts',
    fabKey: 'contacts',
    label: t('contacts.createBot'),
    iconType: 'plus',
    onClick: () => openCreateBotModal(),
  });

  mountPanelFab({
    panelId: 'panel-messages',
    fabKey: 'messages',
    label: '发起临时会话',
    iconType: 'bubble',
    onClick: () => {
      void createTempSession({ lazy: true }).catch((err) => {
        console.warn('[botMode] createTempSession failed:', err);
      });
    },
  });

  mountPanelFab({
    panelId: 'panel-messages',
    fabKey: 'messages-archive',
    label: t('messages.openArchive'),
    iconType: 'archive',
    align: 'left',
    onClick: () => {
      emit(window, EVENTS.BOT_ARCHIVE_VIEW_OPEN, { open: true });
    },
  });
}
