#!/usr/bin/env python3
"""Render contract-level before/after figures for the accountSyncNotice banner.

Not a live UI capture: draws the two states of the WS notice contract implemented in
src/main/resources/web/js/main.js (onMessage('accountSyncNotice') -> addNotification
('account-sync', msg.text, {dismissAfter: 0})). No secrets or real values are shown.
"""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

HERE = Path(__file__).resolve().parent
W, H = 1280, 480
BG = (24, 26, 32)
PANEL = (34, 37, 46)
LINE = (58, 63, 76)
FG = (228, 232, 240)
MUTED = (140, 148, 164)
WARN_BG = (92, 60, 20)
WARN_LINE = (214, 150, 48)
WARN_FG = (255, 236, 200)

F_REG = "C:/Windows/Fonts/msyh.ttc"
F_BOLD = "C:/Windows/Fonts/msyhbd.ttc"


def f(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(F_BOLD if bold else F_REG, size)


def base(title: str, subtitle: str) -> Image.Image:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 52], fill=PANEL, outline=LINE)
    d.text((24, 14), title, font=f(18, True), fill=FG)
    d.text((24, 68), subtitle, font=f(15), fill=MUTED)
    # mock chat surface
    d.rounded_rectangle([24, 112, W - 24, H - 24], radius=14, fill=PANEL, outline=LINE)
    d.text((48, 136), "聊天会话（占位，无业务内容）", font=f(15), fill=MUTED)
    d.rounded_rectangle([48, 176, 520, 236], radius=12, fill=(45, 49, 60))
    d.rounded_rectangle([48, 252, 700, 312], radius=12, fill=(45, 49, 60))
    return img


def banner(img: Image.Image, lines: list[str]) -> None:
    d = ImageDraw.Draw(img)
    top = H - 150
    d.rounded_rectangle([24, top, W - 24, H - 24], radius=12, fill=WARN_BG, outline=WARN_LINE, width=2)
    d.text((48, top + 14), "账号同步通知 · account-sync", font=f(14, True), fill=WARN_FG)
    y = top + 42
    for line in lines:
        d.text((48, y), line, font=f(17), fill=WARN_FG)
        y += 30


def main() -> None:
    b = base(
        "Before（12-18 beta.3 / 49792a288）：同步失败 / 远端删除密钥 / 批量拒绝均无界面横幅",
        "账号同步异常只在日志与 status.lastError 可见；密钥被远端墓碑删除时用户无提示、无备份。",
    )
    d = ImageDraw.Draw(b)
    d.text((48, 344), "（无中文横幅；用户只看到密钥“消失”）", font=f(16), fill=MUTED)
    b.save(HERE / "before.png")

    a = base(
        "After（本修复）：WS 帧 accountSyncNotice → 持久中文横幅（dismissAfter: 0）",
        "同一区域按 code 显示三类中文通知；下方为两条实测文案示例（同时展示）。",
    )
    banner(
        a,
        [
            "账号同步已暂停：登录过期",
            "设备 5c5118fd 删除了 86 个密钥，已备份至 C:\\Users\\Administrator\\.stand\\secrets-backup-20261219-155000",
        ],
    )
    a.save(HERE / "after.png")


if __name__ == "__main__":
    main()
