# 雨课堂助手 · YuKeTang Helper

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Tampermonkey](https://img.shields.io/badge/script-Tampermonkey-orange.svg)](#安装)

一个给雨课堂网页版的 Tampermonkey 油猴脚本：让**安卓平板 / 手机用上桌面版**，并把课件导出成**可搜索、带书签的 PDF**。

> 为什么不用浏览器自带的「打印为 PDF」？安卓 Firefox 打印时底图只画了 79.3% 宽度、右侧留白（Gecko 的已知问题）。本脚本改为在页面内合成 PDF，顺带补上文字层与书签。

⚠️ **非官方项目** —— 与雨课堂、学堂在线及其运营方没有任何关联。使用前请先读 [免责声明](#免责声明)。

---

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（安卓用 Firefox for Android，并在扩展商店装上 Tampermonkey）
2. 点 **[安装脚本](https://github.com/NotRealRobot/yuketang-helper/raw/main/雨课堂助手.user.js)** → Tampermonkey 弹出安装页，确认即可
   - 没弹窗：打开 [`雨课堂助手.user.js`](./雨课堂助手.user.js) → 点 **Raw** → 复制全文 → Tampermonkey「添加新脚本」→ 粘贴保存
3. 打开 `yuketang.cn`，右下角出现「雨课堂助手」面板即成功

> ⚠️ 本地导入的 `.user.js` **不会自动更新**。新版本要手动重装并删掉旧条目。

## 功能

| 功能 | 说明 |
|---|---|
| **桌面版强制** | 安卓 / 平板伪装成 Windows 桌面版，绕开站点「UA 含移动端词就跳 `/m/v2`」的守卫。装好即生效，全站覆盖。 |
| **课件导出 PDF** | 在 `/web/print` 把每张幻灯片合成 PDF 直接下载，可叠加**可搜索文字层**（中英文）。 |
| **PDF 书签** | 自动识别「小节标题页」，在 PDF 里生成可跳转目录。默认开启，无需操作。 |

## 使用

**桌面版强制**：装好即生效；想关闭就改脚本顶部的 `SPOOF_UA`。平板请保持横屏。

**课件导出**：教师开放打印页后，进入 `/web/print`，点右下角面板里的「生成 PDF」。

| 面板选项 | 可选值 |
|---|---|
| 页面尺寸 | **贴合幻灯片**（推荐，无白边）／ **A4 横向** |
| 清晰度 | **高清**（长边 2200px，默认）／ **标准**（长边 1600px） |
| 文字层 | **仅正文**（默认）／ **全部** ／ **关闭** |

- 生成期间**不要切走本页**；再点一次按钮即取消（立即停止）。
- 首次使用需联网下载约 3.7 MB 识别模型（中英），之后走浏览器缓存；断网自动降级为纯图片 PDF。
- 文字层中英文都能搜；中文识别更慢一些。书签依赖文字层识别结果，**关闭文字层就不会生成书签**。

## 常见问题

- **面板没出现**：确认 Tampermonkey 已启用。较新的 Tampermonkey（5.2+）在部分 Chromium 浏览器上需在扩展管理页打开「开发者模式」。
- **书签没生成**：中文课件的标题位置可能与模板对不上 —— 宁可不加，也不给错书签。
- **导出慢 / 卡顿**：脚本会按设备核数自动调 OCR 并行度；低端平板卡顿时，把脚本里的 `OCR_MAX_WORKERS` 改成 `1`。
- **站点改版导致导出失败**：点面板的「导出诊断信息」，把内容贴到 [Issues](https://github.com/NotRealRobot/yuketang-helper/issues)。

## 隐私与安全

数据不出本机。脚本只访问两个外部主机：`cdn.jsdelivr.net`（tesseract.js 引擎）与 `tessdata.projectnaptha.com`（识别模型）。`@grant none`，不读 cookie / localStorage（只写 sessionStorage 的临时诊断键），无统计、无遥测。课件图片、OCR 结果与 PDF 全部在本地生成。

> 面板的「导出诊断信息」含完整 UA（机型 / 系统 / 浏览器版本），贴到公开场合前请先过目。

详见 [docs/安全说明.md](./docs/安全说明.md)。

## 文档

- [docs/技术笔记.md](./docs/技术笔记.md) —— 实现原理、实测数据与踩坑
- [docs/安全说明.md](./docs/安全说明.md) —— 权限、网络出口与已知取舍
- [docs/面板预览.html](./docs/面板预览.html) —— 面板样式预览（用浏览器打开）
- [tools/README.md](./tools/README.md) —— 回归测试与开发

## 免责声明

- **非官方**：与雨课堂、学堂在线及其运营方没有任何关联，未获授权或认可。
- **服务条款**：桌面版强制会修改页面呈现以绕开移动端重定向，**可能不符合站点服务条款**；如站点禁止请停用。
- **课件版权**：脚本只排版你有权限访问的页面，不绕过鉴权；导出课件版权属于权利人（老师 / 学校 / 出版社），请仅个人学习，**不要传播**。
- **无担保**：按 MIT 许可证「原样」提供。

## 开发

```bash
cd tools
node test-security.js
node test-desktop-patch.js
node test-pdf-writer.js
node test-ocr-pool.js
node test-outline.js
```

改脚本后五套测试都要绿。细节见 [tools/README.md](./tools/README.md)。

## 许可证

[MIT](./LICENSE) © 2026 YuKeTang Helper Contributors
