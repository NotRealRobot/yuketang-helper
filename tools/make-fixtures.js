/* ==========================================================================
   make-fixtures.js · 生成回归测试用的合成课件样本

   为什么要有这个文件：test-pdf-writer.js 的 13 项断言需要「真实 JPEG + 行/词框」，
   而历史上用的 61 页样本是第三方教材课件的逐页图，不能进公开仓库。这里改成
   自己排版 → 自己渲染成 JPEG → 自己出真值框，内容与任何教材无关。

   跑法：cd tools && node make-fixtures.js
   需要 Windows（渲染走系统自带 GDI+，不装任何依赖）。

   行框约定（与 docs/技术笔记.md §5 的实测常数同源）：tesseract 的行框比墨迹松，
   墨迹高 ≈ 0.945×行框高、行框上沿比墨迹顶高出 0.017×行框高。合成样本必须按同一
   约定吐框 —— 否则 lineMetrics() 那套换算就没有被测对象。框同时带小幅抖动，因为
   真实 OCR 从来不会和墨迹严丝合缝；不抖就等于没测 Tz 与字号。
   ========================================================================== */

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const TOOLS = __dirname;
const FIX = path.join(TOOLS, 'fixtures');
const PAGES = path.join(FIX, 'pages');
const SRC = path.join(TOOLS, '..', '雨课堂助手.user.js');

const N_PAGE = 61;
const IMG_W = 1280, IMG_H = 900;
const MARGIN_X = 96, MARGIN_TOP = 88, MARGIN_BOTTOM = 72;
const INK_H = 0.945, INK_TOP = 0.017, HELV_ASC = 0.718, HELV_DESC = 0.207;
const HELV_EM = HELV_ASC + HELV_DESC;
const JPEG_QUALITY = 94;

/* --- 从正式脚本里取字宽表与两个纯函数：与 test-pdf-writer 同源，不抄第二份 --- */
const srcText = fs.readFileSync(SRC, 'utf8');
function grabFn(decl, endHint) {
    const i = srcText.indexOf(decl);
    if (i < 0) throw new Error('未找到函数: ' + decl);
    const j = srcText.indexOf(endHint, i + 1);
    if (j < 0) throw new Error('未找到 ' + decl + ' 的结尾锚点 ' + JSON.stringify(endHint));
    return srcText.slice(i, j + endHint.length);
}
function grabVar(decl) {
    const i = srcText.indexOf(decl);
    if (i < 0) throw new Error('未找到 ' + decl);
    const j = srcText.indexOf(';', i);
    return srcText.slice(i, j + 1);
}
const HELV_W = (function () {
    const decl = grabVar('var HELV_W = [').replace(/;$/, '');
    const a = decl.indexOf('['), b = decl.lastIndexOf(']');
    return decl.slice(a + 1, b).split(/[\s,]+/).filter(s => s.length).map(Number);
})();
if (HELV_W.length !== 95 || HELV_W[0] !== 278) throw new Error('HELV_W 解析异常');

const jpegSize = new Function(grabFn('function jpegSize(b) {', '\n    }') + '; return jpegSize;')();
const keepLine = new Function(
    grabVar("var MATH_CHARS = '") + '\n' +
    grabFn('function keepLine(l, mode) {', '\n    }') + '; return keepLine;')();
const toLatin1 = new Function(
    grabVar('var PUNCT = {').replace(/;$/, '') + ';' + '\n' +
    grabFn('function toLatin1(s) {', '\n    }') + '; return toLatin1;')();
const escLiteral = new Function(grabFn('function escLiteral(s) {', '\n    }') + '; return escLiteral;')();

/* --- 确定性伪随机：同一个种子必须产出同一批样本 --- */
function rng(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/* --- 词表：与任何教材无关的通用英文词，含升降部字母 --- */
const WORDS = ('adjust again almost among answer appear across become before between by can ' +
    'change common complete consider contain curve define degree derive direct distance each ' +
    'early effect equal equation estimate example factor figure find follow function further ' +
    'given great growth handle have increase initial integral interval judge known layer limit ' +
    'linear maintain major measure method minor model modify nearly necessary note number obtain ' +
    'once order origin output part point period polynomial positive present process produce ' +
    'quality range rate region reduce related repeat result section see slope space steady ' +
    'term their thick thing third thus type usually value variable vector weight where while ' +
    'which whole write yield').split(' ');
const HEAD = ('CALIBRATION PAGE SECTION FIGURE TABLE REVIEW UNIT SAMPLE LAYER WORD BOX ' +
    'HIGHLIGHT GEOMETRY').split(' ');
const MATHSYM = '=+-*/^<>()~_%';

function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }
function advance(text, size) {
    let u = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        u += (c >= 32 && c <= 126) ? HELV_W[c - 32] : 556;
    }
    return u * size / 1000;
}

/* 度量偏差累计：脚本自己的换算 vs 排版时的真值 */
const chk = { maxBasePx: 0, maxFszRel: 0, worst: '' };

/* 一行：按 Helvetica 步进排版，产出渲染 run + 词框/行框 */
function buildLine(r, text, size, baseline, x0, kind) {
    const spaceW = advance(' ', size);
    const toks = text.split(/\s+/).filter(Boolean);
    const placed = [];
    let x = x0;
    for (const t of toks) {
        const w = advance(t, size);
        if (x + w > IMG_W - MARGIN_X) break;
        placed.push({ text: t, x0: x, x1: x + w });
        x += w + spaceW;
    }
    if (!placed.length) return null;

    const inkTop = baseline - HELV_ASC * size;
    const jh = 1 + (r() * 0.04 - 0.02);
    const jt = r() * 2.4 - 1.2;
    const boxH = HELV_EM * size * jh / INK_H;
    const y0 = inkTop + jt - INK_TOP * boxH;
    const y1 = y0 + boxH;

    /* 真值比对：把 lineMetrics 的公式原样算一遍，看它推出的基线离真基线多远 */
    const fszCalc = boxH * INK_H / HELV_EM;
    const baseCalc = (y0 + INK_TOP * boxH) + HELV_ASC * fszCalc;
    const dBase = Math.abs(baseCalc - baseline);
    const dFsz = Math.abs(fszCalc - size) / size;
    if (dBase > chk.maxBasePx) { chk.maxBasePx = dBase; chk.worst = kind + ' @' + size + 'px'; }
    if (dFsz > chk.maxFszRel) chk.maxFszRel = dFsz;

    const confBase = kind === 'title' ? 92 + r() * 7
        : kind === 'body' ? 84 + r() * 15 : kind === 'math' ? 48 + r() * 21 : 12 + r() * 26;
    const grow = (wd) => (wd.x1 - wd.x0) * 0.02;
    const ws = placed.map(wd => {
        const g = grow(wd);
        return { text: wd.text,
                 conf: Math.round((confBase + r() * 4 - 2) * 10) / 10,
                 box: [Math.round(wd.x0 - g), Math.round(y0), Math.round(wd.x1 + g), Math.round(y1)] };
    });
    return {
        line: { text: ws.map(w => w.text).join(' ') + '\n',
                conf: Math.round(ws.reduce((s, w) => s + w.conf, 0) / ws.length * 10) / 10,
                box: [ws[0].box[0], Math.round(y0), ws[ws.length - 1].box[2], Math.round(y1)],
                words: ws },
        runs: placed.map(wd => [wd.text, wd.x0, baseline, size])
    };
}

/* ---------------- 小节标题页 ----------------
   按实测槽位排版：编号 0.375、标题 0.588、标题第二行 0.675（都是 y0/页高），
   水平居中。哪几页是标题页、期望标题是什么，写进 fixtures/outline-truth.json，
   test-outline.js 拿它精确断言召回与误报。 */
/* 编号刻意做成**自洽的连续序列**（真实课件就是这样），否则序列裁决会自相矛盾。
   第 51 页标了 dropKick：编号照渲染进图、但不写进 ocr.json，且它**没有后邻** ——
   缺口推断救不了它，只有「补一次稀疏识别」能拿回编号，正好把两条路径区分开。 */
const SLOT_KICK = 0.375, SLOT_TITLE = 0.588, SLOT_SUB = 0.675;
const DIVIDERS = {
    1: { kick: 'Chapter 7', title: 'Synthetic Section Title', sub: '' },
    2: { kick: '7.1', title: 'Methods And Examples', sub: 'For Layer Word Box', sub2: 'And Curve Table' },
    19: { kick: '7.2', title: 'Steady Rate Region', sub: '' },
    28: { kick: '7.3', title: 'Measure And Review', sub: '' },
    36: { kick: '7.4', title: 'Geometry Of Section', sub: 'Unit Sample Page' },
    51: { kick: '7.5', title: 'Curve Table Figure', sub: '', dropKick: true }
};
/* 反例：整页稀疏 + 标题槽上确有居中带，但内容不该当书签 —— 用来钉住两条排除规则。
   真实依据：ch07 的 THEOREM 页与那句 "…Newton's Law of Cooling." 都是从这儿混进来的。 */
const NEGATIVES = {
    7: { text: 'THEOREM 9 Layer Word Box', why: 'runin' },
    12: { text: 'This Is The Steady Growth Law.', why: 'sentence' }
};

function lineWidth(text, size) {
    const toks = text.split(/\s+/).filter(Boolean);
    const spaceW = advance(' ', size);
    let w = 0;
    for (const t of toks) w += advance(t, size) + spaceW;
    return w - spaceW;
}

// 给一个「行框上沿目标」反推基线（buildLine 里的正变换是 baseline → y0）
function buildLineAt(r, text, size, y0Target, kind) {
    const boxH = HELV_EM * size / INK_H;
    const baseline = y0Target + INK_TOP * boxH + HELV_ASC * size;
    const x0 = Math.max(0, (IMG_W - lineWidth(text, size)) / 2);
    return buildLine(r, text, size, baseline, x0, kind);
}

function mathText(r) {    let s = '';
    const n = 8 + Math.floor(r() * 12);
    for (let i = 0; i < n; i++) {
        s += r() < 0.6 ? pick(r, MATHSYM.split('')) : pick(r, 'xyabcnkN'.split(''));
        if (r() < 0.3) s += ' ';
    }
    return s.trim();
}

/* ---------------- 逐页排版 ---------------- */
const ocr = [], spec = [], truth = [], negatives = [];
let totalLines = 0;

for (let p = 0; p < N_PAGE; p++) {
    const r = rng((0x9E3779B9 ^ (p * 2654435761)) >>> 0);
    const lines = [], runs = [];
    let y = MARGIN_TOP + 30;

    const dv = DIVIDERS[p];
    const ng = NEGATIVES[p];
    if (dv || ng) {
        if (ng) {
            const b = buildLineAt(r, ng.text, 53, SLOT_TITLE * IMG_H, 'title');
            if (b) { lines.push(b.line); runs.push(...b.runs); totalLines++; }
            negatives.push({ index: p, file: 'p' + String(p).padStart(2, '0') + '.jpg',
                             text: ng.text, why: ng.why });
        } else {
        // 标题页只有槽位上的这几行，别的什么都不排 —— 与真实模板同构
        const ks = /^chapter\s+\d+/i.test(dv.kick) ? 70 : 60;
        const want = [];
        if (dv.kick) want.push([dv.kick, ks, SLOT_KICK * IMG_H]);
        want.push([dv.title, 53, SLOT_TITLE * IMG_H]);
        if (dv.sub) want.push([dv.sub, 42, (SLOT_TITLE + 0.070) * IMG_H]);
        if (dv.sub2) want.push([dv.sub2, 42, (SLOT_TITLE + 0.140) * IMG_H]);
        for (const [text, size, y0] of want) {
            const b = buildLineAt(r, text, size, y0, 'title');
            if (!b) continue;
            runs.push(...b.runs); totalLines++;
            // dropKick：图上照排（像素带确实在），但不写进 ocr.json ——
            // 复刻真实情况：整页识别常把大号编号当图形漏掉，只能靠补识别捞回
            if (!(dv.dropKick && text === dv.kick)) lines.push(b.line);
        }
        truth.push({
            index: p, file: 'p' + String(p).padStart(2, '0') + '.jpg',
            kicker: dv.kick, title: dv.title, sub: dv.sub,
            expect: (dv.kick ? dv.kick + ' ' : '') + dv.title + (dv.sub ? ' ' + dv.sub : '') + (dv.sub2 ? ' ' + dv.sub2 : ''),
            expectNoRecover: dv.title + (dv.sub ? ' ' + dv.sub : '') + (dv.sub2 ? ' ' + dv.sub2 : ''),
            dropKick: !!dv.dropKick,
            level: /^chapter\s+\d+/i.test(dv.kick) ? 1 : 2
        });
        }
    } else {
    let head = '';
    const hn = 3 + Math.floor(r() * 3);
    for (let i = 0; i < hn; i++) head += (i ? ' ' : '') + pick(r, HEAD);
    head += ' ' + (p + 1);
    const h = buildLine(r, head, 32 + Math.round(r() * 8), y, MARGIN_X, 'body');
    if (h) { lines.push(h.line); runs.push(...h.runs); y += 34 * 1.9; }

    while (y < IMG_H - MARGIN_BOTTOM) {
        const roll = r();
        const kind = roll < 0.08 ? 'math' : roll < 0.15 ? 'noise' : 'body';
        const size = 19 + Math.round(r() * 9);
        let text;
        if (kind === 'math') text = mathText(r);
        else if (kind === 'noise') text = pick(r, WORDS).slice(0, 2) + ' ' + pick(r, ['01', '23', 'x?', '!']);
        else {
            text = '';
            const n = 6 + Math.floor(r() * 9);
            for (let i = 0; i < n; i++) text += (i ? ' ' : '') + pick(r, WORDS);
        }
        const built = buildLine(r, text, size, y + size, MARGIN_X, kind);
        y += size * 1.6 + r() * 6 + (r() < 0.18 ? 18 : 0);
        if (!built) continue;
        lines.push(built.line);
        runs.push(...built.runs);
        totalLines++;
    }
    }

    ocr.push({ file: 'p' + String(p).padStart(2, '0') + '.jpg', lines: lines });
    spec.push({ file: 'p' + String(p).padStart(2, '0') + '.jpg', w: IMG_W, h: IMG_H, r: runs });
}

/* ---------------- 落盘 + 渲染 ---------------- */
fs.mkdirSync(PAGES, { recursive: true });
const SPEC = path.join(FIX, 'pages.spec.json');
fs.writeFileSync(SPEC, JSON.stringify(spec));
fs.writeFileSync(path.join(FIX, 'ocr.json'), JSON.stringify(ocr));
fs.writeFileSync(path.join(FIX, 'outline-truth.json'), JSON.stringify({
    slot: SLOT_TITLE, kickSlot: SLOT_KICK, subSlot: SLOT_SUB, pages: truth, negatives: negatives
}));
console.log('排版: ' + N_PAGE + ' 页 / ' + totalLines + ' 行 · 真值框 → fixtures/ocr.json' +
            ' · 标题页真值 ' + truth.length + ' 页 → outline-truth.json');

const ps1 = path.join(TOOLS, 'render-pages.ps1');
/* PS 5.1 读无 BOM 的 .ps1 时按 ANSI/GBK 解码，中文注释会把脚本本身读坏
   （症状是 GDI+ 报 emSize=0，看不出根因）—— 所以这里先卡一道。 */
const bom = fs.readFileSync(ps1);
if (!(bom[0] === 0xEF && bom[1] === 0xBB && bom[2] === 0xBF)) {
    throw new Error('render-pages.ps1 缺 UTF-8 BOM，PowerShell 5.1 会把中文注释按 GBK 解码');
}
const ps = cp.spawnSync('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1,
     '-Spec', SPEC, '-Out', PAGES, '-Quality', String(JPEG_QUALITY),
     '-Profiles', path.join(FIX, 'profiles.json'), '-ProfileW', '160'],
    { encoding: 'utf8' });
fs.unlinkSync(SPEC);
if (ps.status !== 0) { console.error(ps.stdout || '', ps.stderr || ''); throw new Error('渲染失败'); }
const psOut = (ps.stdout || '').trim().split('\n');
/* 标定值本身就是「墨迹高 ≈ 0.925~0.93 em」的实测印证，顺手报出来 */
console.log('标定: ' + (psOut.find(l => l.indexOf('calibrated') >= 0) || '(未回传)'));
console.log('渲染: ' + psOut[psOut.length - 1]);

/* ---------------- 自检 ---------------- */
let badDim = 0, bytes = 0;
for (const pg of spec) {
    const buf = fs.readFileSync(path.join(PAGES, pg.file));
    bytes += buf.length;
    const sz = jpegSize(new Uint8Array(buf));
    if (!sz || sz.w !== pg.w || sz.h !== pg.h) badDim++;
}
console.log('JPEG: ' + spec.length + ' 张可被脚本自己的 jpegSize 读出，异常 ' + badDim +
            ' 张，合计 ' + (bytes / 1048576).toFixed(1) + ' MB');

let kept = 0, keptAll = 0;
for (const pg of ocr) {
    for (const L of pg.lines) {
        const l = { text: L.text, conf: L.conf,
                    x0: L.box[0], y0: L.box[1], x1: L.box[2], y1: L.box[3] };
        if (keepLine(l, 'body')) kept++;
        if (keepLine(l, 'all')) keptAll++;
    }
}
console.log('keepLine: 仅正文 ' + kept + '/' + totalLines + ' · 全部 ' + keptAll + '/' + totalLines);

/* toLatin1/escLiteral 走的是非 ASCII 路径，渲染页里不出现这些字符，单独验一次 */
const fancy = toLatin1('don\u2019t well\u2014done \u00E9 \u2026 \u4E2D');
const lit = escLiteral(fancy);
const latinOk = !/[^\x00-\xFF]/.test(fancy) && !/[^\x20-\x7E]/.test(lit) && /\\\d{3}/.test(lit);
console.log('toLatin1/escLiteral: 花式标点已折回、非 Latin-1 已丢弃、字面量纯 ASCII → ' + (latinOk ? 'OK' : 'FAIL'));

console.log('行度量: 基线最大偏差 ' + chk.maxBasePx.toFixed(2) + ' px（' + chk.worst +
            '） · 字号最大相对偏差 ' + (chk.maxFszRel * 100).toFixed(2) + '%');

const fail = [];
if (badDim) fail.push('有 JPEG 读不出尺寸');
if (kept === totalLines || kept < totalLines * 0.5) fail.push('keepLine 未正常丢行 ' + kept + '/' + totalLines);
if (keptAll <= kept) fail.push('「全部」档没有多留下任何行，公式行未被覆盖');
if (!latinOk) fail.push('toLatin1/escLiteral 输出不干净');
if (chk.maxBasePx > 3) fail.push('行基线偏差过大 ' + chk.maxBasePx.toFixed(2) + ' px');
if (fail.length) { console.error('FAIL: ' + fail.join('；')); process.exit(1); }
console.log('OK: 合成样本已就绪 → tools/fixtures/pages/ + tools/fixtures/ocr.json');
