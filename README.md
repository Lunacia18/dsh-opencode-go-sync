# dsh-opencode-go-sync

DeepSeek Harness（DSH）跨平台插件（支持 Windows / Linux / macOS）：通过官方扩展点 `ctx.piAiProviders.register()` 自动将 OpenCode Go 线上模型目录（`https://opencode.ai/inference/go/openai/v1/models`）同步到 `llm-pi-ai`，无需手工维护 `cordis.patch.yml` 或修改 `node_modules`。

## 功能
- **主路由 `opencode-go` 自动同步**：
  - 自动更新内置目录中已有模型的显示名称（如 `DeepSeek V4.1 Flash 1017` -> `DeepSeek V4.1 Flash 1214`）、上下文窗口、最大输出与图片模态；未变更的模型保持纯 ID 继承，不额外覆盖请求 `maxTokens` 上限，保留内置 `compat` 与推理档位。
  - 自动隐藏线上已下线的废弃模型（如 `muse-ember-1.1-free`）。
- **线上新模型自动挂载**：
  - 对本地 `pi-ai` 尚未收录的线上新模型（如 `deepseek-v4.1-flash-fast`、`muse-ember-1.1`），按协议自动注册到复用同一 `OPENCODE_GO_API_KEY` 的辅助路由（`opencode-go-openai`、`opencode-go-responses`、`opencode-go-anthropic`、`opencode-go-google`）。
  - 后续升级 DSH 后，若内置 `pi-ai` 已收录这些模型，辅助路由会自动收缩/注销，模型归入主路由 `opencode-go`。
- **热更新 & 离线兜底**：
  - 启动时先应用本地缓存（`~/.dsh/cache/opencode-go-models.json`，Windows 下为 `%USERPROFILE%\.dsh\cache\opencode-go-models.json`），随后异步拉取最新线上目录并每小时（可配）热刷新；断网时自动保留当前可用目录。
  - 若线上返回为空、与内置目录零交集或主路由应用失败，自动放弃替换并**保留既有磁盘缓存**，防止上游故障清空路由或污染离线兜底；响应体限制为 4 MiB（含流式字节计数上限）。

## 安装步骤（Windows / Linux / macOS 通用）

### 1. 先确认 OpenCode Go 密钥已配置
- 如果你已经在 DSH Web 的 **设置 → 模型** 页面添加过 `opencode-go` 并填好了 API Key，默认密钥引用名就是 `OPENCODE_GO_API_KEY`，直接看下一步即可。
- 如果还没配置密钥：建议**先在 DSH「设置 → 模型」里添加 `opencode-go` 并填好 API Key**，再安装本插件（因为安装本插件后 `opencode-go` 会由插件接管；若日后需要更换密钥，可在设置页暂时关闭 `dsh-opencode-go-sync` 的 `enabled`，在模型页改完 Key 再重新开启）。
- 如果你是通过系统环境变量 `OPENCODE_API_KEY` 鉴权的：安装后在 DSH 设置页打开 `dsh-opencode-go-sync`，将 `apiKeyEnv` 改为 `OPENCODE_API_KEY`（或留空以走原生环境发现）。

### 2. 安装插件包（标准 npm/DSH `.tgz` 包）

#### 方式一：通过 DSH Web 界面一键安装（推荐）
1. 打开 DSH Web 侧栏 **插件 → 添加插件**；
2. 粘贴 GitHub Release 的 `.tgz` 直链（无需手动下载，也不用保留本地文件）：
   ```text
   https://github.com/Lunacia18/dsh-opencode-go-sync/releases/download/v0.2.1/dsh-opencode-go-sync-0.2.1.tgz
   ```
3. 点击安装，完成后点击 **立即启用**。

#### 方式二：通过命令行直接从 Release 直链安装
```bash
dsh plugin --profile web add https://github.com/Lunacia18/dsh-opencode-go-sync/releases/download/v0.2.1/dsh-opencode-go-sync-0.2.1.tgz
```

#### 方式三：离线 / 本地 `.tgz` 导入（适合无法直连 GitHub 的环境）
从 [Releases](https://github.com/Lunacia18/dsh-opencode-go-sync/releases) 下载 `dsh-opencode-go-sync-0.2.1.tgz` 到一个**长期保留**的目录（不要删掉原文件），然后任选其一：
- **DSH Web 界面**：侧栏 **插件 → 添加插件**，输入该 `.tgz` 的**本地绝对路径**（例如 Windows 下 `C:\Users\你的用户名\.dsh\plugins\dsh-opencode-go-sync-0.2.1.tgz`，Linux/macOS 下 `/path/to/dsh-opencode-go-sync-0.2.1.tgz`）；
- **命令行**：进入 `.tgz` 所在目录执行：
  ```bash
  dsh plugin --profile web add ./dsh-opencode-go-sync-0.2.1.tgz
  ```

*(若使用其他 profile 如 `tui`，把 `--profile web` 换成对应名称。注意：由于仓库本身不提交 `dist/` 编译产物，请安装 Release 中的 `.tgz` 包而不是直接粘贴裸 GitHub 仓库地址。)*

### 3. 重启一次 DSH
安装完成后重启 `dsh web`（或重启你的 DSH 进程）即可生效。之后每隔 60 分钟自动热同步，无需再重启。

## 配置项
可在 DSH 设置页的 `dsh-opencode-go-sync` 分区中调整，或在 `cordis.patch.yml` 中覆盖：
- `enabled`（默认 `true`）：设为 `false` 即停用插件，回退到 `llm-pi-ai` 原始配置。
- `apiKeyEnv`（默认 `OPENCODE_GO_API_KEY`）：凭据引用名（留空时主路由走 `pi-ai` 原生 `OPENCODE_API_KEY` 环境发现，辅助路由回退到 `OPENCODE_API_KEY`）。
- `displayName`（默认 `OpenCode Go`）：主路由显示名称。
- `modelsUrl`（默认 `https://opencode.ai/inference/go/openai/v1/models`）：线上模型列表接口地址。
- `refreshIntervalMinutes`（默认 `60`）：后台定时刷新间隔（5–1440 分钟）。
- `syncNewModels`（默认 `true`）：是否为内置目录尚未收录的线上新模型创建辅助路由。
- `pruneRemovedModels`（默认 `true`）：是否自动隐藏线上已下线模型。
- `requestTimeoutMs`（默认 `15000`）：请求超时时间（1000–60000 毫秒）。

## 卸载
```bash
dsh plugin --profile web remove dsh-opencode-go-sync
```
卸载后重启 DSH 即可无损回退到原 `opencode-go` 配置。

## 开发与构建

本项目使用 TypeScript（ESM、`NodeNext`）、`pnpm` 与 `vitest`，零运行时 `dependencies`。`@deepseek-ai/schemastery` 声明为可选 `peerDependency`（供 DSH `link:` 安装时通过 `routeLinked` 复用宿主单例）并作为 `devDependency` 供本地类型检查与测试。

```bash
pnpm install        # 安装开发依赖
pnpm run typecheck  # 类型检查（src + tests + vitest.config.ts）
pnpm run test       # 运行 Vitest 单元测试
pnpm run build      # 编译 src/ -> dist/（含 .d.ts 与 source map）
pnpm pack           # 自动执行 prepack 构建并生成 .tgz 分发包
```

### 本地源码链接调试
```bash
pnpm run build
dsh plugin --profile web add link:$(pwd)
```
