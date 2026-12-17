import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTopPillDeviceAudit } from '../check-top-pill-device.mjs';

function makeTempFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top-pill-device-'));
  const files = {
    'design-language/references/frontend/top-pill-spec.md': '# Top Pill Spec\n',
    'src/main/resources/web/css/botMode.css': `
      .bot-topbar-pill { display: inline-flex; }
      body.mobile-layer .bot-topbar-pill > .bot-pill-btn:nth-child(n + 4) { display: none; }
    `,
    'src/main/resources/web/index.html': `
      <div id="bot-topbar-pill" class="bot-topbar-pill">
        <button class="bot-pill-btn" data-pill-item="search" data-pill-priority="3"></button>
        <button class="bot-pill-btn" data-pill-item="auto-tasks" data-pill-priority="4"></button>
        <button class="bot-pill-btn" data-pill-item="bg-agents" data-pill-priority="2"></button>
      </div>
      <div id="header-actions-pill"></div>
    `,
    'src/main/resources/web/js/mobile/chatChrome.js': `
      const html = \`
        <button class="bot-pill-btn" data-pill-item="search" data-pill-priority="3"></button>
        <button class="bot-pill-btn" data-pill-item="auto-tasks" data-pill-priority="4"></button>
        <button class="bot-pill-btn" data-pill-item="bg-agents" data-pill-priority="2"></button>
      \`;
    `,
    'src/main/resources/web/js/main/sessionLiveWatch.js': `
      btn.setAttribute('data-pill-item', 'live-view');
      btn.setAttribute('data-pill-priority', '1');
      const isMobile = document.body.classList.contains('mobile-layer');
      function apply(liveView) { btn.hidden = !liveView.visible; }
    `,
    'src/main/resources/web/js/botMode.js': `
      function initBotTopbarPill() {
        const mobile = document.body.classList.contains('mobile-layer');
        return mobile;
      }
    `,
    ...overrides,
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

test('runTopPillDeviceAudit passes on the real repository', () => {
  const res = runTopPillDeviceAudit();
  assert.equal(res.errors.length, 0, `Expected 0 errors, got:\n${res.errors.join('\n')}`);
  assert.equal(res.summary.deskItems, 3);
  assert.equal(res.summary.mobileItems, 3);
  assert.equal(res.summary.maxMobileIdle, 3);
  assert.equal(res.summary.maxMobileActive, 3);
});

test('runTopPillDeviceAudit passes on a minimal compliant fixture', () => {
  const dir = makeTempFixture();
  try {
    const res = runTopPillDeviceAudit(dir);
    assert.equal(res.errors.length, 0, `Expected pass, got:\n${res.errors.join('\n')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects unscoped nth-child truncation, missing registration, disabled placeholder, and width sniffing', () => {
  const dir = makeTempFixture({
    'src/main/resources/web/css/botMode.css': `
      .bot-topbar-pill > .bot-pill-btn:nth-child(n + 4) { display: none; }
    `,
    'src/main/resources/web/index.html': `
      <div id="bot-topbar-pill" class="bot-topbar-pill">
        <button class="bot-pill-btn" data-pill-item="search" data-pill-priority="3"></button>
        <button class="bot-pill-btn" data-pill-item="auto-tasks" data-pill-priority="4"></button>
        <button class="bot-pill-btn" data-pill-item="bg-agents"></button>
      </div>
      <div id="header-actions-pill"></div>
    `,
    'src/main/resources/web/js/main/sessionLiveWatch.js': `
      btn.setAttribute('data-pill-item', 'live-view');
      btnEl.disabled = !liveView.visible;
      const mobile = window.innerWidth < 768;
      document.body.classList.contains('mobile-layer');
    `,
  });
  try {
    const res = runTopPillDeviceAudit(dir);
    assert.ok(res.errors.some((e) => e.startsWith('S1 ')), 'expected S1 truncation error');
    assert.ok(res.errors.some((e) => e.includes('bg-agents')), 'expected S3 missing priority error');
    assert.ok(res.errors.some((e) => e.includes('disabled')), 'expected S3 disabled placeholder error');
    assert.ok(res.errors.some((e) => e.startsWith('S5 ')), 'expected S5 width sniffing error');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
