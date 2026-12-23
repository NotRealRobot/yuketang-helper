# 雨课堂助手 · 工具

**简体中文** ｜ [English](./README.en.md)

本目录**不是交付物**，是改脚本时用来验证与排查的配套材料。交付物只有工作区根目录的
`雨课堂助手.user.js`。项目总览见上一级 `README.md`。

Node ≥ 18 即可（测试与生成器都用不到第三方包）。本机 Node 的具体路径不写在这里 ——
`where node` 自己查；`ocr.js` 是唯一需要 `npm i tesseract.js` 的工具。

## 测试

```bash
cd tools
node test-security.js         # 安全：危险 API / 网络出口 / 权限 / 注入面       → 43/43
node test-desktop-patch.js    # 桌面版补丁：原样抽取 PATCH()，mock window 复算守卫 → 35/35
node test-pdf-writer.js       # PDF 写入器：真实 OCR 结果驱动 + 字节级断言 + 中文 ToUnicode 往返
node test-ocr-pool.js         # OCR 工作池：并发调度 / 取消释放 / 档位与加档 / 合成唯一路径 → 84/84
node test-outline.js          # 书签：槽位学习 / 多行标题 / 排除规则 / 并行调度 / PDF 结构 → 46/46
```

五套测试都**从 `雨课堂助手.user.js` 里原样抽取代码**（写死复制一份的话会与脚本脱节）。
所以：改完脚本重跑它们 —— 全绿说明结构没坏，挂红说明真的改坏了。

`test-security.js --sri` 会额外联网核对 SRI 哈希与 CDN 现网字节是否一致（沙箱里可能取不到网，
失败只是打印「跳过」，不影响判定）。

`test-pdf-writer.js` 会把中间产物写进 `tools/out/`（约 25 MB，纯调试产物，**可随删**，
目录不存在时测试会自己建）。

### 版本号

四个测试都**不再硬编码版本号**：从脚本的 `// @version` 读取，并校验它与 `var VERSION`
一致。所以升版本不用改测试 —— 但如果两者不一致，`test-desktop-patch.js` 会直接抛错。

## 基准（可选）

`bench-ocr.js` 用**真实 tesseract.js**量 OCR 的耗时结构，是 v9 提速改动的依据：

```bash
NODE_PATH="<node workspace>/node_modules" node bench-ocr.js [页数] [模拟合成毫秒]
```

一次实测（24 页样本，模拟合成 250 ms/页，32 核 x86）：

| 量 | 结果 |
|---|---|
| 单 worker 逐页 OCR | 单页中位 **376 ms**，OCR 占总耗时 **72%** |
| 2 worker 并行 OCR | **1.54×** |
| 合成→等识别（v8 老写法） | 21.1 s |
| 合成→投递不等（1 worker） | 15.6 s（省 26%） |
| 合成→投递不等（2 worker） | 9.6 s（省 55%）← v9 起的实际形态 |

注意「合成」是模拟的：脚本把它拆成「同步忙等 25% + 异步等待 75%」。若整段用忙等，
会把 OCR 那侧的 JS 协调一起饿死，得出「流水线没用」的错误结论（踩过）。
平板上绝对耗时以实测为准，但**比例**是引擎级的，可以迁移。

## 预览

`gen-panel-preview.js` 生成 `docs/面板预览.html`：把脚本里的 `PANEL_CSS` **原样抽出来**
渲染成浅色/深色/导出中/折叠/完成五种状态。改了面板样式就跑一次，不用重装脚本即可看效果。

```bash
node gen-panel-preview.js     # 输出 ../docs/面板预览.html
```

### fixtures/ —— 合成样本，不是课件

| 项 | 说明 |
|---|---|
| `ocr.json` | 61 页**合成**样本的词级行/词框（含 bbox），回归测试的输入 |
| `pages/` | 同一批样本渲染出的 61 张 JPEG（1280×900，质量 94），约 10 MB |
| `profiles.json` | 从**已落盘的 JPEG** 反测的逐行墨迹剖面（160 宽，`[y, 墨迹数, x0, x1]`） |
| `outline-truth.json` | 6 个小节标题页的位置与期望标题（书签检测的真值） |

`test-pdf-writer.js` 同时要用前两者（`ocr.json` 出坐标，`pages/` 出真实 JPEG 尺寸）；
`test-outline.js` 用后两者（剖面 + 标题页真值）。

**样本由 `make-fixtures.js` 生成，内容与任何教材无关**：脚本自己按正式脚本里的 `HELV_W`
排版 → 交给 `render-pages.ps1` 用 Windows 自带 GDI+ 渲成 JPEG → 同一份版落成 `ocr.json` 真值框，
再由 PS 从**渲染结果**反测 `profiles.json`。

种子固定，`ocr.json` / `profiles.json` / `outline-truth.json` 在任何机器上重跑都逐字节相同。
**JPEG 则只保证「同一台机器、同一系统状态下」可复现** —— 实测跨日期重跑会有十几个字节的差异
（GDI+ 熵编码层面，尺寸与像素内容不变）。所以断言只依赖 JPEG 的**尺寸**与「文件字节 == PDF 内嵌字节」
这类自洽关系，从不比对图片哈希。
其中 6 页是按实测槽位排的**小节标题页**（编号 0.375 / 标题 0.588 / 第二行 0.675，水平居中），
另有 2 页是**反例**（整页稀疏 + 居中 + 落在标题槽，但内容分别是 `THEOREM …` 段首小标题和
一句以句号结尾的正文）—— 真实课件里这两种页都混进过书签，`outline-truth.json` 把它们记在
`negatives` 里，`test-outline.js` 断言它们「进候选、但不进书签」。
第 51 页（序列末尾）还刻意做了 `dropKick`：编号照渲染进图、但不写进 `ocr.json`，用来测「整页识别漏编号 →
稀疏模式补一次」这条路径。

```bash
node make-fixtures.js         # 重写 ocr.json / pages/*.jpg / profiles.json / outline-truth.json
```

需要 Windows（渲染走 `powershell.exe` + `System.Drawing`，不装任何依赖）。
生成器自带自检，任一不过就非零退出：JPEG 能被脚本自己的 `jpegSize` 读出尺寸、
`keepLine` 真的会丢行（仅正文 / 全部两档都要有差异）、`toLatin1`+`escLiteral` 输出纯 ASCII、
行基线偏差 ≤3px。

⚠️ **别只换图不换 `ocr.json`**：两者必须同源。要改用别的样本，就换 `make-fixtures.js` 的
词表/版式参数重跑，而不是手工塞几张 JPEG 进来。
⚠️ **剖面口径两边必须一致**：`sampleProfile()`（浏览器）与 `render-pages.ps1 -Profiles` 都是
「缩到 160 宽 + 任一通道 < 235 记为墨迹」。改任何一边都要同步改另一边，否则
`test-outline.js` 测的就不是浏览器真会算出的东西。
`ocr.js`（真跑 tesseract 出 `ocr.json`）只在拿真实课件做一次性验证时才用得到，且需要
`npm i tesseract.js` —— 回归测试不依赖它。

## 站点结构结论（索引）

当初排查抓的站点快照与解混淆脚本（`archive/probe/`）是**雨课堂自有的前端代码副本**，
不随本仓库分发（`.gitignore` 已排除，只在本地留存）。下面这些结论就是从那批快照里推出来的，
需要复检就照 `docs/技术笔记.md` §2.6 的方法重新 `curl` 一遍：

- **门户守卫**在 `fe/static/web/<ver>/js/pc.*.js` 的入口模块顶层（同步执行、早于 Vue 挂载）：
  `function G(){ return Y() || window.innerWidth < window.innerHeight }`
  `function Y(){ return /Mobile|Phone|Android|iPhone|iPad|iPod|webOS|Opera Mini/i.test(ua) }`
  命中且路径 ∈ { `/`、`/v2/web`、`/v2/web/index`、`*.html#` } → `location.href = '/m/v2'`。
- **首页 `/` 另有一段内嵌脚本**跳 `/static/html/mobile.html`，整段包在
  `if (!sessionStorage.getItem('XT_IS_MOBILE'))` 里。
- **打印页 `/web/print` 上两处守卫都不存在**（已在 `print.js` 与打印页 HTML 中核对）。
- 站点 `/web`、`/v2/web` **无 CSP 响应头** ⇒ 内联 `<script>` 注入可用。
- 服务端对安卓 UA 与桌面 UA 返回的 HTML **字节完全相同** ⇒ 判定全在客户端 JS。
- 幻灯片卡片：`.card-item.card_item`，**一张卡片 = 一页**，实测 933×701px（宽高比 ≈1.331）。
- 图片资源带 **`Access-Control-Allow-Origin: *`** ⇒ 页面内可 `<img crossOrigin>` + canvas 合成，画布不脏。

## 改脚本时的顺序（照做就行）

1. 改 `雨课堂助手.user.js`
2. `node --check ../雨课堂助手.user.js`
3. 重跑五套测试（改到面板就再跑一次 `gen-panel-preview.js`）
4. 只有 `@version` 递增才不会被油猴当成新脚本 —— **但本地导入的 `.user.js` 油猴不会自动更新，
   改完要让用户手动重装**（这一点吃过亏：用户装的一直是初版，白折腾了三轮）

### 不该碰的地方

| 区域 | 函数 | 为什么 |
|---|---|---|
| PDF 写入器 | `jpegSize` `asciiBytes` `helvWidth` `toLatin1` `escLiteral` `naturalWidth` `lineMetrics` `textLayer` `buildPdfBlob` `keepLine` `HELV_W` `MATH_CHARS` `PUNCT` | 有字节级断言与 pypdf 交叉验证；改动会破坏选中框对齐或文字抽取 |
| 画质参数 | `MAX_SIDE`、JPEG 质量 `0.94/0.90`、OCR 输入分辨率与 `lang/PSM` | 用户的红线：宁可慢也不要糊 |
| 抗重建 | `startWatchdog` / `reinject` / `panelAlive` | 站点会重建 DOM；`exporting` 期间必须禁用重注入 |
