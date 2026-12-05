# LingoPage

![Version](https://img.shields.io/badge/version-1.0.0-4f46e5)
![Manifest](https://img.shields.io/badge/manifest-V3-0f766e)
![Browser](https://img.shields.io/badge/browser-Chrome%20%7C%20Edge-475569)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

轻量、低延迟的浏览器 AI 全屏/整页翻译扩展（Manifest V3），零构建依赖，支持 Google Chrome 与 Microsoft Edge，专注防破版双语对照与网页图片翻译。

## 功能特性

- **低延迟流式整页翻译**：视口优先调度并预加载邻近区域，配合并发控制与增量 JSON 流解析，同批译文边生成边上屏。
- **防破版双语与仅译文切换**：正文采用无侵入双语注入，支持「双语对照 / 仅译文 / 原文」即时切换且不破坏 React / Vue 等框架节点；按钮、导航等紧凑组件保守原位替换，兼容 Open Shadow DOM。
- **代码、公式与多语言保护**：自动豁免代码块、MathJax / KaTeX 数学公式、相对时间与噪音标识；内置假名优先语言识别，避免将含汉字的日语误判为中文。
- **网页图片视觉翻译**：支持悬停或右键按需翻译图片，也支持开启自动翻译视口大图；自动路由视觉模型并将译文叠加展示在对应区域。
- **风格定制与站点规则**：内置 4 套翻译风格（通用流畅 / 学术严谨 / 技术文档 / 社交口语）、3 套自适应深浅色的双语外观与自定义术语指令，支持按域名设为「自动翻译」或「屏蔽」。
- **便捷交互入口**：内置可拖拽的侧边贴边悬浮球（可选全站常驻）、右键菜单与全局快捷键，支持整页重译与失败段落一键重试。

## 安装方法

支持 **Google Chrome 116+** 与 **Microsoft Edge 116+**（统一基于 Chromium Manifest V3）。

1. 前往 [Releases](../../releases) 下载最新 ZIP 包并解压到长期保留的文件夹（或克隆本仓库使用 `extension/` 目录）。
2. 在浏览器地址栏打开扩展管理页并开启 **开发者模式**：
   - **Chrome**：`chrome://extensions/` → 右上角开启「开发者模式」→ 点击「加载已解压的扩展程序」
   - **Edge**：`edge://extensions/` → 左侧开启「开发人员模式」→ 点击「加载解压缩的扩展」
3. 选择包含 `manifest.json` 的文件夹完成加载。
4. 点击工具栏中的 **LingoPage** 图标，进入右上角设置页填写 API 密钥，点击「测试连接」后保存即可使用。

## API 配置

默认预置 DeepSeek 官方接口，同时支持所有 OpenAI 兼容的 `chat/completions` 接口：

| 服务商 | 默认接口地址 | 默认模型 |
| --- | --- | --- |
| DeepSeek（默认） | `https://api.deepseek.com/chat/completions` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `gpt-4o-mini` |
| Gemini 兼容 | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | `gemini-2.5-flash` |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | `deepseek/deepseek-chat` |
| Ollama 本地 | `http://localhost:11434/v1/chat/completions` | `qwen2.5:7b` |

- **图片视觉模型**：可单独指定支持视觉输入的模型 ID；留空时自动复用当前模型（使用 DeepSeek 文本模型时会自动路由至 `deepseek-flash`）。
- **本地/内网接口**：`localhost`、局域网私有地址及 Ollama 预设允许留空 API 密钥。

## 快捷键与交互

| 操作 | 说明 |
| --- | --- |
| `Alt+A` | 一键开启全屏翻译 / 还原为原文 |
| `Alt+Shift+A` | 循环切换显示模式（双语对照 → 仅译文 → 原文） |
| 侧边悬浮球 | 单击翻译或还原，悬停展开模式切换、进度与失败重试 |
| 右键菜单 / 弹窗 | 快速切换当前域名为「自动翻译」或「屏蔽」，或按需翻译图片 |

> 受浏览器安全机制限制，不支持 `chrome://` / `edge://` 系统页、扩展商店页、内置 PDF 查看器与跨域 `<iframe>`。

## 隐私与安全

- **密钥严格隔离**：API 密钥独立保存于扩展本地存储，内容脚本全程零接触；公网接口携带密钥强制要求 HTTPS。
- **纯内存会话缓存**：译文缓存仅保存在 Service Worker 内存与受信任 `chrome.storage.session` 中，零磁盘落盘，关闭浏览器自动清零。
- **最小权限与零指纹**：不声明 `web_accessible_resources`，不默认向全站注入静态脚本；自定义接口与按域名自动翻译均按需授权。
- **不收集用户数据**：除你主动触发翻译的网页文本或图片外，不向任何第三方发送额外信息。

## 目录结构与测试

```text
LingoPage/
├── extension/            # 扩展源码（直接加载此目录）
│   ├── core/             # DOM 扫描、语言识别、流式协议与调度器
│   ├── icons/            # 扩展图标
│   ├── manifest.json     # Manifest V3 清单
│   ├── shared.js         # 共享配置、服务商预设与校验逻辑
│   ├── background.js     # 并发调度、流式请求、视觉翻译与缓存
│   ├── content.js        # 页面双语注入、图片译文层与悬浮球
│   ├── page-inject.css   # 双语/仅译文无侵入排版样式
│   └── popup.html/.css/.js # 控制面板与 API 设置界面
├── tests/
│   ├── fixture-page.html # 真机回归验收页面
│   └── run-tests.mjs     # 零依赖自动化测试与安全审计套件
├── LICENSE
└── README.md
```

运行自动化测试（无需安装依赖，要求 Node.js 18+）：

```bash
node tests/run-tests.mjs
```

## 配套项目

如果你同时需要轻量的**网页划词翻译**与**弹窗长文本翻译**，欢迎搭配姊妹项目 [**LingoLens**](https://github.com/lwl718/LingoLens) 使用——两者快捷键（`Alt+A` 与 `Alt+Shift+T`）与样式完全隔离，可并存使用、互不冲突。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
