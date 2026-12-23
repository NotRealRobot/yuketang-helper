/* gen-panel-preview.js —— 生成 docs/面板预览.html
 *
 * 预览页的 CSS 不是手抄的，而是从「雨课堂助手.user.js」里把 PANEL_CSS 原样抽出来，
 * 只做两处改写（否则预览和实物会两条腿走路）：
 *   · #ykt-pf-panel  → .ykt-pf-panel      （一张页里要摆好几份，不能重 id）
 *   · @media (prefers-color-scheme:dark)  → .y-theme-dark （预览要并排看深浅色）
 * 运行： node gen-panel-preview.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, '雨课堂助手.user.js'), 'utf8');
const OUT = path.join(ROOT, 'docs', '面板预览.html');
const VERSION = (SRC.match(/^\/\/\s*@version\s+(\S+)/m) || [])[1] || '?';

/* ---------- 抽取 PANEL_CSS（反引号模板串） ---------- */
function extractTemplateVar(src, name) {
    const i = src.indexOf('var ' + name + ' = `');
    if (i < 0) throw new Error('未找到模板串变量: ' + name);
    const a = src.indexOf('`', i) + 1;
    const b = src.indexOf('`', a);
    if (b < 0) throw new Error('模板串未闭合: ' + name);
    return src.slice(a, b);
}
function extractObjVar(src, name) {
    const i = src.indexOf('var ' + name + ' = {');
    if (i < 0) throw new Error('未找到对象变量: ' + name);
    let depth = 0, j = src.indexOf('{', i), inStr = false, q = '';
    for (let k = j; k < src.length; k++) {
        const c = src[k];
        if (inStr) { if (c === '\\') { k++; continue; } if (c === q) inStr = false; continue; }
        if (c === '"' || c === "'") { inStr = true; q = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return src.slice(j, k + 1); }
    }
    throw new Error('对象未闭合: ' + name);
}

const RAW_CSS = extractTemplateVar(SRC, 'PANEL_CSS');
const ICONS = new Function('return ' + extractObjVar(SRC, 'ICONS') + ';')();
console.log('抽取 PANEL_CSS', RAW_CSS.length, '字符 / 图标', Object.keys(ICONS).length, '个');

/* ---------- 把媒体查询里的暗色变量改成类选择器 ---------- */
const DARK_HEAD = '@media (prefers-color-scheme:dark){';
const di = RAW_CSS.indexOf(DARK_HEAD);
if (di < 0) throw new Error('没找到暗色媒体查询');
const inner = RAW_CSS.indexOf('{', RAW_CSS.indexOf('#ykt-pf-panel', di));
let depth = 0, dkEnd = -1;
for (let k = inner; k < RAW_CSS.length; k++) {
    if (RAW_CSS[k] === '{') depth++;
    else if (RAW_CSS[k] === '}') { depth--; if (depth === 0) { dkEnd = k; break; } }
}
const DARK_BODY = RAW_CSS.slice(inner + 1, dkEnd);
/* dkEnd 是内层 } —— 还要把外层那个 } 一并跳过，否则会多留一个大括号 */
let restFrom = dkEnd + 1;
while (restFrom < RAW_CSS.length && RAW_CSS[restFrom] !== '}') restFrom++;
restFrom++;
const CSS_FINAL = (
    RAW_CSS.slice(0, di) +
    '#ykt-pf-panel.y-theme-dark{' + DARK_BODY + '}' +
    RAW_CSS.slice(restFrom)
).replace(/#ykt-pf-panel/g, '.ykt-pf-panel');
{
    let ob = 0, cb = 0;
    for (const c of CSS_FINAL) { if (c === '{') ob++; else if (c === '}') cb++; }
    if (ob !== cb) throw new Error('生成的 CSS 大括号不配平: ' + ob + ' / ' + cb);
    if (/#ykt-pf-panel/.test(CSS_FINAL)) throw new Error('还有没换掉的 id 选择器');
    if (/prefers-color-scheme/.test(CSS_FINAL)) throw new Error('暗色媒体查询没被换掉');
}

/* ---------- 面板骨架（与 buildPanel 的 DOM 结构一致） ---------- */
const svg = (name, size) =>
    '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
    '" aria-hidden="true"><path fill="currentColor" d="' + ICONS[name] + '"/></svg>';

function panel(o) {
    o = o || {};
    const busy = !!o.busy;
    const collapsed = !!o.collapsed;
    const seg = (cap, opts, cur) =>
        '<div class="y-cap">' + cap + '</div><div class="y-seg">' +
        opts.map(([label, val, on]) =>
            '<button aria-pressed="' + (val === cur ? 'true' : 'false') + '">' +
            svg('check', 16) + '<span>' + label + '</span></button>').join('') +
        '</div>';

    return '<div class="ykt-pf-panel' + (o.dark ? ' y-theme-dark' : '') + '">' +
        '<div class="y-hd">' +
            '<span class="y-grip">' + svg('drag', 18) + '</span>' +
            '<div class="y-hd-tx"><div class="y-hd-t">雨课堂助手</div>' +
            '<div class="y-hd-s">v' + VERSION + ' · 桌面版 + 课件导出</div></div>' +
            '<button class="y-ib" title="' + (collapsed ? '展开' : '收起') + '">' +
                svg(collapsed ? 'chevDown' : 'chevUp', 20) + '</button>' +
        '</div>' +
        '<div class="y-body" style="display:' + (collapsed ? 'none' : 'block') + '">' +
            '<button class="y-fill" data-mode="' + (busy ? 'busy' : 'idle') + '">' +
                svg(busy ? 'stop' : 'download', 18) +
                '<span>' + (busy ? '取消生成' : '生成 PDF') + '</span></button>' +
            '<div class="y-status">' + (o.status || '已就绪：共 120 张幻灯片。点「生成 PDF」即可，生成期间请勿切走本页。文字层默认开启，可搜索。') + '</div>' +
            '<div class="y-prog" data-on="' + (busy ? '1' : '0') + '"><i style="width:' + (busy ? '46%' : '0') + '"></i></div>' +
            seg('页面尺寸', [['贴合幻灯片', 'slide'], ['A4 横向', 'a4']], 'slide') +
            seg('清晰度', [['标准', 0], ['高清', 1]], 1) +
            seg('文字层', [['关闭', 'off'], ['仅正文', 'body'], ['全部', 'all']], 'body') +
            '<div class="y-tip">文字层是按课件逐词叠加的隐形文字（英 / 简中）：页面外观不变，PDF 可搜索、可复制。首次使用需联网下载约 3.7 MB 识别模型。</div>' +
            '<button class="y-text"><span>导出诊断信息</span></button>' +
        '</div>' +
    '</div>';
}

/* ---------- 页面 ---------- */
const stage = (title, note, html, darkStage) =>
    '<section class="pv' + (darkStage ? ' pv-dark' : '') + '">' +
    '<h2>' + title + '</h2><p>' + note + '</p>' +
    '<div class="pv-stage">' + html + '</div></section>';

const HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>雨课堂助手 · 控制面板预览（Material Design 3）</title>
<style>
/* 预览页自身刻意不跟随系统深浅色 —— 否则截图/浏览时背景会抢先变色，看不清面板本身的配色。
   深浅两套面板都用类名显式指定，结果是确定的。 */
*{box-sizing:border-box;}
body{margin:0;padding:26px 20px 56px;background:#EFEDF1;color:#1D1B20;
  font-family:Roboto,"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,-apple-system,sans-serif;}
h1{margin:0 0 8px;font-size:20px;font-weight:500;letter-spacing:.2px;}
h2{margin:0 0 4px;font-size:14px;font-weight:500;color:#49454F;letter-spacing:.3px;}
.lead{margin:0 0 24px;font-size:13px;color:#49454F;line-height:1.75;max-width:820px;}
code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#E3DFE6;
  padding:1px 5px;border-radius:5px;}
.pv{margin:0 0 24px;}
.pv>p{margin:0 0 12px;font-size:12px;color:#6b6570;line-height:1.6;max-width:820px;}
.pv-stage{display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start;
  padding:22px;border-radius:20px;background:#E4E1E9;}
.pv-dark .pv-stage{background:#121014;}
.pv-dark h2{color:#CAC4D0;}
.pv-dark>p{color:#938F99;}
/* 预览专用：真实面板是 fixed 定位，这里让它随文档流排布 */
.ykt-pf-panel{position:relative !important;left:auto !important;right:auto !important;
  top:auto !important;bottom:auto !important;max-width:none !important;}
${CSS_FINAL}
</style></head><body>
<h1>雨课堂助手 · 控制面板预览</h1>
<p class="lead">本页 CSS 直接抽自 <code>雨课堂助手.user.js</code> 里的 <code>PANEL_CSS</code>，
只把 <code>#ykt-pf-panel</code> 换成类选择器、把暗色媒体查询换成 <code>.y-theme-dark</code>，好把深浅两套并排看。
真实面板固定在页面右下角、可拖动、跟随系统深浅色自动切换。下面每块灰色区域代表打印页的背景。</p>

${stage('① 默认（浅色）', '打开面板时的样子。主操作是 MD3 填充按钮，分组用分段按钮组：选中项填色并带对勾。',
    panel({ status: '已就绪：共 120 张幻灯片。点「生成 PDF」即可，生成期间请勿切走本页。文字层默认开启，可搜索。' }))}

${stage('② 默认（深色）', '同一个面板在系统深色模式下的样子 —— 配色整组切到 MD3 深色角色，无需任何设置。',
    panel({ dark: true, status: '已就绪：共 120 张幻灯片。点「生成 PDF」即可，生成期间请勿切走本页。文字层默认开启，可搜索。' }), true)}

${stage('③ 导出进行中（浅色）', '进度条取「合成 + 识别」的总进度；主按钮转为 tonal 样式，语义变成「取消生成」。',
    panel({ busy: true, status: '合成第 47/120 页 · 已识别 41/120 · 请保持本页在前台（可再点按钮取消）' }))}

${stage('④ 导出进行中（深色）', '同样的进行中状态。',
    panel({ dark: true, busy: true, status: '合成第 47/120 页 · 已识别 41/120 · 请保持本页在前台（可再点按钮取消）' }), true)}

${stage('⑤ 折叠态', '只留标题栏，方便在小屏上让出地方；折叠状态会在面板被站点重建时保留。',
    panel({ collapsed: true }))}

${stage('⑥ 完成', '成功文案不再用 emoji；耗时按「分 秒」显示。',
    panel({ status: '已生成 120 页 PDF（37.2 MB），开始下载：课件.pdf。 文字层：保留 2418/5620 行，覆盖 118/120 页。 耗时 2 分 14 秒。' }))}

</body></html>`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, HTML, 'utf8');
console.log('已写出', OUT, fs.statSync(OUT).size, '字节');
