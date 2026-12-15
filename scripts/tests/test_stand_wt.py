#!/usr/bin/env python3
"""Synthetic Git integration test; no live project worktrees are touched."""
import json
import os
import time
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]


def make_runner(case, repo):
    def run(*cmd, cwd=repo, expect=0):
        p = subprocess.run(cmd, cwd=cwd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print('$', ' '.join(map(str, cmd)), '\n', p.stdout, sep='')
        case.assertEqual(p.returncode, expect)
        return p.stdout
    return run


def seed_repo(run):
    run('git', 'config', 'user.email', 'scratch@example.invalid')
    run('git', 'config', 'user.name', 'Scratch')


class Lifecycle(unittest.TestCase):
    def test_lifecycle_and_delivery(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            run('git', 'init', '-q')
            seed_repo(run)
            (repo / '.gitignore').write_text('/.stand/\n')
            (repo / 'seed').write_text('seed\n')
            run('git', 'add', '.gitignore', 'seed')
            run('git', 'commit', '-qm', 'seed')
            run('git', 'branch', 'feat/base')
            base = run('git', 'rev-parse', 'HEAD').strip()
            tool = str(SCRIPTS / 'stand-wt.py')
            checker = str(SCRIPTS / 'check-delivery.py')
            run('python3', tool, '--root', str(repo), 'new', 'sample', '--branch', 'feat/sample', '--purpose', 'synthetic lifecycle test', '--task', 'task-sample', '--owner', 'test-owner', '--session', 'test-session', cwd=repo.parent)
            wt = repo / '.stand/worktrees/sample'
            tmp = repo / '.stand/tmp/sample'
            (tmp / 'MANIFEST.md').unlink()
            output = run('python3', checker, '--root', str(wt), '--manifest-only', cwd=repo.parent, expect=1)
            self.assertIn('missing', output)
            run('python3', tool, '--project', str(wt), 'audit', 'sample', cwd=repo.parent)
            output = run('python3', checker, '--project', str(wt), '--manifest-only', cwd=repo.parent)
            self.assertIn('Temporary delivery and manifest checked:', output)
            artifact = tmp / 'delivery/batch/changes.md'
            artifact.parent.mkdir(parents=True)
            artifact.write_text('What Why Impact\n', encoding='utf-8', newline='\n')
            run('python3', tool, 'list')
            run('python3', tool, 'audit', 'sample')
            self.assertIn('未入库', (tmp / 'MANIFEST.md').read_text())
            output = run('python3', checker, '--manifest-only', cwd=wt)
            self.assertIn('WARNING uncommitted within TTL', output)
            os.utime(artifact, (1, 1))
            run('python3', tool, 'audit', 'sample')
            output = run('python3', checker, '--manifest-only', cwd=wt, expect=1)
            self.assertIn('delivery/batch/changes.md', output)
            os.utime(artifact, None)
            run('python3', tool, 'audit', 'sample')
            (tmp / 'MANIFEST.md').write_text('bad manifest\n')
            run('python3', checker, '--base', base, '--tmp', str(tmp), cwd=wt, expect=1)
            run('python3', tool, 'audit', 'sample')
            (wt / 'openspec/changes/example').mkdir(parents=True)
            (wt / 'openspec/changes/example/spec.md').write_text('change\n')
            run('git', 'add', 'openspec', cwd=wt)
            run('git', 'commit', '-qm', 'product change', cwd=wt)
            run('python3', checker, '--base', base, '--tmp', str(tmp), cwd=wt, expect=1)
            dest = wt / 'delivery/batch'
            dest.mkdir(parents=True)
            shutil.copy2(artifact, dest / 'changes.md')
            (dest / 'behavior.md').write_text('before after mermaid\n')
            (dest / 'state-machine.md').write_text('before after statediagram\n')
            run('git', 'add', 'delivery', cwd=wt)
            run('git', 'commit', '-qm', 'delivery', cwd=wt)
            run('python3', tool, 'audit', 'sample', cwd=wt)
            self.assertIn('入库 ', (tmp / 'MANIFEST.md').read_text())
            run('python3', checker, '--base', base, '--tmp', str(tmp), cwd=wt)
            old = 1
            for p in [tmp, tmp / 'delivery', tmp / 'delivery/batch', artifact, tmp / 'evidence']:
                os.utime(p, (old, old))
            output = run('python3', tool, 'clean', '--dry-run')
            self.assertIn('DRY-RUN', output)
            self.assertTrue(tmp.exists())
            run('python3', tool, 'clean', '--apply')
            self.assertFalse(tmp.exists())
            reports = list((repo / '.stand/tmp/worktree-audit').glob('*/clean-sample.txt'))
            self.assertEqual(len(reports), 1)
            self.assertIn('入库 ', reports[0].read_text())
            self.assertIn(str(tmp.resolve()), reports[0].read_text())
            self.assertIn('SKIP temporary manifest', run('python3', checker, '--manifest-only'))


class BaseDiscipline(unittest.TestCase):
    def test_new_branch_default_and_validation(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            run('git', 'init', '-q', '-b', 'main')
            seed_repo(run)
            (repo / '.gitignore').write_text('/.stand/\n')
            (repo / 'seed').write_text('A\n')
            run('git', 'add', '.gitignore', 'seed')
            run('git', 'commit', '-qm', 'A')
            main_tip = run('git', 'rev-parse', 'HEAD').strip()
            run('git', 'checkout', '-q', '-b', 'feat/base')
            (repo / 'seed').write_text('B\n')
            run('git', 'add', 'seed')
            run('git', 'commit', '-qm', 'B')
            base_tip = run('git', 'rev-parse', 'HEAD').strip()
            run('git', 'checkout', '-q', 'main')
            tool = str(SCRIPTS / 'stand-wt.py')
            # default base is feat/base, with merge-base evidence on stdout
            output = run('python3', tool, '--root', str(repo), 'new', 'dev', '--purpose', 'synthetic dev', '--task', 'task-dev', '--owner', 'test-owner', '--session', 'test-session')
            self.assertIn('Base verified: merge-base(feat/dev', output)
            self.assertIn('feat/base', output)
            head = run('git', 'rev-parse', 'feat/dev', cwd=repo / '.stand/worktrees/dev').strip()
            self.assertEqual(head, base_tip)
            # an existing branch not based on feat/base fails closed and rolls the worktree back
            run('git', 'branch', 'feat/stale', main_tip)
            output = run('python3', tool, '--root', str(repo), 'new', 'stale', '--branch', 'feat/stale', '--purpose', 'stale fixture', '--task', 'task-stale', '--owner', 'test-owner', '--session', 'test-session', expect=2)
            self.assertIn('merge-base', output)
            self.assertIn('feat/base', output)
            self.assertFalse((repo / '.stand/worktrees/stale').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/stale')
            # main is limited to a bug hotfix explicitly targeting main.
            for opts in [('--branch', 'feat/sync', '--base', 'main', '--target', 'main'),
                         ('--branch', 'bug/sync', '--base', 'main'),
                         ('--branch', 'bug/sync', '--target', 'main')]:
                output = run('python3', tool, '--root', str(repo), 'new', 'sync', '--purpose', 'sync fixture', '--task', 'task-sync', '--owner', 'test-owner', '--session', 'test-session', *opts, expect=2)
                self.assertIn('only bug/* hotfixes', output)
            output = run('python3', tool, '--root', str(repo), 'new', 'sync', '--branch', 'bug/sync', '--base', 'main', '--target', 'main', '--purpose', 'hotfix fixture', '--task', 'task-hotfix', '--owner', 'test-owner', '--session', 'test-session')
            self.assertIn('Base verified: merge-base(bug/sync', output)
            self.assertIn('Hotfix-Main-Baseline: ' + main_tip, output)
            self.assertEqual((repo / '.stand/tmp/sync/evidence/hotfix-main-baseline.txt').read_text().strip(), 'Hotfix-Main-Baseline: ' + main_tip)
            head = run('git', 'rev-parse', 'bug/sync', cwd=repo / '.stand/worktrees/sync').strip()
            self.assertEqual(head, main_tip)
        # a repo without feat/base fails closed instead of silently basing on HEAD
        with tempfile.TemporaryDirectory() as other:
            bare = Path(other)
            run = make_runner(self, bare)
            run('git', 'init', '-q', '-b', 'main')
            seed_repo(run)
            (bare / '.gitignore').write_text('/.stand/\n')
            (bare / 'seed').write_text('seed\n')
            run('git', 'add', '.gitignore', 'seed')
            run('git', 'commit', '-qm', 'seed')
            tool = str(SCRIPTS / 'stand-wt.py')
            output = run('python3', tool, '--root', str(bare), 'new', 'x', '--purpose', 'missing base fixture', '--task', 'task-x', '--owner', 'test-owner', '--session', 'test-session', expect=2)
            self.assertIn('feat/base', output)


class BindingLedgerAudit(unittest.TestCase):
    """#4789: stand-wt.py audit 的 binding-drift / ghost-bindings 两节 + legacy-clean。"""

    def _repo(self, temp):
        repo = Path(temp)
        run = make_runner(self, repo)
        run('git', 'init', '-q', '-b', 'main')
        seed_repo(run)
        (repo / '.gitignore').write_text('/.stand/\n')
        (repo / 'seed').write_text('seed\n')
        run('git', 'add', '-A')
        run('git', 'commit', '-qm', 'seed')
        run('git', 'branch', 'feat/base')
        (repo / '.stand' / 'registry').mkdir(parents=True, exist_ok=True)
        (repo / '.stand' / 'change-queue' / 'bindings').mkdir(parents=True, exist_ok=True)
        return repo, run

    def _binding(self, repo, tid, age=True, **over):
        d = {'bindingId': f'B-{tid}', 'taskId': str(tid), 'path': '', 'sourceBranch': '',
             'targetLine': 'feat/base', 'baseSha': '0' * 40, 'state': 'active', 'lifecycle': 'active',
             'updatedAt': '2026-12-01T00:00:00+00:00'}
        d.update(over)
        p = repo / '.stand' / 'change-queue' / 'bindings' / f'{tid}.json'
        p.write_text(json.dumps(d), encoding='utf-8')
        if age:
            old = time.time() - 120
            os.utime(p, (old, old))
        return d

    def _registry(self, repo, name, **over):
        d = {'binding_id': '', 'task_id': name[5:] if name.startswith('task-') else name,
             'base_sha': '0' * 40, 'target_line': 'feat/base', 'branch': ''}
        d.update(over)
        (repo / '.stand' / 'registry' / f'{name}.json').write_text(json.dumps(d), encoding='utf-8')
        return d

    def test_binding_drift_and_ghost_sections(self):
        with tempfile.TemporaryDirectory() as temp:
            repo, run = self._repo(temp)
            tool = str(SCRIPTS / 'stand-wt.py')
            # 707 joins the registry but baseSha drifted
            self._registry(repo, 'task-707', binding_id='B-707', task_id='707',
                           base_sha='a' * 40, branch='feat/a')
            self._binding(repo, 707, baseSha='b' * 40, sourceBranch='feat/a')
            # 708: binding with no registry row at all
            self._binding(repo, 708)
            # task-909: registry row with no binding
            self._registry(repo, 'task-909', binding_id='B-909', task_id='909', branch='feat/z')
            # 709: in-flight (fresh mtime) + matching row — must be suppressed
            self._registry(repo, 'task-709', binding_id='B-709', task_id='709', branch='feat/inflight')
            self._binding(repo, 709, sourceBranch='feat/inflight', age=False)
            # 710: ghost — active, tree dir gone AND branch ref gone
            self._registry(repo, 'task-710', binding_id='B-710', task_id='710', branch='feat/gone')
            self._binding(repo, 710, sourceBranch='feat/gone', path=str(repo / '.stand' / 'worktrees' / 'vanished'))
            out = run('python3', tool, '--root', str(repo), 'audit')
            self.assertIn('707 (task-707): baseSha bind=bbbb', out)
            self.assertIn('708: binding-only (no registry row)', out)
            self.assertIn('task-909: registry-only', out)
            self.assertIn('710: active binding whose tree dir and branch are both gone', out)
            self.assertIn('in-flight', out.lower())
            out = run('python3', tool, '--root', str(repo), 'audit', '--check', expect=1)
            self.assertIn('RED binding-ledger audit', out)

    def test_branch_drift_out_of_band_rename(self):
        with tempfile.TemporaryDirectory() as temp:
            repo, run = self._repo(temp)
            tool = str(SCRIPTS / 'stand-wt.py')
            tree = repo / '.stand' / 'worktrees' / 'manual-x'
            run('git', 'worktree', 'add', '-b', 'feat/manual', str(tree), 'feat/base')
            self._registry(repo, 'task-711', binding_id='B-711', task_id='711', branch='feat/ledger')
            self._binding(repo, 711, sourceBranch='feat/ledger',
                          path=str(tree.resolve()), baseSha='0' * 40)
            out = run('python3', tool, '--root', str(repo), 'audit')
            self.assertIn('BRANCH_DRIFT tree=', out)
            self.assertIn('ledger=feat/ledger', out)
            self.assertIn('stand change rebranch', out)
            run('python3', tool, '--root', str(repo), 'audit', '--check', expect=1)

    def test_legacy_clean_dry_run_then_apply(self):
        with tempfile.TemporaryDirectory() as temp:
            repo, run = self._repo(temp)
            tool = str(SCRIPTS / 'stand-wt.py')
            run('git', 'branch', 'feat/kept')
            dead = repo / '.stand' / 'registry' / 'legacy-dead.json'
            kept = repo / '.stand' / 'registry' / 'legacy-branch.json'
            bound = repo / '.stand' / 'registry' / 'legacy-bound.json'
            task_row = repo / '.stand' / 'registry' / 'task-500.json'
            dead.write_text(json.dumps({'wt': 'legacy-dead', 'state': 'closed',
                                        'path': str(repo / '.stand' / 'worktrees' / 'no-such-tree'),
                                        'branch': 'feat/no-such-branch'}), encoding='utf-8')
            kept.write_text(json.dumps({'wt': 'legacy-branch', 'state': 'closed',
                                        'path': str(repo / '.stand' / 'worktrees' / 'no-tree-either'),
                                        'branch': 'feat/kept'}), encoding='utf-8')
            bound.write_text(json.dumps({'wt': 'legacy-bound', 'state': 'closed', 'path': '', 'branch': ''}), encoding='utf-8')
            task_row.write_text(json.dumps({'wt': 'task-500', 'state': 'closed', 'path': '', 'branch': ''}), encoding='utf-8')
            self._binding(repo, 800, worktreeId='legacy-bound')
            # dry-run is the default: nothing is removed
            out = run('python3', tool, '--root', str(repo), 'legacy-clean')
            self.assertIn('DRY-RUN legacy-dead.json', out)
            self.assertIn('KEEP legacy-branch.json: branch-exists', out)
            self.assertIn('KEEP legacy-bound.json: a binding references worktreeId=legacy-bound', out)
            self.assertIn('DRY-RUN: 1 legacy row(s)', out)
            self.assertTrue(dead.exists())
            # --apply snapshots the whole row into the audit trail, then removes it
            out = run('python3', tool, '--root', str(repo), 'legacy-clean', '--apply')
            self.assertIn('APPLIED: removed 1 row(s)', out)
            self.assertFalse(dead.exists())
            self.assertTrue(kept.exists() and bound.exists() and task_row.exists())
            audit_lines = [json.loads(x) for x in (repo / '.stand' / 'registry' / 'legacy-clean-audit.jsonl').read_text(encoding='utf-8').splitlines()]
            self.assertEqual(len(audit_lines), 1)
            self.assertEqual(audit_lines[0]['kind'], 'legacy-clean')
            self.assertEqual(audit_lines[0]['file'], 'legacy-dead.json')
            self.assertEqual(audit_lines[0]['row']['wt'], 'legacy-dead')
            # second pass finds nothing left
            out = run('python3', tool, '--root', str(repo), 'legacy-clean')
            self.assertIn('0 legacy row(s)', out)
            self.assertTrue((repo / '.stand' / 'registry' / 'legacy-clean-audit.jsonl').exists())


if __name__ == '__main__':
    unittest.main()
