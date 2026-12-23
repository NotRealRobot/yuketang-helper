const fs = require('fs');
const path = require('path');
const { createWorker } = require('tesseract.js');

// 重新生成回归测试所需的 fixtures/ocr.json（需要先 npm i tesseract.js）
const FIX = path.join(__dirname, 'fixtures');
const DIR = path.join(FIX, 'pages');
const OUT = path.join(FIX, 'ocr.json');

const bb = b => [b.x0, b.y0, b.x1, b.y1];

(async () => {
  const files = fs.readdirSync(DIR).filter(f => /^p\d+\.jpg$/.test(f)).sort();
  const worker = await createWorker('eng', 1, { logger: () => {} });
  const pages = [];
  const t0 = Date.now();
  for (let i = 0; i < files.length; i++) {
    const f = path.join(DIR, files[i]);
    const { data } = await worker.recognize(f, {}, { blocks: true });
    const lines = [];
    for (const b of (data.blocks || [])) {
      for (const pa of (b.paragraphs || [])) {
        for (const l of (pa.lines || [])) {
          const ws = (l.words || []).map(w => ({
            text: w.text || '',
            conf: w.confidence || 0,
            box: bb(w.bbox)
          }));
          const confs = ws.map(w => w.conf);
          lines.push({
            text: l.text || '',
            conf: confs.length ? confs.reduce((a, c) => a + c, 0) / confs.length : 0,
            box: bb(l.bbox),
            words: ws
          });
        }
      }
    }
    pages.push({ file: files[i], lines });
    if (i % 10 === 0) console.log('OCR', i + 1, '/', files.length, 'lines=', lines.length);
  }
  await worker.terminate();
  fs.writeFileSync(OUT, JSON.stringify(pages), 'utf8');
  console.log('完成:', files.length, '页, 耗时', ((Date.now() - t0) / 1000).toFixed(1), '秒');
  console.log('数据大小:', (fs.statSync(OUT).size / 1024).toFixed(0), 'KB');
})();
