#!/usr/bin/env python3
"""bot-creator 的 MCP 交互卡服务器（stand.mcp.card/v1，纯 stdlib）。

两个工具（宿主侧名字 mcp__bot-creator__<tool>）：
  list_binding_options  可绑插件（bot 型、未封禁）与已挂载项目清单——发卡前取候选。
  create_bot_card       弹「创建 Bot」交互卡（structured_confirm）：会话把草案（名字/
                        一句话介绍/soul/头像方式/形象描述/绑定候选）传进来，用户在卡上
                        就地改值后「确认创建/取消」。确认 = 本服务器直接走引擎正式 REST
                        建 Bot（POST /api/bots + PUT /api/bots/:id/soul）并回读，结果
                        文本回给模型；取消/超时不产生任何 Bot。

设计要点（contracts/mcp-card/v1/ 为协议权威）：
  - 无状态：mcp/card_action 只读 params（finalValues/diff/originalArguments），不在内存里
    存待确认参数——宿主重启后用户仍可点确认，那时是本进程的新实例（作者指南 §3）。
  - 只走正式通道：REST 复用同目录 bot_api.py 的客户端（resolve_home/resolve_port/
    resolve_token + Api），决不直写 bots.json / Soul.md（BotStore mtime 缓存与稀疏键纪律，
    直写会与缓存漂移）。
  - stdout 只走 JSON-RPC（按行分帧，UTF-8）；一切诊断进 stderr（宿主按行读，多打一行都会坏协议）。
  - 卡字段约束对齐两道既有闸：name ≤40 / intro ≤300（联系人创建卡的客户端上限）、
    soul ≤8000 字（引擎 MemoryWriteGate agent 档 30KB 硬限的安全余量：纯中文 8000 字
    ≈24KB，落在 80% 软线以内）。
  - 绑定候选渲染成 boolean 开关（协议字段类型没有多选；候选由会话先调
    list_binding_options 挑好再传进来），服务器只做防御性截断（插件 ≤15、总字段 ≤50）。
  - 呈现克制（作者裁定 2026-12-23）：默认面只露 名字/一句话介绍/Soul 人设/头像；
    形象描述与绑定开关带 group="advanced" 收进「更多选项」折叠，说明行（description）
    用普通用户语言，不向用户露字段 key、枚举名、plugin:/project: 前缀。
"""

import json
import sys
import uuid
from pathlib import Path

# 复用同目录 bot_api.py 的 REST 客户端（单一 REST 实现，不在两个脚本里各写一份 HTTP 面）。
sys.path.insert(0, str(Path(__file__).resolve().parent))
import bot_api as rest_client  # noqa: E402

PROTOCOL_VERSION = "1.0"
MCP_PROTOCOL_VERSION = "2025-06-18"
SERVER_NAME = "bot-creator"
SERVER_VERSION = "2.0.0"

TOOL_LIST_OPTIONS = "list_binding_options"
TOOL_CREATE_CARD = "create_bot_card"

AVATAR_MODES = [
    ("default", "默认像素头像"),
    ("image", "AI 生成图片头像"),
    ("dynamic", "AI 生成动态头像"),
]

NAME_MAX_LENGTH = 40        # 联系人创建卡 name 的客户端上限（引擎侧只拦非空）
INTRO_MAX_LENGTH = 300      # 联系人创建卡 intro 的客户端上限
SOUL_MAX_LENGTH = 8000      # MemoryWriteGate agent 档 30KB 硬限的安全余量（纯中文 ≈24KB）
APPEARANCE_MAX_LENGTH = 2000

MAX_PLUGIN_CANDIDATES = 15
MAX_TOTAL_FIELDS = 50       # 协议硬上限（McpCardProtocol.MaxFields）
MAX_FIELD_KEY_LENGTH = 64   # 协议约束：字段 key ≤64 字符

TIMEOUT_SEC = 86400         # 缺省 24h（宿主钳制 [1, 604800]）

PLUGIN_PREFIX = "plugin:"
PROJECT_PREFIX = "project:"


def _log(text):
    sys.stderr.write("[bot-creator-card] %s\n" % text)
    try:
        sys.stderr.flush()
    except Exception:
        pass


# ── 卡片构建 ──────────────────────────────────────────────────────────────


def _field(key, label, ftype, value, **extra):
    f = {"key": key, "label": label, "type": ftype, "editable": True, "value": value}
    f.update(extra)
    return f


def build_card(args):
    """工具入参 → structured_confirm 卡载荷。草案值全部进卡，用户可就地改。"""
    args = args if isinstance(args, dict) else {}
    name = str(args.get("name") or "").strip()
    intro = str(args.get("intro") or "")
    soul = str(args.get("soul") or "")
    mode = str(args.get("avatarMode") or "default")
    if mode not in {value for value, _label in AVATAR_MODES}:
        mode = "default"
    appearance = str(args.get("appearance") or "")
    plugin_opts = args.get("pluginOptions") if isinstance(args.get("pluginOptions"), list) else []
    project_opts = args.get("projectOptions") if isinstance(args.get("projectOptions"), list) else []
    plugins_selected = {str(x) for x in (args.get("pluginsSelected") or [])}
    projects_selected = {str(x) for x in (args.get("projectsSelected") or [])}

    # 默认面只放作者要的四件事：名字/一句话介绍/Soul 人设/头像。技术向字段
    # （形象描述、插件/项目绑定开关）用 group="advanced" 收进「更多选项」折叠
    # （协议 2026-12-23 批新增的纯呈现属性），文案全部用普通用户语言。
    fields = [
        _field("name", "名字", "text", name, required=True, maxLength=NAME_MAX_LENGTH),
        _field("intro", "一句话介绍", "textarea", intro, maxLength=INTRO_MAX_LENGTH),
        _field(
            "soul", "Soul 人设（第一人称）", "textarea", soul,
            required=True, maxLength=SOUL_MAX_LENGTH,
            description="它是什么性格、怎么说话——用第一人称写，确认后原样写进它的 Soul",
        ),
        _field(
            "avatarMode", "头像", "select", mode,
            options=[{"value": value, "label": label} for value, label in AVATAR_MODES],
            description="先用默认像素头像就行；以后想换随时能换",
        ),
        _field(
            "appearance", "形象描述", "textarea", appearance,
            maxLength=APPEARANCE_MAX_LENGTH, group="advanced",
            description="只有选 AI 头像时才用得上：用一段话描述它的长相或气质",
        ),
    ]
    # 绑定候选 → boolean 开关。候选由会话从 list_binding_options 挑好传进来；
    # 服务器做防御性截断（协议没有多选类型，且总字段 ≤50、key ≤64）。
    for opt in plugin_opts[:MAX_PLUGIN_CANDIDATES]:
        if len(fields) >= MAX_TOTAL_FIELDS:
            break
        pid = str((opt or {}).get("id") or "").strip()
        if not pid or len(PLUGIN_PREFIX + pid) > MAX_FIELD_KEY_LENGTH:
            continue
        label = str((opt or {}).get("name") or pid)[:80]
        fields.append(_field(
            PLUGIN_PREFIX + pid, "允许使用插件：" + label, "boolean", pid in plugins_selected,
            group="advanced",
            description="开启后，这个 Bot 在对话里可以调用这个插件提供的工具",
        ))
    for opt in project_opts:
        if len(fields) >= MAX_TOTAL_FIELDS:
            break
        pname = str((opt or {}).get("name") or "").strip()
        if not pname or len(PROJECT_PREFIX + pname) > MAX_FIELD_KEY_LENGTH:
            continue
        fields.append(_field(
            PROJECT_PREFIX + pname, "归属项目：" + pname[:80], "boolean", pname in projects_selected,
            group="advanced",
            description="开启后，这个 Bot 归到这个项目下工作",
        ))
    if len(plugin_opts) > MAX_PLUGIN_CANDIDATES or len(fields) >= MAX_TOTAL_FIELDS:
        _log("绑定候选过多，已按协议上限截断（插件 ≤%d，总字段 ≤%d）" % (MAX_PLUGIN_CANDIDATES, MAX_TOTAL_FIELDS))

    title = ("创建 Bot：" + name[:180]) if name else "创建 Bot"
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "status": "pending_user_action",
        "cardId": "bot-create-" + uuid.uuid4().hex[:8],
        "cardType": "structured_confirm",
        "title": title,
        "revision": 1,
        "timeoutSec": TIMEOUT_SEC,
        "fields": fields,
        "actions": [
            {"id": "confirm", "label": "确认创建", "style": "primary"},
            {"id": "cancel", "label": "取消", "style": "secondary"},
        ],
        "fallbackText": "[Card Pending] 创建 Bot 确认卡（当前宿主不支持交互卡片）——"
                        "请直接对草案给出「照建 / 要改（改哪里）」。",
    }


def _confirmed_values(final_values):
    """finalValues → 建 Bot 入参。绑定开关（plugin:/project: 前缀且为 true）还原成列表。"""
    final_values = final_values if isinstance(final_values, dict) else {}

    def text(key):
        val = final_values.get(key)
        return val if isinstance(val, str) else ""

    plugins, projects = [], []
    for key, val in final_values.items():
        if val is not True:
            continue
        if key.startswith(PLUGIN_PREFIX):
            pid = key[len(PLUGIN_PREFIX):]
            if pid:
                plugins.append(pid)
        elif key.startswith(PROJECT_PREFIX):
            pname = key[len(PROJECT_PREFIX):]
            if pname:
                projects.append(pname)
    mode = text("avatarMode")
    if mode not in {value for value, _label in AVATAR_MODES}:
        mode = "default"
    return {
        "name": text("name").strip(),
        "intro": text("intro"),
        "soul": text("soul"),
        "avatarMode": mode,
        "appearance": text("appearance"),
        "plugins": plugins,
        "projects": projects,
    }


# ── REST 执行面（确认腿）─────────────────────────────────────────────────


def _api():
    home = rest_client.resolve_home(None)
    port = rest_client.resolve_port(None, home)
    return rest_client.Api(port, rest_client.resolve_token(home))


def create_bot_and_readback(values):
    """POST /api/bots → PUT soul → GET 回读。返回 (bot_id, 可读行列表)。

    引擎拒绝（4xx / 连不上）时抛 rest_client.Fail，由调用方转成卡片失败终态。
    """
    api = _api()
    body = {"name": values["name"]}
    if values["intro"].strip():
        body["intro"] = values["intro"].strip()
    if values["plugins"]:
        body["plugins"] = values["plugins"]
    if values["projects"]:
        body["projectIds"] = values["projects"]
    data = api.call("POST", "/bots", body)
    bot = data.get("bot") or {}
    bot_id = bot.get("id")
    if not bot_id:
        raise rest_client.Fail(2, "引擎返回里没有 bot.id——建没建成都不知道，先 list 看一眼再说。")

    lines = ["已创建 Bot：%s  id=%s" % (bot.get("name") or values["name"], bot_id)]
    soul = values["soul"].strip()
    if soul:
        try:
            api.call("PUT", "/bots/%s/soul" % bot_id, {"content": soul})
            lines.append("soul：已写入（%d 字）" % len(soul))
        except rest_client.Fail as exc:
            # Bot 已建成——绝不重跑创建；补写命令必须照抄就能跑（当前解释器字面路径）。
            interp = sys.executable or "python"
            retry = '"%s" "%s" soul %s --text "<把用户确认的 soul 原文粘进来>"' % (
                interp, rest_client.SCRIPT_PATH, bot_id)
            lines.append("⚠ soul 没写进去：%s" % exc.message)
            lines.append("  补写（在有 Bash 的会话里照抄运行，不会新建 Bot）：%s" % retry)

    try:
        bot2 = (api.call("GET", "/bots/%s" % bot_id) or {}).get("bot") or {}
        soul_read = ""
        try:
            soul_read = (api.call("GET", "/bots/%s/soul" % bot_id) or {}).get("content") or ""
        except rest_client.Fail:
            pass
        lines.append(rest_client.describe(bot2, soul_read))
    except rest_client.Fail:
        pass  # 回读失败不影响「已建成」这个事实
    return bot_id, lines


def _confirm_result_text(values, diff, bot_id, lines):
    changed = diff.get("changedCount", 0) if isinstance(diff, dict) else 0
    head = "[bot-creator] 用户已在卡片上确认创建（应用 %s 项修改）。" % changed
    tail = {
        "decision": "confirm",
        "botId": bot_id,
        "changedCount": changed,
        "values": values,
    }
    if values["avatarMode"] == "image":
        head += "\n头像方式 = AI 生成图片头像：按 SKILL「AI 生成图片头像」步骤继续（需要 imagegen）。"
    elif values["avatarMode"] == "dynamic":
        head += "\n头像方式 = AI 生成动态头像：按 SKILL「AI 生成动态头像」步骤继续（需要 pet-creator）。"
    return head + "\n" + "\n".join(lines) + "\n" + json.dumps(tail, ensure_ascii=False)


# ── REST 读取面（候选清单腿）─────────────────────────────────────────────


def list_binding_options():
    """GET /plugins?type=bot + GET /projects → 发卡前给会话挑候选（复用 bot_api 的过滤口径）。"""
    api = _api()
    plugs = (api.call("GET", "/plugins?type=bot") or {}).get("plugins") or []
    usable = [
        {
            "id": p.get("name"),
            "name": p.get("name"),
            "description": rest_client.shorten(p.get("description"), 80),
        }
        for p in plugs
        if p.get("trusted", True) and not p.get("blocked") and p.get("name")
    ]
    projs = (api.call("GET", "/projects") or {}).get("projects") or []
    projects = [
        {"name": p.get("name"), "description": rest_client.shorten(p.get("description"), 60)}
        for p in projs
        if p.get("name")
    ]
    return usable, projects


# ── JSON-RPC 面 ──────────────────────────────────────────────────────────

CREATE_CARD_INPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "name": {"type": "string", "description": "Bot 名称草案（≤40 字，必填）"},
        "intro": {"type": "string", "description": "一句话介绍草案（≤300 字）"},
        "soul": {"type": "string", "description": "Soul 人设草案（第一人称，200~500 字为宜，必填）"},
        "avatarMode": {
            "type": "string",
            "enum": [value for value, _label in AVATAR_MODES],
            "description": "头像方式：default=默认像素头像；image=AI 生成图片头像；dynamic=AI 生成动态头像（宠物形象）",
        },
        "appearance": {"type": "string", "description": "形象描述（image/dynamic 头像的生成要点）"},
        "pluginOptions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "string"}, "name": {"type": "string"}, "description": {"type": "string"}},
                "required": ["id"],
            },
            "description": "可绑插件候选（来自 list_binding_options，挑相关的传，≤15 个）",
        },
        "pluginsSelected": {"type": "array", "items": {"type": "string"}, "description": "默认勾选的插件 id"},
        "projectOptions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"name": {"type": "string"}, "description": {"type": "string"}},
                "required": ["name"],
            },
            "description": "可归属项目候选（来自 list_binding_options）",
        },
        "projectsSelected": {"type": "array", "items": {"type": "string"}, "description": "默认勾选的项目名"},
    },
    "required": ["name", "soul"],
}

TOOLS = [
    {
        "name": TOOL_LIST_OPTIONS,
        "description": "列出可绑给 Bot 的插件（bot 型、未封禁）与已挂载项目——发 create_bot_card 卡之前先调它拿候选。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": TOOL_CREATE_CARD,
        "description": "弹「创建 Bot」交互确认卡：传入草案（名字/介绍/soul/头像方式/形象描述/绑定候选），"
                       "用户在卡上就地修改后确认或取消。确认 = 直接建 Bot（结果文本含 id 与回读摘要）；取消 = 不建。",
        "inputSchema": CREATE_CARD_INPUT_SCHEMA,
    },
]


def handle_tools_call(req_id, params, respond):
    name = params.get("name")
    args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
    if name == TOOL_CREATE_CARD:
        card = build_card(args)
        respond(req_id, result={
            "structuredContent": card,
            "content": [{"type": "text", "text": card["fallbackText"]}],
        })
    elif name == TOOL_LIST_OPTIONS:
        try:
            plugins, projects = list_binding_options()
        except rest_client.Fail as exc:
            respond(req_id, result={
                "content": [{"type": "text", "text": "取绑定候选失败：%s" % exc.message}],
                "isError": True,
            })
            return
        respond(req_id, result={
            "content": [{"type": "text", "text": json.dumps(
                {"plugins": plugins, "projects": projects}, ensure_ascii=False)}],
        })
    else:
        respond(req_id, error={"code": -32601, "message": "Unknown tool: %s" % name})


def handle_card_action(req_id, params, respond):
    decision = params.get("decision")
    final_values = params.get("finalValues")
    diff = params.get("diff")
    if decision == "confirm":
        values = _confirmed_values(final_values)
        try:
            bot_id, lines = create_bot_and_readback(values)
        except rest_client.Fail as exc:
            # 引擎拒绝 → 卡片 failed 终态：isError 结果 + 可读原因（协议 §2.2）。
            respond(req_id, result={
                "content": [{"type": "text", "text": "[bot-creator] 建 Bot 失败：%s" % exc.message}],
                "isError": True,
            })
            return
        respond(req_id, result={
            "content": [{"type": "text", "text": _confirm_result_text(values, diff if isinstance(diff, dict) else {}, bot_id, lines)}],
            "isError": False,
        })
    elif decision == "cancel":
        respond(req_id, result={
            "content": [{"type": "text", "text":
                         "[bot-creator] 用户取消了本次 Bot 创建（未创建任何 Bot）。"
                         "可根据用户反馈修改草案后重新发卡。"}],
        })
    elif decision == "timeout":
        respond(req_id, result={
            "content": [{"type": "text", "text":
                         "[bot-creator] 卡片超时未确认（未创建任何 Bot）。可询问用户是否继续。"}],
        })
    else:
        respond(req_id, result={
            "content": [{"type": "text", "text":
                         "[bot-creator] 卡片已结束（%s），未创建任何 Bot。" % decision}],
        })


def dispatch(req_id, method, params, respond):
    if method == "initialize":
        respond(req_id, result={
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
    elif method == "tools/list":
        respond(req_id, result={"tools": TOOLS})
    elif method == "tools/call":
        handle_tools_call(req_id, params, respond)
    elif method == "mcp/card_action":
        handle_card_action(req_id, params, respond)
    else:
        respond(req_id, error={"code": -32601, "message": "Method not found: %s" % method})


def serve(stdin, stdout):
    """主循环：按行读 JSON-RPC，逐条分发。任何单条异常都不许杀掉循环。"""

    def respond(req_id, result=None, error=None):
        msg = {"jsonrpc": "2.0", "id": req_id}
        if error is not None:
            msg["error"] = error
        else:
            msg["result"] = result
        stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
        try:
            stdout.flush()
        except Exception:
            pass

    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            _log("无法解析的入站行（跳过）：%s" % line[:120])
            continue
        if not isinstance(req, dict):
            continue
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") if isinstance(req.get("params"), dict) else {}
        if req_id is None:
            continue  # notification（notifications/initialized 等）——按指南静默
        try:
            dispatch(req_id, method, params, respond)
        except Exception as exc:  # noqa: BLE001 —— 处理器抛什么都得回一个 JSON-RPC error
            _log("处理 %s 异常：%r" % (method, exc))
            respond(req_id, error={"code": -32603, "message": "internal error: %s" % exc})


def _force_utf8_stdio():
    # 宿主已强制 PYTHONUTF8=1 / PYTHONIOENCODING=utf-8（transports.scala），这里只是双保险。
    for stream in (sys.stdin, sys.stdout):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def main():
    _force_utf8_stdio()
    serve(sys.stdin, sys.stdout)


if __name__ == "__main__":
    main()
