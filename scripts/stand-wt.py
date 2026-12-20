#!/usr/bin/env python3
"""Manage project worktrees and audit temporary delivery artifacts.

`new` has two backends (`--backend native|cow`, default `native` = the historic
behaviour). `cow` delegates population to `scripts/stand-wt-cow.py` (APFS clonefile
seeding) and falls back to native with an explicit reason whenever equivalence cannot be
proven; everything else in this file — branch baseline, merge-base verification, paths,
temporary delivery dirs, the manifest contract — is unchanged and backend-independent.
"""
import argparse
import datetime as dt
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import sys
import tempfile
import time


SCRIPTS_DIR = Path(__file__).resolve().parent

# Temporary artifacts carry a seven-day TTL (author ruling 2026-11-16). One named
# constant, shared by the routine audit red and the cleaner's default window.
TTL_DAYS = 7

MAX_IN_USE_WORKTREES = 20
DEFAULT_STALE_DAYS = 7
DEFAULT_DRIFT_COMMITS = 30
FIXED_BRANCHES = frozenset({'main', 'feat/base', 'develop', 'dev/main'})
VALID_REGISTRY_STATES = frozenset({
    'active',
    'ready_to_merge',
    'ready-to-merge',
    'merged',
    'merged_pending_clean',
    'branch_only',
    'stale',
    'abandoned',
    'closed_no_change',
})


def is_fixed_branch(branch):
    if not branch:
        return False
    return branch in FIXED_BRANCHES or branch.startswith('release/')


def effective_data_root():
    """Effective Stand data root (mirrors PathUtil.dataRoot: flat / account / unauthenticated)."""
    env_root = os.environ.get('STAND_HOME') or os.environ.get('NEBFLOW_HOME')
    machine = Path(env_root) if env_root else Path.home() / '.stand'
    try:
        if (machine / 'profile.json').exists():
            return machine
        pointer = machine / 'active-account'
        if pointer.exists():
            data = json.loads(pointer.read_text(encoding='utf-8'))
            sub = data.get('accountSub')
            if isinstance(sub, str) and sub:
                readable = re.match(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$', sub) and '..' not in sub
                dirname = sub if readable else 'x-' + hashlib.sha256(sub.encode('utf-8')).hexdigest()[:24]
                account_root = machine / 'accounts' / dirname
                if account_root.is_dir():
                    return account_root
        if (machine / 'layout.json').exists():
            return machine / 'unauthenticated'
    except Exception:
        pass
    return machine


def notify_git_tip_event(project, branch, tip):
    """Best-effort event spool poke for EventTaskService (`git-tip:` edge wake).

    Land already succeeded; a failure here never fails the land (the 60s fallback
    poll still observes the new tip)."""
    try:
        spool = effective_data_root() / 'event-tasks' / 'event-spool'
        spool.mkdir(parents=True, exist_ok=True)
        payload = {
            'type': 'git-tip',
            'repo': str(project),
            'branch': branch,
            'tip': tip,
            'ts': int(time.time() * 1000),
        }
        fname = 'git-tip-%d-%d-%s.json' % (int(time.time() * 1000), os.getpid(), os.urandom(3).hex())
        tmp = spool / (fname + '.tmp')
        tmp.write_text(json.dumps(payload), encoding='utf-8')
        os.replace(tmp, spool / fname)
    except Exception as exc:
        print('WARN: git-tip event spool failed (fallback poll will catch up): %s' % exc, file=sys.stderr)


def registry_dir(project):
    return project / '.stand' / 'registry'


def registry_path(project, wt):
    return registry_dir(project) / f'{name(wt)}.json'


def write_registry(project, wt, data):
    rdir = registry_dir(project)
    rdir.mkdir(parents=True, exist_ok=True)
    target = registry_path(project, wt)
    tmp_file = rdir / f'.{name(wt)}.json.tmp.{os.getpid()}'
    tmp_file.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(tmp_file, target)
    return target


def read_registry(project, wt):
    try:
        path = registry_path(project, wt)
    except ValueError:
        return None
    if not path.is_file() or path.is_symlink():
        return None
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def load_all_registries(project):
    rdir = registry_dir(project)
    result = {}
    if not rdir.is_dir() or rdir.is_symlink():
        return result
    for p in sorted(rdir.glob('*.json')):
        if p.is_symlink() or not p.is_file():
            continue
        try:
            data = json.loads(p.read_text(encoding='utf-8'))
            if isinstance(data, dict):
                result[p.stem] = data
        except (OSError, ValueError):
            continue
    return result


TASK_TERMINAL_STATUSES = frozenset({'completed', 'closed'})


def data_root():
    """Resolve the engine data root (read-only): STAND_HOME > NEBFLOW_HOME > ~/.stand
    (legacy ~/.nebflow fallback), then the RootLadder account-layer ladder."""
    env = os.environ
    machine = None
    for var in ('STAND_HOME', 'NEBFLOW_HOME'):
        raw = env.get(var)
        if raw and raw.strip():
            machine = Path(raw.strip()).expanduser()
            break
    if machine is None:
        home = Path.home()
        new_dir = home / '.stand'
        legacy_dir = home / '.nebflow'
        machine = new_dir if (new_dir.exists() or not legacy_dir.exists()) else legacy_dir
    # RootLadder.resolve: profile.json -> account root itself; active-account pointer ->
    # accounts/<dir>; layout.json without pointer -> unauthenticated; else flat root.
    if (machine / 'profile.json').is_file():
        return machine
    pointer = machine / 'active-account'
    if pointer.is_file():
        try:
            ptr = json.loads(pointer.read_text(encoding='utf-8'))
            sub = str(ptr.get('accountSub') or '') if isinstance(ptr, dict) else ''
        except (OSError, ValueError):
            sub = ''
        if sub:
            if re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', sub) and '..' not in sub:
                dirname = sub
            else:
                dirname = 'x-' + hashlib.sha256(sub.encode('utf-8')).hexdigest()[:24]
            acct = machine / 'accounts' / dirname
            if acct.is_dir():
                return acct
    if (machine / 'layout.json').is_file() and not pointer.exists():
        return machine / 'unauthenticated'
    return machine


def _normalize_task_id(value):
    text = str(value or '').strip()
    if text.startswith('#'):
        text = text[1:]
    elif text.lower().startswith('task-'):
        text = text[5:]
    return text.strip()


def load_task_ledger_state():
    """Read-only snapshot of `<dataRoot>/tasks-v2.json` task id -> status.

    Returns (present, statuses, error). File absent -> (False, {}, None): no extra
    protection (keeps prior behavior). Present but unparseable -> error string:
    callers fail closed (no automatic delete/reconcile this round).
    """
    path = data_root() / 'tasks-v2.json'
    if not path.is_file():
        return False, {}, None
    try:
        raw = json.loads(path.read_text(encoding='utf-8'))
        tasks = raw.get('tasks') if isinstance(raw, dict) else raw
        if isinstance(tasks, dict):
            entries = list(tasks.items())
        elif isinstance(tasks, list):
            entries = [((t.get('id') if isinstance(t, dict) else None), t) for t in tasks]
        else:
            raise ValueError('missing tasks array')
        statuses = {}
        for key, task in entries:
            if not isinstance(task, dict):
                raise ValueError('task entry is not an object')
            tid = _normalize_task_id(task.get('id', key))
            if tid:
                statuses[tid] = str(task.get('status') or '').strip().lower()
        return True, statuses, None
    except Exception as exc:  # noqa: BLE001 - any parse failure must fail closed
        return True, {}, f'{type(exc).__name__}: {exc}'


def task_open_hit(reg, ledger_state):
    """Return 'taskId:status' when the registry row's task exists and is non-terminal."""
    present, statuses, error = ledger_state
    if not present or error is not None:
        return ''
    tid = _normalize_task_id((reg or {}).get('task_id'))
    if not tid or tid not in statuses:
        return ''
    status = statuses[tid]
    if status not in TASK_TERMINAL_STATUSES:
        return f'{tid}:{status or "unknown"}'
    return ''


def warn_ledger_fail_closed(source, error):
    print(f'WARN {source}: task ledger unreadable ({error}); fail-closed: no automatic delete/reconcile this round')


def cow_backend():
    """Load `scripts/stand-wt-cow.py` (dash in the name ⇒ not importable by module path)."""
    if not hasattr(cow_backend, 'module'):
        path = Path(__file__).resolve().parent / 'stand-wt-cow.py'
        spec = importlib.util.spec_from_file_location('stand_wt_cow', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        cow_backend.module = module
    return cow_backend.module


def git(*args, cwd=None):
    return subprocess.check_output(['git', *map(str, args)], cwd=cwd, stderr=subprocess.PIPE).decode().strip()


def root():
    # The first entry is the main checkout, including when invoked from a linked worktree.
    return Path(git('worktree', 'list', '--porcelain').splitlines()[0][9:])


def name(value):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', value) or value in ('.', '..', 'worktree-audit'):
        raise ValueError('invalid worktree name')
    return value


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory(directory):
    result = []
    for p in sorted(directory.rglob('*')):
        if p.is_symlink():
            raise ValueError(f'symlink forbidden: {p}')
        if p.is_file() and p != directory / 'MANIFEST.md':
            result.append(p)
    return result


def audit(project, wt, ttl_days=TTL_DAYS):
    directory = project / '.stand' / 'tmp' / name(wt)
    if directory.is_symlink() or (directory / 'MANIFEST.md').is_symlink() or not directory.is_dir():
        raise ValueError(f'not a safe tmp directory: {directory}')
    # Use the named worktree's committed HEAD, not the main checkout's branch.
    checkout = project / '.stand' / 'worktrees' / wt
    checkout = checkout if (checkout / '.git').is_file() else project
    lines = ['# Artifact manifest', '', '| Relative path | Bytes | mtime | Status |', '| --- | ---: | --- | --- |']
    counts = [0, 0]
    expired = []
    now = time.time()
    for path in inventory(directory):
        rel = path.relative_to(directory).as_posix()
        if '|' in rel or '\n' in rel or '\r' in rel:
            raise ValueError(f'unsupported filename: {rel!r}')
        status = '未入库'
        if rel.startswith('delivery/') and rel.count('/') >= 2:
            target = rel
            try:
                committed = subprocess.check_output(['git', 'show', f'HEAD:{target}'], cwd=checkout, stderr=subprocess.DEVNULL)
                if digest(path.read_bytes()) == digest(committed):
                    commit = git('log', '-1', '--format=%H', 'HEAD', '--', target, cwd=checkout)
                    stamp = git('show', '-s', '--format=%ci', commit, cwd=checkout)[:16]
                    status = f'入库 {stamp} {commit}'
            except subprocess.CalledProcessError:
                pass
        counts[status != '未入库'] += 1
        stat = path.stat()
        mtime = dt.datetime.fromtimestamp(stat.st_mtime).isoformat(timespec='seconds')
        # The routine red: an uncommitted artifact past the TTL is a delivery
        # defect, not merely old scratch (author ruling 2026-11-16).
        if status == '未入库' and now - stat.st_mtime > ttl_days * 86400:
            expired.append((rel, mtime))
        lines.append(f'| {rel} | {stat.st_size} | {mtime} | {status} |')
    (directory / 'MANIFEST.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    for rel, mtime in expired:
        print(f'RED {directory.name}: uncommitted and past the {ttl_days}-day TTL ({mtime}): {rel}')
    if expired:
        print(f'RED {directory.name}: {len(expired)} uncommitted file(s) past the {ttl_days}-day TTL')
    return counts


# --- #4789 (2026-12-14): project-wide dual-ledger drift audit + legacy cleanup. ---
# binding-drift / ghost-bindings 两节只读对账；瞬时态窗口（bindings mtime <60s、
# updatedAt <600s）只抑制字段级比对与 ghost 误报；BRANCH_DRIFT（树分支≠账本分支）
# 不吃在飞抑制——它是绕过 `stand change rebranch` 树内改名的唯一审计信号，
# 已注册 worktree 恰是其唯一载体（裁定 #5：受支持 rebranch + audit 报违规）。

def _ledger_branch_exists(project, ref):
    if not ref:
        return False
    probe = subprocess.run(
        ['git', '--no-optional-locks', 'show-ref', '--verify', '--quiet', 'refs/heads/' + str(ref)],
        cwd=project, stderr=subprocess.DEVNULL)
    return probe.returncode == 0


def _ledger_age_seconds(stamp, now):
    try:
        created = dt.datetime.fromisoformat(str(stamp).replace('Z', '+00:00'))
        return abs((dt.datetime.now(dt.timezone.utc) - created).total_seconds())
    except (TypeError, ValueError):
        return float('inf')


def _wt_key(p):
    """Windows 下账本路径分隔符/大小写与 `git worktree list` 输出可能不一致（不同写入方），
    统一归一化后再对键，避免 BRANCH_DRIFT 因路径书写差异漏报。"""
    return os.path.normcase(os.path.normpath(str(p)))


def binding_ledger_sections(project, now=None):
    """Project-wide registry×bindings×git 对账。返回 (drift_lines, ghost_lines, in_flight)。"""
    now = now if now is not None else time.time()
    bind_dir = project / '.stand' / 'change-queue' / 'bindings'
    binds = []
    if bind_dir.is_dir() and not bind_dir.is_symlink():
        for p in sorted(bind_dir.glob('*.json')):
            if p.name.startswith('.tmp-'):
                continue
            try:
                d = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if isinstance(d, dict):
                binds.append((p.stem, d, p.stat().st_mtime))
    regs = {k: v for k, v in load_all_registries(project).items() if k.startswith('task-')}
    reg_by_bid, reg_by_task = {}, {}
    for k, v in regs.items():
        bid = str(v.get('binding_id', ''))
        if bid:
            reg_by_bid.setdefault(bid, k)
        tid = str(v.get('task_id', '')).strip()
        if tid:
            reg_by_task.setdefault(tid, k)
    wt_branch = {}
    try:
        out = subprocess.check_output(
            ['git', '--no-optional-locks', 'worktree', 'list', '--porcelain'],
            cwd=project, stderr=subprocess.DEVNULL, text=True)
        cur = None
        for line in out.splitlines():
            if line.startswith('worktree '):
                cur = line[9:]
            elif line.startswith('branch ') and cur:
                wt_branch[_wt_key(cur)] = line[7:]
    except subprocess.CalledProcessError:
        pass

    drift_lines, ghost_lines = [], []
    in_flight = 0
    joined_regs = set()
    for tid, b, mtime in sorted(binds, key=lambda x: (not x[0].isdigit(), x[0])):
        bid = str(b.get('bindingId', ''))
        reg_name = reg_by_bid.get(bid) or reg_by_task.get(tid)
        wt_path = str(b.get('path') or '')
        live = (now - mtime < 60) or (_ledger_age_seconds(b.get('updatedAt', ''), now) < 600)
        tree_branch = wt_branch.get(_wt_key(wt_path), '')
        src = str(b.get('sourceBranch', ''))
        branch_drift = bool(wt_path and tree_branch and src and tree_branch != src)
        if reg_name is not None:
            joined_regs.add(reg_name)
        if live and not branch_drift:
            in_flight += 1
            continue
        if reg_name is None:
            drift_lines.append(f'{tid}: binding-only (no registry row) bindingId={bid}')
            continue
        r = regs[reg_name]
        diffs = []
        if not live:
            if (b.get('baseSha') or '') != (r.get('base_sha') or ''):
                diffs.append(f"baseSha bind={str(b.get('baseSha', ''))[:10]} reg={str(r.get('base_sha', ''))[:10]}")
            if (b.get('targetLine') or '') != (r.get('target_line') or ''):
                diffs.append(f"targetLine bind={b.get('targetLine', '')} reg={r.get('target_line', '')}")
            if (b.get('sourceBranch') or '') != (r.get('branch') or ''):
                diffs.append(f"sourceBranch bind={b.get('sourceBranch', '')} reg={r.get('branch', '')}")
        if branch_drift:
            diffs.append(f'BRANCH_DRIFT tree={tree_branch} ledger={src} (out-of-band rename — use `stand change rebranch`)')
        if diffs:
            drift_lines.append(f'{tid} ({reg_name}): ' + '; '.join(diffs))
        if not live:
            active = b.get('state') == 'active' and b.get('lifecycle', 'active') == 'active'
            if active and wt_path and not os.path.isdir(wt_path) and not _ledger_branch_exists(project, src):
                ghost_lines.append(f'{tid}: active binding whose tree dir and branch are both gone ({src})')
    for k in sorted(set(regs) - joined_regs):
        drift_lines.append(f'{k}: registry-only (no binding joins by binding_id/task_id)')
    return drift_lines, ghost_lines, in_flight


def cmd_legacy_clean(project, apply=False):
    """非 task-* 命名的遗留 registry 行清理（#4789，作者裁定同批清理 2026-12-14）。
    判据：文件名不带 task- 前缀、绑定树目录不存在、分支 ref 不存在、且没有任何
    binding 以该行 worktreeId 为 worktreeId。默认干跑；--apply 先把整行快照
    追加 .stand/registry/legacy-clean-audit.jsonl，再删除文件。"""
    rdir = registry_dir(project)
    bind_dir = project / '.stand' / 'change-queue' / 'bindings'
    ledger_state = load_task_ledger_state()
    if ledger_state[2] is not None:
        warn_ledger_fail_closed('stand-wt legacy-clean', ledger_state[2])
        return 0
    bound_wtids = set()
    if bind_dir.is_dir() and not bind_dir.is_symlink():
        for p in sorted(bind_dir.glob('*.json')):
            if p.name.startswith('.tmp-'):
                continue
            try:
                d = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if isinstance(d, dict) and d.get('worktreeId'):
                bound_wtids.add(str(d['worktreeId']))
    candidates = []
    if rdir.is_dir() and not rdir.is_symlink():
        for p in sorted(rdir.glob('*.json')):
            if p.stem.startswith('task-'):
                continue
            try:
                d = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if not isinstance(d, dict):
                continue
            wtid = str(d.get('wt', '') or p.stem)
            task_hit = task_open_hit(d, ledger_state)
            if task_hit:
                print(f'KEEP {p.name}: task-open ({task_hit})')
                if apply and observe_mode(project):
                    observe_audit(
                        project, 'stand-wt legacy-clean', 'would_keep_registry_row',
                        wtid, str(d.get('path', '')), str(d.get('branch', '')), 'TASK_OPEN',
                        f'task {task_hit} is not terminal; protected', protected_by='task-open',
                    )
                continue
            if wtid in bound_wtids:
                print(f'KEEP {p.name}: a binding references worktreeId={wtid}')
                continue
            keep = []
            if d.get('path') and os.path.isdir(d['path']):
                keep.append('tree-dir-exists')
            if _ledger_branch_exists(project, d.get('branch', '')):
                keep.append('branch-exists')
            if keep:
                print(f'KEEP {p.name}: ' + '; '.join(keep))
                continue
            candidates.append((p, d))
    mode = 'LEGACY-CLEAN' if apply else 'DRY-RUN'
    for p, d in candidates:
        print(f'{mode} {p.name} wt={d.get("wt", "")} branch={d.get("branch", "")} state={d.get("state", "")}')
    print(f'{mode}: {len(candidates)} legacy row(s)')
    if apply and observe_mode(project) and candidates:
        for p, d in candidates:
            observe_audit(project, 'stand-wt legacy-clean', 'would_legacy_clean_registry_row', str(d.get('wt', '') or p.stem), str(d.get('path', '')), str(d.get('branch', '')), 'LEGACY_CLEAN', f'would remove legacy registry row {p.name}')
        print(f'OBSERVE: would remove {len(candidates)} legacy row(s); nothing changed')
        return len(candidates)
    if apply and candidates:
        audit_file = rdir / 'legacy-clean-audit.jsonl'
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        with audit_file.open('a', encoding='utf-8') as fh:
            for p, d in candidates:
                fh.write(json.dumps({'at': stamp, 'kind': 'legacy-clean', 'file': p.name, 'row': d}, ensure_ascii=False) + '\n')
        for p, _ in candidates:
            p.unlink()
        print(f'APPLIED: removed {len(candidates)} row(s); snapshot audit {audit_file}')
    return len(candidates)


def list_worktrees(project):
    raw = git('worktree', 'list', '--porcelain', cwd=project)
    entries = []
    for idx, record in enumerate(raw.split('\n\n')):
        if not record.strip():
            continue
        fields = record.splitlines()
        path = Path(fields[0][9:])
        wt = path.name
        branch = next((x[7:].removeprefix('refs/heads/') for x in fields if x.startswith('branch ')), None)
        head = next((x[5:] for x in fields if x.startswith('HEAD ')), '?')
        detached = any(x == 'detached' for x in fields) or branch is None
        locked = any(x == 'locked' or x.startswith('locked ') for x in fields)
        prunable = any(x == 'prunable' or x.startswith('prunable ') for x in fields)
        entries.append({
            'wt': wt,
            'path': path,
            'is_main': idx == 0,
            'branch': branch,
            'head': head,
            'detached': detached,
            'locked': locked,
            'prunable': prunable,
        })
    return entries


def is_worktree_dirty(wt_path):
    try:
        return bool(git('status', '--porcelain', cwd=wt_path))
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        return 'unknown'


def has_in_flight_git_op(wt_path):
    try:
        git_dir_raw = git('rev-parse', '--git-dir', cwd=wt_path)
    except (subprocess.CalledProcessError, FileNotFoundError, OSError):
        return False, None
    git_dir = Path(git_dir_raw)
    if not git_dir.is_absolute():
        git_dir = wt_path / git_dir
    for marker in ('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'):
        if (git_dir / marker).exists():
            return True, f'in-flight git operation ({marker})'
    return False, None


def is_path_in_use_by_process(wt_path):
    # Check if our own cwd is inside wt_path, and on POSIX run lsof +D if available.
    try:
        cwd = Path.cwd().resolve()
        target = wt_path.resolve()
        if cwd == target or target in cwd.parents:
            return True, 'current working directory is inside worktree'
    except OSError:
        pass
    lsof = shutil.which('lsof')
    if lsof and wt_path.is_dir():
        try:
            res = subprocess.run(
                [lsof, '+D', str(wt_path)],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=5,
            )
            if res.returncode == 0 and res.stdout.strip():
                return True, 'open file handles detected by lsof'
        except (subprocess.SubprocessError, OSError):
            pass
    return False, None


def count_in_use_worktrees(project):
    in_use = []
    for entry in list_worktrees(project):
        if entry['is_main']:
            continue
        if is_fixed_branch(entry['branch']):
            continue
        in_use.append(entry['wt'])
    return len(in_use), in_use


def is_ancestor(project, ref, target_ref):
    return subprocess.run(
        ['git', 'merge-base', '--is-ancestor', ref, target_ref],
        cwd=project,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode == 0


def commit_age_days(project, ref, now_ts):
    try:
        ts = int(git('log', '-1', '--format=%ct', ref, cwd=project))
        return round(max(0.0, (now_ts - ts) / 86400.0), 2)
    except (subprocess.CalledProcessError, ValueError):
        return None


def commits_behind(project, ref, base_ref):
    try:
        return int(git('rev-list', '--count', f'{ref}..{base_ref}', cwd=project))
    except (subprocess.CalledProcessError, ValueError):
        return None


def is_pinned(registries, wt=None, branch=None):
    now = dt.datetime.now(dt.timezone.utc)
    candidates = []
    if wt and wt in registries:
        candidates.append(registries[wt])
    if branch:
        candidates.extend(reg for reg in registries.values() if reg.get('branch') == branch)
    for reg in candidates:
        request = reg.get('retain_request') or {}
        if request.get('approval') != 'approved':
            continue
        try:
            until = dt.datetime.fromisoformat(request['until'].replace('Z', '+00:00'))
        except (KeyError, TypeError, ValueError):
            continue
        if until > now:
            return True, request.get('reason') or 'approved retention'
    return False, ''


def find_registry_for_branch(registries, branch):
    for wt_name, reg in registries.items():
        if reg.get('branch') == branch:
            return wt_name, reg
    return None, None


def append_manual_cleanup(project, wt, path, branch, reason, source, detail=''):
    """Record a worktree/branch that auto-reclaim refused to delete (human follow-up needed)."""
    rdir = registry_dir(project)
    rdir.mkdir(parents=True, exist_ok=True)
    entry = {
        'at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'),
        'wt': str(wt or ''),
        'path': str(path or ''),
        'branch': str(branch or ''),
        'reason': str(reason or ''),
        'source': str(source or ''),
        'detail': str(detail or ''),
    }
    with (rdir / 'cleanup-manual.jsonl').open('a', encoding='utf-8', newline='\n') as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + '\n')


def pinned_reason(registries, wt=None, branch=None):
    """Unified pin check: explicit pin flag, approved pin_status, or approved retain_request until>now."""
    candidates = []
    if wt and wt in registries:
        candidates.append(registries[wt])
    if branch:
        candidates.extend(reg for reg in registries.values() if reg.get('branch') == branch)
    for reg in candidates:
        if reg.get('pin'):
            return str(reg.get('pin_reason') or 'pinned')
        if reg.get('pin_status') == 'approved':
            return str(reg.get('pin_reason') or 'approved retention')
    pinned, reason = is_pinned(registries, wt=wt, branch=branch)
    return reason if pinned else ''


def _parse_observe_bool(raw):
    if isinstance(raw, bool):
        return raw
    s = str(raw).strip().lower()
    if s in ('1', 'true', 'yes', 'on'):
        return True
    if s in ('0', 'false', 'no', 'off'):
        return False
    return None


def observe_mode(project):
    """#5455 observe switch: when true every auto delete/reconcile only writes audit entries.

    Precedence: env `STAND_WT_OBSERVE` (explicit 0/1) > project config
    `.stand/wt-auto-recycle.json` {"observe": true} > default false (live).
    """
    env = os.environ.get('STAND_WT_OBSERVE')
    if env is not None and env.strip() != '':
        val = _parse_observe_bool(env)
        if val is not None:
            return val
    cfg = Path(project) / '.stand' / 'wt-auto-recycle.json'
    if cfg.is_file() and not cfg.is_symlink():
        try:
            data = json.loads(cfg.read_text(encoding='utf-8'))
            if isinstance(data, dict) and 'observe' in data:
                val = _parse_observe_bool(data.get('observe'))
                if val is not None:
                    return val
        except (OSError, ValueError):
            pass
    return False


def observe_audit(project, source, action, wt='', path='', branch='', reason='', detail='', protected_by=''):
    """Append one `would do` record for observe mode to `.stand/registry/wt-auto-recycle-observe.jsonl`."""
    rdir = registry_dir(project)
    rdir.mkdir(parents=True, exist_ok=True)
    entry = {
        'at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'),
        'mode': 'observe',
        'source': str(source or ''),
        'action': str(action or ''),
        'wt': str(wt or ''),
        'path': str(path or ''),
        'branch': str(branch or ''),
        'reason': str(reason or ''),
        'detail': str(detail or ''),
        'protected_by': str(protected_by or ''),
    }
    with (rdir / 'wt-auto-recycle-observe.jsonl').open('a', encoding='utf-8', newline='\n') as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + '\n')


def emergency_window_active(reg, now_ts=None):
    """True while an explicit --emergency exception (emergency_until) is still in its window."""
    raw = (reg or {}).get('emergency_until')
    if not raw:
        return False
    try:
        until = dt.datetime.fromisoformat(str(raw).replace('Z', '+00:00'))
        if until.tzinfo is None:
            until = until.replace(tzinfo=dt.timezone.utc)
    except (TypeError, ValueError):
        return False
    return until.timestamp() > (time.time() if now_ts is None else now_ts)


def active_reference_reason(project, wt, branch):
    """Return a reason if an active binding / non-terminal change / queue lease references wt or branch."""
    cq = Path(project) / '.stand' / 'change-queue'
    binddir = cq / 'bindings'
    if binddir.is_dir():
        for p in sorted(binddir.glob('*.json')):
            if p.is_symlink() or not p.is_file():
                continue
            try:
                b = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if not isinstance(b, dict) or str(b.get('state', 'active')).strip() == 'released':
                continue
            bw = str(b.get('worktreeId') or '').strip()
            bs = str(b.get('sourceBranch') or b.get('branch') or '').strip()
            if (bw and bw == wt) or (branch and bs == branch):
                return f'active binding {b.get("taskId") or p.stem}'
    changes = {}
    cdir = cq / 'changes'
    if cdir.is_dir():
        for p in sorted(cdir.glob('*.json')):
            if p.is_symlink() or not p.is_file():
                continue
            try:
                c = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if not isinstance(c, dict) or not c.get('changeId'):
                continue
            status = str(c.get('status') or '').strip().lower()
            if status in ('landed', 'cancelled', 'superseded'):
                continue
            changes[c['changeId']] = c
    for cid, c in changes.items():
        branches = {str(c.get('sourceBranch') or '').strip()}
        for rev in (c.get('revisions') or []):
            if isinstance(rev, dict):
                branches.add(str(rev.get('sourceBranch') or '').strip())
        if str(c.get('worktreeId') or '').strip() == wt or (branch and branch in branches):
            return f'non-terminal change {cid} ({c.get("status")})'
    qdir = cq / 'queues'
    if qdir.is_dir():
        for p in sorted(qdir.glob('*.json')):
            if p.is_symlink() or not p.is_file():
                continue
            try:
                q = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if not isinstance(q, dict):
                continue
            aid = q.get('activeChangeId')
            if aid and aid in changes:
                c = changes[aid]
                branches = {str(c.get('sourceBranch') or '').strip()}
                for rev in (c.get('revisions') or []):
                    if isinstance(rev, dict):
                        branches.add(str(rev.get('sourceBranch') or '').strip())
                if str(c.get('worktreeId') or '').strip() == wt or (branch and branch in branches):
                    return f'queue active lease {q.get("queueKey")} -> {aid}'
    return ''


def delete_merged_branch(project, branch, target_branch):
    """Delete a branch ONLY via `git branch -d` (never -D) after proving it is contained in target_branch.

    The branch's upstream is pointed at target_branch first so `git branch -d` enforces
    "merged into target" even when the primary checkout is on another branch.
    """
    if not branch or is_fixed_branch(branch):
        return False, f'refusing to delete branch {branch!r}'
    if not is_ancestor(project, branch, target_branch):
        return False, f'NOT_MERGED: branch {branch} is not contained in {target_branch}'
    up = subprocess.run(
        ['git', 'branch', f'--set-upstream-to={target_branch}', branch],
        cwd=project,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if up.returncode != 0:
        return False, (up.stdout or '').strip() or 'git branch --set-upstream-to failed'
    res = subprocess.run(
        ['git', 'branch', '-d', branch],
        cwd=project,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if res.returncode != 0:
        return False, (res.stdout or '').strip() or 'git branch -d failed'
    return True, ''


def cleanup_worktree_residue(wt_path):
    """#5455 (#5453 round 3): `git worktree remove` returns rc=0 on Windows yet can leave a
    junction shell (e.g. `<wt>/node_modules`) behind. Remove ONLY that known junction shell via
    `cmd /c rmdir` (no /S: a junction is unlinked without touching its target; a real non-empty
    directory is left alone) and then the worktree directory itself only when it is empty.
    Never recurses into regular files or follows links.
    """
    if os.name != 'nt':
        return
    wt_path = Path(wt_path)
    if not os.path.lexists(wt_path):
        return
    node_modules = wt_path / 'node_modules'
    if os.path.lexists(node_modules):
        subprocess.run(['cmd', '/c', 'rmdir', str(node_modules)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        if wt_path.is_dir() and not any(wt_path.iterdir()):
            subprocess.run(['cmd', '/c', 'rmdir', str(wt_path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        pass


def registry_last_activity(reg, reg_path):
    """Newest liveness timestamp for a worktree: registry mtime, last_heartbeat_at, created_at."""
    stamps = []
    if reg_path is not None and reg_path.is_file():
        try:
            stamps.append(reg_path.stat().st_mtime)
        except OSError:
            pass
    for key in ('last_heartbeat_at', 'created_at'):
        raw = (reg or {}).get(key)
        if raw:
            try:
                t = dt.datetime.fromisoformat(str(raw).replace('Z', '+00:00'))
                if t.tzinfo is None:
                    t = t.replace(tzinfo=dt.timezone.utc)
                stamps.append(t.timestamp())
            except (TypeError, ValueError):
                continue
    return max(stamps) if stamps else None


def auto_reclaim_merged(project, base_ref='feat/base', idle_hours=24.0, now_ts=None):
    """Reclaim clean, merged, unpinned, idle worktrees before the cap is enforced.

    Safety: dirty / pinned / in-flight / in-use / unmerged / unknown-liveness worktrees are
    never touched. Deletion uses `git worktree remove` (no --force) and `git branch -d` (no -D).
    """
    if idle_hours < 0:
        raise ValueError('--reclaim-idle-hours must be non-negative')
    now = time.time() if now_ts is None else now_ts
    base_exists = subprocess.run(
        ['git', 'show-ref', '--verify', '--quiet', f'refs/heads/{base_ref}'],
        cwd=project,
    ).returncode == 0
    if not base_exists:
        return []
    registries = load_all_registries(project)
    reclaimed = []
    observe = observe_mode(project)
    ledger_state = load_task_ledger_state()
    if ledger_state[2] is not None:
        warn_ledger_fail_closed('auto-reclaim-before-new', ledger_state[2])
        return []
    idle_limit = idle_hours * 3600.0
    for entry in list_worktrees(project):
        if entry['is_main'] or entry['locked'] or entry['prunable']:
            continue
        wt = entry['wt']
        branch = entry['branch']
        if not branch or entry['detached'] or is_fixed_branch(branch):
            continue
        if not is_ancestor(project, branch, base_ref):
            continue
        if pinned_reason(registries, wt=wt, branch=branch):
            continue
        reg = registries.get(wt) or {}
        # #5455 preflight gates: never reclaim a tree whose registry names another branch
        # (ambiguous ownership), whose explicit emergency window is still open, or which is
        # referenced by an active binding / non-terminal change / queue active lease.
        reg_branch = str(reg.get('branch') or '').strip()
        if reg_branch and reg_branch != branch:
            append_manual_cleanup(
                project, wt, entry['path'], branch, 'REGISTRY_BRANCH_DRIFT', 'auto-reclaim-before-new',
                f'registry branch={reg_branch!r} != checkout branch={branch!r}; review before reclaim',
            )
            continue
        if emergency_window_active(reg, now):
            continue
        ref_reason = active_reference_reason(project, wt, branch)
        if ref_reason:
            continue
        last = registry_last_activity(reg, registry_path(project, wt))
        if last is None or (now - last) <= idle_limit:
            continue
        if is_worktree_dirty(entry['path']) is not False:
            continue
        in_flight, _ = has_in_flight_git_op(entry['path'])
        if in_flight:
            continue
        in_use, _ = is_path_in_use_by_process(entry['path'])
        if in_use:
            continue
        task_hit = task_open_hit(reg, ledger_state)
        if task_hit:
            if observe:
                observe_audit(
                    project, 'auto-reclaim-before-new', 'would_keep_worktree_and_branch',
                    wt, entry['path'], branch, 'TASK_OPEN',
                    f'task {task_hit} is not terminal; protected', protected_by='task-open',
                )
                print(f'OBSERVE would keep merged worktree {wt}: task {task_hit} not terminal (protected_by=task-open)')
            continue
        idle_h = (now - last) / 3600.0
        if observe:
            observe_audit(
                project, 'auto-reclaim-before-new', 'would_reclaim_worktree_and_branch',
                wt, entry['path'], branch, 'MERGED_CLEAN_IDLE',
                f'branch contained in {base_ref}; idle {idle_h:.1f}h; would remove worktree and delete branch',
            )
            print(f'OBSERVE would reclaim merged worktree {wt} ({entry["path"]}) and branch {branch} (idle {idle_h:.1f}h); nothing changed')
            reclaimed.append(wt)
            continue
        try:
            subprocess.run(['git', 'worktree', 'remove', str(entry['path'])], cwd=project, check=True)
        except subprocess.CalledProcessError as exc:
            append_manual_cleanup(project, wt, entry['path'], branch, 'WORKTREE_REMOVE_FAILED', 'auto-reclaim-before-new', str(exc))
            continue
        cleanup_worktree_residue(entry['path'])
        deleted, err = delete_merged_branch(project, branch, base_ref)
        if not deleted:
            append_manual_cleanup(project, wt, entry['path'], branch, 'BRANCH_DELETE_FAILED', 'auto-reclaim-before-new', err)
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        reg_path = registry_path(project, wt)
        if reg_path.is_file():
            reg = read_registry(project, wt) or dict(registries.get(wt) or {})
            reg.setdefault('merged_at', now_iso)
            reg['state'] = 'merged'
            reg['removed_at'] = now_iso
            reg['reclaimed_by'] = 'auto-reclaim-before-new'
            write_registry(project, wt, reg)
        branch_note = f'and branch {branch}' if deleted else f'(branch {branch} kept: {err})'
        print(f'AUTO-RECLAIM merged worktree {wt} ({entry["path"]}) {branch_note} (idle {idle_h:.1f}h)')
        reclaimed.append(wt)
    return reclaimed


def reconcile_report(project):
    """Read-only registry × Git worktree × canonical-directory reconciliation."""
    entries = list_worktrees(project)
    registries = load_all_registries(project)
    linked_by_path = {e['path'].resolve(): e for e in entries}
    directory = project / '.stand' / 'worktrees'
    findings = []

    for entry in entries:
        if entry['is_main']:
            continue
        reg = registries.get(entry['wt'])
        if not reg:
            findings.append((entry['wt'], 'git-only', str(entry['path']), 'unregistered Git worktree; inspect and claim, never auto-delete'))
        elif (reg.get('branch') or '') != (entry['branch'] or ''):
            findings.append((entry['wt'], 'registry-drift', str(entry['path']), f"registry branch={reg.get('branch')!r}, Git branch={entry['branch']!r}; review before repair"))
        if reg and (not reg.get('purpose') or not reg.get('task_id') or not reg.get('owner') or not reg.get('session_id')):
            findings.append((entry['wt'], 'missing-ownership', str(entry['path']), 'purpose/task/owner/session incomplete; assign explicitly before use'))
        canonical = directory / entry['wt']
        if entry['path'].resolve() != canonical.resolve():
            findings.append((entry['wt'], 'path-drift', str(entry['path']), f'expected canonical path {canonical}; do not move automatically'))

    for key, reg in registries.items():
        if key not in {e['wt'] for e in entries if not e['is_main']}:
            findings.append((key, 'registry-only', reg.get('path', ''), 'no linked Git worktree; retain tombstone and inspect before action'))

    if directory.is_symlink():
        findings.append(('.', 'unsafe-directory', str(directory), 'canonical worktree directory is a symlink; do not traverse'))
    elif directory.is_dir():
        for child in sorted(directory.iterdir()):
            if child.is_symlink():
                findings.append((child.name, 'symlink', str(child), f'symlink target metadata={os.readlink(child)}; never follow'))
            elif child.is_dir() and child.resolve() not in linked_by_path:
                findings.append((child.name, 'directory-only', str(child), 'directory is not a registered Git worktree; quarantine/claim manually'))

    return entries, findings


def cmd_status(project, base_ref='feat/base', stale_days=DEFAULT_STALE_DAYS, drift_commits=DEFAULT_DRIFT_COMMITS, as_json=False):
    now_ts = time.time()
    registries = load_all_registries(project)
    base_exists = subprocess.run(
        ['git', 'show-ref', '--verify', '--quiet', f'refs/heads/{base_ref}'],
        cwd=project,
    ).returncode == 0
    worktrees = list_worktrees(project)
    checked_out_branches = {e['branch'] for e in worktrees if e['branch']}

    wt_reports = []
    in_use_count = 0
    for entry in worktrees:
        if entry['is_main']:
            continue
        wt = entry['wt']
        branch = entry['branch']
        if not is_fixed_branch(branch):
            in_use_count += 1
        reg = registries.get(wt) or {}
        pinned = bool(reg.get('pin', False))
        dirty = is_worktree_dirty(entry['path'])
        in_flight, in_flight_reason = has_in_flight_git_op(entry['path'])
        ref_for_git = branch if branch else entry['head']
        merged = bool(base_exists and branch is not None and not is_fixed_branch(branch) and is_ancestor(project, branch, base_ref))
        age_days = commit_age_days(project, ref_for_git, now_ts) if ref_for_git != '?' else None
        behind = commits_behind(project, ref_for_git, base_ref) if (base_exists and ref_for_git != '?' and not is_fixed_branch(branch)) else None

        flags = []
        if entry['detached']:
            flags.append('detached_orphan')
        if merged:
            flags.append('merged_hanging')
        if not entry['detached'] and not merged and not pinned and age_days is not None and age_days > stale_days:
            flags.append('stale')
        if not entry['detached'] and not merged and not pinned and behind is not None and behind > drift_commits:
            flags.append('drifted')
        if pinned:
            flags.append('pinned')

        wt_reports.append({
            'wt': wt,
            'path': str(entry['path']),
            'branch': branch,
            'head': entry['head'],
            'detached': entry['detached'],
            'dirty': dirty,
            'in_flight': in_flight_reason if in_flight else None,
            'merged': merged,
            'age_days': age_days,
            'behind_commits': behind,
            'pin': pinned,
            'pin_reason': reg.get('pin_reason', ''),
            'purpose': reg.get('purpose', ''),
            'task_id': reg.get('task_id', ''),
            'state': reg.get('state', 'unregistered'),
            'flags': flags,
        })

    branch_reports = []
    raw_branches = git('for-each-ref', '--format=%(refname:short)\t%(objectname)', 'refs/heads/', cwd=project)
    for line in raw_branches.splitlines():
        if not line.strip():
            continue
        bname, bsha = line.split('\t', 1)
        if is_fixed_branch(bname) or bname in checked_out_branches:
            continue
        _, reg = find_registry_for_branch(registries, bname)
        reg = reg or {}
        pinned = bool(reg.get('pin', False))
        merged = bool(base_exists and is_ancestor(project, bname, base_ref))
        age_days = commit_age_days(project, bname, now_ts)
        behind = commits_behind(project, bname, base_ref) if base_exists else None
        flags = []
        if merged:
            flags.append('merged_hanging')
        if not merged and not pinned and age_days is not None and age_days > stale_days:
            flags.append('stale')
        if not merged and not pinned and behind is not None and behind > drift_commits:
            flags.append('drifted')
        if pinned:
            flags.append('pinned')
        branch_reports.append({
            'branch': bname,
            'head': bsha,
            'merged': merged,
            'age_days': age_days,
            'behind_commits': behind,
            'pin': pinned,
            'purpose': reg.get('purpose', ''),
            'task_id': reg.get('task_id', ''),
            'state': reg.get('state', 'unregistered'),
            'flags': flags,
        })

    summary = {
        'base_ref': base_ref,
        'base_exists': base_exists,
        'in_use_worktrees': in_use_count,
        'cap': MAX_IN_USE_WORKTREES,
        'over_cap': in_use_count > MAX_IN_USE_WORKTREES,
        'merged_hanging': sum(1 for r in wt_reports if 'merged_hanging' in r['flags']) + sum(1 for r in branch_reports if 'merged_hanging' in r['flags']),
        'detached_orphan': sum(1 for r in wt_reports if 'detached_orphan' in r['flags']),
        'stale': sum(1 for r in wt_reports if 'stale' in r['flags']) + sum(1 for r in branch_reports if 'stale' in r['flags']),
        'drifted': sum(1 for r in wt_reports if 'drifted' in r['flags']) + sum(1 for r in branch_reports if 'drifted' in r['flags']),
        'pinned': sum(1 for r in wt_reports if r['pin']) + sum(1 for r in branch_reports if r['pin']),
    }

    payload = {'summary': summary, 'worktrees': wt_reports, 'unlinked_branches': branch_reports}
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        cap_tag = ' OVER_CAP' if summary['over_cap'] else ''
        print(
            f"Status (base={base_ref}): in_use={summary['in_use_worktrees']}/{summary['cap']}{cap_tag} "
            f"merged_hanging={summary['merged_hanging']} detached={summary['detached_orphan']} "
            f"stale={summary['stale']} drifted={summary['drifted']} pinned={summary['pinned']}"
        )
        for r in wt_reports:
            flags_str = ','.join(r['flags']) if r['flags'] else 'ok'
            purpose_str = f" purpose={r['purpose']!r}" if r['purpose'] else ''
            print(
                f"  WT {r['wt']} branch={r['branch'] or '(detached)'} dirty={r['dirty']} "
                f"age={r['age_days']}d behind={r['behind_commits']} flags=[{flags_str}]{purpose_str}"
            )
        for r in branch_reports:
            flags_str = ','.join(r['flags']) if r['flags'] else 'ok'
            print(
                f"  BR {r['branch']} age={r['age_days']}d behind={r['behind_commits']} flags=[{flags_str}]"
            )
    return 0


def cmd_gc(project, base_ref='feat/base', apply=False, include_detached=False, ttl_days=TTL_DAYS, registry_ttl_days=TTL_DAYS):
    now_ts = time.time()
    ledger_state = load_task_ledger_state()
    if ledger_state[2] is not None:
        warn_ledger_fail_closed('stand-wt gc', ledger_state[2])
        return 0
    observe = observe_mode(project) and apply
    registries = load_all_registries(project)
    base_sha = git('rev-parse', '--verify', f'refs/heads/{base_ref}^{{commit}}', cwd=project)
    worktrees = list_worktrees(project)
    checked_out_branches = {e['branch'] for e in worktrees if e['branch']}

    wt_actions = []
    branch_actions = []
    skipped = []

    for entry in worktrees:
        if entry['is_main']:
            continue
        wt = entry['wt']
        branch = entry['branch']
        if is_fixed_branch(branch):
            continue

        reg = registries.get(wt) or {}
        task_hit = task_open_hit(reg, ledger_state)
        if task_hit:
            skipped.append(('worktree', f'{wt} ({branch or "detached"})', f'task-open ({task_hit})'))
            if observe:
                observe_audit(
                    project, 'stand-wt gc', 'would_keep_worktree_and_branch',
                    wt, entry['path'], branch or '', 'TASK_OPEN',
                    f'task {task_hit} is not terminal; protected', protected_by='task-open',
                )
            continue

        pinned, pin_reason = is_pinned(registries, wt=wt, branch=branch)
        if entry['detached']:
            if not include_detached:
                continue
            if pinned:
                skipped.append(('worktree', wt, f'pinned ({pin_reason})'))
                continue
            dirty = is_worktree_dirty(entry['path'])
            if dirty is True or dirty == 'unknown':
                skipped.append(('worktree', wt, f'dirty={dirty}'))
                continue
            in_flight, reason = has_in_flight_git_op(entry['path'])
            if in_flight:
                skipped.append(('worktree', wt, reason))
                continue
            in_use, use_reason = is_path_in_use_by_process(entry['path'])
            if in_use:
                skipped.append(('worktree', wt, use_reason))
                continue
            wt_actions.append(('detached', entry))
            continue

        if not is_ancestor(project, branch, base_sha):
            reg = registries.get(wt) or {}
            try:
                wt_ttl = float(reg.get('ttl_days', ttl_days))
            except (TypeError, ValueError):
                wt_ttl = float(ttl_days)
            age_days = commit_age_days(project, branch, now_ts)
            if age_days is None or age_days <= wt_ttl:
                continue
            if pinned:
                skipped.append(('worktree (ttl)', f'{wt} ({branch})', f'pinned ({pin_reason})'))
                continue
            dirty = is_worktree_dirty(entry['path'])
            if dirty is True or dirty == 'unknown':
                skipped.append(('worktree (ttl)', f'{wt} ({branch})', f'dirty={dirty}'))
                continue
            in_flight, reason = has_in_flight_git_op(entry['path'])
            if in_flight:
                skipped.append(('worktree (ttl)', f'{wt} ({branch})', reason))
                continue
            in_use, use_reason = is_path_in_use_by_process(entry['path'])
            if in_use:
                skipped.append(('worktree (ttl)', f'{wt} ({branch})', use_reason))
                continue
            wt_actions.append(('ttl_branch_only', entry))
            continue
        if pinned:
            skipped.append(('worktree+branch', f'{wt} ({branch})', f'pinned ({pin_reason})'))
            continue
        dirty = is_worktree_dirty(entry['path'])
        if dirty is True or dirty == 'unknown':
            skipped.append(('worktree+branch', f'{wt} ({branch})', f'dirty={dirty}'))
            continue
        in_flight, reason = has_in_flight_git_op(entry['path'])
        if in_flight:
            skipped.append(('worktree+branch', f'{wt} ({branch})', reason))
            continue
        in_use, use_reason = is_path_in_use_by_process(entry['path'])
        if in_use:
            skipped.append(('worktree+branch', f'{wt} ({branch})', use_reason))
            continue
        wt_actions.append(('merged', entry))

    raw_branches = git('for-each-ref', '--format=%(refname:short)', 'refs/heads/', cwd=project)
    for bname in raw_branches.splitlines():
        bname = bname.strip()
        if not bname or is_fixed_branch(bname) or bname in checked_out_branches:
            continue
        if not is_ancestor(project, bname, base_sha):
            continue
        wt_name, reg = find_registry_for_branch(registries, bname)
        task_hit = task_open_hit(reg, ledger_state)
        if task_hit:
            skipped.append(('branch', bname, f'task-open ({task_hit})'))
            if observe:
                observe_audit(
                    project, 'stand-wt gc', 'would_keep_branch',
                    wt_name or '', '', bname, 'TASK_OPEN',
                    f'task {task_hit} is not terminal; protected', protected_by='task-open',
                )
            continue
        pinned, pin_reason = is_pinned(registries, branch=bname)
        if pinned:
            skipped.append(('branch', bname, f'pinned ({pin_reason})'))
            continue
        branch_actions.append(bname)

    for kind, target_name, reason in skipped:
        print(f'SKIP {kind} {target_name}: {reason}')

    mode = 'OBSERVE' if observe else ('DELETE' if apply else 'DRY-RUN')
    removed_wts = 0
    removed_branches = 0
    for kind, entry in wt_actions:
        wt = entry['wt']
        branch = entry['branch']
        if kind == 'detached':
            print(f'{mode} detached worktree {wt} ({entry["path"]})')
            if apply:
                if observe:
                    observe_audit(project, 'stand-wt gc', 'would_gc_remove_worktree', wt, entry['path'], '', 'DETACHED_GC', 'would remove detached worktree')
                    removed_wts += 1
                    continue
                subprocess.run(['git', 'worktree', 'remove', str(entry['path'])], cwd=project, check=True)
                cleanup_worktree_residue(entry['path'])
                removed_wts += 1
        elif kind == 'ttl_branch_only':
            print(f'{mode} ttl-expired worktree {wt} ({entry["path"]}); keeping branch {branch} (branch_only)')
            if apply:
                if observe:
                    observe_audit(project, 'stand-wt gc', 'would_gc_remove_worktree', wt, entry['path'], branch, 'TTL_EXPIRED', 'would remove ttl-expired worktree; branch kept (branch_only)')
                    removed_wts += 1
                    continue
                subprocess.run(['git', 'worktree', 'remove', str(entry['path'])], cwd=project, check=True)
                cleanup_worktree_residue(entry['path'])
                removed_wts += 1
                reg = read_registry(project, wt)
                if reg is None:
                    reg = {'wt': wt, 'branch': branch, 'purpose': '', 'task_id': '', 'base_ref': base_ref}
                reg['state'] = 'branch_only'
                reg['demoted_at'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
                write_registry(project, wt, reg)
        else:
            print(f'{mode} merged worktree {wt} ({entry["path"]}) and branch {branch}')
            if apply:
                if observe:
                    observe_audit(project, 'stand-wt gc', 'would_gc_remove_worktree_and_branch', wt, entry['path'], branch, 'MERGED_GC', 'would remove merged worktree and delete branch')
                    removed_wts += 1
                    removed_branches += 1
                    continue
                subprocess.run(['git', 'worktree', 'remove', str(entry['path'])], cwd=project, check=True)
                cleanup_worktree_residue(entry['path'])
                subprocess.run(['git', 'branch', '-d', branch], cwd=project, check=True)
                removed_wts += 1
                removed_branches += 1
                reg = read_registry(project, wt)
                if reg is not None:
                    reg['state'] = 'merged'
                    reg['merged_at'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
                    write_registry(project, wt, reg)

    for bname in branch_actions:
        print(f'{mode} merged branch {bname}')
        if apply:
            if observe:
                observe_audit(project, 'stand-wt gc', 'would_gc_delete_branch', '', '', bname, 'MERGED_GC', 'would delete merged branch')
                removed_branches += 1
                continue
            subprocess.run(['git', 'branch', '-d', bname], cwd=project, check=True)
            removed_branches += 1
            wt_name, reg = find_registry_for_branch(registries, bname)
            if wt_name and reg is not None:
                reg['state'] = 'merged'
                reg['merged_at'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
                write_registry(project, wt_name, reg)

    # Clean up expired archived registry files whose worktree and branch are already gone.
    now_ts = time.time()
    rdir = registry_dir(project)
    if rdir.is_dir() and not rdir.is_symlink():
        for p in sorted(rdir.glob('*.json')):
            if p.is_symlink() or not p.is_file():
                continue
            try:
                reg = json.loads(p.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            task_hit = task_open_hit(reg, ledger_state)
            if task_hit:
                if observe:
                    observe_audit(
                        project, 'stand-wt gc', 'would_keep_registry_row',
                        p.stem, '', str(reg.get('branch') or ''), 'TASK_OPEN',
                        f'task {task_hit} is not terminal; protected', protected_by='task-open',
                    )
                continue
            if reg.get('state') not in ('merged', 'closed_no_change') or reg.get('pin'):
                continue
            wt_exists = (project / '.stand' / 'worktrees' / p.stem).exists()
            bname = reg.get('branch')
            branch_exists = bool(bname and subprocess.run(
                ['git', 'show-ref', '--verify', '--quiet', f'refs/heads/{bname}'],
                cwd=project,
            ).returncode == 0)
            if wt_exists or branch_exists:
                continue
            if now_ts - p.stat().st_mtime > registry_ttl_days * 86400:
                print(f'{mode} expired registry {p.name}')
                if apply:
                    if observe:
                        observe_audit(project, 'stand-wt gc', 'would_gc_remove_registry_row', p.stem, '', str(reg.get('branch') or ''), 'REGISTRY_TTL', 'would unlink expired registry row')
                        continue
                    p.unlink()

    if apply and observe:
        print(f'GC observe: would_remove_worktrees={removed_wts} would_remove_branches={removed_branches} skipped={len(skipped)} (nothing changed)')
    elif apply:
        print(f'GC applied: removed_worktrees={removed_wts} removed_branches={removed_branches} skipped={len(skipped)}')
    else:
        print(
            f'GC dry-run: would_remove_worktrees={len(wt_actions)} '
            f'would_remove_branches={sum(1 for k, _ in wt_actions if k == "merged") + len(branch_actions)} '
            f'skipped={len(skipped)} (pass --apply to delete)'
        )
    return 0


def cmd_land(project, wt, target=None, dry_run=False, gate_cmd=None):
    wt = name(wt)
    entries = {e['wt']: e for e in list_worktrees(project) if not e['is_main']}
    if wt not in entries:
        raise ValueError(f'linked worktree not found: {wt}')
    entry = entries[wt]
    target_wt = entry['path']
    branch = entry['branch']
    if not branch or entry['detached']:
        raise ValueError(f'worktree {wt} is detached; cannot land')
    if is_fixed_branch(branch):
        raise ValueError(f'cannot land fixed branch: {branch}')

    reg = read_registry(project, wt)
    ledger_state = load_task_ledger_state()
    ledger_error = ledger_state[2]
    if ledger_error is not None:
        warn_ledger_fail_closed('stand-wt land', ledger_error)
    task_hit = task_open_hit(reg, ledger_state) if ledger_error is None else ''
    target_branch = target or (reg.get('base_ref') if reg and reg.get('base_ref') else 'feat/base')
    if target_branch not in ('feat/base', 'main'):
        raise ValueError(f'invalid land target: {target_branch}')
    if target_branch == 'main' and not branch.startswith('bug/'):
        raise ValueError('only bug/* hotfixes may land to main')

    dirty = is_worktree_dirty(target_wt)
    if dirty is True or dirty == 'unknown':
        raise ValueError(f'worktree {wt} is not clean (dirty={dirty}); commit or discard changes first')
    in_flight, reason = has_in_flight_git_op(target_wt)
    if in_flight:
        raise ValueError(f'worktree {wt} has {reason}')

    target_sha = git('rev-parse', '--verify', f'refs/heads/{target_branch}^{{commit}}', cwd=project)
    mb = git('merge-base', branch, target_sha, cwd=project)
    if not mb:
        raise ValueError(f'no common merge-base between {branch} and {target_branch}')

    pin_reason = pinned_reason({wt: reg} if reg else {}, wt=wt, branch=branch)
    pinned = bool(pin_reason)

    if dry_run:
        # Check conflict-free mergeability without touching working tree when git supports merge-tree --write-tree.
        mt = subprocess.run(
            ['git', 'merge-tree', '--write-tree', target_branch, branch],
            cwd=project,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if mt.returncode == 1:
            raise ValueError(f'dry-run merge conflict between {branch} and {target_branch}')
        if pinned:
            action = f'keep worktree and branch (pinned: {pin_reason})'
        elif task_hit:
            action = f'keep worktree and branch (task-open: {task_hit})'
        elif ledger_error is not None:
            action = 'keep worktree and branch (task ledger unreadable; fail-closed)'
        else:
            action = 'remove worktree and branch'
        gate_note = f' gate={gate_cmd!r}' if gate_cmd else ''
        print(f'DRY-RUN land {wt}: {branch} -> {target_branch} (--no-ff){gate_note}; cleanup: {action}')
        return 0

    # Never checkout or merge in the primary checkout: the target branch may be
    # checked out by another worktree. Stage the exact observed target tip in a
    # disposable, isolated worktree and run both merge and gates there.
    current_target_sha = git('rev-parse', '--verify', f'refs/heads/{target_branch}^{{commit}}', cwd=project)
    if current_target_sha != target_sha:
        raise ValueError(f'target branch changed during land preflight: {target_branch}')
    with tempfile.TemporaryDirectory(prefix='stand-wt-land-') as temp_dir:
        merge_wt = Path(temp_dir) / 'target'
        subprocess.run(['git', 'worktree', 'add', '--detach', str(merge_wt), target_sha], cwd=project, check=True)
        try:
            merge_proc = subprocess.run(
                ['git', 'merge', '--no-ff', '--no-edit', branch],
                cwd=merge_wt,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            if merge_proc.returncode != 0:
                subprocess.run(['git', 'merge', '--abort'], cwd=merge_wt, stderr=subprocess.DEVNULL)
                raise ValueError(f'merge conflict landing {branch} into {target_branch}: {merge_proc.stdout.strip()}')

            if gate_cmd:
                # Perf batch 2026-12-19: a land gate holds the machine-level exclusive
                # heavy-work ticket (scripts/heavy-quota.py) so a land gate and a
                # concurrent frontend/sbt run cannot starve each other.  The quota
                # tool is re-entrant (HEAVY_QUOTA_HELD=full passes nested gates through).
                quota_tool = SCRIPTS_DIR / 'heavy-quota.py'
                gate_argv = gate_cmd
                gate_shell = True
                if quota_tool.is_file():
                    gate_argv = [sys.executable, str(quota_tool), 'run', '--kind', 'full',
                                 '--timeout', '7200', '--owner', f'land-{wt}', '--shell', gate_cmd]
                    gate_shell = False
                gate_proc = subprocess.run(gate_argv, shell=gate_shell, cwd=merge_wt)
                if gate_proc.returncode != 0:
                    raise ValueError(f'merge gate failed with exit {gate_proc.returncode}; worktree and branch retained')

            merged_sha = git('rev-parse', 'HEAD', cwd=merge_wt)
            current_target_sha = git('rev-parse', '--verify', f'refs/heads/{target_branch}^{{commit}}', cwd=project)
            if current_target_sha != target_sha:
                raise ValueError(f'target branch changed during land validation: {target_branch}')
            git('update-ref', f'refs/heads/{target_branch}', merged_sha, target_sha, cwd=project)
        finally:
            subprocess.run(['git', 'worktree', 'remove', '--force', str(merge_wt)], cwd=project, check=False)

    # 事件驱动即时唤醒（台账 #5527）：land 成功即向 data root 的 event spool 投一枚
    # git-tip 事件；事件任务服务 1 秒内扫到并即时评估 `git-tip:` 规则（60s 兜底轮询仍在）。
    notify_git_tip_event(project, target_branch, merged_sha)
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
    source_tip = git('rev-parse', f'refs/heads/{branch}^{{commit}}', cwd=project)
    if observe_mode(project):
        # Observe mode: land's merge happened (explicit command), but every automatic cleanup
        # mutation is recorded only; tree, branch and registry stay exactly as they were.
        skip_code = None
        skip_detail = ''
        protected_by = ''
        if pinned:
            skip_code, skip_detail = 'PINNED_WORKTREE', f'pinned: {pin_reason}'
        elif task_hit:
            skip_code, skip_detail, protected_by = 'TASK_OPEN', f'task {task_hit} is not terminal; protected', 'task-open'
        elif ledger_error is not None:
            skip_code, skip_detail, protected_by = 'TASK_LEDGER_UNREADABLE', f'task ledger unreadable: {ledger_error}', 'task-ledger-unreadable'
        else:
            d = is_worktree_dirty(target_wt)
            if d is True or d == 'unknown':
                skip_code, skip_detail = 'DIRTY_WORKTREE', f'dirty={d}'
            else:
                inf, r = has_in_flight_git_op(target_wt)
                if inf:
                    skip_code, skip_detail = 'IN_FLIGHT_GIT_OP', r
                else:
                    inu, ur = is_path_in_use_by_process(target_wt)
                    if inu:
                        skip_code, skip_detail = 'IN_USE_BY_PROCESS', ur
        if skip_code:
            observe_audit(project, 'stand-wt land', 'would_keep_worktree_and_branch', wt, target_wt, branch, skip_code, skip_detail, protected_by=protected_by)
            print(f'LANDED {wt} ({branch} -> {target_branch}); OBSERVE would keep worktree and branch: {skip_detail}')
        else:
            observe_audit(
                project, 'stand-wt land', 'would_reclaim_worktree_and_branch', wt, target_wt, branch,
                'MERGED_CLEAN', f'landed {merged_sha} onto {target_branch}; would remove worktree and delete merged branch',
            )
            print(f'LANDED {wt} ({branch} -> {target_branch}); OBSERVE would remove worktree and delete branch; merge={merged_sha}')
        return 0
    if reg:
        reg['merge_commit'] = merged_sha
        reg['merge_target'] = target_branch
        reg['merge_source_tip'] = source_tip
        reg['merge_completed_at'] = now_iso
        reg['state'] = 'merged'
        write_registry(project, wt, reg)
    # A successful land reclaims the worktree and (when merged into the target) the branch (#5455).
    if pinned:
        if reg is not None:
            reg['state'] = 'merged'
            reg['merged_at'] = now_iso
            write_registry(project, wt, reg)
        append_manual_cleanup(project, wt, target_wt, branch, 'PINNED_WORKTREE', 'stand-wt land', f'pinned: {pin_reason}')
        print(f'LANDED {wt} ({branch} -> {target_branch}); kept worktree and branch (pinned: {pin_reason})')
        return 0

    # Preconditions before reclaiming worktree & branch. Task-open rows are protected,
    # and an unreadable task ledger fails closed (keep tree + branch).
    skip_reason = None
    skip_code = None
    if task_hit:
        skip_reason = f'task {task_hit} is not terminal; protected'
        skip_code = 'TASK_OPEN'
    elif ledger_error is not None:
        skip_reason = f'task ledger unreadable: {ledger_error}'
        skip_code = 'TASK_LEDGER_UNREADABLE'
    else:
        d = is_worktree_dirty(target_wt)
        if d is True or d == 'unknown':
            skip_reason = f'dirty={d}'
            skip_code = 'DIRTY_WORKTREE'
        else:
            inf, r = has_in_flight_git_op(target_wt)
            if inf:
                skip_reason = r
                skip_code = 'IN_FLIGHT_GIT_OP'
            else:
                inu, ur = is_path_in_use_by_process(target_wt)
                if inu:
                    skip_reason = ur
                    skip_code = 'IN_USE_BY_PROCESS'

    if skip_reason:
        if reg is not None:
            reg['state'] = 'merged_pending_clean'
            reg['merged_at'] = now_iso
            write_registry(project, wt, reg)
        append_manual_cleanup(project, wt, target_wt, branch, skip_code, 'stand-wt land', skip_reason)
        print(f'LANDED {wt} ({branch} -> {target_branch}); skipped cleanup: {skip_reason}')
        return 0

    subprocess.run(['git', 'worktree', 'remove', str(target_wt)], cwd=project, check=True)
    cleanup_worktree_residue(target_wt)
    branch_deleted, branch_err = delete_merged_branch(project, branch, target_branch)
    if reg is not None:
        reg['state'] = 'merged'
        reg['merged_at'] = now_iso
        write_registry(project, wt, reg)
    if branch_deleted:
        print(f'LANDED {wt} ({branch} -> {target_branch}); removed worktree and branch; merge={merged_sha}')
    else:
        code = 'SOURCE_NOT_MERGED' if branch_err.startswith('NOT_MERGED') else 'BRANCH_DELETE_FAILED'
        append_manual_cleanup(project, wt, target_wt, branch, code, 'stand-wt land', branch_err)
        print(f'LANDED {wt} ({branch} -> {target_branch}); removed worktree; kept branch ({branch_err}); merge={merged_sha}')
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', '--project', type=Path, help='project checkout path (default: current working directory); resolves its primary checkout')
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('new'); p.add_argument('name', type=name); p.add_argument('--branch'); p.add_argument('--base', default='feat/base'); p.add_argument('--target', default='feat/base')
    p.add_argument('--detach', action='store_true', help='create a detached worktree at --base (no branch); still registered and counted')
    p.add_argument('--backend', choices=('native', 'cow'), default='native', help='worktree population backend (default: native, the historic behaviour)')
    p.add_argument('--purpose', default=None, help='short description of what this worktree is for')
    p.add_argument('--task', default='', help='associated task id (e.g. task-3548)')
    p.add_argument('--owner', default='', help='owner session or agent id')
    p.add_argument('--session', default='', help='owning session id')
    p.add_argument('--ttl-days', type=float, default=TTL_DAYS, help=f'branch/worktree TTL in days (default: {TTL_DAYS})')
    p.add_argument('--pin', action='store_true', help='deprecated; retention requires a separate approved pin-request')
    p.add_argument('--pin-reason', default='', help='deprecated; use pin-request --reason')
    p.add_argument('--emergency', action='store_true', help=f'override the {MAX_IN_USE_WORKTREES}-worktree cap in an emergency')
    p.add_argument('--emergency-reason', default='', help='reason for an over-cap worktree')
    p.add_argument('--emergency-until', default='', help='ISO date/time when the over-cap exception expires')
    p.add_argument('--emergency-by', default='', help='who triggered the emergency override (default: --owner)')
    p.add_argument('--reclaim-idle-hours', type=float, default=24.0, help='auto-reclaim merged+clean worktrees idle longer than this before the cap check (default: 24)')
    sub.add_parser('list')
    p = sub.add_parser('status'); p.add_argument('--base', default='feat/base'); p.add_argument('--stale-days', type=float, default=DEFAULT_STALE_DAYS); p.add_argument('--drift-commits', type=int, default=DEFAULT_DRIFT_COMMITS); p.add_argument('--json', action='store_true')
    p = sub.add_parser('gc'); p.add_argument('--base', default='feat/base'); p.add_argument('--apply', action='store_true'); p.add_argument('--dry-run', action='store_true'); p.add_argument('--include-detached', action='store_true'); p.add_argument('--ttl-days', type=float, default=TTL_DAYS); p.add_argument('--registry-ttl-days', type=float, default=TTL_DAYS)
    p = sub.add_parser('land'); p.add_argument('name', type=name); p.add_argument('--target', default=None); p.add_argument('--dry-run', action='store_true'); p.add_argument('--gate-cmd', default=None)
    p = sub.add_parser('reconcile', help='read-only registry, Git worktree and canonical-directory comparison'); p.add_argument('--check', action='store_true', help='emit differences without changing files or refs')
    p = sub.add_parser('pin-request', help='request retention; never grants pin by itself'); p.add_argument('name', type=name); p.add_argument('--reason', required=True); p.add_argument('--until', required=True); p.add_argument('--applicant', required=True)
    p = sub.add_parser('claim', help='claim an orphaned worktree'); p.add_argument('name', type=name); p.add_argument('--owner', required=True); p.add_argument('--session', required=True)
    p = sub.add_parser('orphan', help='list worktrees whose owning session heartbeat is older than grace'); p.add_argument('--grace-hours', type=float, default=2)
    p = sub.add_parser('heartbeat', help='update owning-session liveness timestamp'); p.add_argument('name', type=name); p.add_argument('--session', required=True)
    p = sub.add_parser('archive-dirty', help='create a read-only tar archive of dirty worktree contents'); p.add_argument('name', type=name)
    p = sub.add_parser('audit'); p.add_argument('name', nargs='?', type=name); p.add_argument('--check', action='store_true', help='exit non-zero when binding-drift/ghost-bindings findings exist (in-flight suppressed)')
    p = sub.add_parser('legacy-clean', help='remove non-task legacy registry rows whose tree and branch are gone (dry-run default; --apply removes, snapshot audited)'); p.add_argument('--apply', action='store_true')
    p = sub.add_parser('clean'); p.add_argument('--ttl-days', type=float, default=TTL_DAYS); p.add_argument('--apply', action='store_true'); p.add_argument('--force', action='store_true'); p.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    if args.root is not None:
        os.chdir(args.root)
    project = root(); tmp = project / '.stand' / 'tmp'
    if args.command == 'new':
        if args.purpose is not None and not args.purpose.strip():
            raise ValueError('--purpose must be non-empty when provided')
        if args.ttl_days <= 0:
            raise ValueError('--ttl-days must be positive')
        purpose = args.purpose.strip() if args.purpose is not None else ''
        if not purpose:
            raise ValueError('--purpose is required')
        if not args.task.strip() or not args.owner.strip() or not args.session.strip():
            raise ValueError('--task, --owner, and --session are required')
        emergency_until = None
        if args.emergency:
            if not args.emergency_reason.strip() or not args.emergency_until.strip():
                raise ValueError('--emergency requires --emergency-reason and --emergency-until')
            try:
                emergency_until = dt.datetime.fromisoformat(args.emergency_until.replace('Z', '+00:00'))
            except ValueError as exc:
                raise ValueError('--emergency-until must be an ISO date/time') from exc
            if emergency_until <= dt.datetime.now(dt.timezone.utc):
                raise ValueError('--emergency-until must be in the future')
        elif args.emergency_reason or args.emergency_until:
            raise ValueError('--emergency-reason/--emergency-until require --emergency')
        if args.pin or args.pin_reason.strip():
            raise ValueError('--pin is not self-approval; submit a retain request with pin-request')
        # #5455(ii): reclaim merged + clean + idle worktrees before enforcing the cap.
        reclaimed = auto_reclaim_merged(project, base_ref=args.base, idle_hours=args.reclaim_idle_hours)
        if reclaimed:
            if observe_mode(project):
                print(f'Pre-create reclaim (observe): {len(reclaimed)} would be reclaimed: {", ".join(reclaimed)}')
            else:
                print(f'Pre-create reclaim: {len(reclaimed)} merged idle worktree(s) reclaimed: {", ".join(reclaimed)}')
        emergency_by = (args.emergency_by.strip() or args.owner.strip()) if args.emergency else ''
        emergency_at = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds') if args.emergency else ''
        in_use_count, _ = count_in_use_worktrees(project)
        if args.emergency and in_use_count < MAX_IN_USE_WORKTREES:
            raise ValueError('--emergency is only allowed when the worktree cap is exceeded')
        if in_use_count >= MAX_IN_USE_WORKTREES:
            if not args.emergency:
                raise ValueError(
                    f'in-use worktree cap reached ({in_use_count}/{MAX_IN_USE_WORKTREES}): '
                    'auto-reclaim found no merged+clean+idle worktree; clean up with `stand-wt.py gc --apply` first, or pass --emergency to override'
                )
            print(
                f'WARNING: bypassing in-use worktree cap ({in_use_count}/{MAX_IN_USE_WORKTREES}) via --emergency '
                f'by={emergency_by} reason={args.emergency_reason.strip()!r} until={emergency_until.isoformat()}'
            )
        if is_worktree_dirty(project) is True:
            print('WARNING: primary checkout has uncommitted changes (WIP); keep worktree isolation clean')
        target = project / '.stand' / 'worktrees' / args.name
        if args.detach:
            if args.branch:
                raise ValueError('--branch cannot be combined with --detach')
            if (args.base, args.target) != ('feat/base', 'feat/base'):
                raise ValueError('detached worktrees must use --base feat/base')
            branch = ''
        else:
            branch = args.branch or 'feat/' + args.name
            if not re.fullmatch(r'(feat|bug)/.+', branch) or branch == 'feat/base' or subprocess.run(['git', 'check-ref-format', 'refs/heads/' + branch], cwd=project).returncode:
                raise ValueError('new development branches must use feat/* or bug/*; feat/base is reserved')
            if (args.base, args.target) != ('feat/base', 'feat/base') and not (branch.startswith('bug/') and (args.base, args.target) == ('main', 'main')):
                raise ValueError('only bug/* hotfixes may use --base main --target main; otherwise use feat/base')
        base = git('rev-parse', '--verify', 'refs/heads/' + args.base + '^{commit}', cwd=project)
        exists = False if args.detach else subprocess.run(['git', 'show-ref', '--verify', '--quiet', 'refs/heads/' + branch], cwd=project).returncode == 0
        if not args.detach:
            if exists and git('merge-base', branch, base, cwd=project) != base:
                raise ValueError(f'merge-base({branch}, {args.base}) is not {base}')
            if exists and args.base == 'main':
                raise ValueError('hotfix creation requires a new branch to record its main baseline')
        target.parent.mkdir(parents=True, exist_ok=True)

        def native_add():
            # #5453 round 3: detached worktrees are first-class (registered + counted); no branch.
            if args.detach:
                subprocess.run(['git', 'worktree', 'add', '--detach', str(target), base], cwd=project, check=True)
                return
            # Branch existence is re-read here, not taken from the pre-check above: a COW
            # build that falls back may already have created the branch, and re-adding then
            # means "check out the existing branch" rather than "-b" onto it.
            has = subprocess.run(['git', 'show-ref', '--verify', '--quiet', 'refs/heads/' + branch], cwd=project).returncode == 0
            subprocess.run(['git', 'worktree', 'add', str(target)] + ([branch] if has else ['-b', branch, base]), cwd=project, check=True)

        cow = cow_backend()
        if args.backend == 'cow' and not args.detach:
            outcome = cow.create(project, target, native_add, branch=branch, exists=exists, base_sha=base)
        else:
            native_add()
            outcome = cow.Rcow('native')
        if outcome.backend == 'cow':
            print(f'Backend: cow tree={outcome.tree} seed={outcome.seed} elapsed={outcome.elapsed_ms}ms')
        else:
            print(f'Backend: native' + (f' (fallback: {outcome.reason})' if outcome.reason else ''))
        if args.detach:
            if git('rev-parse', 'HEAD', cwd=target) != base:
                raise ValueError(f'detached worktree HEAD does not match {args.base} ({base})')
        elif git('merge-base', branch, base, cwd=project) != base:
            raise ValueError(f'merge-base({branch}, {args.base}) validation failed')
        # Delivery-time verification (content, HEAD tree, index, cleanliness, exec bits,
        # symlinks) runs for BOTH backends: the COW path is only trusted because it is checked.
        if outcome.verified:
            problems = []  # create() proved equivalence for this tree already
        else:
            tree_ref = f'{base}^{{tree}}' if args.detach else f'refs/heads/{branch}^{{tree}}'
            problems, _ = cow.verify(project, target, git('rev-parse', tree_ref, cwd=project))
        if problems:
            cow.discard(project, target)
            raise ValueError('post-build verification failed: ' + '; '.join(problems[:3]))
        cow.record(project, args.name, outcome)
        if args.detach:
            print(f'Base verified: detached at {args.base} = {base}')
        else:
            print(f'Base verified: merge-base({branch}, {args.base}) = {base}')
        if args.base == 'main':
            print(f'Hotfix audit: include this line in the MR description: Hotfix-Main-Baseline: {base} (author approval required)')
        for part in ('delivery', 'evidence'):
            (tmp / args.name / part).mkdir(parents=True, exist_ok=True)
        if args.base == 'main':
            (tmp / args.name / 'evidence' / 'hotfix-main-baseline.txt').write_text(f'Hotfix-Main-Baseline: {base}\n', encoding='utf-8')
        audit(project, args.name)
        reg_path = write_registry(project, args.name, {
            'wt': args.name,
            'branch': branch,
            'detached': bool(args.detach),
            'purpose': purpose,
            'task_id': args.task.strip(),
            'owner': args.owner.strip(),
            'session_id': args.session.strip(),
            'emergency_reason': args.emergency_reason.strip(),
            'emergency_until': emergency_until.isoformat() if emergency_until else '',
            'emergency_by': emergency_by,
            'emergency_session': args.session.strip() if args.emergency else '',
            'emergency_at': emergency_at,
            'base_ref': args.base,
            'base_sha': base,
            'created_at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'),
            'ttl_days': args.ttl_days,
            'state': 'active',
            'pin': bool(args.pin),
            'pin_reason': args.pin_reason.strip(),
        })
        print(f'Created {target}; artifacts {tmp / args.name}; registry {reg_path}')
    elif args.command == 'status':
        return cmd_status(
            project,
            base_ref=args.base,
            stale_days=args.stale_days,
            drift_commits=args.drift_commits,
            as_json=args.json,
        )
    elif args.command == 'gc':
        if args.apply and args.dry_run:
            raise ValueError('conflicting --apply and --dry-run')
        return cmd_gc(
            project,
            base_ref=args.base,
            apply=args.apply,
            include_detached=args.include_detached,
            ttl_days=args.ttl_days,
            registry_ttl_days=args.registry_ttl_days,
        )
    elif args.command == 'land':
        return cmd_land(
            project,
            args.name,
            target=args.target,
            dry_run=args.dry_run,
            gate_cmd=args.gate_cmd,
        )
    elif args.command == 'heartbeat':
        reg = read_registry(project, args.name)
        if not reg or reg.get('session_id') != args.session:
            raise ValueError('session does not own this worktree')
        reg['last_heartbeat_at'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        write_registry(project, args.name, reg)
        print(f'HEARTBEAT {args.name} session={args.session}')
    elif args.command == 'claim':
        reg = read_registry(project, args.name)
        if not reg:
            raise ValueError(f'registry not found for worktree {args.name}')
        entry = next((e for e in list_worktrees(project) if not e['is_main'] and e['wt'] == args.name), None)
        if not entry:
            raise ValueError(f'linked worktree not found: {args.name}')
        reg['owner'] = args.owner.strip()
        reg['session_id'] = args.session.strip()
        reg['last_heartbeat_at'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        reg['claimed_at'] = reg['last_heartbeat_at']
        write_registry(project, args.name, reg)
        print(f'CLAIMED {args.name} owner={reg["owner"]} session={reg["session_id"]}')
    elif args.command == 'orphan':
        if args.grace_hours < 0:
            raise ValueError('--grace-hours must be non-negative')
        cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=args.grace_hours)
        registries = load_all_registries(project)
        count = 0
        for entry in list_worktrees(project):
            if entry['is_main']:
                continue
            reg = registries.get(entry['wt'], {})
            stamp = reg.get('last_heartbeat_at') or reg.get('created_at')
            try:
                last_seen = dt.datetime.fromisoformat(stamp.replace('Z', '+00:00')) if stamp else None
                if last_seen and last_seen.tzinfo is None:
                    last_seen = last_seen.replace(tzinfo=dt.timezone.utc)
            except (TypeError, ValueError):
                last_seen = None
            if not last_seen or last_seen <= cutoff:
                reason = 'missing liveness timestamp' if not last_seen else f'heartbeat older than {args.grace_hours:g}h'
                print(f'ORPHAN-CANDIDATE {entry["wt"]} owner={reg.get("owner", "unassigned")} session={reg.get("session_id", "unassigned")} reason={reason}; claim or archive, no automatic removal')
                count += 1
        print(f'ORPHAN candidates={count}; recognition only, no automatic removal')
        return 1 if count else 0
    elif args.command == 'archive-dirty':
        entry = next((e for e in list_worktrees(project) if not e['is_main'] and e['wt'] == args.name), None)
        if not entry:
            raise ValueError(f'linked worktree not found: {args.name}')
        if is_worktree_dirty(entry['path']) is not True:
            raise ValueError('archive-dirty requires a dirty worktree')
        archive_root = project / '.stand' / 'archive' / 'orphan'
        archive_root.mkdir(parents=True, exist_ok=True)
        destination = archive_root / f'{args.name}-{dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")}.tar.gz'
        with tarfile.open(destination, 'w:gz') as archive:
            for child in sorted(entry['path'].iterdir()):
                archive.add(child, arcname=child.name, recursive=True)
        digest_value = hashlib.sha256(destination.read_bytes()).hexdigest()
        reg = read_registry(project, args.name) or {'wt': args.name}
        reg['dirty_archive'] = {'path': str(destination.relative_to(project)), 'sha256': digest_value, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'), 'retain_days': 30, 'read_only': True}
        write_registry(project, args.name, reg)
        print(f'ARCHIVED read-only {destination} sha256={digest_value} retain_days=30; source worktree unchanged')
    elif args.command == 'pin-request':
        reg = read_registry(project, args.name)
        if not reg:
            raise ValueError(f'registry not found for worktree {args.name}')
        if not args.reason.strip() or not args.applicant.strip():
            raise ValueError('pin request requires non-empty reason and applicant')
        try:
            until = dt.datetime.fromisoformat(args.until.replace('Z', '+00:00'))
        except ValueError as exc:
            raise ValueError('--until must be an ISO date/time') from exc
        if until <= dt.datetime.now(dt.timezone.utc):
            raise ValueError('--until must be in the future')
        if not reg.get('purpose'):
            raise ValueError('worktree purpose must be recorded before requesting retention')
        reg['retain_request'] = {'reason': args.reason.strip(), 'purpose': reg['purpose'], 'until': until.isoformat(), 'applicant': args.applicant.strip(), 'approval': 'pending'}
        write_registry(project, args.name, reg)
        print(f'RETAIN REQUESTED {args.name}; approval=pending; requires author confirmation')
    elif args.command == 'reconcile':
        entries, findings = reconcile_report(project)
        print(f"RECONCILE read-only worktrees={len(entries)} differences={len(findings)}")
        if not findings:
            print('No differences found.')
        for wt, kind, path, action in findings:
            print(f'[{kind}] {wt} path={path} owner=unassigned disposition="{action}"')
        return 1 if args.check and findings else 0
    elif args.command == 'list':
        cow = cow_backend()
        for record in git('worktree', 'list', '--porcelain').split('\n\n'):
            fields = record.splitlines(); path = Path(fields[0][9:]); wt = path.name
            branch = next((x[7:].removeprefix('refs/heads/') for x in fields if x.startswith('branch ')), '(detached)')
            head = next((x[5:] for x in fields if x.startswith('HEAD ')), '?')
            try:
                dirty = bool(git('status', '--porcelain', cwd=path))
            except (subprocess.CalledProcessError, FileNotFoundError):
                dirty = 'unknown'
            # Actual backend, read from the build record; trees predating the COW backend
            # report `unknown` (read-only — the stock of existing worktrees is not migrated).
            backend, backend_reason = cow.backend_of(project, wt)
            directory = tmp / wt
            if directory.is_dir() and not directory.is_symlink():
                uncommitted, committed = audit(project, wt)
                counts = f'artifacts={uncommitted + committed} committed={committed} uncommitted={uncommitted}'
            else:
                counts = 'artifacts=0 committed=0 uncommitted=0'
            reason = f' backendReason={backend_reason}' if backend_reason else ''
            print(f'{wt} path={path} branch={branch} HEAD={head} dirty={dirty} backend={backend}{reason} {counts}')
    elif args.command == 'audit':
        drift, ghosts, in_flight = binding_ledger_sections(project)
        print(f'binding-drift findings={len(drift)} in-flight-suppressed={in_flight}')
        for line in drift[:120]:
            print(f'  DRIFT {line}')
        print(f'ghost-bindings findings={len(ghosts)}')
        for line in ghosts[:120]:
            print(f'  GHOST {line}')
        dirs = [tmp / args.name] if args.name else sorted(tmp.iterdir()) if tmp.exists() else []
        for directory in dirs:
            if directory.name != 'worktree-audit' and directory.is_dir() and not directory.is_symlink():
                uncommitted, committed = audit(project, directory.name)
                print(f'{directory.name}: committed={committed} uncommitted={uncommitted}')
        if getattr(args, 'check', False) and (drift or ghosts):
            print(f'RED binding-ledger audit: {len(drift) + len(ghosts)} finding(s)')
            raise SystemExit(1)
    elif args.command == 'legacy-clean':
        cmd_legacy_clean(project, apply=args.apply)
    else:
        if args.ttl_days < 0 or (args.apply and args.dry_run):
            raise ValueError('invalid TTL or conflicting apply/dry-run')
        candidates = []
        for directory in sorted(tmp.iterdir()) if tmp.exists() else []:
            if directory.name == 'worktree-audit' or directory.is_symlink() or not directory.is_dir():
                continue
            # Exclude only the generated root manifest, not artifacts of the same name.
            entries = [directory] + [p for p in directory.rglob('*') if p != directory / 'MANIFEST.md']
            if any(p.is_symlink() for p in entries):
                print(f'WARNING unsafe symlink: {directory}'); continue
            # Only artifact timestamps age a directory. The directory's OWN mtime
            # is not one: `audit` rewrites the generated MANIFEST.md on every run,
            # and that bumps the parent directory's mtime — counting it would let
            # the routine audit reset the TTL clock and the clean would never fire
            # (author ruling 2026-11-16/11-19: past the TTL it must really delete).
            stamps = [p.stat().st_mtime for p in entries if p != directory]
            latest = max(stamps) if stamps else directory.stat().st_mtime
            if time.time() - latest <= args.ttl_days * 86400:
                continue
            uncommitted, _ = audit(project, directory.name)
            if uncommitted and not args.force:
                print(f'WARNING retained {directory}: {uncommitted} uncommitted'); continue
            candidates.append(directory)
        for directory in candidates:
            print(f'{"DELETE" if args.apply else "DRY-RUN"} {directory}')
        print(f'{"cleaned" if args.apply else "would clean"} {len(candidates)} director(ies) past the {args.ttl_days}-day TTL'
              + ('' if args.apply else ' (dry-run: pass --apply to delete)'))
        if args.apply and candidates:
            audit_base = tmp / 'worktree-audit'
            if audit_base.is_symlink():
                raise ValueError(f'unsafe audit directory: {audit_base}')
            audit_base.mkdir(exist_ok=True)
            stamp = dt.datetime.now().strftime('%Y%m%d_%H%M%S_%f')
            audit_dir = audit_base / stamp
            audit_dir.mkdir()
            listing = '\n'.join(str(p) for p in candidates)
            for directory in candidates:
                report = audit_dir / f'clean-{directory.name}.txt'
                report.write_text(f'Candidates:\n{listing}\n\nManifest for {directory}:\n' + (directory / 'MANIFEST.md').read_text(encoding='utf-8'), encoding='utf-8')
                print(f'AUDIT {report}')
            for directory in candidates:
                shutil.rmtree(directory)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print(f'Error: {exc}', file=sys.stderr)
        sys.exit(2)
