#!/usr/bin/env python3
# check-release-consistency.py — 三端同步发布的只读版本对账器（台账 #5804 第一批）。
#
# 三端（CLI 引擎 / 自带引擎桌面应用 / 手机壳）同号发布的对账面：把仓库 VERSION、
# jar 制品、git tag、ops 发布状态、官网更新清单五处读数放进一次只读核对。本脚本
# 不改文件、默认不联网、无任何发布副作用；发布动作本身仍全部由作者令触发
# （CONTRIBUTING.zh-CN.md §发布流转，2026-12-09 作者裁定）。
#
# 用法：
#   python3 scripts/check-release-consistency.py [--repo <dir>] [--website <dir>]
#   python3 scripts/check-release-consistency.py --self-test
#
# 检查项（每项一行 [ok]/[FAIL]/[skip]/[info] 前缀；退出码 0=无 FAIL / 1=有 FAIL / 2=用法错误）：
#   version-format  VERSION 文件存在且格式合法（与 ops/release.sh version_is_valid 同一契约）
#   jar-artifact    target/scala-*/stand-assembly-*.jar 文件名版本 == VERSION（有制品才查）
#   tag             v<VERSION> 本地 tag 指向（信息项；发布流程中 tag 由 CI 创建，
#                   本地存在指向哪个提交如实报告）
#   ops-state       ~/.stand/bin/current-version 与 versions/<V>（信息项；发布机状态读数，
#                   与 VERSION 不同步属流程内合法态）
#   manifest        官网清单互查（--website 时）：manifest.version 格式合法；
#                   artifacts.jar.url 文件名内嵌版本与 manifest.version 一致；
#                   清单版本与本仓 VERSION 不一致只报 [info]——P3 官网清单未同步
#                   （发布前）或本仓落后发布线（发布后）都是流程内合法状态，由作者
#                   核对预期后继续，脚本不代裁。
#
# 版本包不可变与 tag 三方对账在 ops/release.sh；OSS 落桶回读闸在 release/RUNBOOK.md；
# 本脚本只做读数对账，不替代任何既有闸，也不新增第二套版本比较语义
# （比较口径唯一真源是 nebflow.core.hotupdate.VersionCheck.compareVersions）。
import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# 与 ops/release.sh:138-145（version_is_valid）同一契约；packaging/app-version.sh:36 同族。
_VERSION_RES = (
    re.compile(r'^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?(-beta\.[0-9]+)?(-dev\.[0-9a-zA-Z]+)?$'),
    re.compile(r'^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?(-beta\.[0-9]+)?(-dev\.[0-9a-zA-Z]+)?$'),
)
# 与 scripts/publish-update.py 的 JAR_RE 同族；发布端（生产新清单片段）只接受
# stand-assembly-，本对账器读官网清单，另接受品牌迁移前的 legacy nebflow- 前缀
# （build.sbt:12 的 legacy 兼容族），报 INFO 不报 FAIL。
_JAR_RE = re.compile(r'^(?:stand|nebflow)-assembly-(?P<version>[a-zA-Z0-9][a-zA-Z0-9.+-]{0,62})\.jar$')
# 与 scripts/publish-update.py 的 build 约束同族（7-40 位小写 hex）。
_BUILD_RE = re.compile(r'^[0-9a-f]{7,40}$')
_TAG_PREFIX = 'v'
_MANIFEST_FILES = ('manifest.json', 'manifest-beta.json')
_OPS_HOME = Path.home() / '.stand' / 'bin'  # ops/release.sh 发布根（stage/approve 状态）
_OPS_STATE_KEYS = ('current-version', 'previous-version')


def version_is_valid(v):
    """版本格式合法判定；契约与 ops/release.sh version_is_valid 逐字一致。"""
    if not isinstance(v, str):
        return False
    return any(r.match(v) for r in _VERSION_RES)


def manifest_findings(manifest, source):
    """单份官网清单的内部一致性 → [(level, msg)]，level ∈ {'FAIL', 'INFO'}。

    只查结构与内部互查（version ↔ build ↔ artifacts.jar.url），不联网、不比较
    本仓 VERSION（那是对账层的另一类读数，见 cross_version_note）。"""
    out = []
    version = manifest.get('version') if isinstance(manifest, dict) else None
    if not version_is_valid(version):
        out.append(('FAIL', f'{source}: version 缺失或格式非法: {version!r}'))
        return out
    build = manifest.get('build')
    if not isinstance(build, str) or not _BUILD_RE.match(build):
        out.append(('FAIL', f'{source}: build 缺失或非 7-40 位小写 hex: {build!r}'))
    artifacts = manifest.get('artifacts') if isinstance(manifest.get('artifacts'), dict) else {}
    jar = artifacts.get('jar') if isinstance(artifacts.get('jar'), dict) else {}
    url = jar.get('url')
    if not isinstance(url, str) or not url:
        out.append(('FAIL', f'{source}: artifacts.jar.url 缺失'))
    else:
        basename = url.rsplit('/', 1)[-1]
        m = _JAR_RE.match(basename)
        if not m:
            out.append(('FAIL', f'{source}: jar 文件名不符合 <brand>-assembly-<version>.jar（stand/nebflow）: {basename!r}'))
        else:
            if m.group('version') != version:
                out.append(('FAIL', f'{source}: jar 文件名版本 {m.group("version")} != manifest.version {version}'))
            if basename.startswith('nebflow-assembly-'):
                out.append(('INFO', f'{source}: legacy nebflow-assembly 命名（品牌迁移前制品，现行 stand-assembly）'))
    return out


def cross_version_note(manifest_version, repo_version, source):
    """清单版本 ↔ 仓 VERSION 的对账读数 → (level, msg)。

    相等 = [ok]；不等 = [info]（发布前 P3 未同步、发布后本仓落后发布线、或本仓在
    feat/base 而 bump 发生在发布线，都是流程内合法态，作者核对预期，脚本不代裁）。"""
    if manifest_version == repo_version:
        return ('ok', f'{source}: 清单版本与仓 VERSION 一致（{repo_version}）')
    return ('info', f'{source}: 清单版本 {manifest_version} ≠ 仓 VERSION {repo_version}'
                    '（P3 官网清单未同步或本仓落后发布线——发布流程内合法态，作者核对预期）')


def scan_jar_artifacts(repo):
    """target/scala-*/ 下的 assembly jar 文件名 → [(path_basename, version_or_None)]。"""
    found = []
    for scala_dir in sorted((Path(repo) / 'target').glob('scala-*')):
        for jar in sorted(scala_dir.glob('stand-assembly-*.jar')):
            m = _JAR_RE.match(jar.name)
            found.append((jar.name, m.group('version') if m else None))
    return found


def read_version_file(repo):
    path = Path(repo) / 'VERSION'
    if not path.is_file():
        return None
    return path.read_text(encoding='utf-8').strip()


def git(repo, *args):
    return subprocess.run(['git', '-C', str(repo), *args], capture_output=True, text=True)


def check_tag(repo, version):
    """本地 v<VERSION> tag 读数 → (level, name, msg)。"""
    tag = _TAG_PREFIX + version
    r = git(repo, 'rev-parse', '--verify', '--quiet', f'{tag}^{{commit}}')
    if r.returncode != 0:
        return ('skip', 'tag', f'本地无 {tag}（发布流程中 tag 由 CI 在 release job 创建——正常）')
    head = git(repo, 'rev-parse', '--short', 'HEAD').stdout.strip()
    return ('info', 'tag', f'{tag} → {r.stdout.strip()[:12]}（HEAD={head}；发布流程内 tag 先于本地推进属正常）')


def check_ops_state(version):
    """ops/release.sh 发布根读数（~/.stand/bin）→ [(level, name, msg)]。"""
    out = []
    for key in _OPS_STATE_KEYS:
        path = _OPS_HOME / key
        if not path.is_file():
            out.append(('skip', 'ops-state', f'~/.stand/bin/{key} 不存在（非发布机或未 stage——跳过）'))
            continue
        value = path.read_text(encoding='utf-8', errors='replace').strip()
        if value == version:
            out.append(('ok', 'ops-state', f'{key}={value!r}'))
        else:
            out.append(('info', 'ops-state', f'{key}={value!r}（≠ 仓 VERSION {version}——stage/approve 状态如实报告）'))
    versions_dir = _OPS_HOME / 'versions' / version
    if versions_dir.is_dir():
        out.append(('info', 'ops-state', f'versions/{version} 已 stage（版本包不可变，重发须先 bump VERSION）'))
    else:
        out.append(('skip', 'ops-state', f'versions/{version} 未 stage（ops/release.sh stage 未跑或非发布机——跳过）'))
    return out


def check_manifest_dir(website, repo_version):
    """官网仓 public/updates/ 清单互查 → [(level, name, msg)]。"""
    out = []
    updates = Path(website) / 'public' / 'updates'
    if not updates.is_dir():
        return [('skip', 'manifest', '未找到 public/updates/（--website 路径不对？——跳过）')]
    for name in _MANIFEST_FILES:
        path = updates / name
        if not path.is_file():
            out.append(('skip', 'manifest', f'{name} 不存在——跳过'))
            continue
        try:
            manifest = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError) as e:
            out.append(('FAIL', 'manifest', f'{name} 解析失败: {e}'))
            continue
        findings = manifest_findings(manifest, name)
        for level, msg in findings:
            out.append((level, 'manifest', msg))
        if not any(level == 'FAIL' for level, _ in findings):
            level, msg = cross_version_note(manifest.get('version'), repo_version, name)
            out.append((level, 'manifest', msg))
    return out


def collect(repo, website=None):
    """全量读数 → (rows, has_fail)。row = (level, name, msg)。"""
    rows = []
    version = read_version_file(repo)
    if version is None:
        rows.append(('FAIL', 'version-format', f'VERSION 文件不存在: {Path(repo) / "VERSION"}'))
        return rows, True
    if version_is_valid(version):
        rows.append(('ok', 'version-format', f'VERSION={version}（契约同 ops/release.sh version_is_valid）'))
    else:
        rows.append(('FAIL', 'version-format', f'VERSION 格式非法: {version!r}'))
        return rows, True

    jars = scan_jar_artifacts(repo)
    if not jars:
        rows.append(('skip', 'jar-artifact', 'target/scala-*/ 下无 stand-assembly-*.jar（未构建——跳过）'))
    for basename, jar_version in jars:
        if jar_version == version:
            rows.append(('ok', 'jar-artifact', f'{basename} 版本与 VERSION 一致'))
        else:
            rows.append(('FAIL', 'jar-artifact', f'{basename} 版本 {jar_version!r} ≠ VERSION {version}（stale 制品，发布前清理或重建）'))

    rows.append(check_tag(repo, version))
    for level, name, msg in check_ops_state(version):
        rows.append((level, name, msg))

    if website:
        for level, name, msg in check_manifest_dir(website, version):
            rows.append((level, name, msg))
    else:
        rows.append(('skip', 'manifest', '未给 --website，官网清单互查跳过（可 --website D:/stand/website）'))

    return rows, any(level == 'FAIL' for level, _, _ in rows)


GOOD_MANIFEST = {
    'schema': 1,
    'channel': 'beta',
    'version': '2026.12.15-beta.1',
    'build': 'a2508b8',
    'publishedAt': '2026-12-15T00:00:00Z',
    'artifacts': {
        'jar': {
            'url': 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-assembly-2026.12.15-beta.1.jar',
            'sha256': '0' * 64,
            'sizeBytes': 1,
        },
    },
}


def self_test():
    """内置断言：正则契约、清单内部互查、跨版本读数、jar 扫描。"""
    failures = []

    def expect(cond, label):
        print(f'[{"ok" if cond else "FAIL"}] self-test: {label}')
        if not cond:
            failures.append(label)

    for good in ('2026.12.15-beta.1', '2026.9.19', '2026.12.20', '1.2.3-beta.4', '2026.12.15-dev.abc123'):
        expect(version_is_valid(good), f'version_is_valid 接受 {good!r}')
    for bad in ('', 'v2026.12.15', '2026-12-15', '2026.12.15-beta.', 'stand-2026.12.15', None):
        expect(not version_is_valid(bad), f'version_is_valid 拒绝 {bad!r}')

    expect(manifest_findings(GOOD_MANIFEST, 'manifest.json') == [], '好清单零 findings')
    bad_jar = json.loads(json.dumps(GOOD_MANIFEST))
    bad_jar['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-assembly-2026.11.01.jar'
    findings = manifest_findings(bad_jar, 'manifest.json')
    expect(any(l == 'FAIL' and 'jar 文件名版本' in msg for l, msg in findings), 'jar 文件名版本漂移 → FAIL')
    bad_ver = json.loads(json.dumps(GOOD_MANIFEST))
    bad_ver['version'] = 'v2026.12.15'
    expect(manifest_findings(bad_ver, 'manifest.json')[0][0] == 'FAIL', 'version 带前缀 v → FAIL')
    no_build = json.loads(json.dumps(GOOD_MANIFEST))
    no_build['build'] = None
    expect(any(l == 'FAIL' and 'build' in msg for l, msg in manifest_findings(no_build, 'm')), 'build 缺失 → FAIL')

    expect(cross_version_note('2026.12.15-beta.1', '2026.12.15-beta.1', 'm')[0] == 'ok', '清单版本一致 → ok')
    expect(cross_version_note('2026.12.20-beta.1', '2026.12.15-beta.1', 'm')[0] == 'info', '清单版本超前 → info 不 FAIL')

    legacy = json.loads(json.dumps(GOOD_MANIFEST))
    legacy['version'] = '2026.9.19'
    legacy['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/nebflow-assembly-2026.9.19.jar'
    legacy_findings = manifest_findings(legacy, 'manifest.json')
    expect(not any(l == 'FAIL' for l, _ in legacy_findings), 'legacy nebflow-assembly 命名不 FAIL')
    expect(any(l == 'INFO' and 'legacy' in msg for l, msg in legacy_findings), 'legacy 命名报 INFO')
    bogus = json.loads(json.dumps(GOOD_MANIFEST))
    bogus['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/foo-assembly-2026.9.19.jar'
    expect(any(l == 'FAIL' for l, _ in manifest_findings(bogus, 'm')), '未知 jar 命名前缀 → FAIL')

    with tempfile.TemporaryDirectory() as td:
        scala_dir = Path(td) / 'target' / 'scala-3.5.2'
        scala_dir.mkdir(parents=True)
        (scala_dir / 'stand-assembly-2026.12.15-beta.1.jar').write_bytes(b'x')
        jars = scan_jar_artifacts(td)
        expect(len(jars) == 1 and jars[0][1] == '2026.12.15-beta.1', 'scan_jar_artifacts 读出制品版本')
        (scala_dir / 'not-a-release.jar').write_bytes(b'x')
        expect(len(scan_jar_artifacts(td)) == 1, '非发布命名不入列')

    if failures:
        print(f'[FAIL] self-test: {len(failures)} 项断言失败')
        return False
    print('[ok] self-test: 全部断言通过')
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(description='三端同步发布的只读版本对账器（台账 #5804）')
    here = Path(__file__).resolve()
    parser.add_argument('--repo', default=str(here.parents[1]), help='stand 仓 checkout（默认脚本所在仓）')
    parser.add_argument('--website', default=None, help='stand-website checkout（开启官网清单互查）')
    parser.add_argument('--self-test', action='store_true', help='跑内置断言后退出（不读环境）')
    args = parser.parse_args(argv)

    if args.self_test:
        return 0 if self_test() else 1

    rows, has_fail = collect(args.repo, args.website)
    for level, name, msg in rows:
        print(f'[{level}] {name}: {msg}')
    counts = {}
    for level, _, _ in rows:
        counts[level] = counts.get(level, 0) + 1
    summary = ' / '.join(f'{k} {counts[k]}' for k in ('ok', 'info', 'skip', 'FAIL') if k in counts)
    print(f'[i] 汇总：{summary}')
    if has_fail:
        print('[FAIL] 存在 FAIL——发布流水线停在原地，先处理再继续')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
