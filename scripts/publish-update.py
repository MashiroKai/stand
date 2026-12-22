#!/usr/bin/env python3
# publish-update.py — publish a release jar to the release OSS bucket and emit
# a schema=1 update-manifest snippet for the website repo.
#
# Why: the update package distribution path used to relay the jar through the
# device channel (measured 86 KB/s ⇒ 33 min for 170 MB). The new path is:
# upload the jar to OSS once, announce it in the website manifest
# (https://mystand.space/updates/manifest[-beta].json), and let devices fetch
# it directly over HTTPS (sha256 + sizeBytes verified) into the existing
# pending-update area (two-phase: prepare now, explicit confirm later).
#
# This script is the single stand-side "upload jar + generate manifest snippet"
# capability. It delegates the upload to scripts/release-oss-verify.py so the
# mandatory read-back gate (PUT md5 etag + signed HEAD size + unsigned public
# GET sha256/md5/byte-length) is never bypassed.
#
# Usage:
#   python3 scripts/publish-update.py --jar <path>/stand-assembly-<ver>.jar \
#       --channel beta|stable --build <7-40 hex> [--published-at <ISO-8601>] \
#       [--min-compatible-engine <ver>] [--release-notes-url <url>] \
#       [--manifest-out <file>] [--skip-upload] [--secrets-file <path>]
#
# Output: the manifest snippet (JSON) is printed and, with --manifest-out,
# written to <file>. The snippet carries only the entry fields for the release
# (schema/channel/version/build/publishedAt/artifacts.jar[/minCompatibleEngine]).
# releaseNotesUrl is NOT emitted by default (author 2026-12-22 ruling ② pair):
# the notes face belongs to the website repo, which now serves per-version
# pages at /en/docs/releases/<version> — a hardcoded homepage URL here would
# clobber the site's pointer on every release. Pass --release-notes-url to
# emit it explicitly. installer/mirror fields stay owned by the website repo
# and are merged by scripts/release/merge-manifest-snippet.mjs there.
#
# Exit codes: 0 ok; 1 verification/validation failure; 2 usage/credential/upload error.
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys

ENDPOINT = 'oss-cn-hangzhou.aliyuncs.com'  # runbook-fixed endpoint (§7)
BUCKET = 'nebflow-releases'                # brand.conf cosBucket (single source)
JAR_RE = re.compile(r'^stand-assembly-(?P<version>[a-zA-Z0-9][a-zA-Z0-9.+-]{0,62})\.jar$')
SHA_RE = re.compile(r'^[0-9a-f]{64}$')


def die(msg, code=1):
    print(f'[FAIL] {msg}', file=sys.stderr)
    sys.exit(code)


def parse_args(argv):
    opts = {'skip-upload': False}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--skip-upload':
            opts['skip-upload'] = True
            i += 1
        elif a in ('--jar', '--channel', '--build', '--published-at', '--min-compatible-engine',
                   '--release-notes-url', '--manifest-out', '--secrets-file'):
            if i + 1 >= len(argv):
                die(f'{a} requires a value', 2)
            opts[a[2:]] = argv[i + 1]
            i += 2
        elif a in ('-h', '--help'):
            print(__doc__ or 'see header of scripts/publish-update.py')
            sys.exit(0)
        else:
            die(f'unknown argument: {a}', 2)
    return opts


def sha256_and_size(path):
    h = hashlib.sha256()
    size = 0
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


def utc_now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def build_snippet(version, channel, build, published_at, jar_basename, sha, size,
                  release_notes_url=None, min_compatible_engine=None):
    """schema=1 manifest snippet (the merge input for the website repo).

    releaseNotesUrl is omitted by default: the notes face belongs to the
    website repo, which now serves per-version pages at
    /en/docs/releases/<version> (author ruling 2026-12-22); a value here would
    overwrite the site's pointer on every release. Pass release_notes_url to
    emit it explicitly (per-version page URL of the release being published).
    """
    snippet = {
        'schema': 1,
        'channel': channel,
        'version': version,
        'build': build,
        'publishedAt': published_at,
        'artifacts': {
            'jar': {
                'url': f'https://{BUCKET}.{ENDPOINT}/{jar_basename}',
                'sha256': sha,
                'sizeBytes': size,
            },
        },
    }
    if release_notes_url:
        snippet['releaseNotesUrl'] = release_notes_url
    if min_compatible_engine:
        snippet['minCompatibleEngine'] = min_compatible_engine
    return snippet


def main():
    opts = parse_args(sys.argv[1:])
    jar = opts.get('jar')
    if not jar:
        die('--jar is required', 2)
    if not os.path.isfile(jar):
        die(f'jar not found: {jar}', 2)
    channel = opts.get('channel', 'beta')
    if channel not in ('stable', 'beta'):
        die(f'--channel must be stable or beta, got {channel!r}', 2)
    base = os.path.basename(jar)
    m = JAR_RE.match(base)
    if not m:
        die(f'jar filename must be stand-assembly-<version>.jar, got {base}', 2)
    version = m.group('version')

    build = opts.get('build')
    if not build:
        die('--build <7-40 lowercase hex git sha> is required for the manifest snippet', 2)
    if not re.match(r'^[0-9a-f]{7,40}$', build):
        die(f'--build must be 7-40 lowercase hex chars, got {build!r}', 2)

    published_at = opts.get('published-at') or utc_now_iso()

    sha, size = sha256_and_size(jar)
    print(f'[i] jar: {base}')
    print(f'[i] version: {version}  channel: {channel}  build: {build}')
    print(f'[i] size: {size}  sha256: {sha}')

    if not opts['skip-upload']:
        cmd = [
            sys.executable,
            os.path.join(os.path.dirname(os.path.abspath(__file__)), 'release-oss-verify.py'),
            'put', base, jar, 'application/java-archive',
        ]
        if opts.get('secrets-file'):
            cmd += ['--secrets-file', opts['secrets-file']]
        print(f'[i] upload gate: {" ".join(cmd[:4])} ...')
        rc = subprocess.call(cmd)
        if rc != 0:
            die(f'release-oss-verify.py put failed (exit {rc}) — manifest snippet NOT emitted', 2)

    snippet = build_snippet(version, channel, build, published_at, base, sha, size,
                            release_notes_url=opts.get('release-notes-url'),
                            min_compatible_engine=opts.get('min-compatible-engine'))

    text = json.dumps(snippet, indent=2, ensure_ascii=False) + '\n'
    if opts.get('manifest-out'):
        out = opts['manifest-out']
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, 'w', encoding='utf-8') as f:
            f.write(text)
        print(f'[ok] manifest snippet written: {out}')
    else:
        print('[ok] manifest snippet (pass --manifest-out <file> to write it):')
        print(text)

    print('[i] next (author-authorized) steps:')
    print('    1. website repo: node scripts/release/merge-manifest-snippet.mjs --snippet <file> --write')
    print('    2. website repo: node scripts/release/publish-updates.mjs --check-artifacts')
    print('    3. commit + deploy website (manifest is the announcement switch)')
    print('       + per-version release page (en+zh /en|zh/docs/releases/<version>,')
    print('       author 2026-12-22 ruling) + nav subitem + repoint releaseNotesUrl')
    print('    4. with OSS_ACCESS_KEY_ID/SECRET in env: node scripts/release/publish-updates.mjs --upload')
    print('       (uploads + read-back-verifies the OSS pointer txt mirror)')
    print('    5. device: stand update --device <name>  (trigger only: prepare, no restart)')
    print('       explicit second step when ready: stand update --device <name> --apply')


if __name__ == '__main__':
    main()
