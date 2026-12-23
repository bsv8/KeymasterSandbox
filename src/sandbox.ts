/**
 * Files 沙箱装载器（Web 钱包与 CLI Web 共用同一实现）。
 *
 * 宿主创建 `sandbox="allow-scripts"` 的不透明来源 iframe，srcdoc 为
 * `sandboxLoaderDocument(...)` 的受控引导页；引导页在可信阶段接收一次性
 * MessagePort 与全部已验证文件，装配完成后导航到入口 Blob URL，并把业务
 * MessagePort 分别交给宿主（绑定 Receiver）与应用文档垫片（SDK Client 经该端口通信）。
 * 应用脚本不在宿主页执行；引导脚本的全部状态只存在于引导文档闭包内，
 * 导航到 Blob 入口后应用无法读取。
 */

import { SANDBOX_CARRIER_BUNDLE, SANDBOX_LOADER_BUNDLE } from "./generated/sandbox-bundles.js";

export type SandboxTextKind = "html" | "css" | "js";

export interface SandboxRef {
  start: number;
  end: number;
  hash: string;
  /** 引用上下文提示（script/style/image/css），供多 MIME 同哈希时选 Blob 类型。 */
  hint?: string;
}

const HASH_RE = "[0-9a-f]{64}";

function collectMatches(text: string, re: RegExp, hashGroup: number, out: SandboxRef[], hint?: string): void {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const hash = m[hashGroup]!;
    const at = m[0].indexOf(`./${hash}`);
    if (at < 0) continue;
    out.push({ start: m.index + at + 2, end: m.index + at + 2 + 64, hash, ...(hint ? { hint } : {}) });
  }
}

/** 在文本中提取 `./<SeedHash>` 哈希引用（语法位置与 Publisher 改写约定一致）。 */
export function sandboxExtractRefs(kind: SandboxTextKind, text: string): SandboxRef[] {
  const out: SandboxRef[] = [];
  if (kind === "html") {
    collectMatches(text, new RegExp(`<script\\b[^>]*?\\bsrc\\s*=\\s*(["'])\\.\\/(${HASH_RE})\\1`, "gi"), 2, out, "script");
    collectMatches(text, new RegExp(`<link\\b[^>]*?\\bhref\\s*=\\s*(["'])\\.\\/(${HASH_RE})\\1`, "gi"), 2, out, "style");
    collectMatches(text, new RegExp(`<(?:img|source|video|audio|embed|input)\\b[^>]*?\\b(?:src|poster)\\s*=\\s*(["'])\\.\\/(${HASH_RE})\\1`, "gi"), 2, out, "image");
    collectMatches(text, new RegExp(`\\b(?:src|href|poster)\\s*=\\s*(["'])\\.\\/(${HASH_RE})\\1`, "gi"), 2, out);
    // srcset 属性值内部的候选 URL
    const srcset = new RegExp(`\\bsrcset\\s*=\\s*(["'])((?:(?!\\1).)*)\\1`, "gi");
    let m: RegExpExecArray | null;
    while ((m = srcset.exec(text)) !== null) {
      const value = m[2]!;
      const valueStart = m.index + m[0].indexOf(m[1]!) + 1;
      const token = new RegExp(`(^|[\\s,])\\.\\/(${HASH_RE})`, "g");
      let t: RegExpExecArray | null;
      while ((t = token.exec(value)) !== null) {
        const at = valueStart + t.index + t[1]!.length + 2;
        out.push({ start: at, end: at + 64, hash: t[2]!, hint: "image" });
      }
    }
  } else if (kind === "css") {
    collectMatches(text, new RegExp(`url\\(\\s*(["']?)\\.\\/(${HASH_RE})\\1\\s*\\)`, "gi"), 2, out, "css");
    collectMatches(text, new RegExp(`@import\\s+(["'])\\.\\/(${HASH_RE})\\1`, "gi"), 2, out, "style");
  } else {
    collectMatches(text, new RegExp(`\\b(?:import|from)\\s*\\(?\\s*(["'\`])\\.\\/(${HASH_RE})\\1`, "g"), 2, out, "script");
    collectMatches(text, new RegExp(`new\\s+URL\\s*\\(\\s*(["'\`])\\.\\/(${HASH_RE})\\1`, "g"), 2, out, "script");
    collectMatches(text, new RegExp(`new\\s+(?:Worker|SharedWorker)\\s*\\(\\s*(?:new\\s+URL\\s*\\(\\s*)?(["'\`])\\.\\/(${HASH_RE})\\1`, "g"), 2, out, "script");
    // Vite 预加载依赖数组中的静态字符串（数组/参数位置）也是构建期确定引用。
    collectMatches(text, new RegExp(`(^|[\\[,])\\s*(["'])\\.\\/(${HASH_RE})\\2`, "gm"), 3, out);
  }
  if (kind === "html") {
    // 与 Publisher 的语法级识别范围对齐：HTML 注释与非执行脚本（数据脚本等）
    // 内部的哈希引用不参与装配依赖收集，避免误报缺少启动资源。
    const masked: [number, number][] = [];
    for (const m of text.matchAll(/<!--[\s\S]*?-->/g)) masked.push([m.index, m.index + m[0].length]);
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
    let sm: RegExpExecArray | null;
    while ((sm = scriptRe.exec(text)) !== null) {
      const typeMatch = /\btype\s*=\s*(["']?)([^"'\s>]*)\1/i.exec(sm[1]!);
      const type = typeMatch ? typeMatch[2]!.trim().toLowerCase() : "";
      if (!["", "module", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript"].includes(type)) {
        const contentStart = text.indexOf(">", sm.index) + 1;
        masked.push([contentStart, contentStart + sm[2]!.length]);
      }
    }
    if (masked.length) {
      for (let i = out.length - 1; i >= 0; i--) {
        const r = out[i]!;
        if (masked.some(([a, b]) => r.start >= a && r.start < b)) out.splice(i, 1);
      }
    }
  }
  out.sort((a, b) => a.start - b.start);
  // 去重叠：同一 span 只保留一次（后出现的重复模式命中丢弃）
  return out.filter((r, i) => i === 0 || r.start !== out[i - 1]!.start || r.hash !== out[i - 1]!.hash);
}

/** 把文本中的 `./<hash>` 引用替换为 urlForHash(hash)；缺失哈希返回 null 表示装配失败。 */
export function sandboxRewrite(kind: SandboxTextKind, text: string, urlForHash: (hash: string, hint?: string) => string | null): string | null {
  const refs = sandboxExtractRefs(kind, text);
  let result = text;
  for (let i = refs.length - 1; i >= 0; i--) {
    const ref = refs[i]!;
    const url = urlForHash(ref.hash, ref.hint);
    if (url === null) return null;
    result = result.slice(0, ref.start - 2) + url + result.slice(ref.end);
  }
  return result;
}

export function sandboxKindForMime(mime: string): SandboxTextKind | null {
  const m = mime.toLowerCase().split(";")[0]!.trim();
  if (m === "text/html") return "html";
  if (m === "text/css") return "css";
  if (m === "text/javascript" || m === "application/javascript" || m === "text/ecmascript" || m === "module") return "js";
  return null;
}

/** 装配后应用文档的 CSP：仅 Blob 资源可加载，外连/导航/表单/对象/嵌套框架全部拒绝。 */
export const SANDBOX_APP_CSP =
  "default-src 'none'; script-src blob: 'wasm-unsafe-eval'; style-src blob:; img-src blob: data:; font-src blob: data:; media-src blob:; worker-src blob: data:; connect-src blob:; child-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
export const SANDBOX_APP_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_APP_CSP}">`;
/** 引导文档 CSP：仅允许内嵌引导脚本，直连全部拒绝。 */
export const SANDBOX_LOADER_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** iframe 建议属性：仅脚本，设备能力全部拒绝。 */
export const SANDBOX_IFRAME_SANDBOX = "allow-scripts";
export const SANDBOX_IFRAME_ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'";

export interface SandboxExpectedResource {
  seedHashHex: string;
  mime: string;
  size: number;
}
export interface SandboxLoaderConfig {
  token: string;
  generation: string;
  entrySeedHashHex: string;
  expected: SandboxExpectedResource[];
}

/**
 * 引导主函数：自包含（不引用模块导入与外部闭包），其 toString 源码即
 * srcdoc 内嵌脚本。只在引导阶段接受父窗口交接；装配失败时只向父窗口报告
 * 错误，绝不执行入口。
 */
export function sandboxLoaderMain(): void {
  const w = window as unknown as Record<string, unknown>;
  const cfg = w.__KEYMASTER_SANDBOX__ as SandboxLoaderConfig | undefined;
  delete w.__KEYMASTER_SANDBOX__;
  if (!cfg) return;
  const parentWin = window.parent;
  const files = new Map<string, { mime: string; bytes: Uint8Array }>();
  // 同哈希多 MIME：内容只收一份，资源描述保留全部 MIME。
  const expectedByHash = new Map<string, { mimes: string[]; size: number; primaryMime: string }>();
  for (const r of cfg.expected) {
    const group = expectedByHash.get(r.seedHashHex);
    if (group) {
      if (!group.mimes.includes(r.mime)) group.mimes.push(r.mime);
    } else {
      expectedByHash.set(r.seedHashHex, { mimes: [r.mime], size: r.size, primaryMime: r.mime });
    }
  }
  for (const group of expectedByHash.values()) {
    group.primaryMime = group.mimes.find((m) => sandboxKindForMime(m)) ?? group.mimes[0]!;
  }
  let started = false;

  const reportError = (message: string) => {
    try { parentWin.postMessage({ type: "keymaster-sandbox-error", generation: cfg.generation, message }, "*"); } catch { /* 宿主已退出 */ }
  };

  const assemble = () => {
    try {
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      const textOf = (hash: string): { kind: SandboxTextKind; text: string } | null => {
        const f = files.get(hash)!;
        const kind = sandboxKindForMime(f.mime);
        if (!kind) return null;
        return { kind, text: decoder.decode(f.bytes) };
      };
      // 自入口 DFS 求后序（叶子在前）；循环在 Publisher 侧已拒绝，这里再防一层。
      const order: string[] = [];
      const state = new Map<string, number>();
      const visit = (hash: string) => {
        const st = state.get(hash) ?? 0;
        if (st === 2) return;
        if (st === 1) throw new Error(`循环资源引用：${hash}`);
        if (!files.has(hash)) throw new Error(`缺少启动资源：${hash}`);
        state.set(hash, 1);
        const t = textOf(hash);
        if (t) for (const ref of sandboxExtractRefs(t.kind, t.text)) visit(ref.hash);
        state.set(hash, 2);
        order.push(hash);
      };
      visit(cfg.entrySeedHashHex);
      // 按哈希创建 Blob URL（同哈希多 MIME 各一份，内容按哈希一份、只改写一次）。
      const pickMime = (hash: string, hint?: string): string | null => {
        const group = expectedByHash.get(hash);
        if (!group) return null;
        const jsMime = group.mimes.find((m) => m === "text/javascript" || m === "application/javascript") ;
        if (hint === "script" && jsMime) return jsMime;
        if (hint === "style") {
          const css = group.mimes.find((m) => m === "text/css");
          if (css) return css;
        }
        if (hint === "image") {
          const img = group.mimes.find((m) => m.startsWith("image/"));
          if (img) return img;
        }
        if (hint === "css") {
          const css = group.mimes.find((m) => m === "text/css" || m.startsWith("font/") || m.startsWith("image/"));
          if (css) return css;
        }
        return group.mimes[0]!;
      };
      const urls = new Map<string, string>();
      const urlFor = (hash: string, hint?: string): string | null => {
        const mime = pickMime(hash, hint);
        if (!mime) return null;
        return urls.get(`${hash}\n${mime}`) ?? null;
      };
      for (const hash of order) {
        const f = files.get(hash)!;
        const t = textOf(hash);
        let bytes: Uint8Array = f.bytes;
        if (t) {
          const rewritten = sandboxRewrite(t.kind, t.text, (h, hint) => {
            const depUrl = (() => {
              // 依赖先于当前文件装配（后序），其 Blob 已创建；按引用上下文选型。
              const depMime = pickMime(h, hint);
              return depMime ? urls.get(`${h}\n${depMime}`) ?? null : null;
            })();
            return depUrl;
          });
          if (rewritten === null) throw new Error(`引用未装配资源：${hash}`);
          bytes = encoder.encode(rewritten);
        }
        const group = expectedByHash.get(hash)!;
        for (const mime of group.mimes) {
          const blob = new Blob([bytes as BlobPart], { type: mime });
          urls.set(`${hash}\n${mime}`, URL.createObjectURL(blob));
        }
      }
      // 模块 Worker：data: URL 垫片（不透明来源下模块 Blob 跨源不可加载，见既有说明）。
      const toBase64 = (bytes: Uint8Array): string => {
        let bin = "";
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
        }
        return btoa(bin);
      };
      const dataUrlFor = (hash: string, stack = new Set<string>()): string => {
        if (stack.has(hash)) throw new Error(`Worker 子图循环引用：${hash}`);
        const f = files.get(hash)!;
        const kind = sandboxKindForMime(f.mime);
        let bytes: Uint8Array = f.bytes;
        if (kind === "js" || kind === "css") {
          const text = decoder.decode(f.bytes);
          const rewritten = sandboxRewrite(kind, text, (h) => {
            const dep = files.get(h);
            if (!dep) return null;
            return dataUrlFor(h, new Set([...stack, hash]));
          });
          if (rewritten === null) throw new Error(`Worker 子图引用未装配：${hash}`);
          bytes = encoder.encode(rewritten);
        }
        return `data:${f.mime};base64,${toBase64(bytes)}`;
      };
      const workerCandidateHashes = new Set<string>();
      for (const hash of files.keys()) {
        const t = textOf(hash);
        if (!t || t.kind !== "js") continue;
        for (const m of t.text.matchAll(/new\s+URL\s*\(\s*["'`]\.\/([0-9a-f]{64})/g)) workerCandidateHashes.add(m[1]!);
        for (const m of t.text.matchAll(/new\s+(?:Worker|SharedWorker)\b[^;]{0,160}?["'`]\.\/([0-9a-f]{64})/g)) workerCandidateHashes.add(m[1]!);
      }
      const workerMap: Record<string, string> = {};
      for (const h of workerCandidateHashes) {
        const mime = pickMime(h, "script");
        const u = mime ? urls.get(`${h}\n${mime}`) : undefined;
        if (!u || !files.has(h)) continue;
        try { workerMap[u] = dataUrlFor(h); } catch { /* 子图不可装配的候选不注入，交由原构造报错 */ }
      }
      // 业务端口：装配前创建通道，一端先交给承载页转交钱包宿主（绑定实例身份），
      // 另一端在入口写入后转交应用文档内的垫片（SDK 经该端口通信，不走窗口消息）。
      const businessChannel = new MessageChannel();
      try {
        parentWin.postMessage({ type: "keymaster-sandbox-business-port", token: cfg.token, generation: cfg.generation }, "*", [businessChannel.port2]);
        // 应用文档侧端口先交承载页保管，待垫片就绪后由承载页转交（文档替换后旧领域自投递不可靠）。
        parentWin.postMessage({ type: "keymaster-sandbox-business-port-app", token: cfg.token, generation: cfg.generation }, "*", [businessChannel.port1]);
      } catch (e) {
        throw new Error(`业务端口交接失败：${e instanceof Error ? e.message : String(e)}`);
      }
      const genJson = JSON.stringify(cfg.generation);
      // 垫片只做两件事：接收业务端口、文档 load 后经端口报告一次 entry-loaded
      // （端口未就绪时保留通知直至交接）。应用自身 JS 抛错/初始化失败/白屏
      // 不改变启动结果；装载失败由装载器经承载页 sandbox-error 报告。
      const shimCode = `(()=>{try{
window.__KEYMASTER_SANDBOX_SHIM__=true;
let __port=null,__loaded=false,__signalled=false,__resolvePort=null;
window.__KEYMASTER_SANDBOX_PORT_READY__=new Promise(r=>{__resolvePort=r;});
const __signal=()=>{if(__loaded&&__port&&!__signalled){__signalled=true;try{__port.postMessage({type:"keymaster-sandbox-entry-loaded",generation:${genJson}});}catch(e){}}};
window.addEventListener("message",e=>{const d=e.data||{};if(d.type==="keymaster-sandbox-business-port"&&d.generation===${genJson}&&e.ports&&e.ports[0]){__port=e.ports[0];window.__KEYMASTER_SANDBOX_BUSINESS_PORT__=__port;if(__resolvePort)__resolvePort(__port);__signal();}});
window.addEventListener("keymaster-sandbox-document-loaded",()=>{__loaded=true;__signal();});
try{window.parent.postMessage({type:"keymaster-sandbox-shim-ready",generation:${genJson}},"*");}catch(_){}
const __OrigWorker=window.Worker;const __workerMap=${JSON.stringify(workerMap)};
window.Worker=function(u,o){try{const s=String(u);if(o&&o.type==="module"&&__workerMap[s])return new __OrigWorker(__workerMap[s],o);}catch(e){}return new __OrigWorker(u,o);};
window.Worker.prototype=__OrigWorker.prototype;
}catch(e){}})();`;
      const shimUrl = URL.createObjectURL(new Blob([shimCode], { type: "text/javascript" }));
      const shimScript = `<script src="${shimUrl}"></script>`;
      // Chromium 拒绝不透明来源 iframe 顶层导航到 blob: URL；改在当前文档内写入已装配入口。
      const entryText = decoder.decode(files.get(cfg.entrySeedHashHex)!.bytes);
      const rewrittenEntry = sandboxRewrite("html", entryText, urlFor);
      if (rewrittenEntry === null) throw new Error("入口引用未装配");
      let html = rewrittenEntry;
      const csp = SANDBOX_APP_CSP_META + shimScript;
      const headOpen = /<head(\s[^>]*)?>/i.exec(html);
      if (headOpen) {
        html = html.slice(0, headOpen.index + headOpen[0].length) + csp + html.slice(headOpen.index + headOpen[0].length);
      } else {
        const htmlOpen = /<html(\s[^>]*)?>/i.exec(html);
        html = htmlOpen ? html.slice(0, htmlOpen.index + htmlOpen[0].length) + `<head>${csp}</head>` + html.slice(htmlOpen.index + htmlOpen[0].length) : csp + html;
      }
      document.open();
      // 文档 load 监听必须在 open() 之后、写入应用 HTML 之前登记：open() 会
      // 清除原文档关联的监听；监听的是本次应用文档的 load，不是外层承载页
      // 或引导页的 load。load 到达后通知垫片经业务端口报告 entry-loaded。
      const entryLoad = new Promise<void>((resolve) => { window.addEventListener("load", () => resolve(), { once: true }); });
      document.write(html);
      document.close();
      void entryLoad.then(() => { try { window.dispatchEvent(new Event("keymaster-sandbox-document-loaded")); } catch { /* 垫片已失效时忽略 */ } });
    } catch (e) {
      reportError(e instanceof Error ? e.message : String(e));
    }
  };

  const onStart = (event: MessageEvent) => {
    if (started) return;
    if (event.source !== parentWin) return;
    const data = event.data as { type?: unknown; token?: unknown; generation?: unknown } | null;
    if (!data || data.type !== "keymaster-sandbox-start" || data.token !== cfg.token || data.generation !== cfg.generation) return;
    const port = event.ports?.[0] as MessagePort | undefined;
    if (!port) { reportError("缺少文件传输端口"); return; }
    started = true;
    window.removeEventListener("message", onStart);
    port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: unknown; seedHashHex?: unknown; mime?: unknown; bytes?: unknown } | null;
      if (!msg || msg.type !== "keymaster-sandbox-file") return;
      const hash = msg.seedHashHex;
      if (typeof hash !== "string" || !expectedByHash.has(hash)) { reportError(`意外文件：${String(hash)}`); return; }
      const bytes = msg.bytes;
      if (!(bytes instanceof ArrayBuffer)) { reportError("文件负载不是 ArrayBuffer"); return; }
      const exp = expectedByHash.get(hash)!;
      if (bytes.byteLength !== exp.size) { reportError(`文件大小与应用单不一致：${hash}`); return; }
      files.set(hash, { mime: exp.primaryMime, bytes: new Uint8Array(bytes) });
      try { port.postMessage({ type: "keymaster-sandbox-file-ack", seedHashHex: hash }); } catch { /* 宿主已退出 */ }
      if (files.size === expectedByHash.size) assemble();
    };
    try { port.start(); } catch { /* 已启动端口重复 start 无害 */ }
    try { port.postMessage({ type: "keymaster-sandbox-port-ready", generation: cfg.generation }); } catch { /* 宿主已退出 */ }
  };
  window.addEventListener("message", onStart);
  // 通知宿主引导页已就绪监听：宿主收到后才交接一次性端口与全部文件。
  try { parentWin.postMessage({ type: "keymaster-sandbox-listening", generation: cfg.generation }, "*"); } catch { /* 宿主已退出 */ }
}

/** 拼装引导脚本源码：独立构建的自包含 Loader 产物 + 本次实例 cfg。
 * 产物由 scripts/build-sandbox-bundles.mjs 在本包构建期生成，宿主构建的
 * 压缩只搬运字符串常量，不依赖任何函数名或闭包引用在压缩后存活。 */
export function sandboxLoaderScriptSource(cfg: SandboxLoaderConfig): string {
  return `window.__KEYMASTER_SANDBOX__=${JSON.stringify(cfg)};\n${SANDBOX_LOADER_BUNDLE}`;
}

/**
 * 生成宿主 iframe srcdoc：受控引导页（无应用内容）。
 * 引导页不设自身 CSP meta：装配后经 document.write 写入的应用文档
 * 以其 head 首位的 CSP meta 为准；引导阶段文档内只有受控引导脚本。
 */
export function sandboxLoaderDocument(cfg: SandboxLoaderConfig): string {
  // 只转义会提前结束 <script> 元素的序列，其余字符保持原样（正则字面量不受影响）。
  const script = sandboxLoaderScriptSource(cfg).replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html><head><meta charset="utf-8"><title></title></head><body><script>${script}</script></body></html>`;
}

/**
 * 可信承载页主函数（自包含）：钱包外层 iframe 加载本页（HTTP 响应头由宿主
 * 服务器限制为仅同源嵌入，内层导航由页内 CSP meta 约束，见 sandboxCarrierDocument），
 * 本页只做受控转发：创建内层沙箱 iframe、转发文件启动消息（含端口转移）、
 * 核对并精确转发业务端口，其余窗口消息一律不理会。承载页不执行应用脚本。
 */
export function sandboxCarrierMain(): void {
  const ALLOW = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'";
  let cfg: SandboxLoaderConfig | null = null;
  let instanceId = "";
  let inner: HTMLIFrameElement | null = null;
  let started = false;
  let innerReady = false;
  let pendingStartPort: MessagePort | null = null;
  let heldAppPort: MessagePort | null = null;
  // 子文档尝试导航时，由实施 frame-src 的可信父文档通知宿主撤销实例。
  document.addEventListener("securitypolicyviolation", event => {
    if (!event.isTrusted || event.disposition !== "enforce" || event.effectiveDirective !== "frame-src" || !cfg || !inner) return;
    window.parent.postMessage({ type: "sandbox-navigation-blocked", instanceId, generation: cfg.generation }, location.origin);
  });
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: unknown; token?: unknown; generation?: unknown; message?: unknown; instanceId?: unknown; cfg?: SandboxLoaderConfig; loaderDocument?: unknown } | null;
    if (!data || typeof data !== "object") return;
    if (!started) {
      if (event.source !== window.parent) return;
      if (data.type !== "sandbox-carrier-init" || !data.cfg || typeof data.loaderDocument !== "string") return;
      cfg = data.cfg;
      instanceId = typeof data.instanceId === "string" ? data.instanceId : cfg.generation;
      started = true;
      inner = document.createElement("iframe");
      inner.setAttribute("sandbox", "allow-scripts");
      inner.setAttribute("allow", ALLOW);
      inner.referrerPolicy = "no-referrer";
      inner.title = "sandbox";
      inner.style.cssText = "width:100%;height:100%;border:0;display:block";
      inner.srcdoc = data.loaderDocument;
      document.body.append(inner);
      return;
    }
    if (!cfg || !inner) return;
    if (event.source === window.parent) {
      if (data.type === "sandbox-start") {
        const port = event.ports?.[0] as MessagePort | undefined;
        if (innerReady) {
          inner.contentWindow?.postMessage(
            { type: "keymaster-sandbox-start", token: cfg.token, generation: cfg.generation },
            "*",
            port ? [port] : [],
          );
        } else {
          pendingStartPort = port ?? null;
        }
      }
      return;
    }
    if (event.source !== inner.contentWindow) return;
    if (data.type === "keymaster-sandbox-listening") {
      innerReady = true;
      window.parent.postMessage({ type: "sandbox-listening", instanceId, generation: cfg.generation }, "*");
      if (pendingStartPort) {
        const port = pendingStartPort;
        pendingStartPort = null;
        inner.contentWindow?.postMessage({ type: "keymaster-sandbox-start", token: cfg.token, generation: cfg.generation }, "*", [port]);
      }
    } else if (data.type === "keymaster-sandbox-business-port") {
      const port = event.ports?.[0] as MessagePort | undefined;
      if (data.token === cfg.token && data.generation === cfg.generation && port) {
        window.parent.postMessage({ type: "sandbox-business-port", instanceId, generation: cfg.generation }, "*", [port]);
      }
    } else if (data.type === "keymaster-sandbox-business-port-app") {
      const port = event.ports?.[0] as MessagePort | undefined;
      if (data.token === cfg.token && data.generation === cfg.generation && port) {
        heldAppPort = port;
      }
    } else if (data.type === "keymaster-sandbox-shim-ready") {
      if (data.generation === cfg.generation && heldAppPort) {
        const port = heldAppPort;
        heldAppPort = null;
        inner.contentWindow?.postMessage({ type: "keymaster-sandbox-business-port", generation: cfg.generation }, "*", [port]);
      }
    } else if (data.type === "keymaster-sandbox-error") {
      window.parent.postMessage({ type: "sandbox-error", instanceId, message: String(data.message ?? "") }, "*");
    }
  });
  try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: "sandbox-carrier-ready" }, "*"); } catch { /* 无宿主时忽略 */ }
}

/** 宿主侧承载页初始化消息（Web/CLI 共用，避免两端消息格式漂移）。 */
export function sandboxCarrierInitMessage(instanceId: string, cfg: SandboxLoaderConfig, loaderDocument: string): { type: "sandbox-carrier-init"; instanceId: string; cfg: SandboxLoaderConfig; loaderDocument: string } {
  return { type: "sandbox-carrier-init", instanceId, cfg, loaderDocument };
}

/** 独立承载页完整 HTML（宿主以路径 `/sandbox-carrier.html` 提供并设同源嵌入响应头）。
 * 父级 CSP meta 紧跟字符集声明、早于任何脚本输出，只约束其后的内层导航；
 * 响应头负责限制谁能嵌入本页，两者职责不互替。脚本为独立构建的自包含
 * Carrier 产物，产品压缩不影响其执行。 */
export function sandboxCarrierDocument(): string {
  const script = SANDBOX_CARRIER_BUNDLE.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><title></title><style>html,body{margin:0;height:100%;overflow:hidden}</style></head><body><script>${script}</script></body></html>`;
}
