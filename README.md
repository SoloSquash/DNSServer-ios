# DNSServer（WebCatX 网页项目 → iOS 未签名 ipa）

把 WebCatX 的 H5 项目（`Web/`：index.html、css、js、docs、appIcon.png）套进一个 WKWebView 壳，
由 GitHub Actions 在 macOS 上编译成**未签名**的 `ipa`。

## 产物

- Actions 运行结束后，在本次 run 的 **Artifacts** 里下载 `DNSServer-unsigned-ipa`
  → `DNSServer-unsigned.ipa`（未签名，需自签/越狱/TrollStore 等方式安装）

## 目录

```
Web/                    网页本体（来自 WebCatX 项目，原样保留）
Sources/AppDelegate.swift      入口
Sources/WebViewController.swift WKWebView + 目录选择
Sources/Bridge.swift           window.webcat 桥（同步走 prompt，异步走 postMessage）
Sources/FileBridge.swift       fs.* / ext.* 文件能力 + 目录书签持久化
Resources/Assets.xcassets      AppIcon（构建时由 Web/appIcon.png 用 sips 生成 1024 png）
project.yml                    xcodegen 工程描述（无需提交 .xcodeproj）
.github/workflows/build.yml    构建流程
```

## 本地/云端构建

```bash
brew install xcodegen
sips -s format png -z 1024 1024 Web/appIcon.png --out Resources/Assets.xcassets/AppIcon.appiconset/icon.png
xcodegen generate
xcodebuild -project DNSServer.xcodeproj -scheme DNSServer -configuration Release -sdk iphoneos \
  -derivedDataPath build CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" build
mkdir -p Payload && cp -R build/Build/Products/Release-iphoneos/DNSServer.app Payload/
zip -qry out/DNSServer-unsigned.ipa Payload
```

## 与安卓版的差异（重要）

| 能力 | 安卓(WebCatX) | 本 iOS 壳 |
|---|---|---|
| `fs.*` 私有目录 | 应用私有目录 | `Documents/WebCatX/`，可用 |
| `ext.pickDirectory` 选目录 | SAF | iOS 文档选择器（文件夹）+ 安全书签，可用 |
| `ext.list/readFile/writeFile/delete/move/copy` | SAF | 已实现；`ext.zip/unzip` 未实现 |
| `network.request` | OkHttp | URLSession，可用 |
| `sys.*` `ui.toast` `clipboard.*` `browser.open` `screen.keepOn` | 有 | 已实现 |
| `socket.*`（局域网） | 有 | 未实现（调用返回不支持） |
| `service.start` 前台服务常驻 | 有 | iOS 无前台服务，退到后台后心跳/同步会停 |
| `shizuku` `accessibility` `float` 等 | 有 | 不支持（调用返回“iOS 版暂不支持”） |

因此：界面、登录/注册、心跳、拉取/推送、目录绑定这些用到的能力都已接上；
但它毕竟是安卓 App 的移植，后台常驻、局域网、悬浮窗等安卓特有功能在 iOS 上不存在。

## iOS 版补齐的能力（尽量对齐安卓原版）

| 原版能力 | iOS 实现 |
|---|---|
| `service.start/stop` 前台服务常驻（心跳不断） | **静音音频后台保活**（`KeepAlive.swift` + `UIBackgroundModes: audio`），退到后台仍能心跳/同步 |
| `socket.*` 局域网 WebSocket 服务端 | **`LanServer.swift`**：NWListener + WS 握手/分帧、token 校验、广播/发送、消息互通、本机 IP 列表（端口 21 需要权限，失败会自动回落 2121/8080/3000/随机） |
| `ext.openFile` 系统打开文件 | QuickLook 预览（`Preview.swift`） |
| 目录绑定持久化 | iOS 安全作用域书签，重启后仍可读写 |
| `fs.*` 私有目录 | `Documents/WebCatX/` |
| 同步基线 `sync_state.json` | 同上私有目录，可用 |

## iOS 上做不到 / 未实现

- `socket.sendFile` 等**文件传输协议**是安卓版私有二进制格式，没有公开协议，iOS 版只做文本层互通；
- `ext.zip / ext.unzip`（本项目 App 逻辑没用到）；
- 悬浮窗 `float`、无障碍 `accessibility`、`shizuku`、相机/媒体/通知等安卓专属能力，调用统一返回「iOS 版暂不支持」，不会让页面崩；
- 静音保活违反 App Store 审核规则（仅影响上架，未签名 ipa 不受影响），系统在极端内存压力下仍可能回收后台进程。
