/**
 * 沙箱承载页独立构建入口：由 scripts/build-sandbox-bundles.mjs 打包为
 * 自包含 IIFE 文本（src/generated/sandbox-bundles.ts），经
 * sandboxCarrierDocument 生成独立承载页 HTML。禁止依赖 Function.toString()
 * 拼接（产品构建压缩会重命名函数与闭包引用）。
 */
import { sandboxCarrierMain } from "./sandbox.js";

sandboxCarrierMain();
