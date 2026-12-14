#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pet_apply.py — 把切帧产物写回目标 Bot（pet-creator 插件 B4 的写回腿）。

只走引擎**正式 REST 通道**（与 `stand bots` CLI 同一条路：Bearer 本机令牌），
绝不直写 `bots.json` / `Soul.md`（引擎有 mtime 缓存 + 稀疏键纪律）。

    python3 pet_apply.py check-imagegen            # 生图配置自检（零成本，不产生 job）
    python3 pet_apply.py list                     # 列既有 Bot（id / 名字 / 有没有形象）
    python3 pet_apply.py apply --bot <id> --pet pet.json --sheet sheet.png
    python3 pet_apply.py clear --bot <id>         # 清除形象（= 关闭形象的唯一方式）
    python3 pet_apply.py [--dry-run] apply ...    # --dry-run 是**全局**参数，必须写在子命令前

写回分两步（与 B1 契约一致，顺序不可反：声明一落地前端就会去取图）：
  1. `PUT /api/bots/<id>/pet/sheet.png`  body `{"dataUrl": "data:image/png;base64,…"}`（只收 PNG，≤4MB）
  2. `PUT /api/bots/<id>`  body `{"pet": {kind,frameSize,baseline,cols,rows,actions[],stateMap}}`
随后回读 `GET /api/bots/<id>` 与 `GET /api/bots/<id>/pet/sheet.png?v=<updatedAt>` 自证。
`pet.sheet` 出参恒为 null（派生式：地址就是 `/api/bots/<id>/pet/sheet.png`）。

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


def cmd_check_imagegen(args):
    """档 0 的环境闸：生图到底配没配。

    判据 = 引擎自己的设置面投影 `GET /api/config/imagegen`（`ConfigService.imagegenStatus`
    单点：compiledIn / enabled / providers[keyConfigured]），**零成本、零生图 job**，
    绝不靠「先试一次生图看看失不失败」。keyConfigured 只读 secrets 在位性，不回传值。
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
    base = args.base_url or "http://127.0.0.1:%d" % resolve_port(args.port)
    cli = Client(base, read_token(root), args.dry_run)

    cur = cli.get("/api/bots/" + args.bot)
    bot = (cur["json"] or {}).get("bot")
    if not bot:
        raise ApplyError("NO_BOT", "引擎里没有 Bot「%s」（先用 `list` 看 id）" % args.bot)
    print("目标 Bot：%s（%s）" % (bot.get("name", ""), args.bot))

    # 顺序照 B1 契约：**先写精灵表字节，再写形象声明**（声明一落地，前端就会按
    # `/api/bots/<id>/pet/sheet.png?v=<updatedAt>` 去取图 —— 反序会有一个取不到图的窗口）。
    data_url = "data:image/png;base64," + base64.b64encode(sheet).decode("ascii")
    r1 = cli.put("/api/bots/%s/pet/sheet.png" % args.bot, {"dataUrl": data_url})
    if r1 is not None:
        print("  ① 精灵表已写入：%d 字节" % len(sheet))

    r2 = cli.put("/api/bots/" + args.bot, {"pet": cfg})
    if r2 is not None:
        got = ((r2["json"] or {}).get("bot") or {}).get("pet")
        if not got:
            raise ApplyError("PET_NOT_STORED",
                             "PUT /api/bots/%s 返回了 2xx，但回读里没有 pet —— 引擎不认这个字段"
                             "（B1 契约批没合入这个实例？）。" % args.bot)
        print("  ② 形象声明已写入：%d 个动作、%d 列 × %d 行、frameSize=%s、baseline=%s" %
              (len(got.get("actions") or []), got.get("cols"), got.get("rows"),
               got.get("frameSize"), got.get("baseline")))

    if args.dry_run:
        print("[dry-run] 未实际写入（所以不会有 ③ 回读自证 —— 那一步只在真写时跑）。")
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
    # 破缓存取图：?v=<updatedAt>（与前端 consume 精灵表的同一手）
    ver = pet.get("updatedAt") or back.get("updatedAt") or ""
    q = ("?v=%s" % ver) if ver else ""
    sheet_back = cli.get_bytes("/api/bots/%s/pet/sheet.png%s" % (args.bot, q))
    b = sheet_back["bytes"]
    if len(b) != len(sheet) or b[:4] != b"\x89PNG":
        raise ApplyError("SHEET_READBACK",
                         "回读 sheet.png 不一致（%d 字节 vs 写入 %d 字节）。" % (len(b), len(sheet)))
    print("  ③ 回读自证：pet 非空（%d 动作）、frameSize=%s、baseline=%s、pet.sheet=%s（派生式恒为 null）、"
          "sheet.png %d 字节可取（Content-Type=%s）%s"
          % (len(acts), pet.get("frameSize"), pet.get("baseline"), pet.get("sheet"),
             len(b), sheet_back["contentType"], q))
    print("完成。这个 Bot 的头像与语音气泡会按这套帧播（头像面/气泡面由渲染批消费同一份 pet 声明；"
          "渲染面没落地前，看到的仍是原头像）。")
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
    return 0


def main(argv):
    p = argparse.ArgumentParser(prog="pet_apply.py", description="把宠物形象写回目标 Bot（走 REST）")
    p.add_argument("--data-root", help="引擎数据根（缺省 $STAND_HOME/$NEBFLOW_HOME/~/.stand）")
    p.add_argument("--port", help="引擎端口（缺省 $STAND_GATEWAY_PORT/6138）")
    p.add_argument("--base-url", help="直接给 http://host:port（覆盖端口解析）")
    p.add_argument("--dry-run", action="store_true", help="只打印将发送的请求，不落写")
    sub = p.add_subparsers(dest="cmd")

    s1 = sub.add_parser("list", help="列既有 Bot")
    s1.set_defaults(func=cmd_list)

    s0 = sub.add_parser("check-imagegen", help="生图是否已配置（零成本、不产生生图 job）")
    s0.set_defaults(func=cmd_check_imagegen)

    s2 = sub.add_parser("apply", help="把 pet.json + sheet.png 写回 Bot")
    s2.add_argument("--bot", required=True)
    s2.add_argument("--pet", required=True, help="pet_sheet.py 产出的 pet.json")
    s2.add_argument("--sheet", required=True, help="pet_sheet.py 产出的 sheet.png")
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
