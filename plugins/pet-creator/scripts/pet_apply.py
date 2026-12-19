#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pet_apply.py — 把切帧产物写回目标 Bot（pet-creator 插件 B4 的写回腿）。

只走引擎**正式 REST 通道**（与 `stand bots` CLI 同一条路：Bearer 本机令牌），
绝不直写 `bots.json` / `Soul.md`（引擎有 mtime 缓存 + 稀疏键纪律）。

    python3 pet_apply.py preflight                # 第 0 步唯一入口：运行时(Python+Pillow) + 生图一起查
    python3 pet_apply.py check-imagegen            # 只看生图配置（零成本，不产生 job）
    python3 pet_apply.py list                     # 列既有 Bot（id / 名字 / 有没有形象）
    python3 pet_apply.py apply --bot <id> --pet pet.json --sheet sheet.png --static static.png
    python3 pet_apply.py clear --bot <id>         # 清除形象（= 关闭形象的唯一方式）
    python3 pet_apply.py [--dry-run] apply ...    # --dry-run 是**全局**参数，必须写在子命令前

写回分三步（与 B1 契约 + 动态头像统一一致，顺序不可反：声明一落地前端就会去取图）：
  1. `PUT /api/bots/<id>/pet/sheet.png`   body `{"dataUrl": "data:image/png;base64,…"}`（动态精灵表，只收 PNG，≤4MB）
  2. `PUT /api/bots/<id>/pet/static.png`  body 同形态（静态形象，转发 / footer / 通知等静态场景必用；
                                         插件**必须产出**；`--static` 缺省取 sheet.png 同目录的 static.png）
  3. `PUT /api/bots/<id>`  body `{"pet": {kind,frameSize,baseline,cols,rows,actions[],stateMap}}`
随后回读 `GET /api/bots/<id>` 与 `GET /api/bots/<id>/pet/{sheet,static}.png?v=<updatedAt>` 自证。
`pet.sheet` 出参恒为 null（派生式：地址就是 `/api/bots/<id>/pet/sheet.png`，静态形象同版本派生
`/api/bots/<id>/pet/static.png?v=<updatedAt>`）。

令牌与端口解析（与 `plugins/imagegen/scripts/*` 同一序）：
  数据根 `--data-root` > $STAND_HOME > $NEBFLOW_HOME > ~/.stand
  令牌   `<数据根>/auth.json`（JSON 字符串；引擎自建，owner-only）
  端口   `--port` > $STAND_GATEWAY_PORT > $NEBFLOW_GATEWAY_PORT > 6138

退出码：0 成功；1 本地输入有问题；3 引擎拒绝（非 2xx）；4 令牌/连接问题。
"""

import argparse
import base64
import json
import os
import sys
import unicodedata
import urllib.error
import urllib.request

SHEET_MAX_BYTES = 4 * 1024 * 1024


class ApplyError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code
        self.msg = msg


def data_root(arg):
    if arg:
        return os.path.abspath(os.path.expanduser(arg))
    for var in ("STAND_HOME", "NEBFLOW_HOME"):
        v = os.environ.get(var)
        if v:
            return os.path.abspath(os.path.expanduser(v))
    return os.path.join(os.path.expanduser("~"), ".stand")


def resolve_port(arg):
    if arg:
        return int(arg)
    for var in ("STAND_GATEWAY_PORT", "NEBFLOW_GATEWAY_PORT"):
        v = os.environ.get(var)
        if v and v.isdigit():
            return int(v)
    return 6138


def read_token(root):
    path = os.path.join(root, "auth.json")
    if not os.path.isfile(path):
        raise ApplyError(
            "NO_TOKEN",
            "找不到本机引擎令牌 %s —— 说明这个数据根上没有跑着的引擎（或数据根不是它）。"
            "确认引擎在跑，或用 --data-root 指定正确数据根。" % path,
        )
    try:
        with open(path, "r", encoding="utf-8") as f:
            tok = json.load(f)
    except (OSError, ValueError) as e:
        raise ApplyError("BAD_TOKEN", "令牌文件读不出来：%s（%s）" % (path, e))
    if not isinstance(tok, str) or not tok.strip():
        raise ApplyError("BAD_TOKEN", "令牌文件内容不是非空字符串：%s" % path)
    return tok.strip()


class Client:
    def __init__(self, base, token, dry_run=False):
        self.base = base.rstrip("/")
        self.token = token
        self.dry_run = dry_run

    def _req(self, method, path, body=None, raw_accept=False):
        url = self.base + path
        if self.dry_run and method in ("PUT", "POST", "DELETE"):
            print("[dry-run] %s %s body=%s" % (method, path, _brief(body)))
            return None
        data = None
        headers = {"Authorization": "Bearer " + self.token}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                payload = resp.read()
                if raw_accept:
                    return {"status": resp.status, "bytes": payload,
                            "contentType": resp.headers.get("Content-Type", "")}
                return {"status": resp.status, "json": json.loads(payload.decode("utf-8", "replace"))}
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:600]
            try:
                detail = json.loads(detail).get("error", detail)
            except ValueError:
                pass
            raise ApplyError("HTTP_%d" % e.code, "%s %s → HTTP %d：%s" % (method, path, e.code, detail))
        except urllib.error.URLError as e:
            raise ApplyError(
                "CONNECT",
                "连不上本机引擎 %s（%s）—— 引擎没跑？端口不对？用 --port 指定。" % (self.base, e.reason),
            )

    def get(self, path):
        return self._req("GET", path)

    def put(self, path, body):
        return self._req("PUT", path, body)

    def get_bytes(self, path):
        return self._req("GET", path, raw_accept=True)


def _brief(body):
    if isinstance(body, dict) and "dataUrl" in body:
        return "{dataUrl: …%d 字符}" % len(body["dataUrl"])
    s = json.dumps(body, ensure_ascii=False)
    return s if len(s) <= 300 else s[:300] + "…"


def load_pet_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            pet = json.load(f)
    except (OSError, ValueError) as e:
        raise ApplyError("BAD_PET_JSON", "pet.json 读不出来：%s（%s）" % (path, e))
    if not isinstance(pet, dict):
        raise ApplyError("BAD_PET_JSON", "pet.json 顶层必须是对象")
    for k in ("kind", "frameSize", "cols", "rows", "actions", "stateMap"):
        if k not in pet:
            raise ApplyError("BAD_PET_JSON", "pet.json 缺字段 %r（应该直接用 pet_sheet.py 的产物）" % k)
    cfg = {k: pet[k] for k in ("kind", "frameSize", "baseline", "cols", "rows", "actions", "stateMap")
           if k in pet}
    acts = cfg.get("actions") or []
    if not acts:
        raise ApplyError("BAD_PET_JSON", "pet.json 的 actions 是空的")
    names = {a.get("name") for a in acts}
    for st, act in (cfg.get("stateMap") or {}).items():
        if act not in names:
            raise ApplyError("BAD_PET_JSON",
                             "stateMap['%s'] -> '%s' 不在 actions 里（引擎会 400）" % (st, act))
    return pet, cfg


def read_sheet(path):
    if not os.path.isfile(path):
        raise ApplyError("NO_SHEET", "精灵表文件不存在：%s" % path)
    with open(path, "rb") as f:
        raw = f.read()
    if len(raw) < 8 or raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ApplyError("NOT_PNG", "精灵表不是 PNG：%s" % path)
    if len(raw) > SHEET_MAX_BYTES:
        raise ApplyError(
            "SHEET_TOO_BIG",
            "精灵表 %d 字节超过引擎上限 %d 字节（4MB）。先用 pet_sheet.py 降采样重建。" % (len(raw), SHEET_MAX_BYTES),
        )
    return raw


def read_static(path):
    """静态形象（dynamic-avatar 统一批）：pet_sheet.py 必须产出的 static.png。"""
    if not os.path.isfile(path):
        raise ApplyError(
            "NO_STATIC",
            "静态形象文件不存在：%s（pet_sheet.py 必须同时产出 static.png；"
            "转发 / footer 等静态场景要用它）" % path,
        )
    with open(path, "rb") as f:
        raw = f.read()
    if len(raw) < 8 or raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ApplyError("NOT_PNG", "静态形象不是 PNG：%s" % path)
    if len(raw) > SHEET_MAX_BYTES:
        raise ApplyError("STATIC_TOO_BIG", "静态形象 %d 字节超过引擎上限 %d 字节（4MB）。" % (len(raw), SHEET_MAX_BYTES))
    return raw


# ── 第 0 步环境自检（一条命令同时查 运行时 + 生图；给 B5 对齐用的判定顺序与文案在下方） ──

PILLOW_MIN = "3.8"


def _current_interpreter():
    """当前这个解释器的绝对路径（= sys.executable；取不到时退回 'python'）。"""
    return sys.executable or "python"


def _pillow_install_lines():
    """可复制的安装命令 —— **用当前这个解释器自己的可执行文件拼**（带引号，Windows 常有空格）。

    选中的解释器与安装命令必须是同一个 Python，否则用户装完回头还是「没装」。
    操作系统默认拼法（py -m pip … / python3 -m pip …）只作「备选」附在后面。
    """
    exe = _current_interpreter()
    main = '"%s" -m pip install pillow' % exe
    if os.name == "nt":
        alt = "py -m pip install pillow（没有 py 启动器就用 python -m pip install pillow）"
    else:
        alt = "python3 -m pip install pillow"
    return ["装法（复制这一行，装进当前这个解释器）：", "  " + main,
            "备选（上面那条的 pip 用不了时）：" + alt,
            "装好后回来说一声「装好了」，我重跑这条自检就能继续。"]


def _runtime_items():
    """→ [(名字, ok, 读数, [缺项说明行…])]：Python 版本 + Pillow 能否 import。

    纯标准库（不 import PIL 于模块层）—— 所以**没装 Pillow 时这个脚本照样能跑**，
    这才叫"在出图之前就把依赖查清楚"。
    """
    ok_py = sys.version_info >= (3, 8)
    py_read = sys.version.split()[0]
    py_note = [] if ok_py else ["Python 版本太低（%s），需要 3.8+。" % sys.version.split()[0]]
    try:
        import PIL  # noqa: F401 — 只为在位性与版本号
        ok_pil, pil_read, pil_note = True, getattr(PIL, "__version__", "?"), []
    except Exception:  # noqa: BLE001 — 没装就是没装，不回 traceback
        ok_pil, pil_read = False, "未安装"
        pil_note = ["图片库 Pillow 还没装（切帧工具要用）。"] + _pillow_install_lines()
    return [("Python", ok_py, py_read, py_note),
            ("Pillow", ok_pil, pil_read, pil_note)]


def _imagegen_items(cli):
    """→ (items, fatal_code)：生图配置投影。fatal_code 非空 = 连不上/没令牌（rc 4）。"""
    try:
        st = cli.get("/api/config/imagegen").get("json") or {}
    except ApplyError as e:
        return [("生图", False, "无法检查", [e.msg])], e.code
    providers = st.get("providers") or {}
    dp = st.get("defaultProvider")
    keyok = [n for n, p in providers.items() if p.get("keyConfigured")]
    read = "compiledIn=%s enabled=%s defaultProvider=%s providers=%s" % (
        st.get("compiledIn"), st.get("enabled"), dp,
        ",".join("%s(type=%s,key=%s)" % (n, p.get("type"), p.get("keyConfigured"))
                 for n, p in providers.items()) or "无")
    if st.get("compiledIn") is False:
        return [("生图", False, read,
                 ["请先配置生图（imagegen）：当前引擎构建没有编入生图能力（STAND_IMAGEGEN=0）。"
                  "换一个带生图能力的构建，或联系管理员。"])], None
    if not st.get("enabled") or not providers:
        return [("生图", False, read,
                 ["请先配置生图（imagegen）：实例配置里还没有开启生图节。"
                  "去「设置 → 生图」打开开关、选一个 provider（cogview / openai-images / imagen）"
                  "并填 API Key，然后回来重试。"])], None
    if not keyok:
        return [("生图", False, read,
                 ["请先配置生图（imagegen）：provider %s 都还没有 API Key"
                  "（keyRef 指向的 secrets 是空的）。去「设置 → 生图」填一次 Key 即可。"
                  % ",".join(providers)])], None
    return [("生图", True, read + "（已配 Key：%s）" % ",".join(keyok), [])], None


def _pad_cjk(s, width):
    """按终端显示宽度补空格（中文按 2 列算），让三行读数对齐。"""
    w = 0
    for ch in s:
        w += 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1
    return s + " " * max(1, width - w)


def _print_report(items, title):
    print(title)
    for name, ok, read, notes in items:
        print("  %s %s %s" % ("✓" if ok else "✗", _pad_cjk(name, 8), read))
        for line in notes:
            print("      %s" % line)
    missing = [it for it in items if not it[1]]
    if not missing:
        print("结论：全部就绪，可以开始。")
        return 0
    print("结论：还差 %d 项 —— 先把下面每一项弄好，弄好后再回来说一声，我重跑自检就能继续："
          % len(missing))
    for i, (name, _ok, _read, notes) in enumerate(missing):
        print("%d) %s" % (i + 1, notes[0] if notes else name))
        for line in notes[1:]:
            print("   %s" % line)
    return 2


def cmd_preflight(args):
    """第 0 步唯一入口：**一条命令**同时查「运行时（Python + Pillow）」与「生图配置」。

    退出码：0 全就绪；2 有缺项（缺什么分项列出 + 各给可复制安装命令）；4 连不上引擎/没令牌。
    只读、零成本、零生图 job、不写任何文件。
    """
    items = _runtime_items()
    root = data_root(args.data_root)
    base = args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port)
    fatal = None
    try:
        cli = Client(base, read_token(root), args.dry_run)
        ig, fatal = _imagegen_items(cli)
    except ApplyError as e:                       # 令牌缺失/读不出
        ig, fatal = [("生图", False, "无法检查", [e.msg])], e.code
    items += ig
    rc = _print_report(items,
                       "[preflight] 动态头像制作 · 环境自检（一条命令同时查运行时与生图）\n"
                       "当前解释器：%s" % _current_interpreter())
    if rc == 2 and fatal:
        return 4
    return rc


def cmd_check_imagegen(args):
    """只看生图（preflight 的单面版；排障时用）。

    判据 = 引擎自己的设置面投影 `GET /api/config/imagegen`（`ConfigService.imagegenStatus`
    单点：compiledIn / enabled / providers[keyConfigured]），**零成本、零生图 job**。
    keyConfigured 只读 secrets 在位性，不回传值。
    """
    root = data_root(args.data_root)
    base = args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port)
    cli = Client(base, read_token(root), args.dry_run)
    st = cli.get("/api/config/imagegen").get("json") or {}
    providers = st.get("providers") or {}
    dp = st.get("defaultProvider")
    keyok = [n for n, p in providers.items() if p.get("keyConfigured")]
    listed = ",".join("%s(type=%s,key=%s)" % (n, p.get("type"), p.get("keyConfigured"))
                      for n, p in providers.items()) or "无"
    print("实测 %s/api/config/imagegen → compiledIn=%s enabled=%s defaultProvider=%s providers=%s"
          % (base, st.get("compiledIn"), st.get("enabled"), dp, listed))
    if st.get("compiledIn") is False:
        sys.stderr.write("请先配置生图（imagegen）：当前引擎构建没有编入生图能力（STAND_IMAGEGEN=0）。"
                         "换一个带生图能力的构建，或联系管理员。\n")
        return 2
    if not st.get("enabled") or not providers:
        sys.stderr.write("请先配置生图（imagegen）：实例配置里还没有开启生图节。"
                         "去「设置 → 生图」打开开关、选一个 provider（cogview / openai-images / imagen）"
                         "并填 API Key，然后回来重试。\n")
        return 2
    if not keyok:
        sys.stderr.write("请先配置生图（imagegen）：provider %s 都还没有 API Key"
                         "（keyRef 指向的 secrets 是空的）。去「设置 → 生图」填一次 Key 即可。\n"
                         % ",".join(providers))
        return 2
    print("OK 生图可用：默认 provider=%s，已配 Key 的 provider=%s"
          % (dp or next(iter(providers)), ",".join(keyok)))
    return 0


def cmd_list(args):
    root = data_root(args.data_root)
    cli = Client(args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port), read_token(root), args.dry_run)
    res = cli.get("/api/bots")
    bots = (res["json"] or {}).get("bots") or []
    if not bots:
        print("（这个实例上还没有任何 Bot）")
        return 0
    print("既有 Bot（id · 名字 · 有没有形象）")
    for b in bots:
        pet = b.get("pet")
        mark = "有形象" if pet else "无形象"
        print("  %-24s %s  [%s]" % (b.get("id", "?"), b.get("name", ""), mark))
    return 0


def cmd_apply(args):
    root = data_root(args.data_root)
    pet_doc, cfg = load_pet_json(args.pet)
    sheet = read_sheet(args.sheet)
    static_path = args.static or os.path.join(os.path.dirname(os.path.abspath(args.sheet)), "static.png")
    static = read_static(static_path)
    base = args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port)
    cli = Client(base, read_token(root), args.dry_run)

    cur = cli.get("/api/bots/" + args.bot)
    bot = (cur["json"] or {}).get("bot")
    if not bot:
        raise ApplyError("NO_BOT", "引擎里没有 Bot「%s」（先用 `list` 看 id）" % args.bot)
    print("目标 Bot：%s（%s）" % (bot.get("name", ""), args.bot))

    # 顺序照 B1 契约 + 动态头像统一：**先写精灵表 / 静态形象字节，再写形象声明**
    # （声明一落地，前端就会按 `/api/bots/<id>/pet/sheet.png?v=<updatedAt>` 与
    #  `/api/bots/<id>/pet/static.png?v=<updatedAt>` 去取图 —— 反序会有一个取不到图的窗口）。
    data_url = "data:image/png;base64," + base64.b64encode(sheet).decode("ascii")
    r1 = cli.put("/api/bots/%s/pet/sheet.png" % args.bot, {"dataUrl": data_url})
    if r1 is not None:
        print("  ① 动态精灵表已写入：%d 字节" % len(sheet))

    static_url = "data:image/png;base64," + base64.b64encode(static).decode("ascii")
    r1b = cli.put("/api/bots/%s/pet/static.png" % args.bot, {"dataUrl": static_url})
    if r1b is not None:
        print("  ② 静态形象已写入：%d 字节" % len(static))

    r2 = cli.put("/api/bots/" + args.bot, {"pet": cfg})
    if r2 is not None:
        got = ((r2["json"] or {}).get("bot") or {}).get("pet")
        if not got:
            raise ApplyError("PET_NOT_STORED",
                             "PUT /api/bots/%s 返回了 2xx，但回读里没有 pet —— 引擎不认这个字段"
                             "（B1 契约批没合入这个实例？）。" % args.bot)
        print("  ③ 形象声明已写入：%d 个动作、%d 列 × %d 行、frameSize=%s、baseline=%s" %
              (len(got.get("actions") or []), got.get("cols"), got.get("rows"),
               got.get("frameSize"), got.get("baseline")))

    if args.dry_run:
        print("[dry-run] 未实际写入（所以不会有 ④ 回读自证 —— 那一步只在真写时跑）。")
        return 0

    # 回读自证（不靠"写成功"的口头承诺）
    back = (cli.get("/api/bots/" + args.bot)["json"] or {}).get("bot") or {}
    pet = back.get("pet")
    if not pet:
        raise ApplyError("READBACK_EMPTY", "回读 GET /api/bots/%s 里 pet 仍为空 —— 写入没落地。" % args.bot)
    acts = pet.get("actions") or []
    if len(acts) != len(cfg["actions"]):
        raise ApplyError("READBACK_MISMATCH",
                         "回读的动作数 %d ≠ 写入的 %d。" % (len(acts), len(cfg["actions"])))
    if int(pet.get("frameSize") or 0) != int(cfg["frameSize"]):
        raise ApplyError("READBACK_MISMATCH",
                         "回读 frameSize=%s ≠ 写入的 %s。" % (pet.get("frameSize"), cfg["frameSize"]))
    # 破缓存取图：?v=<updatedAt>（与前端 consume 精灵表 / 静态形象的同一手）
    ver = pet.get("updatedAt") or back.get("updatedAt") or ""
    q = ("?v=%s" % ver) if ver else ""
    sheet_back = cli.get_bytes("/api/bots/%s/pet/sheet.png%s" % (args.bot, q))
    b = sheet_back["bytes"]
    if len(b) != len(sheet) or b[:4] != b"\x89PNG":
        raise ApplyError("SHEET_READBACK",
                         "回读 sheet.png 不一致（%d 字节 vs 写入 %d 字节）。" % (len(b), len(sheet)))
    static_back = cli.get_bytes("/api/bots/%s/pet/static.png%s" % (args.bot, q))
    sb = static_back["bytes"]
    if len(sb) != len(static) or sb[:4] != b"\x89PNG":
        raise ApplyError("STATIC_READBACK",
                         "回读 static.png 不一致（%d 字节 vs 写入 %d 字节）。" % (len(sb), len(static)))
    print("  ④ 回读自证：pet 非空（%d 动作）、frameSize=%s、baseline=%s、pet.sheet=%s（派生式恒为 null）、"
          "sheet.png %d 字节可取（Content-Type=%s）、static.png %d 字节可取（Content-Type=%s）%s"
          % (len(acts), pet.get("frameSize"), pet.get("baseline"), pet.get("sheet"),
             len(b), sheet_back["contentType"], len(sb), static_back["contentType"], q))
    print("完成。这个 Bot 的动态头像与语音气泡按这套帧播；转发 / footer 等静态场景显示同版本的静态形象"
          "（静态地址 /api/bots/%s/pet/static.png?v=%s）。" % (args.bot, ver or ""))
    return 0


def cmd_clear(args):
    root = data_root(args.data_root)
    base = args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port)
    cli = Client(base, read_token(root), args.dry_run)
    cur = cli.get("/api/bots/" + args.bot)
    bot = (cur["json"] or {}).get("bot")
    if not bot:
        raise ApplyError("NO_BOT", "引擎里没有 Bot「%s」" % args.bot)
    print("目标 Bot：%s（%s）" % (bot.get("name", ""), args.bot))
    cli.put("/api/bots/" + args.bot, {"pet": None})
    if args.dry_run:
        print("[dry-run] 未实际清除。")
        return 0
    back = (cli.get("/api/bots/" + args.bot)["json"] or {}).get("bot") or {}
    if back.get("pet"):
        raise ApplyError("CLEAR_FAILED", "回读里 pet 还在 —— 清除没落地。")
    print("形象已清除（这是关闭形象的唯一方式：没有形象配置 = 关）。头像回到原来的样子。")
    print("（已写入的 static.png 字节不再被前端使用；有 pet 声明才显示动态头像/静态形象。）")
    return 0


def main(argv):
    p = argparse.ArgumentParser(prog="pet_apply.py", description="把动态头像（动态精灵表 + 静态形象）写回目标 Bot（走 REST）")
    p.add_argument("--data-root", help="引擎数据根（缺省 $STAND_HOME/$NEBFLOW_HOME/~/.stand）")
    p.add_argument("--port", help="引擎端口（缺省 $STAND_GATEWAY_PORT/6138）")
    p.add_argument("--base-url", help="直接给 http://host:port（覆盖端口解析）")
    p.add_argument("--dry-run", action="store_true", help="只打印将发送的请求，不落写")
    sub = p.add_subparsers(dest="cmd")

    s1 = sub.add_parser("list", help="列既有 Bot")
    s1.set_defaults(func=cmd_list)

    s00 = sub.add_parser("preflight", help="第 0 步唯一入口：一条命令同时查运行时(Python+Pillow)与生图配置")
    s00.set_defaults(func=cmd_preflight)

    s0 = sub.add_parser("check-imagegen", help="只看生图是否已配置（零成本、不产生生图 job）")
    s0.set_defaults(func=cmd_check_imagegen)

    s2 = sub.add_parser("apply", help="把 pet.json + sheet.png + static.png 写回 Bot")
    s2.add_argument("--bot", required=True)
    s2.add_argument("--pet", required=True, help="pet_sheet.py 产出的 pet.json")
    s2.add_argument("--sheet", required=True, help="pet_sheet.py 产出的 sheet.png")
    s2.add_argument("--static", help="pet_sheet.py 产出的 static.png（缺省 = sheet.png 同目录的 static.png）")
    s2.set_defaults(func=cmd_apply)

    s3 = sub.add_parser("clear", help="清除这个 Bot 的形象")
    s3.add_argument("--bot", required=True)
    s3.set_defaults(func=cmd_clear)

    ns = p.parse_args(argv)
    if not getattr(ns, "func", None):
        p.print_help()
        return 1
    try:
        return ns.func(ns)
    except ApplyError as e:
        sys.stderr.write("[pet_apply] %s：%s\n" % (e.code, e.msg))
        return 3 if e.code.startswith("HTTP_") else 4 if e.code in ("NO_TOKEN", "CONNECT", "BAD_TOKEN") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
