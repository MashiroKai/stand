# #5160 清理行为（before / after）

## before

```mermaid
flowchart TD
    A[Node 测试] --> B[NodeEditTool / NodeListTool / NodeCancelTool]
    B --> C[生产式校验 + store + 事件 + 投递]
    D[Agent 压缩] --> E[CompactionProfile.fromDepth(depth, isLead)]
    E --> F[Manager 死档 / Worker]
    G[状态目录] --> H[旧 .nebflow 测试读取 vs 新 .stand 生产写入]
```

## after

```mermaid
flowchart TD
    A[Node 测试] --> B[TestNodeEdit 测试夹具]
    B --> C[store mutate + NodeTools 边助手 + engine emit/start/deliver]
    C --> C1[空 out 回执含 NO out edge；终态改接只投 newly-wired；完成节点拒绝 notifyDispatcher 变更]
    D[Agent 压缩] --> E[CompactionProfile.fromDepth(depth, sessionId)]
    E --> F[Root / Worker / Dispatcher / ProjectNode / Legacy（Manager 档删除）]
    G[状态目录] --> H[受影响 spec 事件/状态读取统一 .stand]
    I[静态门] --> J[prompt-source C3 规则删除；kill-gate 已删文件登记移除]
```
