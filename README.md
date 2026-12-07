# HTML Preview for Antigravity

一个用于 **Google Antigravity App** 的本地 HTML 渲染插件：直接点击 `.html` / `.htm` 文件即可在右侧面板实时渲染网页，不再只显示纯源码。

Render local `.html` and `.htm` files directly inside the Antigravity side panel — including multi-file pages with relative CSS, JavaScript, images, fonts, and nested `<iframe>` documents.

---

## 核心特性 / Features

- **接管 `.html` / `.htm` 点击（Custom File Viewer）**：通过 MCP Apps `file` 入口注册 `.html` / `.htm` 查看器，点击聊天中的本地 HTML 链接或文件树中的 HTML 文件，直接在右侧栏渲染。
- **自动挂载同目录相对资源**：服务端通过文件字节大小 + SHA-256 精确匹配磁盘原文件，并在 `127.0.0.1` 回环随机端口挂载所在目录，完整支持相对路径的 `styles.css`、`app.js`、本地图片/字体与嵌套 `<iframe src="...">`；单文件未匹配磁盘时自动回退为内存直渲。
- **右侧栏独立入口与对话直开（`aux_pane` + `/html-preview`）**：可随时从侧栏 **`+`** 菜单或 **Overview > Plugins > HTML Preview** 打开，支持直接输入路径、拖放 `.html` 文件或从「最近的本地 HTML 文件」列表一键预览；也可通过 `/html-preview` 让 Agent 直接在右侧弹出指定页面。
- **内置工具栏**：
  - **预览 / 源码** 一键切换（支持 `⌘S` / `Ctrl+S` 保存本地文件并即时刷新预览）
  - **自适应 / 桌面（1280px）/ 手机（390px）** 视口切换（窄屏自动等比缩放）
  - **刷新**（热读取最新文件）与 **浏览器**（在系统默认浏览器打开）
- **零依赖开箱即用**：`dist/server.mjs` 与 `dist/viewer.html` 已预先打包，安装后无需 `npm install`。

---

## 安装方式 / Installation

> 需要 **Antigravity App**（支持 MCP Apps，建议 `v2.35+`）。插件自动加载，无需重启应用。

### 方式一：Git Clone 直接安装（推荐）

```bash
git clone https://github.com/tobiyoinoyy/antigravity-html-preview.git ~/.gemini/config/plugins/html-preview
```

### 方式二：通过 `agy` CLI 安装

```bash
agy plugin install https://github.com/tobiyoinoyy/antigravity-html-preview
```

### 方式三：从 GitHub Release 下载压缩包

前往 [Releases](https://github.com/tobiyoinoyy/antigravity-html-preview/releases) 下载 `html-preview-v1.0.0.zip`，解压至：

```text
~/.gemini/config/plugins/html-preview/
```

---

## 使用说明 / Usage

1. **直接点击 HTML 文件**：在对话消息或左侧文件树中点击任意 `.html` / `.htm` 文件，右侧栏会自动使用 **HTML Preview** 渲染。
2. **手动浏览本地 HTML**：在右侧栏点击 **`+`** 或 **Overview > Plugins > HTML Preview**，可从最近修改列表一键打开、粘贴本地路径（支持 `~/...` 与 `file://`）或直接拖放 `.html` 文件。
3. **对话触发**：在聊天中输入 `/html-preview` 或直接说“在右侧预览 `/path/to/index.html`”。

---

## 安全说明 / Security

- 本地预览 HTTP 服务仅监听 `127.0.0.1` 回环地址（系统随机空闲端口），不对外网开放。
- 每次预览会话均生成独立的 160-bit 随机 URL Token，并设置 `Cache-Control: no-store`。
- 目录挂载模式严格校验规范路径与 `realpath`，阻止 `..` 路径穿越与越权软链接读取。

---

## 本地开发与构建 / Development

如果你修改了 `server/` 或 `ui/` 下的源码，重新打包即可：

```bash
npm install
npm run build
```

打包产物输出至 `dist/server.mjs` 与 `dist/viewer.html`：
- 仅修改 `ui/` 后，关闭并重新打开 Antigravity 右侧预览标签页即生效。
- 修改 `server/` 后，在 Antigravity **Customizations > Installed > HTML Preview > MCP > Restart** 重启 MCP 服务即可。

---

## License

[MIT](./LICENSE)
