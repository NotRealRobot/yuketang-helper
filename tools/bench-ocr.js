/* bench-ocr.js —— 用真实 tesseract.js 量三件事（不参与交付，只是把 v9 的提速前提坐实）：
 *   A. 单 worker 逐页识别的单页耗时 —— OCR 到底占不占大头
 *   B. 两个 worker 并行识别的总耗时 —— 并行比串行快多少（这是「不改质量」的提速来源）
 *   C. 「合成 → 等识别」串行 vs 「合成后立刻投递识别、不等」流水线 —— 重叠能省多少
 * A/B 用真图；C 里的"合成"用一段等价耗时的主线程忙等代替（Node 里没有 canvas，
 * 且真实合成的耗时本来就跟设备相关，这里只关心结构：重叠能不能把两段时间压成较长的那一段）。
 *
 * 运行（cwd 必须是可写目录，语言包会缓存到那里）：
 *   NODE_PATH=<node workspace>/node_modules node bench-ocr.js [页数]
 */
const fs = require('fs');
const path = require('path');
const { createWorker } = require('tesseract.js');

const FIX = path.join(__dirname, 'fixtures', 'pages');
const N = parseInt(process.argv[2] || '24', 10);
const COMPOSITE_MS = parseInt(process.argv[3] || '250', 10);   // 每页合成的模拟耗时

const files = fs.readdirSync(FIX).filter(f => /^p\d+\.jpg$/.test(f)).sort().slice(0, N);

const bb = b => [b.x0, b.y0, b.x1, b.y1];
function flatten(data) {
    const out = [];
    for (const b of (data.blocks || [])) {
        for (const pa of (b.paragraphs || [])) {
            for (const l of (pa.lines || [])) {
                out.push({ text: l.text || '', n: (l.words || []).length });
            }
        }
    }
    return out;
}
const busy = ms => { const t = Date.now(); while (Date.now() - t < ms) { /* 模拟主线程占用 */ } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sec = ms => (ms / 1000).toFixed(1) + 's';

(async () => {
    console.log('样本 ' + files.length + ' 页 / 模拟合成 ' + COMPOSITE_MS + 'ms 一页\n');

    /* ---------- A. 单 worker 逐页 ---------- */
    const w1 = await createWorker('eng', 1, { logger: () => {} });
    const perPage = [];
    let tA = Date.now();
    for (const f of files) {
        const t = Date.now();
        const { data } = await w1.recognize(path.join(FIX, f), {}, { blocks: true });
        perPage.push(Date.now() - t);
        flatten(data);
    }
    const msA = Date.now() - tA;
    await w1.terminate();
    perPage.sort((a, b) => a - b);
    const med = perPage[Math.floor(perPage.length / 2)];
    console.log('A 单 worker 串行 : ' + sec(msA) + '   单页中位 ' + med + 'ms   ' +
        '最慢 ' + perPage[perPage.length - 1] + 'ms');

    /* ---------- B. 两个 worker 并行 ---------- */
    const w2 = await Promise.all([
        createWorker('eng', 1, { logger: () => {} }),
        createWorker('eng', 1, { logger: () => {} })
    ]);
    const tails = [Promise.resolve(), Promise.resolve()], loads = [0, 0];
    let tB = Date.now();
    const jobs = files.map((f, i) => {
        const k = loads[0] <= loads[1] ? 0 : 1;
        loads[k]++;
        const run = tails[k].then(() =>
            w2[k].recognize(path.join(FIX, f), {}, { blocks: true }));
        tails[k] = run.then(() => { loads[k]--; }, () => { loads[k]--; });
        return run.then(r => flatten(r.data));
    });
    await Promise.all(jobs);
    const msB = Date.now() - tB;
    await Promise.all(w2.map(w => w.terminate()));
    console.log('B 2 worker 并行 : ' + sec(msB) + '   加速比 ' +
        (msA / msB).toFixed(2) + '×');

    /* ---------- C/D/E. 串行 vs 流水线（含模拟合成） ---------- */
    /* 合成的模型很关键：真实一页合成 = 少量同步主线程工作（drawImage，几十 ms）
       + 大量异步等待（图片解码、toBlob 编码都在别的线程）。若把合成模拟成
       100% 占满主线程的忙等，会连 OCR 那侧的 JS 协调一起饿死，得出「流水线没用」
       的错误结论。所以拆成「同步忙等 syncMs + 异步等待 asyncMs」。 */
    const SYNC_MS = Math.round(COMPOSITE_MS * 0.25);
    const ASYNC_MS = COMPOSITE_MS - SYNC_MS;
    const composite = async () => { busy(SYNC_MS); await sleep(ASYNC_MS); };

    async function mkPool(n) {
        const ws = [];
        for (let i = 0; i < n; i++) ws.push(await createWorker('eng', 1, { logger: () => {} }));
        return ws;
    }

    async function runSeq(nWorkers) {
        const ws = await mkPool(nWorkers);
        const t = Date.now();
        for (const f of files) {
            await composite();
            await ws[0].recognize(path.join(FIX, f), {}, { blocks: true });
        }
        const dt = Date.now() - t;
        await Promise.all(ws.map(w => w.terminate()));
        return dt;
    }

    async function runPipe(nWorkers) {
        const ws = await mkPool(nWorkers);
        const tails = ws.map(() => Promise.resolve()), loads = ws.map(() => 0);
        const t = Date.now();
        const q = [];
        for (const f of files) {
            await composite();
            let k = 0;
            for (let i = 1; i < nWorkers; i++) if (loads[i] < loads[k]) k = i;
            loads[k]++;
            const run = tails[k].then(() => ws[k].recognize(path.join(FIX, f), {}, { blocks: true }));
            tails[k] = run.then(() => { loads[k]--; }, () => { loads[k]--; });
            q.push(run);
        }
        await Promise.all(q);
        const dt = Date.now() - t;
        await Promise.all(ws.map(w => w.terminate()));
        return dt;
    }

    const msC = await runSeq(1);
    const msD = await runPipe(1);
    const msE = await runPipe(2);

    console.log('C 合成→等识别   （v8 之前的老写法）: ' + sec(msC));
    console.log('D 合成→投递不等 1 worker          : ' + sec(msD) +
        '   相对 C 省 ' + (100 - msD / msC * 100).toFixed(0) + '%');
    console.log('E 合成→投递不等 2 worker          : ' + sec(msE) +
        '   相对 C 省 ' + (100 - msE / msC * 100).toFixed(0) + '%   ← v9 的实际形态');
    console.log('\nOCR 时间占比（单 worker 串行）: OCR ' + sec(msA) + ' / 合成 ' +
        sec(files.length * COMPOSITE_MS) + ' → OCR 占 ' +
        (msA / (msA + files.length * COMPOSITE_MS) * 100).toFixed(0) + '%');
    console.log('CPU 核数: ' + require('os').cpus().length);
})().catch(e => { console.error('基准失败:', e); process.exit(1); });
