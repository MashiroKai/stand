---
name: mail-usage
description: 邮件插件用法纪律——读信三件（列表 / 搜索 / 单封）、发信确认卡逐项核对、附件上限与凭据口径；Bot 会话调 mcp__email__* 工具前读本文件。
---

# 邮件插件用法（mail-usage）

本插件只绑定给有聊天面的 Bot 会话（0 级）。工具都带 `mcp__email__*` 前缀，共五件：
三件读信非交互、一件发信出确认卡、一件 `check_new_emails` 留给宿主自动任务。

## 读信三件（非交互，不出卡）

- **先列表再读信**：
  - `list_emails`：`folder`（默认 `INBOX`）、`limit`（默认 20，上限 50）、`unread_only`、
    `before`（uid 游标分页）。返回每封一行：`uid`、发件人、主题、时间、未读、有无附件、大小；
    首行有 `cached`（60 秒内重复调用为 `true`）与 `next_before`（还有更早邮件时传它取下一页）。
  - `limit` 超过 50 会被拒绝：用 `before` 游标分批翻页，不要一次要大页。
- **搜索**：`search_emails(query, limit)`。优先服务端搜索（`mode=server`）；服务器不接受中文关键词
  或拒绝 `CHARSET UTF-8` 时回落本地过滤最近最多 200 封、20 秒预算（`mode=local`），
  到限会带 `note=已扫最近 M 封、耗时到上限…`，汇报时说明覆盖面有限。
- **读单封**：`read_email(uid, max_chars)`。返回头部（发件 / 收件 / 抄送 / 主题 / 时间）加正文纯文本；
  附件只列文件名与大小、不下载。正文超 `max_chars` 会截断并标注。
- 三件都不出确认卡、不返回 `pending_user_action`。

## 发信（交互性，必出确认卡）

- 调 `send_email(to, cc, subject, body, attachments)` 只会**弹出确认卡**，不会立刻发信；
  作者在卡片上点「确认发送」后才会连接 SMTP。
- 调用前逐项核对：
  - `to` 必填、最多 20 项；`cc` 可选、最多 20 项；
  - `subject` 必填、≤200 字；`body` 必填、≤16384 字；
  - `attachments` 可选，只填插件数据目录 `attachments/` 内的**相对路径**（不要绝对路径、不要 `..`）；
    单附件 ≤5 MB、单封合计 ≤10 MB。超限会在出卡前被拒，先把情况告诉作者。
- 卡片结果口径：
  - 确认后成功：回 `messageId`，如实转述；
  - 取消：回「用户已取消发送邮件」——不要重试、不要换参数自行再发；
  - 超时：回「未发送」——同样不要自行重发，问作者是否重新发一次；
  - SMTP 失败：回明确错误文本（认证失败 / 收件人被拒 / 连接失败），**不自动重试**；
    把错误原样告诉作者，由作者决定是否重提。
- 作者在卡片上改过的字段以引擎回传的权威值为准；不要在对话里假设“已经发了”。

## check_new_emails（来信提醒的检测工具）

- 入参 `since_uid`（首次为空或 0），返回 `{"uids", "max_uid", "uidvalidity"}`：
  `uids` = 比水位新的 uid 列表、`max_uid` = 当前最大 uid、`uidvalidity` = 文件夹版本标识；
  不取头部与正文、不出卡。
- 这是**将来由宿主的自动任务调用**的检测工具：宿主按本插件清单的 `events` 声明预置事件任务，
  到点调它并自己保存水位（插件不存水位、不定时）。Bot 自己**不要**反复轮询它；
  本插件没有任何后台定时器、轮询或 IDLE。

## 邮箱服务器与未知域

- 服务器预设按邮箱域自动选（含中科大邮箱 `ustc.edu.cn` / `mail.ustc.edu.cn` → IMAP 与 SMTP 都是
  `smtp.ustc.edu.cn`，993 / 465 隐式 TLS）；未命中完整域时逐层去掉 `mail.` / `stu.` / `student.` /
  `email.` / `webmail.` 前缀按基域再匹配一次。
- 未知域靠插件配置覆盖：`EMAIL_IMAP_HOST` / `EMAIL_IMAP_PORT` / `EMAIL_IMAP_IMPLICIT_TLS`、
  `EMAIL_SMTP_HOST` / `EMAIL_SMTP_PORT` / `EMAIL_SMTP_IMPLICIT_TLS`（只放服务器参数，不放凭据）。
- 既无预设又无覆盖时工具错误会回一句「该邮箱域没有预设，请在插件配置里填 IMAP / SMTP 服务器」，
  照它提示作者补配置即可，不要臆造主机名。

## 凭据与安全口径

- 凭据由引擎经 secrets store 指针注入到环境变量，**任何回复里都不要索要、复述或写入授权码**。
- 不要尝试把邮箱地址、授权码写进文件、日志或卡片字段；工具返回里的地址来自邮件内容本身。
- 只用 TLS 连接邮箱服务器；没有关闭证书校验的开关。
