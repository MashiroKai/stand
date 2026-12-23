// 附件缩略存取（B-3 UI 面）：渲染行按需取附件字节——磁盘缓存命中直读（离线可读），
// 未命中在线拉取（MediaAttachmentResolver → 票签发 + 内容寻址腿）后落缓存。
// @Observable 内存面：命中过的字节驻留，行重渲染零 IO；在飞行由 resolver 去重。

import SwiftUI
import StandKitCore

#if canImport(UIKit)
public typealias PlatformImage = UIImage
#elseif canImport(AppKit)
import AppKit
public typealias PlatformImage = NSImage
#endif

/// 平台图 → SwiftUI Image（iOS uiImage / macOS nsImage）。
extension PlatformImage {
    var platformImage: Image {
        #if canImport(UIKit)
        return Image(uiImage: self)
        #elseif canImport(AppKit)
        return Image(nsImage: self)
        #endif
    }
}

@MainActor
@Observable
public final class AttachmentStore {
    /// 缓存键 → 已取到的媒体（内存面）。
    private var resolved: [String: CachedMedia] = [:]
    /// 在飞行标记（视图显示占位）。
    private(set) var loadingKeys: Set<String> = []
    private let resolver: MediaAttachmentResolver?

    /// resolver 传 nil = 纯离线形态（不吃网络腿；磁盘缓存仍由调用方接）。
    public init(resolver: MediaAttachmentResolver?) {
        self.resolver = resolver
    }

    /// 行渲染取图（有则返回；无则发起后台拉取并返回 nil 占位）。
    public func image(enginePath: String, key: String, sessionId: String) -> PlatformImage? {
        if let hit = resolved[key] { return Self.decode(hit.data) }
        guard let resolver else { return nil }
        // 磁盘直读（离线可读腿）。
        if let media = resolver.cache.cachedMedia(forKey: key) {
            resolved[key] = media
            return Self.decode(media.data)
        }
        fetch(enginePath: enginePath, key: key, sessionId: sessionId)
        return nil
    }

    private func fetch(enginePath: String, key: String, sessionId: String) {
        guard let resolver, !loadingKeys.contains(key) else { return }
        loadingKeys.insert(key)
        Task { [weak self] () -> Void in
            let name = (enginePath as NSString).lastPathComponent
            let data = await resolver.resolve(
                enginePath: enginePath, sessionId: sessionId, width: 240,
                fileName: name, kind: "image")
            guard let self else { return }
            if let data {
                self.resolved[key] = CachedMedia(data: data, kind: "image", fileName: name)
            }
            self.loadingKeys.remove(key)
        }
    }

    static func decode(_ data: Data) -> PlatformImage? {
        #if canImport(UIKit)
        return UIImage(data: data)
        #elseif canImport(AppKit)
        return NSImage(data: data)
        #endif
    }
}
