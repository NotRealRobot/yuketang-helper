/* test-security.js —— 对「雨课堂助手.user.js」做静态安全校验。
 *
 * 目的：把「人工 grep 一遍」变成可重复执行的断言，避免改代码时漏掉。
 * 覆盖四类：
 *   ① 危险 API —— 动态执行 / HTML 注入 / 越权存储 / 原始网络请求，一律必须为 0
 *   ② 网络出口 —— 脚本里出现的所有 URL 主机必须在白名单内（供应链面越小越好）
 *   ③ 元数据与权限 —— @grant none、@noframes、@run-at、@match 范围、无 @require/@connect
 *   ④ 注入面 —— 唯一的脚本注入点是 PATCH.toString() + JSON.stringify(自写常量)；
 *             唯一的远程脚本加载点带 SRI
 *
 * 运行： node test-security.js          （离线，默认）
 *        node test-security.js --sri    （额外联网核对 SRI 哈希与 CDN 现网字节一致）
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '雨课堂助手.user.js');
const SRC = fs.readFileSync(FILE, 'utf8');

/* ---------- 断言 ---------- */
let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  OK   ' + name); }
    else { fail++; console.log('  FAIL ' + name + (detail ? '   ← ' + detail : '')); }
}

/* ---------- 去掉注释再扫，避免注释里的词造成误报 ---------- */
function stripComments(src) {
    let out = '', i = 0, q = null;
    while (i < src.length) {
        const c = src[i], n = src[i + 1];
        if (q) {
            out += c;
            if (c === '\\') { out += (n === undefined ? '' : n); i += 2; continue; }
            if (c === q) q = null;
            i++; continue;
        }
        if (c === '"' || c === "'" || c === '`') { q = c; out += c; i++; continue; }
        if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
        if (c === '/' && n === '*') {
            i += 2;
            while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
            i += 2; continue;
        }
        out += c; i++;
    }
    return out;
}

const CODE = stripComments(SRC);
console.log('源文件 ' + SRC.length + ' 字符 / 去注释后 ' + CODE.length + ' 字符\n');

/* ============ ① 危险 API ============ */
console.log('① 危险 API 扫描');

const FORBIDDEN = [
    [/eval\s*\(/, 'eval() —— 动态执行字符串'],
    [/new\s+Function\s*\(/, 'new Function() —— 动态执行字符串'],
    [/document\s*\.\s*write\s*\(/, 'document.write —— 可写入任意标记'],
    [/\.innerHTML\b/, 'innerHTML —— 可注入标记'],
    [/\.outerHTML\b/, 'outerHTML'],
    [/insertAdjacentHTML\s*\(/, 'insertAdjacentHTML'],
    [/\bsrcdoc\b/, 'iframe srcdoc'],
    [/@require\b/, '@require —— 第三方脚本会以完整油猴权限运行'],
    [/GM_xmlhttpRequest|GM_download|GM_setValue/, 'GM_* 特权 API'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest —— 绕过页面 CSP/连接限制'],
    [/\bfetch\s*\(/, 'fetch() —— 网络出口应集中在 <script>/tesseract 内部'],
    [/\blocalStorage\b/, 'localStorage —— 持久化存储，退出后仍留存'],
    [/\bindexedDB\b/, 'indexedDB'],
    [/\bWebSocket\b/, 'WebSocket'],
    [/\bsendBeacon\b/, 'navigator.sendBeacon'],
    [/\bdocument\s*\.\s*cookie\b/, 'document.cookie —— 触碰站点凭据'],
    [/\bimportScripts\b/, 'importScripts'],
    [/\bwindow\s*\.\s*open\s*\(/, 'window.open'],
    [/\bpostMessage\b/, 'postMessage —— 跨源消息'],
    [/setAttribute\s*\(\s*['"]on[a-z]+/i, '内联事件属性（onclick= 之类）'],
    [/javascript\s*:/i, 'javascript: URL']
];

FORBIDDEN.forEach(([re, label]) => {
    const m = CODE.match(re);
    check('无 ' + label, !m, m ? ('命中: ' + JSON.stringify(CODE.slice(m.index - 30, m.index + 40))) : '');
});

/* ============ ② 网络出口白名单 ============ */
console.log('\n② 网络出口');

const HOST_ALLOW = {
    'cdn.jsdelivr.net': 'tesseract.js 主脚本 / worker / wasm core',
    'tessdata.projectnaptha.com': '英文语言包（4.0.0_fast）',
    'www.w3.org': 'SVG XML 命名空间，不是网络请求'
};
const hosts = [];
const reUrl = /https?:\/\/([A-Za-z0-9.-]+)/g;
let mu;
while ((mu = reUrl.exec(CODE)) !== null) {
    if (hosts.indexOf(mu[1]) < 0) hosts.push(mu[1]);
}
console.log('   脚本内出现的主机: ' + hosts.join(', '));
hosts.forEach(h => {
    check('主机在允许名单内: ' + h, Object.prototype.hasOwnProperty.call(HOST_ALLOW, h),
        '未授权主机，请确认后加入白名单');
});
check('不存在 http:// 明文出口（除 w3.org 命名空间外）',
    !/http:\/\/(?!www\.w3\.org)/.test(CODE));

/* ============ ③ 元数据与权限 ============ */
console.log('\n③ 元数据与权限');

const meta = (k) => {
    const m = SRC.match(new RegExp('^//\\s*@' + k + '\\s+(.*)$', 'm'));
    return m ? m[1].trim() : null;
};
const metaAll = (k) => {
    const re = new RegExp('^//\\s*@' + k + '\\s+(.*)$', 'gm');
    const out = []; let m;
    while ((m = re.exec(SRC)) !== null) out.push(m[1].trim());
    return out;
};

check('@grant 为 none（不给油猴特权 API）', meta('grant') === 'none', String(meta('grant')));
check('带 @noframes（不在 iframe 里重复运行）', /^\/\/\s*@noframes\b/m.test(SRC));
check('@run-at document-start（桌面版补丁需抢在页面脚本前）',
    meta('run-at') === 'document-start', String(meta('run-at')));
check('无 @connect（油猴不代发跨域请求）', metaAll('connect').length === 0);
check('无 @require（不引入第三方脚本）', metaAll('require').length === 0);
check('@namespace 为 YuKeTang Helper', meta('namespace') === 'YuKeTang Helper', String(meta('namespace')));

const matches = metaAll('match');
console.log('   @match: ' + matches.join('  '));
check('@match 全部限定在 yuketang.cn / ykt.io',
    matches.length > 0 && matches.every(m => /^(\*|https?):\/\/(\*\.)?(yuketang\.cn|ykt\.io)\/\*$/.test(m)),
    matches.join(' '));
check('无 @include（范围可能过宽）', metaAll('include').length === 0);
check('@description 短于 120 字（是简介，不是文档）',
    (meta('description') || '').length <= 120, String((meta('description') || '').length) + ' 字');
check('主体是 IIFE 且 use strict',
    /\(function \(\) \{\s*'use strict';/.test(SRC));
check('@version 与 var VERSION 一致',
    meta('version') === (SRC.match(/var VERSION = '([^']+)'/) || [])[1]);

/* ============ ④ 注入面 ============ */
console.log('\n④ 注入面');

// 唯一的脚本注入点：内联 <script>，内容 = PATCH.toString() + JSON.stringify(patchCfg(...))
// 逐字比对整行（正则转义这行太容易写错，反而会假绿）
const INJ_EXPECT = "sc.textContent = '(' + PATCH.toString() + ')(' + " +
                   "JSON.stringify(patchCfg('page')) + ');';";
const injLine = ((SRC.match(/sc\.textContent = .*/) || [''])[0]).replace(/\s+/g, ' ').trim();
check('内联注入只拼接 PATCH 源码 + 自写常量 JSON', injLine === INJ_EXPECT, injLine);

const cfgCalls = (SRC.match(/patchCfg\([^)]*\)/g) || []).filter(s => s !== 'patchCfg(scope)');
check('patchCfg 调用点只传字面量 page/script（无外部输入进入注入串）',
    cfgCalls.length > 0 && cfgCalls.every(s => /^patchCfg\('(page|script)'\)$/.test(s)),
    cfgCalls.join(' '));

// 远程脚本必须带 SRI
check('loadScript 在传入 integrity 时设置 integrity 与 crossorigin',
    /if \(integrity\) \{\s*s\.integrity = integrity;\s*s\.crossOrigin = 'anonymous';/.test(SRC));
const sri = (SRC.match(/var OCR_JS_SRI = '(sha384-[A-Za-z0-9+/]{64})'/) || [])[1];
check('OCR_JS_SRI 是合法的 sha384 base64', !!sri, String(sri));
check('加载 OCR 主脚本时确实带上了 SRI', /loadScript\(OCR_JS, OCR_JS_SRI\)/.test(SRC));

// 面板里所有文本都走 textContent / value，不拼 HTML
check('el() 用 textContent 而非 innerHTML', /n\.textContent = text;/.test(SRC));

// 下载文件名经过去路径字符
check('下载文件名做了路径/非法字符清洗',
    /replace\(\/\[\\\\\/:\*\?"<>\|\\u0000-\\u001f\]\/g, '_'\)/.test(SRC));

/* ============ 可选：联网核对 SRI ============ */
if (process.argv.indexOf('--sri') >= 0) {
    console.log('\n⑤ SRI 联网核对');
    const url = (SRC.match(/var OCR_JS = '([^']+)'/) || [])[1];
    const crypto = require('crypto');
    const want = (SRC.match(/var OCR_JS_SRI = '(sha384-[^']+)'/) || [])[1];
    if (typeof fetch !== 'function') {
        console.log('   跳过：当前 Node 无全局 fetch');
    } else {
        fetch(url).then(r => r.arrayBuffer()).then(buf => {
            const got = 'sha384-' + crypto.createHash('sha384')
                .update(Buffer.from(buf)).digest('base64');
            check('CDN 现网字节的 sha384 与脚本内写死的一致', got === want,
                '\n        期望 ' + want + '\n        实际 ' + got);
            finish();
        }).catch(e => {
            console.log('   跳过：联网失败 ' + e.message);
            finish();
        });
    }
} else {
    finish();
}

function finish() {
    console.log('\n============================');
    console.log('  ' + pass + ' / ' + (pass + fail) + ' 通过' + (fail ? '   ✗ ' + fail + ' 失败' : ''));
    console.log('============================');
    process.exit(fail ? 1 : 0);
}
