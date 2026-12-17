# #5160 节点编辑 / 压缩档位状态机（before / after）

before：`NodeEditTool` 存在并可创建/编辑/取消/列出节点；测试直接调用它；压缩档位 depth-1 分 Manager（team lead）与 Worker，Manager 档在团队面退役后实际恒不选中。

```mermaid
stateDiagram-v2
    [*] --> NodeToolFace: 测试 / delegate 调用
    NodeToolFace --> CreateEdit: NodeEditTool
    NodeToolFace --> List: NodeListTool
    NodeToolFace --> Cancel: NodeCancelTool
    CreateEdit --> Store: 写 store + emit + 投递
    [*] --> Compaction: depth
    Compaction --> Root: depth 0
    Compaction --> Manager: depth 1 + isLead=true（不可达死档）
    Compaction --> Worker: depth 1 + isLead=false
    Compaction --> Worker: depth 2+
```

after：Node\* 工具文件删除；测试改用 `TestNodeEdit` 夹具直接驱动存活引擎语义（创建 / 编辑 / 终态改接补投 / completed 域拒绝）；压缩档位只保留 Root / Worker / Dispatcher / ProjectNode / Legacy。

```mermaid
stateDiagram-v2
    [*] --> TestNodeEdit: 测试夹具（仅测试作用域）
    TestNodeEdit --> Create: 直接构造 NodeDef + store + emit
    TestNodeEdit --> Edit: 字段/边更新 + 终态 newly-wired 补投
    TestNodeEdit --> Refuse: completed 节点改 notifyDispatcher 拒绝
    Create --> Engine: startNode / deliverOutTo / emitUpdated
    Edit --> Engine: setOut / deliverOutTo / emitWiringUpdates
    [*] --> Compaction: depth + sessionId 前缀
    Compaction --> Root: depth 0
    Compaction --> Dispatcher: depth 1 + dispatcher-
    Compaction --> ProjectNode: depth 1 + node-
    Compaction --> Worker: depth 1（其余）/ depth 2+
```
