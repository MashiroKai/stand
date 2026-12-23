// 内存足迹探针（B-4 真机腿·模拟器先行采样）：task_vm_info.phys_footprint
// 读数 = 进程物理足迹（含压缩内存），与 Instruments Allocations 的
// All Heap & Anonymous VM 同量级；JSON 落 App tmp + NSLog B4MEM（证据归档同
// ScrollPerfProbe 通道）。预算线见 native/ios/PERF-BUDGET.md（B-4 新增内存段）。
//
// 口径如实登记：本探针在 iOS 模拟器上读数是回归基线；真机 Instruments 腿
// 在 B-5 真机矩阵跑全时补（B-3 留档的「内存腿未采样」开放项由本批收口）。

#if canImport(UIKit)
import UIKit

@MainActor
public enum MemoryProbe {

    /// 进程物理足迹（KB；系统调用失败 = -1，如实记录不猜）。
    public static func footprintKB() -> Int64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(
            MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard kr == KERN_SUCCESS else { return -1 }
        return Int64(info.phys_footprint / 1024)
    }

    /// 三时点采样（缺省 启动/中段/稳态）：NSLog B4MEM + JSON 落 tmp
    ///（mem-probe.json；simctl 容器取出归档证据）。
    public static func runProbe(
        stages: [(delay: Double, label: String)] = [(0, "boot"), (5, "mid"), (15, "settled")]
    ) {
        Task { @MainActor () -> Void in
            var readings: [[String: Any]] = []
            for stage in stages {
                if stage.delay > 0 {
                    try? await Task.sleep(nanoseconds: UInt64(stage.delay * 1_000_000_000))
                }
                let kb = footprintKB()
                readings.append(["stage": stage.label, "footprintKB": Int(kb),
                                 "tsMs": Int64(Date().timeIntervalSince1970 * 1000)])
                NSLog("B4MEM stage=\(stage.label) footprintKB=\(kb)")
            }
            let obj: [String: Any] = [
                "device": UIDevice.current.model,
                "os": UIDevice.current.systemVersion,
                "readings": readings,
            ]
            if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) {
                let out = FileManager.default.temporaryDirectory
                    .appendingPathComponent("mem-probe.json")
                try? data.write(to: out, options: .atomic)
                NSLog("B4MEM json=\(out.path)")
            }
        }
    }
}
#endif
