/* test-ocr-pool.js —— 从「雨课堂助手.user.js」原样抽取 OCR 工作池与 parseBlocks，
 * 用 mock 的 window.Tesseract 实跑，验证 v9 新增的并发调度是安全的：
 *   · 同一 worker 内绝不并发识别（否则 tesseract 会串结果）
 *   · 多个 worker 之间确实并行（这是提速的来源）
 *   · 结果按页正确归位、单页失败不卡住后面的页
 *   · ensure() 幂等、stop() 全部终止、未就绪时 submit 直接拒绝
 * 运行： node test-ocr-pool.js
 */
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', '雨课堂助手.user.js'), 'utf8');

/* ---------- 抽取（带字符串/注释感知的大括号配平） ---------- */
function extractFn(src, name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('no such function: ' + name);
    let i = src.indexOf('{', start), depth = 0, q = null, line = false, block = false;
    for (let k = i; k < src.length; k++) {
        const c = src[k], n = src[k + 1];
        if (line) { if (c === '\n') line = false; continue; }
        if (block) { if (c === '*' && n === '/') { block = false; k++; } continue; }
        if (q) { if (c === '\\') { k++; continue; } if (c === q) q = null; continue; }
        if (c === '/' && n === '/') { line = true; k++; continue; }
        if (c === '/' && n === '*') { block = true; k++; continue; }
        if (c === '"' || c === "'" || c === '`') { q = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(start, k + 1); }
    }
    throw new Error('unbalanced braces for ' + name);
}

function extractVar(src, name) {
    const i = src.indexOf('var ' + name + ' =');
    if (i < 0) throw new Error('no such var: ' + name);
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

const POOL_SRC = extractVar(SRC, 'OCR');
const PARSE_SRC = extractFn(SRC, 'parseBlocks');
// planScale 依赖档位上限函数，一起抽进来（保持「测的就是发出去的那份代码」）
const TIER_SRC = ['ocrCeilFor', 'ocrTierFor', 'readLearnedTier', 'saveLearnedTier']
    .map(n => extractFn(SRC, n)).join('\n');
const PLAN_SRC = extractFn(SRC, 'planScale');
console.log('抽取 OCR 对象', POOL_SRC.length, '字符 / parseBlocks', PARSE_SRC.length, '字符\n');

/* ---------- 断言 ---------- */
let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  OK   ' + name); }
    else { fail++; console.log('  FAIL ' + name + (detail ? '   ← ' + detail : '')); }
}

/* ---------- mock 环境 ---------- */
const LINES_FOR = (tag) => ({
    data: {
        blocks: [{
            paragraphs: [{
                lines: [
                    {
                        text: 'line ' + tag, bbox: { x0: 10, y0: 20, x1: 110, y1: 40 },
                        words: [
                            { text: 'line', confidence: 90, bbox: { x0: 10, y0: 20, x1: 50, y1: 40 } },
                            { text: tag, confidence: 80, bbox: { x0: 60, y0: 20, x1: 110, y1: 40 } }
                        ]
                    },
                    {
                        text: 'second', bbox: { x0: 10, y0: 60, x1: 90, y1: 80 },
                        words: [
                            { text: 'second', confidence: 70, bbox: { x0: 10, y0: 60, x1: 90, y1: 80 } }
                        ]
                    }
                ]
            }]
        }]
    }
});

function buildEnv(opt) {
    opt = opt || {};
    const rec = { workers: [], maxConc: 0, maxTotal: 0, serialViolation: false, created: 0 };
    const win = {
        Tesseract: null,
        createCount: 0
    };
    win.Tesseract = {
        createWorker(lang, oem, o) {
            const id = win.createCount++;
            rec.created++;
            rec.workers.push({ id, killed: false, running: 0 });
            return Promise.resolve({
                id,
                recognize(blob, ro, out) {
                    const w = rec.workers[id];
                    w.running++;
                    rec.maxConc = Math.max(rec.maxConc, w.running);
                    const total = rec.workers.reduce((a, x) => a + x.running, 0);
                    rec.maxTotal = Math.max(rec.maxTotal, total);
                    if (w.running > 1) rec.serialViolation = true;
                    rec.lastOpts = [lang, oem, o, ro, out];
                    return new Promise((res, rej) => {
                        setTimeout(() => {
                            // 模拟 tesseract.js 7 的真实行为：terminate() 是硬杀线程，
                            // 线程一死，在途 recognize 的回调**永远不会触发**。
                            if (opt.deadOnKill && rec.workers[id].killed) return;
                            w.running--;
                            if (opt.failOn && opt.failOn.indexOf(blob.tag) >= 0) {
                                rej(new Error('mock 识别失败: ' + blob.tag));
                            } else {
                                res(LINES_FOR(blob.tag));
                            }
                        }, opt.delay == null ? 15 : opt.delay);
                    });
                },
                terminate() { rec.workers[id].killed = true; return Promise.resolve(); }
            });
        }
    };

    const prelude = [
        "var OCR_JS = 'js', OCR_WORKER = 'w', OCR_CORE = 'c', OCR_LANGPATH = 'lp';",
        "var OCR_LANG = 'eng', OCR_MAX_WORKERS = " + (opt.maxWorkers == null ? 2 : opt.maxWorkers) + ";",
        "var OCR_WORKERS = " + (opt.workers == null ? 2 : opt.workers) + ";",
        // 动态加档的档位常量：默认给一组「会让判断成立」的值，
        // 单个用例用 opt 覆盖，这样每条否决分支都能被独立钉住。
        "var OCR_AUTO_SCALE = " + (opt.autoScale == null ? 'true' : opt.autoScale) + ";",
        "var OCR_SCALE_CAP = " + (opt.cap == null ? 6 : opt.cap) + ";",
        "var OCR_UTIL_ESC = " + (opt.esc == null ? 0.85 : opt.esc) + ";",
        "var OCR_QUEUE_ESC = " + (opt.qesc == null ? 2 : opt.qesc) + ";",
        "var OCR_PAYBACK = " + (opt.payback == null ? 1.5 : opt.payback) + ";",
        "var OCR_SCALE_EFF = " + (opt.eff == null ? 0.7 : opt.eff) + ";",
        "var OCR_CORES = " + (opt.cores == null ? 8 : opt.cores) + ";",
        "var OCR_JS_SRI = 'sha384-mock';",
        "var loadScriptCalls = [];",
        "var loadScript = function (src, sri) { loadScriptCalls.push([src, sri]); return Promise.resolve(src); };",
        "var window = __WIN__;"
    ].join('\n');

    const api = new Function('__WIN__', '__SES__',
        prelude + '\nvar sessionStorage = __SES__;\n' + PARSE_SRC + '\n' + TIER_SRC + '\n' + PLAN_SRC +
        '\n' + POOL_SRC +
        '\nreturn { OCR: OCR, parseBlocks: parseBlocks, planScale: planScale,' +
        ' ocrCeilFor: ocrCeilFor, ocrTierFor: ocrTierFor,' +
        ' readLearnedTier: readLearnedTier, saveLearnedTier: saveLearnedTier,' +
        ' loadScriptCalls: loadScriptCalls };')(win, opt.ses || {
        _d: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
        setItem(k, v) { this._d[k] = String(v); }
    });

    return { api, rec, win };
}

/* ============ T1 parseBlocks：树 → 扁平行，conf 取词均值 ============ */
console.log('T1 parseBlocks 结构转换');
{
    const e = buildEnv();
    const out = e.api.parseBlocks(LINES_FOR('x'));
    check('展平出 2 行', out.length === 2, String(out.length));
    check('行 conf = 词 conf 均值 (90+80)/2 = 85', out[0].conf === 85, String(out[0].conf));
    check('行 bbox 映射正确', out[0].x0 === 10 && out[0].y1 === 40);
    check('词字段齐全', out[0].words.length === 2 && out[0].words[1].text === 'x');
    check('空结果不炸', e.api.parseBlocks(null).length === 0 && e.api.parseBlocks({}).length === 0);
}

/* ============ T2 ensure：建池 + 幂等 ============ */
console.log('T2 ensure() 建池与幂等');
(async () => {
    {
        const e = buildEnv();
        await e.api.OCR.ensure();
        check('池里 2 个 worker', e.api.OCR.count() === 2, String(e.api.OCR.count()));
        check('loads/tails 与池等长',
            e.api.OCR.loads.length === 2 && e.api.OCR.tails.length === 2);
        await e.api.OCR.ensure();
        check('二次 ensure 不重复创建', e.rec.created === 2, String(e.rec.created));
        await e.api.OCR.submit({ tag: 'opt' });
        check('识别参数原样透传（eng / blocks:true）',
            e.rec.lastOpts && e.rec.lastOpts[0] === 'eng' && e.rec.lastOpts[4].blocks === true,
            JSON.stringify(e.rec.lastOpts && [e.rec.lastOpts[0], e.rec.lastOpts[2]]));
        check('加载 OCR 主脚本时带上 SRI（完整性校验）',
            e.api.loadScriptCalls.length === 1 &&
            e.api.loadScriptCalls[0][1] === 'sha384-mock',
            JSON.stringify(e.api.loadScriptCalls));
    }

    /* ============ T3 并发：worker 间并行、worker 内串行 ============ */
    console.log('T3 并发调度');
    {
        const e = buildEnv({ delay: 25 });
        await e.api.OCR.ensure();
        const jobs = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'].map(t => ({ tag: t }));
        const t0 = Date.now();
        const rs = await Promise.all(jobs.map(b => e.api.OCR.submit(b)));
        const dt = Date.now() - t0;

        check('6 页全部返回', rs.length === 6 && rs.every(r => r && r.length === 2));
        check('结果按页归位（第 n 个返回的是第 n 页）',
            rs[0][0].words[1].text === 'p0' && rs[5][0].words[1].text === 'p5',
            rs[0][0].words[1].text + ' / ' + rs[5][0].words[1].text);
        check('同一 worker 内从不并发（runsInParallel → 无违规）',
            !e.rec.serialViolation);
        check('两个 worker 确实同时开工（峰值并发 = 2）',
            e.rec.maxTotal === 2, String(e.rec.maxTotal));
        check('单 worker 内峰值并发 = 1', e.rec.maxConc === 1, String(e.rec.maxConc));
        check('总耗时接近串行的一半（' + dt + 'ms < 6×25ms=150ms）', dt < 130, dt + 'ms');
        check('结束后 loads 归零', e.api.OCR.loads.every(v => v === 0), JSON.stringify(e.api.OCR.loads));
    }

    /* ============ T4 故障隔离：单页失败不卡队 ============ */
    console.log('T4 单页失败隔离');
    {
        const e = buildEnv({ delay: 15, failOn: ['p1', 'p3'] });
        await e.api.OCR.ensure();
        const jobs = ['p0', 'p1', 'p2', 'p3', 'p4'].map(t => e.api.OCR.submit({ tag: t }));
        const settled = await Promise.all(jobs.map(p => p.then(v => ({ ok: true, v }), x => ({ ok: false, e: x }))));
        check('失败页如实 reject', !settled[1].ok && !settled[3].ok);
        check('相邻页照常成功', settled[0].ok && settled[2].ok && settled[4].ok);
        check('队列未被打断（末页仍拿到结果）',
            settled[4].v[0].words[1].text === 'p4');
        check('失败后 loads 也归零', e.api.OCR.loads.every(v => v === 0), JSON.stringify(e.api.OCR.loads));
    }

    /* ============ T5 单 worker 配置（低核设备） ============ */
    console.log('T5 workers=1（CPU 核数少时）');
    {
        const e = buildEnv({ workers: 1, delay: 10 });
        await e.api.OCR.ensure();
        check('池里只有 1 个 worker', e.api.OCR.count() === 1);
        const rs = await Promise.all(['a', 'b', 'c'].map(t => e.api.OCR.submit({ tag: t })));
        check('3 页串行完成且顺序正确',
            rs[0][0].words[1].text === 'a' && rs[2][0].words[1].text === 'c');
        check('峰值并发仍是 1（不额外并行）', e.rec.maxTotal === 1, String(e.rec.maxTotal));
    }

    /* ============ T6 stop() 全部终止 ============ */
    console.log('T6 stop() 终止全部 worker');
    {
        const e = buildEnv();
        await e.api.OCR.ensure();
        await e.api.OCR.stop();
        check('池已清空', e.api.OCR.count() === 0 && e.api.OCR.tails.length === 0);
        check('每个 worker 都被 terminate', e.rec.workers.length === 2 && e.rec.workers.every(w => w.killed));
        let rejected = false;
        await e.api.OCR.submit({ tag: 'z' }).then(() => {}, () => { rejected = true; });
        check('停止后 submit 直接拒绝（不会静默挂起）', rejected);
    }

    /* ============ T7 最闲优先 ============ */
    console.log('T7 调度策略：挑在途任务最少的 worker');
    {
        const e = buildEnv({ delay: 30 });
        await e.api.OCR.ensure();
        const a = e.api.OCR.submit({ tag: 'a' });
        const b = e.api.OCR.submit({ tag: 'b' });
        const c = e.api.OCR.submit({ tag: 'c' });
        check('3 个在途任务均匀摊在 2 个 worker 上（2 / 1）',
            JSON.stringify(e.api.OCR.loads) === '[2,1]' || JSON.stringify(e.api.OCR.loads) === '[1,2]',
            JSON.stringify(e.api.OCR.loads));
        await Promise.all([a, b, c]);
        check('全部完成后归零', e.api.OCR.loads.every(v => v === 0));
    }

    /* ============ T8 取消时释放所有在途 await（v11.2.0 真机 bug 的回归） ============ */
    console.log('T8 stop() 释放被硬杀 worker 留下的永久挂起');
    {
        const e = buildEnv({ delay: 4000, deadOnKill: true, workers: 2 });
        await e.api.OCR.ensure();
        const p1 = e.api.OCR.submit({ tag: 'a' });
        const p2 = e.api.OCR.submit({ tag: 'b' });
        const p3 = e.api.OCR.submit({ tag: 'c' });   // 排在队列里，还没轮到
        const t = Date.now();
        await e.api.OCR.stop();
        const watch = Promise.all([p1, p2, p3].map(p =>
            p.then(() => 'ok', (x) => 'err:' + (x && x.message))));
        // 500ms 封顶：没有闸门时这几条会永远挂着，用例必须判失败而不是把整套测试拖住
        const st = await Promise.race([watch,
            new Promise(res => setTimeout(() => res('HUNG'), 500))]);
        const dt = Date.now() - t;
        check('三条在途投递全部落定（没有一条永远挂着）',
            st !== 'HUNG' && st.every(s => s.indexOf('err:') === 0), JSON.stringify(st));
        check('落定原因是「已停止」而不是超时',
            st !== 'HUNG' && st.every(s => s === 'err:已停止'), JSON.stringify(st));
        check('毫秒级释放（' + dt + 'ms ≪ 4000ms 的单页耗时）', st !== 'HUNG' && dt < 300, dt + 'ms');
        check('释放后不留尾巴（stoppers 清空）', e.api.OCR.stoppers.length === 0,
            String(e.api.OCR.stoppers.length));
    }
    {
        const e = buildEnv({ delay: 10, workers: 2 });
        await e.api.OCR.ensure();
        await Promise.all(['a', 'b', 'c', 'd'].map(t => e.api.OCR.submit({ tag: t })));
        check('正常完成时闸门自动摘除（不漏回调）', e.api.OCR.stoppers.length === 0,
            String(e.api.OCR.stoppers.length));
        check('忙时记账与池等长', e.api.OCR.busy.length === 2 &&
            e.api.OCR.busy.every(v => v >= 0));
        check('Σ忙时 > 0（利用率有数据来源）',
            e.api.OCR.busy.reduce((a, b) => a + b, 0) > 0, JSON.stringify(e.api.OCR.busy));
        const u = e.api.OCR.stats(4);
        check('stats() 给出 W/u/pageMs', u.W === 2 && u.u >= 0 && u.u <= 1 && u.pageMs > 0,
            JSON.stringify(u));
    }

    /* ============ T9 grow() 中途加档 ============ */
    console.log('T9 grow() 动态加档');
    {
        const e = buildEnv({ delay: 20, workers: 2 });
        await e.api.OCR.ensure();
        const early = e.api.OCR.submit({ tag: 'a' });
        const added = await e.api.OCR.grow(2);
        check('加到 4 个识别器', added === 2 && e.api.OCR.count() === 4, String(e.api.OCR.count()));
        check('busy/loads/tails 跟着池一起长',
            e.api.OCR.loads.length === 4 && e.api.OCR.busy.length === 4 && e.api.OCR.tails.length === 4);
        const rs = await Promise.all([early].concat(['b', 'c', 'd', 'e'].map(t => e.api.OCR.submit({ tag: t }))));
        check('加档前后投递都拿到结果', rs.every(r => r && r.length === 2));
        check('原有 worker 上没有并发的老尾巴被打破', !e.rec.serialViolation);
        let n = 0;
        await e.api.OCR.stop();
        n = await e.api.OCR.grow(2);
        check('空池时不凭空加档（等 ensure 再说）', n === 0 && e.api.OCR.count() === 0);
    }

    /* ============ T10 planScale() 推演表（钉住每一条加减分支） ============ */
    console.log('T10 planScale() 只在该加档的时候加档');
    {
        const P8 = buildEnv({ cores: 8 }).api.planScale;     // 平板档：初值 2、留两核
        const P32 = buildEnv({ cores: 32 }).api.planScale;   // 高核桌面：初值 4、可到 6
        const P4 = buildEnv({ cores: 4 }).api.planScale;
        const Poff = buildEnv({ cores: 8, autoScale: false }).api.planScale;
        // 平板那种：识别全程排满、单页 900ms、还剩 80 页、建池 2.4s ⇒ 值得 +1
        check('平板型（u=0.95 / 2 个 / 8 核）加 1 个', P8(0.95, 2, 900, 80, 2400, 0) === 1,
            String(P8(0.95, 2, 900, 80, 2400, 0)));
        // 电脑那种：合成才是瓶颈（利用率上不去）⇒ 一个都不加
        check('利用率低（合成喂不上来）不加档', P8(0.40, 2, 900, 80, 500, 0) === 0,
            String(P8(0.40, 2, 900, 80, 500, 0)));
        check('高核桌面可以从 4 加到 6', P32(0.95, 4, 400, 90, 500, 0) === 2,
            String(P32(0.95, 4, 400, 90, 500, 0)));
        check('高核桌面到 6 就停（实测 8 个无增益）', P32(0.99, 6, 900, 90, 500, 0) === 0);
        check('已经到本机上限不再加', P8(0.99, 4, 900, 90, 500, 0) === 0);
        check('有识别失败就不加（低内存设备被杀 worker 的信号）',
            P8(0.95, 2, 900, 80, 500, 1) === 0);
        check('剩的页数太少不值得动', P8(0.99, 2, 900, 3, 500, 0) === 0);
        check('赚不回建池时间就不动（首次下载 60s）', P8(0.99, 2, 300, 20, 60000, 0) === 0);
        check('关开关后一律不加', Poff(0.99, 2, 900, 90, 500, 0) === 0);
        check('低核设备留两核给主线程（4 核最多到 2）', P4(0.99, 1, 900, 90, 500, 0) === 1,
            String(P4(0.99, 1, 900, 90, 500, 0)));
        check('单页耗时为 0（还没观测到）不加档', P8(0.99, 2, 0, 90, 500, 0) === 0);
    }

    /* ============ T11 合成只有一条路：画完就地等编码 ============ */
    console.log('T11 合成路径唯一（画布环按实测删除）');
    {
        check('画布环那套机器已经删净（实测不省时间，不许悄悄加回来）',
            !/acquireCanvas|ringDepth|ENC_TAIL|ENC_CVS|ENCODE_AHEAD/.test(SRC));
        const CC = extractFn(SRC, 'compositeCard');
        check('toBlob 是就地 await 的（单画布必须如此：编码读的就是这块画布的像素）',
            /await new Promise/.test(CC) && /\.toBlob\(/.test(CC));
        check('编好才 return，blob 直接交给调用方（不再有两段收口的承诺链）',
            /return \{ blob: blob,/.test(CC) && !/blobP/.test(CC));
        check('页面尺寸以 JPEG 实际读出的为准', /w: sz\.w, h: sz\.h/.test(CC));
        check('三段计时都在（等图 / 画 / 编码）—— 这是几轮定位瓶颈的依据，别删',
            /TM\.img \+=/.test(CC) && /TM\.draw \+=/.test(CC) && /TM\.enc \+=/.test(CC));
    }

    /* ============ T12 本机档位记忆：同一台设备不必每次从 2 个重新试探 ============ */
    console.log('T12 起步档位 = 核数定档 与 本机实测 里较大的那个');
    {
        const T = buildEnv({ cores: 8 }).api;
        check('没记过 ⇒ 就按核数定档（8 核 → 2 个）', T.ocrTierFor(8, 0) === 2, String(T.ocrTierFor(8, 0)));
        check('本机上次吃到 4 个 ⇒ 下次从 4 起步（平板省掉前 18 页的低估）',
            T.ocrTierFor(8, 4) === 4, String(T.ocrTierFor(8, 4)));
        check('记忆被本机上限夹住（8 核最多 4，不会把别机的 6 搬过来）',
            T.ocrTierFor(8, 6) === 4, String(T.ocrTierFor(8, 6)));
        check('只做上调、不做下调（记了 1 也不会低于核数定档的 2）',
            T.ocrTierFor(8, 1) === 2, String(T.ocrTierFor(8, 1)));
        check('4 核设备：定档 1、上限 2 ⇒ 记忆最高到 2', T.ocrTierFor(4, 9) === 2);
        check('12 核以上：定档 4、上限 6 ⇒ 可以记住 6', T.ocrTierFor(32, 6) === 6);
        check('planScale 的上限与 ocrCeilFor 同一处定义（8 核到 4 就停）',
            T.ocrCeilFor(8, 2) === 4 && T.ocrCeilFor(32, 4) === 6 && T.ocrCeilFor(4, 1) === 2);

        const st = buildEnv({ cores: 8 }).api;
        st.saveLearnedTier(8, 4);
        check('记下来就读得回来（键里带核数，换设备不串味）', st.readLearnedTier(8) === 4,
            String(st.readLearnedTier(8)));
        check('别的核数读不到（不会把平板的档位用在电脑上）', st.readLearnedTier(32) === 0);
        check('存 0 等于没存（不写入垃圾值，也不会覆盖已有记录）',
            buildEnv({ cores: 8 }).api.readLearnedTier(8) === 0 && (st.saveLearnedTier(8, 0), st.readLearnedTier(8) === 4));

        const broken = buildEnv({ cores: 8, ses: {
            getItem() { throw new Error('隐私模式'); }, setItem() { throw new Error('隐私模式'); } } }).api;
        let threw = false;
        try { broken.saveLearnedTier(8, 3); broken.readLearnedTier(8); }
        catch (e) { threw = true; }
        check('sessionStorage 不可用时静默退回（隐私模式不该把导出搞挂）',
            threw === false && broken.readLearnedTier(8) === 0);
    }

    /* ============ T13 画布必须全程复用一块（GC 是实测拖慢项） ============ */
    console.log('T13 合成画布的复用与释放');
    {
        let made = 0;
        const doc = { createElement: () => ({ tag: 'canvas', id: ++made, width: 0, height: 0 }) };
        const api = new Function('document',
            'var COMPOSE_CV = null;\n' + extractFn(SRC, 'composeCanvas') + '\n' +
            extractFn(SRC, 'releaseCanvas') +
            '\nreturn { get: composeCanvas, free: releaseCanvas };')(doc);
        api.count = () => made;                 // 造了几块画布，看外层 mock 的计数

        const a = api.get(2200, 1652), b = api.get(2200, 1652), c = api.get(1600, 1200);
        check('同尺寸连续取的是同一块（94 页只造 1 块）', a === b && api.count() === 1, '造了 ' + api.count());
        check('尺寸变了就地改，不新建', a === c && c.width === 1600 && c.height === 1200);
        check('改尺寸只在数值不同才做（避免每次都清空画布）',
            (function () { const w = c.width; api.get(1600, 1200); return c.width === w; })());
        api.free();
        check('收尾把画布释放掉（宽高清零、引用置空）',
            a.width === 0 && a.height === 0 && api.get(2200, 1652).id !== a.id);
    }

    /* ============ T14 每页记录的变量作用域 + 失败归口的自洽 ============ */
    console.log('T14 闭包作用域与归口表');
    {
        check('循环里每页记录用 let（var 是函数作用域，曾被异步闭包坑到少页）',
            /let rec = null;/.test(SRC) && !/var rec = null;/.test(SRC));
        // failTally 用到的每个归口名必须在 resetFail 的计数表里，否则那一栏会显示 undefined。
        // 合成改成同步一路之后，站点名只剩字面量这一种来路，检查可以做得更严。
        const direct = [...SRC.matchAll(/failTally\('([a-zA-Z]+)'/g)].map(m => m[1]);
        const rf = extractFn(SRC, 'resetFail') + extractFn(SRC, 'failSummary');
        const uniq = [...new Set(direct)];
        const missing = uniq.filter(s => rf.indexOf(s + ':') < 0 || rf.indexOf('FAIL.' + s) < 0);
        check('归口名全部有定义（' + uniq.join('/') + '）',
            uniq.length >= 4 && missing.length === 0, '缺: ' + missing.join(','));
        check('黑桶已经不需要了（失败都同步可见，不存在「未归口」）',
            !/bare/.test(rf) && /compose: 0/.test(rf));
    }

    /* ============ T15 队列深度这一路信号（真机平板的实测数字） ============ */
    console.log('T15 加档信号之二：队列深度');
    {
        const P8 = buildEnv({ cores: 8 }).api.planScale;
        // 平板真实情形：早期利用率被建池/首图压低（0.55），但每格后面都压着好几页
        check('利用率不够但队列积压 ⇒ 照样加档', P8(0.55, 2, 1040, 88, 2900, 0, 9) === 1,
            String(P8(0.55, 2, 1040, 88, 2900, 0, 9)));
        check('同样数字、队列很浅 ⇒ 不加（那时是主线程喂不上来）',
            P8(0.55, 2, 1040, 88, 2900, 0, 2) === 0,
            String(P8(0.55, 2, 1040, 88, 2900, 0, 2)));
        check('队列信号也逃不过「有识别失败就停手」', P8(0.55, 2, 1040, 88, 2900, 1, 12) === 0);
        check('队列信号也逃不过「剩太少不值得动」', P8(0.55, 2, 1040, 3, 2900, 0, 12) === 0);
        check('不传队列（旧 6 参数调用）时退回只看利用率', P8(0.95, 2, 900, 80, 2400, 0) === 1);
        // queued() 就是 loads 求和，不该另有一套计数
        const e = buildEnv({ delay: 40, workers: 2 });
        await e.api.OCR.ensure();
        const ps = ['a', 'b', 'c', 'd', 'e'].map(t => e.api.OCR.submit({ tag: t }));
        check('queued() = 在途页数（≤ 池数 × 2 且随完成下降）',
            e.api.OCR.queued() >= 2 && e.api.OCR.queued() <= 10, String(e.api.OCR.queued()));
        await Promise.all(ps);
        check('全部完成后 queued() 归零', e.api.OCR.queued() === 0, String(e.api.OCR.queued()));
        check('stats() 把 queued 一并交出去（加档判断用得上）',
            typeof e.api.OCR.stats(5).queued === 'number');
    }

    console.log('\n============================');
    console.log('  ' + pass + ' / ' + (pass + fail) + ' 通过' + (fail ? '   ✗ ' + fail + ' 失败' : ''));
    console.log('============================');
    process.exit(fail ? 1 : 0);
})();
