#!/usr/bin/env python3
"""bot-creator 包的单测（纯 stdlib，零网络：HTTP 层被替换成记录器）。

钉四件事：
  1. 输入面（列表解析、头像格式/上限的**人话报错**）；
  2. 实例解析序（端口 = --port > $STAND_GATEWAY_PORT > 配置 > 6138；数据根 = --home > $STAND_HOME）；
  3. **路由契约**——每个 verb 打在哪个 method/path/body 上（引擎改字段时第一个红的就是这里）；
  4. 文档漂移——SKILL.md 里出现的每条 `bot_api.py <verb>` 必须真在脚本 VERBS 里。

运行：python3 plugins/bot-creator/tests/test_bot_api.py -v
"""

import ast
import contextlib
import importlib.util
import io
import json
import os
import re
import sys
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
        # 重试命令必须**照抄就能跑**：绝对脚本路径 + 真实 soul 文件路径 + 当前解释器字面路径
        self.assertIn("soul bot-3 --file", out)
        self.assertTrue(str(Path(bot_api.SCRIPT_PATH).resolve()) in out)
        self.assertTrue(str(Path(soul).resolve()) in out)
        interp = sys.executable or "python3"
        self.assertIn('"%s"' % interp, out)          # 用的是 sys.executable，不是写死的 python3
        self.assertNotIn('python3 "', out)            # 只有 py / python 的机器照抄也不会跑不起来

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
        pattern = re.compile(r'(?:\$BOT_API"?|bot_api\.py"?)\s+([a-z]+)')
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
        """第 0 步 0a 段（对齐 B4 裁定 2026-12-15 07:14）：缺 python3 的 Windows 机器。

        四件事缺一件会话就会卡住或去教用户猜：
          ① 解释器顺序 python3 → py -3 → python，逐个用 sys.version_info >= (3, 8) 试；
          ② 三个都不行时的缺 Python 文案（与 B4 同一套，逐句对齐）；
          ③ 自检入口 `preflight` 与 0 / 2 / 4 三个退出码的处置；
          ④ 「缺项就停在这里、不许先问需求/先建 Bot」。
        """
        text = SKILL.read_text(encoding="utf-8")
        self.assertIn("## 第 0 步", text)
        section = text.split("## 第 0 步", 1)[1].split("## 铁律", 1)[0]
        self.assertIn('for c in "python3" "py -3" "python"; do', section)      # 顺序即判据
        self.assertIn("sys.version_info >= (3, 8)", section)
        self.assertIn("这台机器上没有可用的 Python 3.8+（建 Bot 的小工具要用它，本期已知限制）。", section)
        self.assertIn("Add python.exe to PATH", section)
        self.assertIn("装好后再回来说一声就能继续。", section)
        # 第 0 步一条命令做完：找根 → 选解释器 → 取 sys.executable 字面路径 → preflight
        self.assertIn('BOT_EXE="$($PICK -c "import sys; print(sys.executable)")"', section)
        self.assertIn("echo \"当前解释器：$BOT_EXE\"", section)
        self.assertIn('"$BOT_EXE" "$BOT_ROOT/scripts/bot_api.py" preflight', section)
        self.assertIn("当前解释器：", section)
        for code in ("退出 0", "退出 2", "退出 4"):
            self.assertIn(code, section)
        self.assertIn("停在这里", section)
        self.assertIn("不许先问需求", section)
        self.assertIn("command not found", section)   # 连 py/python 都没有时的分支
        self.assertIn("不要让用户自己猜", section)
        self.assertIn("只用标准库", section)           # 不依赖 Pillow，得跟用户交代清楚
        self.assertIn("不对外承诺时间", section)       # 引擎化记下期

    def test_commands_use_literal_paths_not_shell_vars_or_bare_python3(self):
        """每条工具调用都是全新 shell（补条 2026-12-15 作者令，对齐 B4 864d7bae5）。

        `$PY` / 写死的 `python3 "$BOT_API"` 一次也活不过下一条工具调用：
        正文与速查表必须写 `<BOT_EXE>` / `<BOT_ROOT>` 两个字面路径占位符。
        """
        text = SKILL.read_text(encoding="utf-8")
        self.assertEqual(text.count("$PY"), 0, "SKILL 里不许再出现 $PY（每条工具调用都是新 shell，变量活不过去）")
        self.assertEqual(text.count("$BOT_API"), 0, "不许再用 $BOT_API 变量传脚本路径")
        self.assertEqual(text.count('python3 "$BOT_API'), 0, "正文命令不许写死 python3")
        literal = '"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py"'
        self.assertGreaterEqual(text.count(literal), 12, "字面路径命令数低于下限（有人把命令改回写死解释器了？）")
        self.assertIn("<BOT_EXE>", text)
        self.assertIn("<BOT_ROOT>", text)
        self.assertIn("每条工具调用都是全新 shell", text)
        self.assertIn('echo "BOT_ROOT=$BOT_ROOT"', text)   # 插件根也要打出来给会话记
        # 0b 段的无壳重名检查也必须走字面路径
        self.assertIn('"<BOT_EXE>" "<BOT_ROOT>/scripts/bot_api.py" list', text)
        # Plugin.md 的诊断命令同样不许写死 python3
        self.assertNotIn("python3 plugins/bot-creator/tests", PLUGIN_MD.read_text(encoding="utf-8"))

    def test_skill_and_script_share_the_same_python_floor(self):
        """文档门槛（3.8）与脚本判据（PYTHON_MIN）必须同一个数，否则会各说各话。"""
        self.assertEqual(bot_api.PYTHON_MIN, (3, 8))
        self.assertIn("sys.version_info >= (3, 8)", SKILL.read_text(encoding="utf-8"))


class Preflight(unittest.TestCase):
    """第 0 步自检：退出码 0 / 2 / 4 与「仍输出运行时读数」的保证（对齐 B4）。"""

    def _run(self, argv, recorder=None, python_ok=True):
        out, err = io.StringIO(), io.StringIO()
        patches = [
            mock.patch.object(bot_api, "resolve_token", lambda home: "test-token"),
            mock.patch.object(bot_api, "resolve_home", lambda explicit=None: Path("/tmp/iso-home")),
            mock.patch.object(bot_api, "python_ok", lambda: python_ok),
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

    def test_all_green_returns_0(self):
        code, out, _ = self._run(["preflight"], Recorder([{"bots": [{"id": "b1"}, {"id": "b2"}]}]))
        self.assertEqual(code, 0)
        self.assertIn("结论：全部就绪", out)
        self.assertIn("Python", out)
        self.assertIn("现有 Bot 2 个", out)

    def test_preflight_does_not_check_pillow_we_never_import_it(self):
        """B5 只用标准库：自检不该出现 Pillow（否则是在给用户派不必要的活）。"""
        code, out, _ = self._run(["preflight"], Recorder([{"bots": []}]))
        self.assertEqual(code, 0)
        self.assertNotIn("Pillow", out)
        self.assertNotIn("import PIL", SCRIPT.read_text(encoding="utf-8"))

    def test_python_too_low_is_missing_item_exit_2(self):
        code, out, _ = self._run(["preflight"], Recorder([{"bots": []}]), python_ok=False)
        self.assertEqual(code, 2)
        self.assertIn("结论：还差 1 项", out)
        self.assertIn("这台机器上没有可用的 Python 3.8+", out)

    def test_engine_unreachable_is_exit_4_and_still_prints_runtime(self):
        rec = Recorder([bot_api.Fail(3, "连不上本机引擎 http://127.0.0.1:6138/api：refused")])
        code, out, _ = self._run(["preflight"], rec)
        self.assertEqual(code, 4)
        self.assertIn("✓ Python", out)          # 运行时那一行照样打了
        self.assertIn("✗ 引擎", out)
        self.assertIn("连不上本机引擎", out)

    def test_missing_token_is_exit_4_with_runtime_line(self):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(bot_api, "resolve_token", side_effect=bot_api.Fail(1, "找不到实例的鉴权文件：/tmp/x/auth.json")):
            with mock.patch.object(bot_api, "resolve_home", lambda explicit=None: Path("/tmp/iso-home")):
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    code = bot_api.main(["preflight"])
        self.assertEqual(code, 4)
        self.assertIn("✓ Python", out.getvalue())
        self.assertIn("auth.json", out.getvalue())

    def test_python_too_low_beats_nothing_missing_when_engine_ok(self):
        code, out, _ = self._run(["preflight"], Recorder([{"bots": []}]), python_ok=False)
        self.assertEqual(code, 2)
        self.assertIn("Add python.exe to PATH", out)
        self.assertIn("macOS / Linux：装 python3 即可", out)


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


class NoChildProcess(unittest.TestCase):
    """脚本不得自己起子进程 / 再拉一个解释器（补条 2026-12-15 作者令）。

    扫的是 `bot_api.py` 本体：`subprocess|os.system|Popen|os.exec|spawn|os.popen` 必须零命中。
    真需要拉起解释器（例如给用户一条能照抄的重试命令）时，用 `sys.executable` 的**字面路径**，
    不许写死 `python3` —— 只有 `py -3` / `python` 的 Windows 机器照抄会跑不起来。
    """

    SCAN = re.compile(r"subprocess|os\.system|Popen|os\.exec|spawn|os\.popen")

    def test_no_child_process_or_interpreter_launch_in_script(self):
        hits = [
            "%d: %s" % (no, line.strip())
            for no, line in enumerate(SCRIPT.read_text(encoding="utf-8").splitlines(), 1)
            if self.SCAN.search(line)
        ]
        self.assertEqual(hits, [], "bot_api.py 不得起子进程/再拉解释器；要拉就用 sys.executable 的字面路径")

    def test_no_hardcoded_python3_command_string_in_script(self):
        """程序里不许拼出以写死的 `python3` 开头的命令串（只有 py / python 的机器照抄会跑不起来）。"""
        text = SCRIPT.read_text(encoding="utf-8")
        self.assertNotIn('python3 "', text)
        self.assertNotIn("python3 '", text)
        # 更严的一层：AST 里任何以 "python3" 起头的字符串常量都不许有（别处仍可用于注释/安装文案）
        tree = ast.parse(text)
        offenders = [
            "L%d: %r" % (node.lineno, node.value)
            for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str)
            and node.value.lstrip().startswith("python3 ")   # "python3 " + 参数 = 命令串；裸令牌（兜底默认值）不算
        ]
        self.assertEqual(offenders, [], "代码里拼出了写死 python3 的命令串（应改用 sys.executable 字面路径）")


if __name__ == "__main__":
    unittest.main(verbosity=2)
