import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { audit, REVIEWED_ADDITIONS } from '../check-floating-discovery.mjs';

test('missing configured baseline is a clear nonzero failure', () => {
  const result = spawnSync(process.execPath, ['scripts/check-floating-discovery.mjs'], { encoding: 'utf8', env: { ...process.env, FLOAT_DISCOVERY_BASE: 'missing-float-baseline-ref' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /baseline unavailable.*FLOAT_DISCOVERY_BASE/);
});

for (const [name, kind, input, diagnostic] of [
  ['fixed in another stylesheet', 'css', '.new-chrome { position: fixed; bottom: 0 }', /positioned selector/],
  ['absolute', 'css', '.new-chrome { position: absolute; top: 0 }', /positioned selector/],
  ['sticky', 'css', '.new-chrome { position: sticky; top: 0 }', /positioned selector/],
  ['dynamic insertion', 'js', "const bar = document.createElement('nav');", /dynamic DOM construction/],
]) test(`checker exits 1 for new ${name}`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'float-discovery-'));
  try {
    const base = join(dir, 'base'), changed = join(dir, 'changed');
    writeFileSync(base, ''); writeFileSync(changed, input);
    const result = spawnSync(process.execPath, ['scripts/check-floating-discovery.mjs', '--pair', kind, base, changed], { encoding: 'utf8' });
    assert.equal(result.status, 1); assert.match(result.stderr, diagnostic);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reviewed additions allowlist is file- and selector-exact (no wildcard)', () => {
  const lightbox = 'src/main/resources/web/css/lightbox.css';
  const both = '.nf-lightbox-locate { position: absolute; top: 16px }\n.nf-archive-overlay { position: fixed; inset: 0 }';
  assert.equal(REVIEWED_ADDITIONS.size, 2);
  assert.deepEqual(audit({ name: lightbox, kind: 'css', previous: '', content: both }), []);
  // Same selectors in another file stay unreviewed.
  assert.equal(audit({ name: 'src/main/resources/web/css/other.css', kind: 'css', previous: '', content: both }).length, 2);
  // Any other new positioned selector in the registered file still fails.
  const extra = audit({ name: lightbox, kind: 'css', previous: '', content: both + '\n.nf-new-box { position: sticky; top: 0 }' });
  assert.equal(extra.length, 1);
  assert.match(extra[0], /\.nf-new-box :: sticky/);
});
