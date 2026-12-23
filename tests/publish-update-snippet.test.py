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

# ── 5) desktop 槽位（作者令 2026-12-23 16:09「默认更新为桌面版」）─────────────
# 5a) 缺省（无 --desktop-* 旗标）片段不带 desktop 键——jar-only 逐字节兼容旧形
assert 'desktop' not in s['artifacts'], '无旗标时不得出现 artifacts.desktop'
# 5b) 传入槽位：artifacts.desktop.{win,mac}，四字段 url/sha256/sizeBytes/channel
slots = {
    'win': {'url': 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-desktop-0.1.0-win-setup.exe',
            'sha256': '1' * 64, 'sizeBytes': 7, 'channel': 'beta'},
    'mac': {'url': 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-desktop-0.1.0-mac.dmg',
            'sha256': '2' * 64, 'sizeBytes': 8, 'channel': 'beta'},
}
s5 = pu.build_snippet(**BASE, desktop_slots=slots)
d5 = s5['artifacts']['desktop']
assert set(d5) == {'win', 'mac'} and set(d5['win']) == {'url', 'sha256', 'sizeBytes', 'channel'}
assert d5['win']['url'].endswith('stand-desktop-0.1.0-win-setup.exe') and d5['win']['channel'] == 'beta'
assert 'jar' in s5['artifacts'], 'desktop 槽位不得挤掉 jar 槽位'
print('[ok] desktop 槽位：win/mac 四字段齐备、jar 槽位共存、缺省不带 desktop 键')

# ── 6) DESKTOP_FILE_RE：tauri 原生名与规范点分名都解析出版本与平台 ────────────
m1 = pu.DESKTOP_FILE_RE.match('Stand Desktop_0.1.0_x64-setup.exe')
assert m1 and m1.group('version') == '0.1.0' and m1.group('ext') == 'exe'
m2 = pu.DESKTOP_FILE_RE.match('Stand Desktop_0.1.0_aarch64.dmg')
assert m2 and m2.group('version') == '0.1.0' and m2.group('ext') == 'dmg'
m3 = pu.DESKTOP_FILE_RE.match('stand-desktop-0.1.0-win-setup.exe')
assert m3 and m3.group('version') == '0.1.0' and m3.group('ext') == 'exe'
m4 = pu.DESKTOP_FILE_RE.match('Stand Desktop_0.2.0-beta.1_x64-setup.exe')
assert m4 and m4.group('version') == '0.2.0-beta.1'
assert pu.DESKTOP_FILE_RE.match('random-name.exe') is None, '无关文件名必须拒绝'
print('[ok] DESKTOP_FILE_RE：tauri 名/规范名/预发布版解析正确、无关名拒绝')

# ── 7) parse_args 认 --desktop-win/--desktop-mac ────────────────────────────
opts7 = pu.parse_args(['--jar', 'x.jar', '--build', 'a2508b8', '--skip-upload',
                       '--desktop-win', 'w.exe', '--desktop-mac', 'm.dmg'])
assert opts7['desktop-win'] == 'w.exe' and opts7['desktop-mac'] == 'm.dmg'
print('[ok] parse_args：认 --desktop-win/--desktop-mac')

# ── 8) ios.app 槽位（B-5 批 #5956，stand-native IPA 发布面）──────────────────
# 8a) 缺省（无 --ios-app 旗标）片段不带 ios 键——jar-only 逐字节兼容旧形
assert 'ios' not in s['artifacts'], '无旗标时不得出现 artifacts.ios'
# 8b) 传入槽位：artifacts.ios.app 五字段 url/sha256/sizeBytes/version/channel
islot = {'url': 'https://nebflow-releases.oss-cn-hangzhou.aliyuncs.com/stand-native-0.1.0.ipa',
         'sha256': '3' * 64, 'sizeBytes': 9, 'version': '0.1.0', 'channel': 'beta'}
s8 = pu.build_snippet(**BASE, ios_app_slot=islot)
i8 = s8['artifacts']['ios']['app']
assert set(i8) == {'url', 'sha256', 'sizeBytes', 'version', 'channel'}
assert i8['version'] == '0.1.0' and i8['url'].endswith('stand-native-0.1.0.ipa')
assert 'jar' in s8['artifacts'], 'ios 槽位不得挤掉 jar 槽位'
assert 'desktop' not in s8['artifacts'], '只给 ios 旗标时不得出现 desktop 键'
print('[ok] ios 槽位：artifacts.ios.app 五字段齐备、jar/desktop 槽位共存或缺席、缺省不带 ios 键')

# ── 9) IOS_FILE_RE：规范名解析版本、无关名拒绝 ───────────────────────────────
n1 = pu.IOS_FILE_RE.match('stand-native-0.1.0.ipa')
assert n1 and n1.group('version') == '0.1.0'
n2 = pu.IOS_FILE_RE.match('stand-ios-0.2.0-beta.1-unsigned.ipa')
assert n2 and n2.group('version') == '0.2.0-beta.1'
n3 = pu.IOS_FILE_RE.match('Stand_Native_0.3.0.ipa')
assert n3 and n3.group('version') == '0.3.0'
assert pu.IOS_FILE_RE.match('random-app.ipa') is None, '无关文件名必须拒绝'
assert pu.IOS_FILE_RE.match('stand-native.ipa') is None, '无版本号必须拒绝'
print('[ok] IOS_FILE_RE：规范名/预发布版/大小写解析正确、无关名与缺版本拒绝')

# ── 10) parse_args 认 --ios-app ─────────────────────────────────────────────
opts10 = pu.parse_args(['--jar', 'x.jar', '--build', 'a2508b8', '--skip-upload',
                        '--ios-app', 'stand-native-0.1.0.ipa'])
assert opts10['ios-app'] == 'stand-native-0.1.0.ipa'
print('[ok] parse_args：认 --ios-app')

print('PASS publish-update-snippet.test.py：10 组断言全绿')
