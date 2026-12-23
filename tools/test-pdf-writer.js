const fs = require('fs');
const path = require('path');
const TOOLS = __dirname;
const FIX = path.join(TOOLS, 'fixtures');
const OUT = path.join(TOOLS, 'out');
const src = fs.readFileSync(path.join(TOOLS, '..', '雨课堂助手.user.js'), 'utf8');
const OCR = JSON.parse(fs.readFileSync(path.join(FIX, 'ocr.json'), 'utf8'));
const PAGES = path.join(FIX, 'pages');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

/* ---------- 从正式脚本里原样抽出代码 ---------- */
function extractFn(s, name) {
  const i = s.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('未找到函数: ' + name);
  let j = s.indexOf('{', i), depth = 0, k = j;
  for (; k < s.length; k++) {
    const c = s[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { k++; break; } }
  }
  return s.slice(i, k);
}
function extractVar(s, name) {
  const i = s.indexOf('var ' + name + ' =');
  if (i < 0) throw new Error('未找到变量: ' + name);
  let depth = 0, inStr = false, q = '', j = i;
  for (; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (c === '\\') { j++; continue; } if (c === q) inStr = false; continue; }
    if (c === '"' || c === "'") { inStr = true; q = c; continue; }
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (c === ';' && depth === 0) break;
  }
  return s.slice(i, j + 1);
}

const NAMES = ['helvWidth', 'naturalWidth', 'toLatin1', 'escLiteral', 'lineMetrics',
               'textLayer', 'keepLine', 'jpegSize', 'asciiBytes', 'buildPdfBlob',
               'isCjk', 'cjkLen', 'prepRuns', 'symbolDense'];
const code = [
  extractVar(src, 'MATH_CHARS'),
  extractVar(src, 'HELV_W'),
  extractVar(src, 'PUNCT'),
  extractVar(src, 'RX_CJK'),
  ...NAMES.map(n => extractFn(src, n))
].join('\n');
const api = new Function(code + '\nreturn {' + NAMES.join(',') +
  ', MATH_CHARS, HELV_W, PUNCT};')();

console.log('抽出函数/变量:', NAMES.length + 3, '个');

/* ---------- 0) 字宽表自检：与 Adobe AFM 的 Helvetica 必须逐项一致 ---------- */
const AFM = ('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 ' +
  '556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 ' +
  '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 ' +
  '667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 ' +
  '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 ' +
  '556 556 333 500 278 556 500 722 500 500 500 334 260 334 584').split(' ').map(Number);
const t = [];
t.push(['字宽表长度=95', api.HELV_W.length === 95]);
t.push(['字宽表与 AFM 逐项一致', AFM.every((v, i) => v === api.HELV_W[i])]);

/* ---------- 1) 用真实 OCR 结果组装页面 ---------- */
const PAGE_W = 841.89;
function phFor(imgW, imgH) { return Math.round(PAGE_W / (imgW / imgH) * 100) / 100; }
const FIT = 0.985;

const built = [];   // {i, file, w, h, pageW, pageH, sc, dx, dy, lines, keptBoxes}
for (let i = 0; i < OCR.length; i++) {
  const file = OCR[i].file;
  const buf = fs.readFileSync(PAGES + '\\' + file);
  const sz = api.jpegSize(new Uint8Array(buf));
  const pageH = phFor(sz.w, sz.h);
  const sc = Math.min(PAGE_W * FIT / sz.w, pageH * FIT / sz.h);
  const dw = sz.w * sc, dh = sz.h * sc;
  const dx = (PAGE_W - dw) / 2, dy = (pageH - dh) / 2;
  const lines = [], keptBoxes = [], keptWords = [], hlBands = [];
  let raw = 0, kept = 0;
  const conv = (l) => ({
    text: l.text, conf: l.conf,
    x0: l.box[0], y0: l.box[1], x1: l.box[2], y1: l.box[3],
    words: (l.words || []).map(w => ({
      text: w.text, conf: w.conf,
      x0: w.box[0], y0: w.box[1], x1: w.box[2], y1: w.box[3]
    }))
  });
  for (const l0 of OCR[i].lines) {
    raw++;
    const l = conv(l0);
    if (api.keepLine(l, 'body')) {
      kept++;
      lines.push(l);
      keptBoxes.push([l.x0, l.y0, l.x1, l.y1]);
      l.words.forEach(w => keptWords.push([w.x0, w.y0, w.x1, w.y1]));
      // 用脚本自己的 lineMetrics 算出基线，再套 pdf.js 的高亮框公式
      // （Helvetica 在 pdf.js 里 ascent=0.718 / descent=0.207），换算回图像像素坐标
      const mm = api.lineMetrics(l, sc, dy, sz.h);
      if (mm) {
        const fszImg = mm.fsz / sc;
        const baseImg = sz.h - (mm.baseY - dy) / sc;
        hlBands.push([l.x0, l.y0, l.x1, l.y1,
                      baseImg - 0.718 * fszImg, baseImg + 0.207 * fszImg]);
      }
    }
  }
  built.push({ i, file, buf, w: sz.w, h: sz.h, pageW: PAGE_W, pageH, sc, dx, dy, lines, keptBoxes, keptWords, hlBands, raw, kept });
}
console.log('页面组装完成: 行保留合计', built.reduce((a, b) => a + b.kept, 0), '/',
  built.reduce((a, b) => a + b.raw, 0));

/* ---------- 2) buildPdfBlob 的字节级结构断言 ---------- */
(async () => {
  const sub = built.filter(p => [4, 30, 37, 45].includes(p.i))
                   .map(p => ({ blob: new Blob([p.buf], { type: 'image/jpeg' }), w: p.w, h: p.h, lines: p.lines }));
  const blob = api.buildPdfBlob(sub, PAGE_W, built[0].pageH, FIT);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const s = Buffer.from(bytes).toString('latin1');

  const total = 3 + 3 * sub.length;
  const xrefIdx = s.lastIndexOf('\nxref\n') + 1;
  const tail = s.slice(xrefIdx);
  const lines = tail.split('\n');
  const cnt = parseInt(lines[1].split(' ')[1], 10);
  const offsets = lines.slice(3, 3 + total).map(l => parseInt(l.slice(0, 10), 10));
  const startxref = parseInt(s.slice(s.lastIndexOf('startxref') + 9).trim(), 10);

  t.push(['PDF 头正确', s.startsWith('%PDF-1.4')]);
  t.push(['%%EOF 结尾', s.trimEnd().endsWith('%%EOF')]);
  t.push(['blob.size == 字节数', blob.size === bytes.length]);
  t.push(['xref 条目数 = 对象数+1', cnt === total + 1]);
  t.push(['startxref 指向 xref', startxref === xrefIdx]);
  let okOff = true;
  for (let n = 1; n <= total; n++) {
    if (s.slice(offsets[n - 1], offsets[n - 1] + String(n).length + 6) !== n + ' 0 obj') okOff = false;
  }
  t.push(['每条 xref 偏移都指向 "<n> 0 obj"', okOff]);
  let imgLen = true, mbOk = true;
  const imgLens = [...s.matchAll(/\/Type \/XObject[\s\S]{0,220}?\/Length (\d+) >>/g)].map(m => Number(m[1]));
  if (imgLens.length !== sub.length) imgLen = false;
  for (let i = 0; i < sub.length; i++) {
    if (imgLens[i] !== sub[i].blob.size) imgLen = false;
    if (!s.includes('/MediaBox [0 0 ' + PAGE_W.toFixed(2) + ' ' + built[0].pageH.toFixed(2) + ']')) mbOk = false;
  }
  t.push(['图片 /Length == JPEG 字节数', imgLen]);
  t.push(['MediaBox 正确', mbOk]);
  t.push(['纯英文课件不导出中文字体对象', !/ToUnicode|Type0|CIDFont/.test(s)]);
  const tmN = (s.match(/ Tm\n/g) || []).length;
  t.push(['逐词 Tm 数量 = ' + tmN + '（>100）', tmN > 100]);

  /* ---------- 2b) 含汉字的页：Type0 通路 + ToUnicode 能映回原字 ---------- */
  {
    const CJK_TEXT = '内能是状态函数热量等于内能增量与做功之和';
    const chars = Array.from(CJK_TEXT);
    const cjkLine = {
      text: CJK_TEXT, conf: 95,
      x0: 100, y0: 200, x1: 100 + 20 * chars.length, y1: 240,
      words: chars.map((c, k) => ({
        text: c, conf: 95,
        x0: 100 + 20 * k, y0: 200, x1: 120 + 20 * k, y1: 240
      }))
    };
    const mixLine = {                       // 中英夹杂的一个词：必须切成两段、各用各的字体
      text: '温度T升高', conf: 95,
      x0: 100, y0: 300, x1: 200, y1: 340,
      words: [{ text: '温度T升高', conf: 95, x0: 100, y0: 300, x1: 200, y1: 340 }]
    };
    const cjkPage = { blob: sub[0].blob, w: sub[0].w, h: sub[0].h, lines: [cjkLine, mixLine] };
    const cb = api.buildPdfBlob([cjkPage], PAGE_W, built[0].pageH, FIT);
    const cs = Buffer.from(new Uint8Array(await cb.arrayBuffer())).toString('latin1');

    const total2 = 3 + 3 * 1 + 4;           // 多出的 4 个：Type0 / CIDFont / 描述符 / ToUnicode
    t.push(['中文页多出 4 个对象', (cs.match(/\nendobj\n/g) || []).length === total2]);
    t.push(['导出 Type0 + CIDFont + ToUnicode',
      /\/Subtype \/Type0/.test(cs) && /\/CIDFontType0/.test(cs) && /\/ToUnicode/.test(cs)]);
    t.push(['页面资源里挂了 /F2', /\/Font << \/F1 3 0 R \/F2 \d+ 0 R >>/.test(cs)]);
    t.push(['Identity-H 编码', /\/Encoding \/Identity-H/.test(cs)]);

    // xref 偏移逐条自检（对象号一涨，偏移错位是静默故障）
    const xr2 = cs.lastIndexOf('\nxref\n') + 1;
    const xlines = cs.slice(xr2).split('\n');
    let offOk = true;
    for (let n = 1; n <= total2; n++) {
      const o = parseInt(xlines[2 + n].slice(0, 10), 10);
      if (cs.slice(o, o + String(n).length + 6) !== n + ' 0 obj') offOk = false;
    }
    t.push(['中文页每条 xref 偏移都指向 "<n> 0 obj"', offOk]);

    // ToUnicode 往返：把内容流里的十六进制码逐个映回字符，拼出来必须等于真值
    const u2c = {};
    const bf = cs.match(/beginbfchar\n([\s\S]*?)endbfchar/g) || [];
    bf.forEach(b => (b.match(/<([0-9A-Fa-f]{4})> <([0-9A-Fa-f]{4})>/g) || []).forEach(p => {
      const [src, dst] = p.match(/[0-9A-Fa-f]{4}/g);
      u2c[src.toUpperCase()] = String.fromCharCode(parseInt(dst, 16));
    }));
    // 表里是**全文档去重后的汉字数**（两行合起来 21 个不同字），不是某一行的字数
    const wantChars = new Set(Array.from(CJK_TEXT + '温度升高'));
    t.push(['ToUnicode 有 bfchar 映射（' + Object.keys(u2c).length + ' / ' + wantChars.size + ' 个不同字）',
      Object.keys(u2c).length === wantChars.size]);
    // '<A1B2> Tj' 去掉首 '<' 与尾 '> Tj'（4 个字符）才是十六进制码
    const hexRuns = (cs.match(/<[0-9A-Fa-f]+> Tj/g) || [])
      .map(r => r.slice(1, -4)).join('');
    let decoded = '';
    for (let k = 0; k < hexRuns.length; k += 4) decoded += u2c[hexRuns.slice(k, k + 4).toUpperCase()] || '?';
    t.push(['汉字抽取回来 = 真值 → [' + decoded + ']', decoded === CJK_TEXT + '温度升高']);
    t.push(['拉丁段仍走 F1 括号字面量', /\(T\) Tj/.test(cs) || /\(T / .test(cs)]);
    t.push(['隐形层仍是 3 Tr', cs.includes('BT\n3 Tr\n')]);
  }
  console.log('  子集页数', sub.length, '文字层总行数', sub.reduce((a, p) => a + p.lines.length, 0));

  /* ---------- 3) 生成对比 PDF ---------- */
  function makePdf(pages, visible) {
    const N = pages.length, chunks = []; let size = 0; const off = {};
    const put = (x) => { const b = typeof x === 'string' ? Buffer.from(x, 'latin1') : x; size += b.length; chunks.push(b); };
    put('%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n');
    const total = 3 + 3 * N;
    off[1] = size; put('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    const kids = []; for (let i = 0; i < N; i++) kids.push((4 + 3 * i) + ' 0 R');
    off[2] = size; put('2 0 obj\n<< /Type /Pages /Count ' + N + ' /Kids [' + kids.join(' ') + '] >>\nendobj\n');
    off[3] = size; put('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');
    for (let i = 0; i < N; i++) {
      const p = pages[i];
      let tl = pages.tlFn({ h: p.h, lines: p.lines }, p.sc, p.dx, p.dy);
      if (visible) tl = tl.replace('3 Tr', '0 Tr\n1 0 0 rg');
      const content = 'q ' + (p.w * p.sc).toFixed(2) + ' 0 0 ' + (p.h * p.sc).toFixed(2) + ' ' +
        p.dx.toFixed(2) + ' ' + p.dy.toFixed(2) + ' cm /Im0 Do Q\n' + tl;
      const pn = 4 + 3 * i;
      off[pn] = size;
      put(pn + ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + p.pageW.toFixed(2) + ' ' +
        p.pageH.toFixed(2) + '] /Resources << /XObject << /Im0 ' + (pn + 2) + ' 0 R >> /Font << /F1 3 0 R >> >> /Contents ' +
        (pn + 1) + ' 0 R >>\nendobj\n');
      off[pn + 1] = size;
      put((pn + 1) + ' 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream\nendobj\n');
      off[pn + 2] = size;
      put((pn + 2) + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + p.w + ' /Height ' + p.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.buf.length + ' >>\nstream\n');
      put(p.buf); put('\nendstream\nendobj\n');
    }
    const xoff = size;
    let xr = 'xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n';
    for (let n = 1; n <= total; n++) xr += String(off[n]).padStart(10, '0') + ' 00000 n \n';
    put(xr);
    put('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xoff + '\n%%EOF\n');
    return Buffer.concat(chunks);
  }

  // 6.1 全 61 页正式产物
  const all = built.map(p => ({ blob: new Blob([p.buf]), w: p.w, h: p.h, lines: p.lines }));
  const full = api.buildPdfBlob(all, PAGE_W, all[0] === undefined ? 632 : built[0].pageH, FIT);
  fs.writeFileSync(OUT + '\\new_all.pdf', Buffer.from(await full.arrayBuffer()));

  // 6.2 旧算法（v6）内容流，用于对照
  function oldTl(p, sc, dx, dy) {
    const lines = p.lines || [];
    if (!lines.length) return '';
    let out = 'BT\n3 Tr\n';
    for (const L of lines) {
      const raw = String(L.text || '');
      if (!raw.trim()) continue;
      const boxW = (L.x1 - L.x0) * sc, boxH = (L.y1 - L.y0) * sc;
      if (!(boxW > 0) || !(boxH > 0)) continue;
      const fsz = Math.max(3, Math.min(60, boxH * 0.92));
      const txt = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[^\x20-\x7e]/g, '');
      const natW = txt.length * fsz * 0.5;
      const tz = Math.max(40, Math.min(250, (boxW / natW) * 100));
      out += '/F1 ' + fsz.toFixed(2) + ' Tf\n';
      out += '1 0 0 1 ' + (dx + L.x0 * sc).toFixed(2) + ' ' + ((dy + (p.h - L.y1) * sc).toFixed(2)) + ' Tm\n';
      out += tz.toFixed(1) + ' Tz\n';
      out += '(' + api.escLiteral(txt) + ') Tj\n';
    }
    return out + 'ET\n';
  }

  const SUBSET = [4, 18, 30, 37, 41, 45, 52];
  const subPages = built.filter(p => SUBSET.includes(p.i));
  const info = [];
  for (const p of subPages) {
    info.push({ file: p.file, idx: p.i, w: p.w, h: p.h, pageW: p.pageW, pageH: p.pageH,
                sc: p.sc, dx: p.dx, dy: p.dy, keptBoxes: p.keptBoxes, keptWords: p.keptWords });
  }
  fs.writeFileSync(OUT + '\\build.json', JSON.stringify(info));

  // 全量 61 页的高亮带（用于「高亮框能否盖住墨迹」的独立判定）
  const hlAll = built.map(p => ({ idx: p.i, file: p.file, bands: p.hlBands }));
  fs.writeFileSync(OUT + '\\hlbands.json', JSON.stringify(hlAll));

  const mkNew = (vis) => { const arr = subPages.slice(); arr.tlFn = api.textLayer; return makePdf(arr, vis); };
  const mkOld = (vis) => { const arr = subPages.slice(); arr.tlFn = oldTl; return makePdf(arr, vis); };
  fs.writeFileSync(OUT + '\\new_vis.pdf', mkNew(true));
  fs.writeFileSync(OUT + '\\new_inv.pdf', mkNew(false));
  fs.writeFileSync(OUT + '\\old_vis.pdf', mkOld(true));

  // 6.3 文字层可抽取性（不依赖第三方实现的粗验）
  const invStr = fs.readFileSync(OUT + '\\new_inv.pdf').toString('latin1');
  t.push(['不可见版仍用 3 Tr', invStr.includes('3 Tr') && !invStr.includes('0 Tr')]);

  let pass = 0;
  console.log('\n=== 结构断言 ===');
  for (const [name, ok] of t) { console.log((ok ? '  PASS  ' : '  FAIL  ') + name); if (ok) pass++; }
  console.log('通过 ' + pass + '/' + t.length);
  console.log('\n产物: new_all.pdf, new_vis.pdf, old_vis.pdf, build.json');
})();
