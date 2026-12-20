import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { checkInventory } from '../check-mobile-floating-inventory.mjs';
const source = file => readFileSync(new URL(`../../src/main/resources/web/css/${file}`, import.meta.url), 'utf8');
test('declared mobile float families have source-level owners', () => assert.deepEqual(checkInventory(source), []));
test('todo-apple mobile sheet retired: inventory rows removed with its CSS', () => {
  assert.equal(existsSync(new URL('../../src/main/resources/web/css/mobile-todo-apple.css', import.meta.url)), false);
});
for (const [name, file, pattern] of [
  ['reminder FAB', 'mobileLayer.css', /padding: 0 0 max\(var\(--mobile-scroll-end\)/g],
  ['message search', 'mobileSearchFlat.css', /padding-top: calc\(var\(--mhsc-band\)/g],
  ['session identity', 'mobileLayer.css', /padding-top: calc\(104px/g],
  ['modal drawer', 'mobileLayer.css', /overflow-y: auto/g],
  ['selection Ask dialog (source occlusion exempt)', 'ask.css', /overflow-y: auto/g],
]) test(`rejects missing ${name} responsibility`, () => {
  const errors = checkInventory(f => f === file ? source(f).replace(pattern, 'removed') : source(f));
  assert.ok(errors.some(e => e.startsWith(`${name}:`)), errors.join('\n'));
});
