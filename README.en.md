# YuKeTang Helper

[简体中文](./README.md) ｜ **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Tampermonkey](https://img.shields.io/badge/script-Tampermonkey-orange.svg)](#installation)

A Tampermonkey userscript for the YuKeTang web app: **lets Android tablets and phones use the desktop site**, and exports courseware as **searchable PDFs with bookmarks**.

⚠️ **Unofficial project** — not affiliated with YuKeTang, XuetangX, or their operators. Please read the [Disclaimer](#disclaimer) before use.

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) extension.
2. Download [`雨课堂助手.user.js`](https://github.com/NotRealRobot/yuketang-helper/raw/main/雨课堂助手.user.js) and import it into Tampermonkey.
3. Open `yuketang.cn`; the "雨课堂助手" panel appears at the bottom-right.

> Locally imported `.user.js` files do not update themselves; download and import again for a new version.

## Features

| Feature | Details |
|---|---|
| **Desktop mode** | Spoofs a Windows desktop UA on Android tablets / phones, bypassing the site's "mobile UA → `/m/v2`" guard. Active site-wide once installed. |
| **PDF export** | On `/web/print`, composites each slide into a downloadable PDF, optionally with a **searchable text layer** (English / Simplified Chinese). |
| **PDF bookmarks** | Recognizes "section title pages" and writes a clickable PDF outline. On by default. |

## Interface

<p align="center">
  <img src="./docs/panel-preview.png" alt="Control panel (left: light; right: dark)" width="720">
</p>

## Usage

**Desktop mode**: active on install; to turn it off, change `SPOOF_UA` at the top of the script. Keep tablets in landscape.

**PDF export**: once your teacher opens the print page, go to `/web/print` and click **Generate PDF** in the bottom-right panel.

| Panel option | Choices |
|---|---|
| Page size | **Fit slide** (recommended, no margins) / **A4 landscape** |
| Quality | **HD** (long side 2200 px, default) / **Standard** (long side 1600 px) |
| Text layer | **Body text only** (default) / **All** / **Off** |

- **Do not leave the page** while generating; click the same button again to cancel (stops immediately).
- First use downloads about 3.7 MB of OCR models (English + Simplified Chinese), then uses the browser cache; offline it falls back to an image-only PDF.
- Bookmarks depend on the text layer; **turn the text layer off and no bookmarks are generated**.

## Customization

The script starts with a set of constants; edit, re-import, and the change takes effect (see the matching sections in [docs/技术笔记.en.md](./docs/技术笔记.en.md) before changing them).

| Setting | Constant | Default | Notes |
|---|---|---|---|
| OCR language | `OCR_LANG` | `'eng+chi_sim'` | tesseract language codes, joined with `+` |
| Composite long side | `MAX_SIDE` | `{ std: 1600, hd: 2200 }` | maps to the panel's Standard / HD |
| JPEG quality | `hd ? 0.94 : 0.90` in `compositeCard()` | 0.94 / 0.90 | maps to HD / Standard |
| Bookmark master switch | `OUTLINE_ON` | `true` | set `false` to turn off bookmarks only |
| Bookmark title position | `SLOT_TITLE` | `0.588` | title-row top ÷ page height (0–1) |
| Bookmark number-row position | `SLOT_KICK` | `0.375` | number-row (e.g. `9.3`) top ÷ page height |
| Slot tolerance / anchor range | `SLOT_TOL` / `SLOT_ANCHOR` | `0.030` / `0.050` | allowed vertical drift |
| Multi-line title gap | `SUB_GAP` | `0.100` | top spacing between consecutive title lines |
| OCR parallelism | `OCR_MAX_WORKERS` / `OCR_AUTO_SCALE` | 4 / true | set `OCR_MAX_WORKERS` to 1 if it stutters |

**OCR language**: default `eng+chi_sim`. Only English and Simplified Chinese have been measured; other languages are untested.
To switch, set `OCR_LANG` to a tesseract language code, e.g. `'jpn'`, `'chi_tra'`, or a mix like `'eng+jpn'`.
The matching language pack is downloaded on first use.

## Known limitations

- **OCR supports English and Simplified Chinese only by default** (`eng+chi_sim`): English is accurate; Chinese recall is about 88–96% and no fonts are embedded, so selection boxes in some readers may be offset; **other languages are untested** — change `OCR_LANG` as described above.
- **Bookmarks are calibrated on an English textbook template**: Chinese courseware usually will not match and gets no bookmarks.
- Do not leave the page during export; first OCR use needs network access to download the model.

## FAQ

- **The panel does not appear**: make sure Tampermonkey is enabled. Recent Tampermonkey versions (5.2+) may need "Developer mode" turned on in the extensions page on some Chromium browsers.
- **Slow export / stutter**: set `OCR_MAX_WORKERS` to `1`.
- **No bookmarks**: normal when the template does not match (common for Chinese); also check the text layer is not off.

## Privacy & security

Nothing leaves your machine. The script contacts only two external hosts: `cdn.jsdelivr.net` (tesseract.js engine) and `tessdata.projectnaptha.com` (OCR models). `@grant none`; it does not read cookies or localStorage (it only writes transient diagnostic keys to sessionStorage); no analytics, no telemetry. Slide images, OCR results and PDFs are all generated locally.

> The "Export diagnostics" output includes the full UA (device / OS / browser version); review it before posting it publicly.

See [docs/安全说明.en.md](./docs/安全说明.en.md).

## Documentation

- [docs/技术笔记.en.md](./docs/技术笔记.en.md) — design rationale, measurements, pitfalls
- [docs/安全说明.en.md](./docs/安全说明.en.md) — permissions, network egress, known trade-offs
- [docs/面板预览.html](./docs/面板预览.html) — panel preview (open in a browser)
- [tools/README.en.md](./tools/README.en.md) — regression tests and development

## Disclaimer

- **Unofficial**: not affiliated with YuKeTang, XuetangX, or their operators; not authorized or endorsed.
- **Terms of service**: Desktop mode changes how pages are rendered to bypass mobile redirects and **may violate the site's terms of service**; disable it if the site prohibits such use.
- **Courseware copyright**: the script only reformats pages you are allowed to access and bypasses no authentication; exported courseware remains the copyright of its owners (teachers / schools / publishers). Use it for personal study only, and **do not redistribute**.
- **No warranty**: provided "as is" under the MIT License.

## Development

```bash
cd tools
node test-security.js
node test-desktop-patch.js
node test-pdf-writer.js
node test-ocr-pool.js
node test-outline.js
```

All five test suites must pass after editing the script. Details in [tools/README.en.md](./tools/README.en.md).

## License

[MIT](./LICENSE) © 2026 YuKeTang Helper Contributors
