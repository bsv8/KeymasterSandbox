# KeymasterSandbox

Keymaster Files 沙箱装载器（npm 包名 `keymaster-sandbox`），Web 钱包与 CLI Web 共用。负责资源装配、隔离文档（Loader/Carrier）、业务 MessagePort 交接与应用文档加载通知。不解析 Connect 方法、不持有钱包授权，与 `keymaster-connect` 互不导入，通过文档端口约定配合；沙盒应用继续只使用完整的 Connect SDK。

## 网络隔离范围

装载器使用浏览器原生的 iframe sandbox、CSP 和设备权限限制。宿主按下文部署承载页，并验证 fetch、WebSocket、图片、Worker 请求、自身导航与顶层导航均无法访问外部目标。浏览器仍可能为应用发起 DNS 预取和 WebRTC STUN 探测。请勿将沙箱视为完全离线环境，或假定应用取得的数据无法外传。

## 宿主接入

宿主从根入口导入 `sandboxCarrierInitMessage`、`sandboxLoaderDocument`、`sandboxCarrierDocument` 与 `SandboxLoaderConfig`：

1. 宿主提供 `/sandbox-carrier.html`，内容为 `sandboxCarrierDocument()`。响应头只限制谁能嵌入本页（`Content-Security-Policy: frame-ancestors 'self'` 与 `X-Frame-Options: SAMEORIGIN`，不扩大到普通页面）；页内 CSP meta（紧跟字符集声明、早于任何脚本输出 `frame-src 'none'`）限制内层框架的外部导航。
2. 宿主以 `sandboxCarrierInitMessage(instanceId, cfg, sandboxLoaderDocument(cfg))` 初始化承载页；`cfg` 含 `token`、`generation`、`entrySeedHashHex` 与 `expected[]`（每项 `seedHashHex`/`mime`/`size`），均取自宿主可信实例。
3. 承载页创建内层 `sandbox="allow-scripts"` iframe（属性见 `SANDBOX_IFRAME_SANDBOX`/`SANDBOX_IFRAME_ALLOW`）。文件端口只交付启动集合及其控制消息；装配完成后 Loader 把业务端口一端转交宿主，另一端经文档垫片交给应用：垫片在应用脚本前设置 `__KEYMASTER_SANDBOX_SHIM__`、`__KEYMASTER_SANDBOX_PORT_READY__`，端口到达后提供 `__KEYMASTER_SANDBOX_BUSINESS_PORT__`。
4. 宿主把收到的业务端口绑定到该实例的 Connect Receiver；请求、回包、取消和事件全部走该端口。应用文档 `load` 后垫片经业务端口报告一次 `keymaster-sandbox-entry-loaded`，宿主单独处理该通知，不把它加入 Connect 方法表。
5. 承载页收到浏览器强制执行的 `frame-src` 违规事件后向同源宿主发送 `sandbox-navigation-blocked`。宿主核对消息来源、承载页窗口、实例和代际，关闭对应视图并释放连接与待批请求。

来源、窗口、令牌与代际检查，及装载成功与业务授权的分离规则，见工程仓《Keymaster Sandbox 组件边界与实施细则》与《双端应用启动实施细则》。

## 构建

- `pnpm run typecheck`：类型检查（`src/generated/sandbox-bundles.ts` 已提交，干净目录可直接检查）。
- `pnpm run build`：先由 `scripts/build-sandbox-bundles.mjs`（esbuild）从源码生成两份自包含浏览器 IIFE 并写入 `src/generated/sandbox-bundles.ts`（禁止手改生成内容），再经 tsup 生成 `dist/` JS 与类型。
