---
name: html-preview
description: >-
  Open and render local .html or .htm files directly inside the Antigravity right
  side panel with full support for relative CSS, JS, images, fonts, and nested
  iframes. Use when the user asks to preview or open an HTML file on the right
  side pane or invokes /html-preview.
---

# HTML Preview

Use the `html-preview_preview` MCP server's `open_html_preview` tool to render
local `.html` / `.htm` files directly inside the Antigravity side panel.

## How to use

1. If the user provided a local HTML file path (or you just generated/located an
   `.html` file they want to inspect), call `open_html_preview` on the
   `html-preview_preview` MCP server with:

   ```json
   { "path": "/absolute/path/to/file.html" }
   ```

   Antigravity automatically opens (or updates in place) the **HTML Preview**
   tab in the right side panel and mounts the file's directory over a loopback
   HTTP server so relative CSS, JS, images, fonts, and nested `<iframe src="...">`
   references render cleanly.

2. If the user did not specify a path, call `open_html_preview` with `{}` to
   open the side-panel picker listing recently modified local HTML files.

3. Clicking any `.html` or `.htm` file directly in Antigravity also triggers the
   plugin's custom file viewer (`view_html_file`) automatically on Antigravity
   versions that support MCP App `file` entrypoints.
