#!/usr/bin/env python3
"""bot-creator 的 REST 客户端（纯 stdlib，零第三方依赖）。

会话侧的**唯一写口**：把 SKILL.md 的每一步翻译成本机引擎的正式 REST 调用。
鉴权与端口复用本机既有口径（`$STAND_GATEWAY_PORT` + `<home>/auth.json`），
不新增任何旁路——本脚本不读也不写 `bots.json` / `Soul.md` 本身，理由见
`BotStore` 的 mtime 缓存与稀疏键纪律（直写会与引擎缓存漂移）。

用法：
  python3 scripts/bot_api.py [--port N] [--home DIR] [--json] <verb> [选项]
  （Windows 上只有 `py` / `python` 时，把命令里的 python3 换成 `py -3` 或 `python`
    —— 取哪个见 SKILL 第 0 步的探测片段；本脚本内部不起任何子进程，不会自己再拉解释器）

verbs：
  preflight                   第 0 步：一条命令同时查运行时（Python ≥3.8）与引擎可达
  plugins                     可绑给 Bot 的插件（引擎清单里 type=bot 的）
  projects                    已挂载项目
  list                        现有 Bot（创建前查重名用）
  create --name N ...         建 Bot（可一并写 soul / 头像 / 插件 / 项目）
  update <id> ...             改已建 Bot（只改给了的字段）
  soul <id> --file P          写 soul
  avatar <id> --file P        写头像
  get <id>                    回读（bot + soul）

退出码（普通 verb）：0 成功；1 本地前置失败（文件/鉴权/参数/用法错）；2 引擎拒绝（原文透出）；
3 连不上引擎。
退出码（preflight，与 B4 pet-creator 同一套）：0 全部就绪；2 有缺项；4 连不上引擎或没有令牌
（仍会打印运行时那一行读数）。
"""

import argparse
import base64
import json
import os
import sys
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

# 引擎头像硬限（BotRoutes.MaxAvatarBytes）：200 * 1024 字节，解码后计。
AVATAR_LIMIT = 200 * 1024
# 品牌缺省端口（stand 构建 = 6138；个例以 env / 配置为准）。
DEFAULT_PORT = 6138

VERBS = ("preflight", "plugins", "projects", "list", "create", "update", "soul", "avatar", "get")

# 自己的绝对路径 —— soul 写失败时给用户的重试命令必须能**照抄就运行**（实测教训：
# 只写 `bot_api.py soul <id> --file <soul 文件>` 的话，脚本名和文件名都是占位符，
# 用户照抄跑不起来）。
SCRIPT_PATH = Path(__file__).resolve()

# 第 0 步环境自检的判据与文案（与 B4 `pet-creator/scripts/pet_apply.py` 同一套：
# 解释器序 python3 → py -3 → python、版本 ≥ 3.8、退出码 0/2/4、缺项文案逐句对齐）。
# 唯一改写的是括号里的**工具名**——B5 建的是 Bot，不是切帧，跟用户说「切帧工具」
# 会把他带到别的功能上去；其余字句与 B4 逐字相同。
PYTHON_MIN = (3, 8)
PYTHON_MISSING_LINES = [
    "这台机器上没有可用的 Python 3.8+（建 Bot 的小工具要用它，本期已知限制）。",
    "Windows：去 https://www.python.org/downloads/windows/ 装 Python 3.8+（安装时勾选 Add python.exe to PATH）；",
    "macOS / Linux：装 python3 即可。装好后再回来说一声就能继续。",
]


class Fail(Exception):
    """带退出码的可读失败：消息即用户面文案，由 main 打印到 stderr。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class UsageParser(argparse.ArgumentParser):
    """用法错落在退出码 1，不冒充「引擎拒绝（2）」。

    实测教训：`get <id> --json`（旗标写在 verb 后面）被 argparse 判
    unrecognized arguments 并 exit 2 —— 与「引擎拒绝」同码，读文档的会话会把
    用法错当成引擎拒。用法错是本地错。
    """

    def error(self, message):
        raise Fail(1, "%s\n%s" % (message, self.format_usage().strip()))


# ── 实例解析（端口 / 数据根 / 令牌）───────────────────────────────────────


def resolve_home(explicit=None):
    if explicit:
        return Path(explicit)
    for var in ("STAND_HOME", "NEBFLOW_HOME"):
        val = os.environ.get(var)
        if val and val.strip():
            return Path(val.strip())
    return Path.home() / ".stand"


def resolve_port(explicit, home):
    """--port > $STAND_GATEWAY_PORT > $NEBFLOW_GATEWAY_PORT > <home>/stand.json > 品牌缺省。"""
    if explicit:
        return int(explicit)
    for var in ("STAND_GATEWAY_PORT", "NEBFLOW_GATEWAY_PORT"):
        val = os.environ.get(var)
        if val and val.strip().isdigit():
            return int(val.strip())
    for name in ("stand.json", "nebflow.json"):
        cfg_path = home / name
        if not cfg_path.is_file():
            continue
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        port = cfg.get("port") if isinstance(cfg, dict) else None
        if isinstance(port, int):
            return port
    return DEFAULT_PORT


def resolve_token(home):
    token_path = home / "auth.json"
    if not token_path.is_file():
        raise Fail(
            1,
            f"找不到实例的鉴权文件：{token_path}\n"
            "  · 用 --home 指定那个实例的数据根（引擎的 --home / STAND_HOME），或者\n"
            "  · 先确认引擎在跑（端口用 --port / $STAND_GATEWAY_PORT 指定）。",
        )
    try:
        parsed = json.loads(token_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        parsed = None
    # auth.json 有两种形状：裸令牌字符串（旧构建），或对象 {version, token, accountSub,
    # boundRoot}（feat/base 2026-12 起的新构建）——两种都要取得出令牌。
    token = None
    if isinstance(parsed, str):
        token = parsed
    elif isinstance(parsed, dict):
        field = parsed.get("token")
        if isinstance(field, str):
            token = field
    if not isinstance(token, str) or not token.strip():
        raise Fail(1, f"鉴权文件内容取不出令牌（既不是字符串也没有 token 字段）：{token_path}（删掉它让引擎重新生成，或换 --home）。")
    return token.strip()


# ── 输入面（列表参数 / 头像文件）──────────────────────────────────────────


def parse_list(raw):
    """'a, b,,a' -> ['a', 'b']（去空、去重、保序）。"""
    if not raw:
        return []
    seen, out = set(), []
    for part in str(raw).split(","):
        item = part.strip()
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def sniff_mime(data):
    """按字节判 PNG / JPEG / WebP —— 引擎的 data-URL 正则只收这三种。"""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def avatar_data_url(path_str):
    path = Path(path_str)
    if not path.is_file():
        raise Fail(1, f"头像文件不存在或不是普通文件：{path}")
    data = path.read_bytes()
    if not data:
        raise Fail(1, f"头像文件是空的：{path}")
    if len(data) > AVATAR_LIMIT:
        raise Fail(
            1,
            f"头像太大：{path.name} 有 {len(data) / 1024:.0f}KB，上限是 200KB（引擎硬限，换不了）。\n"
            "  · 先把它裁成方块并缩到 256×256 左右再发给我（画图/预览工具「另存为」就行），或者\n"
            "  · 这次先不配头像（用默认头像），建好后在 Bot 资料卡里随时能换。",
        )
    mime = sniff_mime(data)
    if mime is None:
        raise Fail(
            1,
            f"头像格式不支持：{path.name} 不是 PNG / JPEG / WebP（引擎只收这三种）。\n"
            "  · 转成 png / jpg / webp 再发给我。",
        )
    return "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii"))


def read_text_arg(path_str, text_arg, what):
    """--file 优先，其次 --text；两者都没有返回 None。"""
    if path_str:
        path = Path(path_str)
        if not path.is_file():
            raise Fail(1, f"{what} 文件不存在或不是普通文件：{path}")
        content = path.read_text(encoding="utf-8")
    elif text_arg is not None:
        content = text_arg
    else:
        return None
    if not content.strip():
        raise Fail(1, f"{what} 是空的——写点东西再交（哪怕两行）。")
    return content


# ── HTTP 面 ───────────────────────────────────────────────────────────────


class Api:
    def __init__(self, port, token, timeout=30):
        self.base = "http://127.0.0.1:%d/api" % port
        self.token = token
        self.timeout = timeout

    def call(self, method, path, body=None):
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self.token,
                "Content-Type": "application/json; charset=utf-8",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", "replace")
                return json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", "replace")
            detail = raw.strip()
            hint = ""
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    detail = parsed.get("error") or parsed.get("message") or detail
            except ValueError:
                # 非 JSON 响应大概率是打到了别的东西上（端口被别的服务占着）。原样贴
                # HTML 会把几 KB 噪音甩给用户 —— 截断，并补一句指向端口的提示。
                detail = shorten(detail, 300)
                hint = (
                    "\n  · 这个端口回的不是引擎 JSON，端口很可能指到了别的东西；"
                    "确认 --port / $STAND_GATEWAY_PORT 是本实例的端口。"
                )
            if exc.code == 403:
                # 403 = 令牌对不上这个实例（打到了另一个数据根的引擎）。用户面最容易
                # 看错成「引擎坏了」，其实只是 --home / --port 指错了。
                hint += (
                    "\n  · 这是令牌对不上：端口那个实例和 --home / $STAND_HOME 指的不是同一个数据根。"
                    "把两者对齐到同一个实例再试。"
                )
            raise Fail(2, f"引擎拒绝（HTTP {exc.code}）：{detail}{hint}")
        except urllib.error.URLError as exc:
            raise Fail(
                3,
                f"连不上本机引擎 {self.base}：{exc.reason}\n"
                "  · 引擎没在跑，或者端口不对（--port / $STAND_GATEWAY_PORT）。",
            )


# ── 输出面（人读）────────────────────────────────────────────────────────

PLUGIN_DESC_MAX = 80


def shorten(text, limit=PLUGIN_DESC_MAX):
    flat = " ".join(str(text or "").split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


def fmt_list(items, empty="无"):
    return "、".join(items) if items else empty


def describe(bot, soul=None):
    plugins = bot.get("plugins") or []
    projects = bot.get("projectIds") or []
    avatar = "已设置" if bot.get("avatarUrl") else "默认头像"
    lines = [
        "名字：%s%s" % (bot.get("name") or "（无名）", "（默认 Bot）" if bot.get("isDefault") else ""),
        "id：%s" % (bot.get("id") or "?"),
        "介绍：%s" % (bot.get("intro") or "（还没有）"),
        "头像：%s" % avatar,
        "插件：%s" % fmt_list(plugins),
        "项目：%s" % fmt_list(projects),
    ]
    if soul is not None:
        body = soul.strip()
        if body:
            preview = shorten(" ".join(body.split()), 80)
            lines.append("soul：已写 %d 字（开头：%s）" % (len(body), preview))
        else:
            lines.append("soul：（还没写）")
    return "\n".join(lines)


# ── verbs ────────────────────────────────────────────────────────────────


def cmd_plugins(api, args, out):
    data = api.call("GET", "/plugins?type=bot")
    if args.json:
        out(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    items = data.get("plugins") or []
    usable = [p for p in items if p.get("trusted", True) and not p.get("blocked")]
    if not usable:
        out(
            "现在没有可绑给 Bot 的插件（只有 bot 型插件能绑，设置页装了才会有）。\n"
            "→ 跳过绑定，其余照建；之后装了再来绑。"
        )
        return 0
    out("可绑给 Bot 的插件（只能是这些，别自己编名字）：")
    for p in usable:
        out("  · %s  %s  %s" % (p.get("name"), p.get("version") or "", shorten(p.get("description"))))
    return 0


def cmd_projects(api, args, out):
    data = api.call("GET", "/projects")
    if args.json:
        out(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    items = data.get("projects") or []
    if not items:
        out("现在没有已挂载的项目。\n→ 跳过项目绑定，其余照建。")
        return 0
    out("已挂载的项目（只能是这些）：")
    for p in items:
        tail = "" if p.get("local", True) else "（远端设备 %s）" % (p.get("device") or "?")
        out("  · %s%s  %s" % (p.get("name"), tail, shorten(p.get("description"), 60)))
    return 0


def cmd_list(api, args, out):
    data = api.call("GET", "/bots")
    bots = data.get("bots") or []
    if args.json:
        out(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    if not bots:
        out("现在一个 Bot 都没有。")
        return 0
    out("现有 Bot（建之前先看一眼有没有同名的）：")
    for bot in bots:
        out(
            "  · %s  id=%s%s  %s"
            % (bot.get("name"), bot.get("id"), "（默认）" if bot.get("isDefault") else "",
               shorten(bot.get("intro"), 40))
        )
    return 0


def _payload_from_args(args, include_name):
    body = {}
    if include_name and args.name is not None:
        body["name"] = args.name
    if args.intro is not None:
        body["intro"] = args.intro
    if args.plugins is not None:
        body["plugins"] = parse_list(args.plugins)
    if args.projects is not None:
        body["projectIds"] = parse_list(args.projects)
    if args.avatar:
        body["avatarDataUrl"] = avatar_data_url(args.avatar)
    return body


def cmd_create(api, args, out):
    name = (args.name or "").strip()
    if not name:
        raise Fail(1, "建 Bot 必须有名字：--name <名字>（先问用户，别自己编）。")
    soul = read_text_arg(args.soul_file, args.soul_text, "soul")
    body = _payload_from_args(args, include_name=True)
    data = api.call("POST", "/bots", body)
    bot = data.get("bot") or {}
    bot_id = bot.get("id")
    if not bot_id:
        raise Fail(2, "引擎返回里没有 bot.id —— 建没建成都不知道，先 `list` 看一眼再说。")

    warnings = []
    if soul is not None:
        try:
            api.call("PUT", "/bots/%s/soul" % bot_id, {"content": soul})
        except Fail as exc:
            # 补写命令里的解释器用 sys.executable 的**字面路径**（此刻正在跑的就是它），
            # 不写死 `python3` —— 只有 `py -3` / `python` 的 Windows 机器照抄会跑不起来。
            interp = sys.executable or "python3"
            if args.soul_file:
                retry = '"%s" "%s" soul %s --file "%s"' % (
                    interp, SCRIPT_PATH, bot_id, Path(args.soul_file).resolve())
            else:
                retry = '"%s" "%s" soul %s --text "<同一段 soul>"' % (interp, SCRIPT_PATH, bot_id)
            warnings.append("soul 没写进去：%s\n  补写（不会新建 Bot）：%s" % (exc.message, retry))

    if args.json:
        out(json.dumps({"bot": bot, "soulWritten": soul is not None and not warnings}, ensure_ascii=False, indent=2))
        return 0

    out("已创建 Bot：%s  id=%s" % (bot.get("name") or name, bot_id))
    out(describe(bot, None if warnings else soul))
    if warnings:
        for w in warnings:
            out("⚠ " + w)
    return 0


def cmd_update(api, args, out):
    body = _payload_from_args(args, include_name=True)
    if not body:
        raise Fail(1, "什么都没给：至少要 --name / --intro / --plugins / --projects / --avatar 里的一项。")
    data = api.call("PUT", "/bots/%s" % args.bot_id, body)
    bot = data.get("bot") or {}
    if args.json:
        out(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    out("已更新：")
    out(describe(bot))
    return 0


def cmd_soul(api, args, out):
    content = read_text_arg(args.file, args.text, "soul")
    if content is None:
        raise Fail(1, "写 soul 要给内容：--file <路径>（推荐）或 --text <一段话>。")
    api.call("PUT", "/bots/%s/soul" % args.bot_id, {"content": content})
    if args.json:
        out(json.dumps({"botId": args.bot_id, "chars": len(content.strip())}, ensure_ascii=False))
        return 0
    out("soul 已写入：%s（%d 字）" % (args.bot_id, len(content.strip())))
    return 0


def cmd_avatar(api, args, out):
    data = api.call("PUT", "/bots/%s/avatar" % args.bot_id, {"dataUrl": avatar_data_url(args.file)})
    if args.json:
        out(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    out("头像已设置：%s" % args.bot_id)
    return 0


def cmd_get(api, args, out):
    data = api.call("GET", "/bots/%s" % args.bot_id)
    bot = data.get("bot") or {}
    soul = ""
    try:
        soul = (api.call("GET", "/bots/%s/soul" % args.bot_id) or {}).get("content") or ""
    except Fail as exc:
        if exc.code != 2:
            raise
        soul = ""
    if args.json:
        out(json.dumps({"bot": bot, "soul": soul}, ensure_ascii=False, indent=2))
        return 0
    out(describe(bot, soul))
    return 0


# ── 第 0 步环境自检（一条命令同时查 运行时 + 引擎；判定顺序与文案对齐 B4）──


def python_ok():
    """判据与 B4 一致：解释器版本 ≥ 3.8（shell 侧挑解释器用的是同一条判据）。"""
    return sys.version_info >= PYTHON_MIN


def _runtime_item():
    """→ (名字, ok, 读数, [缺项说明行…])。B5 只用标准库，**不查 Pillow**（它不依赖）。"""
    ok = python_ok()
    read = "%s (%s)" % (sys.version.split()[0], sys.executable or "?")
    return ("Python", ok, read, [] if ok else list(PYTHON_MISSING_LINES))


def _engine_item(api):
    """引擎可达 + 令牌有效 —— B5 除解释器之外唯一的硬依赖。"""
    data = api.call("GET", "/bots")
    bots = data.get("bots") or []
    return ("引擎", True, "可达，令牌有效（现有 Bot %d 个）" % len(bots), [])


def _pad_cjk(text, width):
    """按终端显示宽度补空格（中文按 2 列算），让读数对齐。"""
    shown = 0
    for ch in text:
        shown += 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1
    return text + " " * max(1, width - shown)


def _print_report(items, title, out):
    out(title)
    for name, ok, read, notes in items:
        out("  %s %s %s" % ("✓" if ok else "✗", _pad_cjk(name, 8), read))
        for line in notes:
            out("      %s" % line)
    missing = [it for it in items if not it[1]]
    if not missing:
        out("结论：全部就绪，可以开始。")
        return 0
    out("结论：还差 %d 项 —— 先把下面每一项弄好，弄好后再回来说一声，我重跑自检就能继续：" % len(missing))
    for i, (name, _ok, _read, notes) in enumerate(missing):
        out("%d) %s" % (i + 1, notes[0] if notes else name))
        for line in notes[1:]:
            out("   %s" % line)
    return 2


def cmd_preflight(port, home, out):
    """第 0 步唯一入口：一条命令同时查运行时（Python）与引擎可达性。

    退出码与 B4 同一套：0 全就绪 / 2 有缺项 / 4 连不上引擎或没令牌（此时仍打印
    运行时那一行读数）。只读、零成本、不写任何文件。
    """
    items = [_runtime_item()]
    fatal = False
    try:
        items.append(_engine_item(Api(port, resolve_token(home))))
    except Fail as exc:
        items.append(("引擎", False, "无法检查", [exc.message]))
        fatal = True
    rc = _print_report(items, "[preflight] 建 Bot · 环境自检（一条命令同时查运行时与引擎）", out)
    if rc == 2 and fatal:
        return 4
    return rc


# ── CLI ──────────────────────────────────────────────────────────────────


def build_parser():
    parser = UsageParser(
        prog="bot_api.py",
        description="bot-creator 的 REST 客户端：建 Bot、写 soul/头像、绑插件与项目（只走引擎正式接口）。",
    )
    parser.add_argument("--port", type=int, help="引擎端口（缺省 $STAND_GATEWAY_PORT / 配置 / 6138）")
    parser.add_argument("--home", help="实例数据根（缺省 $STAND_HOME / ~/.stand）")
    parser.add_argument("--json", action="store_true", help="输出原始 JSON（给人看缺省是中文摘要）")
    sub = parser.add_subparsers(dest="verb", required=True)

    sub.add_parser("preflight", help="第 0 步唯一入口：一条命令同时查运行时（Python）与引擎可达性")
    sub.add_parser("plugins", help="可绑给 Bot 的插件")
    sub.add_parser("projects", help="已挂载项目")
    sub.add_parser("list", help="现有 Bot")

    def add_write_flags(p, with_name=True):
        if with_name:
            p.add_argument("--name", help="Bot 名字（必填，先问用户）")
        p.add_argument("--intro", help="一句话介绍")
        p.add_argument("--plugins", help="逗号分隔的插件名（只能来自 plugins 列表）")
        p.add_argument("--projects", help="逗号分隔的项目名（只能来自 projects 列表）")
        p.add_argument("--avatar", help="头像文件绝对路径（png/jpg/webp，≤200KB）")

    p_create = sub.add_parser("create", help="建 Bot")
    add_write_flags(p_create)
    p_create.add_argument("--soul-file", help="soul 草稿文件（绝对路径，UTF-8）")
    p_create.add_argument("--soul-text", help="soul 正文（短就直接给）")

    p_update = sub.add_parser("update", help="改已建 Bot（只改给了的字段）")
    p_update.add_argument("bot_id")
    add_write_flags(p_update)

    p_soul = sub.add_parser("soul", help="写 soul")
    p_soul.add_argument("bot_id")
    p_soul.add_argument("--file", help="soul 文件（绝对路径，UTF-8）")
    p_soul.add_argument("--text", help="soul 正文")

    p_avatar = sub.add_parser("avatar", help="写头像")
    p_avatar.add_argument("bot_id")
    p_avatar.add_argument("--file", required=True, help="头像文件绝对路径（png/jpg/webp，≤200KB）")

    p_get = sub.add_parser("get", help="回读 bot + soul")
    p_get.add_argument("bot_id")

    return parser


HANDLERS = {
    "plugins": cmd_plugins,
    "projects": cmd_projects,
    "list": cmd_list,
    "create": cmd_create,
    "update": cmd_update,
    "soul": cmd_soul,
    "avatar": cmd_avatar,
    "get": cmd_get,
}


def make_out():
    """UTF-8 stdout —— Windows 控制台缺省 cp936 会把中文打成乱码。"""
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    return lambda text: print(text)


def main(argv=None):
    out = make_out()
    try:
        args = build_parser().parse_args(argv)
        home = resolve_home(args.home)
        port = resolve_port(args.port, home)
        if args.verb == "preflight":
            # 令牌缺失也必须先报出运行时读数（退出码 4），所以它自己拿 port/home。
            return cmd_preflight(port, home, out)
        api = Api(port, resolve_token(home))
        return HANDLERS[args.verb](api, args, out)
    except Fail as exc:
        print(exc.message, file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    sys.exit(main())
