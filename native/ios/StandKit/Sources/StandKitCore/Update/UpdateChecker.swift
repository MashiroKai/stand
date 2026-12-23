// B-5 检查更新面：读统一发布清单（schema=1，scripts/publish-update.py 产物）的
// artifacts.ios.app 槽位，与本机版本比较。纯 URLSession + Decodable；单测用
// URLProtocol 桩钉（tests UpdateCheckerTests）。
//
// 槽位语义（桌面槽 artifacts.desktop.{win,mac} 的同形加法扩展，B-5 批 #5956）：
//   artifacts.ios.app = {url, sha256, sizeBytes, version, channel}
//   · 槽位缺席（IPA 尚未发布）= noIOSlot —— 显式读数，不猜、不回退（与
//     ops/bin/stand-desktop-rollout 的「缺槽位拒绝回退」同一政策语义）。
//   · slot.version > 本机 = available(offer)；≤ 本机 = upToDate。
//   · 清单不可达 / 坏 JSON = unreachable(reason) —— 调用方状态行如实降级。
// 本类型不做下载/安装（iOS 侧安装只能经 Mac 重签循环面，见
// native/ios/scripts/resign-loop.sh 与 REAL-DEVICE-MATRIX.md）。
//
// B-7 桌面槽：artifacts.desktop.mac（publish-update.py --desktop-mac 发射形，
// 槽位同形带 version）由 checkMac 读——桌面 App 更新通道的清单面（等价通道主
// 读数 B7UPD；Sparkle 实接 = 交换面，native/macos/README.md §B-7）。

import Foundation

/// 发布清单 artifacts.ios.app 槽位（publish-update.py --ios-app 发射形）。
public struct IOSAppSlot: Decodable, Equatable, Sendable {
    public let url: String
    public let sha256: String
    public let sizeBytes: Int
    public let version: String
    public let channel: String?
}

/// 发布清单 artifacts.desktop.<platform> 槽位（publish-update.py --desktop-*
/// 发射形，B-7 起槽位带 version）。旧形清单无 version 键：version 可缺席，
/// checkMac 显式降级不猜不回退（与槽位缺席同政策语义）。
public struct DesktopAppSlot: Decodable, Equatable, Sendable {
    public let url: String
    public let sha256: String
    public let sizeBytes: Int
    public let version: String?
    public let channel: String?
}

/// 发布清单 schema=1（宽进解码：未知键忽略，desktop/jar 等同层槽位并存）。
public struct ReleaseManifest: Decodable, Equatable, Sendable {
    public let schema: Int
    public let channel: String?
    public let version: String
    public let artifacts: Artifacts?

    public struct Artifacts: Decodable, Equatable, Sendable {
        public let desktop: DesktopArtifacts?
        public let ios: IOSArtifacts?
    }

    public struct DesktopArtifacts: Decodable, Equatable, Sendable {
        public let mac: DesktopAppSlot?
        public let win: DesktopAppSlot?
    }

    public struct IOSArtifacts: Decodable, Equatable, Sendable {
        public let app: IOSAppSlot?
    }
}

/// 可升级的 iOS 安装包面（本类型只读数，不下载）。
public struct UpdateOffer: Equatable, Sendable {
    public let version: String
    public let url: String
    public let sha256: String
    public let sizeBytes: Int
    public let channel: String?
}

public enum UpdateCheckOutcome: Equatable, Sendable {
    case upToDate(current: String, slotVersion: String)
    case available(UpdateOffer)
    /// 清单在线但无 artifacts.ios.app 槽位（IPA 尚未发布）。
    case noIOSlot(current: String)
    /// 清单在线但无 artifacts.desktop.mac 槽位（B-7 桌面通道；dmg 尚未发布）。
    case noDesktopSlot(current: String)
    /// 清单地址未配置 / 不可达 / 坏 JSON。
    case unreachable(reason: String)
}

public final class UpdateChecker: Sendable {
    public let manifestURL: URL?
    private let session: URLSession

    public init(manifestURL: URL?, session: URLSession = .shared) {
        self.manifestURL = manifestURL
        self.session = session
    }

    /// 拉清单 → 解槽位 → 比版本。currentVersion = 本机 CFBundleShortVersionString
    /// （App 壳传入，测试面直接传字面量）。
    public func check(currentVersion: String) async -> UpdateCheckOutcome {
        switch await fetchManifest() {
        case .failed(let reason):
            return .unreachable(reason: reason)
        case .loaded(let manifest):
            guard let slot = manifest.artifacts?.ios?.app else {
                return .noIOSlot(current: currentVersion)
            }
            if UpdateChecker.compareVersions(slot.version, currentVersion) > 0 {
                return .available(UpdateOffer(
                    version: slot.version,
                    url: slot.url,
                    sha256: slot.sha256,
                    sizeBytes: slot.sizeBytes,
                    channel: slot.channel))
            }
            return .upToDate(current: currentVersion, slotVersion: slot.version)
        }
    }

    /// B-7 桌面通道：artifacts.desktop.mac 槽位与本机版本比较（check 同语义，
    /// 换槽位）。旧形清单槽位缺 version 键 = unreachable 显式降级（不猜、不回退）。
    public func checkMac(currentVersion: String) async -> UpdateCheckOutcome {
        switch await fetchManifest() {
        case .failed(let reason):
            return .unreachable(reason: reason)
        case .loaded(let manifest):
            guard let slot = manifest.artifacts?.desktop?.mac else {
                return .noDesktopSlot(current: currentVersion)
            }
            guard let slotVersion = slot.version, !slotVersion.isEmpty else {
                return .unreachable(reason: "desktop.mac 槽位缺 version 键（旧形清单）")
            }
            if UpdateChecker.compareVersions(slotVersion, currentVersion) > 0 {
                return .available(UpdateOffer(
                    version: slotVersion,
                    url: slot.url,
                    sha256: slot.sha256,
                    sizeBytes: slot.sizeBytes,
                    channel: slot.channel))
            }
            return .upToDate(current: currentVersion, slotVersion: slotVersion)
        }
    }

    // MARK: - 清单拉取（check / checkMac 共用路径）

    private enum ManifestLoad {
        case loaded(ReleaseManifest)
        case failed(String)
    }

    private func fetchManifest() async -> ManifestLoad {
        guard let manifestURL else {
            return .failed("未配置更新清单地址")
        }
        let data: Data
        do {
            let (d, response) = try await session.data(from: manifestURL)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                return .failed("清单 HTTP \(http.statusCode)")
            }
            data = d
        } catch {
            return .failed("清单不可达：\(error.localizedDescription)")
        }
        do {
            return .loaded(try JSONDecoder().decode(ReleaseManifest.self, from: data))
        } catch {
            return .failed("清单坏形：\(error.localizedDescription)")
        }
    }

    /// 点分数字版本比较（-1/0/1）。核心段逐位数字比（缺段 = 0）；相等时预发布
    /// 后缀：无后缀 > 有后缀（正式版高于预发布），有则后缀段字典序。
    /// 非 [0-9.] 垃圾段按 0 处理（宽进，不炸）。
    public static func compareVersions(_ a: String, _ b: String) -> Int {
        let ac = a.split(separator: "-", maxSplits: 1).map(String.init)
        let bc = b.split(separator: "-", maxSplits: 1).map(String.init)
        let an = numericSegments(ac.first ?? "0")
        let bn = numericSegments(bc.first ?? "0")
        for i in 0..<max(an.count, bn.count) {
            let x = i < an.count ? an[i] : 0
            let y = i < bn.count ? bn[i] : 0
            if x < y { return -1 }
            if x > y { return 1 }
        }
        let ap = ac.count > 1 ? ac[1] : nil
        let bp = bc.count > 1 ? bc[1] : nil
        switch (ap, bp) {
        case (nil, nil): return 0
        case (nil, _): return 1     // 正式版 > 预发布
        case (_, nil): return -1
        case (let x?, let y?): return x == y ? 0 : (x < y ? -1 : 1)
        }
    }

    private static func numericSegments(_ core: String) -> [Int] {
        core.split(separator: ".").map { Int($0) ?? 0 }
    }
}
