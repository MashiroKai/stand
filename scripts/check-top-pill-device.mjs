#!/usr/bin/env node
// #5102 顶部胶囊分端规范 + CU/BU「查看」按需出现 静态门禁（S1 / S2 / S3 / S5）。
// 规范正文：design-language/references/frontend/top-pill-spec.md
// 用法：node scripts/check-top-pill-device.mjs [--root=<dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

function argRoot(argv) {
  const hit = argv.find((a) => a.startsWith('--root='));
  return hit ? path.resolve(hit.slice('--root='.length)) : DEFAULT_ROOT;
}

function walk(dir, re, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, re, out);
    else if (entry.isFile() && re.test(entry.name)) out.push(full);
  }
  return out;
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 解析 CSS 顶层规则块（selector → body），用于 S1。 */
function cssRules(css) {
  const clean = stripCssComments(css);
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    rules.push({ selector: m[1].trim(), body: m[2] });
  }
  return rules;
}

/** 从 HTML/JS 源码中抽取携带 data-pill-item 的胶囊按钮（同标签内属性）。 */
function extractPillItems(source, label, errors) {
  const items = [];
  // 逐标签扫描：data-pill-item / data-pill-priority 出现在同一元素属性区
  const tagRe = /<(button|div)\b[^>]*>/g;
  let m;
  let totalButtons = 0;
  while ((m = tagRe.exec(source))) {
    const tag = m[0];
    const isPillBtn = /class="[^"]*\bbot-pill-btn\b/.test(tag);
    if (isPillBtn) totalButtons += 1;
    const itemM = tag.match(/data-pill-item="([^"]+)"/);
    if (!itemM) continue;
    const prioM = tag.match(/data-pill-priority="([^"]+)"/);
    items.push({ item: itemM[1], priority: prioM ? Number(prioM[1]) : NaN, tag });
  }
  // JS 模板字符串内联按钮（chatChrome.js）不是 <tag ...> 实体解析：单独按 data-pill-item 行抽取
  const inlineRe = /data-pill-item="([a-z-]+)"\s+data-pill-priority="(\d+)"/g;
  while ((m = inlineRe.exec(source))) {
    items.push({ item: m[1], priority: Number(m[2]), tag: 'inline' });
  }
  // 去重（HTML 扫描与内联扫描可能重叠同一字符串不适用于 HTML 文件）
  const seen = new Set();
  const dedup = [];
  for (const it of items) {
    const k = `${it.item}:${it.priority}`;
    if (seen.has(k)) continue;
    seen.add(k);
    dedup.push(it);
  }
  for (const it of dedup) {
    if (!Number.isFinite(it.priority) || it.priority <= 0) {
      errors.push(`S3 ${label}: 胶囊项 ${it.item} 缺少有效 data-pill-priority`);
    }
  }
  return { items: dedup, totalButtons };
}

export function runTopPillDeviceAudit(rootDir = DEFAULT_ROOT) {
  const errors = [];
  const webRoot = path.join(rootDir, 'src', 'main', 'resources', 'web');
  const cssDir = path.join(webRoot, 'css');
  const htmlPath = path.join(webRoot, 'index.html');
  const chatChromePath = path.join(webRoot, 'js', 'mobile', 'chatChrome.js');
  const sessionWatchPath = path.join(webRoot, 'js', 'main', 'sessionLiveWatch.js');
  const botModeJsPath = path.join(webRoot, 'js', 'botMode.js');
  const specPath = path.join(rootDir, 'design-language', 'references', 'frontend', 'top-pill-spec.md');

  if (!fs.existsSync(specPath)) {
    errors.push('缺少 design-language/references/frontend/top-pill-spec.md（分端规范正文）');
  }

  // ── S1：CSS 中不得存在未限设备作用域的顶部胶囊数量截断规则 ─────────────────
  for (const file of walk(cssDir, /\.css$/)) {
    const css = fs.readFileSync(file, 'utf8');
    for (const rule of cssRules(css)) {
      if (!/\.bot-topbar-pill\b/.test(rule.selector)) continue;
      const sel = rule.selector.replace(/\s+/g, ' ');
      if (!/:nth-child\s*\(\s*(?:n\s*\+\s*4|4)/.test(sel)) continue;
      const hides = /display\s*:\s*none|visibility\s*:\s*hidden/.test(rule.body);
      if (!hides) continue;
      const scopedMobile = /(^|,)\s*body\.mobile-layer\b/.test(sel);
      if (!scopedMobile) {
        errors.push(`S1 ${path.relative(rootDir, file)}: 未限设备作用域的顶部胶囊数量截断规则（${sel}）——分端规则见 top-pill-spec §1`);
      }
    }
  }

  // ── S2/S3：分端登记表（data-pill-item / data-pill-priority）───────────────
  if (!fs.existsSync(htmlPath)) errors.push('缺少 src/main/resources/web/index.html');
  const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';

  // 桌面 bot 胶囊：截取 #bot-topbar-pill 容器段
  const deskPillMatch = html.match(/<div[^>]*id="bot-topbar-pill"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*id="header-actions-pill"/);
  const deskItems = [];
  if (deskPillMatch) {
    const btnRe = /<button\b[^>]*>/g;
    let bm;
    while ((bm = btnRe.exec(deskPillMatch[1]))) {
      const tag = bm[0];
      const itemM = tag.match(/data-pill-item="([^"]+)"/);
      const prioM = tag.match(/data-pill-priority="([^"]+)"/);
      if (!/\bbot-pill-btn\b/.test(tag)) continue;
      if (!itemM || !prioM) {
        errors.push('S3 index.html #bot-topbar-pill: 存在未携带 data-pill-item / data-pill-priority 的 .bot-pill-btn');
        continue;
      }
      deskItems.push({ item: itemM[1], priority: Number(prioM[1]) });
    }
  } else {
    errors.push('S2 index.html: 未找到 #bot-topbar-pill 桌面胶囊容器');
  }

  // 手机端胶囊（chatChrome.js 内联 HTML 字符串）
  const chatChrome = fs.existsSync(chatChromePath) ? fs.readFileSync(chatChromePath, 'utf8') : '';
  if (!chatChrome) errors.push('缺少 src/main/resources/web/js/mobile/chatChrome.js');
  const mobileItems = [];
  {
    const btnRe = /<button\b[^>]*class="[^"]*\bbot-pill-btn\b[^"]*"[^>]*>/g;
    let bm;
    while ((bm = btnRe.exec(chatChrome))) {
      const tag = bm[0];
      const itemM = tag.match(/data-pill-item="([^"]+)"/);
      const prioM = tag.match(/data-pill-priority="([^"]+)"/);
      if (!itemM || !prioM) {
        errors.push('S3 chatChrome.js: 存在未携带 data-pill-item / data-pill-priority 的手机胶囊 .bot-pill-btn');
        continue;
      }
      mobileItems.push({ item: itemM[1], priority: Number(prioM[1]) });
    }
  }
  // 去重（bot pill 与 temp pill 共享同一批 item 名）
  const uniqMobile = [];
  const seen = new Set();
  for (const it of mobileItems) {
    if (seen.has(it.item)) continue;
    seen.add(it.item);
    uniqMobile.push(it);
  }

  // 条件项 live-view（sessionLiveWatch.js 动态创建）
  const sessionWatch = fs.existsSync(sessionWatchPath) ? fs.readFileSync(sessionWatchPath, 'utf8') : '';
  if (!sessionWatch) errors.push('缺少 src/main/resources/web/js/main/sessionLiveWatch.js');
  const hasLiveViewItem = /data-pill-item['"]?\s*,\s*['"]live-view['"]/.test(sessionWatch) || /data-pill-item="live-view"/.test(sessionWatch);
  if (!hasLiveViewItem) {
    errors.push('S3 sessionLiveWatch.js: 缺少条件项 live-view 的 data-pill-item 登记');
  }
  if (!/data-pill-priority['"]?\s*,\s*['"]1['"]/.test(sessionWatch) && !/data-pill-priority="1"/.test(sessionWatch)) {
    errors.push('S3 sessionLiveWatch.js: live-view 缺少 data-pill-priority="1"（P1）');
  }
  // 条件项谓词登记：必须消费 liveView 投影的 visible / active / viewable（不得自造显示条件）
  if (!/liveView/.test(sessionWatch) || !/(visible|active|viewable)/.test(sessionWatch)) {
    errors.push('S3 sessionLiveWatch.js: 条件项 live-view 未登记 liveView.visible 谓词');
  }
  // 无 disabled 占位（无活跃现场 = 无按钮，不是灰钮）
  if (/btnEl\.disabled\s*=/.test(sessionWatch)) {
    errors.push('S3 sessionLiveWatch.js: live-view 按钮不得存在 disabled 占位（无活跃现场应不渲染）');
  }

  // S2：手机端 ≤3 —— 常驻项 + 条件项；现场活跃时最低优先级常驻项（P4 自动任务）让位。
  const fixedMobile = uniqMobile.filter((it) => it.item !== 'live-view');
  const liveViewRegistered = { item: 'live-view', priority: 1 };
  const maxMobileIdle = fixedMobile.length;
  const sortedFixedAsc = [...fixedMobile].sort((a, b) => b.priority - a.priority); // 低优先级在前
  const yielding = sortedFixedAsc[0];
  const maxMobileActive = fixedMobile.length; // live-view 占 1 槽 + 1 项让位 ⇒ 净数不变
  if (maxMobileIdle > 3) {
    errors.push(`S2 手机端空闲可见项 = ${maxMobileIdle}（>3）——超出整容器硬上限`);
  }
  if (maxMobileActive > 3) {
    errors.push(`S2 手机端活跃可见项 = ${maxMobileActive}（>3）——需由最低优先级常驻项让位`);
  }
  if (maxMobileActive > 0 && (!yielding || yielding.item !== 'auto-tasks')) {
    errors.push(`S2 手机端现场活跃让位项应为 P4 auto-tasks（当前最低优先级 = ${yielding ? yielding.item : '无'}）`);
  }
  // 视觉顺序登记：live-view(P1) → search(P3) → auto-tasks(P4) → bg-agents(P2)
  const expectedOrder = ['search', 'auto-tasks', 'bg-agents'];
  const deskOrder = deskItems.map((it) => it.item);
  if (deskOrder.join(',') !== expectedOrder.join(',')) {
    errors.push(`S2 index.html 桌面胶囊视觉顺序应为 ${expectedOrder.join(' → ')}（实际 ${deskOrder.join(' → ')}）`);
  }
  // 桌面端允许 >3：S2 明示不限制桌面数量上限（此处仅验证登记表非空且含 ≥3 项）
  if (deskItems.length < 3) {
    errors.push(`S2 桌面胶囊登记项不足 3（实际 ${deskItems.length}）`);
  }

  // ── S5：端判定只允许 body.mobile-layer ────────────────────────────────────
  for (const [label, src] of [
    ['sessionLiveWatch.js', sessionWatch],
    ['chatChrome.js', chatChrome],
  ]) {
    if (/window\.innerWidth|document\.documentElement\.clientWidth/.test(src)) {
      errors.push(`S5 ${label}: 顶部胶囊逻辑不得使用 innerWidth 阈值判定端`);
    }
    if (/navigator\.userAgent|navigator\.platform|matchMedia/.test(src)) {
      errors.push(`S5 ${label}: 顶部胶囊逻辑不得用 UA 嗅探 / matchMedia 判定端（只允许 body.mobile-layer）`);
    }
  }
  if (sessionWatch && !/mobile-layer/.test(sessionWatch)) {
    errors.push('S5 sessionLiveWatch.js: 端判定必须消费 body.mobile-layer 单源');
  }
  if (botModeJsPath && fs.existsSync(botModeJsPath)) {
    const botModeJs = fs.readFileSync(botModeJsPath, 'utf8');
    const pillFn = botModeJs.match(/function\s+initBotTopbarPill\s*\([\s\S]*?\n\}/);
    if (pillFn && (/innerWidth|userAgent|matchMedia/.test(pillFn[0]))) {
      errors.push('S5 botMode.js initBotTopbarPill: 不得自写端判定（只允许 body.mobile-layer）');
    }
  }

  return { errors, summary: { deskItems: deskItems.length, mobileItems: uniqMobile.length, maxMobileIdle, maxMobileActive } };
}

export function main() {
  const rootDir = argRoot(process.argv.slice(2));
  const { errors, summary } = runTopPillDeviceAudit(rootDir);
  if (errors.length) {
    console.error('check-top-pill-device: FAIL');
    for (const e of errors) console.error('  - ' + e);
    process.exit(1);
  }
  console.log(
    `check-top-pill-device: PASS (desktop=${summary.deskItems}, mobile=${summary.mobileItems}, ` +
    `mobileIdle=${summary.maxMobileIdle}, mobileActive=${summary.maxMobileActive})`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
