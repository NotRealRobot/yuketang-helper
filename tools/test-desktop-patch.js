/* test-desktop-patch.js —— 从「雨课堂助手.user.js」原样抽取 PATCH()，用 mock window 实跑。
 * 覆盖：UA 伪装、视口兜底、同/跨作用域重复执行（递归安全）、信标、sessionStorage 短路。
 * 运行： node test-desktop-patch.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', '雨课堂助手.user.js'), 'utf8');

/* 版本号从脚本里读，别在测试里硬编码 —— 否则每次升版本都要改测试，
   而"忘了改"的代价是测试静默失真。顺带校验 @version 与 var VERSION 一致。 */
const META_VER = (SRC.match(/^\/\/\s*@version\s+(\S+)/m) || [])[1];
const CODE_VER = (SRC.match(/var VERSION = '([^']+)'/) || [])[1];
if (!META_VER || !CODE_VER) throw new Error('读不到版本号');
if (META_VER !== CODE_VER) {
    throw new Error('@version (' + META_VER + ') 与 var VERSION (' + CODE_VER + ') 不一致');
}

/* ---------- 按大括号配平抽取函数（带字符串/注释感知） ---------- */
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

const PATCH_SRC = extractFn(SRC, 'PATCH');
console.log('抽取 PATCH：', PATCH_SRC.length, '字符\n');

const RE_MOBILE = /Mobile|Phone|Android|iPhone|iPad|iPod|webOS|Opera Mini/i;
const UA_ANDROID = 'Mozilla/5.0 (Android 13; Mobile; rv:153.0) Gecko/153.0 Firefox/153.0';
const UA_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0';
const UA_FAKE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0';

/* ---------- mock 环境 ---------- */
function makeEnv(o) {
    const store = {};
    const win = {};
    const real = { iw: o.iw, ih: o.ih, ua: o.ua };

    // Firefox 里 innerWidth/innerHeight 就是 window 上的自有取值器 —— 照实模拟
    Object.defineProperty(win, 'innerWidth', { configurable: true, get() { return real.iw; } });
    Object.defineProperty(win, 'innerHeight', { configurable: true, get() { return real.ih; } });
    Object.defineProperty(win, 'Window', { configurable: true, value: { prototype: {} } });
    Object.defineProperty(win, 'screen', {
        configurable: true, value: { get width() { return real.iw; }, get height() { return real.ih; } }
    });
    win.location = {
        pathname: o.path, href: 'https://www.yuketang.cn' + o.path,
        assign(v) { this.__last = v; }, replace(v) { this.__last = v; }
    };
    win.sessionStorage = {
        setItem(k, v) { store[k] = String(v); },
        getItem(k) { return (k in store) ? store[k] : null; },
        removeItem(k) { delete store[k]; }
    };
    const de = {
        clientWidth: o.iw || 0, clientHeight: o.ih || 0,
        getAttribute() { return null; }, setAttribute() {}, removeAttribute() {}
    };
    win.document = { documentElement: de, head: null, body: null, createElement() { return { style: {}, setAttribute() {}, appendChild() {} }; }, getElementById() { return null; } };

    const navProto = {
        get userAgent() { return real.ua; },
        get appVersion() { return real.ua; },
        get platform() { return 'Linux armv81'; },
        get oscpu() { return 'Linux armv81'; }
    };
    const nav = Object.create(navProto);
    Object.defineProperty(nav, 'constructor', { value: { prototype: navProto }, configurable: true });

    const sandbox = {
        window: win, navigator: nav, document: win.document,
        sessionStorage: win.sessionStorage, console, JSON, Date, parseInt, isFinite, String, Number, Math, Object, Array, RegExp, Error,
        setTimeout() { return 0; }, setInterval() { return 0; }, clearInterval() {}, clearTimeout() {}
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(PATCH_SRC, ctx);
    const fn = vm.runInContext('PATCH', ctx);
    return { fn, win, nav, store, real, de };
}

function cfg(scope, extra) {
    const c = {
        ver: META_VER, scope, debug: false, spoofUA: true, spoofViewport: true,
        fallbackW: 1280, ua: UA_FAKE, platform: 'Win32',
        oscpu: 'Windows NT 10.0; Win64; x64',
        beacon: scope === 'page' ? 'YKT_DESK_P' : 'YKT_DESK_S'
    };
    return Object.assign(c, extra || {});
}
const beaconOf = (env, key) => {
    const raw = env.store[key];
    return raw ? JSON.parse(raw) : null;
};

/* ---------- 断言 ---------- */
let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  OK   ' + name); }
    else { fail++; console.log('  FAIL ' + name + (detail ? '   ← ' + detail : '')); }
}

/* ============ T1 页面作用域 · 安卓 UA · 横屏 · 守卫路径 ============ */
console.log('T1 页面作用域 / 安卓UA / 横屏1152×555 / /v2/web');
{
    const e = makeEnv({ iw: 1152, ih: 555, ua: UA_ANDROID, path: '/v2/web' });
    e.fn(cfg('page'));
    const b = beaconOf(e, 'YKT_DESK_P');
    check('UA 已不含移动端词', !RE_MOBILE.test(e.nav.userAgent), e.nav.userAgent);
    check('UA === 伪装值', e.nav.userAgent === UA_FAKE);
    check('platform 已伪装为 Win32', e.nav.platform === 'Win32');
    check('oscpu 已伪装为 Windows', /Windows/.test(e.nav.oscpu));
    check('信标落在 YKT_DESK_P 且版本一致（v' + META_VER + '）',
        b && b.v === META_VER && b.scope === 'page');
    check('信标记录到命中词 "Android"', b && b.hit === 'Android');
    check('信标记录到伪装成功', b && b.spoofed === true);
    check('信标 G() 复算 = 假（不跳）', b && b.g === false);
    check('信标不含 UA 全文（只留短字段）',
        b && !('raw' in b) && !('now' in b) && !('plat' in b), JSON.stringify(Object.keys(b || {})));
    check('innerWidth 未被无谓改写（横屏）', e.win.innerWidth === 1152, String(e.win.innerWidth));
    check('innerHeight 原样 = 555', e.win.innerHeight === 555, String(e.win.innerHeight));
    check('sessionStorage 已短路 XT_IS_MOBILE', e.store.XT_IS_MOBILE === 'false');
}

/* ============ T2 桌面 UA：不该无谓说谎 ============ */
console.log('T2 页面作用域 / 桌面UA / /v2/web');
{
    const e = makeEnv({ iw: 1152, ih: 555, ua: UA_DESKTOP, path: '/v2/web' });
    e.fn(cfg('page'));
    const b = beaconOf(e, 'YKT_DESK_P');
    check('UA 原样不动', e.nav.userAgent === UA_DESKTOP);
    check('信标 hit 为空', b && b.hit === '');
    check('信标 spoofed = false', b && b.spoofed === false);
}

/* ============ T3 竖屏：把 innerWidth 报成 innerHeight ============ */
console.log('T3 页面作用域 / 安卓UA / 竖屏412×915 / /v2/web');
{
    const e = makeEnv({ iw: 412, ih: 915, ua: UA_ANDROID, path: '/v2/web' });
    e.fn(cfg('page'));
    const b = beaconOf(e, 'YKT_DESK_P');
    check('上报 innerWidth = 915（等效横屏）', e.win.innerWidth === 915, String(e.win.innerWidth));
    check('innerHeight 仍是 915（高度不改）', e.win.innerHeight === 915);
    check('信标 wLie = true', b && b.wLie === true);
    check('信标 G() = 假', b && b.g === false);
}

/* ============ T4 innerWidth 未就绪（0）============ */
console.log('T4 页面作用域 / innerWidth=0 / /v2/web');
{
    const e = makeEnv({ iw: 0, ih: 915, ua: UA_ANDROID, path: '/v2/web' });
    e.fn(cfg('page'));
    check('上报 innerWidth = 1280（兜底桌面宽度）', e.win.innerWidth === 1280, String(e.win.innerWidth));
}

/* ============ T5 竖屏但非守卫路径：保持真实 ============ */
console.log('T5 页面作用域 / 竖屏 / /v2/web/studentLog/1（非守卫路径）');
{
    const e = makeEnv({ iw: 412, ih: 915, ua: UA_ANDROID, path: '/v2/web/studentLog/1' });
    e.fn(cfg('page'));
    check('innerWidth 保持真实 412', e.win.innerWidth === 412, String(e.win.innerWidth));
    check('UA 仍然伪装（UA 与路径无关）', e.nav.userAgent === UA_FAKE);
}

/* ============ T6 同作用域重复执行：哨兵挡住 ============ */
console.log('T6 同一 window 上连跑两次 page（同作用域）');
{
    const e = makeEnv({ iw: 412, ih: 915, ua: UA_ANDROID, path: '/v2/web' });
    e.fn(cfg('page'));
    const first = e.win.innerWidth;
    let threw = null;
    try { e.fn(cfg('page')); } catch (x) { threw = x.message; }
    check('第二次不抛错', !threw, threw || '');
    check('视口读数不变（哨兵早退）', e.win.innerWidth === first, first + ' → ' + e.win.innerWidth);
}

/* ============ T7 跨作用域跑在同一个 window 上：不得递归 ============ */
console.log('T7 同一 window 上先 script 再 page（模拟油猴本就是页面作用域）');
{
    const e = makeEnv({ iw: 1152, ih: 555, ua: UA_ANDROID, path: '/v2/web' });
    let threw = null;
    try { e.fn(cfg('script')); e.fn(cfg('page')); } catch (x) { threw = x.message; }
    check('不抛错（grab 跳过自己的取值器，无递归）', !threw, threw || '');
    check('innerWidth 仍可读且为真值 1152', e.win.innerWidth === 1152, String(e.win.innerWidth));
    check('innerHeight 仍为 555', e.win.innerHeight === 555, String(e.win.innerHeight));
    check('UA 最终为伪装值', e.nav.userAgent === UA_FAKE, e.nav.userAgent);
    check('两份信标都在（P 与 S）', !!e.store.YKT_DESK_P && !!e.store.YKT_DESK_S);
}

/* ============ T8 视口伪装关闭时 UA 仍被治 ============ */
console.log('T8 安卓UA / 竖屏 / spoofViewport=false');
{
    const e = makeEnv({ iw: 412, ih: 915, ua: UA_ANDROID, path: '/v2/web' });
    e.fn(cfg('page', { spoofViewport: false }));
    check('innerWidth 保持真实 412', e.win.innerWidth === 412);
    check('UA 仍被伪装', e.nav.userAgent === UA_FAKE);
}

/* ============ T9 落在 /m/v2 时救援（每会话一次）============ */
console.log('T9 落在 /m/v2');
{
    const e = makeEnv({ iw: 1152, ih: 555, ua: UA_ANDROID, path: '/m/v2' });
    e.fn(cfg('page'));
    check('写入救援计数 YKT_DESK_RESCUE=1', e.store.YKT_DESK_RESCUE === '1');
    check('location.replace 被调用到 /v2/web', e.win.location.__last === '/v2/web', String(e.win.location.__last));
}

/* ============ T10 全局污染最小化 ============ */
console.log('T10 页面作用域只写该写的全局');
{
    const e = makeEnv({ iw: 1152, ih: 555, ua: UA_ANDROID, path: '/v2/web' });
    const before = new Set(Object.keys(e.win));
    e.fn(cfg('page'));
    const added = Object.keys(e.win).filter(k => !before.has(k));
    check('window 上只新增哨兵 __YKT_DESK_P__',
        added.length === 1 && added[0] === '__YKT_DESK_P__', added.join(', '));
    check('不再写 __YKT_DESK__（与哨兵重复，已删）', !('__YKT_DESK__' in e.win));
}

/* ---------- 汇总 ---------- */
console.log('\n============================');
console.log('  ' + pass + ' / ' + (pass + fail) + ' 通过' + (fail ? '   ✗ ' + fail + ' 失败' : ''));
console.log('============================');
process.exit(fail ? 1 : 0);
