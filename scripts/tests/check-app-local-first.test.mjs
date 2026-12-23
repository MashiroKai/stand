// 自测：应用端本地优先标准（openspec/specs/app-local-first-storage/spec.md）
// 的静态可执行判据门。判据两条腿都走：真仓当前树（绿）+ 临时夹具根（造反例
// ⇒ 红，防「恒绿」）。
//
// 钉住（[ALF-SCN-009] 门能逮住被拆掉的层）：
//   ① [ALF-REQ-004] localStore.js 在打开成功路径请求持久化存储并记账
//     （navigator.storage.persist + persistRequested/persistGranted）；
//   ② [ALF-REQ-002/ALF-SCN-003] todoStore.js 先渲腿：从 localStore 名册池
//     seed（init 内先于冷拉）+ 权威 list 帧回写镜像；
//   ③ [ALF-REQ-002] 既有声明镜像层在位：会话清单镜（offlineSessionMirror →
//     main.js seed 接线）、消息史镜像（sessionHistoryCache）、发件队列
//     （input.js f1-send-queue）、fm 乐观回显（messages.js tempId）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const JS = (name) => join(REPO, 'src', 'main', 'resources', 'web', 'js', name);

/** 读真仓源码（门本体腿）。 */
function readRepoJs(name) {
  return readFileSync(JS(name), 'utf8');
}

/**
 * 门本体：对给定「取源函数」跑全部判据。真仓与夹具根共用同一套判据。
 * @param {(name: string) => string} src 取 web/js/<name> 源码
 * @returns {string[]} 违例清单（空 = 全绿）
 */
export function checkAppLocalFirst(src) {
  const pins = [];
  const violated = (pin, why) => pins.push(`${pin}: ${why}`);
  const must = (cond, pin, why) => { if (!cond) violated(pin, why); };

  const ls = src('localStore.js');
  // ① 持久化请求（[ALF-REQ-004]）
  must(/navigator\.storage/.test(ls) && /\.persist\(\)/.test(ls),
    'ALF-REQ-004', 'localStore.js 未请求 navigator.storage.persist()');
  must(/persistRequested/.test(ls) && /persistGranted/.test(ls),
    'ALF-REQ-004', 'localStore.js 未记账持久化裁定（stats 读数丢失）');

  // ② EventTask 板先渲腿（[ALF-SCN-003]）
  const todo = src('todoStore.js');
  must(/import\s*\{[^}]*readRoster[^}]*\}\s*from\s*'\.\/localStore\.js'/.test(todo),
    'ALF-SCN-003', 'todoStore.js 未从 localStore.js 读镜像');
  must(/import\s*\{[^}]*writeRoster[^}]*\}\s*from\s*'\.\/localStore\.js'/.test(todo),
    'ALF-SCN-003', 'todoStore.js 未接回写镜像');
  const initIdx = todo.indexOf('function init()');
  const seedIdx = todo.indexOf('function seedFromStore()');
  must(seedIdx >= 0, 'ALF-SCN-003', 'todoStore.js 无 seedFromStore 先渲腿');
  must(initIdx >= 0 && seedIdx >= 0 && todo.indexOf('seedFromStore()', initIdx) > initIdx,
    'ALF-SCN-003', 'init() 未先 seedFromStore() 再冷拉');
  if (initIdx >= 0) {
    const initBody = todo.slice(initIdx, todo.indexOf('\n}', initIdx));
    must(initBody.indexOf('seedFromStore()') !== -1
      && initBody.indexOf('seedFromStore()') < initBody.indexOf('refreshEventTasks()'),
    'ALF-SCN-003', 'init() 内 seed 不在冷拉之前');
  }
  must(/eventTaskListHandler[\s\S]*?writeRoster\(/.test(todo),
    'ALF-SCN-003', '权威 list 帧处理器未回写镜像');

  // ③ 声明镜像层在位（[ALF-REQ-002]）
  const mirror = src('offlineSessionMirror.js');
  must(mirror.includes('nfOfflineMirrorV1') && mirror.includes('shouldSeedOfflineList'),
    'ALF-REQ-002', '会话清单镜（offlineSessionMirror）缺库名或 seed 判据');
  must(src('main.js').includes('loadSessionListMirror'),
    'ALF-REQ-002', 'main.js 未接线会话清单镜 seed');
  must(src(join('chat', 'sessionHistoryCache.js')).includes('nfSessionHistIdbV1'),
    'ALF-REQ-002', '消息史镜像（sessionHistoryCache）缺库标识');
  must(src('input.js').includes('message_queue'),
    'ALF-REQ-002', '发件队列（input.js f1-send-queue）缺 message_queue 持久键');
  must(src('messages.js').includes('tempId'),
    'ALF-REQ-006', 'fm 发送无乐观回显（tempId 临时身份丢失）');

  return pins;
}

test('真仓当前树：应用端本地优先判据全绿', () => {
  const pins = checkAppLocalFirst(readRepoJs);
  assert.deepEqual(pins, [], `本地优先标准违例：\n  ${pins.join('\n  ')}`);
});

test('夹具反例：拆掉持久化请求 ⇒ 门点名 ALF-REQ-004', () => {
  const root = mkdtempSync(join(tmpdir(), 'alf-gate-'));
  try {
    const jsDir = join(root, 'js');
    mkdirSync(jsDir, { recursive: true });
    writeFileSync(join(jsDir, 'localStore.js'), 'export function openLocalStore() { return Promise.resolve(false); }\n');
    const pins = checkAppLocalFirst((name) => {
      try { return readFileSync(join(jsDir, name), 'utf8'); } catch { return ''; }
    });
    assert.ok(pins.some((p) => p.startsWith('ALF-REQ-004')), `期望 ALF-REQ-004 违例，实际：${pins.join(' | ')}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('夹具反例：拆掉板先渲腿 ⇒ 门点名 ALF-SCN-003', () => {
  const root = mkdtempSync(join(tmpdir(), 'alf-gate-'));
  try {
    const jsDir = join(root, 'js');
    mkdirSync(join(jsDir, 'chat'), { recursive: true });
    writeFileSync(join(jsDir, 'localStore.js'), readRepoJs('localStore.js'));
    writeFileSync(join(jsDir, 'todoStore.js'), 'function init() { refreshEventTasks(); }\n');
    const pins = checkAppLocalFirst((name) => {
      try { return readFileSync(join(jsDir, name), 'utf8'); } catch { return ''; }
    });
    assert.ok(pins.some((p) => p.startsWith('ALF-SCN-003')), `期望 ALF-SCN-003 违例，实际：${pins.join(' | ')}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
