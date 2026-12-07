import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");

const distDir = path.join(root, "dist");
await fs.mkdir(distDir, { recursive: true });

// 1. Bundle MCP App UI into single-file HTML (dist/viewer.html)
const entryTs = path.join(root, "ui", "viewer.ts");
const templatePath = path.join(root, "ui", "template.html");
const outHtml = path.join(distDir, "viewer.html");

const uiResult = await esbuild.build({
  entryPoints: [entryTs],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  write: false,
});

const bundledJs = uiResult.outputFiles[0].text;
// Prevent closing </script> inside bundled JS from breaking the inline HTML script tag
const safeJs = bundledJs.replace(/<\/script/gi, "<\\/script");

const template = await fs.readFile(templatePath, "utf-8");
if (!template.includes("<!--__BUNDLE_SCRIPT__-->")) {
  throw new Error("Template missing <!--__BUNDLE_SCRIPT__--> placeholder");
}

// Use a function replacer so `$&`, `` $` ``, `$'` inside minified JS are never interpreted!
const finalHtml = template.replace(
  "<!--__BUNDLE_SCRIPT__-->",
  () => `<script>${safeJs}</script>`,
);

// Verify the embedded script parses cleanly with zero corruption
const scriptMatch = finalHtml.match(
  /<script id="error-guard">[\s\S]*?<\/script>\s*<script>([\s\S]*)<\/script>/,
);
const verifyTarget = scriptMatch ? scriptMatch[1] : safeJs;
if (
  verifyTarget.includes("<!DOCTYPE") ||
  verifyTarget.includes("<!--__BUNDLE_SCRIPT__-->")
) {
  throw new Error("Bundle integrity check failed: HTML template leaked into script!");
}
new Function(verifyTarget);

await fs.writeFile(outHtml, finalHtml, "utf-8");
const uiStat = await fs.stat(outHtml);
console.log(`Built & verified ${outHtml} (${(uiStat.size / 1024).toFixed(1)} KB)`);

// 2. Bundle MCP + HTTP server into a zero-dependency Node ESM file (dist/server.mjs)
const serverEntry = path.join(root, "server", "server.mjs");
const outServer = path.join(distDir, "server.mjs");

await esbuild.build({
  entryPoints: [serverEntry],
  outfile: outServer,
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node20"],
  minify: false,
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
});

const srvStat = await fs.stat(outServer);
console.log(`Built ${outServer} (${(srvStat.size / 1024).toFixed(1)} KB)`);
