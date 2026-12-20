// pluginViewerHost.js — Canvas plugin viewer host (plugin system SPEC §3, M1b).
//
// A plugin viewer is a self-contained HTML entry declared by a trusted plugin
// (`org.nebflow/viewers.json` → `viewers[]` with an `entry`). The host:
//   1. resolves the viewer contribution from GET /api/plugins (normalized
//      `viewers[]`, honoring `enabled` + `viewerPrefs.openWith`);
//   2. fetches the entry HTML via /api/plugin-assets/<plugin>/<entry> (session
//      cookie; trusted packages only);
//   3. injects a CSP (`connect-src 'none'`, no remote scripts/styles) and the
//      host bootstrap into a `srcdoc` iframe sandboxed with `allow-scripts`
//      only (opaque origin — no host DOM / storage / cookie reach);
//   4. talks to the plugin over a MessageChannel port with `{v:1, kind, id}`
//      messages implementing the v1 Host RPC table (SPEC §3.6);
//   5. enforces first-frame / RPC timeouts, shows the unified error card
//      (canvasNotify) on failure, and falls back: next plugin viewer →
//      built-in viewer → text reader → hex preview (viewers/hex.js).
//
// Safety boundaries (authored rulings Q7/Q8/Q9):
//   - network: always blocked in v1 (CSP `connect-src 'none'`), even when a
//     viewer declares `permissions: ["network"]`;
//   - files: read-only access to the currently open file only (`file.read`);
//     writes are impossible; `host.export` downloads a NEW file;
//   - no `allow-same-origin`, `allow-forms`, `allow-popups` or top navigation.

import { t, getLocale } from './i18n.js';
import { renderCanvasError, dismissKind as dismissCanvasNoticeKind } from './canvasNotify.js';
import { nfViewerUrl } from './nfFileCache.js';
import { readCanvasSafeAreaEdges, observeCanvasSafeAreaEdges } from './viewers/shared.js';

const PROTOCOL_VERSION = 1;
/** First frame (plugin.rendered / plugin.error) deadline — SPEC §3.4: 10s. */
const FIRST_FRAME_TIMEOUT_MS = 10000;
/** Per-request RPC deadline enforced by the bootstrap — SPEC §3.4: 30s. */
const RPC_TIMEOUT_MS = 30000;
/** Max single chunk read — SPEC §3.5: ≤1MB per call. */
const MAX_CHUNK_BYTES = 1024 * 1024;
/** readFullFile cap — SPEC §3.5: ≤16MB. */
const MAX_FULL_FILE_BYTES = 16 * 1024 * 1024;
/** Absolute file cap for the byte leg — SPEC §3.4: default 64MB. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** Invalid-message budget before the frame is torn down. */
const MAX_PROTOCOL_VIOLATIONS = 20;
/** Plugin log ring buffer size (diagnostics only). */
const LOG_RING = 100;

/** CSP for every plugin frame: no network, inline script/style only, wasm allowed. */
const PLUGIN_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src blob: data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
].join('; ');

/** Design token bridge (SPEC §3.3): host CSS vars → plugin `--token` names. */
/** @type {Array<[string, string[]]>} */
const THEME_TOKEN_SOURCES = [
  ['--surface', ['--color-surface', '--color-bg']],
  ['--box', ['--color-bg', '--color-sidebar-bg', '--color-surface']],
  ['--line', ['--color-border']],
  ['--text', ['--color-text']],
  ['--text-sub', ['--color-text-muted', '--color-text-dim']],
  ['--accent', ['--color-primary']],
];

// ── Plugin viewer state (GET /api/plugins, cached) ──────────────────────────
/** @type {{ at: number, viewers: any[], openWith: Record<string, string> }} */
let viewerState = { at: 0, viewers: [], openWith: {} };
let viewerStateInFlight = null;
const VIEWER_STATE_TTL_MS = 15000;

/** Drop the cached plugin viewer index (after a toggle / prefs write / poll). */
export function invalidatePluginViewerCache() {
  viewerState = { at: 0, viewers: [], openWith: {} };
  viewerStateInFlight = null;
}

/** Viewers that may actually run (trusted ∧ executable ∧ enabled). */
function effectiveViewers() {
  return viewerState.viewers.filter((v) => v && v.effective === true);
}

/** First usable label string for the current locale. */
export function viewerLabel(viewer) {
  if (!viewer) return '';
  const label = viewer.label;
  if (typeof label === 'string' && label) return label;
  if (label && typeof label === 'object') {
    const loc = String(getLocale() || 'en').toLowerCase();
    const base = loc.split('-')[0];
    const pick = label[loc] || label[base] || label.en || label.zh || Object.values(label).find((x) => typeof x === 'string' && x);
    if (typeof pick === 'string' && pick) return pick;
  }
  return viewer.name || viewer.fullId || '';
}

/** The extension of a file name (lowercase, dot-prefixed) or ''. */
export function extensionOf(fileName) {
  const m = /\.([A-Za-z0-9]+)\s*$/.exec(String(fileName || ''));
  return m ? '.' + m[1].toLowerCase() : '';
}

async function loadPluginViewerState(force = false) {
  const now = Date.now();
  if (!force && viewerState.at && now - viewerState.at < VIEWER_STATE_TTL_MS) return viewerState;
  if (viewerStateInFlight) return viewerStateInFlight;
  viewerStateInFlight = (async () => {
    try {
      const res = await fetch('/api/plugins', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('plugins listing failed (' + res.status + ')');
      const data = await res.json();
      const viewers = [];
      for (const p of Array.isArray(data && data.plugins) ? data.plugins : []) {
        if (!p || p.trusted === false) continue;
        for (const v of Array.isArray(p.viewers) ? p.viewers : []) {
          if (v && typeof v === 'object') viewers.push({ ...v, plugin: v.plugin || p.name });
        }
      }
      const openWith = (data && data.viewerPrefs && data.viewerPrefs.openWith && typeof data.viewerPrefs.openWith === 'object')
        ? data.viewerPrefs.openWith
        : {};
      viewerState = { at: Date.now(), viewers, openWith };
      return viewerState;
    } catch {
      // A failed listing must not poison the cache: keep the previous state.
      return viewerState;
    } finally {
      viewerStateInFlight = null;
    }
  })();
  return viewerStateInFlight;
}

/** Priority order: priority desc → plugin name → viewer id (deterministic). */
function sortByPriority(list) {
  return list.slice().sort((a, b) => {
    const dp = (Number(b.priority) || 0) - (Number(a.priority) || 0);
    if (dp) return dp;
    const pn = String(a.plugin || '').localeCompare(String(b.plugin || ''));
    if (pn) return pn;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/**
 * Pick the plugin viewer for a file name / itemType.
 * Order (SPEC §3.2): user "open with" memory → plugin viewers by priority.
 * Returns { viewer, explicit } where explicit = itemType named the viewer.
 * @param {{ itemType?: string, fileName?: string }} [target]
 * @returns {Promise<{ viewer: any|null, explicit: boolean, requestedFullId: string }>}
 */
export async function resolvePluginViewerTarget({ itemType, fileName } = {}) {
  const state = await loadPluginViewerState();
  const itemT = String(itemType || '');
  if (itemT.startsWith('plugin:')) {
    const fullId = itemT.slice('plugin:'.length);
    const found = state.viewers.find((v) => v.fullId === fullId) || null;
    if (found && found.effective === true) return { viewer: found, explicit: true, requestedFullId: fullId };
    return { viewer: null, explicit: true, requestedFullId: fullId };
  }
  const ext = extensionOf(fileName);
  if (!ext) return { viewer: null, explicit: false, requestedFullId: '' };
  const pin = state.openWith && state.openWith[ext];
  if (pin === 'builtin') return { viewer: null, explicit: false, requestedFullId: '' };
  if (pin) {
    const pinned = state.viewers.find((v) => v.fullId === pin && v.effective === true);
    if (pinned) return { viewer: pinned, explicit: false, requestedFullId: '' };
  }
  const match = sortByPriority(effectiveViewers().filter((v) => Array.isArray(v.extensions) && v.extensions.includes(ext)))[0] || null;
  return { viewer: match, explicit: false, requestedFullId: '' };
}

/** Read the host theme tokens into a plain `{ '--token': value }` map. */
function collectThemeTokens() {
  const root = getComputedStyle(document.documentElement);
  /** @type {Record<string, string>} */
  const tokens = {};
  for (const [name, sources] of THEME_TOKEN_SOURCES) {
    let val = '';
    for (const src of sources) {
      val = root.getPropertyValue(src).trim();
      if (val) break;
    }
    if (val) tokens[name] = val;
  }
  if (tokens['--accent'] && !tokens['--accent-soft']) {
    tokens['--accent-soft'] = `color-mix(in srgb, ${tokens['--accent']} 18%, transparent)`;
  }
  return tokens;
}

function themeTokensCss(tokens) {
  const parts = [];
  for (const [k, v] of Object.entries(tokens || {})) parts.push(`${k}:${v}`);
  return parts.length ? `:root{${parts.join(';')}}` : '';
}

/** Canvas panel safe-area tokens (design-language `--cv-safe-*` 四边单源). */
const SAFE_AREA_TOKENS = ['--cv-safe-top', '--cv-safe-right', '--cv-safe-bottom', '--cv-safe-left'];

/**
 * Safe-area insets → CSS variable map for the plugin frame. Measured from the
 * pane through the same single-source probe the built-in viewers use
 * (`.canvas-viewer-safe-top` + `.cv-safe-pad`), so the plugin content clears the
 * Canvas top header, the corner FABs, the side edges and the bottom FAB band.
 * @param {HTMLElement} pane
 * @returns {Record<string, string>}
 */
function collectSafeAreaTokens(pane) {
  const edges = readCanvasSafeAreaEdges(pane);
  /** @type {Record<string, string>} */
  const tokens = {};
  tokens[SAFE_AREA_TOKENS[0]] = edges.top + 'px';
  tokens[SAFE_AREA_TOKENS[1]] = edges.right + 'px';
  tokens[SAFE_AREA_TOKENS[2]] = edges.bottom + 'px';
  tokens[SAFE_AREA_TOKENS[3]] = edges.left + 'px';
  return tokens;
}

function safeAreaTokensCss(tokens) {
  const parts = [];
  for (const [k, v] of Object.entries(tokens || {})) parts.push(`${k}:${v}`);
  return parts.length ? `:root{${parts.join(';')}}` : '';
}

/** Bootstrap injected into the plugin frame before any plugin script runs. */
function bootstrapScript() {
  return `<script>
(function(){
  'use strict';
  var V = ${PROTOCOL_VERSION};
  var RPC_TIMEOUT = ${RPC_TIMEOUT_MS};
  var port = null;
  var pending = new Map();
  var queue = [];
  var seq = 0;
  var initInfo = null;
  var initCbs = [];
  var themeCbs = [];
  var safeAreaCbs = [];
  var disposeCbs = [];
  var themeStyle = null;
  var safeAreaStyle = null;
  var safeAreaInfo = null;
  function genId(){ seq += 1; return 'p' + seq; }
  function postRaw(msg, transfer){ if (!port) { queue.push([msg, transfer || []]); return; } try { port.postMessage(msg, transfer || []); } catch (e) {} }
  function request(kind, payload) {
    return new Promise(function(resolve, reject){
      var id = genId();
      var timer = setTimeout(function(){ pending.delete(id); reject(new Error('RPC timeout: ' + kind)); }, RPC_TIMEOUT);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      postRaw({ v: V, kind: kind, id: id, payload: payload });
    });
  }
  function applyTheme(tokens) {
    if (!tokens) return;
    if (!themeStyle) { themeStyle = document.createElement('style'); themeStyle.id = 'nf-stand-theme'; (document.head || document.documentElement).appendChild(themeStyle); }
    var parts = [];
    for (var k in tokens) { if (Object.prototype.hasOwnProperty.call(tokens, k)) parts.push(k + ':' + tokens[k]); }
    themeStyle.textContent = ':root{' + parts.join(';') + '}';
  }
  function applySafeArea(tokens) {
    if (!tokens) return;
    safeAreaInfo = tokens;
    if (!safeAreaStyle) { safeAreaStyle = document.createElement('style'); safeAreaStyle.id = 'nf-stand-safe-area'; (document.head || document.documentElement).appendChild(safeAreaStyle); }
    var parts = [];
    for (var k in tokens) { if (Object.prototype.hasOwnProperty.call(tokens, k)) parts.push(k + ':' + tokens[k]); }
    safeAreaStyle.textContent = ':root{' + parts.join(';') + '}';
  }
  function handleMessage(data) {
    if (!data || typeof data !== 'object' || data.v !== V || typeof data.kind !== 'string') return;
    if (data.kind === 'reply') {
      var rec = pending.get(data.id);
      if (!rec) return;
      pending.delete(data.id); clearTimeout(rec.timer);
      if (data.ok) rec.resolve(data.payload); else rec.reject(new Error((data.error && data.error.message) || 'host error'));
      return;
    }
    if (data.kind === 'host.init') {
      initInfo = data.payload || {};
      if (initInfo.theme) applyTheme(initInfo.theme.tokens);
      if (initInfo.safeArea) applySafeArea(initInfo.safeArea.tokens);
      var cbs = initCbs.slice(); initCbs.length = 0;
      cbs.forEach(function(cb){ try { cb(initInfo); } catch (e) {} });
      return;
    }
    if (data.kind === 'host.theme') {
      if (data.payload) applyTheme(data.payload.tokens);
      themeCbs.forEach(function(cb){ try { cb(data.payload || {}); } catch (e) {} });
      return;
    }
    if (data.kind === 'host.safeArea') {
      if (data.payload && data.payload.tokens) applySafeArea(data.payload.tokens);
      safeAreaCbs.forEach(function(cb){ try { cb(data.payload || {}); } catch (e) {} });
      return;
    }
    if (data.kind === 'host.dispose') {
      disposeCbs.forEach(function(cb){ try { cb(); } catch (e) {} });
    }
  }
  window.addEventListener('message', function(e){
    var d = e.data;
    if (!d || typeof d !== 'object' || !d.__standViewerInit) return;
    if (port) return;
    port = e.ports && e.ports[0];
    if (!port) return;
    port.onmessage = function(ev){ handleMessage(ev.data); };
    var q = queue.slice(); queue.length = 0;
    q.forEach(function(it){ try { port.postMessage(it[0], it[1] || []); } catch (e) {} });
  });
  document.addEventListener('securitypolicyviolation', function(e){
    try { window.__standViewer.log('warn', 'csp-violation:' + (e.violatedDirective || '') + ':' + (e.blockedURI || '')); } catch (err) {}
  });
  window.__standViewer = {
    protocolVersion: V,
    ready: function(){ postRaw({ v: V, kind: 'plugin.ready', payload: {} }); },
    rendered: function(info){ postRaw({ v: V, kind: 'plugin.rendered', payload: info || {} }); },
    error: function(err){ postRaw({ v: V, kind: 'plugin.error', payload: { message: String((err && err.message) || err || 'error'), code: (err && err.code) || '' } }); },
    onInit: function(cb){ if (typeof cb !== 'function') return; if (initInfo) { try { cb(initInfo); } catch (e) {} } else initCbs.push(cb); },
    onTheme: function(cb){ if (typeof cb === 'function') themeCbs.push(cb); },
    onSafeArea: function(cb){ if (typeof cb !== 'function') return; if (safeAreaInfo) { try { cb({ tokens: safeAreaInfo }); } catch (e) {} } else safeAreaCbs.push(cb); },
    onDispose: function(cb){ if (typeof cb === 'function') disposeCbs.push(cb); },
    getFileInfo: function(){ return request('host.getFileInfo', {}); },
    readFullFile: function(){ return request('host.readFullFile', {}); },
    readFileChunk: function(offset, length){ return request('host.readFileChunk', { offset: offset, length: length }); },
    readAsset: function(path){ return request('host.readAsset', { path: path }); },
    export: function(opts){ return request('host.export', opts || {}); },
    exportFile: function(opts){ return request('host.export', opts || {}); },
    copyText: function(text){ return request('host.copyText', { text: String(text == null ? '' : text) }); },
    openExternal: function(url){ return request('host.openExternal', { url: String(url || '') }); },
    log: function(level, message){ postRaw({ v: V, kind: 'host.log', payload: { level: String(level || 'info'), message: String(message == null ? '' : message) } }); }
  };
  // Handshake hello: the host answers with the port transfer (__standViewerInit).
  // Driven by the frame itself so the host never gambles on which document the
  // iframe load event belongs to (about:blank vs srcdoc).
  try { window.parent.postMessage({ __standViewerHello: true, v: V }, '*'); } catch (e) {}
})();
<\/script>`;
}

/** Inject CSP meta + theme/safe-area styles + bootstrap right after the entry's <head ...>. */
function buildSrcdoc(entryHtml, themeCss, safeAreaCss) {
  const headAdd =
    `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_CSP}">`
    + `<style id="nf-stand-theme-init">${themeCss}</style>`
    + `<style id="nf-stand-safe-area-init">${safeAreaCss}</style>`
    // Default Canvas panel safe-area base: body content starts below the Canvas
    // header / corner FABs and above the bottom FAB band. Entry CSS loaded later
    // in <head> wins on equal specificity; entries that own their layout consume
    // the `--cv-safe-*` variables directly (examples/vcd-viewer).
    + `<style id="nf-stand-safe-area-base">html{box-sizing:border-box}body{box-sizing:border-box;padding:var(--cv-safe-top,0px) var(--cv-safe-right,0px) var(--cv-safe-bottom,0px) var(--cv-safe-left,0px)}</style>`
    + bootstrapScript();
  const html = String(entryHtml || '');
  const headMatch = /<head[^>]*>/i.exec(html);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + headAdd + html.slice(at);
  }
  const htmlMatch = /<html[^>]*>/i.exec(html);
  if (htmlMatch) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return html.slice(0, at) + '<head>' + headAdd + '</head>' + html.slice(at);
  }
  return '<!DOCTYPE html><html><head>' + headAdd + '</head><body>' + html + '</body></html>';
}

function baseNameOf(p) {
  return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

/** Truncate an error message for the card (never includes file content). */
function safeErrorText(err) {
  const msg = String((err && err.message) || err || 'viewer error');
  return msg.length > 160 ? msg.slice(0, 157) + '…' : msg;
}

/**
 * Render a plugin viewer into a pane.
 * Returns true when this module took ownership of the pane (rendered a plugin
 * viewer or performed the plugin fallback chain); false = no plugin viewer
 * applies and the caller should run the normal built-in rendering path.
 *
 * @param {HTMLElement} pane
 * @param {any} ctx viewer context (itemType, content, absPath, fileName, size, …)
 * @param {{ itemType?: string, fileName?: string, viewer?: any, skipPlugins?: boolean }} [opts]
 * @returns {Promise<boolean>}
 */
export async function renderPluginViewer(pane, ctx, opts = {}) {
  if (!pane) return false;
  const itemType = String(opts.itemType != null ? opts.itemType : (ctx.itemType || ''));
  const fileName = opts.fileName || ctx.fileName || ctx.remotePath || ctx.absPath || '';
  // Remote/pointer files keep the built-in path in M1 (the plugin host's byte
  // leg reads local /api/nf-file paths only; text content still flows when local).
  if (ctx.device && ctx.remotePath) return false;

  let target;
  if (opts.viewer) target = { viewer: opts.viewer, explicit: false, requestedFullId: opts.viewer.fullId };
  else target = await resolvePluginViewerTarget({ itemType, fileName });

  const explicit = target.explicit;
  if (!target.viewer || target.viewer.effective !== true) {
    if (!explicit) return false;
    // Explicit `plugin:<plugin>/<id>` but the viewer is disabled/blocked/gone →
    // fall back (SPEC §3.8): next plugin viewer → built-in → hex/download.
    pane.dataset.pluginViewerState = 'fallback';
    await renderPluginFallback(pane, ctx, { tried: target.requestedFullId ? [target.requestedFullId] : [], skipPlugins: opts.skipPlugins === true });
    return true;
  }

  const viewer = target.viewer;
  const plugin = viewer.plugin;
  pane.dataset.pluginViewer = viewer.fullId || '';
  pane.dataset.pluginViewerState = 'loading';

  const teardownFns = [];
  let done = false;
  let protocolViolations = 0;
  let cspViolations = 0;
  /** @type {string[]} */
  const logRing = [];
  /** @type {any} */ (pane).__nfPluginViewerLogs = logRing;
  const fileName0 = baseNameOf(fileName) || baseNameOf(ctx.absPath) || 'file';
  const ext = extensionOf(fileName0 || fileName);
  const binary = viewer.binary === true;
  const permissions = Array.isArray(viewer.permissions) ? viewer.permissions : ['file.read'];
  const fileSize = Number.isFinite(ctx.size) && ctx.size > 0
    ? ctx.size
    : (typeof ctx.content === 'string' ? ctx.content.length : 0);
  const fileInfo = {
    name: fileName0,
    ext,
    size: fileSize,
    mime: (Array.isArray(viewer.mimeTypes) && viewer.mimeTypes[0]) || '',
    binary,
    readOnly: true,
  };
  /** Shared text source (local text files carry content on ctx). */
  const textSource = (!binary && typeof ctx.content === 'string') ? ctx.content : '';
  /** @type {Uint8Array|null} */
  let bytesCache = null;

  async function loadBytes() {
    if (bytesCache) return bytesCache;
    if (fileInfo.size > MAX_FILE_BYTES) {
      throw Object.assign(new Error('file exceeds the 64MB plugin viewer limit'), { code: 'FILE_TOO_LARGE' });
    }
    const url = await nfViewerUrl({ absPath: ctx.absPath || null, objectUrl: ctx.objectUrl || null, size: ctx.size || 0 });
    if (!url) throw new Error('file bytes unavailable');
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('file read failed (' + res.status + ')');
    bytesCache = new Uint8Array(await res.arrayBuffer());
    return bytesCache;
  }

  function teardown() {
    if (done) return;
    done = true;
    for (const fn of teardownFns.splice(0)) {
      try { fn(); } catch { /* teardown must not throw */ }
    }
  }
  /** @type {any} */ (pane)._nfViewerDispose = () => teardown();

  // Fetch the entry HTML (session cookie; trusted packages only).
  let entryHtml = '';
  try {
    if (!viewer.entry) throw new Error('viewer has no executable entry');
    const entryPath = String(viewer.entry).split('/').map(encodeURIComponent).join('/');
    const res = await fetch(`/api/plugin-assets/${encodeURIComponent(plugin)}/${entryPath}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('entry fetch failed (' + res.status + ')');
    entryHtml = await res.text();
    if (!entryHtml || !entryHtml.trim()) throw new Error('entry HTML is empty');
  } catch (err) {
    teardown();
    showPluginViewerError(pane, ctx, viewer, 'load', err);
    return true;
  }

  // Snapshot the current page CSS variables into design tokens for the frame.
  let tokens = collectThemeTokens();
  const themeCss = themeTokensCss(tokens);
  // Canvas panel safe-area insets (--cv-safe-* 四边单源) measured from the pane;
  // pushed into the frame so plugin content lays out inside the content area.
  let safeAreaTokens = collectSafeAreaTokens(pane);
  const safeAreaCss = safeAreaTokensCss(safeAreaTokens);
  const srcdoc = buildSrcdoc(entryHtml, themeCss, safeAreaCss);

  // Build the sandboxed frame (opaque origin: allow-scripts only).
  const iframe = document.createElement('iframe');
  iframe.className = 'plugin-viewer-frame';
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('title', viewerLabel(viewer));
  iframe.dataset.pluginViewer = viewer.fullId || '';
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = 'none';
  iframe.style.display = 'block';

  const channel = new MessageChannel();
  const hostPort = channel.port1;
  let frameAlive = true;

  const reply = (id, payload, transfer) => {
    if (!frameAlive) return;
    try {
      hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'reply', id, ok: true, payload: payload || {} }, transfer || []);
    } catch { /* dead port */ }
  };
  const replyError = (id, err) => {
    if (!frameAlive) return;
    const message = safeErrorText(err);
    const code = (err && err.code) ? String(err.code) : '';
    hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'reply', id, ok: false, error: { message, code } });
  };

  function hostThemeTokens() {
    return collectThemeTokens();
  }
  function pushTheme() {
    if (!frameAlive) return;
    tokens = hostThemeTokens();
    hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'host.theme', payload: { tokens } });
  }
  const themeObserver = new MutationObserver(() => pushTheme());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', pushTheme);
  teardownFns.push(() => {
    themeObserver.disconnect();
    if (mq && typeof mq.removeEventListener === 'function') mq.removeEventListener('change', pushTheme);
  });

  let safeAreaKey = JSON.stringify(safeAreaTokens);
  function pushSafeArea() {
    if (!frameAlive) return;
    const next = collectSafeAreaTokens(pane);
    const key = JSON.stringify(next);
    if (key === safeAreaKey) return;
    safeAreaKey = key;
    safeAreaTokens = next;
    hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'host.safeArea', payload: { tokens: next } });
  }
  // Pane inline style carries --canvas-bottom-clearance (published asynchronously
  // by observeBottomClearance), body class flips desktop↔mobile, panel class
  // changes the header band — the shared observer folds all of them into one rAF.
  const stopSafeAreaObserver = observeCanvasSafeAreaEdges(pane, () => pushSafeArea());
  teardownFns.push(stopSafeAreaObserver);

  let deadlineTimer = null;
  function clearDeadline() {
    if (deadlineTimer !== null) { clearTimeout(deadlineTimer); deadlineTimer = null; }
  }
  teardownFns.push(clearDeadline);
  teardownFns.push(() => {
    frameAlive = false;
    try { hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'host.dispose', payload: {} }); } catch { /* dead */ }
    try { hostPort.close(); } catch { /* noop */ }
    try { channel.port2.close(); } catch { /* noop */ }
    try { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch { /* noop */ }
  });

  function showError(err) {
    if (done) return;
    clearDeadline();
    teardown();
    showPluginViewerError(pane, ctx, viewer, 'runtime', err);
  }

  function violation() {
    protocolViolations += 1;
    if (protocolViolations > MAX_PROTOCOL_VIOLATIONS) {
      showError(new Error('protocol violation limit reached'));
    }
  }

  // Host RPC handlers (SPEC §3.6). Every handler replies through the port.
  async function handleHostRequest(kind, id, payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    try {
      if (kind === 'host.getFileInfo') {
        reply(id, fileInfo);
        return;
      }
      if (kind === 'host.readFullFile') {
        if (!permissions.includes('file.read')) throw Object.assign(new Error('file.read permission not declared'), { code: 'PERMISSION_DENIED' });
        if (binary) {
          const bytes = await loadBytes();
          if (bytes.byteLength > MAX_FULL_FILE_BYTES) {
            throw Object.assign(new Error('file exceeds 16MB (use readFileChunk)'), { code: 'FILE_TOO_LARGE' });
          }
          const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          reply(id, { data: buf }, [buf]);
        } else if (textSource) {
          if (textSource.length > MAX_FULL_FILE_BYTES) {
            throw Object.assign(new Error('file exceeds 16MB (use readFileChunk)'), { code: 'FILE_TOO_LARGE' });
          }
          reply(id, { text: textSource });
        } else if (ctx.absPath || ctx.objectUrl) {
          const bytes = await loadBytes();
          if (bytes.byteLength > MAX_FULL_FILE_BYTES) {
            throw Object.assign(new Error('file exceeds 16MB (use readFileChunk)'), { code: 'FILE_TOO_LARGE' });
          }
          reply(id, { text: new TextDecoder('utf-8').decode(bytes) });
        } else {
          reply(id, { text: '' });
        }
        return;
      }
      if (kind === 'host.readFileChunk') {
        if (!permissions.includes('file.read')) throw Object.assign(new Error('file.read permission not declared'), { code: 'PERMISSION_DENIED' });
        const offset = Math.max(0, Math.floor(Number(p.offset) || 0));
        const length = Math.max(0, Math.min(MAX_CHUNK_BYTES, Math.floor(Number(p.length) || 0)));
        if (binary) {
          const bytes = await loadBytes();
          const slice = bytes.slice(offset, offset + length);
          const buf = slice.buffer.byteLength === slice.byteLength
            ? slice.buffer
            : slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          reply(id, { data: buf, offset, length: slice.byteLength }, [buf]);
        } else if (textSource || !(ctx.absPath || ctx.objectUrl)) {
          const src = textSource || '';
          reply(id, { text: src.slice(offset, offset + length), offset });
        } else {
          const bytes = await loadBytes();
          const chunk = new TextDecoder('utf-8').decode(bytes.slice(offset, offset + length));
          reply(id, { text: chunk, offset });
        }
        return;
      }
      if (kind === 'host.readAsset') {
        const rel = String(p.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
        if (!rel || rel.startsWith('/') || rel.split('/').some((seg) => !seg || seg === '..') || !rel.startsWith('viewers/')) {
          throw Object.assign(new Error('asset path must be relative under viewers/'), { code: 'PATH_DENIED' });
        }
        const url = `/api/plugin-assets/${encodeURIComponent(plugin)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('asset fetch failed (' + res.status + ')');
        const buf = await res.arrayBuffer();
        reply(id, { data: buf }, [buf]);
        return;
      }
      if (kind === 'host.export') {
        if (!permissions.includes('export')) throw Object.assign(new Error('export permission not declared'), { code: 'PERMISSION_DENIED' });
        const outName = baseNameOf(p.name) || 'export.bin';
        const mime = String(p.mime || 'application/octet-stream');
        const data = p.data != null ? p.data : '';
        const blob = new Blob([data], { type: mime });
        const url = URL.createObjectURL(blob);
        try {
          const a = document.createElement('a');
          a.href = url;
          a.download = outName;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
        } finally {
          setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* noop */ } }, 1000);
        }
        reply(id, { ok: true });
        return;
      }
      if (kind === 'host.copyText') {
        const text = String(p.text == null ? '' : p.text);
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand('copy'); } finally { ta.remove(); }
        }
        reply(id, {});
        return;
      }
      if (kind === 'host.openExternal') {
        if (!permissions.includes('openExternal')) throw Object.assign(new Error('openExternal permission not declared'), { code: 'PERMISSION_DENIED' });
        let parsed;
        try { parsed = new URL(String(p.url || '')); } catch { throw Object.assign(new Error('invalid URL'), { code: 'BAD_URL' }); }
        if (parsed.protocol !== 'https:') throw Object.assign(new Error('only https links may be opened'), { code: 'BAD_URL' });
        const ok = typeof window.confirm === 'function' ? window.confirm(t('plugins.viewerOpenExternalConfirm', { url: parsed.href })) : true;
        if (ok) window.open(parsed.href, '_blank', 'noopener,noreferrer');
        reply(id, { ok });
        return;
      }
      throw Object.assign(new Error('unknown host method: ' + kind), { code: 'UNKNOWN_METHOD' });
    } catch (err) {
      replyError(id, err);
    }
  }

  function handleHostLog(payload) {
    const level = String((payload && payload.level) || 'info');
    const message = String((payload && payload.message) || '');
    logRing.push(`${level}: ${message}`);
    if (logRing.length > LOG_RING) logRing.shift();
    if (message.startsWith('csp-violation:')) {
      cspViolations += 1;
      pane.dataset.pluginViewerCspViolations = String(cspViolations);
      console.warn('[plugin-viewer] CSP violation:', message);
    }
  }

  function onPortMessage(ev) {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.v !== PROTOCOL_VERSION || typeof msg.kind !== 'string') {
      violation();
      return;
    }
    const kind = msg.kind;
    if (kind === 'plugin.ready') return;
    if (kind === 'plugin.rendered') {
      if (done) return;
      clearDeadline();
      pane.dataset.pluginViewerState = 'rendered';
      return;
    }
    if (kind === 'plugin.error') {
      const message = (msg.payload && msg.payload.message) || 'plugin reported an error';
      showError(new Error(safeErrorText(message)));
      return;
    }
    if (kind === 'host.log') {
      handleHostLog(msg.payload);
      return;
    }
    if (kind.startsWith('host.')) {
      void handleHostRequest(kind, msg.id, msg.payload);
      return;
    }
    // Unknown kinds are dropped and counted (SPEC §3.3).
    violation();
  }
  hostPort.onmessage = onPortMessage;
  teardownFns.push(() => { hostPort.onmessage = null; });

  // Handshake: the injected bootstrap announces itself (__standViewerHello);
  // the host answers with the port transfer (__standViewerInit) and host.init.
  // Build the payload at handshake time (not when the frame is created): pane
  // safe-area/theme observers may already have published updated tokens before
  // the iframe announces itself, and a stale snapshot would overwrite them.
  function buildInitPayload() {
    return {
      protocolVersion: PROTOCOL_VERSION,
      hostVersion: (/** @type {any} */ (window).__NF_CLIENT_VERSION__) || '',
      locale: getLocale(),
      theme: { tokens },
      safeArea: { tokens: safeAreaTokens },
      file: fileInfo,
      viewer: { id: viewer.id, fullId: viewer.fullId, plugin, label: viewerLabel(viewer) },
      permissions,
    };
  }
  let initSent = false;
  function onFrameHello(ev) {
    if (!frameAlive || initSent) return;
    if (ev.source !== iframe.contentWindow) return;
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.__standViewerHello !== true) return;
    initSent = true;
    try {
      if (iframe.contentWindow) {
        // Re-read the pane right before announcing (bottom clearance may land
        // between renderPluginViewer start and the iframe's first hello).
        const fresh = collectSafeAreaTokens(pane);
        if (JSON.stringify(fresh) !== JSON.stringify(safeAreaTokens)) {
          safeAreaTokens = fresh;
          safeAreaKey = JSON.stringify(fresh);
        }
        iframe.contentWindow.postMessage({ __standViewerInit: true }, '*', [channel.port2]);
        hostPort.postMessage({ v: PROTOCOL_VERSION, kind: 'host.init', payload: buildInitPayload() });
      }
    } catch (err) {
      showError(err);
    }
  }
  window.addEventListener('message', onFrameHello);
  teardownFns.push(() => window.removeEventListener('message', onFrameHello));
  // First-frame deadline: the plugin must call rendered() (or error()) in time.
  deadlineTimer = setTimeout(() => {
    if (!done && frameAlive) showError(new Error(t('plugins.viewerTimeout')));
  }, FIRST_FRAME_TIMEOUT_MS);

  // srcdoc is set before insertion so the frame loads the plugin document
  // directly (never an intermediate about:blank document).
  iframe.srcdoc = srcdoc;
  pane.replaceChildren(iframe);
  return true;
}

/**
 * Unified plugin viewer error card (SPEC §3.8): no file content leaks into the
 * card; actions = open with default (remembered), retry, disable this viewer.
 */
function showPluginViewerError(pane, ctx, viewer, phase, err) {
  if (!pane || !pane.isConnected) return;
  const label = viewerLabel(viewer) || (viewer && viewer.fullId) || '';
  const fileName = ctx.fileName || ctx.remotePath || ctx.absPath || '';
  pane.dataset.pluginViewerState = 'error';
  const title = phase === 'load'
    ? t('plugins.viewerLoadError', { message: safeErrorText(err) })
    : t('plugins.viewerErrorTitle', { message: safeErrorText(err) });
  const ext = extensionOf(fileName) || extensionOf(ctx.absPath);
  renderCanvasError(pane, {
    kind: 'viewer-error',
    tone: 'error',
    title,
    detail: label ? `${label} · ${baseNameOf(fileName) || fileName}` : (baseNameOf(fileName) || fileName),
    attrs: { 'data-nf-error': '1', 'data-plugin-viewer-error': (viewer && viewer.fullId) || '1' },
    actions: [
      {
        label: t('plugins.viewerOpenDefault'),
        attrs: { 'data-plugin-viewer-open-default': '1' },
        onClick: () => {
          if (!pane.isConnected) return;
          rememberOpenWithBuiltin(ext);
          dismissCanvasNoticeKind('viewer-error', pane);
          void renderPluginFallback(pane, ctx, { tried: [(viewer && viewer.fullId) || ''], skipPlugins: true });
        },
      },
      {
        label: t('plugins.viewerRetry'),
        attrs: { 'data-plugin-viewer-retry': '1' },
        onClick: () => {
          if (!pane.isConnected) return;
          dismissCanvasNoticeKind('viewer-error', pane);
          void renderPluginViewer(pane, ctx, { viewer, itemType: ctx.itemType || '' });
        },
      },
      {
        label: t('plugins.viewerDisable'),
        attrs: { 'data-plugin-viewer-disable': '1' },
        onClick: () => {
          if (!pane.isConnected) return;
          dismissCanvasNoticeKind('viewer-error', pane);
          disableViewer(viewer).then(() => renderPluginFallback(pane, ctx, {
            tried: [(viewer && viewer.fullId) || ''],
            skipPlugins: false,
          })).catch(() => {});
        },
      },
    ],
  });
}

async function rememberOpenWithBuiltin(ext) {
  if (!ext) return;
  try {
    await fetch('/api/plugins/viewer-prefs/open-with', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ext, viewer: 'builtin' }),
    });
    invalidatePluginViewerCache();
  } catch { /* remembering is best-effort */ }
}

async function disableViewer(viewer) {
  if (!viewer || !viewer.plugin || !viewer.id) return;
  try {
    await fetch(`/api/plugins/${encodeURIComponent(viewer.plugin)}/viewers/${encodeURIComponent(viewer.id)}/toggle`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
  } catch { /* best-effort; the fallback still runs */ }
  invalidatePluginViewerCache();
}

/**
 * Fallback chain (SPEC §3.8 / Q10): next plugin viewer by priority → built-in
 * viewer (by extension) → text reader → hex preview → download card.
 * @param {HTMLElement} pane
 * @param {any} ctx
 * @param {{ tried?: string[], skipPlugins?: boolean }} [opts]
 */
export async function renderPluginFallback(pane, ctx, opts = {}) {
  if (!pane || !pane.isConnected) return;
  const tried = new Set((opts.tried || []).filter(Boolean));
  const fileName = ctx.fileName || ctx.remotePath || ctx.absPath || '';
  if (!opts.skipPlugins) {
    const state = await loadPluginViewerState();
    const ext = extensionOf(fileName) || extensionOf(ctx.absPath);
    const pin = state.openWith && state.openWith[ext];
    if (ext && pin !== 'builtin') {
      const next = sortByPriority(effectiveViewers().filter((v) =>
        Array.isArray(v.extensions) && v.extensions.includes(ext) && !tried.has(v.fullId)
      ))[0] || null;
      if (next) {
        tried.add(next.fullId);
        const handled = await renderPluginViewer(pane, ctx, { viewer: next, itemType: '' });
        if (handled) return;
      }
    }
  }
  pane.dataset.pluginViewerState = 'fallback';
  // Built-in fallback lives in fileViewers.js (single renderer entry); dynamic
  // import keeps the static module graph acyclic.
  try {
    const fv = await import('./fileViewers.js');
    if (typeof fv.renderBuiltinFallback === 'function') {
      await fv.renderBuiltinFallback(pane, ctx);
      return;
    }
  } catch (err) {
    console.warn('Built-in fallback unavailable:', err);
  }
  renderCanvasError(pane, {
    kind: 'viewer-fallback',
    tone: 'info',
    title: t('plugins.viewerLoadFailed'),
    detail: baseNameOf(fileName) || fileName,
    attrs: { 'data-plugin-viewer-fallback': '1' },
    actions: [],
  });
}

/** Test/diagnostic hook: last plugin log ring for a pane (kept on the pane). */
export function pluginViewerLogs(pane) {
  return (pane && /** @type {any} */ (pane).__nfPluginViewerLogs) || [];
}
