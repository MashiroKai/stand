#!/usr/bin/env python3
# make-appcast.py — B-7 桌面打包形态：从 dmg 生成 Sparkle 2 形 appcast.xml（等价更新
# 通道的 Sparkle 交换面文档化——真实 EdDSA 签名需 Sparkle sign_update 工具与私钥 =
# NOT-RUN，见 native/macos/README.md；本脚本产出的 appcast 已含全部其余字段，
# 换 Sparkle 时只差 signature 与框架接入）。
#
# 用法: make-appcast.py --dmg <stand-desktop-<ver>-mac.dmg> --base-url <https://.../>
#                     --version <marketing> [--build <n>] [--ed-signature <sig>]
#                     [--out <appcast.xml>]
import argparse
import datetime
import os
import sys
from xml.sax.saxutils import escape

SPARKLE_NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"
DC_NS = "http://purl.org/dc/elements/1.1/"


def rfc2822_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%a, %d %b %Y %H:%M:%S +0000")


def main() -> int:
    ap = argparse.ArgumentParser(description="emit Sparkle-shaped appcast.xml from a dmg")
    ap.add_argument("--dmg", required=True)
    ap.add_argument("--base-url", required=True,
                    help="directory URL the dmg will be served from (trailing slash)")
    ap.add_argument("--version", required=True, help="CFBundleShortVersionString (marketing)")
    ap.add_argument("--build", default="1", help="CFBundleVersion (sparkle:version)")
    ap.add_argument("--min-system", default="14.0")
    ap.add_argument("--ed-signature", default="",
                    help="EdDSA (ed25519) signature from Sparkle sign_update; empty = placeholder")
    ap.add_argument("--out", default="appcast.xml")
    args = ap.parse_args()

    dmg = os.path.abspath(args.dmg)
    if not os.path.isfile(dmg):
        print(f"dmg not found: {dmg}", file=sys.stderr)
        return 2
    name = os.path.basename(dmg)
    size = os.path.getsize(dmg)
    url = args.base_url.rstrip("/") + "/" + name
    sig = args.ed_signature or "REPLACE-WITH-EDDSA-SIGNATURE (NOT-RUN: needs Sparkle sign_update + private key)"

    xml = f"""<?xml version="1.0" standalone="yes"?>
<rss xmlns:sparkle="{SPARKLE_NS}" xmlns:dc="{DC_NS}" version="2.0">
    <channel>
        <title>Stand Desktop</title>
        <link>{escape(args.base_url)}</link>
        <description>Stand 桌面原生 App 更新通道（B-7 骨架；签名 NOT-RUN 见 README）</description>
        <language>zh-cn</language>
        <item>
            <title>Version {escape(args.version)}</title>
            <pubDate>{rfc2822_now()}</pubDate>
            <sparkle:shortVersionString>{escape(args.version)}</sparkle:shortVersionString>
            <sparkle:version>{escape(args.build)}</sparkle:version>
            <sparkle:minimumSystemVersion>{escape(args.min_system)}</sparkle:minimumSystemVersion>
            <description><![CDATA[Stand Desktop {escape(args.version)}]]></description>
            <enclosure url="{escape(url)}" length="{size}" type="application/x-bzip2" sparkle:edSignature="{escape(sig)}"/>
        </item>
    </channel>
</rss>
"""
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(xml)
    print(f"B7APPCAST {os.path.abspath(args.out)}")
    print(f"enclosure: {url} length={size}")
    if not args.ed_signature:
        print("NOTE: sparkle:edSignature 为占位（NOT-RUN：需 Sparkle sign_update + 私钥）", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
