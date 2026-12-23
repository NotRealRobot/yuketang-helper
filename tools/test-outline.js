/* ==========================================================================
   test-outline.js · 书签（PDF outline）的回归测试

   和另外三套一样：**从 雨课堂助手.user.js 里原样抽取代码**再实跑，不抄第二份。
   喂给检测器的墨迹剖面是 tools/render-pages.ps1 从**已落盘的 JPEG** 反测出来的，
   所以这里测的是「浏览器真会算出的那套数据」，不是排版清单里的理想值。

   跑法：cd tools && node test-outline.js
   ========================================================================== */
const fs = require('fs');
const path = require('path');
const TOOLS = __dirname;
const FIX = path.join(TOOLS, 'fixtures');
const src = fs.readFileSync(path.join(TOOLS, '..', '雨课堂助手.user.js'), 'utf8');

const PROF = JSON.parse(fs.readFileSync(path.join(FIX, 'profiles.json'), 'utf8'));
const OCR = JSON.parse(fs.readFileSync(path.join(FIX, 'ocr.json'), 'utf8'));
const TRUTH = JSON.parse(fs.readFileSync(path.join(FIX, 'outline-truth.json'), 'utf8'));

/* ---------- 抽取 ---------- */
function extractFn(name) {
    const i = src.indexOf('function ' + name + '(');
    if (i < 0) throw new Error('未找到函数: ' + name);
    let j = src.indexOf('{', i), depth = 0, k = j;
    for (; k < src.length; k++) {
        const c = src[k];
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { k++; break; } }
    }
    return src.slice(i, k);
}
function extractVar(name) {
    const i = src.indexOf('var ' + name + ' =');
    if (i < 0) throw new Error('未找到变量: ' + name);
    let depth = 0, inStr = false, q = '', j = i;
    for (; j < src.length; j++) {
        const c = src[j];
        if (inStr) { if (c === '\\') { j++; continue; } if (c === q) inStr = false; continue; }
        if (c === '"' || c === "'") { inStr = true; q = c; continue; }
        if (c === '{' || c === '[' || c === '(') depth++;
        else if (c === '}' || c === ']' || c === ')') depth--;
        else if (c === ';' && depth === 0) break;
    }
    return src.slice(i, j + 1);
}

const VARS = ['PROF_W', 'DECO_W', 'DECO_TOP', 'CENTER_TOL', 'BAND_MAX', 'INK_MAX',
              'SLOT_TITLE', 'SLOT_TOL', 'SLOT_LEARN_MIN', 'SUB_GAP',
              'LINE_MIN_H', 'LINE_MIN_CONF', 'KICK_OFF',
              'RX_CHAPTER', 'RX_RUNIN', 'RX_SENTENCE', 'SLOT_ANCHOR', 'OCR_PSM_SPARSE',
              'KICK_MIN_CONF',
              'HELV_W', 'PUNCT', 'MATH_CHARS'];
const FNS = ['pageBands', 'learnTitleSlot', 'isOutlineCandidate', 'dividerFromLines', 'parseKicker', 'resolveSections',
             'kickerFromLines',
             'buildOutline', 'pdfHexText', 'buildPdfBlob', 'textLayer', 'lineMetrics',
             'helvWidth', 'naturalWidth', 'toLatin1', 'escLiteral', 'asciiBytes', 'jpegSize'];
const api = new Function(
    VARS.map(extractVar).join('\n') + '\n' + FNS.map(extractFn).join('\n') +
    '\nreturn {' + VARS.concat(FNS).join(',') + '};')();

const t = [];
// 合成页的像素尺寸从一张真 JPEG 里读，不写死
const IMG_SZ = api.jpegSize(new Uint8Array(fs.readFileSync(path.join(FIX, 'pages', OCR[0].file))));
const IMG_W = IMG_SZ.w, IMG_H = IMG_SZ.h;
function check(name, ok, extra) {
    t.push([name, !!ok]);
    console.log((ok ? '  OK   ' : '  FAIL ') + name + (extra && !ok ? '   → ' + extra : ''));
}

/* ---------- ① 剖面 → 带 → 槽位 ---------- */
console.log('\n① 槽位学习');
const byFile = {};
PROF.forEach(p => { byFile[p.file] = p; });
const bands = OCR.map(pg => api.pageBands(byFile[pg.file]));
check('每页都有对应的剖面', bands.every(Boolean));
const learned = api.learnTitleSlot(bands);
check('学到标题槽且与实测默认一致（' + learned.slot.toFixed(3) + ' vs ' + api.SLOT_TITLE + '）',
    learned.learned && Math.abs(learned.slot - api.SLOT_TITLE) < 0.012,
    'learned=' + learned.learned + ' slot=' + learned.slot + ' votes=' + learned.votes);
check('投票数不少于真小节页数（' + learned.votes + '）', learned.votes >= TRUTH.pages.length);

/* ---------- ② 候选页与判定 ---------- */
console.log('\n② 候选页筛选与标题判定');
const truthFiles = TRUTH.pages.map(p => p.file);
const negFiles = TRUTH.negatives.map(n => n.file);
const candIdx = [];
bands.forEach((b, i) => { if (api.isOutlineCandidate(b, learned.slot)) candIdx.push(OCR[i].file); });
// 候选是「粗筛」，反例页**应该**混在里面（否则 ②b 的排除规则就没被测到）；
// 但真小节页一个都不能漏
check('候选页覆盖全部真小节页，且不含真值/反例之外的页（' + candIdx.length + ' 页）',
    truthFiles.every(f => candIdx.includes(f)) &&
    candIdx.every(f => truthFiles.includes(f) || negFiles.includes(f)),
    '候选=' + candIdx.join(','));

const pages = OCR.map((pg, i) => {
    const rec = { lines: [], rawLines: pg.lines.map(l => ({
        text: l.text, conf: l.conf,
        x0: l.box[0], y0: l.box[1], x1: l.box[2], y1: l.box[3],
        words: (l.words || []).map(w => ({ text: w.text, conf: w.conf,
            x0: w.box[0], y0: w.box[1], x1: w.box[2], y1: w.box[3] }))
    })), w: IMG_W, h: IMG_H };
    const b = bands[i];
    if (api.isOutlineCandidate(b, learned.slot)) {
        rec.divider = api.dividerFromLines(rec.rawLines, rec.w, rec.h, learned.slot);
    }
    return rec;
});
const outline = api.buildOutline(pages, learned.slot);
check('书签条数 == ' + truthFiles.length, outline.length === truthFiles.length,
    '实得 ' + outline.length + '：' + outline.map(o => o.page + ':' + o.title).join(' | '));

let titleOk = true, detail = '';
TRUTH.pages.forEach(tp => {
    const got = outline.find(o => o.page === tp.index + 1);
    if (!got) { titleOk = false; detail += ' 缺第 ' + (tp.index + 1) + ' 页;'; return; }
    // dropKick 那页的编号被生成器故意从 ocr.json 里漏掉（图上仍有），
    // 所以不补识别时只该拿到光标题 —— 补识别路径在 ⑥ 里单独验
    const want = tp.dropKick ? tp.expectNoRecover : tp.expect;
    if (got.title !== want) {
        titleOk = false;
        detail += ' 第' + (tp.index + 1) + '页 期望「' + want + '」实得「' + got.title + '」;';
    }
});
check('每条书签的标题文本与真值逐字相同', titleOk, detail);
check('误报为 0（没有一条书签落在非小节页上）',
    outline.every(o => truthFiles.includes('p' + String(o.page - 1).padStart(2, '0') + '.jpg')));
check('章页为一级、其余为二级',
    outline.filter(o => o.level === 1).length === TRUTH.pages.filter(p => p.level === 1).length &&
    outline.filter(o => o.level === 2).length === TRUTH.pages.filter(p => p.level === 2).length);

/* 两条排除规则的回归：反例页要「进候选、不出书签」 */
console.log('\n②b 反例（段首小标题 / 整句正文）');
TRUTH.negatives.forEach(ng => {
    const i = ng.index;
    const inCand = candIdx.includes(ng.file);
    const inOutline = outline.some(o => o.page === i + 1);
    check('反例 ' + ng.file + '（' + ng.why + '）确实进了候选，才会真测到排除规则',
        inCand && !inOutline, '进候选=' + inCand + ' 进书签=' + inOutline);
});

/* ---------- ③ 自适应：整套模板小幅平移要跟得上；槽位偏了标题也不能被截断 ---------- */
console.log('\n③ 槽位自适应与多行标题');
const SHIFT = 0.04;          // 锚窗内的平移（真机事故是 +0.021）
const shifted = PROF.map(p => ({
    file: p.file, w: p.w, h: p.h,
    rows: p.rows.map(r => [Math.min(p.h - 1, r[0] + Math.round(SHIFT * p.h)), r[1], r[2], r[3]])
}));
const sBands = OCR.map(pg => api.pageBands(shifted.find(x => x.file === pg.file)));
const sLearned = api.learnTitleSlot(sBands);
// 行号是整行平移（120 行高下 1 行 = 0.0083），容差取两行
check('学到平移后的槽位（' + sLearned.slot.toFixed(3) + ' ≈ ' + (learned.slot + SHIFT).toFixed(3) + '）',
    Math.abs(sLearned.slot - (learned.slot + SHIFT)) <= 2 / 120);
const sCand = [];
sBands.forEach((b, i) => { if (api.isOutlineCandidate(b, sLearned.slot)) sCand.push(OCR[i].file); });
check('平移后候选页仍覆盖全部真小节页', truthFiles.every(f => sCand.includes(f)), sCand.join(','));
const sPages = OCR.map((pg, i) => {
    const rec = { rawLines: pg.lines.map(l => ({ text: l.text, conf: l.conf,
        x0: l.box[0], y0: l.box[1] + SHIFT * IMG_H, x1: l.box[2], y1: l.box[3] + SHIFT * IMG_H })) };
    if (api.isOutlineCandidate(sBands[i], sLearned.slot)) {
        rec.divider = api.dividerFromLines(rec.rawLines, IMG_W, IMG_H, sLearned.slot);
    }
    return rec;
});
const sOutline = api.buildOutline(sPages, sLearned.slot);
check('平移后仍检出全部 ' + truthFiles.length + ' 条书签', sOutline.length === truthFiles.length,
    '实得 ' + sOutline.length);
// 两行标题在平移后必须还是两行（第二行靠"紧邻的居中行"找，不靠固定偏移）
const twoLine = TRUTH.pages.filter(tp => tp.sub);
check('平移后两行标题依然完整（' + twoLine.map(t => t.index + 1).join(',') + ' 页）',
    twoLine.every(tp => {
        const o = sOutline.find(x => x.page === tp.index + 1);
        return o && o.title === tp.expect;
    }),
    sOutline.filter(o => twoLine.some(tp => tp.index + 1 === o.page)).map(o => o.title).join(' | '));

/* ③b 复刻真机事故：ch05 上槽位被第二行标题的带拽到 0.609，
   旧实现按「槽位 + 0.087」找第二行 → 目标 0.696，真第二行在 0.658，差 0.038 > 容差 0.03 → 被截。 */
console.log('\n③b 槽位学偏时，两行标题不能被截断');
const DRIFT = 0.021;
TRUTH.pages.filter(tp => tp.sub).forEach(tp => {
    const pg = OCR[tp.index];
    const d = api.dividerFromLines(pg.lines.map(l => ({ text: l.text, conf: l.conf,
        x0: l.box[0], y0: l.box[1], x1: l.box[2], y1: l.box[3] })),
        IMG_W, IMG_H, learned.slot + DRIFT);
    check('槽位偏到 ' + (learned.slot + DRIFT).toFixed(3) + ' 时第 ' + (tp.index + 1) + ' 页标题仍完整',
        !!d && d.text === tp.expectNoRecover, d ? '实得「' + d.text + '」' : '未检出');
});
// 每页只投一票：两行标题的第二行不该再把槽位均值往下拽
const voteSlot = api.learnTitleSlot(bands);
check('第二行标题的带不再参与槽位投票（学到的仍 ≈0.588）',
    Math.abs(voteSlot.slot - api.SLOT_TITLE) <= 0.01, '实得 ' + voteSlot.slot.toFixed(3));

/* ---------- ④ 降级：没有小节页时不该产出书签 ---------- */
console.log('\n④ 降级路径');
const bodyOnly = bands.map((b, i) => ({ b, i }))
    .filter(x => !truthFiles.includes(OCR[x.i].file) && !negFiles.includes(OCR[x.i].file));
const bLearned = api.learnTitleSlot(bodyOnly.map(x => x.b));
const bCand = bodyOnly.filter(x => api.isOutlineCandidate(x.b, bLearned.slot));
check('纯正文页里几乎不出候选（' + bCand.length + ' 个 / ' + bodyOnly.length + ' 页）', bCand.length <= 1);
check('空书签表也能出 PDF', api.buildOutline([], api.SLOT_TITLE).length === 0);
check('超过三成页被判为标题页时整表作废（防误检刷屏）',
    api.buildOutline(new Array(10).fill(0).map((_, i) => ({ divider: { title: 'T' + i, level: 2 } })),
        api.SLOT_TITLE).length === 0);

/* ---------- ④b 序列裁决：拿真实 ch07 的读数原样喂进去 ---------- */
console.log('\n④b 序列裁决（推断 + 纠错）');
// ch07 十二页里 9 个标题页的 PSM11 实测读数：TA(第53页) 是残缺读数，
// 第 104 页的 7.1 是**错读**（真值 7.7，conf 83，单看这一行无法发现）
const seqIn = [
    { page: 2, text: 'Transcendental Functions', kicker: 'Chapter 7', kickConf: 97 },
    { page: 4, text: 'Inverse Functions', kicker: '7.1', kickConf: 81 },
    { page: 19, text: 'Natural Logarithms', kicker: '7.2', kickConf: 88 },
    { page: 31, text: 'Exponential Functions', kicker: '7.3', kickConf: 93 },
    { page: 54, text: 'Separable Equations', kicker: 'TA', kickConf: 75 },
    { page: 67, text: 'Newton Law Cooling', kicker: '7.5', kickConf: 67 },
    { page: 82, text: 'Inverse Trigonometric', kicker: '7.6', kickConf: 92 },
    { page: 105, text: 'Hyperbolic Functions', kicker: '7.1', kickConf: 83 },
    { page: 114, text: 'Relative Rates', kicker: '7.8', kickConf: 88 }
];
const seqOut = api.resolveSections(seqIn.map(x => Object.assign({}, x)));
const seqWant = [
    'Chapter 7 Transcendental Functions', '7.1 Inverse Functions', '7.2 Natural Logarithms',
    '7.3 Exponential Functions', '7.4 Separable Equations', '7.5 Newton Law Cooling',
    '7.6 Inverse Trigonometric', '7.7 Hyperbolic Functions', '7.8 Relative Rates'
];
check('残缺读数「TA」被邻居 7.3/7.5 缺口推断补成 7.4',
    seqOut[4].title === '7.4 Separable Equations', '实得「' + seqOut[4].title + '」');
check('错读「7.1」（conf 83）被单调性识破并纠正为 7.7',
    seqOut[7].title === '7.7 Hyperbolic Functions', '实得「' + seqOut[7].title + '」');
check('九页编号全部收正', seqOut.every((o, i) => o.title === seqWant[i]),
    seqOut.map(o => o.title).join(' | '));
check('章页保持 Chapter 前缀且为一级', seqOut[0].level === 1 && seqOut[1].level === 2);
// 推断不能滥用：没有后邻时不许凭空造号
const noGap = api.resolveSections([
    { page: 1, text: 'Only Section', kicker: '7.1', kickConf: 90 },
    { page: 9, text: 'Duplicated Read', kicker: '7.1', kickConf: 90 }
]);
check('重复读数且缺口无法唯一确定时留空，不硬造编号',
    noGap[1].title === 'Duplicated Read', '实得「' + noGap[1].title + '」');
check('低置信读数被拒（conf<60 不算编号）', api.parseKicker('7.9', 55) === null);

/* ---------- ⑤ PDF 结构 ---------- */
(async () => {
    console.log('\n⑤ PDF 书签结构');
    const imgBuf = fs.readFileSync(path.join(FIX, 'pages', OCR[0].file));
    const mkPages = n => new Array(n).fill(0).map(() => ({
        blob: new Blob([imgBuf], { type: 'image/jpeg' }), w: IMG_W, h: IMG_H, lines: [] }));
    const PW = 841.89, PH = 632.0;

    const withOl = api.buildPdfBlob(mkPages(6), PW, PH, 0.985, outline);
    const s = Buffer.from(await withOl.arrayBuffer()).toString('latin1');
    const noOl = api.buildPdfBlob(mkPages(6), PW, PH, 0.985, []);
    const s0 = Buffer.from(await noOl.arrayBuffer()).toString('latin1');

    check('无书签时不出现 /Outlines（老路径逐字不变）',
        !/\/Outlines|\/PageMode/.test(s0) && /\/Type \/Catalog \/Pages 2 0 R >>/.test(s0));
    check('有书签时 Catalog 带 /Outlines 与 /PageMode /UseOutlines',
        /\/Type \/Catalog \/Pages 2 0 R \/Outlines \d+ 0 R \/PageMode \/UseOutlines >>/.test(s));
    check('/Outlines 字典含 First/Last/Count', /\/Type \/Outlines \/First \d+ 0 R \/Last \d+ 0 R \/Count \d+ >>/.test(s));
    const nItems = (s.match(/\/Parent \d+ 0 R \/Dest \[\d+ 0 R \/Fit\]/g) || []).length;
    check('书签条目对象数 == 书签条数（' + outline.length + '）', nItems === outline.length, String(nItems));

    /* /Dest 指向的页对象号必须就是那一页（页对象 = 4 + 3*(页-1)） */
    const dests = [...s.matchAll(/\/Dest \[(\d+) 0 R \/Fit\]/g)].map(m => Number(m[1]));
    const wantDests = outline.map(o => 4 + 3 * (o.page - 1));
    check('每条 /Dest 都指向正确页对象', JSON.stringify(dests) === JSON.stringify(wantDests),
        '实得 ' + dests.join(',') + ' 应为 ' + wantDests.join(','));

    /* 兄弟链：同级第二条必须有 /Prev 指向第一条（0 不能当哨兵用） */
    const topCount = outline.filter(o => o.level === 1).length;
    check('同级书签之间有 /Prev /Next（哨兵不是 0）',
        (s.match(/ \/Prev \d+ 0 R/g) || []).length >= 2 && (s.match(/ \/Next \d+ 0 R/g) || []).length >= 2);
    check('章节点带 /First /Last /Count', /\/First \d+ 0 R \/Last \d+ 0 R \/Count \d+/.test(s));

    /* 标题解码回来必须逐字相同 */
    const hexes = [...s.matchAll(/\/Title <([0-9A-Fa-f]+)>/g)].map(m => m[1]);
    check('每条标题都是 UTF-16BE 带 BOM 的字面量', hexes.length === outline.length &&
        hexes.every(x => x.slice(0, 4).toUpperCase() === 'FEFF'));
    const decoded = hexes.map(hex => {
        let out = '';
        for (let i = 4; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
        return out;
    });
    check('UTF-16BE 标题解码后与书签文本逐字相同',
        decoded.length === outline.length && decoded.every((d, i) => d === outline[i].title),
        decoded.join(' | '));

    /* xref 完整性：对象数变了，偏移表也得跟着对 */
    const total = 3 + 3 * 6 + 1 + outline.length;
    const xrefIdx = s.lastIndexOf('\nxref\n') + 1;
    const lines = s.slice(xrefIdx).split('\n');
    check('xref 条目数 = 对象数+1（含书签对象，共 ' + total + '）',
        parseInt(lines[1].split(' ')[1], 10) === total + 1, lines[1]);
    const offs = lines.slice(3, 3 + total).map(l => parseInt(l.slice(0, 10), 10));
    let offOk = true;
    for (let n = 1; n <= total; n++) {
        if (s.slice(offs[n - 1], offs[n - 1] + String(n).length + 6) !== n + ' 0 obj') offOk = false;
    }
    check('每条 xref 偏移都指向 "<n> 0 obj"', offOk);
    check('startxref 指向 xref',
        parseInt(s.slice(s.lastIndexOf('startxref') + 9).trim(), 10) === xrefIdx);
    check('%%EOF 结尾且 blob.size 与字节数一致',
        s.trimEnd().endsWith('%%EOF') && withOl.size === Buffer.byteLength(s, 'latin1'));

    /* ---------- ⑥ 书签不发起任何额外 OCR ---------- */
    console.log('\n⑥ 不额外发起 OCR');
    const STUB = {
        submits: 0, ensures: 0, oneShots: 0, byBlob: new Map(), sparseBlob: new Map(),
        count: function () { return 1; },
        ensure: function () { this.ensures++; return Promise.resolve(); },
        submit: function (blob) {
            this.submits++;
            return Promise.resolve(this.byBlob.get(blob) || []);
        },
        // 稀疏模式补识别：返回「图上有、整页识别漏了」的那行编号
        submitPsm: function (blob, psm) {
            this.oneShots++;
            this.lastPsm = psm;
            return Promise.resolve(this.sparseBlob.get(blob) || this.byBlob.get(blob) || []);
        },
        stop: function () { return Promise.resolve(); },
        reset: function () { this.submits = 0; this.ensures = 0; this.oneShots = 0; }
    };
    const detect = new Function('OCR',
        VARS.map(extractVar).join('\n') + '\n' +
        ['pageBands', 'learnTitleSlot', 'isOutlineCandidate', 'dividerFromLines', 'buildOutline',
         'parseKicker', 'resolveSections', 'kickerFromLines'].map(extractFn).join('\n') + '\nasync ' + extractFn('detectOutline') +
        '\nreturn detectOutline;')(STUB);

    const mkRecs = function (withLines) {
        return OCR.map(function (pg, i) {
            const lines = pg.lines.map(function (l) {
                return { text: l.text, conf: l.conf,
                         x0: l.box[0], y0: l.box[1], x1: l.box[2], y1: l.box[3] };
            });
            const blob = { tag: pg.file };
            STUB.byBlob.set(blob, lines);
            const tp = TRUTH.pages.find(function (t) { return t.index === i && t.dropKick; });
            if (tp) {
                // 补识别能拿到的那行编号：图上一直有，只是整页识别漏了
                const w = 34 * tp.kicker.length;
                // 稀疏模式会多吐碎行：这里刻意塞 6 行噪声，让「整页文本带 ≤4」这道门过不去 ——
                // 若补识别仍套整页校验就会把编号丢掉（ch07 第 67 页真实就是这么丢的）
                const junk = [];
                for (let jn = 0; jn < 6; jn++) {
                    junk.push({ text: 'junk' + jn + '\n', conf: 90,
                                x0: 100, y0: 80 + jn * 40, x1: 420, y1: 112 + jn * 40 });
                }
                STUB.sparseBlob.set(blob, junk.concat([{
                    text: tp.kicker + '\n', conf: 96,
                    x0: IMG_W / 2 - w / 2, y0: Math.round(0.375 * IMG_H),
                    x1: IMG_W / 2 + w / 2, y1: Math.round(0.375 * IMG_H) + 60
                }]));
            }
            return { blob: blob, prof: byFile[pg.file], w: IMG_W, h: IMG_H,
                     lines: [], rawLines: withLines ? lines : [] };
        });
    };

    STUB.reset();
    const r1 = await detect(mkRecs(true), true);
    check('文字层开着时一张都不多识别（调用 ' + STUB.submits + ' 次、ensure ' + STUB.ensures + ' 次）',
        STUB.submits === 0 && STUB.ensures === 0 && r1.outline.length === truthFiles.length,
        '调用 ' + STUB.submits + ' · 书签 ' + r1.outline.length);

    /* 编号补识别：dropKick 那页整页识别没有编号行，补一次稀疏模式应当把编号接上 */
    const tk = TRUTH.pages.find(function (t) { return t.dropKick; });
    const gotTk = r1.outline.find(function (o) { return o.page === tk.index + 1; });
    check('整页识别漏掉编号的页会补一次稀疏识别（submitPsm ' + STUB.oneShots + ' 次，PSM ' + STUB.lastPsm + '）',
        STUB.oneShots === 1 && STUB.lastPsm === api.OCR_PSM_SPARSE);
    check('补识别后书签标题接回了编号：「' + (gotTk ? gotTk.title : '(无)') + '」',
        !!gotTk && gotTk.title === tk.expect, '期望「' + tk.expect + '」');
    check('补识别只花在缺编号的页上（候选 ' + r1.cand + ' 页，只补 ' + STUB.oneShots + ' 次）',
        r1.cand > 1 && STUB.oneShots === 1);

    STUB.reset();
    const r2 = await detect(mkRecs(false), false);
    check('文字层关闭：ensure / submit 均为 0（该模式下一个字节都不碰 CDN）',
        STUB.submits === 0 && STUB.ensures === 0,
        '调用 ' + STUB.submits + ' · ensure ' + STUB.ensures);
    check('文字层关闭：不产出书签（而不是拿没识别过的页硬凑）', r2.outline.length === 0);

    // 中断谓词：点了停止之后，补识别一页都不该再投
    STUB.reset();
    const r4 = await detect(mkRecs(true), true, function () { return true; });
    check('中断后补识别一页都不投（submitPsm ' + STUB.oneShots + ' 次）', STUB.oneShots === 0);

    let pass = 0;
    console.log('\n============================');
    for (const [name, ok] of t) if (ok) pass++;
    console.log('  ' + pass + ' / ' + t.length + ' 通过');
    console.log('============================');
    if (pass !== t.length) process.exit(1);
})();
