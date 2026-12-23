// 滚动性能探针（B-3 长列表预算腿）：程序化滚动 + CADisplayLink 帧间隔采样。
// 读数 = 帧数 / 平均 FPS / p50·p95 帧耗 / 卡顿帧数（>34ms，≈<30fps）/ 最长帧；
// JSON 落 App tmp + NSLog（simctl 取容器后归档证据）。预算线见 native/ios/PERF-BUDGET.md。
//
// 仅 iOS（CADisplayLink / 滚动驱动）；macOS 宿主不参与（swift test 不触 UI）。
// 读数环境如实登记：iOS 模拟器 + Mac 宿主 —— 是回归基线，不是真机预算。

#if canImport(UIKit)
import UIKit
import SwiftUI

@MainActor
public enum ScrollPerfProbe {

    struct Reading: Codable {
        let label: String
        let seconds: Double
        let rows: Int
        let frames: Int
        let avgFps: Double
        let p50FrameMs: Double
        let p95FrameMs: Double
        let jankFrames: Int
        let longestFrameMs: Double
        /// B-4 内存腿：采样收口时的进程物理足迹（KB；phys_footprint）。
        let footprintKB: Int64
        let device: String
        let os: String
    }

    /// 跑一段采样：在第一个可见 UIScrollView 上做「贴底 ↔ 回顶」循环滚动，
    /// 同时 CADisplayLink 记录主线程帧间隔。
    public static func run(seconds: Double = 8.0, label: String, rows: Int,
                           completion: ((String) -> Void)? = nil) {
        guard let scrollView = findScrollView() else {
            NSLog("B3PERF no-scroll-view \(label)")
            completion?("{\"error\":\"no-scroll-view\"}")
            return
        }
        // target 必须是实例（FrameRecorder.self = 类对象，首帧 unrecognized selector 崩）。
        let link = CADisplayLink(target: FrameRecorder.shared, selector: #selector(FrameRecorder.tick(_:)))
        link.add(to: .main, forMode: .common)
        let recorder = FrameRecorder.shared
        recorder.reset()

        // 滚动驱动循环（贴底 ↔ 回顶，动画 0.6s/程）。
        let driver = Task { @MainActor () -> Void in
            let contentHeight = max(scrollView.contentSize.height, scrollView.bounds.height * 2)
            let target = UIEdgeInsets(u: contentHeight - scrollView.bounds.height)
            var down = true
            let deadline = Date().addingTimeInterval(seconds)
            while Date() < deadline {
                scrollView.setContentOffset(down ? target.offset : .zero, animated: true)
                down.toggle()
                try? await Task.sleep(nanoseconds: 650_000_000)
            }
            try? await Task.sleep(nanoseconds: 300_000_000)
            link.invalidate()
            let reading = recorder.finish(label: label, seconds: seconds, rows: rows)
            let json = Self.encode(reading)
            let out = FileManager.default.temporaryDirectory
                .appendingPathComponent("scroll-perf-\(label).json")
            try? json.data(using: .utf8)?.write(to: out, options: .atomic)
            NSLog("B3PERF \(json)")
            completion?(json)
        }
        _ = driver // Task 自续期至完成；调用方不 join（截图腿由证据文件读数）
    }

    static func encode(_ r: Reading) -> String {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        return (try? String(data: enc.encode(r), encoding: .utf8)) ?? "{}"
    }

    @MainActor
    static func findScrollView() -> UIScrollView? {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first { $0.isKeyWindow }?
            .recursiveScrollViews().first
    }
}

private extension UIView {
    func recursiveScrollViews() -> [UIScrollView] {
        var found: [UIScrollView] = []
        if let sv = self as? UIScrollView { found.append(sv) }
        for sub in subviews {
            found.append(contentsOf: sub.recursiveScrollViews())
        }
        return found
    }
}

private extension UIEdgeInsets {
    /// 构造（0, y, 0, 0）——探针滚动目标。
    init(u y: CGFloat) {
        self.init()
        top = y
    }
    var offset: CGPoint { CGPoint(x: 0, y: top) }
}

/// CADisplayLink 帧采样器（主线程单例面；探针生命周期内 reset/finish）。
@MainActor
final class FrameRecorder: NSObject {
    static let shared = FrameRecorder()
    private var stamps: [CFTimeInterval] = []

    @objc func tick(_ link: CADisplayLink) {
        stamps.append(link.timestamp)
    }

    func reset() {
        stamps.removeAll()
    }

    func finish(label: String, seconds: Double, rows: Int) -> ScrollPerfProbe.Reading {
        var deltas: [Double] = []
        for i in 1..<max(stamps.count, 1) where stamps.count > 1 {
            deltas.append((stamps[i] - stamps[i - 1]) * 1000)
        }
        deltas.sort()
        let frames = deltas.count
        let avgFps = frames > 0 ? Double(frames) / max(seconds, 0.001) : 0
        let p = { (q: Double) -> Double in
            guard !deltas.isEmpty else { return 0 }
            let idx = min(deltas.count - 1, max(0, Int(Double(deltas.count - 1) * q)))
            return (deltas[idx] * 100).rounded() / 100
        }
        let jank = deltas.filter { $0 > 34 }.count
        let longest = deltas.max().map { ($0 * 100).rounded() / 100 } ?? 0
        return ScrollPerfProbe.Reading(
            label: label, seconds: seconds, rows: rows, frames: frames,
            avgFps: (avgFps * 10).rounded() / 10,
            p50FrameMs: p(0.5), p95FrameMs: p(0.95),
            jankFrames: jank, longestFrameMs: longest,
            footprintKB: MemoryProbe.footprintKB(),
            device: UIDevice.current.model,
            os: UIDevice.current.systemVersion)
    }
}
#endif
