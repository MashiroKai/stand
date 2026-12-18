#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""email — Stand 邮件 Bot 插件的 stdio MCP 服务端（E0–E3 首版）。

只在标准库上手写 stdio 上的 JSON-RPC 2.0（MCP 2025-06-18 子集：initialize /
notifications/initialized / tools/list / tools/call / mcp/card_action），
不依赖第三方 mcp 包，要求 Python >= 3.10。

工具面（五件）：
  - list_emails / search_emails / read_email：非交互，直接回文本、不出卡。
  - send_email：交互性——先返回 stand.mcp.card/v1 的 structured_confirm 确认卡
    （status=pending_user_action）；只有引擎以 mcp/card_action 回带
    decision=confirm 与权威 finalValues 后才连接 SMTP 发一次；cancel / timeout
    一律回未发送；SMTP 失败回明确错误且不自动重试。
  - check_new_emails：留给「来信提醒」的非交互检测工具（入参 since_uid，首次为空或 0；
    返回 {uids, max_uid, uidvalidity}，不取头部与正文）——宿主按插件清单的 events 声明
    预置事件触发型自动任务并按最小间隔调用；插件不存水位、不定时、不注册任何后台
    定时器、不轮询、不跑 IDLE。

取信机制：每次读信工具调用时即时连 IMAP；list_emails / search_emails 带进程内
60 秒结果缓存（命中标 cached: true），这只是调用侧刷新判断，不是后台定时器。

凭据：只从环境变量 EMAIL_ADDRESS / EMAIL_AUTH_CODE 读（引擎按 mcp.json 的
${secret:email-address} / ${secret:email-auth-code} 指针在 acquire 时注入）。
授权码不进工具返回、错误文本、确认卡或日志；日志里的地址一律掩码。
传输只用 TLS（ssl.create_default_context()，证书校验不关）。
"""

from __future__ import annotations

import base64
import email
import email.policy
import email.utils
import html
import imaplib
import json
import mimetypes
import os
import quopri
import re
import secrets as _secrets
import smtplib
import ssl
import sys
import time
import uuid
from contextlib import contextmanager
from email.message import EmailMessage
from html.parser import HTMLParser

PROTOCOL_VERSION = "2025-06-18"
SERVER_NAME = "email"
SERVER_VERSION = "1.0.0"
CARD_PROTOCOL_VERSION = "1.0"
CARD_TITLE = "确认发送邮件"
MESSAGE_ID_DOMAIN = "email-plugin.local"

DEFAULT_FOLDER = "INBOX"
LIST_DEFAULT_LIMIT = 20
LIST_MAX_LIMIT = 50
SEARCH_DEFAULT_LIMIT = 20
SEARCH_MAX_LIMIT = 50
LIST_CACHE_TTL_SEC = 60.0
LOCAL_SEARCH_MAX_SCAN = 200
LOCAL_SEARCH_TIME_BUDGET_SEC = 20.0

MAX_RECIPIENTS = 20
MAX_SUBJECT_CHARS = 200
MAX_BODY_CHARS = 16384
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024
MAX_ATTACHMENTS_TEXT_CHARS = 4000
DEFAULT_CARD_TIMEOUT_SEC = 600
MIN_CARD_TIMEOUT_SEC = 1
MAX_CARD_TIMEOUT_SEC = 604800

READ_DEFAULT_MAX_CHARS = 4000
READ_MAX_CHARS_LIMIT = 50000
SEARCH_DEFAULT_BODY_CHARS = 2000

CONNECT_TIMEOUT_SEC = 15
SMTP_TIMEOUT_SEC = 30

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

# 域 → (服务商, imap_host, imap_port, smtp_host, smtp_port, smtp_implicit_tls)
# 照 mailbox presets 口径重写（通用 IMAP/SMTP，不绑定特定服务商接口）。
MAILBOX_PRESETS = {
    "qq.com": ("QQ 邮箱", "imap.qq.com", 993, "smtp.qq.com", 465, True),
    "foxmail.com": ("QQ 邮箱", "imap.qq.com", 993, "smtp.qq.com", 465, True),
    "vip.qq.com": ("QQ 邮箱", "imap.qq.com", 993, "smtp.qq.com", 465, True),
    "163.com": ("网易 163", "imap.163.com", 993, "smtp.163.com", 465, True),
    "126.com": ("网易 126", "imap.126.com", 993, "smtp.126.com", 465, True),
    "vip.163.com": ("网易 163", "imap.163.com", 993, "smtp.163.com", 465, True),
    "gmail.com": ("Gmail", "imap.gmail.com", 993, "smtp.gmail.com", 465, True),
    "googlemail.com": ("Gmail", "imap.gmail.com", 993, "smtp.gmail.com", 465, True),
    "outlook.com": ("Outlook", "outlook.office365.com", 993, "smtp.office365.com", 587, False),
    "hotmail.com": ("Outlook", "outlook.office365.com", 993, "smtp.office365.com", 587, False),
    "live.com": ("Outlook", "outlook.office365.com", 993, "smtp.office365.com", 587, False),
    "icloud.com": ("iCloud", "imap.mail.me.com", 993, "smtp.mail.me.com", 587, False),
    "me.com": ("iCloud", "imap.mail.me.com", 993, "smtp.mail.me.com", 587, False),
    "sina.com": ("新浪邮箱", "imap.sina.com", 993, "smtp.sina.com", 465, True),
    "sohu.com": ("搜狐邮箱", "imap.sohu.com", 993, "smtp.sohu.com", 465, True),
    "yeah.net": ("网易 yes", "imap.yeah.net", 993, "smtp.yeah.net", 465, True),
    "aliyun.com": ("阿里邮箱", "imap.aliyun.com", 993, "smtp.aliyun.com", 465, True),
    # 中科大邮箱：实测（2026-12-18）IMAP 在 smtp.ustc.edu.cn:993（隐式 TLS）、
    # SMTP 在 smtp.ustc.edu.cn:465（隐式 TLS）——MX 主机同时提供 IMAP 与 SMTP，
    # 不要写成 imap.ustc.edu.cn。mail.ustc.edu.cn 与基域 ustc.edu.cn 都登记。
    "ustc.edu.cn": ("中科大邮箱", "smtp.ustc.edu.cn", 993, "smtp.ustc.edu.cn", 465, True),
    "mail.ustc.edu.cn": ("中科大邮箱", "smtp.ustc.edu.cn", 993, "smtp.ustc.edu.cn", 465, True),
}

# 「mail. / stu. / student. / email. / webmail.」这类前缀域回落到基域再匹配一次。
MAILBOX_DOMAIN_PREFIXES = ("mail.", "stu.", "student.", "email.", "webmail.")


def resolve_mailbox_preset(domain: str):
    """先按完整域匹配预设；未命中时逐层去掉常见前缀后按基域再匹配一次。"""
    text = (domain or "").strip().lower().rstrip(".")
    if not text:
        return None
    current = text
    for _ in range(len(MAILBOX_DOMAIN_PREFIXES) + 1):
        if current in MAILBOX_PRESETS:
            return MAILBOX_PRESETS[current]
        for prefix in MAILBOX_DOMAIN_PREFIXES:
            if current.startswith(prefix) and len(current) > len(prefix):
                current = current[len(prefix):]
                break
        else:
            return None
    return MAILBOX_PRESETS.get(current)


UNKNOWN_DOMAIN_MESSAGE = (
    "该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器"
    "（EMAIL_IMAP_HOST / EMAIL_IMAP_PORT / EMAIL_IMAP_IMPLICIT_TLS / "
    "EMAIL_SMTP_HOST / EMAIL_SMTP_PORT / EMAIL_SMTP_IMPLICIT_TLS）。"
)


# ── 错误与日志（凭据纪律）─────────────────────────────────────────────


class ConfigError(Exception):
    """启动期配置/凭据缺失：fail-closed，不带任何值。"""


class EmailToolError(Exception):
    """面向模型的明确错误文本；文本不含授权码与完整邮箱地址。"""

    def __init__(self, message: str, code: str = "error"):
        super().__init__(message)
        self.message = message
        self.code = code


def mask_address(address: str) -> str:
    """地址掩码：只留本地部分首字符，域用 <domain> 占位（日志与报错只用它）。"""
    text = (address or "").strip()
    if not text:
        return ""
    if "@" not in text:
        return "***"
    local, _, _domain = text.partition("@")
    return (local[:1] + "***@<domain>") if local else "***@<domain>"


_ADDRESS_KEYS = {"address", "to", "cc", "from", "sender"}


def log_event(event: str, **fields) -> None:
    """单行结构化日志到 stderr（stdout 只走 JSON-RPC 帧）。"""
    parts = [f"event={event}"]
    for key, value in fields.items():
        if value is None:
            continue
        if key in _ADDRESS_KEYS:
            if isinstance(value, (list, tuple)):
                value = ",".join(mask_address(str(v)) for v in value)
            else:
                value = mask_address(str(value))
        parts.append(f"{key}={value}")
    sys.stderr.write("email-plugin " + " ".join(parts) + "\n")
    sys.stderr.flush()


# ── 配置 ────────────────────────────────────────────────────────────


class EmailConfig:
    def __init__(
        self,
        address: str,
        auth_code: str,
        attach_dir: str,
        card_timeout_sec: int,
        imap_host: str,
        imap_port: int,
        smtp_host: str,
        smtp_port: int,
        smtp_implicit_tls: bool,
        imap_implicit_tls: bool = True,
    ):
        self.address = address
        self.auth_code = auth_code
        self.attach_dir = attach_dir
        self.card_timeout_sec = card_timeout_sec
        self.imap_host = imap_host
        self.imap_port = imap_port
        self.imap_implicit_tls = imap_implicit_tls
        self.smtp_host = smtp_host
        self.smtp_port = smtp_port
        self.smtp_implicit_tls = smtp_implicit_tls

    def imap_configured(self) -> bool:
        return bool(self.imap_host)

    def smtp_configured(self) -> bool:
        return bool(self.smtp_host)

    @classmethod
    def from_env(cls, env=None) -> "EmailConfig":
        env = os.environ if env is None else env
        address = (env.get("EMAIL_ADDRESS") or "").strip()
        auth_code = (env.get("EMAIL_AUTH_CODE") or "").strip()
        missing = [name for name, value in (("EMAIL_ADDRESS", address), ("EMAIL_AUTH_CODE", auth_code)) if not value]
        if missing:
            # 只点名缺的环境变量键，绝不打印任何值。
            raise ConfigError(
                "缺少凭据环境变量 " + "、".join(missing)
                + "（应由引擎按 mcp.json 的 ${secret:...} 指针注入；请在 secrets store 写入 email-address 与 email-auth-code）"
            )
        domain = address.rsplit("@", 1)[-1].strip().lower() if "@" in address else ""
        preset = resolve_mailbox_preset(domain)
        if preset:
            _provider, p_imap_host, p_imap_port, p_smtp_host, p_smtp_port, p_smtp_implicit = preset
        else:
            # 既无预设又无显式覆盖：不回落到猜测的 imap.<域> / smtp.<域>，
            # 留空并在每次连服务器前回一句可操作错误（见 UNKNOWN_DOMAIN_MESSAGE）。
            p_imap_host, p_imap_port, p_smtp_host, p_smtp_port, p_smtp_implicit = "", 993, "", 465, True
        # 显式覆盖项与 ${secret:…} 指针在 acquire（进程启动 from_env）时一并读取并定死；
        # 之后换值需重新 acquire（设计稿「密钥轮换」一行）。
        imap_host = (env.get("EMAIL_IMAP_HOST") or p_imap_host).strip()
        smtp_host = (env.get("EMAIL_SMTP_HOST") or p_smtp_host).strip()
        imap_port = _env_port(env.get("EMAIL_IMAP_PORT"), p_imap_port)
        smtp_port = _env_port(env.get("EMAIL_SMTP_PORT"), p_smtp_port)
        imap_implicit = True
        if env.get("EMAIL_IMAP_IMPLICIT_TLS") is not None:
            imap_implicit = _parse_bool_text(env.get("EMAIL_IMAP_IMPLICIT_TLS"), imap_implicit)
        elif imap_port == 143:
            imap_implicit = False
        smtp_implicit = p_smtp_implicit
        if env.get("EMAIL_SMTP_IMPLICIT_TLS") is not None:
            smtp_implicit = _parse_bool_text(env.get("EMAIL_SMTP_IMPLICIT_TLS"), smtp_implicit)
        elif smtp_port == 587:
            smtp_implicit = False
        attach_dir = (env.get("EMAIL_ATTACH_DIR") or "").strip()
        if not attach_dir:
            plugin_data = (env.get("PLUGIN_DATA") or "").strip()
            attach_dir = os.path.join(plugin_data or os.getcwd(), "attachments")
        timeout_raw = env.get("EMAIL_CARD_TIMEOUT_SEC")
        card_timeout = DEFAULT_CARD_TIMEOUT_SEC
        if timeout_raw is not None and str(timeout_raw).strip():
            try:
                card_timeout = int(str(timeout_raw).strip())
            except ValueError:
                card_timeout = DEFAULT_CARD_TIMEOUT_SEC
        card_timeout = max(MIN_CARD_TIMEOUT_SEC, min(MAX_CARD_TIMEOUT_SEC, card_timeout))
        return cls(
            address=address,
            auth_code=auth_code,
            attach_dir=attach_dir,
            card_timeout_sec=card_timeout,
            imap_host=imap_host,
            imap_port=imap_port,
            imap_implicit_tls=imap_implicit,
            smtp_host=smtp_host,
            smtp_port=smtp_port,
            smtp_implicit_tls=smtp_implicit,
        )


def _env_port(raw, fallback: int) -> int:
    if raw is None or not str(raw).strip():
        return fallback
    try:
        port = int(str(raw).strip())
    except ValueError:
        return fallback
    return port if 1 <= port <= 65535 else fallback


def _parse_bool_text(raw, fallback: bool) -> bool:
    text = str(raw or "").strip().lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return fallback


# ── TLS 连接器（生产路径只用 TLS；测试注入与生产同形的伪连接器）─────────


def default_imap_connector(host: str, port: int, implicit_tls: bool = True):
    """IMAP 只用 TLS：993 隐式 TLS（IMAP4_SSL），143 起 STARTTLS；证书校验开启。"""
    context = ssl.create_default_context()
    if implicit_tls:
        return imaplib.IMAP4_SSL(host, port, ssl_context=context, timeout=CONNECT_TIMEOUT_SEC)
    conn = imaplib.IMAP4(host, port, timeout=CONNECT_TIMEOUT_SEC)
    conn.starttls(ssl_context=context)
    return conn


def default_smtp_connector(host: str, port: int, implicit_tls: bool):
    """SMTP 只用 TLS：465 隐式 TLS（SMTP_SSL），587 STARTTLS（在发送流程里升级）。"""
    context = ssl.create_default_context()
    if implicit_tls:
        return smtplib.SMTP_SSL(host, port, timeout=SMTP_TIMEOUT_SEC, context=context)
    return smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT_SEC)


# ── IMAP FETCH / BODYSTRUCTURE 解析辅助 ──────────────────────────────


def _ascii_only(text: str) -> bool:
    try:
        text.encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def _parse_fetch_items(data):
    """把 imaplib 的 FETCH 返回摊平成 (meta 文本, literals 列表)。"""
    meta_parts = []
    literals = []
    for item in data or []:
        if isinstance(item, tuple):
            head, literal = item[0], item[1]
            if isinstance(head, bytes):
                meta_parts.append(head)
            elif head is not None:
                meta_parts.append(str(head).encode("utf-8", "replace"))
            if isinstance(literal, bytes):
                literals.append(literal)
            elif literal is not None:
                literals.append(str(literal).encode("utf-8", "replace"))
        elif isinstance(item, bytes):
            meta_parts.append(item)
        elif item is not None:
            meta_parts.append(str(item).encode("utf-8", "replace"))
    return b" ".join(meta_parts).decode("utf-8", "replace"), literals


def _parse_int(meta: str, pattern: str):
    match = re.search(pattern, meta)
    if not match:
        return None
    try:
        return int(match.group(1))
    except (TypeError, ValueError):
        return None


def _parse_flags(meta: str):
    match = re.search(r"FLAGS\s*\(([^)]*)\)", meta)
    if not match:
        return set()
    return {token.strip() for token in match.group(1).split() if token.strip()}


def _extract_sexp(meta: str, marker: str):
    """从 FETCH 元数据里按括号配平抠出 BODYSTRUCTURE 的 S 表达式。"""
    idx = meta.find(marker)
    if idx < 0:
        return None
    i = idx + len(marker)
    while i < len(meta) and meta[i] == " ":
        i += 1
    if i >= len(meta) or meta[i] != "(":
        return None
    depth = 0
    start = i
    in_quote = False
    escaped = False
    while i < len(meta):
        ch = meta[i]
        if in_quote:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_quote = False
        else:
            if ch == '"':
                in_quote = True
            elif ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    return meta[start:i + 1]
        i += 1
    return None


def _parse_sexp(text: str):
    pos = 0
    length = len(text)

    def skip_ws():
        nonlocal pos
        while pos < length and text[pos] in " \t\r\n":
            pos += 1

    def parse():
        nonlocal pos
        skip_ws()
        if pos >= length:
            return None
        if text[pos] == "(":
            pos += 1
            items = []
            while True:
                skip_ws()
                if pos >= length:
                    break
                if text[pos] == ")":
                    pos += 1
                    break
                items.append(parse())
            return items
        if text[pos] == '"':
            pos += 1
            out = []
            while pos < length and text[pos] != '"':
                if text[pos] == "\\" and pos + 1 < length:
                    pos += 1
                out.append(text[pos])
                pos += 1
            if pos < length and text[pos] == '"':
                pos += 1
            return "".join(out)
        start = pos
        while pos < length and text[pos] not in " ()":
            pos += 1
        token = text[start:pos]
        return None if token.upper() == "NIL" else token

    return parse()


def _pairs(node):
    out = {}
    if isinstance(node, list):
        for i in range(0, len(node) - 1, 2):
            key, value = node[i], node[i + 1]
            if isinstance(key, str) and isinstance(value, str):
                out[key.lower()] = value
    return out


def _iter_bodystructure(node, path: str = ""):
    """遍历 BODYSTRUCTURE，产出每个叶子部件（含 section path 与元信息）。"""
    if not isinstance(node, list) or not node:
        return
    if isinstance(node[0], list):
        # 多部件：BODYSTRUCTURE 是 (part1 part2 ... "subtype" ...)，各部件直接是前导列表项。
        children = []
        for element in node:
            if isinstance(element, list):
                children.append(element)
            else:
                break
        for i, child in enumerate(children, 1):
            child_path = f"{path}.{i}" if path else str(i)
            yield from _iter_bodystructure(child, child_path)
        return
    if len(node) < 2:
        return
    mtype = str(node[0] or "").lower()
    subtype = str(node[1] or "").lower()
    params = _pairs(node[2]) if len(node) > 2 else {}
    encoding = str(node[5] or "").lower() if len(node) > 5 else ""
    size = int(node[6]) if len(node) > 6 and str(node[6]).isdigit() else 0
    disposition = None
    disp_params = {}
    for ext in node[7:]:
        if isinstance(ext, list) and ext and isinstance(ext[0], str) and ext[0].lower() in ("attachment", "inline"):
            disposition = ext[0].lower()
            if len(ext) > 1 and isinstance(ext[1], list):
                disp_params = _pairs(ext[1])
            break
    filename = disp_params.get("filename") or params.get("name")
    yield {
        "path": path or "1",
        "type": f"{mtype}/{subtype}",
        "encoding": encoding,
        "size": size,
        "disposition": disposition,
        "filename": filename,
        "charset": params.get("charset") or "utf-8",
    }


def _pick_body_part(parts):
    for part in parts:
        if part["type"] == "text/plain" and part["disposition"] != "attachment":
            return part
    for part in parts:
        if part["type"] == "text/html" and part["disposition"] != "attachment":
            return part
    for part in parts:
        if part["type"].startswith("text/") and part["disposition"] != "attachment":
            return part
    return None


def _decode_part_bytes(raw: bytes, encoding: str, charset: str) -> str:
    enc = (encoding or "").lower()
    if enc == "base64":
        try:
            raw = base64.b64decode(re.sub(rb"\s+", b"", raw) + b"===")
        except Exception:
            pass
    elif enc == "quoted-printable":
        try:
            raw = quopri.decodestring(raw)
        except Exception:
            pass
    cs = (charset or "utf-8").strip().strip('"') or "utf-8"
    try:
        return raw.decode(cs, errors="replace")
    except (LookupError, UnicodeDecodeError):
        return raw.decode("utf-8", errors="replace")


class _HtmlTextExtractor(HTMLParser):
    _BLOCK = {"br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._parts = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in ("script", "style"):
            self._skip += 1
        elif tag in self._BLOCK:
            self._parts.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("script", "style") and self._skip:
            self._skip -= 1

    def handle_data(self, data):
        if not self._skip:
            self._parts.append(data)


def _html_to_text(html_text: str) -> str:
    parser = _HtmlTextExtractor()
    try:
        parser.feed(html_text)
        parser.close()
    except Exception:
        return html_text
    text = html.unescape("".join(parser._parts))
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _parse_header_bytes(raw: bytes):
    msg = email.message_from_bytes(raw or b"", policy=email.policy.default)

    def get(name: str) -> str:
        try:
            value = msg.get(name, "")
        except Exception:
            return ""
        return str(value or "").strip()

    return {
        "from": get("From"),
        "to": get("To"),
        "cc": get("Cc"),
        "subject": get("Subject"),
        "date": get("Date"),
        "content_type": get("Content-Type"),
    }


def _inline(text, limit: int = 120) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    return value if len(value) <= limit else value[:limit] + "…"


def _render_summary(item: dict) -> str:
    return (
        f"uid={item['uid']} | unread={'yes' if item['unread'] else 'no'} | "
        f"attach={'yes' if item['has_attachment'] else 'no'} | size={item['size']} | "
        f"date={_inline(item['date'], 64)} | from={_inline(item['from'], 120)} | "
        f"subject={_inline(item['subject'], 160)}"
    )


# ── 参数校验辅助 ────────────────────────────────────────────────────


def _int_arg(value, name, default=None, min_value=None, max_value=None, required=False,
             missing_message=None, max_message=None):
    if value is None:
        if required:
            raise EmailToolError(missing_message or f"缺少必填参数 {name}。", "invalid_argument")
        return default
    if isinstance(value, bool):
        raise EmailToolError(f"参数 {name} 必须是整数。", "invalid_argument")
    if isinstance(value, str):
        text = value.strip()
        if not text or not (text.lstrip("-").isdigit()):
            raise EmailToolError(f"参数 {name} 必须是整数。", "invalid_argument")
        value = int(text)
    if not isinstance(value, int):
        raise EmailToolError(f"参数 {name} 必须是整数。", "invalid_argument")
    if min_value is not None and value < min_value:
        raise EmailToolError(f"参数 {name} 不能小于 {min_value}。", "invalid_argument")
    if max_value is not None and value > max_value:
        raise EmailToolError(max_message or f"参数 {name} 不能大于 {max_value}。", "invalid_argument")
    return value


def _bool_arg(value, default=False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("true", "1", "yes"):
            return True
        if text in ("false", "0", "no", ""):
            return False
    raise EmailToolError("参数 unread_only 必须是布尔值。", "invalid_argument")


def _normalize_email_list(value, label: str, required: bool):
    if value is None or value == "" or value == []:
        if required:
            raise EmailToolError(f"缺少必填字段：{label}。", "invalid_argument")
        return []
    if isinstance(value, str):
        items = [part.strip() for part in re.split(r"[,;]", value) if part.strip()]
    elif isinstance(value, list):
        if not all(isinstance(item, str) for item in value):
            raise EmailToolError(f"{label} 必须是邮箱地址字符串数组。", "invalid_argument")
        items = [item.strip() for item in value if item.strip()]
    else:
        raise EmailToolError(f"{label} 必须是邮箱地址字符串数组。", "invalid_argument")
    cleaned = []
    for item in items:
        if item in cleaned:
            continue
        if not EMAIL_RE.match(item):
            # 错误文本不带原地址，避免把邮箱地址带进错误面。
            raise EmailToolError(f"{label} 包含无效邮箱地址（需形如 name@example.com）。", "invalid_argument")
        cleaned.append(item)
    if required and not cleaned:
        raise EmailToolError(f"缺少必填字段：{label}。", "invalid_argument")
    if len(cleaned) > MAX_RECIPIENTS:
        raise EmailToolError(f"{label}最多 {MAX_RECIPIENTS} 项（当前 {len(cleaned)} 项）。", "invalid_argument")
    return cleaned


# ── 邮件服务 ────────────────────────────────────────────────────────


class EmailService:
    def __init__(self, config: EmailConfig, imap_connector=None, smtp_connector=None, clock=None):
        if not isinstance(config, EmailConfig):
            raise TypeError("config must be an EmailConfig")
        self.config = config
        self._imap_connector = imap_connector or (
            lambda host, port: default_imap_connector(host, port, config.imap_implicit_tls)
        )
        self._smtp_connector = smtp_connector
        self._clock = clock or time.monotonic
        self._cache = {}
        self._pending_cards = {}
        self._sent_cards = {}
        try:
            os.makedirs(config.attach_dir, exist_ok=True)
        except OSError:
            pass

    # ── 缓存（60 秒调用侧刷新，不是后台定时器）─────────────────────
    def _cache_get(self, key):
        entry = self._cache.get(key)
        if not entry:
            return None
        stamp, value = entry
        if self._clock() - stamp <= LIST_CACHE_TTL_SEC:
            return value
        self._cache.pop(key, None)
        return None

    def _cache_put(self, key, value) -> None:
        self._cache[key] = (self._clock(), value)

    # ── IMAP 基础 ────────────────────────────────────────────────
    @contextmanager
    def _imap(self):
        if not self.config.imap_configured():
            log_event("imap_connect", result="fail", code="email_servers_not_configured")
            raise EmailToolError(UNKNOWN_DOMAIN_MESSAGE, "email_servers_not_configured")
        try:
            conn = self._imap_connector(self.config.imap_host, self.config.imap_port)
        except Exception as exc:
            log_event("imap_connect", result="fail", error=type(exc).__name__)
            raise EmailToolError("无法连接 IMAP 服务器（主机或网络不可达，或连接超时）。请稍后重试。", "imap_connect_failed")
        try:
            try:
                conn.login(self.config.address, self.config.auth_code)
            except Exception as exc:
                log_event("imap_login", result="fail", error=type(exc).__name__)
                raise EmailToolError("登录被拒：授权码失效或未开启 IMAP 服务。", "imap_login_failed")
            yield conn
        finally:
            try:
                conn.logout()
            except Exception:
                pass

    def _folder_arg(self, folder) -> str:
        if folder is None:
            return DEFAULT_FOLDER
        if not isinstance(folder, str):
            raise EmailToolError("参数 folder 必须是字符串。", "invalid_argument")
        name = folder.strip() or DEFAULT_FOLDER
        if len(name) > 128 or any(ord(ch) < 32 for ch in name):
            raise EmailToolError("参数 folder 非法。", "invalid_argument")
        return name

    def _quote_mailbox(self, folder: str) -> str:
        if re.search(r'[\s"\\]', folder):
            return '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'
        return folder

    def _select(self, conn, folder: str) -> int:
        try:
            typ, _data = conn.select(self._quote_mailbox(folder), readonly=True)
        except Exception as exc:
            log_event("imap_select", result="fail", folder=folder, error=type(exc).__name__)
            raise EmailToolError("打开邮件文件夹失败：连接中断或服务器拒绝。", "imap_select_failed")
        if typ != "OK":
            log_event("imap_select", result="fail", folder=folder, error=str(typ))
            raise EmailToolError(f"无法打开邮件文件夹「{folder}」：服务器拒绝或文件夹不存在。", "imap_select_failed")
        return self._uidvalidity(conn)

    def _uidvalidity(self, conn) -> int:
        """取 SELECT/EXAMINE 回执里的 UIDVALIDITY（没有就回 0）。"""
        try:
            _typ, data = conn.response("UIDVALIDITY")
        except Exception:
            return 0
        for chunk in data or []:
            if not chunk:
                continue
            if isinstance(chunk, bytes):
                chunk = chunk.decode("ascii", "ignore")
            tokens = str(chunk).strip().split()
            if tokens and tokens[0].isdigit():
                return int(tokens[0])
        return 0

    def _search_uids(self, conn, *criteria):
        """返回 (typ, uid 列表)。typ != OK 时调用方自行决定报错或回落。"""
        try:
            typ, data = conn.uid("SEARCH", *criteria)
        except Exception as exc:
            log_event("imap_search", result="fail", error=type(exc).__name__)
            raise EmailToolError("IMAP 搜索失败：连接中断或服务器拒绝。", "imap_search_failed")
        uids = []
        for chunk in data or []:
            if not chunk:
                continue
            if isinstance(chunk, bytes):
                chunk = chunk.decode("ascii", "ignore")
            for token in str(chunk).split():
                if token.isdigit():
                    uids.append(int(token))
        return typ, uids

    def _fetch_summary(self, conn, uid: int):
        try:
            typ, data = conn.uid(
                "FETCH",
                str(uid),
                "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE CONTENT-TYPE)])",
            )
        except Exception as exc:
            log_event("imap_fetch", result="fail", uid=uid, error=type(exc).__name__)
            raise EmailToolError("读取邮件摘要失败：连接中断或服务器拒绝。", "imap_fetch_failed")
        if typ != "OK":
            raise EmailToolError("读取邮件摘要失败：服务器拒绝了 FETCH 请求。", "imap_fetch_failed")
        meta, literals = _parse_fetch_items(data)
        if not meta.strip() and not literals:
            raise EmailToolError(f"读取邮件摘要失败：uid={uid} 的邮件不存在或已被删除。", "not_found")
        flags = _parse_flags(meta)
        headers = _parse_header_bytes(literals[0] if literals else b"")
        content_type = (headers.get("content_type") or "").lower()
        return {
            "uid": uid,
            "unread": "\\Seen" not in flags,
            "has_attachment": content_type.startswith("multipart/mixed"),
            "size": _parse_int(meta, r"RFC822\.SIZE\s+(\d+)") or 0,
            "date": headers["date"],
            "from": headers["from"],
            "subject": headers["subject"],
        }

    def _fetch_part(self, conn, uid: int, path: str) -> bytes:
        try:
            typ, data = conn.uid("FETCH", str(uid), f"(BODY.PEEK[{path}])")
        except Exception as exc:
            log_event("imap_fetch_part", result="fail", uid=uid, error=type(exc).__name__)
            raise EmailToolError("读取邮件正文失败：连接中断或服务器拒绝。", "imap_fetch_failed")
        if typ != "OK":
            raise EmailToolError("读取邮件正文失败：服务器拒绝了 FETCH 请求。", "imap_fetch_failed")
        _meta, literals = _parse_fetch_items(data)
        return literals[0] if literals else b""

    def _fetch_full(self, conn, uid: int):
        """头部 + BODYSTRUCTURE + 只取正文纯文本部件；附件只记文件名与大小，不下载。"""
        try:
            typ, data = conn.uid("FETCH", str(uid), "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER] BODYSTRUCTURE)")
        except Exception as exc:
            log_event("imap_fetch", result="fail", uid=uid, error=type(exc).__name__)
            raise EmailToolError("读取邮件失败：连接中断或服务器拒绝。", "imap_fetch_failed")
        if typ != "OK":
            raise EmailToolError("读取邮件失败：服务器拒绝了 FETCH 请求。", "imap_fetch_failed")
        meta, literals = _parse_fetch_items(data)
        if not meta.strip() and not literals:
            raise EmailToolError(f"未找到该邮件（uid={uid} 不存在或已被删除）。", "not_found")
        fetched_uid = _parse_int(meta, r"\bUID\s+(\d+)")
        if fetched_uid is not None and fetched_uid != uid:
            raise EmailToolError(f"未找到该邮件（uid={uid} 不存在或已被删除）。", "not_found")
        flags = _parse_flags(meta)
        headers = _parse_header_bytes(literals[0] if literals else b"")
        structure_text = _extract_sexp(meta, "BODYSTRUCTURE")
        parts = list(_iter_bodystructure(_parse_sexp(structure_text))) if structure_text else []
        body_part = _pick_body_part(parts)
        body_text = ""
        if body_part is not None:
            raw = self._fetch_part(conn, uid, body_part["path"])
            decoded = _decode_part_bytes(raw, body_part["encoding"], body_part["charset"])
            if body_part["type"] == "text/html":
                decoded = _html_to_text(decoded)
            body_text = decoded.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
        attachments = []
        for part in parts:
            if part is body_part:
                continue
            if part["disposition"] == "attachment" or part.get("filename"):
                name = part.get("filename") or f"attachment-{len(attachments) + 1}"
                attachments.append({"name": name, "size": part["size"]})
        return {
            "uid": uid,
            "unread": "\\Seen" not in flags,
            "size": _parse_int(meta, r"RFC822\.SIZE\s+(\d+)") or 0,
            "from": headers["from"],
            "to": headers["to"],
            "cc": headers["cc"],
            "subject": headers["subject"],
            "date": headers["date"],
            "body_text": body_text,
            "attachments": attachments,
        }

    # ── 读信三件（非交互，不出卡）────────────────────────────────
    def list_emails(self, args: dict) -> str:
        started = self._clock()
        folder = self._folder_arg(args.get("folder"))
        limit = _int_arg(
            args.get("limit"), "limit", default=LIST_DEFAULT_LIMIT, min_value=1, max_value=LIST_MAX_LIMIT,
            max_message="limit 上限为 50，请缩小范围并用 before 游标分批读取。",
        )
        unread_only = _bool_arg(args.get("unread_only"), False)
        before = _int_arg(args.get("before"), "before", default=None, min_value=1)
        cache_key = ("list", folder, unread_only, before, limit)
        result = self._cache_get(cache_key)
        cached = result is not None
        if result is None:
            with self._imap() as conn:
                self._select(conn, folder)
                _typ, raw_uids = self._search_uids(conn, "UNSEEN" if unread_only else "ALL")
                uids = sorted(set(raw_uids), reverse=True)
                if before is not None:
                    uids = [uid for uid in uids if uid < before]
                page = uids[:limit]
                # before 游标语义 = 只取 uid 小于 before 的更早邮件，所以下一页游标是本页最小 uid。
                next_before = page[-1] if len(uids) > limit and page else None
                summaries = [self._fetch_summary(conn, uid) for uid in page]
            result = {"folder": folder, "next_before": next_before, "summaries": summaries}
            self._cache_put(cache_key, result)
        next_text = result["next_before"] if result["next_before"] is not None else "none"
        lines = [
            f"folder={result['folder']} cached={'true' if cached else 'false'} "
            f"count={len(result['summaries'])} next_before={next_text}"
        ]
        if not result["summaries"]:
            lines.append("（没有符合条件的邮件）")
        else:
            lines.extend(_render_summary(item) for item in result["summaries"])
        log_event(
            "list_emails", folder=result["folder"], count=len(result["summaries"]), cached=cached,
            duration_ms=round((self._clock() - started) * 1000),
        )
        return "\n".join(lines)

    def _server_search(self, conn, query: str):
        """服务端 IMAP 搜索；服务器拒绝（NO/BAD）或异常时返回 None 供本地回落。"""
        found = set()
        for key in ("SUBJECT", "FROM", "BODY"):
            try:
                if _ascii_only(query):
                    quoted = '"' + query.replace("\\", "\\\\").replace('"', '\\"') + '"'
                    typ, data = conn.uid("SEARCH", "CHARSET", "UTF-8", key, quoted)
                else:
                    conn.literal = query.encode("utf-8")
                    typ, data = conn.uid("SEARCH", "CHARSET", "UTF-8", key)
                    conn.literal = None
            except Exception:
                conn.literal = None
                log_event("search_server", result="fallback", error="exception")
                return None
            if typ != "OK":
                log_event("search_server", result="fallback", error=str(typ))
                return None
            for chunk in data or []:
                if not chunk:
                    continue
                if isinstance(chunk, bytes):
                    chunk = chunk.decode("ascii", "ignore")
                for token in str(chunk).split():
                    if token.isdigit():
                        found.add(int(token))
        return sorted(found, reverse=True)

    def _local_search(self, conn, query: str, limit: int, max_chars: int) -> dict:
        started = self._clock()
        typ, raw_uids = self._search_uids(conn, "ALL")
        if typ != "OK":
            raise EmailToolError("本地搜索失败：无法列出文件夹内邮件。", "imap_search_failed")
        recent = sorted(set(raw_uids), reverse=True)[:LOCAL_SEARCH_MAX_SCAN]
        needle = query.lower()
        matches = []
        scanned = 0
        truncated_time = False
        for uid in recent:
            if self._clock() - started > LOCAL_SEARCH_TIME_BUDGET_SEC:
                truncated_time = True
                break
            if len(matches) >= limit:
                break
            scanned += 1
            data = self._fetch_full(conn, uid)
            haystacks = (
                data["subject"].lower(),
                data["from"].lower(),
                (data["body_text"] or "")[:max_chars].lower(),
            )
            if any(needle in hay for hay in haystacks):
                matches.append({
                    "uid": data["uid"],
                    "unread": data["unread"],
                    "has_attachment": bool(data["attachments"]),
                    "size": data["size"],
                    "date": data["date"],
                    "from": data["from"],
                    "subject": data["subject"],
                })
        cap_reached = len(recent) >= LOCAL_SEARCH_MAX_SCAN and scanned >= len(recent) and not truncated_time
        return {
            "mode": "local",
            "query": query,
            "summaries": matches,
            "scanned": scanned,
            "truncated_time": truncated_time,
            "cap_reached": cap_reached,
        }

    def search_emails(self, args: dict) -> str:
        started = self._clock()
        raw_query = args.get("query")
        if not isinstance(raw_query, str) or not raw_query.strip():
            raise EmailToolError("缺少必填参数 query（搜索关键词）。", "invalid_argument")
        query = raw_query.strip()
        if len(query) > 200:
            raise EmailToolError("参数 query 过长（上限 200 字符）。", "invalid_argument")
        limit = _int_arg(
            args.get("limit"), "limit", default=SEARCH_DEFAULT_LIMIT, min_value=1, max_value=SEARCH_MAX_LIMIT,
            max_message="limit 上限为 50，请缩小范围。",
        )
        max_chars = _int_arg(
            args.get("max_chars"), "max_chars", default=SEARCH_DEFAULT_BODY_CHARS,
            min_value=1, max_value=READ_MAX_CHARS_LIMIT, max_message="max_chars 上限为 50000。",
        )
        cache_key = ("search", query, limit, max_chars)
        result = self._cache_get(cache_key)
        cached = result is not None
        if result is None:
            with self._imap() as conn:
                self._select(conn, DEFAULT_FOLDER)
                server_uids = self._server_search(conn, query)
                if server_uids is not None:
                    uids = server_uids[:limit]
                    summaries = [self._fetch_summary(conn, uid) for uid in uids]
                    result = {
                        "mode": "server",
                        "query": query,
                        "summaries": summaries,
                        "scanned": None,
                        "truncated_time": False,
                        "cap_reached": False,
                    }
                else:
                    result = self._local_search(conn, query, limit, max_chars)
            self._cache_put(cache_key, result)
        lines = [
            f"mode={result['mode']} cached={'true' if cached else 'false'} query={_inline(result['query'], 200)} "
            f"count={len(result['summaries'])} scanned={result['scanned'] if result['scanned'] is not None else 'none'}"
        ]
        if result.get("truncated_time"):
            lines.append(
                f"note=已扫最近 {result['scanned']} 封、耗时到上限（{int(LOCAL_SEARCH_TIME_BUDGET_SEC)} 秒），结果可能不完整"
            )
        elif result.get("cap_reached"):
            lines.append(
                f"note=已扫最近 {LOCAL_SEARCH_MAX_SCAN} 封（本地回落扫描上限），更早的邮件未纳入"
            )
        if not result["summaries"]:
            lines.append("（没有匹配的邮件）")
        else:
            lines.extend(_render_summary(item) for item in result["summaries"])
        log_event(
            "search_emails", query_len=len(query), mode=result["mode"], count=len(result["summaries"]),
            cached=cached, scanned=result["scanned"], truncated_time=result.get("truncated_time"),
            duration_ms=round((self._clock() - started) * 1000),
        )
        return "\n".join(lines)

    def read_email(self, args: dict) -> str:
        started = self._clock()
        uid = _int_arg(
            args.get("uid"), "uid", default=None, min_value=1, required=True,
            missing_message="缺少必填参数 uid（正整数）。",
        )
        max_chars = _int_arg(
            args.get("max_chars"), "max_chars", default=READ_DEFAULT_MAX_CHARS, min_value=1,
            max_value=READ_MAX_CHARS_LIMIT, max_message="max_chars 上限为 50000。",
        )
        with self._imap() as conn:
            self._select(conn, DEFAULT_FOLDER)
            data = self._fetch_full(conn, uid)
        body = data["body_text"]
        total_chars = len(body)
        truncated = total_chars > max_chars
        shown = body[:max_chars] if truncated else body
        lines = [
            f"uid={data['uid']}",
            f"folder={DEFAULT_FOLDER}",
            f"from={_inline(data['from'], 200)}",
            f"to={_inline(data['to'], 200)}",
            f"cc={_inline(data['cc'], 200)}",
            f"subject={_inline(data['subject'], 200)}",
            f"date={_inline(data['date'], 100)}",
            f"size={data['size']}",
        ]
        if data["attachments"]:
            lines.append("attachments:")
            for att in data["attachments"]:
                lines.append(f"- {att['name']} ({att['size']} bytes)")
        else:
            lines.append("attachments: none")
        lines.append("body:")
        lines.append(shown if shown else "（本邮件没有可显示的纯文本正文）")
        if truncated:
            lines.append(f"[正文已截断：显示前 {max_chars} 字符，共 {total_chars} 字符；可调大 max_chars]")
        log_event(
            "read_email", uid=data["uid"], attachments=len(data["attachments"]), chars=total_chars,
            truncated=truncated, duration_ms=round((self._clock() - started) * 1000),
        )
        return "\n".join(lines)

    def check_new_emails(self, args: dict) -> str:
        """来信提醒检测工具（宿主按 events 声明到点调用）：只回 uids / max_uid / uidvalidity。

        不取头部与正文；插件不存水位、不定时（水位与重置由宿主按 uidvalidity 管）。
        """
        started = self._clock()
        raw_since = args.get("since_uid")
        if raw_since is None or (isinstance(raw_since, str) and not raw_since.strip()):
            raw_since = 0
        since_uid = _int_arg(raw_since, "since_uid", default=0, min_value=0)
        with self._imap() as conn:
            uidvalidity = self._select(conn, DEFAULT_FOLDER)
            typ, raw_uids = self._search_uids(conn, "ALL")
            if typ != "OK":
                raise EmailToolError("检查新信失败：无法列出文件夹内邮件。", "imap_search_failed")
        uids = sorted(set(raw_uids))
        max_uid = uids[-1] if uids else 0
        new_uids = [uid for uid in uids if uid > since_uid]
        log_event(
            "check_new_emails", since_uid=since_uid, max_uid=max_uid, new_count=len(new_uids),
            uidvalidity=uidvalidity, duration_ms=round((self._clock() - started) * 1000),
        )
        return json.dumps(
            {"uids": new_uids, "max_uid": max_uid, "uidvalidity": uidvalidity},
            ensure_ascii=False,
        )

    # ── 发信（交互性：确认卡 → 权威 diff → SMTP 一次）──────────────
    def _validate_attachments(self, raw):
        if raw is None or raw == []:
            return []
        if isinstance(raw, str):
            raw = [raw]
        if not isinstance(raw, list):
            raise EmailToolError("attachments 必须是字符串数组（附件目录内的相对路径）。", "invalid_argument")
        attach_dir = os.path.realpath(self.config.attach_dir)
        result = []
        total = 0
        for rel in raw:
            if not isinstance(rel, str) or not rel.strip():
                raise EmailToolError("attachments 列表包含空项。", "invalid_argument")
            rel_norm = rel.strip().replace("\\", "/")
            parts = rel_norm.split("/")
            if os.path.isabs(rel_norm) or rel_norm.startswith("/") or any(p in ("..", "") for p in parts):
                raise EmailToolError("附件必须是附件目录内的相对路径（不允许绝对路径或 ..）。", "invalid_argument")
            full = os.path.realpath(os.path.join(attach_dir, *parts))
            if not (full == attach_dir or full.startswith(attach_dir + os.sep)):
                raise EmailToolError("附件路径越出附件目录。", "invalid_argument")
            if not os.path.isfile(full):
                raise EmailToolError(f"附件不存在：{rel_norm}（应位于插件附件目录内）。", "invalid_argument")
            size = os.path.getsize(full)
            if size > MAX_ATTACHMENT_BYTES:
                raise EmailToolError(
                    f"附件「{os.path.basename(rel_norm)}」超过单附件上限 5 MB（{size} 字节），请压缩或更换后在对话里重新提交。",
                    "invalid_attachment",
                )
            total += size
            result.append({"rel": rel_norm, "path": full, "name": os.path.basename(rel_norm), "size": size})
        if total > MAX_TOTAL_ATTACHMENT_BYTES:
            raise EmailToolError("附件合计超过单封上限 10 MB，请减少或压缩附件后在对话里重新提交。", "invalid_attachment")
        return result

    def _validate_send_args(self, args: dict) -> dict:
        if not isinstance(args, dict):
            raise EmailToolError("参数必须是对象。", "invalid_argument")
        to = _normalize_email_list(args.get("to"), "收件人（to）", True)
        cc = _normalize_email_list(args.get("cc"), "抄送（cc）", False)
        raw_subject = args.get("subject")
        if not isinstance(raw_subject, str) or not raw_subject.strip():
            raise EmailToolError("缺少必填字段：主题（subject）。", "invalid_argument")
        subject = raw_subject.strip()
        if len(subject) > MAX_SUBJECT_CHARS:
            raise EmailToolError(f"主题超过上限 {MAX_SUBJECT_CHARS} 字。", "invalid_argument")
        body = args.get("body")
        if not isinstance(body, str) or not body.strip():
            raise EmailToolError("缺少必填字段：正文（body）。", "invalid_argument")
        if len(body) > MAX_BODY_CHARS:
            raise EmailToolError(f"正文超过上限 {MAX_BODY_CHARS} 字。", "invalid_argument")
        attachments = self._validate_attachments(args.get("attachments"))
        attachments_text = "\n".join(f"{item['rel']} ({item['size']} bytes)" for item in attachments)
        if len(attachments_text) > MAX_ATTACHMENTS_TEXT_CHARS:
            raise EmailToolError("附件清单超过确认卡字段上限（4000 字符），请减少附件数量。", "invalid_attachment")
        return {
            "to": to,
            "cc": cc,
            "subject": subject,
            "body": body,
            "attachments": attachments,
            "attachments_text": attachments_text,
            "initial_values": {
                "to": to,
                "cc": cc,
                "subject": subject,
                "body": body,
                "attachments": attachments_text,
            },
        }

    def send_email(self, args: dict) -> dict:
        """出 structured_confirm 确认卡；此调用本身不连接 SMTP。"""
        if not self.config.smtp_configured():
            log_event("send_email_card", result="fail", code="email_servers_not_configured")
            raise EmailToolError(UNKNOWN_DOMAIN_MESSAGE, "email_servers_not_configured")
        draft = self._validate_send_args(args)
        card_id = "email-" + _secrets.token_hex(4)
        initial = draft["initial_values"]
        card = {
            "protocolVersion": CARD_PROTOCOL_VERSION,
            "status": "pending_user_action",
            "cardId": card_id,
            "cardType": "structured_confirm",
            "title": CARD_TITLE,
            "revision": 1,
            "timeoutSec": self.config.card_timeout_sec,
            "fields": [
                {
                    "key": "to",
                    "label": "收件人",
                    "type": "email_list",
                    "editable": True,
                    "required": True,
                    "value": initial["to"],
                    "maxItems": MAX_RECIPIENTS,
                },
                {
                    "key": "cc",
                    "label": "抄送",
                    "type": "email_list",
                    "editable": True,
                    "required": False,
                    "value": initial["cc"],
                    "maxItems": MAX_RECIPIENTS,
                },
                {
                    "key": "subject",
                    "label": "主题",
                    "type": "text",
                    "editable": True,
                    "required": True,
                    "value": initial["subject"],
                    "maxLength": MAX_SUBJECT_CHARS,
                },
                {
                    "key": "body",
                    "label": "正文",
                    "type": "textarea",
                    "editable": True,
                    "required": True,
                    "value": initial["body"],
                    "maxLength": MAX_BODY_CHARS,
                },
                {
                    "key": "attachments",
                    "label": "附件",
                    "type": "text",
                    "editable": True,
                    "required": False,
                    "value": initial["attachments"],
                    "maxLength": MAX_ATTACHMENTS_TEXT_CHARS,
                },
            ],
            "actions": [
                {"id": "confirm", "label": "确认发送", "style": "primary"},
                {"id": "cancel", "label": "取消", "style": "secondary"},
            ],
        }
        self._pending_cards[card_id] = {"draft": draft, "initial": initial}
        log_event(
            "send_email_card", card_id=card_id, to=draft["to"], cc=draft["cc"],
            attachments=len(draft["attachments"]), timeout_sec=self.config.card_timeout_sec,
        )
        return {
            "structuredContent": card,
            "content": [{
                "type": "text",
                "text": (
                    f"[Card Pending] {CARD_TITLE} (cardId={card_id}) — 请在确认卡片上逐项核对"
                    "（收件人 / 抄送 / 主题 / 正文 / 附件），可改；点「确认发送」后才会发信，"
                    "点「取消」或超时一律不发送。"
                ),
            }],
        }

    def _final_to_draft(self, pending: dict, final_values: dict) -> dict:
        initial = pending["initial"]
        merged = dict(initial)
        for key in ("to", "cc", "subject", "body", "attachments"):
            if key in final_values and final_values[key] is not None:
                merged[key] = final_values[key]
        original = pending["draft"]["attachments"]
        attach_text = merged.get("attachments")
        if not isinstance(attach_text, str):
            attach_text = ""
        if attach_text.strip() == str(initial.get("attachments", "")).strip():
            rels = [item["rel"] for item in original]
        else:
            rels = []
            for line in attach_text.splitlines():
                item = line.strip()
                if not item:
                    continue
                item = re.sub(r"\s*\(\d+\s*bytes\)\s*$", "", item).strip()
                if item:
                    rels.append(item)
        args = {
            "to": merged.get("to"),
            "cc": merged.get("cc"),
            "subject": merged.get("subject"),
            "body": merged.get("body"),
            "attachments": rels,
        }
        return self._validate_send_args(args)

    def _build_message(self, draft: dict):
        msg = EmailMessage()
        msg["From"] = self.config.address
        msg["To"] = ", ".join(draft["to"])
        if draft["cc"]:
            msg["Cc"] = ", ".join(draft["cc"])
        msg["Subject"] = draft["subject"]
        msg["Date"] = email.utils.formatdate(localtime=True)
        message_id = uuid.uuid4().hex + "@" + MESSAGE_ID_DOMAIN
        msg["Message-ID"] = f"<{message_id}>"
        msg.set_content(draft["body"], subtype="plain", charset="utf-8")
        for item in draft["attachments"]:
            with open(item["path"], "rb") as fh:
                data = fh.read()
            guessed, _encoding = mimetypes.guess_type(item["name"])
            if guessed and "/" in guessed:
                maintype, subtype = guessed.split("/", 1)
            else:
                maintype, subtype = "application", "octet-stream"
            msg.add_attachment(data, maintype=maintype, subtype=subtype, filename=item["name"])
        return msg, message_id

    def _smtp_send(self, draft: dict) -> str:
        """发一次：成功回 messageId；任何失败都回明确错误，不自动重试。"""
        if not self.config.smtp_configured():
            log_event("smtp_send", result="fail", code="email_servers_not_configured")
            raise EmailToolError("未发送邮件：" + UNKNOWN_DOMAIN_MESSAGE, "email_servers_not_configured")
        msg, message_id = self._build_message(draft)
        recipients = list(draft["to"]) + list(draft["cc"])
        connector = self._smtp_connector or default_smtp_connector
        try:
            conn = connector(self.config.smtp_host, self.config.smtp_port, self.config.smtp_implicit_tls)
        except Exception as exc:
            log_event("smtp_connect", result="fail", error=type(exc).__name__)
            raise EmailToolError("发信失败：无法连接 SMTP 服务器或连接超时。未发送，未自动重试。", "smtp_connect_failed")
        try:
            if not self.config.smtp_implicit_tls:
                conn.ehlo()
                conn.starttls(context=ssl.create_default_context())
                conn.ehlo()
            conn.login(self.config.address, self.config.auth_code)
            conn.send_message(msg, from_addr=self.config.address, to_addrs=recipients)
            try:
                conn.quit()
            except Exception:
                pass
        except smtplib.SMTPAuthenticationError as exc:
            log_event("smtp_send", result="fail", code="smtp_auth_failed", error=type(exc).__name__)
            raise EmailToolError(
                "发信失败：SMTP 登录被拒（授权码失效或未开启 SMTP 服务）。未发送，未自动重试。", "smtp_auth_failed"
            )
        except smtplib.SMTPRecipientsRefused as exc:
            log_event("smtp_send", result="fail", code="smtp_recipients_refused", error=type(exc).__name__)
            raise EmailToolError("发信失败：收件人被拒收或地址无效。未发送，未自动重试。", "smtp_recipients_refused")
        except smtplib.SMTPSenderRefused as exc:
            log_event("smtp_send", result="fail", code="smtp_sender_refused", error=type(exc).__name__)
            raise EmailToolError("发信失败：发件人被服务器拒收。未发送，未自动重试。", "smtp_sender_refused")
        except (smtplib.SMTPException, OSError, TimeoutError) as exc:
            log_event("smtp_send", result="fail", code="smtp_failed", error=type(exc).__name__)
            raise EmailToolError("发信失败：SMTP 服务器拒绝了本次发信或连接中断。未发送，未自动重试。", "smtp_failed")
        except Exception as exc:
            log_event("smtp_send", result="fail", code="smtp_failed", error=type(exc).__name__)
            raise EmailToolError("发信失败：SMTP 交互异常。未发送，未自动重试。", "smtp_failed")
        log_event("smtp_send", result="sent", message_id=message_id, attachments=len(draft["attachments"]))
        return message_id

    def handle_card_action(self, params: dict) -> dict:
        card_id = str(params.get("cardId") or "")
        decision = str(params.get("decision") or "")
        if decision not in ("confirm", "cancel", "timeout"):
            raise EmailToolError(f"未知的确认卡决定：{decision}", "invalid_argument")
        if decision == "cancel":
            self._pending_cards.pop(card_id, None)
            log_event("card_action", card_id=card_id, decision="cancel")
            return {"content": [{"type": "text", "text": "用户已取消发送邮件，未发送邮件。"}]}
        if decision == "timeout":
            self._pending_cards.pop(card_id, None)
            log_event("card_action", card_id=card_id, decision="timeout")
            return {"isError": True, "content": [{"type": "text", "text": "邮件确认卡片已超时过期，未发送邮件。"}]}
        # confirm
        if card_id in self._sent_cards:
            existing = self._sent_cards[card_id]
            log_event("card_action", card_id=card_id, decision="confirm", result="duplicate")
            return {"content": [{
                "type": "text",
                "text": f"该确认卡已发送过（messageId={existing}），未再次发送邮件。",
            }]}
        pending = self._pending_cards.pop(card_id, None)
        if pending is None:
            log_event("card_action", card_id=card_id, decision="confirm", result="not_found")
            return {"isError": True, "content": [{"type": "text", "text": "未发送邮件：确认卡不存在或已过期。"}]}
        final_values = params.get("finalValues")
        if not isinstance(final_values, dict):
            final_values = {}
        try:
            draft = self._final_to_draft(pending, final_values)
        except EmailToolError as exc:
            log_event("card_action", card_id=card_id, decision="confirm", result="invalid", code=exc.code)
            return {"isError": True, "content": [{"type": "text", "text": f"未发送邮件：{exc.message}"}]}
        try:
            message_id = self._smtp_send(draft)
        except EmailToolError as exc:
            log_event("card_action", card_id=card_id, decision="confirm", result="fail", code=exc.code)
            return {"isError": True, "content": [{"type": "text", "text": exc.message}]}
        self._sent_cards[card_id] = message_id
        log_event("card_action", card_id=card_id, decision="confirm", result="sent", message_id=message_id)
        return {"content": [{"type": "text", "text": f"邮件已发送（messageId={message_id}）。"}]}


# ── 工具清单（tools/list）────────────────────────────────────────────


TOOLS = [
    {
        "name": "list_emails",
        "description": (
            "列出邮箱某文件夹的邮件摘要（每封一行：uid、发件人、主题、时间、未读标记、有无附件、大小）。"
            "非交互工具，不出确认卡。调用时即时连接 IMAP 取数；同一会话 60 秒内重复调用命中缓存（cached: true）。"
            "folder 默认收件箱 INBOX；limit 默认 20、上限 50；before 为 uid 游标（只取 uid 小于它的更早邮件，用于分页）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "folder": {"type": "string", "description": "邮件文件夹名，默认 INBOX（收件箱）。"},
                "limit": {"type": "integer", "description": "最多返回多少封，默认 20，上限 50。", "minimum": 1, "maximum": 50},
                "unread_only": {"type": "boolean", "description": "只看未读邮件，默认 false。"},
                "before": {"type": "integer", "description": "uid 游标分页：只返回 uid 小于该值的更早邮件。", "minimum": 1},
            },
        },
    },
    {
        "name": "search_emails",
        "description": (
            "按关键词搜索邮件（主题 / 发件人 / 正文）。非交互工具，不出确认卡。"
            "优先服务端 IMAP 搜索（mode=server，CHARSET UTF-8）；服务器不接受中文关键词或拒绝时回落到本地过滤"
            "最近最多 200 封、单次搜索总耗时上限 20 秒（mode=local，返回里带 scanned 与截断说明）。"
            "60 秒内重复调用命中缓存（cached: true）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词（主题 / 发件人 / 正文）。"},
                "limit": {"type": "integer", "description": "最多返回多少封，默认 20，上限 50。", "minimum": 1, "maximum": 50},
                "max_chars": {"type": "integer", "description": "本地回落时单封正文参与匹配的截断上限，默认 2000。", "minimum": 1, "maximum": 50000},
            },
            "required": ["query"],
        },
    },
    {
        "name": "read_email",
        "description": (
            "读取单封邮件：头部（发件 / 收件 / 抄送 / 主题 / 时间）加纯文本正文；附件只列文件名与大小，不下载。"
            "非交互工具，不出确认卡。max_chars 为正文截断上限（默认 4000）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "uid": {"type": "integer", "description": "邮件 uid。", "minimum": 1},
                "max_chars": {"type": "integer", "description": "正文截断上限（字符），默认 4000。", "minimum": 1, "maximum": 50000},
            },
            "required": ["uid"],
        },
    },
    {
        "name": "send_email",
        "description": (
            "发送邮件（交互性工具）：必出 stand.mcp.card/v1 的 structured_confirm 确认卡，"
            "收件人 / 抄送 / 主题 / 正文 / 附件逐项可见可改；作者点「确认发送」后才会连接 SMTP 发一次，"
            "取消或超时一律回未发送；SMTP 失败回明确错误且不自动重试。"
            "入参上限：to 与 cc 各最多 20 项、subject ≤200 字、body ≤16384 字；"
            "attachments 为插件数据目录 attachments/ 内的相对路径清单，单附件 ≤5 MB、单封合计 ≤10 MB；"
            "超限在出卡前直接拒绝。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "to": {"type": "array", "items": {"type": "string"}, "maxItems": 20, "description": "收件人邮箱地址（最多 20 项）。"},
                "cc": {"type": "array", "items": {"type": "string"}, "maxItems": 20, "description": "抄送邮箱地址（可选，最多 20 项）。"},
                "subject": {"type": "string", "maxLength": 200, "description": "主题（≤200 字）。"},
                "body": {"type": "string", "maxLength": 16384, "description": "正文纯文本（≤16384 字）。"},
                "attachments": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选：附件目录（${PLUGIN_DATA}/attachments）内的相对路径清单；单附件 ≤5 MB、合计 ≤10 MB。",
                },
            },
            "required": ["to", "subject", "body"],
        },
    },
    {
        "name": "check_new_emails",
        "description": (
            "来信提醒的检测工具（非交互、不出确认卡）：入参 since_uid（首次为空或 0），"
            "返回 {uids, max_uid, uidvalidity}——uids 是比水位新的 uid 列表、max_uid 是当前最大 uid、"
            "uidvalidity 是邮箱给该文件夹的版本标识（变化说明 uid 重新编号、水位要重置）；"
            "只回这三项，不取头部与正文。"
            "将来由宿主的自动任务调用：宿主按本插件清单 extensions[\"org.nebflow/bot\"].events "
            "的声明预置事件触发型任务，按最小间隔到点调本工具；插件不存水位、不定时、"
            "不注册后台定时器、不轮询、不跑 IDLE。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "since_uid": {
                    "type": "integer",
                    "description": "上次已见的最大 uid（水位）；首次为空或 0。返回所有 uid > since_uid 的邮件。",
                    "minimum": 0,
                },
            },
        },
    },
]

TOOL_NAMES = {tool["name"] for tool in TOOLS}


# ── JSON-RPC 2.0 / MCP 帧处理 ────────────────────────────────────────


def _ok(req_id, result):
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _error(req_id, code: int, message: str):
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _handle_tools_call(req_id, params: dict, service: EmailService):
    name = params.get("name")
    args = params.get("arguments")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        return _error(req_id, -32602, "arguments must be an object")
    if name not in TOOL_NAMES:
        return _error(req_id, -32602, f"Unknown tool: {name}")
    try:
        if name == "list_emails":
            text = service.list_emails(args)
            return _ok(req_id, {"content": [{"type": "text", "text": text}]})
        if name == "search_emails":
            text = service.search_emails(args)
            return _ok(req_id, {"content": [{"type": "text", "text": text}]})
        if name == "read_email":
            text = service.read_email(args)
            return _ok(req_id, {"content": [{"type": "text", "text": text}]})
        if name == "check_new_emails":
            text = service.check_new_emails(args)
            return _ok(req_id, {"content": [{"type": "text", "text": text}]})
        if name == "send_email":
            result = service.send_email(args)
            return _ok(req_id, result)
        return _error(req_id, -32602, f"Unknown tool: {name}")
    except EmailToolError as exc:
        log_event("tool_error", tool=name, code=exc.code)
        return _ok(req_id, {"isError": True, "content": [{"type": "text", "text": exc.message}]})
    except Exception as exc:
        # 兜底：绝不把底层异常原文（可能含地址/回执）透给模型或日志。
        log_event("tool_error", tool=name, code=type(exc).__name__)
        return _ok(req_id, {
            "isError": True,
            "content": [{"type": "text", "text": "邮件工具执行失败（内部错误），未完成操作，请稍后重试。"}],
        })


def _handle_card_action(req_id, params: dict, service: EmailService):
    try:
        result = service.handle_card_action(params)
        return _ok(req_id, result)
    except EmailToolError as exc:
        return _error(req_id, -32602, exc.message)
    except Exception as exc:
        log_event("card_action_error", code=type(exc).__name__)
        return _ok(req_id, {
            "isError": True,
            "content": [{"type": "text", "text": "确认卡动作处理失败（内部错误），请以发件箱核对，插件不会重发。"}],
        })


def handle_request(req: dict, service: EmailService):
    """处理一帧请求；通知帧返回 None（不打响应帧）。"""
    method = req.get("method")
    if method == "notifications/initialized":
        return None
    req_id = req.get("id")
    if req_id is None:
        return None
    params = req.get("params")
    if not isinstance(params, dict):
        params = {}
    if method == "initialize":
        return _ok(req_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
    if method == "tools/list":
        return _ok(req_id, {"tools": TOOLS})
    if method == "tools/call":
        return _handle_tools_call(req_id, params, service)
    if method == "mcp/card_action":
        return _handle_card_action(req_id, params, service)
    return _error(req_id, -32601, f"Method not found: {method}")


def run_stdio(stream_in, stream_out, service: EmailService) -> None:
    for line in stream_in:
        text = line.strip()
        if not text:
            continue
        try:
            req = json.loads(text)
        except Exception:
            continue
        if not isinstance(req, dict):
            continue
        resp = handle_request(req, service)
        if resp is None:
            continue
        stream_out.write(json.dumps(resp, ensure_ascii=False) + "\n")
        stream_out.flush()


def main() -> int:
    try:
        config = EmailConfig.from_env()
    except ConfigError as exc:
        sys.stderr.write(f"email-plugin 启动失败（fail-closed）：{exc}\n")
        sys.stderr.flush()
        return 2
    service = EmailService(config)
    log_event("startup", server=SERVER_NAME, version=SERVER_VERSION, imap_host=config.imap_host, smtp_host=config.smtp_host)
    run_stdio(sys.stdin, sys.stdout, service)
    return 0


if __name__ == "__main__":
    sys.exit(main())
