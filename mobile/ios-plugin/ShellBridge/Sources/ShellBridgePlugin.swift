import Foundation
import AVFoundation
import Capacitor

/**
 * Stand shell bridge (宿主桥) — iOS side.
 *
 * Same contract as the Android plugin (mobile/android/.../ShellBridgePlugin.java):
 * semantic names, plain JSON in/out, natively implementable on every shell
 * (design note 2026-12-18 约束10c):
 *
 *   info()                                   -> {appVersion, build, platform, kind}
 *   probe({url})                             -> {ok:true, health:{...}} | {ok:false, error}
 *                                               native GET <url>/api/health
 *   checkUpdate({server, version, platform}) -> {status, json:{...}} | {status:0, error}
 *                                               native POST <server>/api/update/client-check
 *                                               body {kind:"mobile-client", version, platform}
 *                                               (stage-1 ② contract; 403 = credential-required)
 *
 * 2026-12-23 补麦克风采集（App 内录音）：控制台页在 http://<局域网IP>:6138 非安全
 * 上下文里 WKWebView 不暴露 navigator.mediaDevices，Web 采集全灭 ⇒ 原生补 16k 单声道
 * PCM16 分块采集（方法 micSupport/micStart/micPause/micResume/micStop/micCancel）：
 *   micStart({sampleRate, channels, chunkSamples}) -> {ok:true} | {ok:false, error}
 *   micPause() / micResume() / micCancel()         -> {ok:true}
 *   micStop()  -> {ok:true, samples, durationS, chunks,
 *                  lastChunk?: {seq, samples, durationMs, b64}}   // 最后半块随结果回吐（顺序确定）
 *   事件 micChunk {seq, samples, durationMs, b64}                  // 16k 单声道 PCM16 小端裸字节 base64
 *        micLevel {level}                                         // 原始 RMS 0..1（约 10Hz，JS 侧平滑）
 *        micError {error}                                         // 中断等致命错误（会话即终）
 * 页面侧适配在 src/main/resources/web/js/recording/recordingCapture.js（openBridgeMicSession）。
 *
 * 2026-12-20 02:5x 模拟器首编修复：原 `Result<Int, String>` 不合法（Swift 的 Failure 必须
 * conform `Error`，`.success` 也只能带一个值）⇒ 换成自带的两态枚举 [[FetchOutcome]]；
 * `call.resolve` 一律回主线程。
 */
@objc(ShellBridgePlugin)
public class ShellBridgePlugin: CAPPlugin {

    private static let kind = "mobile-client"
    private static let timeout: TimeInterval = 4

    /// 原生请求结局：`(status, body)` 或可读错误串。
    private enum FetchOutcome {
        case success(status: Int, body: String)
        case failure(String)
    }

    @objc func info(_ call: CAPPluginCall) {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        call.resolve([
            "appVersion": version,
            "build": build,
            "platform": "ios",
            "kind": Self.kind
        ])
    }

    @objc func probe(_ call: CAPPluginCall) {
        guard let base = call.getString("url"), !base.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(["ok": false, "error": "url is empty"])
            return
        }
        let trimmed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed.hasSuffix("/") ? String(dropLastSlash(trimmed)) + "/api/health" : trimmed + "/api/health") else {
            call.resolve(["ok": false, "error": "bad url"])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: Self.timeout)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        Self.fetch(req) { outcome in
            DispatchQueue.main.async {
                switch outcome {
                case .failure(let err):
                    call.resolve(["ok": false, "error": err])
                case .success(let status, let body):
                    if (200..<300).contains(status),
                       let data = body.data(using: .utf8),
                       let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        call.resolve(["ok": true, "health": json])
                    } else {
                        let detail = body.isEmpty ? "" : ": \(body.prefix(160))"
                        call.resolve(["ok": false, "error": "HTTP \(status)\(detail)"])
                    }
                }
            }
        }
    }

    @objc func checkUpdate(_ call: CAPPluginCall) {
        guard let server = call.getString("server"), !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(["status": 0, "error": "server is empty"])
            return
        }
        let platform = call.getString("platform") ?? "ios"
        let version = call.getString("version") ?? ""
        let trimmed = server.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed.hasSuffix("/") ? String(dropLastSlash(trimmed)) + "/api/update/client-check" : trimmed + "/api/update/client-check") else {
            call.resolve(["status": 0, "error": "bad server url"])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: Self.timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = ["kind": Self.kind, "version": version, "platform": platform]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        Self.fetch(req) { outcome in
            DispatchQueue.main.async {
                switch outcome {
                case .failure(let err):
                    call.resolve(["status": 0, "error": err])
                case .success(let status, let body):
                    var out: [String: Any] = ["status": status]
                    if let data = body.data(using: .utf8),
                       let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                        out["json"] = json
                    } else {
                        out["raw"] = String(body.prefix(160))
                    }
                    call.resolve(out)
                }
            }
        }
    }

    // MARK: - mic capture（壳内原生直录；线程模型见各类员注释）

    /// 串行采集队列：帧累积/切块/RMS 都在这里做，保证 micStop 的冲刷排在所有在途帧之后
    /// （顺序确定）；事件发射再 hop 回主线程（notifyListeners 需要主线程）。
    private let micQueue = DispatchQueue(label: "space.mystand.mobile.shellbridge.mic")
    /// 以下只在主线程触碰（Capacitor 插件方法与通知回调都在主线程）。
    private var micEngine: AVAudioEngine?
    private var micConverter: AVAudioConverter?
    private var micInterruptionObserver: NSObjectProtocol?
    private var micActive = false
    private var micStarting = false
    /// 以下只在 micQueue 触碰。
    private var micPaused = false
    private var micSeq = 0
    private var micTotalSamples = 0
    private var micSampleRate = 16000
    private var micChunkSamples = 16000
    private var micAccum: [Int16] = []
    private var micLastLevelAt: TimeInterval = 0

    @objc func micSupport(_ call: CAPPluginCall) {
        call.resolve(["supported": true, "platform": "ios"])
    }

    @objc func micStart(_ call: CAPPluginCall) {
        if micActive || micStarting {
            call.resolve(["ok": false, "error": "busy"])
            return
        }
        micStarting = true
        let session = AVAudioSession.sharedInstance()
        // 部署目标 iOS 14 ⇒ 用 AVAudioSession.requestRecordPermission（iOS 17 起仅标记
        // deprecated、功能保留；换 AVAudioApplication 要等部署目标升到 17）。
        if session.recordPermission == .denied {
            micStarting = false
            call.resolve(["ok": false, "error": "permission-denied"])
            return
        }
        let sampleRate = call.getInt("sampleRate") ?? 16000
        let chunkSamples = call.getInt("chunkSamples") ?? sampleRate
        let onPermission: (Bool) -> Void = { [weak self] granted in
            guard let self = self else { return }
            if !granted {
                self.micStarting = false
                call.resolve(["ok": false, "error": "permission-denied"])
                return
            }
            self.micBeginOnMain(sampleRate: sampleRate, chunkSamples: chunkSamples) { error in
                self.micStarting = false
                if let error = error {
                    call.resolve(["ok": false, "error": error])
                } else {
                    self.micActive = true
                    call.resolve(["ok": true])
                }
            }
        }
        if session.recordPermission == .granted {
            onPermission(true)
        } else {
            session.requestRecordPermission(onPermission)
        }
    }

    @objc func micPause(_ call: CAPPluginCall) {
        micQueue.async { [weak self] in self?.micPaused = true }
        call.resolve(["ok": true])
    }

    @objc func micResume(_ call: CAPPluginCall) {
        micQueue.async { [weak self] in self?.micPaused = false }
        call.resolve(["ok": true])
    }

    @objc func micStop(_ call: CAPPluginCall) {
        micFinish(call, cancel: false)
    }

    @objc func micCancel(_ call: CAPPluginCall) {
        micFinish(call, cancel: true)
    }

    /// 权限就绪后的真正起播（主线程）：AVAudioSession 激活 → 引擎 + 转换器 → tap → start。
    private func micBeginOnMain(sampleRate: Int, chunkSamples: Int, completion: @escaping (String?) -> Void) {
        dispatchPrecondition(condition: .onQueue(DispatchQueue.main))
        let session = AVAudioSession.sharedInstance()
        do {
            // .voiceChat 启用硬件回声消除（与页面 Web 侧 echoCancellation:true 同语义）；
            // defaultToSpeaker 让录音期间外放路由稳定，不往听筒切。
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
            try session.setPreferredSampleRate(Double(sampleRate))
            try session.setPreferredIOBufferDuration(0.02)
            try session.setActive(true)
        } catch {
            completion("session-failed: \(error.localizedDescription)")
            return
        }
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0,
              let targetFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            completion("converter-unavailable")
            return
        }
        micEngine = engine
        micConverter = converter
        micInterruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] note in
            let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                ?? AVAudioSession.InterruptionType.ended.rawValue
            if type == AVAudioSession.InterruptionType.began.rawValue {
                self?.micFail("interruption")
            }
        }
        // 先重置采集状态（串行队列 ⇒ 排在任何在途帧之前），再装 tap 起引擎。
        micQueue.async { [weak self] in
            guard let self = self else { return }
            self.micSeq = 0
            self.micTotalSamples = 0
            self.micSampleRate = max(1, sampleRate)
            self.micChunkSamples = max(160, chunkSamples)
            self.micAccum = []
            self.micPaused = false
            self.micLastLevelAt = 0
        }
        inputNode.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { [weak self] buffer, _ in
            self?.micHandleTap(buffer, converter: converter, targetFormat: targetFormat)
        }
        engine.prepare()
        do {
            try engine.start()
            completion(nil)
        } catch {
            micTeardownEngine()
            completion("engine-start-failed: \(error.localizedDescription)")
        }
    }

    /// 音频渲染线程：硬件率 → 目标率（16k 单声道 Float32）重采样后交给 micQueue。
    private func micHandleTap(_ buffer: AVAudioPCMBuffer, converter: AVAudioConverter, targetFormat: AVAudioFormat) {
        guard buffer.frameLength > 0 else { return }
        let ratio = targetFormat.sampleRate / max(1, buffer.format.sampleRate)
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
        guard capacity > 0, let out = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
        var fed = false
        var convError: NSError?
        let status = converter.convert(to: out, error: &convError) { _, inputStatus in
            if fed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            fed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard convError == nil, status != .error, out.frameLength > 0,
              let channel = out.floatChannelData?[0] else { return }
        let floats = Array(UnsafeBufferPointer(start: channel, count: Int(out.frameLength)))
        micQueue.async { [weak self] in
            self?.micConsume(floats)
        }
    }

    /// micQueue：消费一帧 16k 单声道 Float32 —— 暂停即整帧丢弃（不计样本、不出块）；
    /// 否则累积、按 chunkSamples 出块、约 10Hz 发原始 RMS（JS 侧做平滑）。
    private func micConsume(_ floats: [Float]) {
        if micPaused || floats.isEmpty { return }
        var sum: Float = 0
        var clipped: [Int16] = []
        clipped.reserveCapacity(floats.count)
        for v in floats {
            let s = v.isFinite ? min(1, max(-1, v)) : 0
            sum += s * s
            // 与页面 pcmFloatToPcm16 同口径：负半幅 ×32768、正半幅 ×32767、四舍五入。
            let scaled = (s < 0 ? s * 32768.0 : s * 32767.0).rounded()
            clipped.append(Int16(clamping: Int(scaled)))
        }
        micTotalSamples += clipped.count
        micAccum.append(contentsOf: clipped)
        while micAccum.count >= micChunkSamples {
            let chunk = Array(micAccum.prefix(micChunkSamples))
            micAccum.removeFirst(micChunkSamples)
            micEmit(chunkPayload(chunk, seq: micSeq))
            micSeq += 1
        }
        let now = Date().timeIntervalSince1970
        if now - micLastLevelAt >= 0.1 {
            micLastLevelAt = now
            let rms = Float(sqrt(Double(sum / Float(max(1, floats.count))))) * 1.41421356
            DispatchQueue.main.async { [weak self] in
                self?.notifyListeners("micLevel", data: ["level": min(1, max(0, rms))])
            }
        }
    }

    /// micQueue：PCM16 小端裸字节块 → micChunk 事件载荷。
    private func chunkPayload(_ chunk: [Int16], seq: Int) -> [String: Any] {
        var data = Data(capacity: chunk.count * 2)
        for s in chunk {
            data.append(UInt8(truncatingIfNeeded: s))
            data.append(UInt8(truncatingIfNeeded: s >> 8))
        }
        return [
            "seq": seq,
            "samples": chunk.count,
            "durationMs": Int((Double(chunk.count) / Double(max(1, micSampleRate))) * 1000),
            "b64": data.base64EncodedString(),
        ]
    }

    private func micEmit(_ payload: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("micChunk", data: payload)
        }
    }

    /// 收尾（主线程）：冲刷排在所有在途帧之后（micQueue 串行）；stop 把不足一块的余量
    /// 作为 lastChunk 随结果回吐（不另发事件，顺序确定），cancel 不回吐。
    private func micFinish(_ call: CAPPluginCall, cancel: Bool) {
        guard micActive || micStarting else {
            call.resolve(cancel ? ["ok": true] : ["ok": false, "error": "not-active"])
            return
        }
        micActive = false
        micStarting = false
        micQueue.async { [weak self] in
            guard let self = self else { return }
            self.micPaused = false
            var last: [String: Any]?
            var lastSamples = 0
            if !cancel, !self.micAccum.isEmpty {
                lastSamples = self.micAccum.count
                last = self.chunkPayload(self.micAccum, seq: self.micSeq)
                self.micSeq += 1
            }
            let totalSamples = self.micTotalSamples + lastSamples
            let chunks = self.micSeq
            let sampleRate = self.micSampleRate
            self.micAccum = []
            DispatchQueue.main.async {
                self.micTeardownEngine()
                var out: [String: Any] = [
                    "ok": true,
                    "samples": totalSamples,
                    "durationS": Double(totalSamples) / Double(max(1, sampleRate)),
                    "chunks": chunks,
                ]
                if let last = last { out["lastChunk"] = last }
                call.resolve(out)
            }
        }
    }

    /// 主线程：拆引擎/通知观察/会话去激活（幂等）。
    private func micTeardownEngine() {
        if let observer = micInterruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            micInterruptionObserver = nil
        }
        if let engine = micEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        micEngine = nil
        micConverter = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    /// 致命失败（主线程，来自中断通知）：拆干净 + micError（会话即终，JS 侧按失败收尾）。
    private func micFail(_ error: String) {
        guard micActive || micStarting else { return }
        micActive = false
        micStarting = false
        micTeardownEngine()
        micQueue.async { [weak self] in
            self?.micAccum = []
        }
        notifyListeners("micError", data: ["error": error])
    }

    // MARK: - helpers

    private func dropLastSlash(_ s: String) -> Substring {
        s.dropLast()
    }

    private static func fetch(_ req: URLRequest, completion: @escaping (FetchOutcome) -> Void) {
        let task = URLSession.shared.dataTask(with: req) { data, response, error in
            if let error = error {
                completion(.failure(error.localizedDescription))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let body = String(data: data ?? Data(), encoding: .utf8) ?? ""
            completion(.success(status: status, body: body))
        }
        task.resume()
    }
}
