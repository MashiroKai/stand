#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""email_mcp_server.py 的离线协议级与行为级回归（纯标准库，不需要引擎、不起 sbt）。

用 tests/fake_mail_servers.py 的本地假 IMAP / SMTP 服务端跑通真实 imaplib / smtplib
协议往返，覆盖设计稿验收清单 E0–E3 里能离线测的每一条：

- JSON-RPC 2.0 握手、tools/list、tools/call、通知帧、错误码；
- 读信三件：入参上限、uid 游标分页、60 秒缓存（cached: true）、unread_only、
  search 的 server / local 回落、200 封扫描上限、20 秒耗时上限、正文截断、
  read_email 头部加纯文本、附件只列名与大小且不下载正文；
- check_new_emails 只回 {uids, max_uid, uidvalidity}、不取头部与正文；
- send_email：出卡字段与上限（超限在出卡前拒）、confirm / cancel / timeout 三分支、
  权威 diff 生效、可注入超时、SMTP 失败不重发、重复确认不重发、缺凭据 fail-closed；
- 日志与错误文本搜不到授权码与完整邮箱地址；只用 TLS（默认连接器校验证书）；
- 没有任何后台定时器 / 轮询 / IDLE。

运行：python3 plugins/email/tests/run_tests.py -v
"""

from __future__ import annotations

import base64
import contextlib
import email
import email.policy
import io
import imaplib
import json
import os
import re
import smtplib
import ssl
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE_DIR = HERE.parent
sys.dont_write_bytecode = True
if str(PACKAGE_DIR) not in sys.path:
    sys.path.insert(0, str(PACKAGE_DIR))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import email_mcp_server as srv  # noqa: E402
from fake_mail_servers import FakeImapServer, FakeImapState, FakeMessage, FakeSmtpServer, FakeSmtpState  # noqa: E402

TEST_ADDRESS = "alice@example.test"
TEST_AUTH = "test-auth-code-0001"


def rpc(service, method, params=None, req_id=1):
    return srv.handle_request(
        {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params if params is not None else {}},
        service,
    )


def call_tool(service, name, args=None, req_id=1):
    resp = rpc(service, "tools/call", {"name": name, "arguments": args or {}}, req_id=req_id)
    return resp["result"]


def result_text(result):
    return "\n".join(str(item.get("text", "")) for item in result.get("content", []))


def is_error(result):
    return bool(result.get("isError"))


def confirm_payload(card_result, final_values=None, decision="confirm"):
    card = card_result["structuredContent"]
    values = {field["key"]: field["value"] for field in card["fields"]}
    if final_values:
        values.update(final_values)
    return {
        "protocolVersion": "1.0",
        "cardId": card["cardId"],
        "toolName": "send_email",
        "decision": decision,
        "finalValues": values,
        "diff": {"changedCount": 0, "fields": {}},
        "originalArguments": {},
    }


class MailTestCase(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmpdir.cleanup)
        self.attach_dir = Path(self._tmpdir.name) / "attachments"
        self.attach_dir.mkdir()

    def start_imap(self, messages=None, utf8_supported=True, password=TEST_AUTH, uidvalidity=1):
        state = FakeImapState(
            messages=messages or [], username=TEST_ADDRESS, password=password,
            utf8_supported=utf8_supported, uidvalidity=uidvalidity,
        )
        server = FakeImapServer(state).start()
        self.addCleanup(server.stop)
        return state, server

    def start_smtp(self, fail_auth=False, fail_recipients=False):
        state = FakeSmtpState(
            username=TEST_ADDRESS, password=TEST_AUTH, fail_auth=fail_auth, fail_recipients=fail_recipients
        )
        server = FakeSmtpServer(state).start()
        self.addCleanup(server.stop)
        return state, server

    def build_service(self, imap_server=None, smtp_server=None, clock=None, card_timeout=600,
                      smtp_implicit_tls=True, imap_connector=None, smtp_connector=None,
                      attach_dir=None, address=TEST_ADDRESS, auth_code=TEST_AUTH):
        config = srv.EmailConfig(
            address=address,
            auth_code=auth_code,
            attach_dir=str(attach_dir or self.attach_dir),
            card_timeout_sec=card_timeout,
            imap_host="127.0.0.1",
            imap_port=imap_server.port if imap_server else 1,
            smtp_host="127.0.0.1",
            smtp_port=smtp_server.port if smtp_server else 1,
            smtp_implicit_tls=smtp_implicit_tls,
        )
        if imap_connector is None and imap_server is not None:
            imap_connector = lambda host, port: imaplib.IMAP4("127.0.0.1", imap_server.port, timeout=5)
        if smtp_connector is None and smtp_server is not None:
            smtp_connector = lambda host, port, implicit_tls: smtplib.SMTP("127.0.0.1", smtp_server.port, timeout=5)
        return srv.EmailService(
            config, imap_connector=imap_connector, smtp_connector=smtp_connector, clock=clock
        )

    def write_attachment(self, name: str, payload: bytes) -> str:
        path = self.attach_dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
        return name


def make_messages(count=3, start_uid=1):
    messages = []
    for i in range(count):
        uid = start_uid + i
        messages.append(FakeMessage(
            uid=uid,
            subject=f"Message {uid}",
            sender=f"sender{uid}@example.test",
            body_text=f"Body text of message {uid}.",
            to=TEST_ADDRESS,
        ))
    return messages


# ════════════════════════ E0 · 协议握手与工具清单 ════════════════════════


class ProtocolTests(MailTestCase):
    def test_initialize_handshake(self):
        service = self.build_service()
        resp = rpc(service, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "stand"}})
        self.assertEqual(resp["jsonrpc"], "2.0")
        result = resp["result"]
        self.assertEqual(result["protocolVersion"], "2025-06-18")
        self.assertEqual(result["capabilities"], {"tools": {}})
        self.assertEqual(result["serverInfo"]["name"], "email")
        self.assertTrue(result["serverInfo"]["version"])

    def test_initialized_notification_returns_no_frame(self):
        service = self.build_service()
        resp = srv.handle_request({"jsonrpc": "2.0", "method": "notifications/initialized"}, service)
        self.assertIsNone(resp)

    def test_tools_list_has_five_tools(self):
        service = self.build_service()
        resp = rpc(service, "tools/list")
        tools = {tool["name"]: tool for tool in resp["result"]["tools"]}
        self.assertEqual(
            set(tools), {"list_emails", "search_emails", "read_email", "send_email", "check_new_emails"}
        )
        # 非交互读信三件描述里不承诺出卡；send_email 明说出 structured_confirm 确认卡
        self.assertIn("structured_confirm", tools["send_email"]["description"])
        self.assertIn("确认卡", tools["send_email"]["description"])
        for name in ("list_emails", "search_emails", "read_email"):
            self.assertIn("非交互", tools[name]["description"])
            self.assertNotIn("pending_user_action", tools[name]["description"])
        # check_new_emails 是留给宿主自动任务的接口
        self.assertIn("将来由宿主的自动任务", tools["check_new_emails"]["description"])
        self.assertIn("uidvalidity", tools["check_new_emails"]["description"])
        check_schema = tools["check_new_emails"]["inputSchema"]
        self.assertIn("since_uid", check_schema["properties"])
        self.assertNotIn("required", check_schema)  # since_uid 首次为空或 0，可选
        self.assertEqual(check_schema["properties"]["since_uid"]["type"], "integer")

    def test_tools_list_schemas_encode_limits(self):
        service = self.build_service()
        tools = {tool["name"]: tool for tool in rpc(service, "tools/list")["result"]["tools"]}
        list_schema = tools["list_emails"]["inputSchema"]["properties"]
        self.assertEqual(list_schema["limit"]["maximum"], 50)
        self.assertEqual(list_schema["limit"]["minimum"], 1)
        self.assertIn("before", list_schema)
        search_schema = tools["search_emails"]["inputSchema"]
        self.assertEqual(search_schema["required"], ["query"])
        self.assertEqual(search_schema["properties"]["limit"]["maximum"], 50)
        read_schema = tools["read_email"]["inputSchema"]
        self.assertEqual(read_schema["required"], ["uid"])
        self.assertIn("max_chars", read_schema["properties"])
        send_schema = tools["send_email"]["inputSchema"]
        self.assertEqual(send_schema["required"], ["to", "subject", "body"])
        self.assertEqual(send_schema["properties"]["to"]["maxItems"], 20)
        self.assertEqual(send_schema["properties"]["cc"]["maxItems"], 20)
        self.assertEqual(send_schema["properties"]["subject"]["maxLength"], 200)
        self.assertEqual(send_schema["properties"]["body"]["maxLength"], 16384)

    def test_unknown_method_returns_32601(self):
        service = self.build_service()
        resp = rpc(service, "does/not/exist")
        self.assertEqual(resp["error"]["code"], -32601)

    def test_unknown_tool_returns_32602(self):
        service = self.build_service()
        resp = rpc(service, "tools/call", {"name": "no_such_tool", "arguments": {}})
        self.assertEqual(resp["error"]["code"], -32602)

    def test_run_stdio_roundtrip_frames(self):
        service = self.build_service()
        lines = [
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
            json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}),
            "",
        ]
        out = io.StringIO()
        srv.run_stdio(io.StringIO("\n".join(lines) + "\n"), out, service)
        frames = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
        self.assertEqual([frame["id"] for frame in frames], [1, 2])
        self.assertEqual(frames[0]["result"]["protocolVersion"], "2025-06-18")
        self.assertEqual(len(frames[1]["result"]["tools"]), 5)

    def test_no_network_activity_before_tool_call(self):
        imap_state, imap_server = self.start_imap(make_messages(2))
        smtp_state, smtp_server = self.start_smtp()
        service = self.build_service(imap_server, smtp_server)
        rpc(service, "initialize", {})
        rpc(service, "tools/list", {})
        self.assertEqual(imap_state.connections, 0, "不得在握手/列工具时连接 IMAP（无后台轮询）")
        self.assertEqual(smtp_state.connections, 0)


# ════════════════════════ E1 · 读信三件（非交互）════════════════════════


class ListEmailsTests(MailTestCase):
    def test_list_default_format_and_no_card(self):
        imap_state, imap_server = self.start_imap(make_messages(3))
        service = self.build_service(imap_server)
        result = call_tool(service, "list_emails", {})
        self.assertFalse(is_error(result))
        self.assertNotIn("structuredContent", result)
        text = result_text(result)
        self.assertIn("folder=INBOX cached=false count=3 next_before=none", text)
        self.assertIn("uid=1 | unread=yes | attach=no | size=", text)
        self.assertIn("subject=Message 1", text)
        self.assertIn("from=sender1@example.test", text)
        self.assertEqual(text.count("uid="), 3)

    def test_list_pagination_before_cursor_no_gap_no_dup(self):
        imap_state, imap_server = self.start_imap(make_messages(25))
        service = self.build_service(imap_server)
        seen = []
        cursor = None
        for _page in range(3):
            args = {"limit": 10}
            if cursor is not None:
                args["before"] = cursor
            text = result_text(call_tool(service, "list_emails", args))
            uids = [int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE)]
            seen.extend(uids)
            self.assertTrue(all(u == int(u) for u in uids))
            match = re.search(r"next_before=(\S+)", text)
            self.assertIsNotNone(match)
            cursor = None if match.group(1) == "none" else int(match.group(1))
        self.assertEqual(seen, list(range(25, 0, -1)))
        self.assertEqual(len(seen), len(set(seen)))
        self.assertIsNone(cursor)

    def test_list_limit_over_max_rejected(self):
        imap_state, imap_server = self.start_imap(make_messages(2))
        service = self.build_service(imap_server)
        result = call_tool(service, "list_emails", {"limit": 51})
        self.assertTrue(is_error(result))
        self.assertIn("50", result_text(result))
        self.assertEqual(imap_state.connections, 0)

    def test_list_invalid_limit_rejected(self):
        service = self.build_service(imap_connector=lambda host, port: self.fail("should not connect"))
        for bad in (0, -3, "abc", True):
            result = call_tool(service, "list_emails", {"limit": bad})
            self.assertTrue(is_error(result), f"limit={bad!r} 应被拒")
            self.assertNotIn("structuredContent", result)

    def test_list_unread_only(self):
        messages = make_messages(4)
        messages[0].flags.add("\\Seen")
        messages[2].flags.add("\\Seen")
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "list_emails", {"unread_only": True}))
        uids = [int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE)]
        self.assertEqual(sorted(uids), [2, 4])

    def test_list_attachment_flag(self):
        messages = [
            FakeMessage(uid=1, subject="Plain", sender="a@example.test", body_text="hi"),
            FakeMessage(uid=2, subject="With file", sender="b@example.test", body_text="hi",
                        attachments=[("report.pdf", b"PDFDATA")]),
        ]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "list_emails", {}))
        self.assertRegex(text, r"uid=1 \| unread=yes \| attach=no")
        self.assertRegex(text, r"uid=2 \| unread=yes \| attach=yes")

    def test_list_cache_within_60_seconds(self):
        clock_state = {"value": 100.0}
        clock = lambda: clock_state["value"]
        imap_state, imap_server = self.start_imap(make_messages(3))
        service = self.build_service(imap_server, clock=clock)
        first = result_text(call_tool(service, "list_emails", {}))
        self.assertIn("cached=false", first)
        connections_after_first = imap_state.connections
        search_after_first = imap_state.search_count
        clock_state["value"] = 150.0  # 60 秒内
        second = result_text(call_tool(service, "list_emails", {}))
        self.assertIn("cached=true", second)
        self.assertEqual(imap_state.connections, connections_after_first)
        self.assertEqual(imap_state.search_count, search_after_first)
        self.assertEqual(first.replace("cached=false", "cached=X"), second.replace("cached=true", "cached=X"))
        clock_state["value"] = 161.0  # 超过 60 秒
        third = result_text(call_tool(service, "list_emails", {}))
        self.assertIn("cached=false", third)
        self.assertEqual(imap_state.connections, connections_after_first + 1)

    def test_list_folder_argument_forwarded(self):
        imap_state, imap_server = self.start_imap(make_messages(1))
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "list_emails", {"folder": "Work"}))
        self.assertIn("folder=Work", text)
        self.assertIn("Work", imap_state.selected_folders)

    def test_list_login_failure_error_is_scrubbed(self):
        imap_state, imap_server = self.start_imap(make_messages(1), password="other-secret")
        service = self.build_service(imap_server)
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            result = call_tool(service, "list_emails", {})
        self.assertTrue(is_error(result))
        text = result_text(result)
        self.assertIn("登录被拒", text)
        self.assertNotIn(TEST_AUTH, text)
        self.assertNotIn(TEST_ADDRESS, text)
        self.assertNotIn("AUTHENTICATIONFAILED", text)
        combined = text + buf.getvalue()
        self.assertNotIn(TEST_AUTH, combined)
        self.assertNotIn(TEST_ADDRESS, combined)

    def test_list_connect_failure_error_is_actionable(self):
        def broken_connector(host, port):
            raise OSError("connection refused")
        service = self.build_service(imap_connector=broken_connector)
        result = call_tool(service, "list_emails", {})
        self.assertTrue(is_error(result))
        self.assertIn("无法连接 IMAP 服务器", result_text(result))


class SearchEmailsTests(MailTestCase):
    def _search_messages(self):
        return [
            FakeMessage(uid=1, subject="Quarterly budget", sender="a@example.test", body_text="numbers"),
            FakeMessage(uid=2, subject="Hello", sender="budget@example.test", body_text="greeting"),
            FakeMessage(uid=3, subject="Invoice", sender="c@example.test", body_text="please check the budget sheet"),
            FakeMessage(uid=4, subject="Unrelated", sender="d@example.test", body_text="nothing here"),
        ]

    def test_search_server_mode_hits_subject_from_body(self):
        imap_state, imap_server = self.start_imap(self._search_messages())
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "search_emails", {"query": "budget"}))
        self.assertIn("mode=server", text)
        self.assertIn("cached=false", text)
        uids = sorted(int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE))
        self.assertEqual(uids, [1, 2, 3])
        self.assertEqual(text.count("uid="), 3)

    def test_search_server_mode_chinese_query_literal(self):
        messages = [
            FakeMessage(uid=1, subject="本月账单", sender="bill@example.test", body_text="see attached"),
            FakeMessage(uid=2, subject="Newsletter", sender="news@example.test", body_text="今天有账单提醒"),
            FakeMessage(uid=3, subject="Other", sender="x@example.test", body_text="无关内容"),
        ]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "search_emails", {"query": "账单"}))
        self.assertIn("mode=server", text)
        uids = sorted(int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE))
        self.assertEqual(uids, [1, 2])

    def test_search_local_fallback_when_charset_rejected(self):
        imap_state, imap_server = self.start_imap(self._search_messages(), utf8_supported=False)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "search_emails", {"query": "budget"}))
        self.assertIn("mode=local", text)
        self.assertIn("scanned=4", text)
        uids = sorted(int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE))
        self.assertEqual(uids, [1, 2, 3])
        self.assertNotIn("耗时到上限", text)

    def test_search_local_fallback_caps_at_200_messages(self):
        messages = []
        for uid in range(1, 206):
            subject = "ancient needle" if uid <= 5 else f"filler {uid}"
            messages.append(FakeMessage(uid=uid, subject=subject, sender="s@example.test", body_text="filler"))
        imap_state, imap_server = self.start_imap(messages, utf8_supported=False)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "search_emails", {"query": "needle"}))
        self.assertIn("mode=local", text)
        self.assertIn("scanned=200", text)
        uids = [int(m) for m in re.findall(r"^uid=(\d+)", text, re.MULTILINE)]
        self.assertEqual(uids, [], "uid 1..5 在最近 200 封之外，不应被找到")
        self.assertIn("200", text)
        self.assertIn("扫描上限", text)

    def test_search_local_time_budget_truncates(self):
        counter = {"n": 0}

        def clock():
            counter["n"] += 1
            return counter["n"] * 10.0

        messages = [
            FakeMessage(uid=uid, subject=f"subject {uid}", sender="s@example.test", body_text="no match")
            for uid in range(1, 11)
        ]
        imap_state, imap_server = self.start_imap(messages, utf8_supported=False)
        service = self.build_service(imap_server, clock=clock)
        text = result_text(call_tool(service, "search_emails", {"query": "never-present"}))
        self.assertIn("mode=local", text)
        self.assertIn("耗时到上限", text)
        scanned = int(re.search(r"scanned=(\d+)", text).group(1))
        self.assertLess(scanned, 10)
        self.assertGreater(scanned, 0)

    def test_search_local_matches_only_within_max_chars(self):
        body = ("x" * 100) + "needle"
        messages = [FakeMessage(uid=1, subject="No hit", sender="s@example.test", body_text=body)]
        imap_state, imap_server = self.start_imap(messages, utf8_supported=False)
        service = self.build_service(imap_server)
        short = result_text(call_tool(service, "search_emails", {"query": "needle", "max_chars": 50}))
        self.assertIn("count=0", short)
        long = result_text(call_tool(service, "search_emails", {"query": "needle", "max_chars": 500}))
        self.assertIn("count=1", long)
        self.assertIn("uid=1", long)

    def test_search_cache_within_60_seconds(self):
        clock_state = {"value": 10.0}
        clock = lambda: clock_state["value"]
        imap_state, imap_server = self.start_imap(self._search_messages())
        service = self.build_service(imap_server, clock=clock)
        first = result_text(call_tool(service, "search_emails", {"query": "budget"}))
        self.assertIn("cached=false", first)
        connections = imap_state.connections
        clock_state["value"] = 30.0
        second = result_text(call_tool(service, "search_emails", {"query": "budget"}))
        self.assertIn("cached=true", second)
        self.assertEqual(imap_state.connections, connections)
        clock_state["value"] = 200.0
        third = result_text(call_tool(service, "search_emails", {"query": "budget"}))
        self.assertIn("cached=false", third)
        self.assertEqual(imap_state.connections, connections + 1)

    def test_search_requires_query(self):
        service = self.build_service()
        result = call_tool(service, "search_emails", {})
        self.assertTrue(is_error(result))
        self.assertIn("query", result_text(result))

    def test_search_limit_over_max_rejected(self):
        imap_state, imap_server = self.start_imap(self._search_messages())
        service = self.build_service(imap_server)
        result = call_tool(service, "search_emails", {"query": "budget", "limit": 99})
        self.assertTrue(is_error(result))
        self.assertIn("50", result_text(result))
        self.assertEqual(imap_state.connections, 0)


class ReadEmailTests(MailTestCase):
    def test_read_email_headers_and_plain_text(self):
        messages = [FakeMessage(
            uid=7, subject="Weekly report", sender="boss@example.test", to=TEST_ADDRESS,
            cc="team@example.test", body_text="Line one\nLine two",
        )]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        result = call_tool(service, "read_email", {"uid": 7})
        self.assertFalse(is_error(result))
        self.assertNotIn("structuredContent", result)
        self.assertNotIn("pending_user_action", result_text(result))
        text = result_text(result)
        self.assertIn("uid=7", text)
        self.assertIn("from=boss@example.test", text)
        self.assertIn(f"to={TEST_ADDRESS}", text)
        self.assertIn("cc=team@example.test", text)
        self.assertIn("subject=Weekly report", text)
        self.assertIn("date=Fri, 18 Dec 2026 09:00:00 +0800", text)
        self.assertIn("attachments: none", text)
        self.assertIn("body:\nLine one\nLine two", text)

    def test_read_email_attachments_name_and_size_only_no_download(self):
        marker = "SECRET-ATTACHMENT-CONTENT-DO-NOT-DOWNLOAD"
        payload = (marker * 10).encode("utf-8")
        messages = [FakeMessage(
            uid=9, subject="With attachment", sender="files@example.test",
            body_text="See attachment.", attachments=[("report.pdf", payload)],
        )]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "read_email", {"uid": 9}))
        self.assertIn("attachments:", text)
        # BODYSTRUCTURE 给出的是传输编码后的字节数（base64 约 4/3），只要求列出文件名与大小
        self.assertRegex(text, r"- report\.pdf \(\d+ bytes\)")
        self.assertNotIn(marker, text)
        self.assertNotIn(base64.b64encode(payload).decode("ascii")[:20], text)
        # 只取正文部件（路径 1）与元数据，不 FETCH 附件部件（路径 2）
        self.assertFalse(
            any("BODY.PEEK[2]" in cmd for cmd in imap_state.body_fetch_commands),
            f"不应下载附件部件: {imap_state.body_fetch_commands}",
        )
        self.assertIn("See attachment.", text)

    def test_read_email_max_chars_truncation(self):
        messages = [FakeMessage(uid=3, subject="Long", sender="x@example.test", body_text="A" * 100)]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "read_email", {"uid": 3, "max_chars": 20}))
        self.assertIn("A" * 20, text)
        self.assertNotIn("A" * 21, text)
        self.assertIn("正文已截断", text)
        self.assertIn("共 100 字符", text)

    def test_read_email_html_only_becomes_plain_text(self):
        messages = [FakeMessage(
            uid=4, subject="HTML", sender="x@example.test",
            body_html="<html><body><p>Hello <b>World</b></p><script>bad()</script></body></html>",
        )]
        imap_state, imap_server = self.start_imap(messages)
        service = self.build_service(imap_server)
        text = result_text(call_tool(service, "read_email", {"uid": 4}))
        self.assertIn("Hello World", text)
        self.assertNotIn("<b>", text)
        self.assertNotIn("bad()", text)

    def test_read_email_missing_uid(self):
        imap_state, imap_server = self.start_imap(make_messages(1))
        service = self.build_service(imap_server)
        result = call_tool(service, "read_email", {"uid": 999})
        self.assertTrue(is_error(result))
        self.assertIn("未找到", result_text(result))

    def test_read_email_invalid_uid(self):
        service = self.build_service()
        for bad in ({"uid": 0}, {"uid": -1}, {"uid": "x"}, {}):
            result = call_tool(service, "read_email", bad)
            self.assertTrue(is_error(result), f"uid args={bad!r} 应被拒")


class CheckNewEmailsTests(MailTestCase):
    def test_check_new_emails_first_baseline(self):
        """首次基线：since_uid 为空或 0 时返回全部 uid 与当前最大 uid、uidvalidity。"""
        imap_state, imap_server = self.start_imap(make_messages(5), uidvalidity=7)
        service = self.build_service(imap_server)
        for args in ({}, {"since_uid": None}, {"since_uid": 0}, {"since_uid": ""}):
            result = call_tool(service, "check_new_emails", args)
            self.assertFalse(is_error(result), f"args={args!r} 应作为首次基线成功")
            self.assertNotIn("structuredContent", result)
            payload = json.loads(result_text(result))
            self.assertEqual(set(payload), {"uids", "max_uid", "uidvalidity"})
            self.assertEqual(payload["uids"], [1, 2, 3, 4, 5])
            self.assertEqual(payload["max_uid"], 5)
            self.assertEqual(payload["uidvalidity"], 7)
            self.assertIsInstance(payload["uidvalidity"], int)
            self.assertFalse(
                any("BODY.PEEK" in cmd for cmd in imap_state.body_fetch_commands),
                f"check_new_emails 不应下载正文: {imap_state.body_fetch_commands}",
            )
        # 每次只做一次 UID SEARCH ALL，不取头部/正文
        self.assertEqual(imap_state.search_count, 4)

    def test_check_new_emails_has_new(self):
        imap_state, imap_server = self.start_imap(make_messages(25), uidvalidity=3)
        service = self.build_service(imap_server)
        result = call_tool(service, "check_new_emails", {"since_uid": 10})
        self.assertFalse(is_error(result))
        payload = json.loads(result_text(result))
        self.assertEqual(set(payload), {"uids", "max_uid", "uidvalidity"})
        self.assertEqual(payload["uids"], list(range(11, 26)))
        self.assertEqual(payload["max_uid"], 25)
        self.assertEqual(payload["uidvalidity"], 3)
        self.assertFalse(any("BODY.PEEK" in cmd for cmd in imap_state.body_fetch_commands))
        self.assertEqual(imap_state.search_count, 1)

    def test_check_new_emails_no_new_and_empty_mailbox(self):
        imap_state, imap_server = self.start_imap(make_messages(3), uidvalidity=9)
        service = self.build_service(imap_server)
        payload = json.loads(result_text(call_tool(service, "check_new_emails", {"since_uid": 3})))
        self.assertEqual(payload, {"uids": [], "max_uid": 3, "uidvalidity": 9})

        empty_state, empty_server = self.start_imap([], uidvalidity=11)
        empty_service = self.build_service(empty_server)
        payload = json.loads(result_text(call_tool(empty_service, "check_new_emails", {"since_uid": 0})))
        self.assertEqual(payload, {"uids": [], "max_uid": 0, "uidvalidity": 11})

    def test_check_new_emails_uidvalidity_change_is_reported(self):
        state, server = self.start_imap(make_messages(2), uidvalidity=1)
        service = self.build_service(server)
        first = json.loads(result_text(call_tool(service, "check_new_emails", {"since_uid": 0})))
        self.assertEqual(first["uidvalidity"], 1)
        state.uidvalidity = 42  # 服务器重新编号
        second = json.loads(result_text(call_tool(service, "check_new_emails", {"since_uid": 2})))
        self.assertEqual(second["uidvalidity"], 42)
        self.assertEqual(set(second), {"uids", "max_uid", "uidvalidity"})

    def test_check_new_emails_invalid_since_uid_rejected(self):
        service = self.build_service()
        for bad in ({"since_uid": -1}, {"since_uid": "x"}):
            result = call_tool(service, "check_new_emails", bad)
            self.assertTrue(is_error(result), f"since_uid args={bad!r} 应被拒")


# ════════════════════════ E2 · 发信确认卡 ════════════════════════════


class SendEmailCardTests(MailTestCase):
    def setUp(self):
        super().setUp()
        self.imap_state, self.imap_server = self.start_imap(make_messages(2))
        self.smtp_state, self.smtp_server = self.start_smtp()

    def service(self, **kwargs):
        return self.build_service(self.imap_server, self.smtp_server, **kwargs)

    def test_send_email_returns_structured_confirm_card(self):
        self.write_attachment("report.pdf", b"PDFDATA")
        service = self.service()
        result = call_tool(service, "send_email", {
            "to": ["bob@example.test"],
            "cc": ["carol@example.test"],
            "subject": "Hello",
            "body": "Body text",
            "attachments": ["report.pdf"],
        })
        self.assertFalse(is_error(result))
        self.assertIn("structuredContent", result)
        card = result["structuredContent"]
        self.assertEqual(card["protocolVersion"], "1.0")
        self.assertEqual(card["status"], "pending_user_action")
        self.assertEqual(card["cardType"], "structured_confirm")
        self.assertRegex(card["cardId"], r"^email-[0-9a-f]{8}$")
        self.assertEqual(card["revision"], 1)
        self.assertEqual(card["timeoutSec"], 600)
        self.assertEqual(card["title"], "确认发送邮件")
        fields = {field["key"]: field for field in card["fields"]}
        self.assertEqual(set(fields), {"to", "cc", "subject", "body", "attachments"})
        self.assertEqual(fields["to"]["type"], "email_list")
        self.assertTrue(fields["to"]["required"])
        self.assertEqual(fields["to"]["maxItems"], 20)
        self.assertEqual(fields["to"]["value"], ["bob@example.test"])
        self.assertEqual(fields["cc"]["type"], "email_list")
        self.assertFalse(fields["cc"]["required"])
        self.assertEqual(fields["cc"]["maxItems"], 20)
        self.assertEqual(fields["subject"]["type"], "text")
        self.assertEqual(fields["subject"]["maxLength"], 200)
        self.assertEqual(fields["body"]["type"], "textarea")
        self.assertEqual(fields["body"]["maxLength"], 16384)
        self.assertEqual(fields["attachments"]["type"], "text")
        self.assertIn("report.pdf (7 bytes)", fields["attachments"]["value"])
        self.assertEqual(len(card["actions"]), 2)
        self.assertEqual(card["actions"][0]["id"], "confirm")
        self.assertEqual(card["actions"][1]["id"], "cancel")
        # 出卡阶段不连 SMTP；卡里不出现授权码
        self.assertEqual(self.smtp_state.connections, 0)
        self.assertNotIn(TEST_AUTH, json.dumps(card, ensure_ascii=False))
        self.assertIn(card["cardId"], result_text(result))

    def test_send_email_timeout_injectable_via_config_and_env(self):
        service = self.service(card_timeout=2)
        result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        self.assertEqual(result["structuredContent"]["timeoutSec"], 2)

        env = {
            "EMAIL_ADDRESS": "user@qq.com",
            "EMAIL_AUTH_CODE": "fake-code",
            "EMAIL_CARD_TIMEOUT_SEC": "2",
            "PLUGIN_DATA": str(self.attach_dir),
        }
        config = srv.EmailConfig.from_env(env)
        self.assertEqual(config.card_timeout_sec, 2)
        self.assertEqual(config.imap_host, "imap.qq.com")
        self.assertEqual(config.imap_port, 993)
        self.assertEqual(config.smtp_host, "smtp.qq.com")
        self.assertEqual(config.smtp_port, 465)
        self.assertTrue(config.smtp_implicit_tls)
        env["EMAIL_CARD_TIMEOUT_SEC"] = "not-a-number"
        self.assertEqual(srv.EmailConfig.from_env(env).card_timeout_sec, 600)
        env.pop("EMAIL_CARD_TIMEOUT_SEC")
        self.assertEqual(srv.EmailConfig.from_env(env).card_timeout_sec, 600)

    def test_send_email_missing_required_fields_rejected_before_card(self):
        service = self.service()
        cases = [
            {"subject": "S", "body": "B"},
            {"to": ["bob@example.test"], "body": "B"},
            {"to": ["bob@example.test"], "subject": "S"},
            {"to": [], "subject": "S", "body": "B"},
            {"to": ["not-an-email"], "subject": "S", "body": "B"},
        ]
        for args in cases:
            result = call_tool(service, "send_email", args)
            self.assertTrue(is_error(result), f"args={args!r} 应在出卡前被拒")
            self.assertNotIn("structuredContent", result)
        self.assertEqual(self.smtp_state.connections, 0)
        self.assertEqual(len(service._pending_cards), 0)

    def test_send_email_recipient_count_limit(self):
        service = self.service()
        too_many = [f"user{i}@example.test" for i in range(21)]
        for args in (
            {"to": too_many, "subject": "S", "body": "B"},
            {"to": ["bob@example.test"], "cc": too_many, "subject": "S", "body": "B"},
        ):
            result = call_tool(service, "send_email", args)
            self.assertTrue(is_error(result))
            self.assertIn("20", result_text(result))
            self.assertNotIn("structuredContent", result)
        # 正好 20 项可以通过
        ok = call_tool(service, "send_email", {"to": too_many[:20], "subject": "S", "body": "B"})
        self.assertIn("structuredContent", ok)

    def test_send_email_subject_and_body_limits(self):
        service = self.service()
        over_subject = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "s" * 201, "body": "B",
        })
        self.assertTrue(is_error(over_subject))
        self.assertNotIn("structuredContent", over_subject)
        over_body = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "b" * 16385,
        })
        self.assertTrue(is_error(over_body))
        self.assertNotIn("structuredContent", over_body)
        boundary = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "s" * 200, "body": "b" * 16384,
        })
        self.assertIn("structuredContent", boundary)

    def test_send_email_attachment_limits_and_path_guards(self):
        service = self.service()
        too_big = self.attach_dir / "big.bin"
        with open(too_big, "wb") as fh:
            fh.truncate(srv.MAX_ATTACHMENT_BYTES + 1)
        result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B", "attachments": ["big.bin"],
        })
        self.assertTrue(is_error(result))
        self.assertIn("5 MB", result_text(result))
        self.assertNotIn("structuredContent", result)

        for name in ("chunk1.bin", "chunk2.bin", "chunk3.bin"):
            with open(self.attach_dir / name, "wb") as fh:
                fh.truncate(4 * 1024 * 1024)
        result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
            "attachments": ["chunk1.bin", "chunk2.bin", "chunk3.bin"],
        })
        self.assertTrue(is_error(result))
        self.assertIn("10 MB", result_text(result))

        outside = Path(self._tmpdir.name) / "outside.txt"
        outside.write_text("x", encoding="utf-8")
        for rel in ("../outside.txt", str(outside), "/etc/passwd", "missing.txt"):
            result = call_tool(service, "send_email", {
                "to": ["bob@example.test"], "subject": "S", "body": "B", "attachments": [rel],
            })
            self.assertTrue(is_error(result), f"attachments={rel!r} 应被拒")
            self.assertNotIn("structuredContent", result)
        self.assertEqual(self.smtp_state.connections, 0)

    def test_confirm_sends_once_with_authoritative_diff(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "Original subject", "body": "Original body",
        })
        self.assertEqual(self.smtp_state.connections, 0)
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, {
            "subject": "Edited subject",
            "body": "Edited body",
            "cc": ["carol@example.test"],
        }))
        result = resp["result"]
        self.assertFalse(is_error(result))
        text = result_text(result)
        self.assertIn("messageId=", text)
        self.assertIn("邮件已发送", text)
        self.assertEqual(len(self.smtp_state.messages), 1)
        sent = self.smtp_state.messages[0]
        self.assertEqual(sent["from"], TEST_ADDRESS)
        self.assertEqual(sorted(sent["to"]), ["bob@example.test", "carol@example.test"])
        parsed = email.message_from_bytes(sent["data"], policy=email.policy.default)
        self.assertEqual(parsed["Subject"], "Edited subject")
        self.assertEqual(parsed["Cc"], "carol@example.test")
        self.assertIn("Edited body", parsed.get_content())
        self.assertNotIn("Original subject", sent["data"].decode("utf-8", "replace"))

    def test_confirm_includes_attachment_content(self):
        payload = b"attachment-payload-bytes"
        self.write_attachment("report.pdf", payload)
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "With file", "body": "Body",
            "attachments": ["report.pdf"],
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        self.assertFalse(is_error(resp["result"]))
        self.assertEqual(len(self.smtp_state.messages), 1)
        parsed = email.message_from_bytes(self.smtp_state.messages[0]["data"], policy=email.policy.default)
        attachments = list(parsed.iter_attachments())
        self.assertEqual(len(attachments), 1)
        self.assertEqual(attachments[0].get_filename(), "report.pdf")
        self.assertEqual(attachments[0].get_content(), payload)

    def test_confirm_can_remove_attachments_via_final_values(self):
        self.write_attachment("report.pdf", b"data")
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B", "attachments": ["report.pdf"],
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, {"attachments": ""}))
        self.assertFalse(is_error(resp["result"]))
        parsed = email.message_from_bytes(self.smtp_state.messages[0]["data"], policy=email.policy.default)
        self.assertEqual(len(list(parsed.iter_attachments())), 0)

    def test_cancel_does_not_send_and_closes_card(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, decision="cancel"))
        result = resp["result"]
        self.assertFalse(is_error(result))
        self.assertIn("未发送", result_text(result))
        self.assertEqual(self.smtp_state.connections, 0)
        self.assertEqual(len(self.smtp_state.messages), 0)
        # 卡片已关闭后即使再收到 confirm 也不发信
        late = rpc(service, "mcp/card_action", confirm_payload(card_result, decision="confirm"))
        self.assertTrue(is_error(late["result"]))
        self.assertIn("未发送", result_text(late["result"]))
        self.assertEqual(self.smtp_state.connections, 0)

    def test_timeout_does_not_send(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, decision="timeout"))
        result = resp["result"]
        self.assertTrue(is_error(result))
        self.assertIn("超时", result_text(result))
        self.assertIn("未发送", result_text(result))
        self.assertEqual(self.smtp_state.connections, 0)
        self.assertEqual(len(self.smtp_state.messages), 0)

    def test_duplicate_confirm_does_not_resend(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        first = rpc(service, "mcp/card_action", confirm_payload(card_result))
        self.assertFalse(is_error(first["result"]))
        second = rpc(service, "mcp/card_action", confirm_payload(card_result))
        self.assertIn("已发送过", result_text(second["result"]))
        self.assertEqual(len(self.smtp_state.messages), 1)
        self.assertEqual(self.smtp_state.connections, 1)

    def test_confirm_unknown_card_no_send(self):
        service = self.service()
        resp = rpc(service, "mcp/card_action", {
            "protocolVersion": "1.0", "cardId": "email-deadbeef", "toolName": "send_email",
            "decision": "confirm", "finalValues": {},
            "diff": {"changedCount": 0, "fields": {}}, "originalArguments": {},
        })
        self.assertTrue(is_error(resp["result"]))
        self.assertIn("未发送", result_text(resp["result"]))
        self.assertEqual(self.smtp_state.connections, 0)

    def test_confirm_invalid_final_values_no_send(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, {"to": ["invalid"]}))
        self.assertTrue(is_error(resp["result"]))
        self.assertIn("未发送", result_text(resp["result"]))
        self.assertEqual(self.smtp_state.connections, 0)

    def test_unknown_decision_returns_32602(self):
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result, decision="maybe"))
        self.assertEqual(resp["error"]["code"], -32602)

    def test_smtp_auth_failure_reports_clear_error_without_retry(self):
        self.smtp_state.fail_auth = True
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        result = resp["result"]
        self.assertTrue(is_error(result))
        text = result_text(result)
        self.assertIn("发信失败", text)
        self.assertIn("未自动重试", text)
        self.assertEqual(self.smtp_state.connections, 1, "SMTP 失败不得自动重试")
        self.assertEqual(len(self.smtp_state.messages), 0)
        combined = text + buf.getvalue()
        self.assertNotIn(TEST_AUTH, combined)
        self.assertNotIn(TEST_ADDRESS, combined)
        self.assertNotIn("bob@example.test", combined)

    def test_smtp_recipient_refused_reports_clear_error_without_retry(self):
        self.smtp_state.fail_recipients = True
        service = self.service()
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        result = resp["result"]
        self.assertTrue(is_error(result))
        text = result_text(result)
        self.assertIn("收件人被拒收", text)
        self.assertIn("未自动重试", text)
        self.assertEqual(self.smtp_state.connections, 1)
        self.assertEqual(len(self.smtp_state.messages), 0)
        self.assertNotIn("bob@example.test", text, "服务器回执里的地址不得透出")

    def test_smtp_connect_failure_no_retry(self):
        attempts = {"n": 0}

        def broken_smtp(host, port, implicit_tls):
            attempts["n"] += 1
            raise OSError("connect refused")

        service = self.build_service(self.imap_server, self.smtp_server, smtp_connector=broken_smtp)
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        result = resp["result"]
        self.assertTrue(is_error(result))
        self.assertIn("无法连接 SMTP", result_text(result))
        self.assertIn("未自动重试", result_text(result))
        self.assertEqual(attempts["n"], 1, "连接失败不得重试")

    def test_smtp_starttls_branch_uses_verifying_context(self):
        captured = {}

        class FakeSmtp:
            def ehlo(self):
                captured["ehlo"] = captured.get("ehlo", 0) + 1

            def starttls(self, context=None):
                captured["starttls_context"] = context

            def login(self, user, password):
                captured["login"] = (user, password)

            def send_message(self, msg, from_addr=None, to_addrs=None):
                captured["msg"] = msg
                captured["to_addrs"] = to_addrs

            def quit(self):
                pass

        service = self.build_service(
            self.imap_server, self.smtp_server,
            smtp_implicit_tls=False,
            smtp_connector=lambda host, port, implicit: FakeSmtp(),
        )
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        self.assertFalse(is_error(resp["result"]))
        ctx = captured.get("starttls_context")
        self.assertIsInstance(ctx, ssl.SSLContext)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(ctx.check_hostname)
        self.assertGreaterEqual(captured.get("ehlo", 0), 2)
        self.assertEqual(captured["to_addrs"], ["bob@example.test"])


# ════════════════════════ E3 · 凭据、传输与边界 ═══════════════════════


class CredentialAndTransportTests(MailTestCase):
    def test_missing_env_fail_closed_subprocess(self):
        script = str(PACKAGE_DIR / "email_mcp_server.py")
        base_env = dict(os.environ)
        base_env.pop("EMAIL_ADDRESS", None)
        base_env.pop("EMAIL_AUTH_CODE", None)

        env = dict(base_env)
        env["EMAIL_ADDRESS"] = "alice@example.test"
        proc = subprocess.run(
            [sys.executable, script], input="", capture_output=True, text=True, timeout=20, env=env
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("EMAIL_AUTH_CODE", proc.stderr)
        self.assertEqual(proc.stdout, "")
        self.assertNotIn("alice@example.test", proc.stderr)

        proc2 = subprocess.run(
            [sys.executable, script], input="", capture_output=True, text=True, timeout=20, env=base_env
        )
        self.assertEqual(proc2.returncode, 2)
        self.assertIn("EMAIL_ADDRESS", proc2.stderr)
        self.assertIn("EMAIL_AUTH_CODE", proc2.stderr)

    def test_from_env_defaults_and_presets(self):
        env = {
            "EMAIL_ADDRESS": "user@outlook.com",
            "EMAIL_AUTH_CODE": "fake-code",
            "EMAIL_ATTACH_DIR": str(self.attach_dir),
        }
        config = srv.EmailConfig.from_env(env)
        self.assertEqual(config.imap_host, "outlook.office365.com")
        self.assertEqual(config.smtp_host, "smtp.office365.com")
        self.assertEqual(config.smtp_port, 587)
        self.assertFalse(config.smtp_implicit_tls)
        self.assertEqual(config.card_timeout_sec, 600)
        self.assertEqual(config.attach_dir, str(self.attach_dir))

        env2 = {
            "EMAIL_ADDRESS": "user@unknown-provider.test",
            "EMAIL_AUTH_CODE": "fake-code",
            "PLUGIN_DATA": str(Path(self._tmpdir.name)),
            "EMAIL_CARD_TIMEOUT_SEC": "999999",
        }
        config2 = srv.EmailConfig.from_env(env2)
        # 未知域不再回落猜测的 imap.<域> / smtp.<域>，留空等显式覆盖或可操作错误
        self.assertEqual(config2.imap_host, "")
        self.assertEqual(config2.smtp_host, "")
        self.assertFalse(config2.imap_configured())
        self.assertFalse(config2.smtp_configured())
        self.assertEqual(config2.card_timeout_sec, 604800)
        self.assertEqual(config2.attach_dir, os.path.join(str(Path(self._tmpdir.name)), "attachments"))

        with self.assertRaises(srv.ConfigError):
            srv.EmailConfig.from_env({"EMAIL_ADDRESS": "user@qq.com"})
        with self.assertRaises(srv.ConfigError):
            srv.EmailConfig.from_env({"EMAIL_AUTH_CODE": "fake"})

    def _cfg(self, address, **extra):
        env = {
            "EMAIL_ADDRESS": address,
            "EMAIL_AUTH_CODE": "fake-code",
            "EMAIL_ATTACH_DIR": str(self.attach_dir),
        }
        env.update(extra)
        return srv.EmailConfig.from_env(env)

    def test_ustc_presets_and_mail_prefix_fallback(self):
        # 两条中科大预设：IMAP 与 SMTP 都是 smtp.ustc.edu.cn（smtp.ustc.edu.cn:993 / :465 隐式 TLS）
        for domain in ("ustc.edu.cn", "mail.ustc.edu.cn"):
            self.assertIn(domain, srv.MAILBOX_PRESETS)
            preset = srv.MAILBOX_PRESETS[domain]
            self.assertEqual(preset[0], "中科大邮箱")
            self.assertEqual(preset[1], "smtp.ustc.edu.cn")
            self.assertEqual(preset[2], 993)
            self.assertEqual(preset[3], "smtp.ustc.edu.cn")
            self.assertEqual(preset[4], 465)
            self.assertTrue(preset[5])
            self.assertNotIn("imap.ustc.edu.cn", preset[1])
        # 完整域命中与 mail./stu./student./email./webmail. 前缀域回落基域都命中
        for address in (
            "user@ustc.edu.cn", "user@mail.ustc.edu.cn", "user@stu.ustc.edu.cn",
            "user@student.ustc.edu.cn", "user@email.ustc.edu.cn", "user@webmail.ustc.edu.cn",
        ):
            config = self._cfg(address)
            self.assertEqual(config.imap_host, "smtp.ustc.edu.cn", address)
            self.assertEqual(config.imap_port, 993, address)
            self.assertTrue(config.imap_implicit_tls, address)
            self.assertEqual(config.smtp_host, "smtp.ustc.edu.cn", address)
            self.assertEqual(config.smtp_port, 465, address)
            self.assertTrue(config.smtp_implicit_tls, address)
        # 其它服务商的 mail. / webmail. 前缀域同样回落基域
        qq = self._cfg("user@mail.qq.com")
        self.assertEqual(
            (qq.imap_host, qq.imap_port, qq.smtp_host, qq.smtp_port),
            ("imap.qq.com", 993, "smtp.qq.com", 465),
        )
        gmail = self._cfg("user@webmail.gmail.com")
        self.assertEqual((gmail.imap_host, gmail.smtp_host), ("imap.gmail.com", "smtp.gmail.com"))
        self.assertEqual(srv.resolve_mailbox_preset("mail.ustc.edu.cn")[1], "smtp.ustc.edu.cn")
        self.assertIsNone(srv.resolve_mailbox_preset("unknown-provider.test"))
        self.assertIsNone(srv.resolve_mailbox_preset("mail.unknown-provider.test"))

    def test_overrides_take_precedence_for_preset_and_unknown_domain(self):
        # 覆盖优先于预设
        config = self._cfg(
            "user@qq.com",
            EMAIL_IMAP_HOST="imap.override.test", EMAIL_IMAP_PORT="1993",
            EMAIL_SMTP_HOST="smtp.override.test", EMAIL_SMTP_PORT="587",
        )
        self.assertEqual((config.imap_host, config.imap_port), ("imap.override.test", 1993))
        self.assertEqual((config.smtp_host, config.smtp_port), ("smtp.override.test", 587))
        self.assertTrue(config.imap_implicit_tls)
        self.assertFalse(config.smtp_implicit_tls)  # 587 → STARTTLS
        # 未知域 + 显式覆盖全量参数（含 TLS 方式）即可用
        config2 = self._cfg(
            "user@unknown-provider.test",
            EMAIL_IMAP_HOST="mail.unknown.test", EMAIL_IMAP_PORT="993", EMAIL_IMAP_IMPLICIT_TLS="false",
            EMAIL_SMTP_HOST="send.unknown.test", EMAIL_SMTP_PORT="465", EMAIL_SMTP_IMPLICIT_TLS="0",
        )
        self.assertEqual((config2.imap_host, config2.imap_port), ("mail.unknown.test", 993))
        self.assertEqual((config2.smtp_host, config2.smtp_port), ("send.unknown.test", 465))
        self.assertFalse(config2.imap_implicit_tls)
        self.assertFalse(config2.smtp_implicit_tls)
        # 143 → IMAP STARTTLS（未显式给 TLS 开关时）
        config3 = self._cfg(
            "user@unknown-provider.test",
            EMAIL_IMAP_HOST="mail.unknown.test", EMAIL_IMAP_PORT="143",
        )
        self.assertFalse(config3.imap_implicit_tls)
        self.assertTrue(config3.imap_configured())
        self.assertFalse(config3.smtp_configured())  # 只覆盖了 IMAP 半边

    def test_unknown_domain_without_preset_or_override_is_actionable_error(self):
        config = self._cfg("user@unknown-provider.test")
        attempts = []

        def imap_connector(host, port):
            attempts.append("imap")
            return self.fail("unknown domain should not attempt IMAP connect")

        def smtp_connector(host, port, implicit_tls):
            attempts.append("smtp")
            return self.fail("unknown domain should not attempt SMTP connect")

        service = srv.EmailService(config, imap_connector=imap_connector, smtp_connector=smtp_connector)
        cases = (
            ("list_emails", {}),
            ("search_emails", {"query": "hello"}),
            ("read_email", {"uid": 1}),
            ("check_new_emails", {"since_uid": 0}),
            ("send_email", {"to": ["bob@example.test"], "subject": "S", "body": "B"}),
        )
        for tool_name, args in cases:
            result = call_tool(service, tool_name, args)
            self.assertTrue(is_error(result), f"{tool_name} 应返回可操作错误")
            text = result_text(result)
            self.assertIn("该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器", text, tool_name)
            self.assertIn("EMAIL_IMAP_HOST", text, tool_name)
            self.assertNotIn("unknown-provider.test", text, f"{tool_name} 不应透出域或原始异常")
            self.assertNotIn("Traceback", text)
        self.assertEqual(attempts, [])
        # 已出卡后的确认阶段同样守住（直接调用底层发送）
        with self.assertRaises(srv.EmailToolError) as ctx:
            service._smtp_send({
                "to": ["bob@example.test"], "cc": [], "subject": "S", "body": "B", "attachments": [],
            })
        self.assertIn("该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器", ctx.exception.message)

    def test_default_imap_connector_uses_tls_with_verification(self):
        captured = {}

        def fake_ssl(host, port, ssl_context=None, timeout=None):
            captured["host"] = host
            captured["port"] = port
            captured["ssl_context"] = ssl_context
            captured["timeout"] = timeout
            return "imap-sentinel"

        original = imaplib.IMAP4_SSL
        imaplib.IMAP4_SSL = fake_ssl
        try:
            result = srv.default_imap_connector("imap.example.test", 993)
        finally:
            imaplib.IMAP4_SSL = original
        self.assertEqual(result, "imap-sentinel")
        self.assertEqual(captured["port"], 993)
        ctx = captured["ssl_context"]
        self.assertIsInstance(ctx, ssl.SSLContext)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(ctx.check_hostname)

    def test_default_imap_connector_starttls_uses_verifying_context(self):
        captured = {}

        class FakePlainImap:
            def __init__(self, host, port, timeout=None):
                captured["init"] = (host, port, timeout)

            def starttls(self, ssl_context=None):
                captured["ctx"] = ssl_context

        original = imaplib.IMAP4
        imaplib.IMAP4 = FakePlainImap
        try:
            result = srv.default_imap_connector("imap.example.test", 143, False)
        finally:
            imaplib.IMAP4 = original
        self.assertIsInstance(result, FakePlainImap)
        self.assertEqual(captured["init"][1], 143)
        ctx = captured["ctx"]
        self.assertIsInstance(ctx, ssl.SSLContext)
        self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(ctx.check_hostname)

    def test_default_smtp_connector_implicit_and_starttls(self):
        captured = {}

        class Sentinel:
            pass

        def fake_ssl(host, port, timeout=None, context=None):
            captured["ssl"] = (host, port, context)
            return Sentinel()

        def fake_plain(host, port, timeout=None):
            captured["plain"] = (host, port)
            return Sentinel()

        original_ssl, original_plain = smtplib.SMTP_SSL, smtplib.SMTP
        smtplib.SMTP_SSL = fake_ssl
        smtplib.SMTP = fake_plain
        try:
            srv.default_smtp_connector("smtp.example.test", 465, True)
            self.assertIn("ssl", captured)
            self.assertEqual(captured["ssl"][1], 465)
            self.assertEqual(captured["ssl"][2].verify_mode, ssl.CERT_REQUIRED)
            srv.default_smtp_connector("smtp.example.test", 587, False)
            self.assertIn("plain", captured)
            self.assertEqual(captured["plain"][1], 587)
        finally:
            smtplib.SMTP_SSL, smtplib.SMTP = original_ssl, original_plain

    def test_logs_scrub_credentials_and_full_addresses(self):
        imap_state, imap_server = self.start_imap(make_messages(2))
        smtp_state, smtp_server = self.start_smtp()
        service = self.build_service(imap_server, smtp_server)
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            call_tool(service, "list_emails", {})
            call_tool(service, "read_email", {"uid": 1})
            card_result = call_tool(service, "send_email", {
                "to": ["bob@example.test"], "cc": ["carol@example.test"],
                "subject": "S", "body": "B",
            })
            rpc(service, "mcp/card_action", confirm_payload(card_result))
        logs = buf.getvalue()
        self.assertIn("event=list_emails", logs)
        self.assertTrue(logs.strip(), "应有结构化日志")
        self.assertNotIn(TEST_AUTH, logs)
        self.assertNotIn(TEST_ADDRESS, logs)
        self.assertNotIn("bob@example.test", logs)
        self.assertNotIn("carol@example.test", logs)
        self.assertRegex(logs, r"to=[A-Za-z]\*\*\*@<domain>")
        self.assertRegex(logs, r"cc=[A-Za-z]\*\*\*@<domain>")
        self.assertIn("event=send_email_card", logs)

    def test_tool_outputs_and_card_never_contain_auth_code(self):
        imap_state, imap_server = self.start_imap(make_messages(2))
        smtp_state, smtp_server = self.start_smtp()
        service = self.build_service(imap_server, smtp_server)
        outputs = [
            result_text(call_tool(service, "list_emails", {})),
            result_text(call_tool(service, "read_email", {"uid": 1})),
            result_text(call_tool(service, "check_new_emails", {"since_uid": 0})),
        ]
        card_result = call_tool(service, "send_email", {
            "to": ["bob@example.test"], "subject": "S", "body": "B",
        })
        outputs.append(json.dumps(card_result, ensure_ascii=False))
        resp = rpc(service, "mcp/card_action", confirm_payload(card_result))
        outputs.append(json.dumps(resp, ensure_ascii=False))
        for blob in outputs:
            self.assertNotIn(TEST_AUTH, blob)

    def test_source_has_no_background_timers_polling_or_idle(self):
        source = (PACKAGE_DIR / "email_mcp_server.py").read_text(encoding="utf-8")
        self.assertNotIn("threading", source)
        self.assertNotIn("asyncio", source)
        self.assertNotIn("Timer(", source)
        self.assertNotIn("schedule", source)
        self.assertNotRegex(source, r"\.idle\s*\(")
        self.assertNotRegex(source, r"UID\s+IDLE")
        # 无后台连接的入口：只有工具调用时才会走 _imap()
        self.assertIn("def check_new_emails", source)

    def test_module_constants_match_design(self):
        self.assertEqual(srv.LOCAL_SEARCH_MAX_SCAN, 200)
        self.assertEqual(srv.LOCAL_SEARCH_TIME_BUDGET_SEC, 20.0)
        self.assertEqual(srv.LIST_CACHE_TTL_SEC, 60.0)
        self.assertEqual(srv.LIST_DEFAULT_LIMIT, 20)
        self.assertEqual(srv.LIST_MAX_LIMIT, 50)
        self.assertEqual(srv.DEFAULT_CARD_TIMEOUT_SEC, 600)
        self.assertEqual(srv.MAX_RECIPIENTS, 20)
        self.assertEqual(srv.MAX_SUBJECT_CHARS, 200)
        self.assertEqual(srv.MAX_BODY_CHARS, 16384)
        self.assertEqual(srv.MAX_ATTACHMENT_BYTES, 5 * 1024 * 1024)
        self.assertEqual(srv.MAX_TOTAL_ATTACHMENT_BYTES, 10 * 1024 * 1024)


if __name__ == "__main__":
    unittest.main(verbosity=2)
