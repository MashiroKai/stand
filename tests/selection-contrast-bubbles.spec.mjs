#!/usr/bin/env node
// selection-contrast-bubbles.spec.mjs — 我方绿泡选中态对比度实测探针
// （2026-12-23 21:55 作者报障「多选自己的文字看不见…我的气泡是绿色的，然后多选的
//   那个框也是绿色的，就完全看不到了」）。
//
// 根因：base.css 全局 `::selection` 底色 = 2026-12-17 裁定 C 的历史浅绿 42% 浅染
// `color-mix(in srgb, var(--st-bubble-user) 42%, transparent)`；我方气泡底 =
// glass.css「气泡归属方底色单点」的 `--nf-bub-ours-bg` = 97% `--color-bubble-user`
// ——同一枚 #95ec69 自染自 ⇒ 选区高亮 vs 气泡底 = 1.0:1，选框不可见。亮暗两档
// 同病（气泡绿两档同值；正文墨两档皆深字）。
//
// 修复（base.css「Own-bubble selection contrast」块）：我方绿泡面（.bubble 缺省 /
// .dropbox-msg-bubble）反转气泡自身令牌对 —— 选区底 = --nf-bub-ours-ink、
// 选区字 = --color-bubble-user；白/染色角色（theirs/ai/peer/injected）恢复裁定 C
// 全局浅染 + color: inherit。静态门禁 = scripts/check-caret-selection-green.mjs G5。
//
// 本探针用真 CSS（base/chat/stand-tokens/design-system/sapphire/glass，index.html
// 同序）装配静态夹具，真 Chromium 读数：
//   A1 我方绿泡 + dropbox 我方面（亮/暗）：选区底 vs 气泡底 ≥ 3:1（选框可见）
//                                                       且 选区字 vs 选区底 ≥ 4.5:1
//   A2 白泡角色 .ai / .peer（亮/暗）：选区字 vs 选区底（合成后）≥ 4.0:1 可读下限，
//      选框 wash 读数照实打印（裁定 C 观感，不设硬阈值）
//   A3 输入框 / 搜索框：全局浅染仍在（选区底非透明），读数照实打印
// 每面按 主题×面 截图（<prefix>-<theme>-<surface>.png）。
//
// 改前红跑法（负控）：临时目录装 HEAD 版 base.css + 现树其余 css，
//   `git show <base>:src/main/resources/web/css/base.css > /tmp/css/base.css`
//   后 `node tests/selection-contrast-bubbles.spec.mjs --css-dir=<tmp>/css` ⇒ 期望
//   只挂 A1（改前 1.0:1）。改后同命令指回真 css 目录 ⇒ 0 红。
//
// 运行：node tests/selection-contrast-bubbles.spec.mjs [--css-dir=<dir>] [--shots-dir=<dir>] [--prefix=<tag>]
// 退出码：0 = 全绿；1 = 有红；2 = 环境错误。

import { chromium } from 'playwright';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS_DIR = resolve(HERE, '../src/main/resources/web/css');

const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const cssDir = resolve(arg('css-dir', CSS_DIR));
const shotsDir = resolve(arg('shots-dir', resolve(HERE, '../evidence/selection-contrast-bubbles/shots')));
const prefix = arg('prefix', 'after');
mkdirSync(shotsDir, { recursive: true });

// ── 夹具：真 CSS + 三类气泡 + 两个输入面 ────────────────────────────────────
// 类名 = 真装配链输出：主会话 user 行 `bubble user ours`（bubbleClass('user')）、
// ai 行 `bubble ai ours`（bubbleClass('ai')，白面来自 glass.css `.bubble.ai`）、
// 会话窗对方行 `fm-msg-bubble bubble peer theirs`（fmBubbleRowClass(bubbleClass('peer'))）、
// dropbox 我方 `.dropbox-msg .dropbox-msg-bubble`（glass.css 同一块点名）。
const CSS_FILES = ['base.css', 'chat.css', 'stand-tokens.css', 'design-system.css', 'sapphire.css', 'glass.css'];
const links = CSS_FILES
  .map((f) => `<link rel="stylesheet" href="${pathToFileURL(join(cssDir, f)).href}">`)
  .join('\n  ');
const html = `<!doctype html><html lang="zh" data-theme="THEME"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${links}
  <style>
    /* 中性壳：① 不复用应用 #chat/.row 容器类（真容器规则会拉伸夹具盒）；
       ② body { display:block } —— 应用 body 是 flex 容器，夹具子项会被拉满视口高；
       ③ 类名 = 真装配链输出：主会话 mainBubbleClass('user'/'ai') 输出 bubble user / bubble ai
       （不带归属类），会话窗 fmBubbleRowClass(bubbleClass('peer')) 输出
       fm-msg-bubble bubble peer theirs。 */
    body { background: var(--color-bg); color: var(--color-text); margin: 0; padding: 24px; display: block; }
    .fc-wrap { display: flex; width: 560px; }
    .fc-wrap.fc-end { justify-content: flex-end; }
    .fc-wrap + .fc-wrap { margin-top: 12px; }
    .dropbox-msg { width: 560px; margin-top: 12px; }
    #composer, #search { width: 400px; font-size: 14px; padding: 8px; margin-top: 16px; display: block; }
  </style>
</head><body>
  <div class="fc-wrap fc-end"><div class="bubble user" data-bubble-side="ours" id="bub-user"><p id="t-user">我们这方绿色气泡的多选文字 self selection sample 你好世界</p></div></div>
  <div class="fc-wrap"><div class="bubble ai" data-bubble-side="theirs" id="bub-ai"><p id="t-ai">对方白色气泡 assistant white bubble sample 多选读数</p></div></div>
  <div class="fc-wrap"><div class="fm-msg-bubble bubble peer theirs" data-bubble-side="theirs" id="bub-peer"><p id="t-peer">会话窗对方气泡 peer theirs sample 多选读数</p></div></div>
  <div class="dropbox-msg out" id="dropbox"><div class="dropbox-msg-bubble" id="bub-dropbox"><p id="t-dropbox">dropbox 我方绿泡多选文字 dropbox out bubble sample</p></div></div>
  <textarea id="composer" rows="2">输入框可选文字 input surface sample 多选</textarea>
  <input id="search" type="text" value="搜索框可选文字 search field sample 多选">
</body></html>`;

// ── WCAG 对比度读数 ────────────────────────────────────────────────────────
function lum({ r, g, b }) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}
function parseColor(str) {
  const s = (str || '').trim();
  let m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  // Chromium computes color-mix() to CSS Color 4 形态：color(srgb 0.584 0.925 0.412 / 0.42)
  m = /color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/.exec(s);
  if (m) {
    return {
      r: parseFloat(m[1]) * 255,
      g: parseFloat(m[2]) * 255,
      b: parseFloat(m[3]) * 255,
      a: m[4] !== undefined ? parseFloat(m[4]) : 1,
    };
  }
  return { raw: s, r: 0, g: 0, b: 0, a: 0, unparsed: true };
}
function over(fg, bg) {
  const a = fg.a ?? 1;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}
const hex = ({ r, g, b }) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// ── 主流程 ─────────────────────────────────────────────────────────────────
const tmpDir = mkdtempSync(join(tmpdir(), 'sel-contrast-'));
const fixturePath = (theme) => join(tmpDir, `fixture-${theme}.html`);
const failures = [];
const pass = [];
const check = (id, cond, detail) => (cond ? pass.push(`${id} ${detail}`) : failures.push(`${id} ${detail}`));

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
    writeFileSync(fixturePath(theme), html.replace('THEME', theme), 'utf8');
    await page.goto(pathToFileURL(fixturePath(theme)).href);
    await page.bringToFront();

    const bodyBg = parseColor(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
    const surfaces = [
      { key: 'user', bubble: '#bub-user', text: '#t-user', kind: 'ours' },
      { key: 'dropbox', bubble: '#bub-dropbox', text: '#t-dropbox', kind: 'ours' },
      { key: 'ai', bubble: '#bub-ai', text: '#t-ai', kind: 'role' },
      { key: 'peer', bubble: '#bub-peer', text: '#t-peer', kind: 'role' },
      { key: 'composer', bubble: '#composer', text: '#composer', kind: 'input' },
      { key: 'search', bubble: '#search', text: '#search', kind: 'input' },
    ];

    for (const s of surfaces) {
      await page.evaluate(({ bubble, text }) => {
        const r = document.createRange();
        r.selectNodeContents(document.querySelector(text));
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        document.querySelector(bubble).scrollIntoView({ block: 'center' });
      }, s);
      const rd = await page.evaluate(({ bubble, text }) => {
        const bub = document.querySelector(bubble);
        const txt = document.querySelector(text);
        const selCs = getComputedStyle(txt, '::selection');
        const bubBg = getComputedStyle(bub).backgroundColor;
        return {
          selBg: selCs.backgroundColor,
          selFg: selCs.color,
          bubBg,
          bubBgToken: getComputedStyle(bub).backgroundImage === 'none' ? bubBg : getComputedStyle(bub).backgroundImage,
          elemColor: getComputedStyle(txt).color,
        };
      }, s);
      const selBg = parseColor(rd.selBg);
      const selFg = parseColor(rd.selFg);
      const bubBgRaw = parseColor(rd.bubBg);
      const bubBg = bubBgRaw.a < 1 ? over(bubBgRaw, bodyBg) : { r: bubBgRaw.r, g: bubBgRaw.g, b: bubBgRaw.b };
      const selBgEff = selBg.a < 1 ? over(selBg, bubBg) : { r: selBg.r, g: selBg.g, b: selBg.b };
      const cBox = contrast(lum(selBgEff), lum(bubBg));          // 选框 vs 气泡底
      const cText = contrast(lum(selFg ?? { r: 0, g: 0, b: 0 }), lum(selBgEff)); // 选区字 vs 选区底
      const line = `${theme}/${s.key}: selBg=${rd.selBg}(合成 ${hex(selBgEff)}) selFg=${rd.selFg} | 框vs泡=${cBox.toFixed(2)}:1 字vs框=${cText.toFixed(2)}:1 | 泡底=${rd.bubBg}`;
      console.log(`  ${line}`);
      if (process.env.SEL_DEBUG) {
        const dbg = await page.evaluate(({ text }) => {
          const el = document.querySelector(text);
          const chain = [];
          let n = el;
          while (n && n.nodeType === 1) {
            chain.push(`${n.tagName}.${String(n.className).slice(0, 44)} color=${getComputedStyle(n).color}`);
            n = n.parentElement;
          }
          return { chain, selFg: getComputedStyle(el, '::selection').color };
        }, s);
        console.log(`  [dbg] ${theme}/${s.key}: ${JSON.stringify(dbg)}`);
      }
      await page.locator(s.bubble).screenshot({ path: join(shotsDir, `${prefix}-${theme}-${s.key}.png`) });

      if (s.kind === 'ours') {
        check(`A1 ${theme}/${s.key}`, cBox >= 3, `选框可见 ≥3:1（实测 ${cBox.toFixed(2)}:1）`);
        check(`A1 ${theme}/${s.key}`, cText >= 4.5, `选区字可读 ≥4.5:1（实测 ${cText.toFixed(2)}:1）`);
      } else if (s.kind === 'role') {
        check(`A2 ${theme}/${s.key}`, cText >= 4.0, `选区字可读 ≥4.0:1 下限（实测 ${cText.toFixed(2)}:1）`);
      } else {
        check(`A3 ${theme}/${s.key}`, selBg && selBg.a > 0.05, `选区高亮在（非透明，实测 ${rd.selBg}）`);
      }
    }
    await page.close();
  }
} catch (e) {
  console.error(`selection-contrast-bubbles: ERROR — ${e && e.stack || e}`);
  process.exit(2);
} finally {
  await browser.close();
}

for (const p of pass) console.log(`PASS ${p}`);
for (const f of failures) console.log(`FAIL ${f}`);
console.log(`\nselection-contrast-bubbles[${prefix}]: ${failures.length === 0 ? 'PASS' : 'RED'} — shots: ${shotsDir}`);
process.exit(failures.length === 0 ? 0 : 1);
