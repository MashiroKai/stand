// clipboard-image-paste.test.mjs — 复制会话带图消息 → 剪贴板恢复腿（copied-image-message 批 2026-12-21）。
// 覆盖：pasteDrop 提取（HTML <img> → 来源，chrome 图排除/实体解码/去重）、
// clipboardImages 取字节（nf-file 票据自愈 / 外部代理 / data: / 非图拒绝）、
// 正文插回、bindComposerPaste 路由（Files 优先 → 图源恢复 → 纯文本）与编排腿计数。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 上游模块链（uploader → deviceScope → branding → brand）在 brand.js 顶层读
// window.__BRAND__（injected || fallback，undefined 走 fallback）——node 环境先
// 补最小全局再动态 import（生产代码零改动；i18n 已在 clipboardImages 内懒加载）。
globalThis.window = globalThis.window || {};
globalThis.localStorage = globalThis.localStorage || {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const {
  decodeHtmlEntities,
  imageSourcesFromHtml,
  extractClipboardImageSources,
  bindComposerPaste,
} = await import('../../src/main/resources/web/js/input/pasteDrop.js');
const {
  classifyImageSource,
  externalProxyUrl,
  byteUrlForSource,
  fetchImageSourceFiles,
  insertPlainTextIntoInput,
  attachClipboardImageSources,
} = await import('../../src/main/resources/web/js/input/clipboardImages.js');

// ── 提取腿 ────────────────────────────────────────────────────────────────────

test('decodeHtmlEntities: named + numeric entities decode, unknown preserved', () => {
  assert.equal(decodeHtmlEntities('a&amp;b'), 'a&b');
  assert.equal(decodeHtmlEntities('&#39;x&#x2F;y'), "'x/y");
  assert.equal(decodeHtmlEntities('plain'), 'plain');
  assert.equal(decodeHtmlEntities('&unknown;'), '&unknown;');
  assert.equal(decodeHtmlEntities(null), '');
});

test('imageSourcesFromHtml: nf-file img extracted with entities decoded and path resolved', () => {
  const html = '<div><img class="nf-zoom-img" src="/api/nf-file?path=%2Fuploads%2Fa%20b.png&amp;ticket=t1" alt="图"></div>';
  assert.deepEqual(imageSourcesFromHtml(html), [
    { src: '/api/nf-file?path=%2Fuploads%2Fa%20b.png&ticket=t1', path: '/uploads/a b.png' },
  ]);
});

test('imageSourcesFromHtml: data-nf-md-path attribute wins (ledger blob heal key)', () => {
  const html = '<img src="blob:https://app.local/uuid-1" data-nf-md-path="/up/pic.png">';
  assert.deepEqual(imageSourcesFromHtml(html), [{ src: 'blob:https://app.local/uuid-1', path: '/up/pic.png' }]);
});

test('imageSourcesFromHtml: chrome images excluded (avatar / aria-hidden / tiny icon / open-app icon)', () => {
  const html = [
    '<img class="agent-avatar-logo-img" src="/logo.png">',
    '<img aria-hidden="true" src="/deco.png">',
    '<img src="/i.png" width="16" height="16">',
    '<img src="/api/project-open-apps/123/icon">',
  ].join('');
  assert.deepEqual(imageSourcesFromHtml(html), []);
});

test('imageSourcesFromHtml: dedupe by src, skip src-less streaming intermediates', () => {
  const html = [
    '<img class="nf-zoom-img" src="/api/nf-file?path=%2Fa.png&amp;ticket=t">',
    '<img class="nf-zoom-img" src="/api/nf-file?path=%2Fa.png&amp;ticket=t">',
    '<img data-nf-keep-src="x">',
  ].join('');
  assert.equal(imageSourcesFromHtml(html).length, 1);
});

test('extractClipboardImageSources: reads text/html flavor of a fake paste event', () => {
  const e = {
    clipboardData: {
      getData: (type) => (type === 'text/html'
        ? '<img class="nf-zoom-img" src="/api/nf-file?path=%2Fb.png&amp;ticket=t2">'
        : ''),
    },
  };
  assert.equal(extractClipboardImageSources(e).length, 1);
  assert.deepEqual(extractClipboardImageSources({ clipboardData: { getData: () => '' } }), []);
});

// ── 分类 / 字节 URL ───────────────────────────────────────────────────────────

test('classifyImageSource + byteUrlForSource: data/blob/external/nf-file/internal/relative', () => {
  assert.equal(classifyImageSource('data:image/png;base64,AA'), 'data');
  assert.equal(classifyImageSource('blob:https://x/y'), 'blob');
  assert.equal(classifyImageSource('https://ext.example/a.png'), 'external');
  assert.equal(classifyImageSource('/api/nf-file?path=%2Fa.png'), 'nf-file');
  assert.equal(classifyImageSource('/api/other'), 'internal');
  assert.equal(classifyImageSource('uploads/a.png'), 'relative');

  assert.equal(externalProxyUrl('https://ext.example/a.png'), '/api/link/img?u=' + encodeURIComponent('https://ext.example/a.png'));
  assert.equal(byteUrlForSource('https://ext.example/a.png'), externalProxyUrl('https://ext.example/a.png'));
  assert.equal(byteUrlForSource('blob:https://x/y', 'https://app.local/'), 'blob:https://x/y');
  assert.equal(byteUrlForSource('/api/nf-file?path=%2Fa.png', 'https://app.local/'), 'https://app.local/api/nf-file?path=%2Fa.png');
  assert.equal(byteUrlForSource('uploads/a.png', 'https://app.local/chat'), 'https://app.local/uploads/a.png'); // URL 语义：相对基准是 <base> 的目录
});

// ── 取字节腿 ──────────────────────────────────────────────────────────────────

function fakeResponse({ ok = true, status = 200, contentType = 'image/png', bytes = 5 } = {}) {
  return {
    ok,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    blob: async () => ({ size: bytes, type: contentType }),
  };
}

function stubFileCtor() {
  const made = [];
  class FakeFile {
    constructor(parts, name, opts) {
      this.name = name;
      this.type = (opts && opts.type) || '';
      this.size = parts.reduce((n, p) => n + (p.size || 0), 0);
      made.push(this);
    }
  }
  FakeFile.made = made;
  return FakeFile;
}

test('fetchImageSourceFiles: nf-file ok → File named from path basename with mime', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return fakeResponse({ contentType: 'image/png' }); };
  const FileCtor = stubFileCtor();
  const { files, failures } = await fetchImageSourceFiles(
    [{ src: '/api/nf-file?path=%2Fuploads%2Fpic%20one.png&ticket=t', path: '/uploads/pic one.png' }],
    { fetchImpl, FileCtor, locationHref: 'https://app.local/' },
  );
  assert.equal(failures.length, 0);
  assert.equal(files.length, 1);
  assert.equal(calls[0], 'https://app.local/api/nf-file?path=%2Fuploads%2Fpic%20one.png&ticket=t');
  assert.equal(files[0].name, 'pic one.png');
  assert.equal(files[0].type, 'image/png');
  assert.equal(FileCtor.made.length, 1);
});

test('fetchImageSourceFiles: nf-file 401 → reMint once → retry on fresh URL succeeds', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return calls.length === 1 ? fakeResponse({ ok: false, status: 401 }) : fakeResponse({});
  };
  const reMintImpl = async (path) => '/api/nf-file?path=' + encodeURIComponent(path) + '&ticket=fresh';
  const { files, failures } = await fetchImageSourceFiles(
    [{ src: '/api/nf-file?path=%2Fa.png&ticket=stale', path: '/a.png' }],
    { fetchImpl, reMintImpl, FileCtor: stubFileCtor(), locationHref: 'https://app.local/' },
  );
  assert.equal(failures.length, 0);
  assert.equal(files.length, 1);
  assert.deepEqual(calls, [
    'https://app.local/api/nf-file?path=%2Fa.png&ticket=stale',
    '/api/nf-file?path=%2Fa.png&ticket=fresh',
  ]);
});

test('fetchImageSourceFiles: nf-file 401 + failed reMint → counted failure (never silent)', async () => {
  const fetchImpl = async () => fakeResponse({ ok: false, status: 401 });
  const { files, failures } = await fetchImageSourceFiles(
    [{ src: '/api/nf-file?path=%2Fa.png', path: '/a.png' }],
    { fetchImpl, reMintImpl: async () => '', FileCtor: stubFileCtor(), locationHref: 'https://app.local/' },
  );
  assert.equal(files.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].reason, 'remint-failed');
});

test('fetchImageSourceFiles: external goes through same-origin /api/link/img proxy', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return fakeResponse({ contentType: 'image/jpeg' }); };
  const { files } = await fetchImageSourceFiles(
    [{ src: 'https://ext.example/a.jpg', path: '' }],
    { fetchImpl, FileCtor: stubFileCtor() },
  );
  assert.deepEqual(calls, ['/api/link/img?u=' + encodeURIComponent('https://ext.example/a.jpg')]);
  assert.equal(files[0].type, 'image/jpeg');
});

test('fetchImageSourceFiles: non-image content-type / empty body / 404 → failures', async () => {
  const FileCtor = stubFileCtor();
  const html = await fetchImageSourceFiles([{ src: 'https://ext.example/page', path: '' }],
    { fetchImpl: async () => fakeResponse({ contentType: 'text/html' }), FileCtor });
  assert.equal(html.failures[0].reason, 'not-image: text/html');

  const empty = await fetchImageSourceFiles([{ src: 'https://ext.example/a.png', path: '' }],
    { fetchImpl: async () => fakeResponse({ bytes: 0 }), FileCtor });
  assert.equal(empty.failures[0].reason, 'empty-body');

  const missing = await fetchImageSourceFiles([{ src: 'https://ext.example/a.png', path: '' }],
    { fetchImpl: async () => fakeResponse({ ok: false, status: 404 }), FileCtor });
  assert.equal(missing.failures[0].reason, 'http-404');
});

// ── 正文插回 ──────────────────────────────────────────────────────────────────

function stubInput(value, selStart, selEnd) {
  const events = [];
  return {
    value,
    selectionStart: selStart,
    selectionEnd: selEnd,
    setRangeText(text, start, end, mode) {
      this._last = [text, start, end, mode];
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
    },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    dispatchEvent(ev) { events.push(ev); },
    events,
  };
}

test('insertPlainTextIntoInput: inserts at cursor, moves caret, fires one input event', () => {
  const input = stubInput('hello world', 5, 5);
  assert.equal(insertPlainTextIntoInput(input, ' XY '), true);
  assert.equal(input._last[3], 'end');
  assert.equal(input.value, 'hello XY  world');
  assert.equal(input.selectionStart, 9);
  assert.equal(input.events.length, 1);
  assert.equal(input.events[0].bubbles, true);
  assert.equal(insertPlainTextIntoInput(input, ''), false);
});

// ── bindComposerPaste 路由 ────────────────────────────────────────────────────

function fakeInputWithPaste() {
  const listeners = {};
  return {
    addEventListener(name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
    fire(e) { (listeners.paste || []).forEach((fn) => fn(e)); },
  };
}

function fakePasteEvent({ items = [], html = '', text = '' } = {}) {
  return {
    _prevented: false,
    _stopped: false,
    preventDefault() { this._prevented = true; },
    stopPropagation() { this._stopped = true; },
    clipboardData: {
      items,
      getData: (type) => (type === 'text/html' ? html : (type === 'text/plain' ? text : '')),
    },
  };
}

test('bindComposerPaste: Files item wins over html image sources (existing path untouched)', () => {
  const input = fakeInputWithPaste();
  const fileItem = { kind: 'file', getAsFile: () => ({ name: 'shot.png', type: 'image/png' }) };
  let onFiles = 0;
  let onImages = 0;
  bindComposerPaste(input, {
    stopPropagation: true,
    onFiles: (files) => { onFiles += files.length; },
    onImageSources: () => { onImages += 1; },
  });
  const e = fakePasteEvent({ items: [fileItem], html: '<img src="/api/nf-file?path=%2Fa.png">' });
  input.fire(e);
  assert.equal(onFiles, 1);
  assert.equal(onImages, 0);
  assert.equal(e._prevented, true);
});

test('bindComposerPaste: html images without Files → onImageSources with sources + text, default paste blocked', () => {
  const input = fakeInputWithPaste();
  let seen = null;
  bindComposerPaste(input, {
    stopPropagation: true,
    onFiles: () => assert.fail('onFiles must not fire'),
    onImageSources: (e, sources, text) => { seen = { sources, text, e }; },
  });
  const e = fakePasteEvent({ html: '<img class="nf-zoom-img" src="/api/nf-file?path=%2Fa.png">', text: '正文' });
  input.fire(e);
  assert.ok(seen);
  assert.equal(seen.sources.length, 1);
  assert.equal(seen.text, '正文');
  assert.equal(e._prevented, true);
  assert.equal(e._stopped, true);
});

test('bindComposerPaste: plain text (no images) falls through to onTextPaste', () => {
  const input = fakeInputWithPaste();
  let textSeen = '';
  bindComposerPaste(input, {
    onFiles: () => assert.fail('onFiles must not fire'),
    onImageSources: () => assert.fail('onImageSources must not fire'),
    onTextPaste: (_e, text) => { textSeen = text; },
  });
  const e = fakePasteEvent({ text: '只有文字' });
  input.fire(e);
  assert.equal(textSeen, '只有文字');
  assert.equal(e._prevented, false);
});

// ── 编排腿 ────────────────────────────────────────────────────────────────────

test('attachClipboardImageSources: files attached, text inserted, notice + failure counts visible', async () => {
  const attached = [];
  const notices = [];
  const errors = [];
  const input = stubInput('前', 1, 1);
  const fetchImpl = async (url) => (url.includes('bad')
    ? fakeResponse({ ok: false, status: 404 })
    : fakeResponse({ contentType: 'image/png' }));
  const res = await attachClipboardImageSources({
    sources: [
      { src: '/api/nf-file?path=%2Fok1.png', path: '/ok1.png' },
      { src: 'https://ext.example/bad', path: '' },
      { src: 'blob:https://x/ok2', path: '' },
    ],
    text: '正文',
    input,
    onFiles: (file) => attached.push(file.name),
    onNotice: (msg) => notices.push(msg),
    onError: (msg) => errors.push(msg),
    fetchEnv: { fetchImpl, FileCtor: stubFileCtor(), locationHref: 'https://app.local/', now: () => 1234567890 },
    tImpl: (key, params) => `${key}:${params ? params.n : ''}`,
  });
  assert.deepEqual(attached, ['ok1.png', 'clipboard-image-1234567890.png']); // blob UUID 无扩展名 ⇒ 时间戳兜底名
  assert.equal(input.value, '前正文');
  assert.deepEqual(notices, ['input.pasteImagesAttached:2']);
  assert.deepEqual(errors, ['input.pasteImagesFailed:1']);
  assert.equal(res.files.length, 2);
  assert.equal(res.failures.length, 1);
});

test('attachClipboardImageSources: filter drops count as lost (never silent)', async () => {
  const attached = [];
  const errors = [];
  await attachClipboardImageSources({
    sources: [{ src: 'https://ext.example/a.png', path: '' }],
    onFiles: (file) => attached.push(file),
    onError: (msg) => errors.push(msg),
    filter: () => false,
    fetchEnv: { fetchImpl: async () => fakeResponse({}), FileCtor: stubFileCtor() },
    tImpl: (key, params) => `${key}:${params ? params.n : ''}`,
  });
  assert.equal(attached.length, 0);
  assert.deepEqual(errors, ['input.pasteImagesFailed:1']);
});
