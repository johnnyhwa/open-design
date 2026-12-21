# EasyDesign 正式出包

版本由 [release.json](release.json) 指定。构建前确认目标环境为 Node 24、仓库锁定的 pnpm 和已安装依赖；正式包建议从干净的交付提交构建。签名发布包的构建回执只记录 Git HEAD，不记录未提交的源码。

## Windows 内网分发：只构建 EXE

在 Windows x64（Node x64）上，从仓库根目录运行。需安装 NSIS（`makensis`），或已有 electron-builder 的 NSIS 缓存；不需要 SignTool 或代码签名证书。

```powershell
pnpm --filter @open-design/tools-pack ndsc:build:win
```

- 命令读取仓库根目录的 `.env.local`（UTF‑8，支持 BOM 和 CRLF）。必须设置 `OD_NDSC_AUTH_ORIGIN`；可选的 `NDSC_RELEASE_ORIGIN` 默认沿用登录源。非空同名环境变量优先。只写入安装后所需的 HTTPS 地址，不复制 dotenv 文件。
- 直接分发输出 JSON 中的 `installer`：`EasyDesign-<version>-win-x64-setup.exe`。JSON 也返回 SHA256，可独立核对下载字节。安装后的主程序是 `EasyDesign.exe`，应用列表和快捷方式显示 `EasyDesign`。
- 默认输出目录为 `.tmp/tools-pack/out/win/namespaces/ndsc-local/release/`。可用 `--dir` 指定构建根目录，建议用绝对路径；已有同名安装包不会被覆盖。
- EXE 用于内网软件下载分发，不生成更新 Payload 或发布 ZIP，不能替代下文 NDSC 应用内更新发布页的签名 ZIP。未签名包可能触发 SmartScreen 或被企业策略阻止；请在目标机器按企业分发策略验收。

## 签名发布 ZIP 的环境

| 目标 | 构建环境 | 签名条件 | NDSC 上传文件 |
| --- | --- | --- | --- |
| `mac-arm64` | Apple Silicon macOS，arm64 Node | Developer ID Application 及私钥 | `EasyDesign-<version>-mac-arm64.zip` |
| `mac-x64` | Intel macOS，x64 Node | 同上 | `EasyDesign-<version>-mac-x64.zip` |
| `win-x64` | Windows x64，x64 Node | SignTool、当前用户的代码签名证书及私钥 | `EasyDesign-<version>-win-x64.zip` |

- macOS 使用钥匙串里的签名身份，或由受信构建环境注入 `CSC_LINK` 与对应密码。若需要 Apple 公证，在构建步骤传 `--notarize`，并按构建环境配置公证凭据。
- Windows 设置 `OD_WIN_SIGN_CERT_SHA1`，必要时设置 `OD_WIN_SIGNTOOL_PATH`。不要将签名凭据放进源码或产物目录。
- 源地址遵循上文的 `.env.local` 读取规则。三个发布目标须分别在对应环境构建。
- 封装也在对应目标环境运行，使用同一版本和 NDSC 地址配置。保留整个原生构建目录直到封装完成。

## 先构建，后封装

在仓库根目录执行。下面以 Apple Silicon 为例，Intel Mac 将 `mac-arm64` 换成 `mac-x64`。

```sh
pnpm --filter @open-design/tools-pack ndsc:build --target mac-arm64
pnpm --filter @open-design/tools-pack ndsc:bundle --target mac-arm64 --receipt "/实际路径/native-build.json"
```

如需给 NDSC 应用内更新发布页提交签名的 Windows ZIP，使用以下两步：

```powershell
pnpm --filter @open-design/tools-pack ndsc:build --target win-x64
pnpm --filter @open-design/tools-pack ndsc:bundle:win --receipt "C:\绝对路径\native-build.json"
```

1. **构建脚本**使用原有 `tools-pack` 原生打包流程，输出安装器（DMG 或 NSIS EXE）、应用内更新 Payload 和 `native-build.json`。以命令最后输出的 JSON 中的 `receipt` 路径为准。
2. **封装脚本**根据回执重新检查两个产物的 SHA256、版本、架构、包内 NDSC 配置及代码签名。通过后生成一个只含 `manifest.json`、安装器和原生 Payload 的发布 ZIP；不会覆盖已有同名文件。**上传这一层 ZIP，不是 DMG 或单独的 Payload。**
3. 两个脚本均支持 `--dir`。使用 `--dir` 或 `--receipt` 时建议传绝对路径；这两个包级命令在 `tools/pack` 下执行。不传 `--dir` 时结果位于 `.tmp/tools-pack/out/<mac|win>/namespaces/ndsc-local/release/`；构建回执在该目录下唯一的 `native-*` 子目录里。封装命令返回最终 ZIP 路径和 SHA256。

## 一键构建并封装

仍可用原命令，每次只构建当前目标。先运行一次 `pnpm --filter @open-design/tools-pack build`。

```sh
pnpm tools-pack mac release-ndsc --arch arm64 --json
pnpm tools-pack mac release-ndsc --arch x64 --json
pnpm tools-pack win release-ndsc --arch x64 --json
```

## 没有 Developer ID：macOS 内部临时签名包

仅在受控内网分发时使用。两个脚本都显式传入 `--mac-adhoc`，不依赖 Developer ID，不做 Apple 公证。构建脚本使用现有的临时签名流程，封装仍校验 DMG 和 Payload 中的签名完整性、配置、版本与架构，输出 `EasyDesign-<version>-mac-arm64-adhoc.zip`；Intel 构建机把目标改成 `mac-x64`。这不替代签名发布包：临时签名不证明开发者身份。Windows 签名规则及 `release-ndsc` 的默认证书要求不变。

```sh
pnpm --filter @open-design/tools-pack ndsc:build --target mac-arm64 --mac-adhoc
pnpm --filter @open-design/tools-pack ndsc:bundle --target mac-arm64 --mac-adhoc --receipt "/实际路径/native-build.json"
```

通过可信渠道单独核对发布方提供的 SHA256，优先按 macOS 的「系统设置 → 隐私与安全性」提示确认。如果有效的本项目临时签名包安装后仅因隔离标记被拦截，且设备策略允许，先确认标记存在，再只移除 EasyDesign 的隔离属性：

```sh
xattr -p com.apple.quarantine "/Applications/EasyDesign.app"
xattr -dr com.apple.quarantine "/Applications/EasyDesign.app"
```

不要对来源未知或校验不一致的文件执行，不要用 `xattr -cr` 清除其他扩展属性，也不要关闭系统安全检查。签名验证失败不是隔离标记问题，应停止安装。

NDSC 服务升级、网关分发范围和客户端验证见 [验收指南](../../../docs/testing/easydesign-ndsc-release.md)；上述命令不上传文件、不部署服务。
