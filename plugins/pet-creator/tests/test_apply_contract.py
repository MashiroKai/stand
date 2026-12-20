#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_apply_contract.py — pet_apply.py 的写回契约回归（对着**按 B1 契约写的桩服务**）。

真机写回要等引擎 B1 契约批合入；在那之前，这条测试把「我们的请求形状」钉死：
桩服务按 `BotStore.BotPetConfig.validate` 的规则逐条校验（kind/frameSize/baseline/
cols/rows/actions[].{name,row,count,frameMs,once}/stateMap），字段名对不上、越界、
非 PNG、超 4MB、无令牌、stateMap 指向未声明动作 —— 全都必须报错。

    python3 test_apply_contract.py        # 退出 0 = 全绿

它只在本机 127.0.0.1 的临时端口起一个 in-process HTTP 服务，不碰任何真实实例与数据根。
"""

import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
APPLY = os.path.join(os.path.dirname(HERE), "scripts", "pet_apply.py")
TOKEN = "test-token-xyz"

FAILS = []


def check(name, cond, detail=""):
    if cond:
        print("  ✓ %s" % name)
    else:
        print("  ✗ %s %s" % (name, detail))
        FAILS.append("%s %s" % (name, detail))


# ── 桩引擎（只实现 pet-creator 用到的四条路由 + 设置面） ──────────────────────

STATE = {
    "bots": {"bot-a": {"id": "bot-a", "name": "测试猫", "pet": None}},
    "sheets": {},
    "statics": {},
    "imagegen": {"compiledIn": True, "configured": True, "enabled": True,
                 "defaultProvider": "p1", "providers": {"p1": {"type": "cogview", "keyConfigured": True}}},
    "seen_put_bodies": [],
    "order": [],
}


def validate_pet(p):
    """BotPetConfig.validate 的逐字镜像（B1 契约）。"""
    if not isinstance(p, dict):
        return "pet must be a pet config object"
    if p.get("kind", "pet") != "pet":
        return "pet.kind must be 'pet'"
    for k in ("frameSize",):
        if int(p.get(k, 0)) <= 0:
            return "pet.%s must be > 0" % k
    if int(p.get("baseline", 0)) < 0:
        return "pet.baseline must be >= 0"
    if int(p.get("cols", 0)) <= 0:
        return "pet.cols must be > 0"
    if int(p.get("rows", 0)) <= 0:
        return "pet.rows must be > 0"
    acts = p.get("actions") or []
    if not acts:
        return "pet.actions must not be empty"
    names = [a.get("name") for a in acts]
    for i, a in enumerate(acts):
        if not (a.get("name") or "").strip():
            return "pet.actions[%d].name must not be empty" % i
        if names.count(a.get("name")) > 1:
            return "pet.actions[%d] has duplicate name '%s'" % (i, a.get("name"))
        if not (0 <= int(a.get("row", -1)) < int(p["rows"])):
            return "pet.actions[%d] '%s' row %s is out of range (rows=%s)" % (
                i, a.get("name"), a.get("row"), p["rows"])
        if not (1 <= int(a.get("count", 0)) <= int(p["cols"])):
            return "pet.actions[%d] '%s' count %s must be 1..%s" % (
                i, a.get("name"), a.get("count"), p["cols"])
        if int(a.get("frameMs", 0)) <= 0:
            return "pet.actions[%d] '%s' frameMs must be > 0" % (i, a.get("name"))
    for st, act in (p.get("stateMap") or {}).items():
        if act not in names:
            return "pet.stateMap['%s'] -> '%s' is not a declared action name" % (st, act)
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_a):
        pass

    def _send(self, code, payload=None, raw=None, ctype="application/json"):
        body = raw if raw is not None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth_ok(self):
        if self.headers.get("Authorization") != "Bearer " + TOKEN:
            self._send(403, {"error": "Unauthorized"})
            return False
        return True

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/config/imagegen":
            return self._send(200, STATE["imagegen"])
        if not self._auth_ok():
            return
        if path == "/api/bots":
            return self._send(200, {"bots": list(STATE["bots"].values())})
        if path.startswith("/api/bots/") and path.endswith("/pet/sheet.png"):
            bid = path.split("/")[3]
            sheet = STATE["sheets"].get(bid)
            if not sheet:
                return self._send(404, {"error": "Pet file not found"})
            return self._send(200, raw=sheet, ctype="image/png")
        if path.startswith("/api/bots/") and path.endswith("/pet/static.png"):
            bid = path.split("/")[3]
            static = STATE["statics"].get(bid)
            if not static:
                return self._send(404, {"error": "Pet file not found"})
            return self._send(200, raw=static, ctype="image/png")
        if path.startswith("/api/bots/"):
            b = STATE["bots"].get(path.split("/")[3])
            if not b:
                return self._send(404, {"error": "Bot not found"})
            return self._send(200, {"bot": b})
        return self._send(404, {"error": "no route " + path})

    def do_PUT(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        path = self.path.split("?")[0]
        if not self._auth_ok():
            return
        if path.startswith("/api/bots/") and (path.endswith("/pet/sheet.png") or path.endswith("/pet/static.png")):
            bid = path.split("/")[3]
            if bid not in STATE["bots"]:
                return self._send(404, {"error": "Bot not found: " + bid})
            is_static = path.endswith("/pet/static.png")
            du = body.get("dataUrl") or ""
            if not du.startswith("data:image/png;base64,"):
                return self._send(400, {"error": "Pet sheet must be a base64 data:image/png URL"})
            try:
                raw = base64.b64decode(du.split(",", 1)[1])
            except Exception:  # noqa: BLE001
                return self._send(400, {"error": "Invalid base64 pet sheet payload"})
            if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
                return self._send(400, {"error": "Pet sheet must be PNG"})
            if len(raw) > 4 * 1024 * 1024:
                return self._send(400, {"error": "Pet sheet exceeds 4MB limit"})
            if is_static:
                STATE["statics"][bid] = raw
                STATE["order"].append("static")
            else:
                STATE["sheets"][bid] = raw
                STATE["order"].append("sheet")
            return self._send(200, {"bot": STATE["bots"][bid]})
        if path.startswith("/api/bots/"):
            bid = path.split("/")[3]
            b = STATE["bots"].get(bid)
            if not b:
                return self._send(404, {"error": "Bot not found"})
            STATE["seen_put_bodies"].append(body)
            if "pet" in body:
                STATE["order"].append("bot")
                if body["pet"] is None:
                    b["pet"] = None
                else:
                    err = validate_pet(body["pet"])
                    if err:
                        return self._send(400, {"error": err})
                    b["pet"] = body["pet"]
            return self._send(200, {"bot": b})
        return self._send(404, {"error": "no route " + path})


def make_pet(tmp, **over):
    pet = {
        "kind": "pet", "frameSize": 128, "baseline": 124, "cols": 8, "rows": 4,
        "actions": [
            {"name": "idle", "row": 0, "count": 8, "frameMs": 400, "once": False},
            {"name": "walk", "row": 1, "count": 8, "frameMs": 120, "once": False},
        ],
        "stateMap": {"idle": "idle", "processing": "walk"},
    }
    pet.update(over)
    p = os.path.join(tmp, "pet-%d.json" % len(os.listdir(tmp)))
    with open(p, "w", encoding="utf-8") as f:
        json.dump(pet, f, ensure_ascii=False)
    return p


def make_sheet(tmp, size=None):
    p = os.path.join(tmp, "sheet-%d.png" % len(os.listdir(tmp)))
    with open(p, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + b"0" * (size or 1024))
    return p


def make_static(tmp, size=None):
    p = os.path.join(tmp, "static-%d.png" % len(os.listdir(tmp)))
    with open(p, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + b"1" * (size or 512))
    return p


def run_apply(tmp, root, base, *args, env=None):
    cmd = [sys.executable, APPLY, "--data-root", root, "--base-url", base] + list(args)
    e = dict(os.environ)
    if env:
        e.update(env)
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", env=e)
    return p.returncode, p.stdout or "", p.stderr or ""


def shadow_pillow(tmp):
    """在临时目录放一个会抛 ImportError 的 PIL 包，用 PYTHONPATH 遮住真 Pillow
    （不改本机 Python，模拟「用户机器没装 Pillow」）。"""
    d = os.path.join(tmp, "shadow_pil")
    os.makedirs(os.path.join(d, "PIL"), exist_ok=True)
    with open(os.path.join(d, "PIL", "__init__.py"), "w", encoding="utf-8") as f:
        f.write("raise ImportError(\"No module named 'PIL'\")\n")
    return {"PYTHONPATH": d + os.pathsep + os.environ.get("PYTHONPATH", "")}


def _posix(p):
    """Windows 路径 → MSYS bash 认的 /c/... 形式；其它平台原样。"""
    p = os.path.abspath(p).replace("\\", "/")
    if len(p) > 1 and p[1] == ":":
        p = "/" + p[0].lower() + p[2:]
    return p


def make_shims(d, shadow_dir, real_py, with_pillow):
    """三个假解释器 python3 / py / python（各是一个 sh 垫片，exec 真解释器）。

    with_pillow 里的名字带真 Pillow；其余用 PYTHONPATH 遮住 Pillow。
    每次调用往 <d>/calls.log 记一行自己的名字（断言「选中了哪个候选」）。
    """
    os.makedirs(d, exist_ok=True)
    log = os.path.join(d, "calls.log")
    rp, sh, lg = _posix(real_py), _posix(shadow_dir), _posix(log)
    for name in ("python3", "py", "python"):
        body = "#!/bin/sh\n"
        body += 'echo "%s" >> "%s"\n' % (name, lg)
        if name == "py":
            body += 'if [ "$1" = "-3" ]; then shift; fi\n'
        if name in with_pillow:
            body += 'exec "%s" "$@"\n' % rp
        else:
            body += 'export PYTHONPATH="%s"\n' % sh
            body += 'exec "%s" "$@"\n' % rp
        fp = os.path.join(d, name)
        with open(fp, "w", encoding="utf-8", newline="\n") as f:
            f.write(body)
        os.chmod(fp, 0o755)
    return log


def pick_loop_from_skill():
    """从 SKILL.md 抠出第 0 步「两段式选解释器」那段真实 bash（到 preflight 之前）—— 测的就是正文。"""
    p = os.path.join(os.path.dirname(HERE), "skills", "pet-creator", "SKILL.md")
    skill = open(p, encoding="utf-8").read()
    a = skill.index('PICK=""')
    b = skill.index('"$PET_EXE" "$PET_ROOT/scripts/pet_apply.py" preflight')
    return skill[a:b]


def main():
    tmp = tempfile.mkdtemp(prefix="pet-apply-test-")
    root = os.path.join(tmp, "root")
    os.makedirs(root)
    with open(os.path.join(root, "auth.json"), "w", encoding="utf-8") as f:
        json.dump(TOKEN, f)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    base = "http://127.0.0.1:%d" % srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        print("[0] preflight：一条命令同时查运行时 + 生图（全绿）")
        rc, out, err = run_apply(tmp, root, base, "preflight")
        print("  rc=%d\n  %s" % (rc, out.strip().replace("\n", "\n  ")))
        check("rc=0", rc == 0, err)
        check("三行读数齐全", all(k in out for k in ("Python", "Pillow", "生图")), out)
        check("给出结论", "全部就绪" in out, out)
        check("打印「当前解释器：== sys.executable」", ("当前解释器：%s" % sys.executable) in out, out)

        print("[0b] preflight：缺 Pillow（PYTHONPATH 遮住真 Pillow）→ 仍然同一条命令把生图也查了")
        rc, out, err = run_apply(tmp, root, base, "preflight", env=shadow_pillow(tmp))
        print("  rc=%d\n  %s" % (rc, out.strip().replace("\n", "\n  ")))
        check("rc=2", rc == 2, err)
        check("Python 仍是 ✓", "✓ Python" in out, out)
        check("Pillow 标 ✗", "✗ Pillow" in out, out)
        check("生图仍被查了（✓）", "✓ 生图" in out, out)
        check("说明缺什么", "图片库 Pillow 还没装" in out, out)
        want = '"%s" -m pip install pillow' % sys.executable
        check("(a) 装法命令用当前解释器自己的可执行文件（带引号）", want in out, out)
        check("OS 默认拼法只作备选附在后面", "备选" in out and ("py -m pip install pillow" in out or "python3 -m pip install pillow" in out), out)
        check("说明装好后再回来", "装好后回来说一声" in out, out)

        print("[0c] preflight：Pillow 与生图同时缺 → 一次报两项")
        STATE["imagegen"].update({"enabled": False})
        rc, out, err = run_apply(tmp, root, base, "preflight", env=shadow_pillow(tmp))
        print("  rc=%d\n  %s" % (rc, out.strip().replace("\n", "\n  ")))
        check("rc=2", rc == 2, err)
        check("缺 2 项", "还差 2 项" in out, out)
        check("第 1 项 = Pillow", "1) 图片库 Pillow" in out, out)
        check("第 2 项 = 生图", "2) 请先配置生图（imagegen）" in out, out)
        STATE["imagegen"].update({"enabled": True})

        print("[0d] preflight：引擎连不上 → rc 4（运行时仍报出来）")
        rc, out, err = run_apply(tmp, root, "http://127.0.0.1:9", "preflight")
        print("  rc=%d\n  %s" % (rc, out.strip().replace("\n", "\n  ")))
        check("rc=4", rc == 4, err)
        check("运行时照样报", "✓ Python" in out, out)
        check("说清连不上", "连不上" in out, out)

        bash = shutil.which("bash")
        if not bash:
            print("[0e]/[0f] 选解释器：跳过（本机没有 bash）")
        else:
            loop = pick_loop_from_skill()
            shadow = os.path.join(tmp, "shadow_pil")
            print("[0e] 选解释器（两段式）：三个候选里只有第二个（py -3）带 Pillow → 选它")
            d_b = os.path.join(tmp, "shim_b")
            log_b = make_shims(d_b, shadow, sys.executable, with_pillow={"py"})
            env_b = dict(os.environ)
            env_b["PATH"] = _posix(d_b)
            r = subprocess.run([bash, "-c", loop], capture_output=True, text=True,
                               encoding="utf-8", errors="replace", env=env_b)
            out_b = r.stdout or ""
            calls = open(log_b, encoding="utf-8").read().split()
            print("  rc=%d calls=%s\n  %s" % (r.returncode, calls, out_b.strip().replace("\n", "\n  ")))
            check("(b) 选中了第二个候选（py -3）", bool(calls) and calls[-1] == "py", str(calls))
            check("(b) 打印的「当前解释器」== sys.executable", ("当前解释器：%s" % sys.executable) in out_b, out_b)

            print("[0f] 选解释器（两段式）：三个候选都不带 Pillow → 选第一个真解释器 + 退出码落「缺依赖」档(2)")
            d_c = os.path.join(tmp, "shim_c")
            log_c = make_shims(d_c, shadow, sys.executable, with_pillow=set())
            env_c = dict(os.environ)
            env_c["PATH"] = _posix(d_c)
            r = subprocess.run([bash, "-c", loop], capture_output=True, text=True,
                               encoding="utf-8", errors="replace", env=env_c)
            out_c = r.stdout or ""
            calls_c = open(log_c, encoding="utf-8").read().split()
            print("  rc=%d calls=%s\n  %s" % (r.returncode, calls_c, out_c.strip().replace("\n", "\n  ")))
            check("(c) 选中了第一个真解释器（python3）", bool(calls_c) and calls_c[-1] == "python3", str(calls_c))
            exe_line = [ln for ln in out_c.splitlines() if ln.startswith("当前解释器：")]
            check("(c) 打印的「当前解释器」== sys.executable",
                  bool(exe_line) and exe_line[0].split("：", 1)[1].strip() == sys.executable, out_c)
            if exe_line:
                picked = exe_line[0].split("：", 1)[1].strip()
                e = dict(os.environ)
                e.update(shadow_pillow(tmp))
                p = subprocess.run([picked, APPLY, "--data-root", root, "--base-url", base, "preflight"],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace", env=e)
                print("  picked preflight rc=%d\n  %s" % (p.returncode, (p.stdout or "").strip().replace("\n", "\n  ")))
                check("(c) 用选中的解释器跑自检 → rc=2（缺依赖档）", p.returncode == 2, p.stderr or "")
                check("(c) 文案里装法路径 == 选中的解释器",
                      ('"%s" -m pip install pillow' % picked) in (p.stdout or ""), p.stdout or "")

        print("[1] check-imagegen：已配置")
        rc, out, err = run_apply(tmp, root, base, "check-imagegen")
        print("  rc=%d %s" % (rc, out.strip()))
        check("rc=0", rc == 0, err)
        check("报出默认 provider", "p1" in out, out)

        print("[2] check-imagegen：未开生图 → 原话「请先配置生图（imagegen）」+ rc 2")
        STATE["imagegen"].update({"enabled": False})
        rc, out, err = run_apply(tmp, root, base, "check-imagegen")
        print("  rc=%d %s" % (rc, err.strip()))
        check("rc=2", rc == 2, err)
        check("原话含「请先配置生图（imagegen）」", "请先配置生图（imagegen）" in err, err)

        print("[3] check-imagegen：有 provider 但没 Key → 同样拦下")
        STATE["imagegen"].update({"enabled": True,
                                  "providers": {"p1": {"type": "cogview", "keyConfigured": False}}})
        rc, out, err = run_apply(tmp, root, base, "check-imagegen")
        print("  rc=%d %s" % (rc, err.strip()))
        check("rc=2", rc == 2, err)
        check("指出缺 Key", "API Key" in err, err)
        STATE["imagegen"].update({"providers": {"p1": {"type": "cogview", "keyConfigured": True}}})

        print("[4] list")
        rc, out, err = run_apply(tmp, root, base, "list")
        print("  rc=%d %s" % (rc, out.strip().replace("\n", " / ")))
        check("rc=0", rc == 0, err)
        check("列出 bot-a", "bot-a" in out, out)

        print("[5] apply 正常路径（pet.json + sheet.png + static.png）")
        pet = make_pet(tmp)
        sheet = make_sheet(tmp)
        static = make_static(tmp)
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", pet,
                                 "--sheet", sheet, "--static", static)
        print("  rc=%d\n  %s" % (rc, out.strip().replace("\n", "\n  ")))
        check("rc=0", rc == 0, err)
        check("① 动态精灵表已写入（先写字节）", "① 动态精灵表已写入" in out, out)
        check("② 静态形象已写入", "② 静态形象已写入" in out, out)
        check("③ 形象声明已写入", "③ 形象声明已写入" in out, out)
        check("写回顺序 = sheet → static → bot（同版本，声明最后）",
              STATE["order"] == ["sheet", "static", "bot"], str(STATE["order"]))
        check("④ 回读自证", "④ 回读自证" in out, out)
        check("回读含 static.png", "static.png" in out, out)
        check("服务端存住了 pet", STATE["bots"]["bot-a"]["pet"] is not None)
        check("服务端存住了 sheet",
              len(STATE["sheets"].get("bot-a") or b"") == os.path.getsize(sheet),
              "%d vs %d" % (len(STATE["sheets"].get("bot-a") or b""), os.path.getsize(sheet)))
        check("服务端存住了 static",
              len(STATE["statics"].get("bot-a") or b"") == os.path.getsize(static),
              "%d vs %d" % (len(STATE["statics"].get("bot-a") or b""), os.path.getsize(static)))

        sent = STATE["seen_put_bodies"][-1]["pet"]
        print("[6] 请求体字段逐字对账（B1 BotPetConfig）")
        check("顶层字段 = kind/frameSize/baseline/cols/rows/actions/stateMap",
              sorted(sent) == ["actions", "baseline", "cols", "frameSize", "kind", "rows", "stateMap"], str(sorted(sent)))
        check("不夹带 version", "version" not in sent, str(sorted(sent)))
        check("action 字段 = name/row/count/frameMs/once",
              sorted(sent["actions"][0]) == ["count", "frameMs", "name", "once", "row"], str(sorted(sent["actions"][0])))
        check("没有 sheet 字段（派生式）", "sheet" not in sent)

        print("[7] clear")
        rc, out, err = run_apply(tmp, root, base, "clear", "--bot", "bot-a")
        print("  rc=%d %s" % (rc, out.strip().replace("\n", " / ")))
        check("rc=0", rc == 0, err)
        check("服务端 pet 已清", STATE["bots"]["bot-a"]["pet"] is None)

        print("[8] 本地校验：stateMap 指向未声明动作 → rc 1，不打扰引擎")
        bad = make_pet(tmp, stateMap={"idle": "nope"})
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", bad, "--sheet", sheet, "--static", static)
        print("  rc=%d %s" % (rc, err.strip()))
        check("rc=1", rc == 1, err)
        check("说明原因", "不在 actions 里" in err, err)

        print("[9] 引擎侧 400（row 越界）→ rc 3 且带引擎原因")
        bad2 = make_pet(tmp, actions=[{"name": "idle", "row": 99, "count": 8, "frameMs": 400, "once": False}],
                        stateMap={"idle": "idle"})
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", bad2, "--sheet", sheet, "--static", static)
        print("  rc=%d %s" % (rc, err.strip()))
        check("rc=3", rc == 3, err)
        check("带出引擎原因", "out of range" in err, err)

        print("[10] 无令牌 → 明确报错（不静默）")
        empty_root = os.path.join(tmp, "empty")
        os.makedirs(empty_root, exist_ok=True)
        rc, out, err = run_apply(tmp, empty_root, base, "list")
        print("  rc=%d %s" % (rc, err.strip()))
        check("rc=4", rc == 4, err)
        check("说清缺 auth.json", "auth.json" in err, err)

        print("[11] 不是 PNG / 超 4MB → 本地就拦")
        notpng = os.path.join(tmp, "notpng.png")
        with open(notpng, "wb") as f:
            f.write(b"not a png")
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", pet, "--sheet", notpng, "--static", static)
        check("非 PNG rc=1", rc == 1, err)
        check("说清不是 PNG", "不是 PNG" in err, err)
        big = make_sheet(tmp, size=4 * 1024 * 1024 + 10)
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", pet, "--sheet", big, "--static", static)
        check("超 4MB rc=1", rc == 1, err)
        check("说清超上限", "超过引擎上限" in err, err)
        rc, out, err = run_apply(tmp, root, base, "apply", "--bot", "bot-a", "--pet", pet, "--sheet", sheet,
                                 "--static", os.path.join(tmp, "no-such-static.png"))
        check("缺静态形象 rc=1", rc == 1, err)
        check("说清缺 static.png", "静态形象文件不存在" in err, err)
    finally:
        srv.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)

    print("\n=== %s ===" % ("全部通过" if not FAILS else "失败 %d 项" % len(FAILS)))
    for f in FAILS:
        print("  - %s" % f)
    return 0 if not FAILS else 1


if __name__ == "__main__":
    sys.exit(main())
