#!/usr/bin/env node
// executors-panel-qoder-cn.spec.mjs — Qoder CN executor card: native logo +
// detected / not-installed prompt (executor picker /Agents panel).
import assert from 'node:assert/strict';
import { join, isAbsolute } from 'node:path';
import { ROOT, loadPlaywright, launchBrowser, createSession, settle, setWebRoot } from '../scripts/lib/visual-harness.mjs';

const root = process.argv[2] || 'src/main/resources/web';
setWebRoot(isAbsolute(root) ? root : join(ROOT, root));
const loaded = loadPlaywright();
const { browser } = await launchBrowser(loaded.mod.playwright || loaded.mod);

function executorsBody(detected) {
  return {
    executors: [
      {
        id: 'qoder-cn',
        displayName: 'Qoder CN',
        iconKey: 'qoder-cn',
        description: 'Qoder CN CLI agent (qoderclicn -p, stream-json output)',
        external: true,
        adapterReady: true,
        detected,
        path: detected ? 'C:\\Users\\admin\\.qoder-cn\\bin\\qoderclicn\\qoderclicn.exe' : null,
        enabled: true,
        isDefault: false,
      },
      {
        id: 'stand',
        displayName: 'Stand',
        iconKey: 'stand',
        description: 'Built-in executor agent (kernel base tools + subagent + workflow)',
        external: false,
        adapterReady: true,
        detected: true,
        path: '(built-in)',
        enabled: true,
        isDefault: true,
      },
    ],
  };
}

try {
  for (const detected of [false, true]) {
    const session = await createSession(browser, {
      width: 1000,
      height: 800,
      apiStubs: {
        '/api/executors': { body: executorsBody(detected) },
        '/api/plugins': { body: { plugins: [] } },
      },
    });
    const pageErrors = [];
    const icon404s = [];
    session.page.on('pageerror', (e) => pageErrors.push(String(e)));
    session.page.on('response', (res) => {
      const u = res.url();
      if (res.status() >= 400 && /\.(svg|png|jpg|jpeg|webp|ico)(\?|$)/i.test(u)) {
        icon404s.push(`${res.status()} ${u}`);
      }
    });

    await session.boot({ sessionId: 'fixture-root', messages: [] });
    await session.page.evaluate(async () => {
      const panel = await import('/js/executorsPanel.js');
      panel.openExecutors();
    });
    const card = session.page.locator('.executor-card[data-id="qoder-cn"]');
    await card.waitFor({ timeout: 5000 });
    await settle(session.page, 150);

    const info = await card.evaluate((el) => {
      const img = el.querySelector('.executor-icon img');
      const detect = el.querySelector('.executor-card-detect');
      return {
        name: el.querySelector('.executor-card-name')?.textContent || '',
        imgSrc: img ? img.getAttribute('src') : null,
        imgComplete: img ? img.complete : false,
        imgW: img ? img.naturalWidth : 0,
        detectClass: detect ? detect.className : '',
        detectText: detect ? detect.textContent : '',
      };
    });

    assert.ok(info.name.includes('Qoder CN'), `displayName missing: ${JSON.stringify(info)}`);
    assert.equal(info.imgSrc, 'vendor/logos/qoder-cn.png');
    assert.ok(info.imgComplete && info.imgW > 0, `native logo failed to load: ${JSON.stringify(info)}`);
    if (detected) {
      assert.ok(info.detectClass.includes('ok'), `expected detected badge: ${JSON.stringify(info)}`);
      assert.ok(info.detectText.includes('已检测'), `expected 已检测: ${JSON.stringify(info)}`);
    } else {
      assert.ok(info.detectClass.includes('miss'), `expected not-installed badge: ${JSON.stringify(info)}`);
      assert.ok(info.detectText.includes('未安装'), `expected 未安装: ${JSON.stringify(info)}`);
    }
    assert.equal(icon404s.length, 0, `icon 404s: ${icon404s.join(', ')}`);
    assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(', ')}`);
    console.log(`PASS executors panel qoder-cn detected=${detected}`);
    await session.close();
  }
} finally {
  await browser.close();
}
