import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";

type ViewMode = "preview" | "source";
type ViewportPreset = "full" | "desktop" | "mobile";

interface FileArg {
  name?: string;
  resourceUri?: string;
}

interface PreviewSessionInfo {
  token: string;
  name: string;
  matchedPath: string | null;
  matchedDir: string | null;
  hasDirMount: boolean;
  hasRelativeRefs: boolean;
  fileSize: number;
  previewUrl: string;
}

interface RecentHtmlItem {
  name: string;
  path: string;
  dir: string;
  mtimeMs: number;
  size: number;
}

const WriteResourceResultSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "html-preview",
    validate(value: unknown) {
      return {
        value:
          value && typeof value === "object"
            ? (value as { isError?: boolean })
            : {},
      };
    },
  },
};

// DOM references
const toolbarEl = document.getElementById("toolbar") as HTMLDivElement;
const pickerBtn = document.getElementById("pickerBtn") as HTMLButtonElement;
const fileNameEl = document.getElementById("fileName") as HTMLSpanElement;
const mountBadgeEl = document.getElementById("mountBadge") as HTMLSpanElement;
const tabPreviewBtn = document.getElementById("tabPreview") as HTMLButtonElement;
const tabSourceBtn = document.getElementById("tabSource") as HTMLButtonElement;
const viewportGroupEl = document.getElementById("viewportGroup") as HTMLDivElement;
const vpBtns = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-vp]"),
);
const reloadBtn = document.getElementById("reloadBtn") as HTMLButtonElement;
const openExternalBtn = document.getElementById("openExternalBtn") as HTMLButtonElement;

const relativeBannerEl = document.getElementById("relativeBanner") as HTMLDivElement;
const bannerPathInput = document.getElementById("bannerPathInput") as HTMLInputElement;
const bannerMountBtn = document.getElementById("bannerMountBtn") as HTMLButtonElement;
const bannerDismissBtn = document.getElementById("bannerDismissBtn") as HTMLButtonElement;

const loadingViewEl = document.getElementById("loadingView") as HTMLDivElement;
const loadingTextEl = document.getElementById("loadingText") as HTMLParagraphElement;
const errorViewEl = document.getElementById("errorView") as HTMLDivElement;
const errorTitleEl = document.getElementById("errorTitle") as HTMLHeadingElement;
const errorMsgEl = document.getElementById("errorMsg") as HTMLParagraphElement;
const errorRetryBtn = document.getElementById("errorRetryBtn") as HTMLButtonElement;

const pickerViewEl = document.getElementById("pickerView") as HTMLDivElement;
const pickerBackBtn = document.getElementById("pickerBackBtn") as HTMLButtonElement;
const pathInputEl = document.getElementById("pathInput") as HTMLInputElement;
const openPathBtn = document.getElementById("openPathBtn") as HTMLButtonElement;
const searchRecentInput = document.getElementById("searchRecentInput") as HTMLInputElement;
const refreshRecentBtn = document.getElementById("refreshRecentBtn") as HTMLButtonElement;
const recentListEl = document.getElementById("recentList") as HTMLDivElement;
const dropZoneEl = document.getElementById("dropZone") as HTMLDivElement;

const previewStageEl = document.getElementById("previewStage") as HTMLDivElement;
const iframeWrapEl = document.getElementById("iframeWrap") as HTMLDivElement;
const previewFrameEl = document.getElementById("previewFrame") as HTMLIFrameElement;

const sourceViewEl = document.getElementById("sourceView") as HTMLDivElement;
const sourceMetaEl = document.getElementById("sourceMeta") as HTMLSpanElement;
const copySourceBtn = document.getElementById("copySourceBtn") as HTMLButtonElement;
const saveSourceBtn = document.getElementById("saveSourceBtn") as HTMLButtonElement;
const sourceEditorEl = document.getElementById("sourceEditor") as HTMLTextAreaElement;

const toastEl = document.getElementById("toast") as HTMLDivElement;

// Application state
let app: App;
let isConnected = false;
let pendingPayloads: Array<{ source: "input" | "result"; payload: any }> = [];
let surfaceMode: "file" | "local" | "picker" = "picker";
let viewMode: ViewMode = "preview";
let viewportPreset: ViewportPreset = "full";
let currentFileArg: FileArg | null = null;
let currentSession: PreviewSessionInfo | null = null;
let currentSourceHtml: string | null = null;
let sourceDirty = false;
let canWriteFileResource = false;
let lastHandledKey = "";
let toastTimer: number | null = null;
let recentFiles: RecentHtmlItem[] = [];
let searchDebounceTimer: number | null = null;

function showToast(message: string, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle("is-error", isError);
  toastEl.classList.add("is-visible");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove("is-visible");
  }, 2400);
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(""));
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function base64ToUtf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelativeTime(mtimeMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - mtimeMs) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(mtimeMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function applyHostContext(ctx: Record<string, any> | null | undefined) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  const resourcesExt = ctx["com.google.antigravity/resources"];
  canWriteFileResource = Boolean(resourcesExt?.write);
  updateSourceControls();
}

function setActiveScreen(screen: "loading" | "error" | "picker" | "viewer") {
  loadingViewEl.hidden = screen !== "loading";
  errorViewEl.hidden = screen !== "error";
  pickerViewEl.hidden = screen !== "picker";
  previewStageEl.hidden = screen !== "viewer" || viewMode !== "preview";
  sourceViewEl.hidden = screen !== "viewer" || viewMode !== "source";
  toolbarEl.hidden = screen === "picker" && !currentSession;
  pickerBackBtn.hidden = !currentSession;
}

function showLoading(message: string) {
  loadingTextEl.textContent = message;
  relativeBannerEl.hidden = true;
  setActiveScreen("loading");
}

function showError(title: string, message: string) {
  errorTitleEl.textContent = title;
  errorMsgEl.textContent = message;
  relativeBannerEl.hidden = true;
  setActiveScreen("error");
}

function updateSourceControls() {
  const editable =
    surfaceMode === "file" &&
    Boolean(currentFileArg?.resourceUri) &&
    canWriteFileResource;
  sourceEditorEl.readOnly = !editable;
  saveSourceBtn.hidden = !editable;
  saveSourceBtn.disabled = !sourceDirty;
}

function updateViewportLayout() {
  vpBtns.forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.vp === viewportPreset);
  });
  previewStageEl.dataset.vp = viewportPreset;

  if (viewportPreset === "full") {
    iframeWrapEl.style.width = "100%";
    iframeWrapEl.style.height = "100%";
    iframeWrapEl.style.transform = "";
    return;
  }

  const targetWidth = viewportPreset === "desktop" ? 1280 : 390;
  const stageRect = previewStageEl.getBoundingClientRect();
  const availWidth = Math.max(240, stageRect.width - 32);
  const availHeight = Math.max(240, stageRect.height - 32);
  const scale = targetWidth > availWidth ? availWidth / targetWidth : 1;

  iframeWrapEl.style.width = `${targetWidth}px`;
  iframeWrapEl.style.height = `${Math.floor(availHeight / scale)}px`;
  iframeWrapEl.style.transform = scale < 1 ? `scale(${scale})` : "";
}

function setViewMode(next: ViewMode) {
  viewMode = next;
  tabPreviewBtn.classList.toggle("is-active", viewMode === "preview");
  tabSourceBtn.classList.toggle("is-active", viewMode === "source");
  viewportGroupEl.hidden = viewMode !== "preview";

  if (!currentSession) return;
  setActiveScreen("viewer");

  if (viewMode === "preview") {
    requestAnimationFrame(updateViewportLayout);
  } else {
    void ensureSourceLoaded();
  }
}

function applySession(session: PreviewSessionInfo, cacheBust = false) {
  currentSession = session;
  fileNameEl.textContent = session.name;
  fileNameEl.title = session.matchedPath || session.name;

  if (session.hasDirMount) {
    mountBadgeEl.textContent = "本地资源已挂载";
    mountBadgeEl.className = "mount-badge is-mounted";
    mountBadgeEl.title = session.matchedPath || "";
    relativeBannerEl.hidden = true;
  } else {
    mountBadgeEl.textContent = "单文件预览";
    mountBadgeEl.className = "mount-badge is-memory";
    mountBadgeEl.title = "直接渲染文件内容";
    relativeBannerEl.hidden = !session.hasRelativeRefs;
  }

  const url = cacheBust
    ? `${session.previewUrl}${session.previewUrl.includes("?") ? "&" : "?"}_r=${Date.now()}`
    : session.previewUrl;

  previewFrameEl.src = url;
  setActiveScreen("viewer");
  requestAnimationFrame(updateViewportLayout);
}

async function loadFromAntigravityFile(file: FileArg) {
  const resourceUri = file.resourceUri;
  const name = file.name || "index.html";
  if (!resourceUri) {
    showError("无法读取文件", "缺少 antigravity-file:// 资源 URI。");
    return;
  }

  surfaceMode = "file";
  currentFileArg = file;
  currentSourceHtml = null;
  sourceDirty = false;
  showLoading(`正在加载 ${name}...`);

  try {
    const readResult = await app.readServerResource({ uri: resourceUri });
    const first = readResult?.contents?.[0] as
      | { blob?: string; text?: string; mimeType?: string }
      | undefined;

    if (!first) {
      throw new Error("文件内容为空或宿主未返回数据。");
    }

    let contentBase64 = "";
    let decodedHtml = "";

    if (typeof first.blob === "string") {
      contentBase64 = first.blob;
      decodedHtml = base64ToUtf8(first.blob);
    } else if (typeof first.text === "string") {
      decodedHtml = first.text;
      contentBase64 = utf8ToBase64(first.text);
    } else {
      throw new Error("不支持的文件返回格式。");
    }

    currentSourceHtml = decodedHtml;
    sourceEditorEl.value = decodedHtml;
    sourceMetaEl.textContent = `${name} · ${formatBytes(decodedHtml.length)} · ${decodedHtml.split("\n").length} 行`;
    updateSourceControls();

    const prepRes = await app.callServerTool({
      name: "prepare_html_preview",
      arguments: { name, contentBase64 },
    });

    if (prepRes?.isError) {
      const msg = (prepRes.content?.[0] as any)?.text || "准备预览失败";
      throw new Error(msg);
    }

    const session = prepRes?.structuredContent as unknown as PreviewSessionInfo;
    if (!session?.previewUrl) {
      throw new Error("本地预览服务未返回有效地址。");
    }

    applySession(session, true);
  } catch (err: any) {
    showError("HTML 渲染失败", err?.message || String(err));
  }
}

async function loadFromLocalPath(filePath: string) {
  const trimmed = filePath.trim();
  if (!trimmed) {
    showToast("请输入本地 HTML 文件路径", true);
    return;
  }
  showLoading("正在加载本地 HTML...");
  try {
    const res = await app.callServerTool({
      name: "load_local_html",
      arguments: { filePath: trimmed },
    });
    if (res?.isError) {
      const msg = (res.content?.[0] as any)?.text || "加载失败";
      throw new Error(msg);
    }
    const session = res?.structuredContent as unknown as PreviewSessionInfo;
    if (!session?.previewUrl) {
      throw new Error("未能生成预览地址。");
    }
    surfaceMode = "local";
    currentFileArg = null;
    currentSourceHtml = null;
    sourceDirty = false;
    updateSourceControls();
    applySession(session, true);
  } catch (err: any) {
    showError("无法打开本地文件", err?.message || String(err));
  }
}

async function ensureSourceLoaded() {
  if (!currentSession) return;
  if (currentSourceHtml !== null) {
    sourceEditorEl.value = currentSourceHtml;
    updateSourceControls();
    return;
  }
  sourceMetaEl.textContent = "正在读取源码...";
  try {
    const res = await app.callServerTool({
      name: "read_preview_source",
      arguments: { token: currentSession.token },
    });
    if (res?.isError) {
      throw new Error((res.content?.[0] as any)?.text || "读取源码失败");
    }
    const sc = res?.structuredContent as unknown as {
      html: string;
      truncated?: boolean;
      fileSize?: number;
      name?: string;
    };
    currentSourceHtml = sc?.html ?? "";
    sourceEditorEl.value = currentSourceHtml;
    const lines = currentSourceHtml.split("\n").length;
    const truncNote = sc?.truncated ? "（已截断前 2 MB）" : "";
    sourceMetaEl.textContent = `${sc?.name || currentSession.name} · ${formatBytes(sc?.fileSize ?? currentSourceHtml.length)} · ${lines} 行${truncNote}`;
    updateSourceControls();
  } catch (err: any) {
    sourceMetaEl.textContent = `读取失败: ${err?.message || String(err)}`;
  }
}

async function saveSourceChanges() {
  if (
    !canWriteFileResource ||
    !currentFileArg?.resourceUri ||
    !sourceDirty
  ) {
    return;
  }
  saveSourceBtn.disabled = true;
  try {
    const newText = sourceEditorEl.value;
    const res = await app.request(
      {
        method: "com.google.antigravity/resources/write",
        params: {
          uri: currentFileArg.resourceUri,
          text: newText,
        },
      },
      WriteResourceResultSchema,
    );
    if (res?.isError) {
      throw new Error("宿主拒绝了写入请求。");
    }
    currentSourceHtml = newText;
    sourceDirty = false;
    updateSourceControls();
    showToast("已保存并刷新预览");

    // Re-prepare preview so memory-mode or modified files refresh cleanly
    const prepRes = await app.callServerTool({
      name: "prepare_html_preview",
      arguments: {
        name: currentFileArg.name || currentSession?.name || "index.html",
        contentBase64: utf8ToBase64(newText),
      },
    });
    if (!prepRes?.isError && prepRes?.structuredContent) {
      applySession(prepRes.structuredContent as unknown as PreviewSessionInfo, true);
      if (viewMode === "source") {
        setActiveScreen("viewer");
      }
    }
  } catch (err: any) {
    saveSourceBtn.disabled = false;
    showToast(`保存失败: ${err?.message || String(err)}`, true);
  }
}

async function fetchRecentHtml(query = "") {
  recentListEl.innerHTML = `<div class="empty-hint">正在搜索本地 HTML 文件...</div>`;
  try {
    const res = await app.callServerTool({
      name: "list_recent_html",
      arguments: { query },
    });
    const sc = res?.structuredContent as unknown as { files?: RecentHtmlItem[] };
    recentFiles = Array.isArray(sc?.files) ? sc.files : [];
    renderRecentList();
  } catch (err: any) {
    recentListEl.innerHTML = `<div class="empty-hint">读取列表失败：${err?.message || String(err)}</div>`;
  }
}

function renderRecentList() {
  if (recentFiles.length === 0) {
    recentListEl.innerHTML = `<div class="empty-hint">未找到匹配的 HTML 文件，可在上方直接粘贴文件路径或拖入 HTML 文件。</div>`;
    return;
  }
  recentListEl.innerHTML = "";
  for (const item of recentFiles) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "recent-item";
    row.title = item.path;
    row.innerHTML = `
      <div class="recent-item-main">
        <span class="recent-name"></span>
        <span class="recent-dir"></span>
      </div>
      <div class="recent-meta">
        <span>${formatBytes(item.size)}</span>
        <span>${formatRelativeTime(item.mtimeMs)}</span>
      </div>
    `;
    (row.querySelector(".recent-name") as HTMLSpanElement).textContent = item.name;
    (row.querySelector(".recent-dir") as HTMLSpanElement).textContent = item.dir;
    row.addEventListener("click", () => {
      pathInputEl.value = item.path;
      void loadFromLocalPath(item.path);
    });
    recentListEl.appendChild(row);
  }
}

function openPickerScreen() {
  setActiveScreen("picker");
  void fetchRecentHtml(searchRecentInput.value.trim());
}

async function handleDroppedFile(file: File) {
  showLoading(`正在加载 ${file.name}...`);
  try {
    const arrayBuf = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    const contentBase64 = bytesToBase64(bytes);
    const prepRes = await app.callServerTool({
      name: "prepare_html_preview",
      arguments: { name: file.name, contentBase64 },
    });
    if (prepRes?.isError) {
      throw new Error((prepRes.content?.[0] as any)?.text || "加载失败");
    }
    surfaceMode = "local";
    currentFileArg = null;
    currentSourceHtml = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    sourceEditorEl.value = currentSourceHtml;
    sourceDirty = false;
    updateSourceControls();
    applySession(prepRes.structuredContent as unknown as PreviewSessionInfo, true);
  } catch (err: any) {
    showError("加载拖入文件失败", err?.message || String(err));
  }
}

function handleToolPayload(source: "input" | "result", payload: any) {
  if (!payload) return;
  if (!isConnected) {
    pendingPayloads.push({ source, payload });
    return;
  }

  // 1. Direct file viewer invocation (from toolinput or toolresult)
  const fileArg: FileArg | undefined =
    payload?.file?.resourceUri ? payload.file : undefined;
  if (fileArg?.resourceUri) {
    const key = `file:${fileArg.resourceUri}`;
    if (key === lastHandledKey) return;
    lastHandledKey = key;
    void loadFromAntigravityFile(fileArg);
    return;
  }

  // 2. Pre-mounted local session from open_html_preview tool result
  if (source === "result" && payload?.mode === "local" && payload?.previewUrl) {
    const key = `local:${payload.previewUrl}`;
    if (key === lastHandledKey) return;
    lastHandledKey = key;
    surfaceMode = "local";
    currentFileArg = null;
    currentSourceHtml = null;
    sourceDirty = false;
    updateSourceControls();
    applySession(payload as PreviewSessionInfo, false);
    return;
  }

  // 3. Tool input for open_html_preview with path (show loading before result arrives)
  if (source === "input" && typeof payload?.path === "string" && payload.path.trim()) {
    showLoading(`正在打开 ${payload.path.split("/").pop() || payload.path}...`);
    return;
  }

  // 4. Picker mode (manual launch with {})
  if (source === "result" && payload?.mode === "picker") {
    const key = "picker";
    if (lastHandledKey && lastHandledKey !== key && currentSession) return;
    lastHandledKey = key;
    surfaceMode = "picker";
    openPickerScreen();
  }
}

// Wire UI event listeners
tabPreviewBtn.addEventListener("click", () => setViewMode("preview"));
tabSourceBtn.addEventListener("click", () => setViewMode("source"));

vpBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    viewportPreset = (btn.dataset.vp as ViewportPreset) || "full";
    updateViewportLayout();
  });
});

reloadBtn.addEventListener("click", () => {
  if (surfaceMode === "file" && currentFileArg?.resourceUri) {
    lastHandledKey = "";
    void loadFromAntigravityFile(currentFileArg);
  } else if (currentSession?.matchedPath) {
    void loadFromLocalPath(currentSession.matchedPath);
  } else if (currentSession) {
    applySession(currentSession, true);
  }
});

openExternalBtn.addEventListener("click", async () => {
  if (!currentSession?.previewUrl) return;
  try {
    await app.openLink({ url: currentSession.previewUrl });
  } catch (err: any) {
    showToast(`无法在外部浏览器打开: ${err?.message || String(err)}`, true);
  }
});

pickerBtn.addEventListener("click", () => openPickerScreen());
pickerBackBtn.addEventListener("click", () => {
  if (currentSession) setActiveScreen("viewer");
});

openPathBtn.addEventListener("click", () => {
  void loadFromLocalPath(pathInputEl.value);
});
pathInputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    void loadFromLocalPath(pathInputEl.value);
  }
});

searchRecentInput.addEventListener("input", () => {
  if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
  searchDebounceTimer = window.setTimeout(() => {
    void fetchRecentHtml(searchRecentInput.value.trim());
  }, 220);
});
refreshRecentBtn.addEventListener("click", () => {
  void fetchRecentHtml(searchRecentInput.value.trim());
});

bannerMountBtn.addEventListener("click", () => {
  if (bannerPathInput.value.trim()) {
    void loadFromLocalPath(bannerPathInput.value);
  }
});
bannerPathInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && bannerPathInput.value.trim()) {
    void loadFromLocalPath(bannerPathInput.value);
  }
});
bannerDismissBtn.addEventListener("click", () => {
  relativeBannerEl.hidden = true;
});

errorRetryBtn.addEventListener("click", () => {
  if (surfaceMode === "file" && currentFileArg?.resourceUri) {
    void loadFromAntigravityFile(currentFileArg);
  } else {
    openPickerScreen();
  }
});

copySourceBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(sourceEditorEl.value);
    showToast("已复制 HTML 源码");
  } catch {
    sourceEditorEl.select();
    document.execCommand("copy");
    showToast("已复制 HTML 源码");
  }
});

sourceEditorEl.addEventListener("input", () => {
  if (!sourceEditorEl.readOnly) {
    sourceDirty = true;
    updateSourceControls();
  }
});

sourceEditorEl.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void saveSourceChanges();
  }
});

saveSourceBtn.addEventListener("click", () => {
  void saveSourceChanges();
});

// Drag & drop HTML file onto picker drop zone
dropZoneEl.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZoneEl.classList.add("is-dragover");
});
dropZoneEl.addEventListener("dragleave", () => {
  dropZoneEl.classList.remove("is-dragover");
});
dropZoneEl.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZoneEl.classList.remove("is-dragover");
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    void handleDroppedFile(file);
  }
});

window.addEventListener("resize", () => {
  if (viewMode === "preview" && viewportPreset !== "full") {
    updateViewportLayout();
  }
});

// Initialize MCP App connection
async function bootstrap() {
  app = new App(
    { name: "HTML Preview", version: "1.0.0" },
    {},
    { autoResize: false },
  );

  // Register handlers BEFORE connect() so no host notification is missed
  app.ontoolinput = ({ arguments: args }) => {
    handleToolPayload("input", args);
  };

  app.ontoolresult = (result) => {
    if (result?.isError) {
      const msg = (result.content?.[0] as any)?.text || "打开 HTML 失败";
      showError("无法渲染 HTML", msg);
      return;
    }
    handleToolPayload("result", result?.structuredContent);
  };

  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx as Record<string, any>);
  };

  try {
    loadingTextEl.textContent = "正在连接 Antigravity 宿主...";
    await Promise.race([
      app.connect(),
      new Promise<never>((_, reject) =>
        window.setTimeout(
          () => reject(new Error("连接宿主超时（10s），请关闭标签页后重新打开。")),
          10000,
        ),
      ),
    ]);
    isConnected = true;
    applyHostContext(app.getHostContext() as Record<string, any>);
    const queued = pendingPayloads;
    pendingPayloads = [];
    for (const item of queued) {
      handleToolPayload(item.source, item.payload);
    }
    // If no tool payload arrives shortly (e.g., blank launch), show picker
    window.setTimeout(() => {
      if (!lastHandledKey && !currentSession) {
        openPickerScreen();
      }
    }, 350);
  } catch (err: any) {
    showError("无法连接 Antigravity 宿主", err?.message || String(err));
  }
}

void bootstrap();
