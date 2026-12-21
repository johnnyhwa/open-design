# EasyDesign 正式出包

版本由 [release.json](release.json) 指定。构建前确认目标环境为 Node 24、仓库锁定的 pnpm 和已安装依赖；正式包建议从干净的交付提交构建。签名发布包的构建回执只记录 Git HEAD，不记录未提交的源码。

## 构建 NDSC 上传包

在仓库根目录执行。自动按当前系统和 Node 进程架构选择 `win-x64`、`mac-arm64` 或 `mac-x64`：

```sh
pnpm --filter @open-design/tools-pack ndsc:build
```

命令构建原生安装器和启动器 Payload，校验版本、架构、包内 NDSC 配置、签名和 SHA256 后生成 `EasyDesign-<version>-<target>.zip`。**上传最后输出的 JSON 中 `archive.path` 指向的 ZIP**：根目录只有 `manifest.json`、安装器和原生 Payload（macOS 为 `payload.zip`，Windows 为 `payload.7z`）。

Windows 同时输出 `installer.path` 指向的签名 EXE：`EasyDesign-<version>-setup.exe`。它和 ZIP 内的安装器完全一致，可单独用于直接安装；NDSC 应用内更新发布页只上传 ZIP。

仍可显式传 `--target`。默认输出目录为 `.tmp/tools-pack/out/<mac|win>/namespaces/ndsc-local/release/`；可用 `--dir` 指定构建根目录，建议传绝对路径。已有同名产物不会被覆盖。

## Windows 内网分发：只构建 EXE

在 Windows x64（Node x64）上，从仓库根目录运行。需安装 NSIS（`makensis`），或已有 electron-builder 的 NSIS 缓存；不需要 SignTool 或代码签名证书。

```powershell
pnpm --filter @open-design/tools-pack ndsc:build --installer-only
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

### Windows 独立发布机

开发机无需配置签名。用授权的 Windows x64 发布账号（或在该机上以同一账号运行的内部 CI）检出受保护分支上已审核的发布提交。该账号的证书存储 `Cert:\CurrentUser\My` 必须能使用有效的代码签名证书及对应私钥。按公司流程配置私钥访问权限，不要把证书文件、密码或私钥放进仓库、日志或构建产物。

在发布账号环境中设置 `OD_WIN_SIGN_CERT_SHA1`（证书指纹）、`OD_NDSC_AUTH_ORIGIN`，必要时设置 `OD_WIN_SIGNTOOL_PATH`（Windows SDK 的 `signtool.exe`）、`OD_WIN_SIGN_TIMESTAMP_URL`（发布机可访问的批准时间戳服务）和 `NDSC_RELEASE_ORIGIN`。安装 Node 24、仓库锁定的 pnpm、依赖和 NSIS 后，在仓库根目录执行：

```powershell
pnpm --filter @open-design/tools-pack ndsc:build --check-signing
pnpm --filter @open-design/tools-pack ndsc:build
```

第一条只检查目标、NDSC 配置、SignTool 是否存在和证书有效期及私钥关联，不签名、不构建。第二条才真正签名、校验并生成 ZIP；失败不会降级为免签名产物。内部 CI 可把两条命令放在同一个受限的发布任务，任一步失败即停止，只将输出 JSON 中 `archive.path` 指向的 ZIP 保存为受限制品；仍需由有权限的人员上传 NDSC。

## 分步构建或封装已有产物

需要保留原生文件时，使用 `--native-only`。它输出以 `EasyDesign-<version>-<target>` 命名的安装器和 Payload，以及 `native-build.json`。封装时使用同一目标环境、版本、NDSC 地址和签名模式，保留回执所在的 `native-*` 目录。

```sh
pnpm --filter @open-design/tools-pack ndsc:build --target mac-arm64 --native-only
pnpm --filter @open-design/tools-pack ndsc:bundle --target mac-arm64 --receipt "/实际路径/native-build.json"
```

Windows 可用：

```powershell
pnpm --filter @open-design/tools-pack ndsc:build --target win-x64 --native-only
pnpm --filter @open-design/tools-pack ndsc:bundle --target win-x64 --receipt "C:\绝对路径\native-build.json"
```

旧版回执仍可直接封装，无需重建或手动改名。一键构建若在封装时失败，错误会给出保留的回执路径；处理失败原因后可从该回执重试。使用 `--receipt` 时建议传绝对路径。

## tools-pack 兼容入口

仍可用原命令，每次只构建当前目标。先运行一次 `pnpm --filter @open-design/tools-pack build`。

```sh
pnpm tools-pack mac release-ndsc --arch arm64 --json
pnpm tools-pack mac release-ndsc --arch x64 --json
pnpm tools-pack win release-ndsc --arch x64 --json
```

## 没有 Developer ID：macOS 内部临时签名包

仅在受控内网分发时使用，不依赖 Developer ID，不做 Apple 公证。封装仍校验 DMG 和 Payload 中的签名完整性、配置、版本与架构，输出 `EasyDesign-<version>-mac-arm64-adhoc.zip`；Intel 构建机把目标改成 `mac-x64`。这不替代签名发布包：临时签名不证明开发者身份。Windows 签名规则及 `release-ndsc` 的默认证书要求不变。

```sh
pnpm --filter @open-design/tools-pack ndsc:build --target mac-arm64 --mac-adhoc
```

若使用 `--native-only` 分步出包，构建和封装命令都必须显式传入 `--mac-adhoc`。

### Apple Silicon 一次构建两个架构

在 Apple Silicon Mac 上，用原生 ARM64 Node 24 和 Corepack 安装仓库依赖，确认 Rosetta 已安装后，在根目录执行：

```sh
pnpm build:mac
```

命令使用当前工作区的源码，在隔离目录安装 Intel 依赖，不更改主工作区的 `node_modules`。首次运行需联网下载同版本的 x64 Node。一次生成 ARM64 和 Intel 各一份临时签名 DMG（直接安装）和 ZIP（NDSC 上传）；四份文件位于命令打印的 `.tmp/easydesign-mac-*` 目录。失败时保留已生成的产物和中间文件，不覆盖旧包。

通过可信渠道单独核对发布方提供的 SHA256，优先按 macOS 的「系统设置 → 隐私与安全性」提示确认。如果有效的本项目临时签名包安装后仅因隔离标记被拦截，且设备策略允许，先确认标记存在，再只移除 EasyDesign 的隔离属性：

```sh
xattr -p com.apple.quarantine "/Applications/EasyDesign.app"
xattr -dr com.apple.quarantine "/Applications/EasyDesign.app"
```

不要对来源未知或校验不一致的文件执行，不要用 `xattr -cr` 清除其他扩展属性，也不要关闭系统安全检查。签名验证失败不是隔离标记问题，应停止安装。

NDSC 服务升级、网关分发范围和客户端验证见 [验收指南](../../../docs/testing/easydesign-ndsc-release.md)；上述命令不上传文件、不部署服务。
