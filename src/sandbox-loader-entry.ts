/**
 * 沙箱引导页独立构建入口：由 scripts/build-sandbox-bundles.mjs 打包为
 * 自包含 IIFE 文本（src/generated/sandbox-bundles.ts），运行时经
 * sandboxLoaderScriptSource 注入受控 cfg 后执行。禁止依赖 Function.toString()
 * 拼接（产品构建压缩会重命名函数与闭包引用）。
 */
import { sandboxLoaderMain } from "./sandbox.js";

sandboxLoaderMain();
