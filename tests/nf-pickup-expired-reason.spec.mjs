#!/usr/bin/env node
// Acceptance assertions for the `pickup-expired` truthful failure face
// (nf-ticket refetch 批 2026-12-20, 台账 #5667): a picked-up engine-side file
// whose local pickup copy was TTL-swept must NOT be reported as a generic
// "not found / load failed" — the reason maps into the 404 family and the copy
// says what happened + the actionable next step (retry when the device is
// online, or re-pick the file in the file browser).
import assert from 'node:assert/strict';
globalThis.window = { __BRAND__: {} };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { reasonStatus, mdImageFailReason } = await import('../src/main/resources/web/js/mdImagePass.js');
const { t } = await import('../src/main/resources/web/js/i18n.js');
const zhCN = (await import('../src/main/resources/web/js/locales/zh-CN.js')).default;
const en = (await import('../src/main/resources/web/js/locales/en.js')).default;

// ── 1. status mapping: pickup-expired joins the 404 family (resource currently
//      unreadable), distinct copy but same failure face as not-found. ──
assert.equal(reasonStatus('pickup-expired'), 404);
assert.equal(reasonStatus('not-found'), 404);

// ── 2. truthful copy for the expired-pickup verdict (zh-CN default locale),
//      for both members of the 404 family and with trimmed detail. ──
for (const status of [404, 410]) {
  const got = mdImageFailReason(status, 'pickup-expired');
  assert.equal(got, zhCN['canvas.imgFailPickupExpired']);
  assert.ok(/重取|重新取件/.test(got), `copy must carry the actionable next step, got: ${got}`);
}
assert.equal(mdImageFailReason(404, '  pickup-expired  '), zhCN['canvas.imgFailPickupExpired']);

// ── 3. plain not-found keeps the legacy copy byte-for-byte (no wording drift
//      for the genuinely-absent case). ──
assert.equal(mdImageFailReason(404, 'not-found'), t('canvas.imgFailMissing', { status: '404' }));
assert.equal(mdImageFailReason(404), t('canvas.imgFailMissing', { status: '404' }));

// ── 4. locale keys exist and are non-empty in BOTH locales (pop media face +
//      canvas image face), and never equal the generic labels they replace. ──
for (const [dict, name] of [[zhCN, 'zh-CN'], [en, 'en']]) {
  for (const k of ['canvas.imgFailPickupExpired', 'chat.popMediaPickupExpired']) {
    assert.equal(typeof dict[k], 'string', `${name} must define ${k}`);
    assert.ok(dict[k].length > 20, `${name}.${k} must be a real sentence, got: ${dict[k]}`);
  }
  assert.notEqual(dict['canvas.imgFailPickupExpired'], dict['canvas.imgFailMissing']);
}
// The pop-media note text resolves through the same key (FAIL_REASON_TEXT in
// popArtifacts.js maps reason → t('chat.popMediaPickupExpired')); assert the
// binding by direct t() lookup.
assert.equal(t('chat.popMediaPickupExpired'), zhCN['chat.popMediaPickupExpired']);

console.log('PASS pickup-expired truthful reason face: 404-family mapping, actionable copy in both locales, not-found wording unchanged');
