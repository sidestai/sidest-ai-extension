# Sidest AI@Right

> A browser side panel that keeps your favorite web AIs (ChatGPT, DeepSeek, Kimi, and more) at your fingertips on the right — right-click any input field to send its text straight into the AI's composer, ready for you to refine and send.

Chrome / Edge MV3 扩展：在页面右侧打开 AI 侧边栏（ChatGPT、DeepSeek、Kimi 等），复用浏览器现有登录态；在任意网页的输入框里右键，一键把文字送进侧边栏 AI 的输入框，修饰后再发送。

## 安装

1. Chrome：打开 `chrome://extensions/`，开启右上角「开发者模式」→「加载已解压的扩展程序」→ 选择本目录。
2. Edge：打开 `edge://extensions/`，开启「开发人员模式」→「加载解压缩的扩展」→ 选择本目录。

要求：Chrome 114+ / 支持 `chrome.sidePanel` 的 Edge 版本。

## 使用

1. 点击工具栏图标（或右键菜单触发后自动弹出）打开右侧栏。
2. 在顶部下拉框选择 AI 站点（与三个按钮同一行）。选择会被记住，下次打开侧边栏自动选中最后选择的 AI（底部会显示「上次选择：…」）。首次可直接在侧边栏内登录；若已在普通标签页登录，通常会自动复用 Cookie。
   - 侧边栏显示未登录时：点 `↗` 在新标签页登录，再点 `⟳` 刷新侧边栏。
3. 在左侧网页的输入框中右键 → **发送到 Sidest AI@Right**。
4. 文字会出现在右侧 AI 输入框中，确认/修饰后手动点发送。**扩展不会替你发送消息。**

顶部状态栏（如「正在打开 DeepSeek…」「已填入输入框」）在内容 10 秒内没有变化时会平滑收起，不占用 iframe 空间；下次状态更新会自动重新显示。

设置（`⚙`）：

- **允许嵌入 AI 站点**：开启时通过 DNR 移除目标站点的 `X-Frame-Options` / `Content-Security-Policy` 响应头，使站点能被 iframe 加载。不需要时可关闭。
- **追加到已有文字**：关闭则替换输入框原内容。
- **界面语言**：自动（跟随浏览器）/ 简体中文 / 繁體中文 / English / 日本語 / 한국어 / Français / Deutsch。通过 DNR 会话规则给 AI 站点设置 `Accept-Language` 请求头，切换后自动刷新 iframe。注意：ChatGPT / Claude 等登录账号的界面语言优先取自网站自身的账户设置（需在站点设置里改一次）；对按浏览器语言自动判断的站点（尤其未登录时）生效。Gemini 会同时带 `?hl=` 参数。
- **自定义**：填入任意 AI 站点 URL 后打开；站点需在浏览器登录且允许被 iframe 嵌入。
- **强制重载扩展**：点它从扩展内部重启整个扩展，用于后台 service worker 卡在旧代码时（比扩展管理页的「重新加载」更彻底）。

## 实现要点

- `manifest.json`：MV3，`sidePanel` + `contextMenus` + `declarativeNetRequest` + `debugger`，同一套代码兼容 Chrome 与 Edge。
- `rules.json`：对白名单域名移除 frame-protection 响应头（否则 ChatGPT 等会拒绝被 iframe 嵌入）。
- `page-capture.js`：记录右键命中的 DOM 节点，读取 `input` / `textarea` / `contenteditable` 的完整内容。
- `background.js`：菜单点击 → 取文本 → 写入 `storage.session` → 打开侧边栏，侧边栏关闭时下次打开仍会收到。
- **填入通道（重要）**：Chrome 不会把扩展 content script 注入到扩展页面（side panel）内的 iframe，`scripting.executeScript` 又因 side panel 无 `tabId` 而无法定位。因此填入改用 `chrome.debugger`：后台把右侧 AI iframe 作为调试目标 attach，用 `Runtime.evaluate` 执行 `fill-core.js` 里的填入逻辑，AI 页面保持在右侧不变。
- `fill-core.js`：共用的输入框定位与写入逻辑（原生 setter + `input` 事件兼容 React，contenteditable 用 `execCommand('insertText')`），被 debugger 通道直接执行。
- `ai-inject.js`：作为备用通道保留（若浏览器版本确实注入了 iframe 内脚本，会通过 `storage.session` 轮询 + `postMessage` 接收填入）。
- 设置里的「诊断右侧页面」会把命中的调试目标和所有 target 列表复制到剪贴板，用于排查填入失败。

> **关于 `debugger` 权限**：加载扩展后浏览器可能显示「扩展程序开始调试」的提示条，这是 chrome.debugger 的正常行为，用于向右侧 iframe 写入文字；若不能接受该提示，只能用手动复制粘贴的降级方式。

## 已知限制

1. **Cookie / SameSite**：侧边栏是 `chrome-extension://` 页面，iframe 属于跨站嵌入。部分站点的 `SameSite=Lax` Cookie 在子帧中不可读，可能出现「普通标签页已登录、侧边栏未登录」。先在侧边栏 iframe 内完成登录，或新标签页登录后点 `⟳`。
2. **响应头移除的影响**：规则对列出的域名全局生效（不只作用于侧边栏 iframe），即这些站点在普通标签页打开时也不再带 CSP/XFO 保护。可在 `⚙` 里关闭；关心安全性时建议关闭。
3. **frame-busting / 登录跳转**：个别站点用 JS 强制 top navigation 或拒绝 iframe，无法嵌入；此时用 `↗` 在标签页使用。
4. **输入框选择器会变**：AI 站点前端改版后可能找不到输入框，表现为「未找到输入框」。选择器集中在 `fill-core.js` 的 `SR_SELECTORS` 中（debugger 通道实际执行的就是它），按实际 DOM 调整即可。
5. 自定义站点若不在 `rules.json` 的域名白名单内且自身禁止被嵌入，也会加载失败。

## 右键后提示「没捕获到可填入的文字」

右键只做一件事：把捕获到的文字**填入** AI 输入框，不会点发送。捕获失败的排查顺序：

1. 确认右键点在实际输入框内部（不是外层容器、按钮或空白区域）。
2. 若输入框在 iframe 里（常见于邮箱、在线文档、后台系统），本扩展已按 `frameUrl` 定位到对应 frame 并在所有 frame 注入捕获脚本；仍失败时先在输入框里选中一部分文字再右键。
3. 若页面在扩展安装前就已打开，刷新页面后再试，确保内容脚本已注入。
4. `chrome://`、`edge://`、扩展商店页面等受限页面不注入内容脚本，只能退回「选中文字」方式。
