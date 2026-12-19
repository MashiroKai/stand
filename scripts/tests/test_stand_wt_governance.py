#!/usr/bin/env python3
"""Isolated synthetic Git integration tests for stand-wt.py branch governance (Phase 1 + 2)."""
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
TOOL = str(SCRIPTS / 'stand-wt.py')
REQUIRED = ('--owner', 'test-owner', '--session', 'test-session')


def make_runner(case, repo):
    def run(*cmd, cwd=repo, expect=0, env=None):
        merged_env = os.environ.copy()
        # Hermetic default data root: no task ledger unless a test writes one under it.
        merged_env.setdefault('STAND_HOME', str(repo / '.stand' / 'test-data-root'))
        if env:
            merged_env.update(env)
        p = subprocess.run(
            cmd,
            cwd=cwd,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=merged_env,
        )
        if p.returncode != expect:
            print('$', ' '.join(map(str, cmd)), '\n', p.stdout, sep='')
        case.assertEqual(p.returncode, expect, msg=f'cmd={cmd}\noutput={p.stdout}')
        return p.stdout

    return run


def init_repo(run, repo):
    run('git', 'init', '-q', '-b', 'main', cwd=repo)
    run('git', 'config', 'user.email', 'scratch@example.invalid', cwd=repo)
    run('git', 'config', 'user.name', 'Scratch', cwd=repo)
    (repo / '.gitignore').write_text('/.stand/\n', encoding='utf-8')
    (repo / 'seed.txt').write_text('seed\n', encoding='utf-8')
    run('git', 'add', '.gitignore', 'seed.txt', cwd=repo)
    run('git', 'commit', '-qm', 'init main', cwd=repo)
    run('git', 'checkout', '-q', '-b', 'feat/base', cwd=repo)
    (repo / 'seed.txt').write_text('base\n', encoding='utf-8')
    run('git', 'add', 'seed.txt', cwd=repo)
    run('git', 'commit', '-qm', 'init feat/base', cwd=repo)


class BranchGovernanceTests(unittest.TestCase):
    def test_reconcile_reports_three_way_differences_without_writes(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            run('python3', TOOL, '--root', str(repo), 'new', 'registered', '--purpose', 'tracked', '--task', 'task-registered', *REQUIRED)
            run('python3', TOOL, '--root', str(repo), 'new', 'git-only', '--purpose', 'registered before fixture', '--task', 'task-git-only', *REQUIRED)
            registry = repo / '.stand' / 'registry' / 'git-only.json'
            registry.unlink()
            ghost = repo / '.stand' / 'worktrees' / 'directory-only'
            ghost.mkdir()
            before = run('git', 'rev-parse', 'feat/base').strip()
            output = run('python3', TOOL, '--root', str(repo), 'reconcile', '--check', expect=1)
            self.assertIn('[git-only] git-only', output)
            self.assertIn('[directory-only] directory-only', output)
            self.assertIn('owner=unassigned', output)
            self.assertIn('never auto-delete', output)
            self.assertEqual(run('git', 'rev-parse', 'feat/base').strip(), before)
            self.assertTrue(ghost.exists())
            self.assertFalse(registry.exists())

    def test_new_registry_and_20_worktree_cap(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            # Missing purpose/ownership/session is rejected before creating a worktree.
            out = run('python3', TOOL, '--root', str(repo), 'new', 'missing-fields', expect=2)
            self.assertIn('--purpose is required', out)
            out = run('python3', TOOL, '--root', str(repo), 'new', 'missing-owners', '--purpose', 'x', expect=2)
            self.assertIn('--task, --owner, and --session are required', out)

            # Create 20 in-use worktrees with required registry metadata.
            for i in range(20):
                wt_name = f'wt-{i:02d}'
                out = run(
                    'python3', TOOL, '--root', str(repo), 'new', wt_name,
                    '--purpose', f'task {i}',
                    '--task', f'task-{1000 + i}',
                    '--owner', 'test-owner', '--session', f'session-{i}',
                    '--ttl-days', '5',
                )
                self.assertIn('Registry:', out.replace('registry ', 'Registry:'))
                reg_file = repo / '.stand' / 'registry' / f'{wt_name}.json'
                self.assertTrue(reg_file.is_file())
                reg = json.loads(reg_file.read_text(encoding='utf-8'))
                self.assertEqual(reg['wt'], wt_name)
                self.assertEqual(reg['branch'], f'feat/{wt_name}')
                self.assertEqual(reg['purpose'], f'task {i}')
                self.assertEqual(reg['task_id'], f'task-{1000 + i}')
                self.assertEqual(reg['owner'], 'test-owner')
                self.assertEqual(reg['session_id'], f'session-{i}')
                self.assertEqual(reg['ttl_days'], 5)
                self.assertEqual(reg['state'], 'active')
                self.assertFalse(reg['pin'])

            # 21st worktree is blocked without an exception and cannot be created implicitly.
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-20', '--purpose', 'over cap', '--task', 'task-over', '--owner', 'test-owner', '--session', 'session-over', expect=2)
            self.assertIn('in-use worktree cap reached (20/20)', out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 'wt-20').exists())

            # Emergency requires explicit reason and expiry; record both without auto-pin.
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-20', '--purpose', 'emergency override', '--task', 'task-over', '--owner', 'test-owner', '--session', 'session-over', '--emergency', expect=2)
            self.assertIn('--emergency requires --emergency-reason and --emergency-until', out)
            future = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-20', '--purpose', 'emergency override', '--task', 'task-over', '--owner', 'test-owner', '--session', 'session-over', '--emergency', '--emergency-reason', 'capacity spike', '--emergency-until', future)
            self.assertIn('WARNING: bypassing in-use worktree cap (20/20)', out)
            reg20 = json.loads((repo / '.stand' / 'registry' / 'wt-20.json').read_text(encoding='utf-8'))
            self.assertFalse(reg20['pin'])
            self.assertEqual(reg20['emergency_reason'], 'capacity spike')
            self.assertEqual(reg20['session_id'], 'session-over')

    def test_orphan_claim_and_dirty_archive_are_non_destructive(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            run('python3', TOOL, '--root', str(repo), 'new', 'orphan-test', '--purpose', 'orphan fixture', '--task', 'task-orphan', '--owner', 'old-owner', '--session', 'old-session')
            wt = repo / '.stand' / 'worktrees' / 'orphan-test'
            (wt / 'wip.txt').write_text('uncommitted data\n', encoding='utf-8')
            reg_path = repo / '.stand' / 'registry' / 'orphan-test.json'
            reg = json.loads(reg_path.read_text(encoding='utf-8'))
            reg['last_heartbeat_at'] = '2020-01-01T00:00:00+00:00'
            reg_path.write_text(json.dumps(reg), encoding='utf-8')
            out = run('python3', TOOL, '--root', str(repo), 'orphan', '--grace-hours', '2', expect=1)
            self.assertIn('ORPHAN-CANDIDATE orphan-test', out)
            claim = run('python3', TOOL, '--root', str(repo), 'claim', 'orphan-test', '--owner', 'new-owner', '--session', 'new-session')
            self.assertIn('CLAIMED orphan-test', claim)
            out = run('python3', TOOL, '--root', str(repo), 'orphan', '--grace-hours', '2')
            self.assertNotIn('ORPHAN-CANDIDATE orphan-test', out)
            archived = run('python3', TOOL, '--root', str(repo), 'archive-dirty', 'orphan-test')
            self.assertIn('retain_days=30', archived)
            self.assertTrue(wt.exists())
            self.assertTrue((wt / 'wip.txt').exists())
            archive = next((repo / '.stand' / 'archive' / 'orphan').glob('*.tar.gz'))
            self.assertTrue(archive.is_file())

    def test_pin_request_pending_is_not_approval(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            run('python3', TOOL, '--root', str(repo), 'new', 'retain', '--purpose', 'keep for review', '--task', 'task-retain', '--owner', 'owner', '--session', 'session-retain')
            out = run('python3', TOOL, '--root', str(repo), 'pin-request', 'retain', '--reason', 'review needed', '--until', (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=3)).isoformat(), '--applicant', 'owner')
            self.assertIn('approval=pending', out)
            reg = json.loads((repo / '.stand' / 'registry' / 'retain.json').read_text(encoding='utf-8'))
            self.assertEqual(reg['retain_request']['approval'], 'pending')
            self.assertFalse(reg['pin'])
            out = run('python3', TOOL, '--root', str(repo), 'new', 'self-pin', '--purpose', 'cannot self approve', '--task', 'task-self-pin', '--owner', 'owner', '--session', 'session-self-pin', '--pin', '--pin-reason', 'self approval', expect=2)
            self.assertIn('--pin is not self-approval', out)

    def test_status_detects_stale_drifted_merged_and_detached(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            # 1. Merged hanging worktree
            run('python3', TOOL, '--root', str(repo), 'new', 'merged-wt', '--purpose', 'already merged', '--task', 'task-merged', *REQUIRED)
            # 2. Stale + drifted worktree (old commit > 7 days ago, and feat/base advances > 30 commits)
            run('python3', TOOL, '--root', str(repo), 'new', 'stale-wt', '--purpose', 'old work', '--task', 'task-stale', *REQUIRED)
            stale_path = repo / '.stand' / 'worktrees' / 'stale-wt'
            (stale_path / 'old.txt').write_text('old\n', encoding='utf-8')
            run('git', 'add', 'old.txt', cwd=stale_path)
            old_env = {'GIT_AUTHOR_DATE': '2020-01-01T00:00:00Z', 'GIT_COMMITTER_DATE': '2020-01-01T00:00:00Z'}
            run('git', 'commit', '-qm', 'very old commit', cwd=stale_path, env=old_env)

            # 3. Detached orphan worktree
            detached_path = repo / '.stand' / 'worktrees' / 'ghost-wt'
            run('git', 'worktree', 'add', '--detach', str(detached_path), 'feat/base', cwd=repo)

            # Advance feat/base by 32 commits so stale-wt is drifted (>30 commits behind).
            for i in range(32):
                (repo / 'advance.txt').write_text(f'{i}\n', encoding='utf-8')
                run('git', 'add', 'advance.txt', cwd=repo)
                run('git', 'commit', '-qm', f'advance {i}', cwd=repo)

            out = run('python3', TOOL, '--root', str(repo), 'status', '--json')
            data = json.loads(out)
            summary = data['summary']
            self.assertEqual(summary['in_use_worktrees'], 3)
            self.assertEqual(summary['merged_hanging'], 1)
            self.assertEqual(summary['detached_orphan'], 1)
            self.assertEqual(summary['stale'], 1)
            self.assertEqual(summary['drifted'], 1)

            by_wt = {w['wt']: w for w in data['worktrees']}
            self.assertIn('merged_hanging', by_wt['merged-wt']['flags'])
            self.assertIn('stale', by_wt['stale-wt']['flags'])
            self.assertIn('drifted', by_wt['stale-wt']['flags'])
            self.assertIn('detached_orphan', by_wt['ghost-wt']['flags'])

    def test_gc_dry_run_apply_dirty_pin_and_detached_protection(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            # Clean merged worktree -> should be removed by gc --apply
            run('python3', TOOL, '--root', str(repo), 'new', 'clean-merged', '--purpose', 'clean merged', '--task', 'task-clean-merged', *REQUIRED)
            # Dirty merged worktree -> must be skipped
            run('python3', TOOL, '--root', str(repo), 'new', 'dirty-merged', '--purpose', 'dirty merged', '--task', 'task-dirty-merged', *REQUIRED)
            (repo / '.stand' / 'worktrees' / 'dirty-merged' / 'wip.txt').write_text('wip\n', encoding='utf-8')
            # Previously pinned hint is not an approval and must not prevent cleanup.
            run('python3', TOOL, '--root', str(repo), 'new', 'pinned-merged', '--purpose', 'demo', '--task', 'task-pinned', *REQUIRED)
            run('python3', TOOL, '--root', str(repo), 'pin-request', 'pinned-merged', '--reason', 'keep demo', '--until', (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat(), '--applicant', 'test-owner')
            reg_path = repo / '.stand' / 'registry' / 'pinned-merged.json'
            reg = json.loads(reg_path.read_text(encoding='utf-8'))
            reg['retain_request']['approval'] = 'approved'
            reg['retain_request']['until'] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            reg_path.write_text(json.dumps(reg), encoding='utf-8')
            # Unmerged clean worktree -> must not be touched
            run('python3', TOOL, '--root', str(repo), 'new', 'active-wt', '--purpose', 'in flight', '--task', 'task-active', *REQUIRED)
            active_path = repo / '.stand' / 'worktrees' / 'active-wt'
            (active_path / 'feat.txt').write_text('wip\n', encoding='utf-8')
            run('git', 'add', 'feat.txt', cwd=active_path)
            run('git', 'commit', '-qm', 'unmerged commit', cwd=active_path)
            # Clean detached + dirty detached
            clean_ghost = repo / '.stand' / 'worktrees' / 'clean-ghost'
            dirty_ghost = repo / '.stand' / 'worktrees' / 'dirty-ghost'
            run('git', 'worktree', 'add', '--detach', str(clean_ghost), 'feat/base', cwd=repo)
            run('git', 'worktree', 'add', '--detach', str(dirty_ghost), 'feat/base', cwd=repo)
            (dirty_ghost / 'untracked.txt').write_text('x\n', encoding='utf-8')

            # Dry-run mutates nothing.
            dry_out = run('python3', TOOL, '--root', str(repo), 'gc', '--include-detached')
            self.assertIn('DRY-RUN merged worktree clean-merged', dry_out)
            self.assertIn('DRY-RUN detached worktree clean-ghost', dry_out)
            self.assertIn('SKIP worktree+branch dirty-merged (feat/dirty-merged): dirty=True', dry_out)
            self.assertIn('SKIP worktree+branch pinned-merged (feat/pinned-merged): pinned (keep demo)', dry_out)
            self.assertIn('SKIP worktree dirty-ghost: dirty=True', dry_out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 'clean-merged').exists())
            self.assertTrue(clean_ghost.exists())

            # Apply removes only clean-merged + feat/clean-merged + clean-ghost.
            apply_out = run('python3', TOOL, '--root', str(repo), 'gc', '--apply', '--include-detached')
            self.assertIn('DELETE merged worktree clean-merged', apply_out)
            self.assertIn('DELETE detached worktree clean-ghost', apply_out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 'clean-merged').exists())
            self.assertFalse(clean_ghost.exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/clean-merged', expect=1)

            # Protected trees/branches remain intact.
            self.assertTrue((repo / '.stand' / 'worktrees' / 'dirty-merged').exists())
            self.assertTrue((repo / '.stand' / 'worktrees' / 'pinned-merged').exists())
            self.assertTrue((repo / '.stand' / 'worktrees' / 'active-wt').exists())
            self.assertTrue(dirty_ghost.exists())
            reg = json.loads((repo / '.stand' / 'registry' / 'clean-merged.json').read_text(encoding='utf-8'))
            self.assertEqual(reg['state'], 'merged')

    def test_land_never_checks_out_primary_target_branch(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            run('git', 'checkout', '-q', 'main')
            primary_branch = run('git', 'branch', '--show-current').strip()
            run('python3', TOOL, '--root', str(repo), 'new', 'land-main', '--purpose', 'isolated target test', '--task', 'task-land', *REQUIRED)
            wt = repo / '.stand' / 'worktrees' / 'land-main'
            (wt / 'landed.txt').write_text('landed\n', encoding='utf-8')
            run('git', 'add', 'landed.txt', cwd=wt)
            run('git', 'commit', '-qm', 'landed feature', cwd=wt)
            run('python3', TOOL, '--root', str(repo), 'land', 'land-main')
            self.assertEqual(run('git', 'branch', '--show-current', cwd=repo).strip(), primary_branch)
            self.assertEqual(run('git', 'show', 'feat/base:landed.txt').strip(), 'landed')
            self.assertFalse((repo / 'landed.txt').exists())

    def test_land_cycle_gate_and_pin_protection(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            # 1. Normal feature worktree: dry-run, failing gate, then passing gate.
            # Keep primary checked out at its baseline (e.g. dev/main or feat/base); land must never switch it or run merge there.
            primary_branch = run('git', 'branch', '--show-current').strip()
            main_worktree_path = run('git', 'worktree', 'list', '--porcelain').splitlines()[0][9:]
            run('python3', TOOL, '--root', str(repo), 'new', 'feat-a', '--purpose', 'deliver feature A', '--task', 'task-1', *REQUIRED)
            wt_a = repo / '.stand' / 'worktrees' / 'feat-a'
            (wt_a / 'a.txt').write_text('feature A\n', encoding='utf-8')
            run('git', 'add', 'a.txt', cwd=wt_a)
            run('git', 'commit', '-qm', 'add feature A', cwd=wt_a)

            dry = run('python3', TOOL, '--root', str(repo), 'land', 'feat-a', '--dry-run')
            self.assertIn('DRY-RUN land feat-a: feat/feat-a -> feat/base (--no-ff)', dry)
            self.assertTrue(wt_a.exists())

            # Failing gate retains worktree and branch.
            fail_out = run('python3', TOOL, '--root', str(repo), 'land', 'feat-a', '--gate-cmd', 'python3 -c "import sys; sys.exit(1)"', expect=2)
            self.assertIn('merge gate failed', fail_out)
            self.assertTrue(wt_a.exists())
            self.assertEqual(run('git', 'branch', '--show-current', cwd=main_worktree_path).strip(), primary_branch)
            # Negative control: production invocation points at branch checkout/merge in primary;
            # this guard intentionally goes red if either behavior returns.
            land_source = Path(TOOL).read_text(encoding='utf-8')
            self.assertNotIn("['git', 'checkout', target_branch]", land_source)
            self.assertIn("['git', 'merge', '--no-ff', '--no-edit', branch]", land_source)
            self.assertIn("cwd=merge_wt,", land_source)
            self.assertNotIn("['git', 'merge', '--no-ff', '--no-edit', branch],\n        cwd=project", land_source)

            # Passing gate on a fresh feature worktree cleans up worktree + branch and updates registry.
            run('python3', TOOL, '--root', str(repo), 'new', 'feat-b', '--purpose', 'deliver feature B', '--task', 'task-2', *REQUIRED)
            wt_b = repo / '.stand' / 'worktrees' / 'feat-b'
            (wt_b / 'b.txt').write_text('feature B\n', encoding='utf-8')
            run('git', 'add', 'b.txt', cwd=wt_b)
            run('git', 'commit', '-qm', 'add feature B', cwd=wt_b)

            land_out = run('python3', TOOL, '--root', str(repo), 'land', 'feat-b', '--gate-cmd', 'python3 -c "import sys; sys.exit(0)"')
            self.assertIn('LANDED feat-b (feat/feat-b -> feat/base); removed worktree and branch', land_out)
            self.assertEqual(run('git', 'branch', '--show-current', cwd=main_worktree_path).strip(), primary_branch)
            self.assertFalse(wt_b.exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/feat-b', expect=1)
            reg_b = json.loads((repo / '.stand' / 'registry' / 'feat-b.json').read_text(encoding='utf-8'))
            self.assertEqual(reg_b['state'], 'merged')
            self.assertEqual(reg_b['merge_target'], 'feat/base')
            self.assertEqual(reg_b['merge_commit'], run('git', 'rev-parse', 'feat/base').strip())
            self.assertEqual(run('git', 'show', 'feat/base:b.txt').strip(), 'feature B')
            self.assertFalse((repo / 'b.txt').exists())

            # 2. Pinned worktree merges into feat/base but keeps worktree & branch.
            run('python3', TOOL, '--root', str(repo), 'new', 'demo-c', '--purpose', 'demo C', '--task', 'task-demo', *REQUIRED)
            run('python3', TOOL, '--root', str(repo), 'pin-request', 'demo-c', '--reason', 'demo retention', '--until', (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat(), '--applicant', 'test-owner')
            demo_reg_path = repo / '.stand' / 'registry' / 'demo-c.json'
            demo_reg = json.loads(demo_reg_path.read_text(encoding='utf-8'))
            demo_reg['retain_request']['approval'] = 'approved'
            demo_reg['retain_request']['until'] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            demo_reg_path.write_text(json.dumps(demo_reg), encoding='utf-8')
            wt_c = repo / '.stand' / 'worktrees' / 'demo-c'
            (wt_c / 'c.txt').write_text('demo C\n', encoding='utf-8')
            run('git', 'add', 'c.txt', cwd=wt_c)
            run('git', 'commit', '-qm', 'add demo C', cwd=wt_c)

            pin_out = run('python3', TOOL, '--root', str(repo), 'land', 'demo-c')
            self.assertIn('kept worktree and branch (pinned: demo retention)', pin_out)
            self.assertTrue(wt_c.exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/demo-c')
            reg_c = json.loads((repo / '.stand' / 'registry' / 'demo-c.json').read_text(encoding='utf-8'))
            self.assertEqual(reg_c['state'], 'merged')
            manual = [
                json.loads(line)
                for line in (repo / '.stand' / 'registry' / 'cleanup-manual.jsonl').read_text(encoding='utf-8').splitlines()
                if line.strip()
            ]
            self.assertTrue(
                any(m['wt'] == 'demo-c' and m['reason'] == 'PINNED_WORKTREE' and m['source'] == 'stand-wt land' for m in manual),
                manual,
            )

    def test_gc_ttl_expired_unmerged_demotes_to_branch_only_and_protects_dirty(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            old_env = {'GIT_AUTHOR_DATE': '2020-01-01T00:00:00Z', 'GIT_COMMITTER_DATE': '2020-01-01T00:00:00Z'}

            # 1. Clean unmerged worktree past 7-day TTL -> gc --apply removes WT, keeps branch, sets state=branch_only
            run('python3', TOOL, '--root', str(repo), 'new', 'ttl-clean', '--purpose', 'stale feature', '--task', 'task-ttl-1', *REQUIRED)
            wt_clean = repo / '.stand' / 'worktrees' / 'ttl-clean'
            (wt_clean / 'work.txt').write_text('unmerged work\n', encoding='utf-8')
            run('git', 'add', 'work.txt', cwd=wt_clean)
            run('git', 'commit', '-qm', 'old unmerged commit', cwd=wt_clean, env=old_env)

            # 2. Dirty unmerged worktree past 7-day TTL -> must be skipped to protect WIP
            run('python3', TOOL, '--root', str(repo), 'new', 'ttl-dirty', '--purpose', 'dirty stale feature', '--task', 'task-ttl-2', *REQUIRED)
            wt_dirty = repo / '.stand' / 'worktrees' / 'ttl-dirty'
            (wt_dirty / 'dirty.txt').write_text('old commit\n', encoding='utf-8')
            run('git', 'add', 'dirty.txt', cwd=wt_dirty)
            run('git', 'commit', '-qm', 'old commit', cwd=wt_dirty, env=old_env)
            (wt_dirty / 'wip.txt').write_text('uncommitted wip\n', encoding='utf-8')

            # 3. Pinned unmerged worktree past 7-day TTL -> must be skipped
            run('python3', TOOL, '--root', str(repo), 'new', 'ttl-pinned', '--purpose', 'pinned stale', '--task', 'task-ttl-3', *REQUIRED)
            run('python3', TOOL, '--root', str(repo), 'pin-request', 'ttl-pinned', '--reason', 'keep wt', '--until', (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat(), '--applicant', 'test-owner')
            pinned_reg_path = repo / '.stand' / 'registry' / 'ttl-pinned.json'
            pinned_reg = json.loads(pinned_reg_path.read_text(encoding='utf-8'))
            pinned_reg['retain_request']['approval'] = 'approved'
            pinned_reg['retain_request']['until'] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            pinned_reg_path.write_text(json.dumps(pinned_reg), encoding='utf-8')
            wt_pinned = repo / '.stand' / 'worktrees' / 'ttl-pinned'
            (wt_pinned / 'pin.txt').write_text('pinned\n', encoding='utf-8')
            run('git', 'add', 'pin.txt', cwd=wt_pinned)
            run('git', 'commit', '-qm', 'old pinned commit', cwd=wt_pinned, env=old_env)

            # Dry-run previews ttl-clean without removing it.
            dry_out = run('python3', TOOL, '--root', str(repo), 'gc')
            self.assertIn('DRY-RUN ttl-expired worktree ttl-clean', dry_out)
            self.assertIn('keeping branch feat/ttl-clean (branch_only)', dry_out)
            self.assertIn('SKIP worktree (ttl) ttl-dirty (feat/ttl-dirty): dirty=True', dry_out)
            self.assertIn('SKIP worktree (ttl) ttl-pinned (feat/ttl-pinned): pinned (keep wt)', dry_out)
            self.assertTrue(wt_clean.exists())

            # Before apply: 3 in-use worktrees
            status_before = json.loads(run('python3', TOOL, '--root', str(repo), 'status', '--json'))
            self.assertEqual(status_before['summary']['in_use_worktrees'], 3)

            # Apply: removes ttl-clean WT only, keeps feat/ttl-clean branch, updates registry to branch_only
            apply_out = run('python3', TOOL, '--root', str(repo), 'gc', '--apply')
            self.assertIn('DELETE ttl-expired worktree ttl-clean', apply_out)
            self.assertIn('keeping branch feat/ttl-clean (branch_only)', apply_out)
            self.assertIn('removed_worktrees=1 removed_branches=0', apply_out)
            self.assertFalse(wt_clean.exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/ttl-clean')

            reg_clean = json.loads((repo / '.stand' / 'registry' / 'ttl-clean.json').read_text(encoding='utf-8'))
            self.assertEqual(reg_clean['state'], 'branch_only')
            self.assertEqual(reg_clean['purpose'], 'stale feature')
            self.assertEqual(reg_clean['task_id'], 'task-ttl-1')
            self.assertIn('demoted_at', reg_clean)

            # Dirty and pinned worktrees remain intact.
            self.assertTrue(wt_dirty.exists())
            self.assertTrue(wt_pinned.exists())

            # After apply: in_use_worktrees drops to 2, and feat/ttl-clean appears in unlinked_branches with state=branch_only
            status_after = json.loads(run('python3', TOOL, '--root', str(repo), 'status', '--json'))
            self.assertEqual(status_after['summary']['in_use_worktrees'], 2)
            unlinked = {b['branch']: b for b in status_after['unlinked_branches']}
            self.assertIn('feat/ttl-clean', unlinked)
            self.assertEqual(unlinked['feat/ttl-clean']['state'], 'branch_only')
            self.assertEqual(unlinked['feat/ttl-clean']['purpose'], 'stale feature')


    def test_new_reclaims_merged_idle_before_cap_and_records_emergency(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)

            for i in range(20):
                run(
                    'python3', TOOL, '--root', str(repo), 'new', f'wt-{i:02d}',
                    '--purpose', f'task {i}',
                    '--task', f'task-{2000 + i}',
                    '--owner', 'test-owner', '--session', f'session-{i}',
                )

            old_iso = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=48)).isoformat(timespec='seconds')
            old_ts = dt.datetime.now(dt.timezone.utc).timestamp() - 48 * 3600

            def age_registry(wt_name):
                reg_path = repo / '.stand' / 'registry' / f'{wt_name}.json'
                reg = json.loads(reg_path.read_text(encoding='utf-8'))
                reg['created_at'] = old_iso
                reg_path.write_text(json.dumps(reg), encoding='utf-8')
                os.utime(reg_path, (old_ts, old_ts))

            # wt-00: merged + clean + idle -> reclaimable
            age_registry('wt-00')
            # wt-01: dirty merged worktree -> never reclaimed
            age_registry('wt-01')
            (repo / '.stand' / 'worktrees' / 'wt-01' / 'wip.txt').write_text('wip\n', encoding='utf-8')
            # wt-02: pinned merged worktree -> never reclaimed
            run('python3', TOOL, '--root', str(repo), 'pin-request', 'wt-02', '--reason', 'retain wt-02', '--until', (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat(), '--applicant', 'test-owner')
            reg02_path = repo / '.stand' / 'registry' / 'wt-02.json'
            reg02 = json.loads(reg02_path.read_text(encoding='utf-8'))
            reg02['retain_request']['approval'] = 'approved'
            reg02['retain_request']['until'] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            reg02_path.write_text(json.dumps(reg02), encoding='utf-8')
            age_registry('wt-02')
            # wt-03: idle but has an unmerged commit -> never reclaimed
            wt03 = repo / '.stand' / 'worktrees' / 'wt-03'
            (wt03 / 'feat.txt').write_text('unmerged\n', encoding='utf-8')
            run('git', 'add', 'feat.txt', cwd=wt03)
            run('git', 'commit', '-qm', 'unmerged commit', cwd=wt03)
            age_registry('wt-03')

            # 21st creation: pre-create reclaim frees wt-00, then creation succeeds without --emergency.
            out = run(
                'python3', TOOL, '--root', str(repo), 'new', 'wt-20',
                '--purpose', 'after reclaim',
                '--task', 'task-20',
                '--owner', 'test-owner', '--session', 'session-20',
            )
            self.assertIn('AUTO-RECLAIM merged worktree wt-00', out)
            self.assertIn('Pre-create reclaim: 1 merged idle worktree(s) reclaimed: wt-00', out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 'wt-00').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-00', expect=1)
            reg00 = json.loads((repo / '.stand' / 'registry' / 'wt-00.json').read_text(encoding='utf-8'))
            self.assertEqual(reg00['state'], 'merged')
            self.assertEqual(reg00['reclaimed_by'], 'auto-reclaim-before-new')
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-20').exists())
            # Protected classes are untouched.
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-01').exists())
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-02').exists())
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-03').exists())
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-19').exists(), 'non-idle merged worktree must not be reclaimed')

            status = json.loads(run('python3', TOOL, '--root', str(repo), 'status', '--json'))
            self.assertEqual(status['summary']['in_use_worktrees'], 20)

            # At cap with no reclaimable idle tree (idle threshold huge) -> blocked without override.
            out = run(
                'python3', TOOL, '--root', str(repo), 'new', 'wt-21',
                '--purpose', 'over cap',
                '--task', 'task-21',
                '--owner', 'test-owner', '--session', 'session-21',
                '--reclaim-idle-hours', '100000',
                expect=2,
            )
            self.assertIn('in-use worktree cap reached (20/20)', out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 'wt-21').exists())

            # Emergency override remains explicit and records who/why/until/session/at.
            future = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
            out = run(
                'python3', TOOL, '--root', str(repo), 'new', 'wt-21',
                '--purpose', 'emergency',
                '--task', 'task-21',
                '--owner', 'test-owner', '--session', 'session-21',
                '--reclaim-idle-hours', '100000',
                '--emergency',
                '--emergency-reason', 'capacity spike',
                '--emergency-until', future,
                '--emergency-by', 'author-override',
            )
            self.assertIn('WARNING: bypassing in-use worktree cap (20/20) via --emergency', out)
            reg21 = json.loads((repo / '.stand' / 'registry' / 'wt-21.json').read_text(encoding='utf-8'))
            self.assertEqual(reg21['emergency_by'], 'author-override')
            self.assertEqual(reg21['emergency_reason'], 'capacity spike')
            self.assertEqual(reg21['emergency_session'], 'session-21')
            self.assertTrue(reg21['emergency_at'])
            self.assertTrue(reg21['emergency_until'])

    def test_new_detached_worktree_registered_and_counted(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            base_sha = run('git', 'rev-parse', 'feat/base').strip()

            # --detach cannot be combined with --branch or a non-feat/base base.
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-bad', '--purpose', 'x', '--task', 'task-bad', *REQUIRED, '--detach', '--branch', 'feat/nope', expect=2)
            self.assertIn('--branch cannot be combined with --detach', out)
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-bad', '--purpose', 'x', '--task', 'task-bad', *REQUIRED, '--detach', '--base', 'main', expect=2)
            self.assertIn('detached worktrees must use --base feat/base', out)

            out = run(
                'python3', TOOL, '--root', str(repo), 'new', 'wt-det',
                '--purpose', 'detached scratch',
                '--task', 'task-det',
                '--owner', 'test-owner', '--session', 'session-det',
                '--detach',
            )
            self.assertIn('Base verified: detached at feat/base', out)
            wt_path = repo / '.stand' / 'worktrees' / 'wt-det'
            self.assertTrue(wt_path.is_dir())
            reg = json.loads((repo / '.stand' / 'registry' / 'wt-det.json').read_text(encoding='utf-8'))
            self.assertEqual(reg['branch'], '')
            self.assertTrue(reg['detached'])
            self.assertEqual(reg['state'], 'active')
            self.assertEqual(reg['base_ref'], 'feat/base')
            self.assertEqual(reg['base_sha'], base_sha)
            self.assertEqual(run('git', 'rev-parse', 'HEAD', cwd=wt_path).strip(), base_sha)
            run('git', 'symbolic-ref', '-q', 'HEAD', cwd=wt_path, expect=1)
            porcelain = run('git', 'worktree', 'list', '--porcelain', cwd=repo)
            self.assertIn('detached', porcelain)
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-det', cwd=repo, expect=1)

            # Registered detached tree is counted as in-use and is visible to reconcile without drift.
            status = json.loads(run('python3', TOOL, '--root', str(repo), 'status', '--json'))
            self.assertEqual(status['summary']['in_use_worktrees'], 1)
            self.assertTrue(any(w['wt'] == 'wt-det' and w['detached'] for w in status['worktrees']))
            out = run('python3', TOOL, '--root', str(repo), 'reconcile', '--check')
            self.assertNotIn('wt-det', out)

            # It consumes a cap slot: 19 more brings the total to 20, the 21st is blocked.
            for i in range(19):
                run(
                    'python3', TOOL, '--root', str(repo), 'new', f'wt-{i:02d}',
                    '--purpose', f'task {i}', '--task', f'task-{3000 + i}', *REQUIRED,
                )
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-over', '--purpose', 'over cap', '--task', 'task-over', *REQUIRED, expect=2)
            self.assertIn('in-use worktree cap reached (20/20)', out)

    @unittest.skipUnless(os.name == 'nt', 'Windows junction residue test')
    def test_land_cleans_windows_junction_residue(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            ext = Path(tempfile.mkdtemp(prefix='wt-ext-nm-'))
            try:
                (ext / 'marker.txt').write_text('external dependency content\n', encoding='utf-8')
                exclude = repo / '.git' / 'info' / 'exclude'
                exclude.parent.mkdir(parents=True, exist_ok=True)
                with exclude.open('a', encoding='utf-8') as fh:
                    fh.write('\nnode_modules\n')
                run(
                    'python3', TOOL, '--root', str(repo), 'new', 'wt-junc',
                    '--purpose', 'junction fixture', '--task', 'task-junc', *REQUIRED,
                )
                wt_path = repo / '.stand' / 'worktrees' / 'wt-junc'
                try:
                    mk = subprocess.run(
                        ['cmd', '/c', 'mklink', '/J', str(wt_path / 'node_modules'), str(ext)],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                except OSError as exc:
                    self.skipTest(f'mklink unavailable: {exc}')
                self.assertEqual(mk.returncode, 0, 'mklink /J failed')
                self.assertTrue((wt_path / 'node_modules' / 'marker.txt').is_file())
                self.assertEqual(run('git', 'status', '--porcelain', cwd=wt_path), '')
                (wt_path / 'feature.txt').write_text('feature work\n', encoding='utf-8')
                run('git', 'add', 'feature.txt', cwd=wt_path)
                run('git', 'commit', '-qm', 'feature commit', cwd=wt_path)

                out = run('python3', TOOL, '--root', str(repo), 'land', 'wt-junc')
                self.assertIn('LANDED wt-junc', out)
                self.assertIn('removed worktree and branch', out)
                self.assertFalse(wt_path.exists())
                run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-junc', expect=1)
                self.assertEqual((ext / 'marker.txt').read_text(encoding='utf-8'), 'external dependency content\n')
                manual = repo / '.stand' / 'registry' / 'cleanup-manual.jsonl'
                self.assertFalse(manual.exists() and manual.read_text(encoding='utf-8').strip())
            finally:
                shutil.rmtree(ext, ignore_errors=True)

    def _age_registry(self, repo, wt_name, hours=48):
        reg_path = repo / '.stand' / 'registry' / f'{wt_name}.json'
        reg = json.loads(reg_path.read_text(encoding='utf-8'))
        old_iso = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)).isoformat(timespec='seconds')
        old_ts = dt.datetime.now(dt.timezone.utc).timestamp() - hours * 3600
        reg['created_at'] = old_iso
        reg_path.write_text(json.dumps(reg), encoding='utf-8')
        os.utime(reg_path, (old_ts, old_ts))
        return reg_path

    def _observe_entries(self, repo):
        f = repo / '.stand' / 'registry' / 'wt-auto-recycle-observe.jsonl'
        if not f.is_file():
            return []
        return [json.loads(line) for line in f.read_text(encoding='utf-8').splitlines() if line.strip()]

    def _write_task_ledger(self, repo, payload):
        data_root = repo / '.stand' / 'engine-data-root'
        data_root.mkdir(parents=True, exist_ok=True)
        path = data_root / 'tasks-v2.json'
        if isinstance(payload, str):
            path.write_text(payload, encoding='utf-8')
        else:
            path.write_text(json.dumps(payload), encoding='utf-8')
        return {'STAND_HOME': str(data_root)}

    def test_auto_reclaim_gates_drift_reference_and_emergency_window(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            names = ['t-old', 't-drift', 't-ref', 't-chg', 't-em']
            for n in names:
                run('python3', TOOL, '--root', str(repo), 'new', n, '--purpose', f'fixture {n}', '--task', f'task-{n}', *REQUIRED)
            # Age only after every fixture exists: the first `new` after an aged tree would
            # otherwise reclaim t-old before the gated run under test.
            for n in names:
                self._age_registry(repo, n)

            # t-drift: registry names another branch than the checked-out branch
            drift_path = repo / '.stand' / 'registry' / 't-drift.json'
            drift = json.loads(drift_path.read_text(encoding='utf-8'))
            drift['branch'] = 'feat/other-drift-branch'
            drift_path.write_text(json.dumps(drift), encoding='utf-8')
            # t-ref: active binding references the worktree
            bind_dir = repo / '.stand' / 'change-queue' / 'bindings'
            bind_dir.mkdir(parents=True, exist_ok=True)
            (bind_dir / 'task-7777.json').write_text(
                json.dumps({'taskId': 'task-7777', 'worktreeId': 't-ref', 'state': 'active', 'lifecycle': 'active'}),
                encoding='utf-8',
            )
            # t-chg: non-terminal change references the worktree
            chg_dir = repo / '.stand' / 'change-queue' / 'changes'
            chg_dir.mkdir(parents=True, exist_ok=True)
            (chg_dir / 'chg-testref.json').write_text(
                json.dumps({'changeId': 'chg-testref', 'status': 'needs_revision', 'worktreeId': 't-chg'}),
                encoding='utf-8',
            )
            # t-em: explicit emergency window still open
            em_path = repo / '.stand' / 'registry' / 't-em.json'
            em = json.loads(em_path.read_text(encoding='utf-8'))
            em['emergency_until'] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=12)).isoformat()
            em_path.write_text(json.dumps(em), encoding='utf-8')

            out = run('python3', TOOL, '--root', str(repo), 'new', 't-new', '--purpose', 'after gated reclaim', '--task', 'task-t-new', *REQUIRED)
            self.assertIn('AUTO-RECLAIM merged worktree t-old', out)
            self.assertIn('Pre-create reclaim: 1 merged idle worktree(s) reclaimed: t-old', out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 't-old').exists())
            for kept in ('t-drift', 't-ref', 't-chg', 't-em'):
                self.assertTrue((repo / '.stand' / 'worktrees' / kept).exists(), f'{kept} must be protected')
                run('git', 'show-ref', '--verify', '--quiet', f'refs/heads/feat/{kept}', expect=0)
            manual = [json.loads(line) for line in (repo / '.stand' / 'registry' / 'cleanup-manual.jsonl').read_text(encoding='utf-8').splitlines() if line.strip()]
            drift_entries = [e for e in manual if e.get('wt') == 't-drift']
            self.assertTrue(drift_entries, manual)
            self.assertEqual(drift_entries[0]['reason'], 'REGISTRY_BRANCH_DRIFT')
            for kept in ('t-ref', 't-chg', 't-em'):
                self.assertFalse(any(e.get('wt') == kept for e in manual), f'{kept} must be protected silently')

    def test_observe_mode_records_would_do_without_mutating(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            (repo / '.stand').mkdir(parents=True, exist_ok=True)
            cfg = repo / '.stand' / 'wt-auto-recycle.json'
            cfg.write_text(json.dumps({'observe': True}), encoding='utf-8')

            run('python3', TOOL, '--root', str(repo), 'new', 'wt-obs', '--purpose', 'observe fixture', '--task', 'task-obs', *REQUIRED)
            obs_reg_before = (repo / '.stand' / 'registry' / 'wt-obs.json').read_text(encoding='utf-8')
            self._age_registry(repo, 'wt-obs')

            # pre-create auto reclaim: would-do recorded, nothing deleted or updated
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-obs-new', '--purpose', 'second', '--task', 'task-obs2', *REQUIRED, '--reclaim-idle-hours', '24')
            self.assertIn('OBSERVE would reclaim merged worktree wt-obs', out)
            self.assertIn('Pre-create reclaim (observe): 1 would be reclaimed: wt-obs', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-obs').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-obs', expect=0)
            reg_now = json.loads((repo / '.stand' / 'registry' / 'wt-obs.json').read_text(encoding='utf-8'))
            self.assertEqual(reg_now['state'], 'active')
            self.assertNotIn('removed_at', reg_now)
            self.assertNotIn('reclaimed_by', reg_now)

            # land: merge happens (explicit), but observe skips cleanup and registry mutation
            wt_new = repo / '.stand' / 'worktrees' / 'wt-obs-new'
            (wt_new / 'feature.txt').write_text('feature\n', encoding='utf-8')
            run('git', 'add', 'feature.txt', cwd=wt_new)
            run('git', 'commit', '-qm', 'feature commit', cwd=wt_new)
            new_reg_before = (repo / '.stand' / 'registry' / 'wt-obs-new.json').read_text(encoding='utf-8')
            base_before = run('git', 'rev-parse', 'feat/base').strip()
            out = run('python3', TOOL, '--root', str(repo), 'land', 'wt-obs-new')
            self.assertIn('OBSERVE would remove worktree and delete branch', out)
            self.assertNotEqual(run('git', 'rev-parse', 'feat/base').strip(), base_before, 'explicit land merge still happens')
            self.assertTrue(wt_new.is_dir())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-obs-new', expect=0)
            self.assertEqual((repo / '.stand' / 'registry' / 'wt-obs-new.json').read_text(encoding='utf-8'), new_reg_before)

            # gc --apply under observe: would-do list only, no deletion / registry update
            out = run('python3', TOOL, '--root', str(repo), 'gc', '--apply')
            self.assertIn('GC observe: would_remove_worktrees=', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-obs').exists())
            self.assertTrue(wt_new.is_dir())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-obs', expect=0)
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/wt-obs-new', expect=0)
            self.assertEqual(json.loads((repo / '.stand' / 'registry' / 'wt-obs.json').read_text(encoding='utf-8'))['state'], 'active')
            self.assertEqual((repo / '.stand' / 'registry' / 'wt-obs-new.json').read_text(encoding='utf-8'), new_reg_before)

            entries = self._observe_entries(repo)
            actions = {(e['source'], e['action']) for e in entries}
            self.assertIn(('auto-reclaim-before-new', 'would_reclaim_worktree_and_branch'), actions)
            self.assertIn(('stand-wt land', 'would_reclaim_worktree_and_branch'), actions)
            self.assertTrue(any(e['source'] == 'stand-wt gc' and e['action'].startswith('would_gc_') for e in entries), entries)
            self.assertTrue(all(e['mode'] == 'observe' for e in entries))

            # env switch also turns observe on even without the config file
            cfg.unlink()
            run('python3', TOOL, '--root', str(repo), 'new', 'wt-env', '--purpose', 'env observe', '--task', 'task-env', *REQUIRED)
            self._age_registry(repo, 'wt-env')
            out = run('python3', TOOL, '--root', str(repo), 'new', 'wt-env2', '--purpose', 'env observe 2', '--task', 'task-env2', *REQUIRED, env={'STAND_WT_OBSERVE': '1'})
            self.assertIn('OBSERVE would reclaim merged worktree wt-env', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 'wt-env').exists())

    def test_task_open_gate_protects_open_task_and_releases_terminal_task(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            env = self._write_task_ledger(repo, {
                'version': 2,
                'tasks': [
                    {'id': '9101', 'status': 'open'},
                    {'id': '9102', 'status': 'completed'},
                ],
            })
            run('python3', TOOL, '--root', str(repo), 'new', 't-open', '--purpose', 'open task', '--task', 'task-9101', *REQUIRED, env=env)
            run('python3', TOOL, '--root', str(repo), 'new', 't-done', '--purpose', 'done task', '--task', 'task-9102', *REQUIRED, env=env)
            self._age_registry(repo, 't-open')
            self._age_registry(repo, 't-done')

            out = run('python3', TOOL, '--root', str(repo), 'new', 't-after', '--purpose', 'after', '--task', 'task-9103', *REQUIRED, env=env)
            self.assertIn('AUTO-RECLAIM merged worktree t-done', out)
            self.assertNotIn('AUTO-RECLAIM merged worktree t-open', out)
            self.assertIn('Pre-create reclaim: 1 merged idle worktree(s) reclaimed: t-done', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 't-open').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/t-open', expect=0)
            reg = json.loads((repo / '.stand' / 'registry' / 't-open.json').read_text(encoding='utf-8'))
            self.assertEqual(reg['state'], 'active')
            self.assertNotIn('removed_at', reg)
            self.assertFalse((repo / '.stand' / 'worktrees' / 't-done').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/t-done', expect=1)

            # gc --apply must not remove the open-task tree/branch either
            out = run('python3', TOOL, '--root', str(repo), 'gc', '--apply', env=env)
            self.assertIn('SKIP worktree t-open (feat/t-open): task-open (9101:open)', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 't-open').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/t-open', expect=0)

            # legacy-clean --apply must keep a legacy row whose task is still open
            legacy = repo / '.stand' / 'registry' / 'legacy-open.json'
            legacy.write_text(json.dumps({'wt': 'legacy-open', 'branch': 'feat/gone', 'task_id': 'task-9101', 'state': 'active'}), encoding='utf-8')
            out = run('python3', TOOL, '--root', str(repo), 'legacy-clean', '--apply', env=env)
            self.assertIn('KEEP legacy-open.json: task-open', out)
            self.assertTrue(legacy.is_file())

    def test_task_open_gate_observe_audit_carries_protected_by(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            (repo / '.stand').mkdir(parents=True, exist_ok=True)
            (repo / '.stand' / 'wt-auto-recycle.json').write_text(json.dumps({'observe': True}), encoding='utf-8')
            env = self._write_task_ledger(repo, {'version': 2, 'tasks': [{'id': '9201', 'status': 'in_progress'}]})
            run('python3', TOOL, '--root', str(repo), 'new', 't-obs-open', '--purpose', 'open task observe', '--task', 'task-9201', *REQUIRED, env=env)
            self._age_registry(repo, 't-obs-open')

            out = run('python3', TOOL, '--root', str(repo), 'new', 't-obs-next', '--purpose', 'next', '--task', 'task-9202', *REQUIRED, env=env)
            self.assertIn('OBSERVE would keep merged worktree t-obs-open', out)
            self.assertIn('protected_by=task-open', out)
            self.assertTrue((repo / '.stand' / 'worktrees' / 't-obs-open').exists())
            run('git', 'show-ref', '--verify', '--quiet', 'refs/heads/feat/t-obs-open', expect=0)

            entries = self._observe_entries(repo)
            keep = [
                e for e in entries
                if e.get('wt') == 't-obs-open' and e.get('action') == 'would_keep_worktree_and_branch'
            ]
            self.assertTrue(keep, entries)
            self.assertEqual(keep[0].get('protected_by'), 'task-open')
            self.assertEqual(keep[0].get('reason'), 'TASK_OPEN')
            self.assertIn('9201', keep[0].get('detail', ''))
            self.assertFalse(any(e.get('wt') == 't-obs-open' and e.get('action') == 'would_reclaim_worktree_and_branch' for e in entries))

    def test_corrupt_task_ledger_fails_closed_with_warn(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            env = self._write_task_ledger(repo, '{not valid json')
            run('python3', TOOL, '--root', str(repo), 'new', 't-fc1', '--purpose', 'fail closed 1', '--task', 'task-9301', *REQUIRED, env=env)
            run('python3', TOOL, '--root', str(repo), 'new', 't-fc2', '--purpose', 'fail closed 2', '--task', 'task-9302', *REQUIRED, env=env)
            self._age_registry(repo, 't-fc1')
            self._age_registry(repo, 't-fc2')

            out = run('python3', TOOL, '--root', str(repo), 'new', 't-fc3', '--purpose', 'fail closed 3', '--task', 'task-9303', *REQUIRED, env=env)
            self.assertIn('WARN', out)
            self.assertIn('fail-closed', out)
            self.assertNotIn('AUTO-RECLAIM', out)
            for wt in ('t-fc1', 't-fc2'):
                self.assertTrue((repo / '.stand' / 'worktrees' / wt).exists(), f'{wt} must be kept on corrupt ledger')
                run('git', 'show-ref', '--verify', '--quiet', f'refs/heads/feat/{wt}', expect=0)
                reg = json.loads((repo / '.stand' / 'registry' / f'{wt}.json').read_text(encoding='utf-8'))
                self.assertEqual(reg['state'], 'active')

            out = run('python3', TOOL, '--root', str(repo), 'gc', '--apply', env=env)
            self.assertIn('WARN', out)
            self.assertIn('fail-closed', out)
            for wt in ('t-fc1', 't-fc2'):
                self.assertTrue((repo / '.stand' / 'worktrees' / wt).exists())
                run('git', 'show-ref', '--verify', '--quiet', f'refs/heads/feat/{wt}', expect=0)

    def test_missing_task_ledger_keeps_current_reclaim_behavior(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            run = make_runner(self, repo)
            init_repo(run, repo)
            env = {'STAND_HOME': str(repo / '.stand' / 'no-such-data-root')}
            run('python3', TOOL, '--root', str(repo), 'new', 't-miss', '--purpose', 'missing ledger', '--task', 'task-9401', *REQUIRED, env=env)
            self._age_registry(repo, 't-miss')
            out = run('python3', TOOL, '--root', str(repo), 'new', 't-miss2', '--purpose', 'after', '--task', 'task-9402', *REQUIRED, env=env)
            self.assertIn('AUTO-RECLAIM merged worktree t-miss', out)
            self.assertFalse((repo / '.stand' / 'worktrees' / 't-miss').exists())


if __name__ == '__main__':
    unittest.main()
