#!/usr/bin/env python3
"""bot-creator 包的单测（纯 stdlib，零网络：HTTP 层被替换成记录器）。

钉四件事：
  1. 输入面（列表解析、头像格式/上限的**人话报错**）；
  2. 实例解析序（端口 = --port > $STAND_GATEWAY_PORT > 配置 > 6138；数据根 = --home > $STAND_HOME）；
  3. **路由契约**——每个 verb 打在哪个 method/path/body 上（引擎改字段时第一个红的就是这里）；
  4. 文档漂移——SKILL.md 里出现的每条 `bot_api.py <verb>` 必须真在脚本 VERBS 里。

运行：python3 plugins/bot-creator/tests/test_bot_api.py -v
"""

import contextlib
import importlib.util
import io
import json
import os
import re
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

PACKAGE = Path(__file__).resolve().parent.parent
SCRIPT = PACKAGE / "scripts" / "bot_api.py"
SKILL = PACKAGE / "skills" / "bot-creator" / "SKILL.md"
PLUGIN_MD = PACKAGE / "Plugin.md"
MANIFEST = PACKAGE / "plugin.json"

_spec = importlib.util.spec_from_file_location("bot_api_under_test", SCRIPT)
bot_api = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bot_api)

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 64
WEBP_BYTES = b"RIFF" + b"\x00\x00\x00\x00" + b"WEBP" + b"\x00" * 16
GIF_BYTES = b"GIF89a" + b"\x00" * 32


class Recorder:
    """Api.call 的替身：记录 (method, path, body)，按队列回放结果。"""

    def __init__(self, replies=None):
        self.calls = []
        self.replies = list(replies or [])

    def __call__(self, method, path, body=None):
        self.calls.append((method, path, body))
        if not self.replies:
            return {}
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


def run(argv, recorder=None):
    """跑一次 CLI：返回 (exit_code, stdout, stderr)。"""
    out, err = io.StringIO(), io.StringIO()
    patches = [
        mock.patch.object(bot_api, "resolve_token", lambda home: "test-token"),
        mock.patch.object(bot_api, "resolve_home", lambda explicit=None: Path("/tmp/iso-home")),
    ]
    if recorder is not None:
        patches.append(mock.patch.object(bot_api.Api, "call", recorder))
    for p in patches:
        p.start()
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = bot_api.main(argv)
    finally:
        for p in patches:
            p.stop()
    return code, out.getvalue(), err.getvalue()


def temp_file(directory, name, data):
    path = Path(directory) / name
    path.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
    return str(path)


class InputFace(unittest.TestCase):
    def test_parse_list_trims_dedupes_and_keeps_order(self):
        self.assertEqual(bot_api.parse_list(" b, a ,,b ,"), ["b", "a"])
        self.assertEqual(bot_api.parse_list(""), [])
        self.assertEqual(bot_api.parse_list(None), [])

    def test_sniff_mime_three_accepted_formats(self):
        self.assertEqual(bot_api.sniff_mime(PNG_BYTES), "image/png")
        self.assertEqual(bot_api.sniff_mime(JPEG_BYTES), "image/jpeg")
        self.assertEqual(bot_api.sniff_mime(WEBP_BYTES), "image/webp")
        self.assertIsNone(bot_api.sniff_mime(GIF_BYTES))

    def test_avatar_data_url_shape(self):
        with tempfile.TemporaryDirectory() as tmp:
            url = bot_api.avatar_data_url(temp_file(tmp, "a.png", PNG_BYTES))
        self.assertTrue(url.startswith("data:image/png;base64,"))
        self.assertEqual(bot_api.AVATAR_LIMIT, 200 * 1024)

    def test_avatar_over_limit_error_is_readable(self):
        oversized = PNG_BYTES + b"\x00" * (200 * 1024)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(bot_api.Fail) as caught:
                bot_api.avatar_data_url(temp_file(tmp, "big.png", oversized))
        fail = caught.exception
        self.assertEqual(fail.code, 1)
        # 可读 = 说清「多大 / 上限多少 / 接下来能做什么」
        self.assertIn("200KB", fail.message)
        self.assertIn("KB", fail.message)
        self.assertIn("裁", fail.message)

    def test_avatar_unsupported_format_error_is_readable(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(bot_api.Fail) as caught:
                bot_api.avatar_data_url(temp_file(tmp, "a.gif", GIF_BYTES))
        self.assertIn("PNG / JPEG / WebP", caught.exception.message)

    def test_avatar_missing_file(self):
        with self.assertRaises(bot_api.Fail) as caught:
            bot_api.avatar_data_url("/nonexistent/nope.png")
        self.assertEqual(caught.exception.code, 1)


class InstanceResolution(unittest.TestCase):
    def test_port_precedence(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / "stand.json").write_text('{"port": 6200}', encoding="utf-8")
            with mock.patch.dict(os.environ, {"STAND_GATEWAY_PORT": "6300"}, clear=False):
                self.assertEqual(bot_api.resolve_port(6400, home), 6400)   # 显式最高
                self.assertEqual(bot_api.resolve_port(None, home), 6300)   # 其次 env
            os.environ.pop("STAND_GATEWAY_PORT", None)
            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("STAND_GATEWAY_PORT", None)
                os.environ.pop("NEBFLOW_GATEWAY_PORT", None)
                self.assertEqual(bot_api.resolve_port(None, home), 6200)   # 再次实例配置
                self.assertEqual(bot_api.resolve_port(None, Path("/nonexistent")), 6138)

    def test_home_precedence(self):
        self.assertEqual(bot_api.resolve_home("/x"), Path("/x"))
        with mock.patch.dict(os.environ, {"STAND_HOME": "/iso"}, clear=False):
            self.assertEqual(bot_api.resolve_home(), Path("/iso"))

    def test_missing_token_is_actionable(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(bot_api.Fail) as caught:
                bot_api.resolve_token(Path(tmp))
        self.assertEqual(caught.exception.code, 1)
        self.assertIn("auth.json", caught.exception.message)
        self.assertIn("--home", caught.exception.message)


class RouteContract(unittest.TestCase):
    """引擎路由契约：改字段/改路径第一个红的就是这些。"""

    def test_create_posts_bot_then_writes_soul(self):
        rec = Recorder([{"bot": {"id": "bot-1", "name": "小A", "intro": "帮你整理", "plugins": ["p"], "projectIds": []}}])
        with tempfile.TemporaryDirectory() as tmp:
            soul = temp_file(tmp, "soul.md", "我是小A。\n")
            avatar = temp_file(tmp, "a.png", PNG_BYTES)
            code, out, _ = run(
                ["create", "--name", "小A", "--intro", "帮你整理", "--plugins", "p,q",
                 "--projects", "stand", "--avatar", avatar, "--soul-file", soul],
                rec,
            )
        self.assertEqual(code, 0)
        self.assertIn("已创建 Bot", out)
        self.assertIn("bot-1", out)
        method, path, body = rec.calls[0]
        self.assertEqual((method, path), ("POST", "/bots"))
        self.assertEqual(body["name"], "小A")
        self.assertEqual(body["intro"], "帮你整理")
        self.assertEqual(body["plugins"], ["p", "q"])
        self.assertEqual(body["projectIds"], ["stand"])
        self.assertTrue(body["avatarDataUrl"].startswith("data:image/png;base64,"))
        # POST /api/bots 不收 soul（BotRoutes 只解析 name/intro/plugins/…）⇒ 第二条腿补写
        self.assertEqual(rec.calls[1][:2], ("PUT", "/bots/bot-1/soul"))
        self.assertEqual(rec.calls[1][2], {"content": "我是小A。\n"})

    def test_create_without_soul_or_optional_fields(self):
        rec = Recorder([{"bot": {"id": "bot-2", "name": "小B"}}])
        code, _, _ = run(["create", "--name", "小B"], rec)
        self.assertEqual(code, 0)
        self.assertEqual(len(rec.calls), 1)
        self.assertEqual(rec.calls[0][2], {"name": "小B"})  # 缺席的键不出现（引擎存在性纪律）

    def test_soul_failure_keeps_bot_and_gives_retry(self):
        rec = Recorder([
            {"bot": {"id": "bot-3", "name": "小C"}},
            bot_api.Fail(2, "引擎拒绝（HTTP 400）：memory write rejected"),
        ])
        with tempfile.TemporaryDirectory() as tmp:
            soul = temp_file(tmp, "soul.md", "我是小C。\n")
            code, out, _ = run(["create", "--name", "小C", "--soul-file", soul], rec)
        self.assertEqual(code, 0)                     # Bot 已建成 ⇒ 不是失败退出
        self.assertIn("bot-3", out)
        self.assertIn("⚠ soul 没写进去", out)
        # 重试命令必须**照抄就能跑**：绝对脚本路径 + 真实 soul 文件路径
        self.assertIn("soul bot-3 --file", out)
        self.assertTrue(str(Path(bot_api.SCRIPT_PATH).resolve()) in out)
        self.assertTrue(str(Path(soul).resolve()) in out)

    def test_create_requires_name(self):
        code, _, err = run(["create"], Recorder())
        self.assertEqual(code, 1)
        self.assertIn("--name", err)

    def test_create_without_id_is_not_reported_as_success(self):
        code, _, err = run(["create", "--name", "小D"], Recorder([{"bot": {}}]))
        self.assertEqual(code, 2)
        self.assertIn("list", err)

    def test_update_sends_only_given_fields(self):
        rec = Recorder([{"bot": {"id": "bot-4", "name": "小E", "intro": "新介绍"}}])
        code, _, _ = run(["update", "bot-4", "--intro", "新介绍"], rec)
        self.assertEqual(code, 0)
        self.assertEqual(rec.calls[0][:2], ("PUT", "/bots/bot-4"))
        self.assertEqual(rec.calls[0][2], {"intro": "新介绍"})

    def test_update_with_no_fields_is_refused(self):
        code, _, err = run(["update", "bot-4"], Recorder())
        self.assertEqual(code, 1)
        self.assertIn("什么都没给", err)

    def test_plugins_verb_asks_for_bot_type(self):
        rec = Recorder([{"plugins": [{"name": "mail", "version": "1.0.0", "description": "收发邮件", "trusted": True}]}])
        code, out, _ = run(["plugins"], rec)
        self.assertEqual(code, 0)
        self.assertEqual(rec.calls[0][:2], ("GET", "/plugins?type=bot"))
        self.assertIn("mail", out)

    def test_plugins_verb_empty_list_says_skip(self):
        code, out, _ = run(["plugins"], Recorder([{"plugins": []}]))
        self.assertEqual(code, 0)
        self.assertIn("跳过绑定", out)

    def test_projects_verb_empty_list_says_skip(self):
        code, out, _ = run(["projects"], Recorder([{"projects": []}]))
        self.assertEqual(code, 0)
        self.assertIn("跳过项目绑定", out)

    def test_get_reads_bot_and_soul(self):
        rec = Recorder([
            {"bot": {"id": "bot-5", "name": "小F", "intro": "hi", "plugins": ["mail"], "projectIds": ["stand"]}},
            {"content": "我是小F。"},
        ])
        code, out, _ = run(["get", "bot-5"], rec)
        self.assertEqual(code, 0)
        self.assertEqual([c[1] for c in rec.calls], ["/bots/bot-5", "/bots/bot-5/soul"])
        self.assertIn("mail", out)
        self.assertIn("stand", out)
        self.assertIn("已写", out)
        self.assertIn("开头", out)   # 只报字数不足以让会话复述 soul

    def test_usage_error_is_local_failure_not_engine_rejection(self):
        """旗标写在 verb 后面 ⇒ 用法错（1），不能与「引擎拒绝」（2）同码。"""
        code, _, err = run(["get", "bot-1", "--json"], Recorder())
        self.assertEqual(code, 1)
        self.assertIn("unrecognized", err.lower())

    def test_avatar_verb_puts_data_url(self):
        rec = Recorder([{"bot": {"id": "bot-6"}}])
        with tempfile.TemporaryDirectory() as tmp:
            code, out, _ = run(["avatar", "bot-6", "--file", temp_file(tmp, "a.webp", WEBP_BYTES)], rec)
        self.assertEqual(code, 0)
        self.assertEqual(rec.calls[0][:2], ("PUT", "/bots/bot-6/avatar"))
        self.assertTrue(rec.calls[0][2]["dataUrl"].startswith("data:image/webp;base64,"))


class EngineFace(unittest.TestCase):
    """真 HTTP 层的两种失败面（不打网络：手工构造 urllib 异常）。"""

    def _api(self):
        return bot_api.Api(6138, "tok")

    def test_engine_rejection_surfaces_verbatim(self):
        http_error = urllib.error.HTTPError(
            "http://x", 400, "Bad Request", {},
            io.BytesIO(json.dumps({"error": "Avatar image exceeds 200KB limit"}).encode()),
        )
        with mock.patch("urllib.request.urlopen", side_effect=http_error):
            with self.assertRaises(bot_api.Fail) as caught:
                self._api().call("PUT", "/bots/x/avatar", {"dataUrl": "…"})
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("HTTP 400", caught.exception.message)
        self.assertIn("Avatar image exceeds 200KB limit", caught.exception.message)

    def test_html_error_body_is_truncated_with_port_hint(self):
        """端口打到别的服务上时回的是 HTML：截断 + 说人话，别把几 KB 噪音甩给用户。"""
        html = "<!DOCTYPE html><html>" + "x" * 5000 + "</html>"
        http_error = urllib.error.HTTPError(
            "http://x", 404, "Not Found", {}, io.BytesIO(html.encode()))
        with mock.patch("urllib.request.urlopen", side_effect=http_error):
            with self.assertRaises(bot_api.Fail) as caught:
                self._api().call("GET", "/bots")
        message = caught.exception.message
        self.assertIn("HTTP 404", message)
        self.assertIn("端口", message)
        self.assertLess(len(message), 600)

    def test_transport_failure_is_code_3(self):
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("refused")):
            with self.assertRaises(bot_api.Fail) as caught:
                self._api().call("GET", "/bots")
        self.assertEqual(caught.exception.code, 3)
        self.assertIn("连不上本机引擎", caught.exception.message)


class DocumentationDrift(unittest.TestCase):
    def test_every_verb_named_in_docs_exists(self):
        pattern = re.compile(r'(?:\$BOT_API"?|bot_api\.py)\s+([a-z]+)')
        named = set()
        for doc in (SKILL, PLUGIN_MD):
            named |= set(pattern.findall(doc.read_text(encoding="utf-8")))
        self.assertTrue(named, "文档里没认出任何子命令名，正则或文档写法变了")
        self.assertEqual(sorted(named - set(bot_api.VERBS)), [], "文档提到了脚本没有的子命令")

    def test_skill_covers_the_whole_guided_flow(self):
        text = SKILL.read_text(encoding="utf-8")
        for step in ("第一步", "第二步", "第三步", "第四步", "第五步", "第六步"):
            self.assertIn(step, text)
        # 铁律必须写在文档里（不然下一个人会把直写当成捷径）
        self.assertIn("bots.json", text)
        self.assertIn("Soul.md", text)
        self.assertIn("200KB", text)
        self.assertIn("AskUserQuestion", text)
        self.assertIn("pet-creator", text)

    def test_python_interpreter_fallback_is_documented(self):
        """Windows 上不少机器只有 `python` 或 `py -3`（补批 2026-12-15 作者令）。

        三件事必须写在「开跑前」里，缺一件会话就会卡住或去教用户猜：
          ① 降级链与顺序（python3 → python → py -3）；
          ② 一条判断命令（谁先打印 Python 3.x 就用谁）；
          ③ 三个都没有 ⇒ 停下、说人话、不自己装东西。
        """
        text = SKILL.read_text(encoding="utf-8")
        self.assertIn("## 开跑前", text)
        section = text.split("## 开跑前", 1)[1].split("## 铁律", 1)[0]
        self.assertIn("python3 → python → py -3", section)  # 顺序本身就是判据
        self.assertIn("python3 --version || python --version || py -3 --version", section)
        self.assertIn("停下", section)
        self.assertIn("不要往下走", section)
        self.assertIn("标准库", section)      # 用户面那句要交代「不用装别的依赖」
        self.assertIn("不要让用户去猜", section)


class PackageShape(unittest.TestCase):
    def test_manifest_is_a_loadable_project_plugin(self):
        manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
        self.assertEqual(manifest["$schema"], "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json")
        self.assertEqual(manifest["name"], PACKAGE.name)          # name 必须等于目录名
        self.assertRegex(manifest["name"], r"^[a-z0-9][a-z0-9-]*$")
        self.assertTrue(manifest["version"])
        self.assertGreater(len(manifest["description"]), 60)
        self.assertNotIn("nebflow-", manifest["name"])            # 官方保留前缀
        self.assertTrue(SKILL.is_file(), "project 型插件必须带 skills/<name>/SKILL.md")
        self.assertEqual(SKILL.parent.name, manifest["name"])
        self.assertTrue(PLUGIN_MD.is_file())

    def test_skill_frontmatter_matches_agentskills_gate(self):
        """§7.1 装载门：SKILL.md 缺 name/description 会被静默 skip ⇒ 整包装载被拒。

        这不是洁癖——本包第一版就栽在这里（引擎原文 "plugin has neither skills/
        nor mcp.json — nothing to allocate"），所以钉成机器闸。"""
        text = SKILL.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("---\n"), "SKILL.md 必须以 YAML frontmatter 开头")
        frontmatter = text.split("---", 2)[1]
        name = re.search(r"^name:\s*(.+)$", frontmatter, re.MULTILINE)
        desc = re.search(r"^description:\s*(.+)$", frontmatter, re.MULTILINE)
        self.assertIsNotNone(name, "frontmatter 缺 name")
        self.assertIsNotNone(desc, "frontmatter 缺 description")
        self.assertEqual(name.group(1).strip(), PACKAGE.name)     # skill id = <plugin>/<skill>
        self.assertGreater(len(desc.group(1).strip()), 20)


if __name__ == "__main__":
    unittest.main(verbosity=2)
