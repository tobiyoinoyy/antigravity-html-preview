import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveViewerHtmlPath() {
  const candidates = [
    path.join(__dirname, "viewer.html"),
    path.resolve(__dirname, "..", "dist", "viewer.html"),
    path.resolve(__dirname, "..", "ui", "dist", "viewer.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

const VIEWER_HTML_PATH = resolveViewerHtmlPath();

const APP_URI = "ui://html-preview/viewer.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";
const MAX_SESSIONS = 64;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".csv": "text/csv; charset=utf-8",
};

const IGNORED_PATH_SEGMENTS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "Library",
  ".Trash",
  ".cache",
  ".npm",
  ".pnpm",
  ".yarn",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
]);

/**
 * @typedef {{
 *   token: string;
 *   type: "dir" | "memory";
 *   entryFile: string;
 *   rootDir?: string;
 *   realRootDir?: string;
 *   fullPath?: string;
 *   rawBuffer?: Buffer;
 *   createdAt: number;
 * }} PreviewSession
 */

/** @type {Map<string, PreviewSession>} */
const sessions = new Map();

function saveSession(session) {
  if (sessions.has(session.token)) {
    sessions.delete(session.token);
  }
  sessions.set(session.token, session);
  while (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function shouldSkipPath(candidatePath) {
  const normalized = candidatePath.replace(/\\/g, "/");
  if (
    normalized.includes("/.gemini/config/plugins/html-preview/") ||
    normalized.includes("/.gemini/config/plugins/antigravity-html-preview/")
  ) {
    return true;
  }
  const parts = normalized.split("/");
  for (const part of parts) {
    if (IGNORED_PATH_SEGMENTS.has(part)) return true;
  }
  return false;
}

function escapeMdfindString(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function normalizeUserPath(inputPath) {
  let raw = String(inputPath || "").trim();
  if (!raw) return "";
  // Strip surrounding quotes if user copied path with quotes
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  if (raw.startsWith("file://")) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      raw = decodeURIComponent(raw.replace(/^file:\/\//, ""));
    }
  }
  if (raw === "~") {
    raw = os.homedir();
  } else if (raw.startsWith("~/")) {
    raw = path.join(os.homedir(), raw.slice(2));
  }
  return path.resolve(raw);
}

function detectRelativeAssetRefs(htmlText) {
  if (!htmlText) return false;
  const attrRegex =
    /(?:<(?:iframe|script|img|source|video|audio|embed)\b[^>]*\bsrc|<link\b[^>]*\bhref)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  let match;
  while ((match = attrRegex.exec(htmlText)) !== null) {
    const ref = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!ref) continue;
    if (
      /^(?:https?:|data:|blob:|mailto:|tel:|javascript:|about:|#|\/\/)/i.test(
        ref,
      )
    ) {
      continue;
    }
    return true;
  }
  return false;
}

async function verifyExactCandidates(candidates, expectedSize, expectedHash) {
  /** @type {Array<{ filePath: string; mtimeMs: number }>} */
  const matches = [];
  for (const candidate of candidates) {
    if (!candidate || shouldSkipPath(candidate)) continue;
    try {
      const st = await fsp.stat(candidate);
      if (!st.isFile() || st.size !== expectedSize) continue;
      const diskBuf = await fsp.readFile(candidate);
      if (sha256Buffer(diskBuf) === expectedHash) {
        matches.push({ filePath: candidate, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore unreadable candidates
    }
  }
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches.length > 0 ? matches[0].filePath : null;
}

async function boundedWalkByName(baseName, expectedSize, expectedHash, budgetMs = 600) {
  const home = os.homedir();
  const roots = [
    path.join(home, "Desktop"),
    path.join(home, "Documents"),
    path.join(home, "Downloads"),
  ];
  const deadline = Date.now() + budgetMs;
  /** @type {Array<{ dir: string; depth: number }>} */
  const queue = [];
  for (const r of roots) {
    if (fs.existsSync(r)) queue.push({ dir: r, depth: 0 });
  }
  /** @type {string[]} */
  const candidates = [];

  while (queue.length > 0 && Date.now() < deadline) {
    const item = queue.shift();
    if (!item || item.depth > 6) continue;
    let entries;
    try {
      entries = await fsp.readdir(item.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (Date.now() >= deadline) break;
      const full = path.join(item.dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_PATH_SEGMENTS.has(entry.name)) continue;
        if (item.depth < 6) {
          queue.push({ dir: full, depth: item.depth + 1 });
        }
      } else if (entry.isFile() && entry.name === baseName) {
        candidates.push(full);
      }
    }
  }

  return verifyExactCandidates(candidates, expectedSize, expectedHash);
}

async function locateMatchingHtmlFile(fileName, contentBuf) {
  const baseName = path.basename(fileName || "");
  if (!baseName) return null;

  const expectedSize = contentBuf.length;
  const expectedHash = sha256Buffer(contentBuf);

  // Phase 1: Fast macOS Spotlight query scoped to home directory
  if (process.platform === "darwin") {
    try {
      const home = os.homedir();
      const { stdout } = await execFileAsync(
        "mdfind",
        ["-onlyin", home, `kMDItemFSName == "${escapeMdfindString(baseName)}"`],
        { timeout: 2500, maxBuffer: 4 * 1024 * 1024 },
      );
      const candidates = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const matched = await verifyExactCandidates(
        candidates,
        expectedSize,
        expectedHash,
      );
      if (matched) return matched;
    } catch {
      // Spotlight unavailable or timed out; fall through
    }
  }

  // Phase 2: Fast bounded walk of Desktop/Documents/Downloads (handles hidden dirs or fresh unindexed files)
  return boundedWalkByName(baseName, expectedSize, expectedHash, 600);
}

async function listRecentHtmlFiles(query = "") {
  const home = os.homedir();
  const q = String(query || "").trim().toLowerCase();
  /** @type {Set<string>} */
  const candidateSet = new Set();

  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "mdfind",
        [
          "-onlyin",
          home,
          '(kMDItemFSName == "*.html" || kMDItemFSName == "*.htm")',
        ],
        { timeout: 2500, maxBuffer: 8 * 1024 * 1024 },
      );
      for (const rawLine of stdout.split("\n")) {
        const p = rawLine.trim();
        if (!p || shouldSkipPath(p)) continue;
        if (q && !p.toLowerCase().includes(q)) continue;
        candidateSet.add(p);
      }
    } catch {
      // Fall through to walk
    }
  }

  // Always check ~/Desktop and ~/Documents briefly so brand-new unindexed files appear
  const walkRoots = [
    path.join(home, "Desktop"),
    path.join(home, "Documents"),
    path.join(home, "Downloads"),
  ];
  const deadline = Date.now() + 450;
  /** @type {Array<{ dir: string; depth: number }>} */
  const queue = walkRoots
    .filter((r) => fs.existsSync(r))
    .map((dir) => ({ dir, depth: 0 }));

  while (queue.length > 0 && Date.now() < deadline) {
    const item = queue.shift();
    if (!item || item.depth > 5) continue;
    let entries;
    try {
      entries = await fsp.readdir(item.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (Date.now() >= deadline) break;
      const full = path.join(item.dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_PATH_SEGMENTS.has(entry.name)) continue;
        if (item.depth < 5) {
          queue.push({ dir: full, depth: item.depth + 1 });
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === ".html" || ext === ".htm") {
          if (!q || full.toLowerCase().includes(q)) {
            candidateSet.add(full);
          }
        }
      }
    }
  }

  // Stat candidates (cap to 400 to keep latency low)
  const limited = Array.from(candidateSet).slice(0, 400);
  const results = [];
  for (const filePath of limited) {
    try {
      const st = await fsp.stat(filePath);
      if (!st.isFile()) continue;
      results.push({
        name: path.basename(filePath),
        path: filePath,
        dir: path.dirname(filePath).replace(home, "~"),
        mtimeMs: st.mtimeMs,
        size: st.size,
      });
    } catch {
      // ignore
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, 30);
}

function createDirSession(fullPath, rawBuffer) {
  const token = randomBytes(20).toString("hex");
  const rootDir = path.dirname(fullPath);
  let realRootDir = rootDir;
  try {
    realRootDir = fs.realpathSync(rootDir);
  } catch {
    // keep rootDir
  }
  const entryFile = path.basename(fullPath);
  saveSession({
    token,
    type: "dir",
    rootDir,
    realRootDir,
    fullPath,
    entryFile,
    rawBuffer,
    createdAt: Date.now(),
  });
  return { token, entryFile, rootDir };
}

function createMemorySession(fileName, rawBuffer) {
  const token = randomBytes(20).toString("hex");
  const entryFile = path.basename(fileName || "preview.html") || "preview.html";
  saveSession({
    token,
    type: "memory",
    entryFile,
    rawBuffer,
    createdAt: Date.now(),
  });
  return { token, entryFile };
}

function startPreviewHttpServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Method Not Allowed");
          return;
        }

        const urlObj = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = urlObj.pathname;

        if (pathname === "/healthz") {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(JSON.stringify({ ok: true, sessions: sessions.size }));
          return;
        }

        const match = /^\/s\/([a-f0-9]+)(?:\/(.*))?$/i.exec(pathname);
        if (!match) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }

        const token = match[1];
        const rawRest = match[2] || "";
        const session = sessions.get(token);
        if (!session) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Preview session expired or not found.");
          return;
        }

        let relPath;
        try {
          relPath = decodeURIComponent(rawRest);
        } catch {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Invalid URL encoding");
          return;
        }

        if (relPath.includes("\0")) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Invalid path");
          return;
        }

        if (!relPath) {
          relPath = session.entryFile;
        }

        const baseHeaders = {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Cross-Origin-Resource-Policy": "cross-origin",
        };

        if (session.type === "memory") {
          const requestedBase = path.posix.basename(relPath);
          if (
            relPath === session.entryFile ||
            requestedBase === session.entryFile ||
            relPath === "index.html"
          ) {
            const buf = session.rawBuffer || Buffer.alloc(0);
            res.writeHead(200, {
              ...baseHeaders,
              "Content-Type": "text/html; charset=utf-8",
              "Content-Length": String(buf.length),
            });
            if (req.method === "HEAD") {
              res.end();
            } else {
              res.end(buf);
            }
            return;
          }
          res.writeHead(404, {
            ...baseHeaders,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end(`Relative asset not mounted: ${relPath}`);
          return;
        }

        // Directory-backed session: strictly confine resolution inside session.rootDir
        const rootDir = session.rootDir;
        const realRootDir = session.realRootDir || rootDir;
        const normalizedRel = relPath.replace(/^\/+/, "");
        let targetPath = path.resolve(rootDir, normalizedRel);

        if (
          targetPath !== rootDir &&
          !targetPath.startsWith(rootDir + path.sep)
        ) {
          res.writeHead(403, {
            ...baseHeaders,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Forbidden: path outside preview root");
          return;
        }

        let stat;
        try {
          stat = await fsp.stat(targetPath);
          if (stat.isDirectory()) {
            targetPath = path.join(targetPath, "index.html");
            stat = await fsp.stat(targetPath);
          }
        } catch {
          // If the entry file itself was deleted or renamed, fall back to memory buffer
          if (
            normalizedRel === session.entryFile &&
            session.rawBuffer
          ) {
            res.writeHead(200, {
              ...baseHeaders,
              "Content-Type": "text/html; charset=utf-8",
              "Content-Length": String(session.rawBuffer.length),
            });
            res.end(req.method === "HEAD" ? undefined : session.rawBuffer);
            return;
          }
          res.writeHead(404, {
            ...baseHeaders,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end(`File not found: ${normalizedRel}`);
          return;
        }

        if (!stat.isFile()) {
          res.writeHead(404, {
            ...baseHeaders,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Not a file");
          return;
        }

        // Symlink confinement check
        try {
          const realTarget = await fsp.realpath(targetPath);
          const isExplicitEntry =
            session.fullPath && path.resolve(targetPath) === path.resolve(session.fullPath);
          if (
            !isExplicitEntry &&
            realTarget !== realRootDir &&
            !realTarget.startsWith(realRootDir + path.sep)
          ) {
            res.writeHead(403, {
              ...baseHeaders,
              "Content-Type": "text/plain; charset=utf-8",
            });
            res.end("Forbidden: symlink escapes preview root");
            return;
          }
        } catch {
          res.writeHead(403, {
            ...baseHeaders,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Forbidden");
          return;
        }

        const mime = getMimeType(targetPath);
        res.writeHead(200, {
          ...baseHeaders,
          "Content-Type": mime,
          "Content-Length": String(stat.size),
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        const stream = fs.createReadStream(targetPath);
        stream.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(500);
          }
          res.end();
        });
        stream.pipe(res);
      } catch (err) {
        console.error("[html-preview] HTTP server error:", err);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end("Internal Server Error");
      }
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind local preview server"));
        return;
      }
      resolve({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function buildPreviewUrl(origin, token, entryFile) {
  return `${origin}/s/${token}/${encodeURIComponent(entryFile)}`;
}

async function readViewerHtml() {
  try {
    return await fsp.readFile(VIEWER_HTML_PATH, "utf-8");
  } catch (err) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h3>HTML Preview UI bundle missing</h3><p>Expected: ${VIEWER_HTML_PATH}</p><pre>${String(err)}</pre></body></html>`;
  }
}

async function main() {
  const { server: httpServer, origin: serverOrigin } = await startPreviewHttpServer();
  console.error(`[html-preview] Preview HTTP server listening at ${serverOrigin}`);

  const uiResourceMeta = {
    ui: {
      prefersBorder: false,
      csp: {
        frameDomains: [serverOrigin],
        connectDomains: [serverOrigin],
        resourceDomains: [serverOrigin],
      },
    },
  };

  const mcpServer = new Server(
    {
      name: "html-preview",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  mcpServer.oninitialized = () => {
    try {
      const caps = mcpServer.getClientCapabilities();
      console.error(
        "[html-preview] Initialized. Client capabilities:",
        JSON.stringify(caps || {}),
      );
    } catch {
      // ignore
    }
  };

  mcpServer.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: APP_URI,
          name: "HTML Preview Viewer",
          description: "Interactive HTML renderer for Antigravity side panel.",
          mimeType: APP_MIME_TYPE,
          _meta: uiResourceMeta,
        },
      ],
    };
  });

  mcpServer.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_URI) {
      throw new Error(`Unknown resource URI: ${request.params.uri}`);
    }
    const html = await readViewerHtml();
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: uiResourceMeta,
        },
      ],
    };
  });

  mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "view_html_file",
          title: "HTML Preview",
          description: "Custom file viewer for rendering .html and .htm files in the Antigravity side panel.",
          inputSchema: {
            type: "object",
            properties: {
              file: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  resourceUri: { type: "string" },
                },
                required: ["name", "resourceUri"],
              },
            },
          },
          _meta: {
            ui: {
              resourceUri: APP_URI,
            },
            "ui/resourceUri": APP_URI,
            "com.google.antigravity/ui": {
              entrypoints: [
                {
                  type: "file",
                  title: "HTML Preview",
                  extensions: [".html", ".htm"],
                },
              ],
            },
          },
        },
        {
          name: "open_html_preview",
          title: "HTML Preview",
          description:
            "Open and render a local HTML file in the Antigravity side panel. Supports relative CSS/JS/images/fonts and nested iframes. Omit path to open the HTML file browser.",
          inputSchema: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description:
                  "Optional absolute path, ~/path, or file:// URI to a local .html or .htm file.",
              },
            },
          },
          _meta: {
            ui: {
              resourceUri: APP_URI,
            },
            "ui/resourceUri": APP_URI,
            "com.google.antigravity/ui": {
              entrypoints: [
                {
                  type: "aux_pane",
                  title: "HTML Preview",
                },
              ],
            },
          },
        },
        {
          name: "prepare_html_preview",
          title: "Prepare HTML Preview",
          description: "Internal app tool that prepares a local preview URL for an opened HTML file.",
          inputSchema: {
            type: "object",
            properties: {
              name: { type: "string" },
              contentBase64: { type: "string" },
            },
            required: ["name", "contentBase64"],
          },
          _meta: {
            ui: {
              visibility: ["app"],
            },
          },
        },
        {
          name: "load_local_html",
          title: "Load Local HTML",
          description: "Internal app tool that mounts a local HTML file path for preview.",
          inputSchema: {
            type: "object",
            properties: {
              filePath: { type: "string" },
            },
            required: ["filePath"],
          },
          _meta: {
            ui: {
              visibility: ["app"],
            },
          },
        },
        {
          name: "read_preview_source",
          title: "Read Preview Source",
          description: "Internal app tool that returns the source code of an active preview session.",
          inputSchema: {
            type: "object",
            properties: {
              token: { type: "string" },
            },
            required: ["token"],
          },
          _meta: {
            ui: {
              visibility: ["app"],
            },
          },
        },
        {
          name: "list_recent_html",
          title: "List Recent HTML Files",
          description: "Internal app tool that lists recently modified local HTML files.",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string" },
            },
          },
          _meta: {
            ui: {
              visibility: ["app"],
            },
          },
        },
      ],
    };
  });

  mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = /** @type {Record<string, any>} */ (request.params.arguments || {});

    if (toolName === "view_html_file") {
      const file = args.file && typeof args.file === "object" ? args.file : null;
      const name = file?.name || "index.html";
      return {
        content: [
          {
            type: "text",
            text: `Opened HTML Preview for ${name}.`,
          },
        ],
        structuredContent: {
          mode: "file",
          file,
          serverOrigin,
        },
      };
    }

    if (toolName === "open_html_preview") {
      const rawPath = typeof args.path === "string" ? args.path.trim() : "";
      if (!rawPath) {
        return {
          content: [
            {
              type: "text",
              text: "Opened HTML Preview panel. Choose a local HTML file to render.",
            },
          ],
          structuredContent: {
            mode: "picker",
            serverOrigin,
          },
        };
      }

      const resolved = normalizeUserPath(rawPath);
      try {
        const st = await fsp.stat(resolved);
        if (!st.isFile()) {
          return {
            isError: true,
            content: [{ type: "text", text: `Not a file: ${resolved}` }],
          };
        }
        const buf = await fsp.readFile(resolved);
        const { token, entryFile, rootDir } = createDirSession(resolved, buf);
        const previewUrl = buildPreviewUrl(serverOrigin, token, entryFile);
        return {
          content: [
            {
              type: "text",
              text: `Rendering ${entryFile} (${resolved}) in the HTML Preview side panel.`,
            },
          ],
          structuredContent: {
            mode: "local",
            token,
            name: entryFile,
            matchedPath: resolved,
            matchedDir: rootDir,
            hasDirMount: true,
            hasRelativeRefs: detectRelativeAssetRefs(buf.toString("utf-8")),
            fileSize: buf.length,
            previewUrl,
            serverOrigin,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Could not open HTML file "${resolved}": ${err?.message || String(err)}`,
            },
          ],
        };
      }
    }

    if (toolName === "prepare_html_preview") {
      const name = typeof args.name === "string" && args.name ? args.name : "preview.html";
      const contentBase64 = typeof args.contentBase64 === "string" ? args.contentBase64 : "";
      const buf = Buffer.from(contentBase64, "base64");
      if (buf.length > MAX_UPLOAD_BYTES) {
        return {
          isError: true,
          content: [{ type: "text", text: "HTML file exceeds 10 MiB limit." }],
        };
      }

      const htmlText = buf.toString("utf-8");
      const hasRelativeRefs = detectRelativeAssetRefs(htmlText);
      const matchedPath = await locateMatchingHtmlFile(name, buf);

      if (matchedPath) {
        const { token, entryFile, rootDir } = createDirSession(matchedPath, buf);
        const previewUrl = buildPreviewUrl(serverOrigin, token, entryFile);
        return {
          content: [{ type: "text", text: `Mounted ${matchedPath}` }],
          structuredContent: {
            token,
            name: entryFile,
            matchedPath,
            matchedDir: rootDir,
            hasDirMount: true,
            hasRelativeRefs,
            fileSize: buf.length,
            previewUrl,
          },
        };
      }

      const { token, entryFile } = createMemorySession(name, buf);
      const previewUrl = buildPreviewUrl(serverOrigin, token, entryFile);
      return {
        content: [{ type: "text", text: `Mounted ${entryFile} from memory` }],
        structuredContent: {
          token,
          name: entryFile,
          matchedPath: null,
          matchedDir: null,
          hasDirMount: false,
          hasRelativeRefs,
          fileSize: buf.length,
          previewUrl,
        },
      };
    }

    if (toolName === "load_local_html") {
      const rawPath = typeof args.filePath === "string" ? args.filePath : "";
      const resolved = normalizeUserPath(rawPath);
      if (!resolved) {
        return {
          isError: true,
          content: [{ type: "text", text: "Please provide a valid file path." }],
        };
      }
      try {
        const st = await fsp.stat(resolved);
        if (!st.isFile()) {
          return {
            isError: true,
            content: [{ type: "text", text: `Path is not a regular file: ${resolved}` }],
          };
        }
        const buf = await fsp.readFile(resolved);
        const { token, entryFile, rootDir } = createDirSession(resolved, buf);
        const previewUrl = buildPreviewUrl(serverOrigin, token, entryFile);
        return {
          content: [{ type: "text", text: `Loaded ${resolved}` }],
          structuredContent: {
            token,
            name: entryFile,
            matchedPath: resolved,
            matchedDir: rootDir,
            hasDirMount: true,
            hasRelativeRefs: detectRelativeAssetRefs(buf.toString("utf-8")),
            fileSize: buf.length,
            previewUrl,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Cannot read file: ${err?.message || String(err)}` }],
        };
      }
    }

    if (toolName === "read_preview_source") {
      const token = typeof args.token === "string" ? args.token : "";
      const session = sessions.get(token);
      if (!session) {
        return {
          isError: true,
          content: [{ type: "text", text: "Session not found." }],
        };
      }
      try {
        let buf;
        if (session.type === "dir" && session.fullPath && fs.existsSync(session.fullPath)) {
          buf = await fsp.readFile(session.fullPath);
        } else {
          buf = session.rawBuffer || Buffer.alloc(0);
        }
        const truncated = buf.length > MAX_SOURCE_BYTES;
        const slice = truncated ? buf.subarray(0, MAX_SOURCE_BYTES) : buf;
        return {
          content: [{ type: "text", text: "Loaded source." }],
          structuredContent: {
            html: slice.toString("utf-8"),
            truncated,
            fileSize: buf.length,
            name: session.entryFile,
            matchedPath: session.fullPath || null,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to read source: ${err?.message || String(err)}` }],
        };
      }
    }

    if (toolName === "list_recent_html") {
      const query = typeof args.query === "string" ? args.query : "";
      const files = await listRecentHtmlFiles(query);
      return {
        content: [{ type: "text", text: `Found ${files.length} HTML files.` }],
        structuredContent: { files },
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
    };
  });

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  const shutdown = () => {
    try {
      httpServer.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[html-preview] Fatal startup error:", err);
  process.exit(1);
});
