#!/usr/bin/env python3
"""三端同步发布对账器的定向测试（台账 #5804 第一批）。

直接运行：python3 tests/release-consistency.test.py
覆盖：VERSION 契约正则、官网清单内部互查、跨版本读数分档（ok/info 不混 FAIL）、
jar 扫描、--self-test 子进程退出码。全程零网络、零仓写。
"""
import copy
import importlib.util
import json
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('check_release_consistency', root / 'scripts' / 'check-release-consistency.py')
crc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crc)

# ── 1) VERSION 契约（与 ops/release.sh version_is_valid 同族） ──────────────
GOOD_VERSIONS = ['2026.12.15-beta.1', '2026.9.19', '2026.12.20', '1.2.3-beta.4', '2026.12.15-dev.abc123']
BAD_VERSIONS = ['', 'v2026.12.15', '2026-12-15', '2026.12.15-beta.', 'stand-2026.12.15', None, '2026.12.15-beta.1-extra']
for v in GOOD_VERSIONS:
    assert crc.version_is_valid(v), f'应当接受 {v!r}'
for v in BAD_VERSIONS:
    assert not crc.version_is_valid(v), f'应当拒绝 {v!r}'
print(f'[ok] version 契约：接受 {len(GOOD_VERSIONS)} 例、拒绝 {len(BAD_VERSIONS)} 例')

# ── 2) 官网清单内部互查 ─────────────────────────────────────────────────────
good = copy.deepcopy(crc.GOOD_MANIFEST)
assert crc.manifest_findings(good, 'manifest.json') == [], '好清单应零 findings'

drifted = copy.deepcopy(good)
drifted['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-assembly-2026.11.01.jar'
findings = crc.manifest_findings(drifted, 'manifest.json')
assert any(level == 'FAIL' and 'jar 文件名版本' in msg for level, msg in findings), 'jar 版本漂移应 FAIL'

prefixed = copy.deepcopy(good)
prefixed['version'] = 'v2026.12.15'
assert crc.manifest_findings(prefixed, 'm')[0][0] == 'FAIL', 'version 带前缀应 FAIL 且早退'

no_build = copy.deepcopy(good)
no_build['build'] = None
assert any(level == 'FAIL' and 'build' in msg for level, msg in crc.manifest_findings(no_build, 'm')), 'build 缺失应 FAIL'

no_jar = copy.deepcopy(good)
del no_jar['artifacts']['jar']
assert any(level == 'FAIL' and 'artifacts.jar.url' in msg for level, msg in crc.manifest_findings(no_jar, 'm')), 'jar 缺失应 FAIL'

garbage = {'schema': 1}
assert crc.manifest_findings(garbage, 'm') and crc.manifest_findings(garbage, 'm')[0][0] == 'FAIL', '非 dict 字段应 FAIL'

legacy = copy.deepcopy(good)
legacy['version'] = '2026.9.19'
legacy['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/nebflow-assembly-2026.9.19.jar'
legacy_findings = crc.manifest_findings(legacy, 'manifest.json')
assert not any(level == 'FAIL' for level, _ in legacy_findings), 'legacy nebflow-assembly 命名不 FAIL'
assert any(level == 'INFO' and 'legacy' in msg for level, msg in legacy_findings), 'legacy 命名报 INFO'

bogus = copy.deepcopy(good)
bogus['artifacts']['jar']['url'] = 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/foo-assembly-2026.9.19.jar'
assert any(level == 'FAIL' for level, _ in crc.manifest_findings(bogus, 'm')), '未知 jar 命名前缀应 FAIL'
print('[ok] manifest 内部互查：好清单零 findings，5 类坏/异构结构按 FAIL/INFO 分档')

# ── 3) 跨版本读数分档：info 永不伪装成 FAIL ─────────────────────────────────
level, _ = crc.cross_version_note('2026.12.15-beta.1', '2026.12.15-beta.1', 'm')
assert level == 'ok'
level, msg = crc.cross_version_note('2026.12.20-beta.1', '2026.12.15-beta.1', 'm')
assert level == 'info' and '2026.12.20-beta.1' in msg and '合法态' in msg
print('[ok] 跨版本读数：一致 → ok；不一致 → info（流程内合法态，不代裁）')

# ── 4) jar 扫描 ─────────────────────────────────────────────────────────────
with tempfile.TemporaryDirectory() as td:
    scala_dir = Path(td) / 'target' / 'scala-3.5.2'
    scala_dir.mkdir(parents=True)
    (scala_dir / 'stand-assembly-2026.12.15-beta.1.jar').write_bytes(b'x')
    (scala_dir / 'other.jar').write_bytes(b'x')
    jars = crc.scan_jar_artifacts(td)
    assert len(jars) == 1 and jars[0][1] == '2026.12.15-beta.1', f'扫描读数异常: {jars}'
print('[ok] jar 扫描：只认 stand-assembly-*.jar 并解出版本')

# ── 5) ops 状态读数（隔离 _OPS_HOME；读数行必须是三元组） ───────────────────
with tempfile.TemporaryDirectory() as td:
    crc._OPS_HOME = Path(td)
    rows = crc.check_ops_state('2026.12.15-beta.1')
    assert rows and all(len(row) == 3 for row in rows), f'ops 读数行必须是 (level, name, msg): {rows}'
    (Path(td) / 'current-version').write_text('2026.12.14-beta.2', encoding='utf-8')
    rows = crc.check_ops_state('2026.12.15-beta.1')
    cur = [r for r in rows if 'current-version' in r[2]]
    assert cur and cur[0][0] == 'info', f'current-version 不一致应报 info: {cur}'
print('[ok] ops 状态读数：三元组形态、current-version 不一致报 info')

# ── 6) --self-test 子进程与退出码 ───────────────────────────────────────────
script = root / 'scripts' / 'check-release-consistency.py'
r = subprocess.run([sys.executable, str(script), '--self-test'], capture_output=True, text=True)
assert r.returncode == 0, f'--self-test 应退出 0，实际 {r.returncode}\n{r.stdout}\n{r.stderr}'
r2 = subprocess.run([sys.executable, str(script), '--self-test', '--extra-arg'], capture_output=True, text=True)
assert r2.returncode == 2, '未知参数应退出 2'
print('[ok] --self-test 退出 0；未知参数退出 2')

print('PASS release-consistency.test.py：5 组断言全绿')
