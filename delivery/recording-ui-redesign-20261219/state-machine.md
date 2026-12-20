# 录音条目操作状态机（before / after）

## before（改前）

手机列表行无左滑/长按操作面；删除为一次点击即发 DELETE，后端对非终态直接 cancel 并删除；
运行中/直录期间无前后端保护；改名没有后端接口。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Capturing: 开始直录
    Capturing --> Idle: 取消/停止
    Idle --> Deleting: 点删除（无确认/无撤销）
    Capturing --> Deleting: 无锁，仍可点删除
    Deleting --> Gone: DELETE（后端 cancel 运行中任务再删）
    Idle --> Running: 转写中
    Running --> Deleting: 无保护，可删
    state "非终态 DELETE 直接 cancel" as Gone
    Gone --> [*]
```

## after（本批）

行内操作面四钮（重命名 / 交给智能体 / 导出 Markdown / 删除）；「交给智能体」仅已转写完成可用；
删除需二次确认且**无撤销**；运行中 / 直录期间 UI 不出删除入口，后端 DELETE 对非终态返回
`409 ALREADY_RUNNING` 且**不 cancel**；改名走 PATCH 只改标题不动音频文件。

```mermaid
stateDiagram-v2
    [*] --> Idle
    state RowActions {
        [*] --> Closed
        Closed --> SwipeOpen: 左滑 / 鼠标横拖（同刻全局单开）
        Closed --> LongPressMenu: 长按原位替换整行（桌面为右键菜单）
        SwipeOpen --> Closed: 点空白 / 另一行滑开 / 滚动
        LongPressMenu --> Closed: 点空白 / Esc / 选择操作
    }
    Idle --> Capturing: 开始直录（底部居中按钮）
    Capturing --> Locked: 直录锁态（禁删/禁行操作）
    Locked --> Idle: 停止/取消直录
    Idle --> Running: 转写中
    Running --> Done: 转写完成
    Done --> SwipeConfirm: 点删除 → 行内确认（取消 68 / 确认删除 112）
    SwipeConfirm --> Done: 取消
    SwipeConfirm --> Deleting: 确认删除（无撤销）
    Deleted --> [*]
    state Deleting {
        [*] --> Request
        Request --> Deleted: 200（终态删除成功）
        Request --> Refused: 409 ALREADY_RUNNING（非终态，不 cancel）
    }
    Refused --> Running: 保持原状，提示运行中完成后可删除
    Done --> Renaming: 重命名（居中玻璃卡 / 底部卡）
    Renaming --> Done: PATCH 标题（音频文件路径/字节不变）
    CaptureLock: 直录期间 UI 隐藏删除；后端 DELETE 同判 409
```

关键状态约束：

- 删除无撤销态（作者 14:30「不要撤销」）；
- 运行中 / 直录中在 UI 与后端双层禁删（后端 `409 ALREADY_RUNNING`，且不再 cancel 任务，避免丢音频）；
- 重命名只更新标题与 `updatedAtMs`，不移动、不改名音频文件。
