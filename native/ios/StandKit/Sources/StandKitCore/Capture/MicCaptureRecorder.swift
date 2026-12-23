// 麦克风直录采集器（B-11 ①b）：web 直录链（recordingCapture.js AudioWorklet
// NebflowPcmTap → 16k 单声道 Float32 → 5s 一块 PCM16）的原生对应面。
// 形态：AVAudioEngine inputTap → AVAudioConverter（任意输入硬件率 → 16k）→
// Int16 线性 PCM → accumulateBuffer 达 5s 或 stop 时回调 onChunk(seq, Data)。
// 采集参数与引擎契约一致（RecordingCaptureStore.scala:165-169：缺省 16000/1，
// 8k..48k，16-bit mono PCM only；块 ≤1MB——5s@16k×2B = 160KB，安全）。
// 诚实面：无 AVFoundation 平台 = 不可用；麦克风授权拒绝/引擎起失败 = error 态
// 回调（面板上屏真实原因，不假成功）。值纪律：音频块只经回调出站，不落盘不打日志。

import Foundation

#if canImport(AVFoundation)
import AVFoundation
#endif

/// 直录采集回调（seq 从 0 连续递增；引擎 PUT /chunks/{seq} 幂等续传同序）。
public struct MicCaptureChunk: Equatable, Sendable {
    public let seq: Int
    public let pcm16: Data
    /// 本块起点相对录音起点的毫秒偏移（诊断面）。
    public let offsetMs: Int64

    public init(seq: Int, pcm16: Data, offsetMs: Int64) {
        self.seq = seq
        self.pcm16 = pcm16
        self.offsetMs = offsetMs
    }
}

/// 直录采集器协议（Core 契约面；UI/面板只对协议编程 = 测试可注入桩）。
public protocol MicCaptureRecording: AnyObject, Sendable {
    /// 起采集（授权 + 引擎 + tap 装配）。失败 = 回 onError 后自动归位。
    func start() async
    /// 停采集（残块 <5s 也作为最后一块回调；幂等）。
    func stop() async
}

/// 直录采集事件（面板状态机消费面）。
public enum MicCaptureEvent: Sendable {
    case started
    case chunk(MicCaptureChunk)
    case stopped(totalChunks: Int, durationMs: Int64)
    case failed(String)
}

/// AVFoundation 实装（iOS/macOS 通用；其它平台面板显式「不可用」诚实档）。
#if canImport(AVFoundation)
@MainActor
public final class MicCaptureRecorder: MicCaptureRecording {
    public let targetSampleRate: Int
    public let chunkSeconds: Double
    /// 事件回调（面板 @MainActor 消费）。
    public var onEvent: (@Sendable (MicCaptureEvent) -> Void)?

    private let engine = AVAudioEngine()
    private var converter: AVAudioConverter?
    private var accumulator: [UInt8] = []
    private var seq = 0
    private var startedAtMs: Int64 = 0
    private var chunkStartOffsetMs: Int64 = 0
    private(set) public var isRunning = false

    public init(targetSampleRate: Int = 16_000, chunkSeconds: Double = 5) {
        self.targetSampleRate = targetSampleRate
        self.chunkSeconds = chunkSeconds
    }

    public func start() async {
        guard !isRunning else { return }
        do {
            let input = engine.inputNode
            let hw = input.outputFormat(forBus: 0)
            guard hw.sampleRate > 0, hw.channelCount > 0 else {
                emit(.failed("麦克风输入格式不可用（sampleRate=\(hw.sampleRate)）"))
                return
            }
            guard let dst = AVAudioFormat(
                commonFormat: .pcmFormatInt16,
                sampleRate: Double(targetSampleRate),
                channels: 1,
                interleaved: true) else {
                emit(.failed("目标 PCM16 格式构造失败"))
                return
            }
            guard let conv = AVAudioConverter(from: hw, to: dst) else {
                emit(.failed("采样率转换器构造失败（\(Int(hw.sampleRate))→\(targetSampleRate)）"))
                return
            }
            converter = conv
            accumulator = []
            seq = 0
            chunkStartOffsetMs = 0
            startedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
            input.installTap(onBus: 0, bufferSize: 4096, format: hw) { [weak self] buffer, _ in
                // tap 在音频线程回调：累积面跳主 actor（面板状态机同域；0.25s 粒度开销可忽略）。
                Task { @MainActor in
                    self?.consume(buffer)
                }
            }
            engine.prepare()
            try engine.start()
            isRunning = true
            emit(.started)
        } catch {
            teardown()
            emit(.failed("麦克风启动失败：\(error.localizedDescription)"))
        }
    }

    public func stop() async {
        guard isRunning else { return }
        isRunning = false
        flushChunk(final: true)
        teardown()
        let durationMs = Int64(Date().timeIntervalSince1970 * 1000) - startedAtMs
        emit(.stopped(totalChunks: seq, durationMs: max(0, durationMs)))
    }

    /// 停止并丢弃未发的残块（取消语义）。
    public func discard() async {
        guard isRunning else { return }
        isRunning = false
        accumulator = []
        teardown()
    }

    private func teardown() {
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
        converter = nil
    }

    private func emit(_ e: MicCaptureEvent) {
        onEvent?(e)
    }

    /// Float32 硬件帧 → 16k Int16 单声道累积（AVAudioConverter 跨线程回调内串行）。
    private func consume(_ buffer: AVAudioPCMBuffer) {
        guard isRunning, let conv = converter, let dst = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: Double(targetSampleRate),
            channels: 1,
            interleaved: true) else { return }
        let ratio = Double(targetSampleRate) / buffer.format.sampleRate
        let cap = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up) + 1024)
        guard let out = AVAudioPCMBuffer(pcmFormat: dst, frameCapacity: cap) else { return }
        var fed = false
        var convError: NSError?
        let status = conv.convert(to: out, error: &convError) { _, outStatus in
            if fed {
                outStatus.pointee = .noDataNow
                return nil
            }
            fed = true
            outStatus.pointee = .haveData
            return buffer
        }
        guard convError == nil, status != .error else { return }
        guard let base = out.int16ChannelData else { return }
        let frames = Int(out.frameLength)
        let bytes = frames * 2
        var chunk = [UInt8](repeating: 0, count: bytes)
        // 等长拷贝（dst.count == src.count == bytes）。
        let src = UnsafeRawBufferPointer(start: base, count: bytes)
        chunk.withUnsafeMutableBytes { dst in
            dst.copyBytes(from: src)
        }
        accumulator.append(contentsOf: chunk)
        let targetBytes = Int(Double(targetSampleRate) * 2 * chunkSeconds)
        if accumulator.count >= targetBytes { flushChunk(final: false) }
    }

    /// 满 5s 切块回调（final = stop 时残块，可短）。
    private func flushChunk(final: Bool) {
        guard !accumulator.isEmpty else { return }
        let bytes = accumulator
        accumulator = []
        let offsetMs = chunkStartOffsetMs
        let sampleCount = Int64(bytes.count / 2)
        chunkStartOffsetMs += sampleCount * 1000 / Int64(targetSampleRate)
        let s = seq
        seq += 1
        emit(.chunk(MicCaptureChunk(seq: s, pcm16: Data(bytes), offsetMs: offsetMs)))
        _ = final
    }
}
#else
/// 无 AVFoundation 平台：显式不可用档（面板诚实文案，不假成功）。
@MainActor
public final class MicCaptureRecorder: MicCaptureRecording {
    public var onEvent: (@Sendable (MicCaptureEvent) -> Void)?
    public init(targetSampleRate: Int = 16_000, chunkSeconds: Double = 5) {}
    public func start() async { onEvent?(.failed("本平台无音频采集面")) }
    public func stop() async {}
}
#endif
