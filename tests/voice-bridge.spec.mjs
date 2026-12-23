// voice-bridge.spec.mjs — voiceEngine 壳内原生麦克风桥腿（ShellBridge mic*）。
//
// 背景（2026-12-23 续令「语音球也要一起修」）：独立 App 把控制台页加载在
// http://<局域网IP>:6138 —— 非安全上下文里 navigator.mediaDevices 不存在，
// 云转写腿的 getUserMedia（voiceEngine.cloudStart）起不来。修法 = 桥存在时走
// recordingCapture.openBridgeMicSession（与录音面板同一套 mic* 契约，不另设
// 第二接口）：原生 16k 单声道 PCM16 分块（250ms）→ 解码 Float32 → 复用整条
// 切片/WS 转写管线（onMicChunk 自算 RMS 供 orb 音量，云腿单一电源不变）。
//
// Harness（与 voice-dedupe.spec.mjs 同款）：真 index.html 起临时静态服务，
// fake Capacitor.ShellBridge（micStart/micStop/micCancel/addListener）+ fake
// WebSocket；桥块由测试驱动器按实时推进（切段判据看墙钟）。钉四件事：
//   ① 桥腿全链路：micStart(16k/单声道/250ms) → 桥块 → WS transcribe（合法
//      16k 单声道 WAV）→ 转写答案落输入框 → stop 走 micCancel；
//   ② micStart 权限拒绝 → 可读报错、不进录音态、无后续原生调用；
//   ③ 旧版 App（ShellBridge 无 micStart）+ 浏览器采集面 → Web 腿照旧（零变化），
//      桥零调用；
//   ④ 浏览器（无 Capacitor）→ 纯 Web 腿照旧（voice-dedupe 已钉，这里不重复）。
//
// Run: npx playwright test tests/voice-bridge.spec.mjs

import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'src', 'main', 'resources', 'web');
const MIME = {
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const file = join(WEB, p === '/' ? 'index.html' : p);
        const data = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404); res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let server, port, base;

test.beforeAll(async () => {
  ({ server, port } = await startServer());
  base = `http://127.0.0.1:${port}`;
});
test.afterAll(async () => { server.close(); });

/**
 * Injected before any app script.
 * - legacyApp=true  → ShellBridge 只留 info/probe（旧版 App，无 micStart）
 * - webAudio=true   → 装 FakeAC + navigator.mediaDevices（浏览器形态；App 形态
 *   刻意两者皆无——桥分支先于 getUserMedia 判定，等价非安全上下文）
 */
async function injectBridgeMocks(page, { legacyApp = false, webAudio = false } = {}) {
  await page.addInitScript(({ legacyApp, webAudio }) => {
    // ── Fake WebSocket: captures outgoing frames, exposes incoming dispatch ──
    class FakeWS {
      constructor(url) {
        this.url = url; this.readyState = 1;
        FakeWS.instance = this; FakeWS.sent = FakeWS.sent || [];
        queueMicrotask(() => {
          this.onopen && this.onopen({});
          this.onmessage && this.onmessage({ data: JSON.stringify({
            type: 'configData',
            config: JSON.stringify({ features: { voice: true } }),
            configured: true, onboarding: 'done', models: [], defaults: {},
          }) });
        });
      }
      send(d) { FakeWS.sent.push(d); }
      close() { this.readyState = 3; }
    }
    FakeWS.OPEN = 1;
    window.WebSocket = FakeWS;

    // ── Fake Capacitor ShellBridge（App 壳桥；无桥时页面侧特征探测落空）──
    class FakeBridge {
      constructor() {
        this.calls = [];
        this.listeners = new Map();
        this.chunkSamples = 0;
        this.ok = true;
        this.seq = 0;
      }
      async micStart(opts) {
        this.calls.push(['micStart', opts]);
        if (!this.ok) return { ok: false, error: this.err || 'permission-denied' };
        this.chunkSamples = Number(opts && opts.chunkSamples) || 0;
        return { ok: true };
      }
      async micPause() { this.calls.push(['micPause']); return { ok: true }; }
      async micResume() { this.calls.push(['micResume']); return { ok: true }; }
      async micStop() { this.calls.push(['micStop']); return { ok: true, samples: 0, durationS: 0, chunks: 0 }; }
      async micCancel() { this.calls.push(['micCancel']); return { ok: true }; }
      addListener(ev, fn) {
        const arr = this.listeners.get(ev) || [];
        arr.push(fn);
        this.listeners.set(ev, arr);
        return Promise.resolve({ remove: () => {
          const a = this.listeners.get(ev) || [];
          const i = a.indexOf(fn);
          if (i >= 0) a.splice(i, 1);
        } });
      }
      emit(ev, data) { for (const fn of (this.listeners.get(ev) || [])) fn(data); }
    }
    const bridge = new FakeBridge();
    if (legacyApp) bridge.micStart = undefined; // 旧版 App：只有 info/probe（own 覆盖原型方法；typeof 判探测落空）
    window.Capacitor = { Plugins: { ShellBridge: bridge } };

    // ── Web 腿的浏览器采集面（仅 legacyApp 场景安装）──
    if (webAudio) {
      class FakeAC {
        constructor() { this.sampleRate = 48000; this.destination = {}; }
        createMediaStreamSource() { return { connect() {} }; }
        createScriptProcessor() {
          const p = { onaudioprocess: null, connect() {}, disconnect() {} };
          FakeAC.processor = p;
          return p;
        }
        createGain() { return { gain: { value: 1 }, connect() {} }; }
        close() { return Promise.resolve(); }
      }
      window.AudioContext = FakeAC;
      if (!navigator.mediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', { value: {} });
      }
      navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
      window.__voice = {
        async audio(seconds) {
          const proc = FakeAC.processor;
          if (!proc) throw new Error('no audio processor (dictation not started?)');
          const chunkMs = (4096 / 48000) * 1000;
          const n = Math.ceil((seconds * 1000) / chunkMs);
          for (let k = 0; k < n; k++) {
            if (!proc.onaudioprocess) return;
            proc.onaudioprocess({
              inputBuffer: { getChannelData: () => { const a = new Float32Array(4096); a.fill(0.3); return a; } },
            });
            await new Promise((r) => setTimeout(r, chunkMs + 10));
          }
        },
      };
    }

    // ── Bridge 腿测试驱动 ──
    window.__vbridge = {
      pushChunk(seconds = 0.25, level = 0.3) {
        const n = Math.round(16000 * seconds);
        const bytes = new Uint8Array(n * 2);
        const dv = new DataView(bytes.buffer);
        for (let i = 0; i < n; i++) dv.setInt16(i * 2, Math.round(level * 32767), true);
        let bin = '';
        const CH = 0x8000;
        for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
        const payload = { seq: bridge.seq++, samples: n, durationMs: Math.round(seconds * 1000), b64: btoa(bin) };
        bridge.emit('micChunk', payload);
        return payload;
      },
      bridge() { return bridge; },
      sentFrames() { return (FakeWS.sent || []).map((s) => { try { return JSON.parse(s); } catch { return s; } }); },
      wsIncoming(msg) {
        const w = FakeWS.instance;
        if (!w || !w.onmessage) throw new Error('no ws onmessage wired');
        w.onmessage({ data: JSON.stringify(msg) });
      },
    };
  }, { legacyApp, webAudio });
}

/** Boot the real app; dismiss first-run onboarding if it shows. */
async function boot(page, opts = {}) {
  await injectBridgeMocks(page, opts);
  await page.goto(base + '/');
  await page.waitForSelector('#input', { timeout: 20000 });
  const skip = page.locator('#ob-skip');
  if (await skip.isVisible({ timeout: 1500 }).catch(() => false)) {
    await skip.click();
    await page.locator('.onboarding-overlay').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  }
}

const clickMic = (page) => page.locator('#voice-btn').click();
const boxValue = (page) => page.locator('#input').inputValue();

/** Enable the cloud STT path at runtime (state.stt.sttConfigured). */
const enableCloud = (page) =>
  page.evaluate(async () => {
    const m = await import('/js/state.js');
    m.default.stt = { sttConfigured: true };
  });

const waitRecording = (page) =>
  page.waitForFunction(() => document.getElementById('voice-btn').classList.contains('recording'), null, { timeout: 5000 });

const bridgeCalls = (page) => page.evaluate(() => window.__vbridge.bridge().calls.map((c) => c[0]));

/** Push `times` × `seconds` bridge chunks in REAL time（切段判据看墙钟）。 */
const push = (page, times, seconds = 0.25) => page.evaluate(async ({ times, seconds }) => {
  for (let k = 0; k < times; k++) {
    window.__vbridge.pushChunk(seconds);
    await new Promise((r) => setTimeout(r, seconds * 1000 + 10));
  }
}, { times, seconds });

const wsFeed = (page, msg) => page.evaluate((m) => window.__vbridge.wsIncoming(m), msg);

// ============================================================
// 壳内原生桥腿 — 云转写（App WebView 形态：无 Web 采集面）
// ============================================================

test.describe('voice bridge — cloud STT over ShellBridge mic*', () => {
  test('桥块 → 切片 → WS transcribe（16k 单声道 WAV）→ 转写落输入框；stop 走 micCancel', async ({ page }) => {
    await boot(page);
    await enableCloud(page);

    await clickMic(page);
    await waitRecording(page);
    // 原生起录参数：16k / 单声道 / 250ms 块
    const started = await page.evaluate(() => window.__vbridge.bridge().calls[0]);
    expect(started[0]).toBe('micStart');
    expect(started[1].sampleRate).toBe(16000);
    expect(started[1].channels).toBe(1);
    expect(started[1].chunkSamples).toBe(4000);

    await push(page, 10); // ~2.5s 实时 → 2s 硬切 → 段 1 已在 wire 上
    const frames = await page.evaluate(() => window.__vbridge.sentFrames());
    const seg = frames.find((f) => f.type === 'transcribe');
    expect(seg).toBeTruthy();
    expect(seg.language).toBe('zh-CN');
    // audio = 合法 16k 单声道 PCM WAV（桥 PCM16 → Float32 → 切片 → WAV 全链路）
    const wav = Uint8Array.from(atob(seg.audio), (c) => c.charCodeAt(0));
    const dv = new DataView(wav.buffer);
    const tag = (o, l) => { let s = ''; for (let i = 0; i < l; i++) s += String.fromCharCode(dv.getUint8(o + i)); return s; };
    expect(tag(0, 4)).toBe('RIFF');
    expect(tag(8, 4)).toBe('WAVE');
    expect(dv.getUint16(22, true)).toBe(1);      // mono
    expect(dv.getUint32(24, true)).toBe(16000);  // 16k

    await wsFeed(page, { type: 'transcription', text: '前段' });
    await expect(page.locator('#input')).toHaveValue('前段'); // live interim

    await clickMic(page); // stop
    await expect(page.locator('#input')).toHaveValue('前段'); // re-hung, still once
    await wsFeed(page, { type: 'transcription', text: '尾巴' }); // tail answer → finalize
    const v = await boxValue(page);
    expect(v).toBe('前段尾巴 ');
    const calls = await bridgeCalls(page);
    expect(calls).toContain('micCancel');   // 桥腿收尾 = 原生 cancel（无 Web 资源可拆）
  });

  test('micStart 权限拒绝 → 不进录音态、无后续原生调用（用户可读报错由 UI 层渲染）', async ({ page }) => {
    await boot(page);
    await enableCloud(page);
    await page.evaluate(() => { window.__vbridge.bridge().ok = false; });

    await clickMic(page);
    await page.waitForTimeout(500);
    const recording = await page.evaluate(() => document.getElementById('voice-btn').classList.contains('recording'));
    expect(recording).toBe(false);
    expect(await bridgeCalls(page)).toEqual(['micStart']);
  });
});

// ============================================================
// 旧版 App / 纯浏览器降级 — Web 腿零变化（桥零调用）
// ============================================================

test.describe('voice bridge — legacy app / browser fallback', () => {
  test('旧壳（无 micStart）+ 浏览器采集面：Web 腿照旧出 transcribe，桥零调用', async ({ page }) => {
    await boot(page, { legacyApp: true, webAudio: true });
    await enableCloud(page);

    await clickMic(page);
    await waitRecording(page);
    await page.evaluate((s) => window.__voice.audio(s), 2.6); // 真实节拍推 48k 假帧
    const frames = await page.evaluate(() => window.__vbridge.sentFrames());
    expect(frames.find((f) => f.type === 'transcribe')).toBeTruthy();
    expect(await bridgeCalls(page)).toEqual([]); // 旧壳桥零调用（无 micStart 可调）
  });
});
