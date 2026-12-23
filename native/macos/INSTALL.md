# Stand Desktop 安装说明（macOS · DMG 手动安装）

> 发布形态（本轮裁定）：**DMG 手动下载安装**——先 DMG，自动更新（Sparkle）后续批次再接。
> 签名形态：ad-hoc 签名 + hardened runtime，**未做 Developer ID 签名与公证**——首次打开请按下方「首次打开」操作。

## 系统要求

- macOS 14.0 或更高版本。
- 一个可访问的 Stand 引擎（缺省地址 `http://127.0.0.1:6138`，即本机跑着的那个引擎）。

## 安装步骤

1. 下载 `stand-desktop-<版本>-mac.dmg`。
2. 双击 DMG 文件挂载，会弹出一个名为「Stand Desktop」的卷窗口。
3. 把窗口里的 `StandKitDesktop.app` 拖进旁边的「Applications」文件夹（快捷方式），等拷贝完成。
4. 在 Finder 侧边栏推出该卷（⏏），DMG 文件可删除。

（不拖进 Applications、直接在 DMG 卷里双击运行也可以，但推荐正式安装，便于后续替换升级。）

## 首次打开（重要：本应用未公证）

应用**未经 Apple 公证**，首次打开会被 Gatekeeper 拦下——这是预期行为，不是安装包损坏。二选一：

- **推荐**：在「Applications」文件夹里**右键点 `StandKitDesktop.app` → 打开**，在弹窗里再点「打开」。
  此后系统不再拦截。
- 或者：双击一次被拦后，打开 **系统设置 → 隐私与安全性**，底部会出现「`StandKitDesktop.app` 已被阻止…」，
  点旁边的「仍要打开」。

如果浏览器下载的副本仍被拦（下载隔离标记所致），可在终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/StandKitDesktop.app
```

> ⚠️ 该命令摘除下载隔离标记，只对你信任来源的安装包使用。
> **未公证的诚实含义**：macOS 无法向 Apple 核验「发布者身份」；本应用在本机构建并可校验签名完整性
> （ad-hoc），但「发布者可信」这层保证要等 Developer ID 证书 + 公证（notarytool）就绪后才有——
> 届时会替换为已公证安装包，本节作废。

## 引擎与数据

- 引擎地址缺省 `http://127.0.0.1:6138`（与引擎同机开箱即用）。异机引擎：从终端带环境变量启动，
  例如 `STANDKIT_ENGINE_URL=http://<引擎机>:6138 open /Applications/StandKitDesktop.app --env STANDKIT_ENGINE_URL=http://<引擎机>:6138`（`open --env` 仅注入本次启动）。
- 应用数据自有根：`~/Library/Application Support/space.mystand.desktop/`（会话本地镜像）+
  `~/Library/Caches/space.mystand.desktop/`（附件缓存）。与引擎数据根 `~/.stand` **物理分离**，
  应用对 `~/.stand/auth.json` 只读（取访问令牌），绝不改写。
- 无引擎/无凭据时应用以离线形态启动（本地镜像照常可看）。

## 卸载

- 把 `/Applications/StandKitDesktop.app` 拖进废纸篓即可。
- 如需一并清数据：删除上文两个自有根目录。**引擎数据根 `~/.stand` 与本应用无关，勿删。**

## 已知边界（如实登记）

- 未公证：首次打开需上述手动步骤；在此之前的自动更新/开发者校验都不适用。
- 无自动更新：应用内更新通道当前只读清单版本读数（不下载不安装）；自动更新等 Sparkle 实接批次。
- 应用图标由仓内品牌资源（`stand-illustrator` 档 App 图标 SVG）生成；专门的 .icns 设计源图待作者定稿。
