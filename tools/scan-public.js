/* ==========================================================================
   scan-public.js · 发布前扫描（公开仓标准）

   规则全部从 scan-rules.json 读，本文件里不写任何正则 —— 改规则不动脚本。
   扫描对象 = git 眼里「会被发布」的那批文件（已跟踪 + 未被忽略的未跟踪），
   所以 .gitignore 写漏了什么、或者哪个敏感文件没被忽略，这里就会露出来。

     cd tools
     node scan-public.js              # 扫全量
     node scan-public.js --selftest   # 阳性对照：证明扫描通道真的能命中

   退出码：0 = 干净，1 = 有命中或有超限文件。
   ========================================================================== */

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const TOOLS = __dirname;
const ROOT = path.join(TOOLS, '..');
const RULES = JSON.parse(fs.readFileSync(path.join(TOOLS, 'scan-rules.json'), 'utf8'));
const SELFTEST = process.argv.indexOf('--selftest') >= 0;

/* ---------------- ① 阳性对照：规则表自己得先能用 ---------------- */
function selftestRules() {
    let bad = 0;
    console.log('=== ① 规则自检（每条规则必须命中自己的探针样本）===');
    for (const r of RULES.rules) {
        let ok = false;
        try {
            ok = new RegExp(r.re, flagsOf(r)).test(r.probe);
        } catch (e) { ok = '正则异常: ' + e.message; }
        if (ok !== true) bad++;
        console.log((ok === true ? '  OK   ' : '  FAIL ') + r.id.padEnd(24) + r.desc);
    }
    return bad;
}

/* ---------------- ② 取「会被发布」的文件清单 ---------------- */
function trackedFiles() {
    try {
        const out = cp.execFileSync('git',
            ['ls-files', '-c', '-o', '--exclude-standard', '-z'],
            { cwd: ROOT }).toString('utf8');
        return out.split('\0').filter(Boolean);
    } catch (e) {
        console.log('（git 不可用，退回目录遍历 + 粗粒度忽略）');
        const skip = ['.git', '.workbuddy', path.join('tools', 'out'), 'archive', 'node_modules'];
        const acc = [];
        (function walk(d, rel) {
            for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
                const rp = rel ? rel + '/' + e.name : e.name;
                if (skip.includes(rp) || /\.tmp\./.test(e.name)) continue;
                if (e.isDirectory()) walk(path.join(d, e.name), rp);
                else acc.push(rp);
            }
        })('', '');
        return acc;
    }
}

function isText(rel, buf) {
    const ext = path.extname(rel);
    if (RULES.text_ext.includes(ext)) return true;
    if (ext && !['', '.1'].includes(ext)) return false;
    const head = buf.subarray(0, 8000);
    for (let i = 0; i < head.length; i++) if (head[i] === 0) return false;
    return true;
}

function mask(s) {
    const t = s.replace(/\s+/g, ' ');
    if (t.length <= 8) return t.replace(/.(?=.{2})/g, '·');
    return t.slice(0, 4) + '·'.repeat(Math.min(12, t.length - 7)) + t.slice(-3);
}

function allowed(rel, ruleId) {
    return RULES.allow.some(a =>
        (a.file.endsWith('/') ? rel.startsWith(a.file) : rel === a.file) &&
        (a.rule === '*' || a.rule === ruleId));
}

/* 一律带 g：文件名与正文两处都要能枚举全部命中 */
function flagsOf(r) {
    const f = (r.flags || 'g').replace(/[^gimsuy]/g, '');
    return f.includes('g') ? f : f + 'g';
}

/* ---------------- ③ 扫描 ---------------- */
function scan(files) {
    const hits = [], oversize = [];
    let bytes = 0, textN = 0, binN = 0;
    let largest = { rel: '', size: -1 };

    for (const rel of files) {
        let st;
        try { st = fs.statSync(path.join(ROOT, rel)); } catch (e) { continue; }
        bytes += st.size;
        if (st.size > largest.size) largest = { rel, size: st.size };
        if (st.size > RULES.max_file_mb * 1048576) {
            oversize.push(rel + '  ' + (st.size / 1048576).toFixed(1) + ' MB > 上限 ' + RULES.max_file_mb + ' MB');
        }

        const buf = fs.readFileSync(path.join(ROOT, rel));
        /* 文件名本身也可能带敏感信息 */
        for (const r of RULES.rules) {
            const re = new RegExp(r.re, flagsOf(r));
            if (re.test(path.basename(rel)) && !allowed(rel, r.id)) {
                hits.push({ rel, line: 0, id: r.id, what: '文件名', val: path.basename(rel) });
            }
        }
        if (!isText(rel, buf)) { binN++; continue; }
        textN++;
        const text = buf.toString('utf8');
        const lines = text.split('\n');
        for (const r of RULES.rules) {
            if (allowed(rel, r.id)) continue;
            const re = new RegExp(r.re, flagsOf(r));
            for (let i = 0; i < lines.length; i++) {
                let m;
                while ((m = re.exec(lines[i])) !== null) {
                    hits.push({ rel, line: i + 1, id: r.id, what: r.desc, val: m[0] });
                    if (m[0].length === 0) re.lastIndex++;
                }
            }
        }
    }
    return { hits, oversize, bytes, textN, binN, largest };
}

/* ---------------- ④ 端到端阳性对照：埋一个脏文件，必须被抓到 ---------------- */
function selftestEndToEnd(files) {
    console.log('\n=== ③ 端到端对照（临时埋一个脏文件，必须命中后自动删除）===');
    const dirty = path.join(ROOT, 'tools', '_scan-selftest-dirty.md');
    const planted = RULES.rules.map(r => r.probe);
    fs.writeFileSync(dirty, '# selftest\n\n' + planted.join('\n') + '\n', 'utf8');
    const res = scan(files.concat(['tools/_scan-selftest-dirty.md']));
    fs.unlinkSync(dirty);
    const got = new Set(res.hits.filter(h => h.rel === 'tools/_scan-selftest-dirty.md').map(h => h.id));
    let bad = 0;
    for (const r of RULES.rules) {
        const ok = got.has(r.id);
        if (!ok) bad++;
        console.log((ok ? '  OK   ' : '  MISS ') + r.id.padEnd(24) +
                    (ok ? '脏文件里的探针样本被扫出' : '探针样本未被扫出 ← 检查 flags/转义'));
    }
    return bad;
}

/* ---------------- 主流程 ---------------- */
let fail = 0;
if (SELFTEST) {
    fail += selftestRules();
    fail += selftestEndToEnd(trackedFiles());
    console.log('\n' + (fail ? '自检失败 ' + fail + ' 项' : '自检通过：规则表与扫描通道都有效'));
    process.exit(fail ? 1 : 0);
}

const files = trackedFiles();
const { hits, oversize, bytes, textN, binN, largest } = scan(files);

console.log('=== 发布集 ===');
console.log('文件 ' + files.length + ' 个 · 合计 ' + (bytes / 1048576).toFixed(1) +
            ' MB · 文本 ' + textN + ' / 二进制 ' + binN +
            ' · 最大 ' + (largest.size / 1024).toFixed(0) + ' KB ' + largest.rel);

if (oversize.length) {
    console.log('\n!! 超过体积上限的文件:');
    oversize.forEach(o => console.log('   ' + o));
    fail += oversize.length;
}

if (hits.length) {
    console.log('\n!! 命中 ' + hits.length + ' 处（' +
                new Set(hits.map(h => h.id)).size + ' 类规则）');
    for (const h of hits) {
        console.log('   ' + h.rel + (h.line ? ':' + h.line : '') +
                    '  [' + h.id + ']  ' + mask(h.val));
    }
    console.log('\n   处理：改到干净，或确认无害后在 scan-rules.json 的 allow 里登记（带 why）。');
    fail += hits.length;
} else {
    console.log('\n干净：0 命中。');
    console.log('（此结论的有效性由 `node scan-public.js --selftest` 保证 —— 它埋一个脏文件验证每条规则都能被扫出。）');
}
process.exit(fail ? 1 : 0);
