import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// kill-gate 静态门禁的**负控**（tasks.md P1「门禁负控：故意在 TaskStuckWatcher 里直接调
// cancelInflightFor ⇒ 门禁必须变红」的同型断言，外加枚举漂移、构造丢票、lifecycle 误用、
// 判官票伪造五面）。每条都构造一个最小 fixture 树，断言门禁变红并给出**可读的**违规行。
const script = fileURLToPath(new URL('../check-kill-gate.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const realManifest = fs.readFileSync(path.join(repoRoot, 'openspec/kill-gate-primitives.json'), 'utf8');
const realPermit = fs.readFileSync(
  path.join(repoRoot, 'src/main/scala/nebflow/shared/killgate/KillPermit.scala'),
  'utf8'
);

function fixture(t, extraFiles = {}, manifestPatch = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-killgate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = manifestPatch ? manifestPatch(JSON.parse(realManifest)) : JSON.parse(realManifest);
  const write = (name, value) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), value);
  };
  write('openspec/kill-gate-primitives.json', JSON.stringify(manifest, null, 2));
  write('src/main/scala/nebflow/shared/killgate/KillPermit.scala', realPermit);
  for (const [name, value] of Object.entries(extraFiles)) write(name, value);
  return root;
}

function run(root) {
  return spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
}

const cleanWatcher = (body) => `package nebflow.core.processor

object TaskStuckWatcher {
  def tick: cats.effect.IO[Unit] =
    ${body}
}
`;

test('a registered call site passes the gate', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': cleanWatcher(
      'nebflow.core.LlmRuntimePort.cancelInflightFor("s", KillPermit.deadBodySettled("s", KillPermit.Action.CancelInflight, "spec"))'
    ),
  });
  const r = run(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\[OK\]/);
});

test('negative control: a call site in an unregistered file turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': cleanWatcher(
      'nebflow.core.LlmRuntimePort.cancelInflightFor("s", KillPermit.deadBodySettled("s", KillPermit.Action.CancelInflight, "spec"))'
    ),
    // 新写的杀法面：没登记
    'src/main/scala/nebflow/agent/SomeNewThing.scala': `package nebflow.agent

object SomeNewThing {
  def kill: cats.effect.IO[Int] =
    nebflow.core.LlmRuntimePort.cancelInflightFor("s", KillPermit.detectorKill("s", KillPermit.Action.CancelInflight, "x"))
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V4 cancelInflightFor: unregistered call site file\(s\) src\/main\/scala\/nebflow\/agent\/SomeNewThing\.scala/);
});

test('negative control: dropping the permit argument turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': `package nebflow.core.processor

object TaskStuckWatcher {
  def stop(ref: nebflow.actor.ActorRef[nebflow.actor.AgentCommand]): cats.effect.IO[Unit] =
    ref ! nebflow.actor.AgentCommand.Stop("stuck")
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V5 AgentCommand\.Stop .*no permit expression among the arguments/);
});

test('negative control: lifecycle with a free-text cause turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/agent/SessionChildCascade.scala': `package nebflow.agent

object SessionChildCascade {
  def teardown(sid: String): nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.lifecycle(
      nebflow.shared.killgate.KillPermit.Action.StopChild,
      "parent session deleted",
      sid,
      0L
    )
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V6 .*cause must be Cause\.<member>/);
});

test('negative control: a detector file using the lifecycle alias turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': `package nebflow.core.processor

object TaskStuckWatcher {
  def stop(sid: String): nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.retiredTeardown(sid)
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V6 .*detector file must not use the lifecycle alias retiredTeardown/);
});

test('negative control: mining a judge permit outside KillGate turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/agent/SomeNewThing.scala': `package nebflow.agent

object SomeNewThing {
  def fake: nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.judge("v1", "s", nebflow.shared.killgate.KillPermit.Action.StopChild, "m", "r", 0L)
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V7 .*KillPermit\.judge\(\.\.\.\) may only be called from/);
});

// ── 旁路探针四条（第一批验收意见 §二 表格里穿透门禁的四招；C1–C4 的补死断言）──
test('bypass probe 1: alias-importing judge and calling judge(...) turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/agent/AliasedJudge.scala': `package nebflow.agent

import nebflow.shared.killgate.KillPermit.judge

object AliasedJudge {
  def fake: nebflow.shared.killgate.KillPermit.Permit =
    judge("v1", "s", nebflow.shared.killgate.KillPermit.Action.StopChild, "m", "r", 0L)
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V10 .*imports a killgate symbol/);
});

test('bypass probe 2: signing a human(...) permit inside a detector file turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': `package nebflow.core.processor

object TaskStuckWatcher {
  def fake: nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.human("fake-card", "nobody", "s", nebflow.shared.killgate.KillPermit.Action.StopChild, 0L)
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V9 .*TaskStuckWatcher\.scala: 1 human sign site\(s\) but the file is not registered/);
});

test('bypass probe 3: a registered file adding one more self-signed kill leg turns the gate red', (t) => {
  const root = fixture(
    t,
    {
      'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': `package nebflow.core.processor

object TaskStuckWatcher {
  def a: nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.detectorKill("s", nebflow.shared.killgate.KillPermit.Action.CancelSession, "spec")
  def b: nebflow.shared.killgate.KillPermit.Permit =
    nebflow.shared.killgate.KillPermit.detectorKill("s", nebflow.shared.killgate.KillPermit.Action.StopChild, "new leg")
}
`,
    },
    (m) => {
      // TaskStuckWatcher 已于 P4 退出检测器名单（改挂 lifecycle），因此这里既能「覆写」也能
      // 「新增」——探针只关心「已注册文件多出一条自签腿必须超棘轮」。
      m.detectorSignSites = m.detectorSignSites.filter((r) => !r.file.endsWith('TaskStuckWatcher.scala'));
      m.detectorSignSites.push({
        file: 'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala',
        count: 1,
        reason: 'bypass probe fixture'
      });
      return m;
    }
  );
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V8 .*exceed the registered ratchet 1/);
});

test('bypass probe 4: a new failNode kill leg without a permit turns the gate red', (t) => {
  const root = fixture(t, {
    'src/main/scala/nebflow/core/project/NodeRecovery.scala': `package nebflow.core.project

object NodeRecovery {
  def brandNewKill(nodeId: String, err: String): cats.effect.IO[Unit] =
    failNode(nodeId, err)
}
`,
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V11 .*NodeRecovery\.scala: failNode\(\.\.\.\) inside 'brandNewKill'/);
});

test('negative control: an action enum that drifted from the manifest turns the gate red', (t) => {
  const root = fixture(t, {}, (m) => {
    m.actions = [...m.actions, 'DroppedAction'];
    return m;
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V2 Action enum must equal the manifest exactly/);
});

test('negative control: a blank/comment line inside the cause enum must not truncate the scan', (t) => {
  // 2026-12-13 实证失效：`Cause` 枚举里给成员加一段说明注释后，扫描在注释处收工，把后面的
  // 成员从断言里藏掉（`enum=[5 员]` 而 manifest 有 6 员）。若注释能截断扫描，加一条注释
  // 就等于给封闭枚举开后门——所以这里用「真清单 + 枚举里夹注释」的树断言门禁仍全绿。
  const permitWithComment = realPermit.replace(
    /(\n\s*case DeadBodySettled\s*\n)/,
    '\n  // 夹在成员之间的说明性注释\n\n$1'
  );
  const root = fixture(t, {
    'src/main/scala/nebflow/shared/killgate/KillPermit.scala': permitWithComment
  });
  const r = run(root);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /\[OK\]/);
});

test('negative control: a lifecycle cause missing from the closed enum turns the gate red', (t) => {
  const root = fixture(t, {}, (m) => {
    m.lifecycleCauses = [...m.lifecycleCauses, 'TurnOver'];
    return m;
  });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /V3 Cause enum must equal lifecycleCauses exactly/);
});

test('negative control: dropping one event name from the source turns the forensics vocabulary red', (t) => {
  const realGate = fs.readFileSync(
    path.join(repoRoot, 'src/main/scala/nebflow/core/processor/KillGate.scala'),
    'utf8'
  );
  // 注意：替换值不能以被替换串为前缀（`kill-gate-executed` 仍含 `kill-gate-exec` ⇒ 删不掉）。
  const mutated = realGate.replace(/kill-gate-exec/g, 'kill-gate-run');
  assert.notEqual(mutated, realGate, 'the mutation must actually hit a literal');
  const root = fixture(t, {
    'src/main/scala/nebflow/core/processor/KillGate.scala': mutated,
    // 词表覆盖面按树判：把带 `kill-gate-wait-tick` 的那个文件也带上，避免无关缺失混淆断言。
    'src/main/scala/nebflow/agent/KillGateCardFace.scala': fs.readFileSync(
      path.join(repoRoot, 'src/main/scala/nebflow/agent/KillGateCardFace.scala'),
      'utf8'
    ),
    'src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala': cleanWatcher(
      'nebflow.core.LlmRuntimePort.cancelInflightFor("s", KillPermit.deadBodySettled("s", KillPermit.Action.CancelInflight, "spec"))'
    ),
  });
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /V12 event vocabulary: 'kill-gate-exec'/);
});
