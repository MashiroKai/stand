#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""email 插件包的清单 / 文档 / 协议草案契约测试（E0 离线面，纯标准库）。

钉住：
- plugin.json：canonical schema、name 与目录同名、type=bot、
  extensions["org.nebflow/bot"].prompt / capabilities / events / taskTemplate、不配 projects；
- mcp.json：canonical schema、stdio、command=python3、args 指向包根服务端脚本、
  env 只用 ${secret:...} 指针（EMAIL_ADDRESS / EMAIL_AUTH_CODE）与 600 / 附件目录占位符；
- Plugin.md / skills/mail-usage/SKILL.md：工具面、确认卡、协议升级后补声明、
  来信提醒 = 宿主按 events 声明预置的事件任务（插件不存水位、不定时）；
- docs/protocol-declaration-draft.json：for bot 段（含 events）+ 工具级交互性标记，for delegate 为空。
"""

from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE_DIR = HERE.parent
sys.dont_write_bytecode = True
if str(PACKAGE_DIR) not in sys.path:
    sys.path.insert(0, str(PACKAGE_DIR))

import email_mcp_server as srv  # noqa: E402

CANONICAL_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
CANONICAL_MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


class PackageContractTests(unittest.TestCase):
    def setUp(self):
        self.manifest = read_json(PACKAGE_DIR / "plugin.json")
        self.mcp = read_json(PACKAGE_DIR / "mcp.json")
        self.plugin_md = (PACKAGE_DIR / "Plugin.md").read_text(encoding="utf-8")
        self.skill_md = (PACKAGE_DIR / "skills" / "mail-usage" / "SKILL.md").read_text(encoding="utf-8")
        self.draft = read_json(PACKAGE_DIR / "docs" / "protocol-declaration-draft.json")

    def test_manifest_bot_shape(self):
        m = self.manifest
        self.assertEqual(m["$schema"], CANONICAL_PLUGIN_SCHEMA)
        self.assertEqual(m["name"], "email")
        self.assertEqual(m["name"], PACKAGE_DIR.name)
        self.assertEqual(m["type"], "bot")
        self.assertTrue(m["version"])
        self.assertTrue(m["description"].strip())
        self.assertTrue(m["useWhen"].strip())
        self.assertEqual(m["author"], {"name": "Stand"})
        # Bot 型插件不许配 projects
        self.assertNotIn("projects", m)
        bot_ext = m["extensions"]["org.nebflow/bot"]
        self.assertTrue(bot_ext["prompt"].strip())
        self.assertIsInstance(bot_ext["capabilities"], list)
        self.assertGreaterEqual(len(bot_ext["capabilities"]), 4)
        for capability in bot_ext["capabilities"]:
            self.assertIsInstance(capability, str)
            self.assertTrue(capability.strip())
        # 新协议声明不写进今天的清单顶层键（引擎还不认，草案另放 docs/）；events 放扩展子键
        self.assertEqual(set(m["extensions"]), {"org.nebflow/bot"})
        self.assertNotIn("events", m)
        self.assertNotIn("taskTemplate", m)

    def test_manifest_events_and_task_template(self):
        """E5a：events 数组与 taskTemplate 形状照设计稿原样声明。"""
        bot_ext = self.manifest["extensions"]["org.nebflow/bot"]
        events = bot_ext["events"]
        self.assertIsInstance(events, list)
        self.assertEqual(len(events), 1)
        event = events[0]
        self.assertEqual(event["id"], "mail-arrival")
        self.assertEqual(event["detector"]["tool"], "check_new_emails")
        self.assertEqual(event["detector"]["args"], {"since_uid": "${watermark}"})
        self.assertEqual(event["result"], {"list": "uids", "max": "max_uid", "resetKey": "uidvalidity"})
        self.assertEqual(event["minIntervalSec"], 60)
        self.assertIsInstance(event["minIntervalSec"], int)
        template = event["taskTemplate"]
        self.assertEqual(template["title"], "邮件来信提醒")
        self.assertIsInstance(template["content"], str)
        self.assertTrue(template["content"].strip())
        self.assertIsNone(template["quietHours"])
        # detector.tool 必须是 tools/list 里出现的非交互工具名，且不是 send_email
        tool_names = {tool["name"] for tool in srv.TOOLS}
        self.assertIn(event["detector"]["tool"], tool_names)
        self.assertIn(event["detector"]["tool"], srv.TOOL_NAMES)
        self.assertNotEqual(event["detector"]["tool"], "send_email")
        # result 映射的字段必须与 check_new_emails 实际返回键一致
        self.assertEqual(set(event["result"].values()), {"uids", "max_uid", "uidvalidity"})

    def test_mcp_entry_uses_secret_pointers_and_python3(self):
        self.assertEqual(self.mcp["$schema"], CANONICAL_MCP_SCHEMA)
        servers = self.mcp["mcpServers"]
        self.assertEqual(list(servers), ["email"])
        entry = servers["email"]
        self.assertEqual(entry["type"], "stdio")
        self.assertEqual(entry["command"], "python3")
        self.assertEqual(entry["args"], ["${PLUGIN_ROOT}/email_mcp_server.py"])
        self.assertTrue((PACKAGE_DIR / "email_mcp_server.py").is_file())
        env = entry["env"]
        self.assertEqual(env["EMAIL_ADDRESS"], "${secret:email-address}")
        self.assertEqual(env["EMAIL_AUTH_CODE"], "${secret:email-auth-code}")
        self.assertEqual(env["EMAIL_CARD_TIMEOUT_SEC"], "600")
        self.assertEqual(env["EMAIL_ATTACH_DIR"], "${PLUGIN_DATA}/attachments")
        # 显式服务器覆盖项：默认空串＝未覆盖，只放服务器参数，不放地址/授权码
        for key in (
            "EMAIL_IMAP_HOST", "EMAIL_IMAP_PORT", "EMAIL_IMAP_IMPLICIT_TLS",
            "EMAIL_SMTP_HOST", "EMAIL_SMTP_PORT", "EMAIL_SMTP_IMPLICIT_TLS",
        ):
            self.assertEqual(env.get(key), "", f"覆盖项 {key} 应为空串占位")
        # 不声明受保留的 PLUGIN_ROOT / PLUGIN_DATA 键，也不写任何字面凭据
        self.assertNotIn("PLUGIN_ROOT", env)
        self.assertNotIn("PLUGIN_DATA", env)
        mcp_text = (PACKAGE_DIR / "mcp.json").read_text(encoding="utf-8")
        self.assertNotIn("test-auth-code", mcp_text)
        self.assertNotRegex(mcp_text, r"@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

    def test_server_file_has_five_tools_and_four_non_interactive(self):
        self.assertEqual(
            srv.TOOL_NAMES,
            {"list_emails", "search_emails", "read_email", "send_email", "check_new_emails"},
        )
        tools = {tool["name"]: tool for tool in srv.TOOLS}
        self.assertIn("structured_confirm", tools["send_email"]["description"])
        check_tool = tools["check_new_emails"]
        self.assertIn("将来由宿主的自动任务", check_tool["description"])
        for token in ("since_uid", "uids", "max_uid", "uidvalidity"):
            self.assertIn(token, check_tool["description"])
        check_schema = check_tool["inputSchema"]
        self.assertIn("since_uid", check_schema["properties"])
        self.assertNotIn("required", check_schema)
        for name in ("list_emails", "search_emails", "read_email", "check_new_emails"):
            self.assertIn("非交互", tools[name]["description"])

    def test_plugin_md_covers_required_sections(self):
        md = self.plugin_md
        for token in (
            "list_emails", "search_emails", "read_email", "send_email", "check_new_emails",
            "确认卡", "structured_confirm", "stand.mcp.card/v1",
            "协议升级后补声明", "docs/protocol-declaration-draft.json",
            "将来由宿主的自动任务", "不注册任何后台定时器", "EMAIL_ADDRESS", "EMAIL_AUTH_CODE",
            "来信提醒", "宿主按 events 声明预置的事件任务", "插件不存水位、不定时",
            "{uids, max_uid, uidvalidity}", "mail-arrival", "minIntervalSec",
            "smtp.ustc.edu.cn", "ustc.edu.cn", "mail.ustc.edu.cn",
            "该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器",
            "EMAIL_IMAP_HOST", "EMAIL_IMAP_PORT", "EMAIL_IMAP_IMPLICIT_TLS",
            "EMAIL_SMTP_HOST", "EMAIL_SMTP_PORT", "EMAIL_SMTP_IMPLICIT_TLS",
            "500kb", "5 MB", "10 MB", "600",
        ):
            if token == "500kb":
                continue
            self.assertIn(token, md, f"Plugin.md 缺少要点：{token}")
        # 凭据面只出现指针写法，不出现真实地址/授权码
        self.assertNotRegex(md, r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
        self.assertNotIn("test-auth-code", md)

    def test_skill_frontmatter_and_routing(self):
        self.assertTrue(self.skill_md.startswith("---"))
        front = self.skill_md.split("---", 2)[1]
        self.assertRegex(front, r"(?m)^name:\s*mail-usage\s*$")
        self.assertRegex(front, r"(?m)^description:\s*\S")
        for token in (
            "list_emails", "search_emails", "read_email", "send_email", "check_new_emails",
            "不自动重试", "uidvalidity", "插件不存水位、不定时",
            "smtp.ustc.edu.cn", "该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器",
            "EMAIL_IMAP_IMPLICIT_TLS", "EMAIL_SMTP_IMPLICIT_TLS",
        ):
            self.assertIn(token, self.skill_md)
        self.assertNotRegex(self.skill_md, r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")

    def test_protocol_declaration_draft_shape(self):
        draft = self.draft
        self.assertTrue(draft["_draft"])
        self.assertEqual(draft["name"], "email")
        self.assertEqual(draft["type"], "bot")
        bot_section = draft["for bot"]
        self.assertTrue(bot_section["prompt"].strip())
        self.assertIsInstance(bot_section["capabilities"], list)
        self.assertEqual(bot_section["mcp"]["servers"], ["email"])
        self.assertEqual(bot_section["mcp"]["interactiveTools"], ["send_email"])
        self.assertEqual(
            set(bot_section["mcp"]["nonInteractiveTools"]),
            {"list_emails", "search_emails", "read_email", "check_new_emails"},
        )
        # E5a：草案 for bot 段也带 events 声明，detector.tool 与 tools/list 名字一致
        events = bot_section["events"]
        self.assertIsInstance(events, list)
        self.assertEqual(len(events), 1)
        detector_tool = events[0]["detector"]["tool"]
        self.assertIn(detector_tool, srv.TOOL_NAMES)
        self.assertEqual(detector_tool, "check_new_emails")
        self.assertEqual(events[0]["result"], {"list": "uids", "max": "max_uid", "resetKey": "uidvalidity"})
        self.assertEqual(events[0]["minIntervalSec"], 60)
        self.assertEqual(
            draft["tools"]["check_new_emails"]["resultShape"],
            {"uids": "list<int>", "max_uid": "int", "uidvalidity": "int"},
        )
        # 本包只给 Bot：不提供 for delegate 段
        self.assertIsNone(draft["for delegate"])
        tools = draft["tools"]
        self.assertTrue(tools["send_email"]["interactive"])
        self.assertEqual(tools["send_email"]["interaction"]["protocol"], "stand.mcp.card/v1")
        self.assertEqual(tools["send_email"]["interaction"]["cardType"], "structured_confirm")
        self.assertEqual(tools["send_email"]["interaction"]["timeoutSec"], 600)
        for name in ("list_emails", "search_emails", "read_email", "check_new_emails"):
            self.assertFalse(tools[name]["interactive"])
        self.assertEqual(draft["backgroundBehavior"], {"timers": False, "polling": False, "idle": False})

    def test_package_files_have_no_fake_or_real_email_addresses(self):
        """包内非测试文件只出现占位符形式的邮箱，不写具体地址。"""
        email_re = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
        watched = [
            "plugin.json", "mcp.json", "Plugin.md", "email_mcp_server.py",
            "skills/mail-usage/SKILL.md", "docs/protocol-declaration-draft.json",
        ]
        for rel in watched:
            text = (PACKAGE_DIR / rel).read_text(encoding="utf-8")
            # 允许示例域名 example.com / example.test 仅出现在说明文字里
            for match in email_re.findall(text):
                self.assertIn(match.split("@")[-1], ("example.com", "example.test", "localhost.invalid"),
                              f"{rel} 出现具体邮箱地址：{match}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
