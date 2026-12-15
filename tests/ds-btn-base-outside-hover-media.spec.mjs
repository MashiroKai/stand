#!/usr/bin/env node
// tests/ds-btn-base-outside-hover-media.spec.mjs
// 回归钉：共享按钮基类 `.ds-btn` 的常态外观（appearance / 边框 / 圆角 / 内边距 /
// 显示 / 高度 / 字体）必须**在 hover:none 与 hover:hover 两种上下文都生效**。
//
// 事故（2026-12-15）：src/main/resources/web/css/design-system.css 的 `.ds-btn` 基类
// 整块被包在 `@media (hover: hover)` 里，且块内注释写了 `var(--btn-*/--ds-*)` ——
// 其中的星号斜杠提前闭合了注释，CSSOM 解析后该 media 块内 0 条规则 ⇒ 桌面
// （hover:hover 命中）也拿不到基类样式，手机（hover:none）更不命中；单独一个
// `.ds-btn` 退化成浏览器原生 button（方角 / outset 边框 / 无内边距）。
//
// 判据（真 Chromium 两种输入上下文 × 亮/暗 × 桌面/手机层）：
//   D1 appearance === 'none'（不是 auto / 原生控件）
//   D2 border-style === 'solid'（不是 outset）
//   D3 border-radius === 规范值 8px（= --ds-radius-input）
//   D4 左右内边距 === 规范值 12px（= --ds-space-3），上下为 0
//   D5 display 为 flex 族（inline-flex 或 flex）
//   D6 桌面高度 = 32px（--ds-hit-control）；手机层高度 = --ds-hit-row（44px）
//   D7 字体族走 --ds-font-ui（含 -apple-system，不是 Arial 默认）
//   D8 只把 hover 变色留在 @media (hover: hover)：hover:none 下底色为默认态
//      `--ds-control-bg`；hover:hover 下 :hover 规则在 CSSOM 中存在（3 条）
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const web = new URL('../src/main/resources/web/', import.meta.url);
const index = readFileSync(new URL('index.html', web), 'utf8');
const css = [...index.matchAll(/<link\s+rel="stylesheet"\s+href="(css\/[^"]+)"/g)]
  .map((m) => readFileSync(new URL(m[1], web), 'utf8'))
  .join('\n');

let failures = 0;
const ok = (name, cond, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`);
  if (!cond) failures += 1;
};

const html = (theme, mobileLayer) => `<!doctype html>
<html data-theme="${theme}"><head><style>${css}</style><style>
  html, body { margin: 0; padding: 0; }
  body { display: block !important; }
  .probe-wrap { display: block; width: 320px; padding: 16px; }
  .probe-wrap button { margin: 0; }
</style></head><body class="${mobileLayer ? 'mobile-layer' : ''}">
  <div class="probe-wrap">
    <button id="base" class="ds-btn" type="button">普通按钮</button>
    <button id="primary" class="ds-btn ds-btn--primary" type="button">主按钮</button>
    <button id="danger" class="ds-btn ds-btn--danger" type="button">取消</button>
  </div>
</body></html>`;

const probePage = () => {
  const read = (id) => {
    const el = document.getElementById(id);
    const c = getComputedStyle(el);
    return {
      appearance: c.appearance,
      borderStyle: c.borderTopStyle,
      borderWidth: c.borderTopWidth,
      borderRadius: c.borderTopLeftRadius,
      padding: c.padding,
      paddingLeft: c.paddingLeft,
      paddingRight: c.paddingRight,
      paddingTop: c.paddingTop,
      paddingBottom: c.paddingBottom,
      display: c.display,
      height: c.height,
      fontFamily: c.fontFamily,
      backgroundColor: c.backgroundColor,
      cursor: c.cursor,
    };
  };
  const root = getComputedStyle(document.documentElement);
  return {
    hoverHover: matchMedia('(hover: hover)').matches,
    hoverNone: matchMedia('(hover: none)').matches,
    tokens: {
      radiusInput: root.getPropertyValue('--ds-radius-input').trim(),
      space3: root.getPropertyValue('--ds-space-3').trim(),
      hitControl: root.getPropertyValue('--ds-hit-control').trim(),
      hitRow: root.getPropertyValue('--ds-hit-row').trim(),
      controlBg: root.getPropertyValue('--ds-control-bg').trim(),
    },
    base: read('base'),
    primary: read('primary'),
    danger: read('danger'),
  };
};

const checkContext = (ctxName, r, mobileLayer) => {
  const isMobileLayer = mobileLayer;
  for (const id of ['base', 'primary', 'danger']) {
    const s = r[id];
    ok(`${ctxName}/${id} D1 appearance=none`, s.appearance === 'none', s.appearance);
    ok(`${ctxName}/${id} D2 border-style=solid`, s.borderStyle === 'solid', `${s.borderWidth} ${s.borderStyle}`);
    ok(`${ctxName}/${id} D3 border-radius=8px`, s.borderRadius === '8px', s.borderRadius);
    ok(`${ctxName}/${id} D4 padding=0 12px`, s.paddingTop === '0px' && s.paddingBottom === '0px' && s.paddingLeft === '12px' && s.paddingRight === '12px', s.padding);
    ok(`${ctxName}/${id} D5 display=flex族`, s.display === 'inline-flex' || s.display === 'flex', s.display);
    ok(`${ctxName}/${id} D7 font=--ds-font-ui`, /-apple-system|system-ui/i.test(s.fontFamily), s.fontFamily.split(',')[0]);
    ok(`${ctxName}/${id} cursor=pointer`, s.cursor === 'pointer', s.cursor);
  }
  const wantH = isMobileLayer ? r.tokens.hitRow : r.tokens.hitControl;
  ok(`${ctxName}/base D6 height=${wantH}`, r.base.height === wantH, r.base.height);
};

const browser = await chromium.launch({ headless: true });
try {
  const contexts = [
    { name: 'desktop-hover-light', opts: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' }, theme: 'light', mobileLayer: false, expectHover: 'hover' },
    { name: 'desktop-hover-dark', opts: { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' }, theme: 'dark', mobileLayer: false, expectHover: 'hover' },
    { name: 'mobile-touch-light', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light' }, theme: 'light', mobileLayer: true, expectHover: 'none' },
    { name: 'mobile-touch-dark', opts: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }, theme: 'dark', mobileLayer: true, expectHover: 'none' },
  ];
  for (const c of contexts) {
    const context = await browser.newContext(c.opts);
    const page = await context.newPage();
    await page.setContent(html(c.theme, c.mobileLayer));
    const r = await page.evaluate(probePage);
    ok(`${c.name} media hover:${c.expectHover}`, c.expectHover === 'hover' ? (r.hoverHover && !r.hoverNone) : (r.hoverNone && !r.hoverHover), { hoverHover: r.hoverHover, hoverNone: r.hoverNone });
    checkContext(c.name, r, c.mobileLayer);
    if (c.expectHover === 'none') {
      // D8：hover:none 下默认底色走 var(--ds-control-bg)，不是原生按钮灰
      ok(`${c.name}/base D8 rest background`, r.base.backgroundColor !== 'rgb(239, 239, 239)', r.base.backgroundColor);
    }
    if (c.expectHover === 'hover') {
      // D8：只把 hover 变色留在 @media (hover: hover) 内；桌面 CSSOM 里三条 hover 规则齐在
      const hoverRules = await page.evaluate(() => {
        const found = [];
        const walk = (rules, inHoverMedia) => {
          for (const rule of rules) {
            const inHover = inHoverMedia || (rule.conditionText || '').includes('hover: hover');
            if (inHover && rule.selectorText && rule.selectorText.startsWith('.ds-btn') && rule.selectorText.includes(':hover')) found.push(rule.selectorText);
            if (rule.cssRules) walk(rule.cssRules, inHover);
          }
        };
        for (const sheet of document.styleSheets) { try { walk(sheet.cssRules, false); } catch { /* ignore */ } }
        return [...new Set(found)];
      });
      ok(`${c.name} D8 hover rules inside @media (hover: hover)`, hoverRules.length >= 3, hoverRules);
      // desktop :hover 变色仍在（把指针移到 base 上，等过渡走完后背景应变为 --ds-control-bg-hover）
      const bgRest = r.base.backgroundColor;
      await page.locator('#base').hover();
      await page.waitForTimeout(300);
      const bgHover = await page.locator('#base').evaluate((el) => getComputedStyle(el).backgroundColor);
      ok(`${c.name}/base hover feedback changes background`, bgHover !== bgRest, { bgRest, bgHover });
    }
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `ds-btn-base-outside-hover-media FAIL (${failures})` : 'ds-btn-base-outside-hover-media PASS');
process.exit(failures ? 1 : 0);
