// 定时任务 wire 面测试（B-10 头部「定时」腿）：EventTaskDTO 宽松解码（缺键缺省/
// 坏元素跳过/数组 triggerSpec 面）+ eventTaskList 事件帧解析 + listEventTasks
// 请求帧构造（sessionId 空白不带键）。对齐锚点 WsTasksWorkspaceHandlers.scala:677-695
// + EventTaskModel.scala（kind/status wire 面）。

import XCTest
@testable import StandKitCore

final class EventTaskWireTests: XCTestCase {

    func testDecodeTolerantFullRow() {
        let row: [String: Any] = [
            "id": "t1",
            "title": "每日摘要",
            "content": "生成日报",
            "kind": "scheduled",
            "status": "running",
            "triggerSpec": ["type": "scheduled", "triggerAt": 1_700_000_000_000, "repeat": "daily"],
            "nextTriggerAt": 1_700_000_000_000,
            "lastTriggeredAt": 1_699_900_000_000,
            "lastResultSummary": "已生成",
            "createdAt": 1_699_800_000_000,
            "unknownKey": "ignored",
        ]
        let tasks = EventTaskDTO.decode([row])
        XCTAssertEqual(tasks.count, 1)
        let t = tasks[0]
        XCTAssertEqual(t.id, "t1")
        XCTAssertEqual(t.title, "每日摘要")
        XCTAssertEqual(t.kind, "scheduled")
        XCTAssertEqual(t.status, "running")
        XCTAssertEqual(t.triggerSpec?.type, "scheduled")
        XCTAssertEqual(t.triggerSpec?.triggerAt, 1_700_000_000_000)
        XCTAssertEqual(t.triggerSpec?.repeatInterval, "daily")
        XCTAssertEqual(t.nextTriggerAt, 1_700_000_000_000)
        XCTAssertEqual(t.lastResultSummary, "已生成")
    }

    func testDecodeSkipsBadRowsAndDefaultsMissing() {
        let tasks = EventTaskDTO.decode([
            ["title": "no id"],                                    // 缺 id = 跳过
            ["id": "t2", "title": "最简行"],                        // 全可选键缺省
            "not-a-dict",                                          // 坏元素跳过
        ])
        XCTAssertEqual(tasks.count, 1)
        XCTAssertEqual(tasks[0].id, "t2")
        XCTAssertEqual(tasks[0].kind, "-", "缺席 kind 缺省")
        XCTAssertEqual(tasks[0].status, "-")
        XCTAssertNil(tasks[0].triggerSpec)
    }

    func testDecodeNonArrayReturnsEmpty() {
        XCTAssertEqual(EventTaskDTO.decode(nil), [])
        XCTAssertEqual(EventTaskDTO.decode("x"), [])
    }

    func testEventFrameParsesEventTaskList() {
        let frame = #"{"type":"eventTaskList","tasks":[{"id":"a","title":"A","kind":"heartbeat","status":"paused"}],"botId":"root"}"#
        guard case let .eventTaskList(tasks)? = EngineEventFrame.parse(frame) else {
            return XCTFail("eventTaskList 帧应解析为事件")
        }
        XCTAssertEqual(tasks.count, 1)
        XCTAssertEqual(tasks[0].kind, "heartbeat")
        XCTAssertEqual(tasks[0].status, "paused")
    }

    func testFrameMissingTasksDecodesEmpty() {
        guard case let .eventTaskList(tasks)? = EngineEventFrame.parse(#"{"type":"eventTaskList"}"#) else {
            return XCTFail("缺 tasks 键仍按事件解析（宽松纪律）")
        }
        XCTAssertTrue(tasks.isEmpty)
    }

    func testListEventTasksFrameOmitsBlankSession() {
        let withSid = SendFrameFactory.listEventTasks(sessionId: "s1")
        XCTAssertTrue(withSid.contains(#""sessionId":"s1""#))
        XCTAssertTrue(withSid.contains(#""type":"listEventTasks""#))
        let blank = SendFrameFactory.listEventTasks(sessionId: "  ")
        XCTAssertFalse(blank.contains("sessionId"), "空白作用域不带键（web scopeFields 同构）")
    }
}
