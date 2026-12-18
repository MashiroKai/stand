#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地假 IMAP / SMTP 服务端（纯标准库，仅测试用）。

绑 127.0.0.1 的临时端口，讲真实的 IMAP4rev1 / SMTP 文本协议子集，
让 email_mcp_server.py 里经 imaplib / smtplib 的连接代码按原样跑通
（测试里注入明文连接器；生产路径只用 TLS，另有用例钉住默认连接器）。

不加密、不联网、不落盘；所有数据都在内存里。
"""

from __future__ import annotations

import base64
import re
import socketserver
import threading
from dataclasses import dataclass, field
from email.message import EmailMessage


@dataclass
class FakeMessage:
    uid: int
    subject: str
    sender: str
    body_text: str = ""
    body_html: str = ""
    to: str = "alice@example.test"
    cc: str = ""
    date: str = "Fri, 18 Dec 2026 09:00:00 +0800"
    attachments: list = field(default_factory=list)  # [(filename, bytes)]
    flags: set = field(default_factory=set)

    def header_bytes(self, fields=None) -> bytes:
        msg = EmailMessage()
        msg["From"] = self.sender
        msg["To"] = self.to
        if self.cc:
            msg["Cc"] = self.cc
        msg["Subject"] = self.subject
        msg["Date"] = self.date
        msg["MIME-Version"] = "1.0"
        if self.attachments:
            ctype = f'multipart/mixed; boundary="b-{self.uid}"'
        elif self.body_html and not self.body_text:
            ctype = 'text/html; charset="utf-8"'
        else:
            ctype = 'text/plain; charset="utf-8"'
        msg["Content-Type"] = ctype
        raw = msg.as_bytes()
        if not fields:
            return raw
        wanted = {f.lower() for f in fields}
        head, _sep, _tail = raw.partition(b"\r\n\r\n")
        kept = []
        current = None
        for line in head.split(b"\r\n"):
            if line[:1] in (b" ", b"\t") and current is not None:
                if current in wanted:
                    kept.append(line)
                continue
            name = line.split(b":", 1)[0].decode("ascii", "replace").lower()
            current = name
            if name in wanted:
                kept.append(line)
        return b"\r\n".join(kept) + b"\r\n\r\n"

    def raw_size(self) -> int:
        return len(self.header_bytes()) + len(self.body_bytes())

    def body_bytes(self) -> bytes:
        if self.attachments:
            parts = [self.header_bytes()]
            return b"".join(parts) + self._text_part_bytes()
        return self._text_part_bytes()

    def _text_part_bytes(self) -> bytes:
        if self.body_html and not self.body_text:
            return self.body_html.encode("utf-8")
        return self.body_text.encode("utf-8")

    def bodystructure(self) -> str:
        if not self.attachments:
            if self.body_html and not self.body_text:
                return (
                    '("text" "html" ("charset" "utf-8") NIL NIL "7bit" '
                    f"{len(self._text_part_bytes())} 1 NIL NIL NIL NIL)"
                )
            return (
                '("text" "plain" ("charset" "utf-8") NIL NIL "7bit" '
                f"{len(self._text_part_bytes())} 1 NIL NIL NIL NIL)"
            )
        children = []
        if self.body_html and not self.body_text:
            children.append(
                '("text" "html" ("charset" "utf-8") NIL NIL "7bit" '
                f"{len(self._text_part_bytes())} 1)"
            )
        else:
            children.append(
                '("text" "plain" ("charset" "utf-8") NIL NIL "7bit" '
                f"{len(self._text_part_bytes())} 1)"
            )
        for name, payload in self.attachments:
            encoded = base64.b64encode(payload)
            safe_name = name.replace("\\", "\\\\").replace('"', '\\"')
            children.append(
                f'("application" "octet-stream" ("name" "{safe_name}") NIL NIL "base64" '
                f'{len(encoded)} NIL ("attachment" ("filename" "{safe_name}")) NIL NIL)'
            )
        return "(" + " ".join(children) + f' "mixed" ("boundary" "b-{self.uid}"))'

    def part_payload(self, path: str):
        if not self.attachments:
            return self._text_part_bytes() if path == "1" else None
        if path == "1":
            return self._text_part_bytes()
        try:
            index = int(path)
        except ValueError:
            return None
        if 2 <= index <= len(self.attachments) + 1:
            _name, payload = self.attachments[index - 2]
            return base64.b64encode(payload)
        return None


class FakeImapState:
    def __init__(self, messages=None, username="", password="", utf8_supported=True, uidvalidity=1):
        self.messages = sorted(list(messages or []), key=lambda m: m.uid)
        self.username = username
        self.password = password
        self.utf8_supported = utf8_supported
        self.uidvalidity = uidvalidity
        self.lock = threading.Lock()
        self.connections = 0
        self.commands = []
        self.search_count = 0
        self.body_fetch_commands = []
        self.selected_folders = []

    def find(self, uid):
        for msg in self.messages:
            if msg.uid == uid:
                return msg
        return None

    def record(self, line: str):
        with self.lock:
            self.commands.append(line)

    def record_body_fetch(self, line: str):
        with self.lock:
            self.body_fetch_commands.append(line)


def _tokenize(text: str):
    """把带引号的参数串切成 token（去引号、处理反斜杠转义）。"""
    tokens = []
    i = 0
    n = len(text)
    while i < n:
        while i < n and text[i] in " \t":
            i += 1
        if i >= n:
            break
        if text[i] == '"':
            i += 1
            buf = []
            while i < n and text[i] != '"':
                if text[i] == "\\" and i + 1 < n:
                    i += 1
                buf.append(text[i])
                i += 1
            i += 1
            tokens.append("".join(buf))
        else:
            start = i
            while i < n and text[i] not in " \t":
                i += 1
            tokens.append(text[start:i])
    return tokens


def _split_literal(line: str):
    """行尾 {n} 字面量标记 → (去掉标记的行, n 或 None)。"""
    match = re.search(r"\{(\d+)\}$", line.strip())
    if not match:
        return line, None
    return line[: match.start()].rstrip(), int(match.group(1))


class _ImapHandler(socketserver.StreamRequestHandler):
    state: FakeImapState = None  # set by server class

    def setup(self):
        super().setup()
        with self.state.lock:
            self.state.connections += 1
        self.selected = None
        self.authenticated = False
        self.literal = None
        self.wfile.write(b"* OK [CAPABILITY IMAP4rev1] fake IMAP ready\r\n")
        self.wfile.flush()

    def _send(self, text: str):
        self.wfile.write(text.encode("utf-8"))
        self.wfile.flush()

    def handle(self):
        while True:
            raw = self.rfile.readline()
            if not raw:
                break
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if not line:
                continue
            self.state.record(line)
            head, literal_size = _split_literal(line)
            literal = None
            if literal_size is not None:
                self._send("+ Ready for literal data\r\n")
                literal = self.rfile.read(literal_size)
                self.rfile.readline()  # trailing CRLF after literal
            if not self._dispatch(head, literal):
                break

    def _dispatch(self, head: str, literal):
        parts = head.split(" ", 2)
        tag = parts[0]
        command = parts[1].upper() if len(parts) > 1 else ""
        rest = parts[2] if len(parts) > 2 else ""
        if command == "UID":
            sub_parts = rest.split(" ", 1)
            sub = sub_parts[0].upper()
            sub_rest = sub_parts[1] if len(sub_parts) > 1 else ""
            if sub == "SEARCH":
                self._uid_search(tag, sub_rest, literal)
                return True
            if sub == "FETCH":
                self._uid_fetch(tag, sub_rest)
                return True
            self._send(f"{tag} BAD unknown UID command\r\n")
            return True
        if command == "LOGIN":
            tokens = _tokenize(rest)
            if len(tokens) >= 2 and tokens[0] == self.state.username and tokens[1] == self.state.password:
                self.authenticated = True
                self._send(f"{tag} OK LOGIN completed\r\n")
            else:
                self._send(f"{tag} NO [AUTHENTICATIONFAILED] Authentication failed\r\n")
            return True
        if command == "CAPABILITY":
            self._send(f"* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n{tag} OK CAPABILITY completed\r\n")
            return True
        if command in ("SELECT", "EXAMINE"):
            tokens = _tokenize(rest)
            mailbox = tokens[0] if tokens else "INBOX"
            if mailbox.upper() != "INBOX" and not mailbox.upper().startswith("WORK"):
                self._send(f"{tag} NO Mailbox does not exist\r\n")
                return True
            self.selected = mailbox
            with self.state.lock:
                self.state.selected_folders.append(mailbox)
            count = len(self.state.messages)
            max_uid = self.state.messages[-1].uid if self.state.messages else 0
            self._send(
                f"* {count} EXISTS\r\n"
                f"* OK [UIDVALIDITY {self.state.uidvalidity}] UIDs valid\r\n"
                f"* OK [UIDNEXT {max_uid + 1}] Predicted next UID\r\n"
                "* FLAGS (\\Seen \\Answered \\Flagged)\r\n"
                f"{tag} OK [READ-ONLY] {command} completed\r\n"
            )
            return True
        if command == "LOGOUT":
            self._send(f"* BYE fake IMAP logging out\r\n{tag} OK LOGOUT completed\r\n")
            return False
        if command == "NOOP":
            self._send(f"{tag} OK NOOP completed\r\n")
            return True
        if command == "CLOSE":
            self._send(f"{tag} OK CLOSE completed\r\n")
            return True
        if command == "LOGOUT":
            return False
        self._send(f"{tag} BAD unknown command {command}\r\n")
        return True

    def _uid_search(self, tag: str, rest: str, literal):
        with self.state.lock:
            self.state.search_count += 1
        tokens = _tokenize(rest)
        if literal is not None:
            tokens.append(literal.decode("utf-8", "replace"))
        if "CHARSET" in [t.upper() for t in tokens]:
            if not self.state.utf8_supported:
                self._send(f"{tag} BAD [BADCHARSET] CHARSET UTF-8 not supported\r\n")
                return
            # 去掉 CHARSET <name>
            idx = [t.upper() for t in tokens].index("CHARSET")
            tokens = tokens[:idx] + tokens[idx + 2:]
        uids = [m.uid for m in self.state.messages]
        if tokens:
            key = tokens[0].upper()
            if key == "UNSEEN":
                uids = [m.uid for m in self.state.messages if "\\Seen" not in m.flags]
            elif key == "ALL":
                pass
            elif key in ("SUBJECT", "FROM", "BODY"):
                needle = tokens[1].lower() if len(tokens) > 1 else ""
                matched = []
                for msg in self.state.messages:
                    if key == "SUBJECT":
                        hay = msg.subject.lower()
                    elif key == "FROM":
                        hay = msg.sender.lower()
                    else:
                        hay = msg.body_text.lower()
                    if needle in hay:
                        matched.append(msg.uid)
                uids = matched
            elif key == "UID":
                # UID n:* 之类（本插件实现未用，留作兼容）
                pass
            else:
                uids = []
        self._send(f"* SEARCH {' '.join(str(u) for u in uids)}\r\n{tag} OK SEARCH completed\r\n")

    def _uid_fetch(self, tag: str, rest: str):
        parts = rest.split(" ", 1)
        if len(parts) < 2:
            self._send(f"{tag} BAD FETCH arguments missing\r\n")
            return
        try:
            uid = int(parts[0])
        except ValueError:
            self._send(f"{tag} BAD invalid UID\r\n")
            return
        items = parts[1].strip()
        msg = self.state.find(uid)
        if msg is None:
            self._send(f"{tag} OK FETCH completed\r\n")
            return
        upper_items = items.upper()
        part_match = re.search(r"BODY\.PEEK\[(\d+(?:\.\d+)*)\]", items, re.IGNORECASE)
        if part_match:
            path = part_match.group(1)
            self.state.record_body_fetch(f"UID FETCH {uid} BODY.PEEK[{path}]")
            payload = msg.part_payload(path)
            if payload is None:
                self._send(f"{tag} OK FETCH completed\r\n")
                return
            self.wfile.write(f"* 1 FETCH (BODY[{path}] {{{len(payload)}}}\r\n".encode("utf-8"))
            self.wfile.write(payload)
            self.wfile.write(f")\r\n{tag} OK FETCH completed\r\n".encode("utf-8"))
            self.wfile.flush()
            return
        flags = " ".join(sorted(msg.flags))
        meta = [f"UID {msg.uid}", f"FLAGS ({flags})", f"RFC822.SIZE {msg.raw_size()}"]
        if "BODYSTRUCTURE" in upper_items:
            meta.append(f"BODYSTRUCTURE {msg.bodystructure()}")
        if "HEADER.FIELDS" in upper_items:
            field_match = re.search(r"HEADER\.FIELDS \(([^)]*)\)", items, re.IGNORECASE)
            fields = field_match.group(1).split() if field_match else None
            header_bytes = msg.header_bytes(fields)
            label = f"BODY[HEADER.FIELDS ({' '.join(fields or [])})]"
        else:
            header_bytes = msg.header_bytes()
            label = "BODY[HEADER]"
        self.state.record_body_fetch(f"UID FETCH {uid} {label}")
        self.wfile.write(
            f"* 1 FETCH ({' '.join(meta)} {label} {{{len(header_bytes)}}}\r\n".encode("utf-8")
        )
        self.wfile.write(header_bytes)
        self.wfile.write(f")\r\n{tag} OK FETCH completed\r\n".encode("utf-8"))
        self.wfile.flush()


class FakeImapServer:
    def __init__(self, state: FakeImapState):
        self.state = state

        handler = type("BoundImapHandler", (_ImapHandler,), {"state": state})
        self._server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)

    def start(self):
        self._thread.start()
        return self

    @property
    def port(self) -> int:
        return self._server.server_address[1]

    def stop(self):
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


class FakeSmtpState:
    def __init__(self, username="", password="", fail_auth=False, fail_recipients=False):
        self.username = username
        self.password = password
        self.fail_auth = fail_auth
        self.fail_recipients = fail_recipients
        self.lock = threading.Lock()
        self.connections = 0
        self.messages = []  # [{"from": str, "to": [str], "data": bytes}]
        self.command_log = []

    def record(self, line: str):
        with self.lock:
            self.command_log.append(line)


class _SmtpHandler(socketserver.StreamRequestHandler):
    state: FakeSmtpState = None

    def setup(self):
        super().setup()
        with self.state.lock:
            self.state.connections += 1
        self.mail_from = None
        self.rcpt_to = []
        self.wfile.write(b"220 fake SMTP ready\r\n")
        self.wfile.flush()

    def _send(self, text: str):
        self.wfile.write(text.encode("utf-8"))
        self.wfile.flush()

    def _readline(self) -> str:
        raw = self.rfile.readline()
        return raw.decode("utf-8", "replace").rstrip("\r\n")

    def handle(self):
        while True:
            line = self._readline()
            if not line:
                break
            self.state.record(line)
            upper = line.upper()
            if upper.startswith("EHLO") or upper.startswith("HELO"):
                self._send("250-fake SMTP\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n")
            elif upper.startswith("AUTH PLAIN"):
                payload = line[10:].strip()
                if not payload:
                    self._send("334 \r\n")
                    payload = self._readline().strip()
                try:
                    decoded = base64.b64decode(payload).decode("utf-8", "replace")
                except Exception:
                    decoded = ""
                parts = decoded.split("\x00")
                user = parts[1] if len(parts) > 2 else ""
                password = parts[2] if len(parts) > 2 else ""
                if self._auth_ok(user, password):
                    self._send("235 2.7.0 Authentication successful\r\n")
                else:
                    self._send("535 5.7.8 Authentication failed\r\n")
            elif upper.startswith("AUTH LOGIN"):
                self._send("334 VXNlcm5hbWU6\r\n")
                user = base64.b64decode(self._readline().strip() or b"").decode("utf-8", "replace")
                self._send("334 UGFzc3dvcmQ6\r\n")
                password = base64.b64decode(self._readline().strip() or b"").decode("utf-8", "replace")
                if self._auth_ok(user, password):
                    self._send("235 2.7.0 Authentication successful\r\n")
                else:
                    self._send("535 5.7.8 Authentication failed\r\n")
            elif upper.startswith("MAIL FROM:"):
                self.mail_from = line[10:].strip().strip("<>")
                self.rcpt_to = []
                self._send("250 OK\r\n")
            elif upper.startswith("RCPT TO:"):
                rcpt = line[8:].strip().strip("<>")
                if self.state.fail_recipients:
                    self._send(f"550 5.1.1 <{rcpt}>: Recipient address rejected: User unknown\r\n")
                else:
                    self.rcpt_to.append(rcpt)
                    self._send("250 OK\r\n")
            elif upper == "DATA":
                self._send("354 End data with <CR><LF>.<CR><LF>\r\n")
                chunks = []
                while True:
                    raw = self.rfile.readline()
                    if not raw:
                        break
                    if raw in (b".\r\n", b".\n"):
                        break
                    if raw.startswith(b".."):
                        raw = raw[1:]
                    chunks.append(raw)
                data = b"".join(chunks)
                with self.state.lock:
                    self.state.messages.append({
                        "from": self.mail_from,
                        "to": list(self.rcpt_to),
                        "data": data,
                    })
                self._send("250 2.0.0 OK queued\r\n")
            elif upper.startswith("RSET"):
                self.mail_from = None
                self.rcpt_to = []
                self._send("250 OK\r\n")
            elif upper.startswith("NOOP"):
                self._send("250 OK\r\n")
            elif upper.startswith("QUIT"):
                self._send("221 Bye\r\n")
                break
            elif upper.startswith("STARTTLS"):
                self._send("454 TLS not available on fake SMTP\r\n")
            else:
                self._send("502 Command not implemented\r\n")

    def _auth_ok(self, user: str, password: str) -> bool:
        if self.state.fail_auth:
            return False
        return user == self.state.username and password == self.state.password


class FakeSmtpServer:
    def __init__(self, state: FakeSmtpState):
        self.state = state

        handler = type("BoundSmtpHandler", (_SmtpHandler,), {"state": state})
        self._server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)

    def start(self):
        self._thread.start()
        return self

    @property
    def port(self) -> int:
        return self._server.server_address[1]

    def stop(self):
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)
