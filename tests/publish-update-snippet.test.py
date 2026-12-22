#!/usr/bin/env python3
"""publish-update.py 清单片段构造的定向测试（#5804 续令，作者 2026-12-22 裁定②配套）。

直接运行：python3 tests/publish-update-snippet.test.py
覆盖：缺省片段不带 releaseNotesUrl（绝不把站点改指的 per-version 页覆盖回首页）、
--release-notes-url 显式改指（官网形态 /en/docs/releases/<version>）、jar URL/摘要
透传、minCompatibleEngine 透传、参数解析认新旗标。零网络、零仓写。
"""
import importlib.util
from pathlib import Path

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('publish_update', root / 'scripts' / 'publish-update.py')
pu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pu)

BASE = dict(version='2026.12.22-beta.1', channel='beta', build='a2508b8',
            published_at='2026-12-22T03:00:00Z',
            jar_basename='stand-assembly-2026.12.22-beta.1.jar',
            sha='0' * 64, size=1)

# ── 1) 缺省：不带 releaseNotesUrl ───────────────────────────────────────────
s = pu.build_snippet(**BASE)
assert 'releaseNotesUrl' not in s, f'缺省片段不得携带 releaseNotesUrl: {s.get("releaseNotesUrl")!r}'
assert s['schema'] == 1 and s['channel'] == 'beta' and s['version'] == '2026.12.22-beta.1'
assert s['build'] == 'a2508b8' and s['publishedAt'] == '2026-12-22T03:00:00Z'
assert s['artifacts']['jar']['url'] == ('https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/'
                                        'stand-assembly-2026.12.22-beta.1.jar')
assert s['artifacts']['jar']['sha256'] == '0' * 64 and s['artifacts']['jar']['sizeBytes'] == 1
print('[ok] 缺省片段：无 releaseNotesUrl；jar URL/sha256/sizeBytes 透传')

# ── 2) --release-notes-url：显式改指 per-version 页 ─────────────────────────
per_version = 'https://mystand.space/en/docs/releases/2026.12.22-beta.1'
s2 = pu.build_snippet(**BASE, release_notes_url=per_version)
assert s2['releaseNotesUrl'] == per_version, '显式 URL 应原样进片段'
print('[ok] --release-notes-url：显式 per-version 页 URL 进片段')

# ── 3) minCompatibleEngine 透传；缺省缺席 ───────────────────────────────────
assert 'minCompatibleEngine' not in s
s3 = pu.build_snippet(**BASE, min_compatible_engine='2026.11.0')
assert s3['minCompatibleEngine'] == '2026.11.0'
print('[ok] minCompatibleEngine：透传、缺省缺席')

# ── 4) parse_args 认 --release-notes-url ────────────────────────────────────
opts = pu.parse_args(['--jar', 'x.jar', '--build', 'a2508b8', '--skip-upload',
                      '--release-notes-url', per_version])
assert opts['release-notes-url'] == per_version and opts['skip-upload'] is True
print('[ok] parse_args：认 --release-notes-url 且不破坏既有旗标')

print('PASS publish-update-snippet.test.py：4 组断言全绿')
