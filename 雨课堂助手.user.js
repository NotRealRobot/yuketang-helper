// ==UserScript==
// @name         雨课堂助手（桌面版 + 课件导出 PDF）
// @namespace    YuKeTang Helper
// @version      11.9.2
// @description  雨课堂增强：① 桌面版强制（安卓/平板伪装桌面 UA，绕开移动端跳转）；② 课件导出（打印页合成 PDF 直接下载，叠加可搜索的 OCR 隐形文字层，并按小节标题页生成书签）。
// @author       YuKeTang Helper Contributors
// @match        *://*.yuketang.cn/*
// @match        *://yuketang.cn/*
// @match        *://*.ykt.io/*
// @match        *://ykt.io/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    var VERSION = '11.9.2';

    /* ==========================================================================
     * 第一部分 · 桌面版强制（全站生效）
     *
     * 站点门户 bundle 里的守卫（压缩后仍可读）：
     *   Y() = /Mobile|Phone|Android|iPhone|iPad|iPod|webOS|Opera Mini/i.test(ua)
     *   G() = Y() || window.innerWidth < window.innerHeight
     *   G() && 路径 ∈ { / , /v2/web , /v2/web/index , *.html# }  →  location.href = '/m/v2'
     * 调用点在门户入口模块顶层，同步执行、早于 Vue 挂载 ⇒ 补丁必须抢在 bundle 之前。
     *
     * 平板实测（安卓平板 / Firefox 153 / 横屏）：横屏时「竖屏」那半恒为假；
     * 开「请求桌面版」不跳、关了就跳 ⇒ **UA 是唯一决定项**，与触摸能力、视口宽度无关。
     * Firefox 133+ 平板的「默认桌面模式」只改渲染不改 UA，且「请求桌面版」按站点记忆
     * 可能被清数据重置 —— 所以直接改 UA，不依赖任何浏览器设置。
     *
     * 双作用域执行：油猴 @grant none 在 Firefox 上未必等于页面作用域。把补丁写成自包含
     * 函数，一份 toString() 成内联 <script> 插到 head 首个子节点（站点无 CSP 响应头，
     * 已实测），另一份就地执行兜底；两份各用哨兵、取值器都打 __ykt 标记，跨作用域
     * 重复执行不会递归。完整推导见技能文档 gecko-android-print-fix。
     * ========================================================================== */

    /* --- 开关（排查问题时改这里）--- */
    var DEBUG = false;          // true → 控制台打印详细信息
    var SPOOF_UA = true;        // ★ 主防线：UA 命中移动端词就整体伪装成 Windows 桌面版
    var SPOOF_VIEWPORT = true;  // 次防线：竖屏 / innerWidth 未就绪时把 innerWidth 报大
    var FALLBACK_W = 1280;      // innerWidth 读不到或为 0 时上报的桌面宽度

    var DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0';
    var DESKTOP_PLATFORM = 'Win32';
    var DESKTOP_OSCPU = 'Windows NT 10.0; Win64; x64';

    /* --------------------------------------------------------------------------
     * 补丁本体：完全自包含（只依赖入参 cfg），既可就地执行，
     * 也可 toString() 后作为内联 <script> 注入页面作用域。
     * cfg.scope: 'page' | 'script'；cfg 只含本脚本写死的常量，不含任何外部输入。
     * -------------------------------------------------------------------------- */
    function PATCH(cfg) {
        var W = window;
        var isPage = (cfg.scope === 'page');
        var SEEN = isPage ? '__YKT_DESK_P__' : '__YKT_DESK_S__';
        var BEACON = cfg.beacon;

        try {
            if (W[SEEN]) return;
            W[SEEN] = cfg.ver;
        } catch (e) {}

        var D = W.document;
        var RE_MOBILE = /Mobile|Phone|Android|iPhone|iPad|iPod|webOS|Opera Mini/i;
        /* 诊断袋：只留信标与调试日志真正要用的字段 */
        var d = {
            uaSeen: '', uaHit: '', uaSpoofed: false, uaAfter: '',
            vpOk: false, vpErr: '', wLie: false, iwNow: 0, ihNow: 0, gNow: false
        };

        function readUA() { try { return String(navigator.userAgent || ''); } catch (e) { return ''; } }
        function readW0() { try { return W.innerWidth | 0; } catch (e) { return 0; } }
        function readH0() { try { return W.innerHeight | 0; } catch (e) { return 0; } }

        /* 取原始取值器：沿原型链最多 6 层；跳过我们自己写的（防跨作用域重复执行递归） */
        function grab(obj, name) {
            var o = obj, i, dd;
            for (i = 0; i < 6 && o; i++) {
                try {
                    dd = Object.getOwnPropertyDescriptor(o, name);
                    if (dd && typeof dd.get === 'function' && !dd.get.__ykt) return dd.get;
                } catch (e) {}
                try { o = Object.getPrototypeOf(o); } catch (e) { break; }
            }
            return null;
        }
        /* 在实例上定义影子属性；失败退到原型。绝不静默失败。 */
        function shadow(obj, proto, name, getter) {
            try { getter.__ykt = 1; } catch (e) {}
            try { Object.defineProperty(obj, name, { configurable: true, get: getter }); return true; } catch (e) {}
            try {
                if (proto) { Object.defineProperty(proto, name, { configurable: true, get: getter }); return true; }
            } catch (e) {}
            return false;
        }

        var gW = grab(W, 'innerWidth');
        var gH = grab(W, 'innerHeight');
        var cW = 0, cH = 0;
        function readW() {
            var v = 0, de;
            if (gW) { try { v = (gW.call(W) | 0); } catch (e) { v = 0; } }
            if (!(v > 0)) { de = D && D.documentElement; if (de) v = de.clientWidth | 0; }
            if (!(v > 0) && W.screen) v = W.screen.width | 0;
            if (v > 0) cW = v;
            return cW;
        }
        function readH() {
            var v = 0, de;
            if (gH) { try { v = (gH.call(W) | 0); } catch (e) { v = 0; } }
            if (!(v > 0)) { de = D && D.documentElement; if (de) v = de.clientHeight | 0; }
            if (!(v > 0) && W.screen) v = W.screen.height | 0;
            if (v > 0) cH = v;
            return cH;
        }

        /* 守卫会触发的路径：与站点 Z() 的三个条件一字不差 */
        function guardPath() {
            try {
                var p = W.location.pathname || '';
                if (p === '' || /^(\/v2\/web(\/index)?\/?|\/)$/i.test(p)) return true;
                return /\.html#\/?$/i.test(String(W.location.href || ''));
            } catch (e) { return false; }
        }

        /* ① 视口（次防线）：只把 innerWidth 往上改，innerHeight 一律原样。
         *    · 布局未就绪（<=0）时 `0 < innerHeight` 会假命中 → 报桌面宽度
         *    · 真竖屏时报成等于 innerHeight，等效「帮你横屏」
         *    · 其余情况原样返回，绝不无谓说谎
         *    为什么不压 innerHeight：高度是载荷（100vh 布局、虚拟列表、滚动容器都读它），
         *    压矮会把内容算缺；宽度才是响应式开关，报大最多让站点按桌面排版。
         *    注意 /web/print 不是守卫路径 ⇒ 这里对导出页完全透明，
         *    面板拖动 clamp 读到的仍是真实 innerWidth。 */
        if (cfg.spoofViewport) {
            var wProto = null;
            try { wProto = W.Window && W.Window.prototype; } catch (e) {}
            d.vpOk = shadow(W, wProto, 'innerWidth', function () {
                var w = readW(), h = readH();
                if (!(w > 0)) { d.wLie = true; return (h > cfg.fallbackW) ? h : cfg.fallbackW; }
                if (h > 0 && w < h && guardPath()) { d.wLie = true; return h; }
                return w;
            });
            if (!d.vpOk) d.vpErr = 'defineProperty 失败';
        }

        /* ② UA（主防线）：命中移动端关键词就整体伪装，让 Y() 恒为假。
         *    顺带改 platform / oscpu —— 桌面版 UA 里的 "Linux" 会被站点
         *    login.js 的 isAndroid()（UA 含 android 或 含 linux）误判成安卓。 */
        if (cfg.spoofUA) {
            d.uaSeen = readUA();
            var m = d.uaSeen.match(RE_MOBILE);
            d.uaHit = m ? m[0] : '';
            if (d.uaHit) {
                var fake = function () { return cfg.ua; };
                var nproto = null;
                try { nproto = navigator.constructor && navigator.constructor.prototype; } catch (e) {}
                d.uaSpoofed = shadow(navigator, nproto, 'userAgent', fake);
                shadow(navigator, nproto, 'appVersion', fake);
                shadow(navigator, nproto, 'platform', function () { return cfg.platform; });
                shadow(navigator, nproto, 'oscpu', function () { return cfg.oscpu; });
                try {
                    if (navigator.userAgentData) {
                        Object.defineProperty(navigator.userAgentData, 'mobile', {
                            configurable: true, get: function () { return false; }
                        });
                        Object.defineProperty(navigator.userAgentData, 'platform', {
                            configurable: true, get: function () { return 'Windows'; }
                        });
                    }
                } catch (e) {}
            }
        }

        /* ③ 首页内嵌脚本的 sessionStorage 前置条件：整段跳转包在
         *    `if (!sessionStorage.getItem('XT_IS_MOBILE'))` 里，写个非空值即整体短路。 */
        try { W.sessionStorage.setItem('XT_IS_MOBILE', 'false'); } catch (e) {}

        /* ④ 已经落在移动端落地页时送回（每会话最多救一次，免得和守卫打起来无限回弹） */
        try {
            var p0 = W.location.pathname || '';
            if (p0 === '/static/html/mobile.html') { W.location.replace('/web'); return; }
            if (p0 === '/m/v2') {
                var n = parseInt(W.sessionStorage.getItem('YKT_DESK_RESCUE') || '0', 10) || 0;
                if (n < 1) {
                    W.sessionStorage.setItem('YKT_DESK_RESCUE', '1');
                    W.location.replace('/v2/web');
                    return;
                }
            }
        } catch (e) {}

        /* ⑤ 信标：把「哪一版在跑 / UA 改没改 / 页面脚本最终读到什么」写进 sessionStorage。
         *    它跨作用域、跨页面可见 —— 所以门户页的判定结果能在 /web/print 那边
         *    通过「导出诊断信息」回看。只存短字段，原始 UA 全文不进存储。 */
        function beacon() {
            try {
                d.uaAfter = readUA();
                d.iwNow = readW0(); d.ihNow = readH0();
                d.gNow = RE_MOBILE.test(d.uaAfter) || (d.iwNow > 0 && d.ihNow > 0 && d.iwNow < d.ihNow);
                W.sessionStorage.setItem(BEACON, JSON.stringify({
                    v: cfg.ver, scope: cfg.scope, t: Date.now(),
                    hit: d.uaHit, spoofed: d.uaSpoofed,
                    iw: d.iwNow, ih: d.ihNow, g: d.gNow, vp: d.vpOk, wLie: d.wLie
                }));
            } catch (e) {}
        }
        beacon();

        if (cfg.debug) {
            try {
                console.log('[雨课堂助手 v' + cfg.ver + '/' + cfg.scope + ']',
                    'UA原始 =', d.uaSeen, '| 命中 =', d.uaHit || '无',
                    '| 伪装成功 =', d.uaSpoofed, '| 现在读到 =', d.uaAfter,
                    '| 视口覆写 =', d.vpOk, d.vpErr,
                    '| 守卫路径 =', guardPath(), '| G()复算 =', d.gNow ? '会跳' : '不会跳');
            } catch (e) {}
        }
    }

    /* cfg 全部来自本文件写死的常量，不含任何外部输入 —— 内联注入因此是安全的。 */
    function patchCfg(scope) {
        return {
            ver: VERSION,
            scope: scope,
            debug: DEBUG,
            spoofUA: SPOOF_UA,
            spoofViewport: SPOOF_VIEWPORT,
            fallbackW: FALLBACK_W,
            ua: DESKTOP_UA,
            platform: DESKTOP_PLATFORM,
            oscpu: DESKTOP_OSCPU,
            beacon: scope === 'page' ? 'YKT_DESK_P' : 'YKT_DESK_S'
        };
    }

    /* 页面作用域注入：内联 <script> 插到 head 首个子节点。
     * document-start 时 head / documentElement 可能都还没建出来，所以
     * 5ms 重试到 300ms，并挂 readystatechange 兜底 —— 绝不静默放弃。 */
    var pageInjected = false;

    function injectPage() {
        try {
            var host = document.head || document.documentElement;
            if (!host) return false;
            var sc = document.createElement('script');
            sc.textContent = '(' + PATCH.toString() + ')(' + JSON.stringify(patchCfg('page')) + ');';
            host.insertBefore(sc, host.firstChild);   // 同步执行
            if (sc.parentNode) sc.parentNode.removeChild(sc);
            pageInjected = true;
            return true;
        } catch (e) { return false; }
    }

    if (!injectPage()) {
        var tries = 0;
        var injectTimer = setInterval(function () {
            tries++;
            if (injectPage() || tries > 60) clearInterval(injectTimer);
        }, 5);
        try {
            document.addEventListener('readystatechange', function () {
                if (!pageInjected) injectPage();
            });
        } catch (e) {}
    }

    /* 脚本作用域兜底一份（若油猴本就在页面作用域，两份等价，哨兵保证只干一次活） */
    try { PATCH(patchCfg('script')); } catch (e) {}

    /* ==========================================================================
     * 第二部分 · 课件导出（仅 /web/print 页）
     *
     * 幻灯片是「服务端渲染的位图」：一张卡片 = `.bg_layer` 底图 + `.slide_layer`
     * 内若干绝对定位的 `.J_shape` 图层，页面里没有任何文字节点 ⇒ 文字层只能靠 OCR。
     *
     * 为什么不走浏览器打印：安卓 Firefox（GeckoView）打印时底图只绘制自身宽度的
     * 79.3%、右侧整片留白，且打印对话框的纸张/方向不传给 Gecko
     * （Bugzilla 1770971 / 1896468 / 1918861），换 @page / cqw / mm / px 都救不回来。
     * 因此改为在页面内合成 JPEG、手写 PDF 结构直接下载 —— 整块绕开打印链路。
     * ========================================================================== */
    if (location.pathname.indexOf('/web/print') < 0) return;

    /* ---------------- 常量 ---------------- */

    var CARD_CANDIDATES = [
        '.card-item.card_item',
        '.card_item',
        '[class*="card-item"]'
    ];
    var CARD_SEL = CARD_CANDIDATES[0];

    var PANEL_ID = 'ykt-pf-panel';
    var MAX_SIDE = { std: 1600, hd: 2200 };   // 合成图长边（px）
    var A4_LAND = { w: 841.89, h: 595.28 };   // pt，A4 横向
    var PDF_FIT = 0.985;                      // 图片在页面内的占比（留 1.5% 白边）

    /* 提速相关（全部与产物质量无关：合成分辨率、JPEG 质量、OCR 输入与参数一律不动） */
    var IMG_MAX = 32;                         // 图层图片缓存的条数上限（120 页约 240 张图层）
    var OCR_TAIL = 65536;                     // 读 JPEG 宽高只需文件头这一段
    // 曾经试过、已删的一条路（免得以后又加回来）：两块画布交替，让 toBlob 编码与下一页绘制重叠。
    // 平板实测：主线程少 16.2s，但识别器打包率 85%→67%，总时长 40s→43s。这台设备是总 CPU 受限，
    // 只把等待换个地方花并不省时间。判据与数据见 docs/技术笔记.md §11.15–11.16。
    //
    // 识别并发数：先按核数与本机历史给一个起步档，再由**这台设备的实测吞吐**决定要不要继续加档。
    // 为什么不能只看核数：两台设备的分段实测把瓶颈完全换了地方 ——
    //   电脑（32 核）：画页 5.4s、等识别 3.2s ⇒ 识别几乎被合成掩盖，加档没意义；
    //   平板（8 核）：等识别 27.7s ⇒ 识别是硬瓶颈，识别器全程排满。
    // 所以判据用「池利用率 + 队列深度」而不是核数。上限取自离线实测的 scaling 曲线：
    // 1→2 1.73x、2→4 2.55x、4→6 2.74~3.3x、8 个不再增益（§11.7），再往上纯吃内存（每个 ≈39 MB）。
    var OCR_MAX_WORKERS = 4;                  // 核数定档时的上限
    var OCR_CORES = (navigator.hardwareConcurrency || 4) | 0;
    var OCR_SCALE_CAP = 6;                    // 动态加档的绝对上限（实测 8 个无增益）
    var OCR_AUTO_SCALE = true;                // 关掉就完全退回固定档位
    var OCR_PROBE_PAGES = 6;                  // 第一次判断要凑够几页样本
    var OCR_PROBE_GAP = 12;                   // 之后每隔这么多页再判一次（读数会变）
    var OCR_MAX_PROBES = 3;                   // 一趟导出最多判几次
    var OCR_UTIL_ESC = 0.85;                  // 利用率高于此 ⇒ 值得加档
    var OCR_QUEUE_ESC = 2;                    // 或：每格识别器后面还压着 ≥2 页 ⇒ 池不够人手
    var OCR_PAYBACK = 1.5;                    // 省下的时间要大于建池成本的 1.5 倍才动手

    // 本机这一档的上限：核多的机器可以给到 cap；核不多的必须给主线程留两核，
    // 而且最多 4 个（超过之后是「加人反而变慢」的实测区间，见上面的曲线）。
    function ocrCeilFor(cores, at) {
        return cores >= 12 ? OCR_SCALE_CAP : Math.min(4, Math.max(at, cores - 2));
    }

    // 起步档位 = 「核数定档」与「本机上次实测到的档位」里较大的那个，但不超过本机上限。
    // 为什么要记历史：平板上每次新导出都从 2 个起、要靠三次探测才爬到 4 个，
    // 前面十几页一直在低估状态下白跑 —— 同一台设备、同一台浏览器的结论没有每次重做一遍的必要。
    // 只做「上调起步」不做「下调起步」：低估是有代价的，高估只多占内存且会被探测否掉。
    function ocrTierFor(cores, learned) {
        var base = cores >= 12 ? OCR_MAX_WORKERS : (cores >= 6 ? 2 : 1);
        return Math.max(base, Math.min(learned | 0, ocrCeilFor(cores, base)));
    }

    // 存在 sessionStorage（标签页关掉就重来），键里带核数 ⇒ 换设备/换浏览器不会串味。
    // 隐私模式下 getItem/setItem 会抛，所以整个包起来：记不到就当没记过。
    function readLearnedTier(cores) {
        try {
            return parseInt(sessionStorage.getItem('ykt.ocrW.' + cores), 10) || 0;
        } catch (e) { return 0; }
    }
    function saveLearnedTier(cores, n) {
        try {
            if (n > 0) sessionStorage.setItem('ykt.ocrW.' + cores, String(n));
        } catch (e) {}
    }

    var OCR_WORKERS = ocrTierFor(OCR_CORES, readLearnedTier(OCR_CORES));
    var OCR_SCALE_EFF = 0.7;                  // 并行亚线性的折算（实测 2→4 是 1.47 倍而非 2 倍）

    // OCR 运行时（jsDelivr / projectnaptha 公开 CDN，资源带 CORS 头；站点实测无 CSP 响应头）
    // 语言 eng+chi_sim。这里原来写的是「课件恒为英文，语言固定 eng（实测中文模型会把英文识别得更差）」——
    // 那句「实测」在我们自己的记录里找不到数据，2026-10-30 补测的结果是**它不成立**：
    //   ① 61 页英文合成样本，eng 与 eng+chi_sim 过 keepLine 的正文行 740→740、词 7046→7046，
    //      逐页无一页增减；同名行置信度位移均值 0.00。文本不同的行只有 20/868 条，全是
    //      「x =a~Na =^/~」这类公式乱码行，本来就会被 keepLine 挡掉。
    //   ② 专挑词典外词（bacteriochlorophyll / Kimberley / pseudo-differential / Borel）另渲一页复测，
    //      64 个英文词两配置完全一致（丢 0 多 0）。
    //   ③ 真正的风险在反方向：中文页用纯 eng 会被吐成 18 个假英文词（"bib hfs agee masem…"），
    //      那才是会进 PDF 的垃圾。加 chi_sim 后中文召回 87.5%（纯中文页）~95.6%（中英混排页）。
    //   代价：英文页单页 470→547ms（+16%），词典外英文词页 266→269ms（≈0）；模型 2.0→3.7 MB。
    var OCR_VER = '7.0.0';
    // 两阶段：主趟只跑 eng；「有墨迹但英文读不出来」的页再单独用 chi_sim 补一趟。
    // 为什么补趟用 chi_sim 而不是 eng+chi_sim：实测 chi_sim 单跑中文召回 98.9%，
    // 混合模型只有 87.5%。而主趟保持纯 eng，英文页就**结构上不可能**被中文模型影响，
    // 也不付混合模型那 +16%（用户那份 94 页里只有 18 页有中文，76 页本就不该付）。
    // 单趟 eng+chi_sim。两阶段路由（eng 先跑、中文页补跑 chi_sim）在 11.10.0 试过又撤了：
    // 判据两头都测不过 —— 61 页真 eng 结果里有 5 页纯英文页存活行 ≤1（会误触发），
    // 而中文页用 eng 跑会自信地吐出一堆假英文词（实测存活 8 行），永远达不到「读不出来」。
    // 混合模型对英文是实测零影响（740→740 行、7046→7046 词、conf 位移 0.00），先留着它。
    var OCR_LANG = 'eng+chi_sim';
    var OCR_LANG_SIZE = '3.7 MB';         // eng 2.0 MB + chi_sim 1.65 MB（实测 Content-Length 1730011）
    // 语言代码用 tesseract 的 ISO 639-2 命名；换别的语言见 docs/技术笔记.md 的语言小节
    var OCR_JS = 'https://cdn.jsdelivr.net/npm/tesseract.js@' + OCR_VER + '/dist/tesseract.min.js';
    // 主脚本的子资源完整性哈希（sha384，按版本固定不变）。
    // worker / core / 语言包是运行时由 tesseract 自己拉取的，SRI 管不到 —— 见 docs/安全说明.md。
    var OCR_JS_SRI = 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM';
    var OCR_WORKER = 'https://cdn.jsdelivr.net/npm/tesseract.js@' + OCR_VER + '/dist/worker.min.js';
    var OCR_CORE = 'https://cdn.jsdelivr.net/npm/tesseract.js-core@' + OCR_VER + '/';
    // 必须显式指到 4.0.0_fast：默认的 4.0.0 是 10.9MB，fast 版只有 2MB
    var OCR_LANGPATH = 'https://tessdata.projectnaptha.com/4.0.0_fast';

    // SIMD 探测：tesseract.js 在 worker 里用 wasm-feature-detect 的 simd() 决定加载
    // `tesseract-core-simd.wasm.js` 还是无 SIMD 版，两者差 1.5~2 倍速度。
    // 字节照抄该库（本机验证：支持 SIMD 的环境返回 true，把 SIMD 指令去掉的同样字节返回 false），
    // 放诊断里就能回答「平板单页识别比电脑慢 2.5 倍，是不是少了 SIMD」。
    function wasmSimd() {
        try {
            return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96,
                0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
        } catch (e) { return false; }
    }

    /* ---- 书签（PDF outline）相关 ----
     * 阈值全部来自真实课件 61 页的实测，推导与数据见 docs/技术笔记.md §十一。
     * 两个信号各管一段：像素剖面只当「值不值得为这页跑 OCR」的粗筛（便宜、
     * 不依赖文字层），槽位与文本规则才是判定依据。 */
    var PROF_W = 160;               // 墨迹剖面的降采样宽度（高度按页面比例）
    var DECO_W = 0.9;               // 带宽 ≥ 页宽这个比例 ⇒ 顶部装饰色带，不是文字
    var DECO_TOP = 0.08;            // 色带只可能出现在页顶这个比例内
    var CENTER_TOL = 0.06;          // |带中心 − 页中心| / 页宽 的容差，即「居中」
    var BAND_MAX = 4;               // 候选页最多允许几条文字带（实测小节页 2~3）
    var INK_MAX = 0.34;             // 候选页墨迹行合计 / 页高 的上限
    var SLOT_TITLE = 0.588;         // 标题行上沿 / 页高（三章实测 0.583~0.592）
    var SLOT_KICK = 0.375;          // 编号行（"9.3" / "Chapter 9"）实测逐页 0.375
    var SLOT_TOL = 0.030;           // 槽位容差
    var SLOT_ANCHOR = 0.050;        // 自适应只允许在实测默认值 ±这个范围内校正
    var SUB_GAP = 0.100;            // 标题换行时，相邻两行行首的最大间距（实测两行 0.070）
    var SLOT_LEARN_MIN = 2;         // 至少两页共用一个槽位才认「学到的」槽位
    var LINE_MIN_H = 0.0205;        // OCR 行框高 / 页宽 下限（2200 宽上约 45px）
    var LINE_MIN_CONF = 85;         // 低于此置信度的行不参与判定（色带常糊成 EE，conf≈40）
    // 编号行的置信度门槛单独放低：大号孤立数字的 conf 天然偏低（实测 67~93），
    // 沿用 85 会白扔三页。错读另有序列裁决兜底。
    var KICK_MIN_CONF = 60;
    // 补识别编号用的分页模式：11 = 稀疏文字。三章实测整页识别只捞到 7/25 个编号，
    // 换 11 之后 20/25（标题仍是 25/25，不会被它换掉）。
    var OCR_PSM_SPARSE = '11';
    // 书签总开关。关掉后即使文字层开着也不生成书签。
    // （书签本身不联网：它只用文字层那一轮已经识别出来的行。）
    var OUTLINE_ON = true;

    /* ---------------- 状态 ---------------- */

    // ocr: 'off' | 'body'（仅正文）| 'all'（含公式，质量较差）
    var state = { pdfPage: 'slide', hd: true, ocr: 'body' };

    var exporting = false;
    var exportCancel = false;
    var panelPos = null;          // 拖动后的 { left, top }，重建面板时沿用
    var collapsed = false;        // 折叠状态，同样跨重建保留
    var statusEl = null;
    var diagBox = null;
    var watchdogTimer = null;
    var observer = null;
    var IMG_CACHE = {};           // url → Promise<Image>
    var IMG_ORDER = [];           // 先进先出，用于按条数上限淘汰
    var COMPOSE_CV = null;        // 合成画布（全程复用一块）
    var PROF_CV = null;           // 墨迹剖面用的小画布（160 宽，全程复用）
    var lastOl = null;            // 上一次导出的书签统计，供「导出诊断信息」回看
    var lastOcr = null;           // 上一次导出的识别器观测（初值 / 利用率 / 单页毫秒 / 加档结果）
    // 分段耗时（毫秒）。跨设备结构差别很大，光靠推算没意义，所以在真机上量。
    var TM = { prep: 0, load: 0, img: 0, draw: 0, enc: 0, ocr: 0, outline: 0, pdf: 0 };
    var ocrWaitTimer = null;        // 「等待剩余 N 页」的表 —— 取消时必须立刻停掉
    function stopWaitTimer() {
        if (ocrWaitTimer) { clearInterval(ocrWaitTimer); ocrWaitTimer = null; }
    }
    var progEl = null, progBar = null;
    var mainBtnLabel = null, mainBtnPath = null;

    /* ---------------- 工具 ---------------- */

    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

    function setStatus(text) {
        if (statusEl && statusEl.isConnected) statusEl.textContent = text;
        // 逐页 console.log 在移动端有真实开销，默认关掉
        if (DEBUG) { try { console.log('[雨课堂助手] ' + text); } catch (e) {} }
    }

    // frac: 0~1 显示进度；null 隐藏
    function setProgress(frac) {
        if (!progEl || !progEl.isConnected) return;
        if (frac == null) {
            progEl.setAttribute('data-on', '0');
            if (progBar) progBar.style.width = '0%';
            return;
        }
        progEl.setAttribute('data-on', '1');
        if (progBar) progBar.style.width = (Math.max(0, Math.min(1, frac)) * 100) + '%';
    }

    function setMainBtn(busy) {
        var b = document.getElementById('yktPdfBtn');
        if (!b) return;
        b.setAttribute('data-mode', busy ? 'busy' : 'idle');
        if (mainBtnLabel) mainBtnLabel.textContent = busy ? '取消生成' : '生成 PDF';
        if (mainBtnPath) mainBtnPath.setAttribute('d', busy ? ICONS.stop : ICONS.download);
    }

    function fmtDur(ms) {
        var s = Math.max(0, Math.round(ms / 1000));
        return s >= 60 ? Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒' : s + ' 秒';
    }

    // 下载文件名：去掉扩展名与文件系统非法字符，避免个别浏览器乱码或拒绝保存。
    function safeName(title) {
        var s = String(title || '雨课堂课件')
            .replace(/\.(ppt|pptx|pdf|doc|docx)$/i, '')
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .trim()
            .slice(0, 120);
        return (s || '雨课堂课件') + '.pdf';
    }

    // 只加载写死的 https CDN 地址。带 integrity 时浏览器会先校验字节再执行；
    // 校验失败走 onerror，本次退化成纯图片 PDF，不会执行来路不明的代码。
    function loadScript(src, integrity) {
        return new Promise(function (res, rej) {
            var s = document.createElement('script');
            if (integrity) {
                s.integrity = integrity;
                s.crossOrigin = 'anonymous';      // 跨域 SRI 的前提
            }
            s.onload = function () {
                if (s.parentNode) s.parentNode.removeChild(s);
                res();
            };
            s.onerror = function () {
                if (s.parentNode) s.parentNode.removeChild(s);
                rej(new Error('无法加载 OCR 运行时（网络不通、CDN 被拦或完整性校验失败）'));
            };
            s.src = src;
            (document.head || document.documentElement).appendChild(s);
        });
    }

    /* ---------------- 选择器自适应 ---------------- */

    function pickCardSelector() {
        var best = null, bestScore = -1;
        CARD_CANDIDATES.forEach(function (sel) {
            var nodes;
            try { nodes = document.querySelectorAll(sel); } catch (e) { return; }
            if (!nodes.length) return;
            var w = nodes[0].offsetWidth, h = nodes[0].offsetHeight;
            if (w < 100 || h < 60) return;
            var ratio = w / h;
            var score = nodes.length * (ratio > 0.6 && ratio < 2.6 ? 2 : 1) + (w * h) / 100000;
            if (score > bestScore) { bestScore = score; best = sel; }
        });
        if (best) CARD_SEL = best;
        return CARD_SEL;
    }

    /* ---------------- 懒加载图片 ---------------- */

    function fixLazyAttrs(root) {
        root.querySelectorAll('img').forEach(function (img) {
            var ds = img.getAttribute('data-src') ||
                     img.getAttribute('data-original') ||
                     img.getAttribute('data-lazy-src');
            if (ds && (!img.getAttribute('src') || img.src.indexOf('data:') === 0)) {
                img.setAttribute('src', ds);
            }
            if (img.getAttribute('loading') === 'lazy') img.loading = 'eager';
        });
    }

    async function prepareImages() {
        pickCardSelector();
        var cards = all(CARD_SEL);
        if (!cards.length) { setStatus('未找到幻灯片卡片，请确认已进入打印页'); return null; }
        for (var i = 0; i < cards.length; i++) {
            if (exportCancel) return null;          // 逐屏滚动预热图片也要能中断
            cards[i].scrollIntoView({ block: 'center' });
            fixLazyAttrs(cards[i]);
            if (i % 10 === 0) {
                setStatus('准备图片… ' + i + '/' + cards.length);
                await sleep(60);
            }
        }
        window.scrollTo(0, 0);
        await sleep(250);      // 让最后一屏的图片有时间解码
        return cards;
    }

    /* =========================================================
       合成：把一张幻灯片画成 canvas → JPEG
       站点结构是「底图 + 若干个绝对定位的 J_shape 图层」，这里按各图层
       相对卡片框的百分比逐层 drawImage，与站点的 zoom / 百分比定位自动兼容。
       返回 JPEG Blob（canvas 在编码完成后立即释放，调用方无需管理）。
       ========================================================= */

    // 用 <img crossOrigin> 取图：资源端带 Access-Control-Allow-Origin: *，
    // 且不受页面 connect-src 限制、可复用浏览器图片缓存。
    // 按条数上限淘汰：一张 933×701 的图层解码后约 2.6 MB，120 页约 240 张，
    // 全留在内存里会吃掉几百 MB，反而把平板拖慢。
    function loadImage(url) {
        var hit = IMG_CACHE[url];
        if (hit) return hit;
        var p = new Promise(function (res, rej) {
            var im = new Image();
            im.crossOrigin = 'anonymous';
            im.onload = function () { res(im); };
            im.onerror = function () {
                rej(new Error('图片加载/跨域失败：…' + String(url).slice(-24)));
            };
            im.src = url;
        });
        p.catch(function () {
            delete IMG_CACHE[url];
            var k = IMG_ORDER.indexOf(url);
            if (k >= 0) IMG_ORDER.splice(k, 1);
        });
        IMG_CACHE[url] = p;
        IMG_ORDER.push(url);
        while (IMG_ORDER.length > IMG_MAX) {
            var old = IMG_ORDER.shift();
            if (old !== url) delete IMG_CACHE[old];
        }
        return p;
    }

    // 全程复用同一块画布：每页新建 3.6 MP 画布会让 GC 一直忙。
    // （这里曾经试过「两块画布交替」让编码与下一页绘制重叠，实测在平板上不省时间，
    //   还多出一份画布内存与一套正确性约束 —— 已删。见 docs/技术笔记.md §11.15–11.16。）
    function composeCanvas(w, h) {
        if (!COMPOSE_CV) COMPOSE_CV = document.createElement('canvas');
        if (COMPOSE_CV.width !== w) COMPOSE_CV.width = w;
        if (COMPOSE_CV.height !== h) COMPOSE_CV.height = h;
        return COMPOSE_CV;
    }

    function releaseCanvas() {
        if (!COMPOSE_CV) return;
        try { COMPOSE_CV.width = COMPOSE_CV.height = 0; } catch (e) {}
        COMPOSE_CV = null;
    }

    /* ---------------- 墨迹剖面（书签候选页的粗筛） ----------------
     * 把合成好的画布缩到 PROF_W 宽，逐行统计「非白像素数 + 左右端点」。
     * 一次 drawImage + 一次 getImageData，代价相对整页 JPEG 编码可忽略。
     * 阈值 235 与 tools/render-pages.ps1 的剖面口径一致 —— 两边必须同定义，
     * 否则回归测试测的就不是浏览器真会算出的东西。 */
    function releaseProfile() {
        if (!PROF_CV) return;
        try { PROF_CV.width = PROF_CV.height = 0; } catch (e) {}
        PROF_CV = null;
    }

    function sampleProfile(cv, w, h) {
        var pw = PROF_W;
        var ph = Math.max(1, Math.round(h * (pw / w)));
        if (!PROF_CV) PROF_CV = document.createElement('canvas');
        PROF_CV.width = pw; PROF_CV.height = ph;
        var c = PROF_CV.getContext('2d');
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, pw, ph);
        try { c.imageSmoothingQuality = 'high'; } catch (e) {}
        c.drawImage(cv, 0, 0, pw, ph);
        var d = c.getImageData(0, 0, pw, ph).data;
        var rows = [];
        for (var y = 0; y < ph; y++) {
            var cnt = 0, x0 = pw, x1 = -1;
            for (var x = 0; x < pw; x++) {
                var i = (y * pw + x) * 4;
                if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) {
                    cnt++;
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                }
            }
            if (cnt) rows.push([y, cnt, x0, x1]);
        }
        return { w: pw, h: ph, rows: rows };
    }

    // 剖面 → 带。相邻（间隙 ≤1 行）的墨迹行并成一条；整幅宽且贴顶的算装饰色带。
    function pageBands(prof) {
        var rows = prof.rows, W = prof.w, H = prof.h;
        var out = [], cur = null;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (cur && r[0] - cur.y1 <= 2) {
                cur.y1 = r[0];
                cur.cnt += r[1];
                if (r[2] < cur.x0) cur.x0 = r[2];
                if (r[3] > cur.x1) cur.x1 = r[3];
                continue;
            }
            if (cur) out.push(cur);
            cur = { y0: r[0], y1: r[0], cnt: r[1], x0: r[2], x1: r[3] };
        }
        if (cur) out.push(cur);
        var deco = [], txt = [];
        for (var j = 0; j < out.length; j++) {
            var b = out[j];
            b.wFrac = (b.x1 - b.x0 + 1) / W;
            b.yFrac = b.y0 / H;
            b.centered = Math.abs((b.x0 + b.x1) / 2 - W / 2) / W < CENTER_TOL;
            b.rows = b.y1 - b.y0 + 1;
            if (b.wFrac >= DECO_W && b.yFrac < DECO_TOP) deco.push(b);
            else txt.push(b);
        }
        return { deco: deco, txt: txt, all: out, w: W, h: H };
    }

    // 槽位自适应：统计所有页「居中且非装饰」的带落在哪个 y 上，取众数。
    // 换一套 PPT 模板时标题位置会整体平移，这里跟着走；样本不足则退回实测默认。
    function learnTitleSlot(bandLists) {
        /* 以实测默认值为**锚**做局部校正，而不是无监督找众数：
         * 三章实测里编号带稳定在 0.375~0.380、标题带稳定在 0.583~0.592，
         * 而「非标题但整页稀疏」的页（大figure、单行公式页）也会在别的高度出居中带，
         * 谁票多谁赢会被编号带劫持 —— 试过，学出 0.35 后 ch09 直接崩。
         * 所以只采纳离锚 ±SLOT_ANCHOR 以内的带，取均值：换模板小幅平移跟得上，
         * 编号带（差 0.21）永远进不了候选。 */
        /* 每页**只投一票**（锚窗内最靠上的那条居中带）。不这么限的话，两行标题的
         * 第二行也会进来投票，把均值往下拽；槽位一偏，下面找第二行的目标
         * （slot + SUB_OFF）就正好躲开真第二行 —— 实测 ch05 真机上学到 0.609，
         * 第二行 0.658 距目标 0.696 差 0.038 > 容差 0.03，标题就被截成一行。
         * 锚窗也从 ±0.08 收到 ±0.05：第二行离锚 0.070，本来就不该算标题行。 */
        var sum = 0, n = 0, i, j;
        for (i = 0; i < bandLists.length; i++) {
            var bl = bandLists[i];
            if (!bl || !bl.txt.length || bl.txt.length > BAND_MAX) continue;
            var ink = 0;
            for (j = 0; j < bl.txt.length; j++) ink += bl.txt[j].rows;
            if (bl.h && ink / bl.h > INK_MAX) continue;
            var pick = null;
            for (j = 0; j < bl.txt.length; j++) {
                var b = bl.txt[j];
                if (!b.centered) continue;
                if (Math.abs(b.yFrac - SLOT_TITLE) > SLOT_ANCHOR) continue;
                if (!pick || b.yFrac < pick) pick = b.yFrac;
            }
            if (pick !== null) { sum += pick; n++; }
        }
        if (n >= SLOT_LEARN_MIN) return { slot: sum / n, learned: true, votes: n };
        return { slot: SLOT_TITLE, learned: false, votes: n };
    }

    // 这页值不值得为它跑一次 OCR：标题槽里有居中的带，且整页文字带很少
    function isOutlineCandidate(bands, slot) {
        if (!bands.txt.length || bands.txt.length > BAND_MAX) return false;
        var ink = 0;
        for (var i = 0; i < bands.txt.length; i++) ink += bands.txt[i].rows;
        if (ink / bands.h > INK_MAX) return false;
        for (var j = 0; j < bands.txt.length; j++) {
            var b = bands.txt[j];
            if (b.centered && Math.abs(b.yFrac - slot) <= SLOT_TOL) return true;
        }
        return false;
    }

    // 取一张卡片内所有图层及其相对位置（0~1，相对卡片框）。
    function cardLayers(card) {
        var cr = card.getBoundingClientRect();
        if (!cr.width || !cr.height) return null;
        var out = [];
        card.querySelectorAll('img').forEach(function (im) {
            var r = im.getBoundingClientRect();
            if (!r.width || !r.height) return;
            var src = im.currentSrc || im.getAttribute('src') || '';
            if (!src || src.indexOf('data:') === 0) return;   // 跳过占位图
            out.push({
                src: src,
                x: (r.left - cr.left) / cr.width,
                y: (r.top - cr.top) / cr.height,
                w: r.width / cr.width,
                h: r.height / cr.height
            });
        });
        return out;
    }

    // 提前把下一页的图层交给浏览器：`loadImage` 走的是同一个 Promise 缓存，
    // 于是那页真正开画时，取图与解码已经做完了。平板实测每页要等图层 6.2s/94 页 ≈ 66ms，
    // 而这段时间主线程本来可以拿去画当前页 —— 纯浪费，且与质量无关。
    // 只预热不等待：失败也不在这里报（真到那一页会照常报错并计入失败归口）。
    function prefetchLayers(card) {
        var ls = cardLayers(card);
        if (!ls) return;
        for (var i = 0; i < ls.length; i++) {
            loadImage(ls[i].src).catch(function () {});
        }
    }

    async function compositeCard(card, hd) {
        var layers = cardLayers(card);
        if (!layers || !layers.length) throw new Error('卡片内没有可用图层');
        var cr = card.getBoundingClientRect();
        var ratio = cr.width / cr.height;
        if (!isFinite(ratio) || ratio <= 0) throw new Error('卡片尺寸异常');

        var maxSide = hd ? MAX_SIDE.hd : MAX_SIDE.std;
        var W = ratio >= 1 ? maxSide : Math.round(maxSide * ratio);
        var H = ratio >= 1 ? Math.round(maxSide / ratio) : maxSide;

        // 三段分开掐表（等图 / 画 / 编码）。这是几轮真机数据换来的习惯：
        // 混在一起量就只能猜，分开量才知道某台设备上到底谁在等谁。
        var _td = Date.now();
        var cv = composeCanvas(W, H);
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);

        for (var i = 0; i < layers.length; i++) {
            var L = layers[i];
            var _ti = Date.now();
            var im = await loadImage(L.src);      // 下一页的图层已由 prefetchLayers 预热
            TM.img += Date.now() - _ti;
            ctx.drawImage(im, L.x * W, L.y * H, L.w * W, L.h * H);
        }

        var prof = null;
        try { prof = sampleProfile(cv, W, H); } catch (e) { prof = null; }
        TM.draw += Date.now() - _td;

        // 画完就地等编码（单画布必须如此：编码读的就是这块画布的像素）
        var _te = Date.now();
        var blob = await new Promise(function (res, rej) {
            try {
                cv.toBlob(function (b) {
                    // Blob 一定有数值 size。不这样判，浏览器若回个「像但不对」的东西，
                    // 错误会跑到后面的读尺寸里去，最后只剩一句看不懂的失败
                    if (b && typeof b.size === 'number') { res(b); return; }
                    rej(new Error('toBlob 回了' + (b === null || b === undefined ? ' null'
                        : '非 Blob（' + (b.constructor && b.constructor.name
                          ? b.constructor.name : typeof b) + '）') +
                        ' · 画布 ' + W + '×' + H + ' · 质量 ' + (hd ? 0.94 : 0.90)));
                }, 'image/jpeg', hd ? 0.94 : 0.90);
            } catch (e) {
                rej(new Error('画布被跨域污染：' + (e && e.message ? e.message : e)));
            }
        });
        TM.enc += Date.now() - _te;

        // 尺寸以 JPEG 实际读出的为准：PDF 页面比例与书签的坐标换算都依赖它
        var sz = await jpegSizeAsync(blob);
        if (!sz) throw new Error('JPEG 尺寸读不出（SOF 段找不到）');
        return { blob: blob, prof: prof, w: sz.w, h: sz.h };
    }

    // 失败归口：「一句笼统的失败」查不下去，所以每一站自己计数，并留前三条带页号的原始消息。
    // 合成现在只有一站（画→编码→读尺寸，全同步，失败就地抛），其余三站都在识别那一段。
    var FAIL = null;
    function resetFail() {
        FAIL = { compose: 0, notReady: 0, ocr: 0, cancel: 0, sample: [] };
    }
    function failTally(stage, no, msg) {
        if (!FAIL) resetFail();
        FAIL[stage]++;
        if (FAIL.sample.length < 3) {
            FAIL.sample.push('#' + (no + 1) + ' [' + stage + '] ' + msg);
        }
    }
    function failSummary() {
        if (!FAIL) return '';
        return '合成 ' + FAIL.compose + '·池未就绪 ' + FAIL.notReady +
               '·识别 ' + FAIL.ocr + '·取消 ' + FAIL.cancel;
    }

    // JPEG 的 SOF 段就在文件头，只取前 64 KB 即可（万一没有再退回整块读）
    async function jpegSizeAsync(blob) {
        var sz = jpegSize(new Uint8Array(await blob.slice(0, OCR_TAIL).arrayBuffer()));
        if (sz) return sz;
        return jpegSize(new Uint8Array(await blob.arrayBuffer()));
    }

    /* =========================================================
       OCR：页面内识别，产出「词 + 坐标」用于叠加文字层

       提速的关键点：tesseract 跑在 Web Worker 里，本来就与主线程的画布合成
       可以并行。所以这里
         · 开一个小工作池（1~2 个 worker，按 CPU 核数自适应），
         · 每页合成就绪后立刻投递识别、不原地等结果，
       于是「合成第 i+1 页」与「识别第 i 页」重叠起来。
       语言、PSM、输入分辨率、输出项都与单 worker 时逐字一致 —— 只并行，不改结果。
       ========================================================= */

    // tesseract 的 block/paragraph/line/word 树 → 我们只要的精简结构
    function parseBlocks(r) {
        var data = (r && r.data) || {};
        var out = [];
        var blocks = data.blocks || [];
        for (var a = 0; a < blocks.length; a++) {
            var paras = blocks[a].paragraphs || [];
            for (var b = 0; b < paras.length; b++) {
                var ls = paras[b].lines || [];
                for (var c = 0; c < ls.length; c++) {
                    var l = ls[c];
                    var ws = l.words || [], sum = 0, words = [];
                    for (var d = 0; d < ws.length; d++) {
                        var wb = ws[d].bbox;
                        sum += (ws[d].confidence || 0);
                        words.push({
                            text: ws[d].text || '',
                            conf: ws[d].confidence || 0,
                            x0: wb.x0, y0: wb.y0, x1: wb.x1, y1: wb.y1
                        });
                    }
                    out.push({
                        text: l.text || '',
                        conf: ws.length ? sum / ws.length : 0,
                        x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1,
                        words: words
                    });
                }
            }
        }
        return out;
    }

    var OCR = {
        ws: [],        // 工作池
        tails: [],     // 每个 worker 的串行队列尾（保证同一 worker 不并发识别）
        loads: [],     // 每个 worker 的在途任务数，用来挑最闲的那个
        busy: [],      // 每个 worker 累计识别毫秒数 —— 动态加档的判据（池利用率）
        stoppers: [],  // 在途投递的「立即释放」回调，见 underGate()
        startedAt: 0,  // 本页池第一次投识别的时刻（利用率的分母）
        t0: 0,         // 建池起点，只用来算 loadMs
        loadMs: 0,     // 建一次池花掉的毫秒（加档要把这笔时间赚回来才算数）
        jsLoaded: false,

        count: function () { return this.ws.length; },

        // 在途数减一。取消时 stop() 已经把 loads 清空了，被闸门放掉的那批回调
        // 迟一步才落地 —— 不判长度就会在空数组上写出 NaN，下次挑 worker 全乱。
        decr: function (k) {
            if (this.loads.length > k) this.loads[k]--;
        },

        mkWorker: function () {
            return window.Tesseract.createWorker(OCR_LANG, 1, {
                langPath: OCR_LANGPATH,
                corePath: OCR_CORE,
                workerPath: OCR_WORKER,
                logger: function () {}
            });
        },

        // tesseract.js 7 的 terminate() 是**硬杀**（库里的优雅退出那段被注释掉了），
        // worker 一死，它的 onmessage 再也不会触发 ⇒ 在途的 recognize 承诺永久挂起。
        // 而「取消生成」正是靠终止 worker 来停工的，所以任何等识别结果的 await
        // 都必须过这道门：停池时统一 reject，await 才能在毫秒级落定。
        // 不过门的话就是真机反馈的那个现象 —— 状态语卡在「等待剩余 N 页」、按钮也回不来。
        underGate: function (p) {
            var self = this;
            return new Promise(function (res, rej) {
                var settled = false;
                function unhook() {
                    var k = self.stoppers.indexOf(release);
                    if (k >= 0) self.stoppers.splice(k, 1);
                }
                function release(e) {
                    if (settled) return;
                    settled = true; unhook(); rej(e);
                }
                self.stoppers.push(release);
                p.then(function (v) {
                    if (settled) return;
                    settled = true; unhook(); res(v);
                }, release);
            });
        },

        ensure: function () {
            var self = this;
            if (this.ws.length) return Promise.resolve(this.ws);
            return this.stop().then(function () {
                if (self.jsLoaded && !window.Tesseract) self.jsLoaded = false;
                if (self.jsLoaded) return;
                return loadScript(OCR_JS, OCR_JS_SRI).then(function () {
                    if (!window.Tesseract || !window.Tesseract.createWorker) {
                        throw new Error('OCR 运行时加载后仍不可用');
                    }
                    self.jsLoaded = true;
                });
            }).then(function () {
                var n = OCR_WORKERS, jobs = [], i;
                self.t0 = Date.now();
                for (i = 0; i < n; i++) jobs.push(self.mkWorker());
                // 并行创建（省启动时间），但容许部分失败：能起几个算几个
                return Promise.all(jobs.map(function (p) {
                    return p.then(function (w) { return w; }, function (e) { return e; });
                }));
            }).then(function (rs) {
                var good = [], bad = null, i;
                for (i = 0; i < rs.length; i++) {
                    if (rs[i] && typeof rs[i].recognize === 'function') good.push(rs[i]);
                    else if (!bad) bad = rs[i];
                }
                if (!good.length) {
                    throw (bad instanceof Error) ? bad : new Error('OCR worker 创建失败');
                }
                self.ws = good;
                self.tails = good.map(function () { return Promise.resolve(); });
                self.loads = good.map(function () { return 0; });
                self.busy = good.map(function () { return 0; });
                self.startedAt = 0;
                self.loadMs = Date.now() - self.t0;
                return good;
            });
        },

        // 动态加档：往池里再建 n 个识别器。已有的 worker 和它们的队列不受影响，
        // 新 worker 排到自己那条空尾巴上，从下一页开始分货。同样容许部分失败。
        grow: function (n) {
            var self = this;
            if (!this.ws.length || n <= 0) return Promise.resolve(0);
            var jobs = [], i;
            for (i = 0; i < n; i++) jobs.push(self.mkWorker());
            return Promise.all(jobs.map(function (p) {
                return p.then(function (w) { return w; }, function () { return null; });
            })).then(function (rs) {
                var added = 0;
                for (var j = 0; j < rs.length; j++) {
                    if (rs[j] && typeof rs[j].recognize === 'function') {
                        self.ws.push(rs[j]);
                        self.tails.push(Promise.resolve());
                        self.loads.push(0);
                        self.busy.push(0);
                        added++;
                    }
                }
                return added;
            });
        },

        // 池利用率 = Σ每个识别器的忙时 ÷（识别器数 × 从首次投递到现在的墙钟时间）。
        // 接近 1 ⇒ 识别器全程排满，加一个就能立刻分到货；
        // 明显低于 1 ⇒ 是主线程合成喂不上来，加 worker 只会白占内存。
        util: function () {
            var W = this.ws.length, s = 0, i;
            if (!W || !this.startedAt) return 0;
            var el = Date.now() - this.startedAt;
            if (el <= 0) return 0;
            for (i = 0; i < W; i++) s += (this.busy[i] || 0);
            return s / (W * el);
        },

        // 动态加档的观测量：识别器数 / 池利用率 / 单页均摊毫秒 / 在途页数（done = 已完成的页数）
        stats: function (done) {
            var W = this.ws.length, s = 0, i;
            for (i = 0; i < W; i++) s += (this.busy[i] || 0);
            // busyMs = 所有识别器累计真正在识别的毫秒；windowMs = 从首次投递到现在的墙钟。
            // 两者相除就是「实际只用了几个识别器」—— 加档值不值得，看这个数，不看核数。
            // queued = 压在池里的页数（含正在识别的）：还有页在排队 ⇒ 不是「有货没人做」，
            // 而是「有人不够」，这是比利用率更硬地指向「该加人」的信号。
            return { W: W, u: this.util(), busyMs: s, queued: this.queued(),
                     windowMs: this.startedAt ? Date.now() - this.startedAt : 0,
                     pageMs: done > 0 ? s / done : 0 };
        },

        // 在途页数：现成的 loads 求和就是，不需要另设计数器（提交时 +1、结果落地时 -1）
        queued: function () {
            var s = 0, i;
            for (i = 0; i < this.loads.length; i++) s += this.loads[i];
            return s;
        },

        // 投递一页（立刻返回，不等结果）。挑在途任务最少的 worker。
        submit: function (blob) {
            var self = this, ws = this.ws;
            if (!ws.length) return Promise.reject(new Error('OCR 尚未就绪'));
            if (!this.startedAt) this.startedAt = Date.now();
            var k = 0, i;
            for (i = 1; i < ws.length; i++) if (this.loads[i] < this.loads[k]) k = i;
            this.loads[k]++;
            var w = ws[k];
            var run = this.tails[k].then(function () {
                var t = Date.now();
                return w.recognize(blob, {}, { blocks: true }).then(function (r) {
                    self.busy[k] = (self.busy[k] || 0) + (Date.now() - t);
                    return r;
                });
            });
            // 队列尾吞掉本次错误，单页失败不会卡住整条队
            this.tails[k] = run.then(function () {}, function () {});
            return this.underGate(run).then(function (r) {
                self.decr(k);
                return parseBlocks(r);
            }, function (e) {
                self.decr(k);
                throw e;
            });
        },

        // 用指定分页模式投递一页（同样走工作池，可多页并行）。
        // PSM 是**按 worker** 设的，且排在同一个 worker 的串行队尾上，
        // 所以改完模式再改回来只影响自己这一格，不会串到别的页。
        submitPsm: function (blob, psm) {
            var self = this, ws = this.ws;
            if (!ws.length) return Promise.reject(new Error('OCR 尚未就绪'));
            var k = 0, i;
            for (i = 1; i < ws.length; i++) if (this.loads[i] < this.loads[k]) k = i;
            this.loads[k]++;
            var w = ws[k];
            var run = this.tails[k].then(function () {
                var t = Date.now();
                return w.setParameters({ tessedit_pageseg_mode: psm }).then(function () {
                    return w.recognize(blob, {}, { blocks: true });
                }).then(function (r) {
                    self.busy[k] = (self.busy[k] || 0) + (Date.now() - t);
                    return w.setParameters({ tessedit_pageseg_mode: '3' }).then(
                        function () { return r; }, function () { return r; });
                });
            });
            this.tails[k] = run.then(function () {}, function () {});
            return this.underGate(run).then(function (r) {
                self.decr(k);
                return parseBlocks(r);
            }, function (e) {
                self.decr(k);
                throw e;
            });
        },

        stop: function () {
            var ws = this.ws, st = this.stoppers;
            this.ws = []; this.tails = []; this.loads = [];
            this.busy = []; this.stoppers = []; this.startedAt = 0;
            // 先把所有在途的 await 放掉，再去杀 worker。顺序反了就不行：
            // worker 被硬杀之后再也没有回音，那些承诺会一直挂着（取消卡死的根因）。
            for (var i = 0; i < st.length; i++) st[i](new Error('已停止'));
            if (!ws.length) return Promise.resolve();
            return Promise.all(ws.map(function (w) {
                try { return Promise.resolve(w.terminate()).then(function () {}, function () {}); }
                catch (e) { return null; }
            })).then(function () {});
        }
    };

    /* 动态加档的推演 —— 抽成纯函数，好离线标定（tools/test-ocr-pool.js 直接喂数字判对错）。
       u=池利用率 W=现有识别器 pageMs=单页均摊毫秒 remain=还没出结果的页数
       loadMs=建一次池的耗时 fails=已出现的识别失败数 queued=当下压在池里的页数
       「该加人」有两个信号，满足其一即可：
         · 利用率高（u ≥ OCR_UTIL_ESC）：识别器全程排满；
         · 队列深（queued ≥ 每格 OCR_QUEUE_ESC 页）：有货没人做，加一个立刻分到货。
       第二个信号是必需的 —— 真机实测证明**利用率爬得慢**：前面几页要等建池、等首图，
       池常常饿着，等它爬到 0.85 已经没有加档的余地了；而那台平板收尾实测
       「3 个识别器用上 2.8 个」（§11.13），池其实是满的，早期读数骗人。
       三个否决条件：识别没排在合成前面／加了也赚不回建池时间／已经有 worker 出事
       （低内存平板上被杀掉的就是这种信号 —— 这时再加只会更糟）。 */
    function planScale(u, W, pageMs, remain, loadMs, fails, queued) {
        if (!OCR_AUTO_SCALE || fails > 0 || W < 1 || pageMs <= 0) return 0;
        var want = Math.min(ocrCeilFor(OCR_CORES, W), W + (OCR_CORES >= 12 ? 2 : 1));
        var busy = u >= OCR_UTIL_ESC || (queued || 0) >= OCR_QUEUE_ESC * W;
        if (want <= W || !busy || remain <= want) return 0;
        // 加档省下的是「剩下这些页」的时间；实测并行是亚线性的，所以打个折再比成本。
        var save = remain * pageMs * (1 / W - 1 / want) * OCR_SCALE_EFF;
        return save > loadMs * OCR_PAYBACK ? want - W : 0;
    }

    // 逐行过滤：留下正文，丢掉公式行与图形噪声。
    // 实测依据：同一页正文行置信度 ≥84，公式行 ≤70，两者分布明显分离。
    var MATH_CHARS = '=+-*/^<>()±×÷≠≤≥≈∏∑∫√∂∞→←↔⟨⟩{}[]|~_';

    function keepLine(l, mode) {
        var t = String(l.text || '').trim();
        if (mode === 'all') return t.length >= 2 && l.conf >= 40;
        if (t.length < 3) return false;
        if (l.conf < 70) return false;
        var ns = t.replace(/\s/g, '');
        if (!ns.length) return false;

        var letters = 0, alnum = 0, ops = 0, i, ch;

        // 含汉字的行走中文判据；**不含汉字时下面这段一行都不执行**，
        // 英文的门槛与判据保持原样 —— 这是「加中文不影响英文」的结构性保证。
        var ncjk = cjkLen(ns);
        if (ncjk) {
            // 汉字本身就是有效内容，不能按拉丁字母数卡。分母里把汉字剔掉再数拉丁，
            // 否则「对于 ideal gas 而言」这种混排行会因为汉字占了分母而被误丢。
            var body = ns.replace(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g, '');
            var nb = 0;
            for (i = 0; i < body.length; i++) if (/[A-Za-z0-9]/.test(body.charAt(i))) nb++;
            for (i = 0; i < t.length; i++) if (MATH_CHARS.indexOf(t.charAt(i)) >= 0) ops++;
            if ((ncjk + nb) / ns.length < 0.62) return false;    // 符号占比过高（公式/装饰行）
            if (ops / (ncjk + nb) > 0.25) return false;          // 数学符号密集 → 公式行
            return true;
        }

        for (i = 0; i < ns.length; i++) {
            ch = ns.charAt(i);
            if (/[A-Za-z]/.test(ch)) { letters++; alnum++; }
            else if (/[0-9]/.test(ch)) alnum++;
        }
        for (i = 0; i < t.length; i++) if (MATH_CHARS.indexOf(t.charAt(i)) >= 0) ops++;

        if (alnum / ns.length < 0.62) return false;              // 符号比过高
        if (letters < 8 && !(letters >= 4 && letters / ns.length >= 0.8)) return false;
        if (ops / letters > 0.25) return false;                  // 数学符号密集 → 公式行
        return true;
    }

    /* =========================================================
       书签（outline）：从候选页的 OCR 行里认出小节标题

       判定用的是模板槽位，不是「字号大 + 行数少」：实测「行数少 + 字大」
       在真实 61 页上会误伤 4 页公式页/图注页（p06/p14/p15/p58），而标题行
       的 y0/页高 在六个小节页上是同一个值。编号行与标题第二行按**相对偏移**
       找，这样换一套模板（槽位整体平移）时三条线一起跟着走。
       ========================================================= */

    var KICK_OFF = 0.213;           // 编号行比标题行高 0.588-0.375
    var SUB_OFF = 0.087;            // 标题第二行比第一行低 0.675-0.588
    var RX_CAPTION = /^(figure|table)\b/i;
    var RX_CHAPTER = /^chapter\s+\d+/i;
    /* 正文页里的「段首小标题」样式：DEFINITION / THEOREM 这类词开头的大写行。
     * 实测 ch07 有两页（DEFINITION 页、THEOREM 4 页）整页只有几行、且首行居中，
     * 光靠「居中 + 行数少 + 槽位」挡不住，必须按词挡。 */
    var RX_RUNIN = /^(figure|table|definition|theorem|example|lemma|corollary|proposition|proof|exercise|equation|note|remark|review|copyright)\b/i;
    /* 真标题不带句末句号（三章 25 个真标题页里 0 例外），而正文整句即使恰好居中也不会
     * 以句号消失。实测 ch07 第 65 页那句 "…Newton's Law of Cooling." 就是靠这条挡掉。 */
    var RX_SENTENCE = /[.!?;]\s*$/;

    function dividerFromLines(lines, W, H, slot) {
        var txt = [], i, l;
        for (i = 0; i < lines.length; i++) {
            l = lines[i];
            if ((l.x1 - l.x0) >= W * DECO_W) continue;               // 整幅宽的是色带伪影
            if (l.conf < LINE_MIN_CONF) continue;
            if ((l.y1 - l.y0) < W * LINE_MIN_H) continue;
            txt.push(l);
        }
        if (!txt.length || txt.length > BAND_MAX) return null;
        for (i = 0; i < txt.length; i++) if (RX_RUNIN.test(txt[i].text.trim())) return null;

        function at(off) {
            var out = [];
            for (var j = 0; j < txt.length; j++) {
                var b = txt[j];
                if (Math.abs((b.y0 / H) - (slot + off)) > SLOT_TOL) continue;
                if (Math.abs((b.x0 + b.x1) / 2 - W / 2) / W >= CENTER_TOL) continue;
                out.push(b);
            }
            return out.sort(function (a, c) { return a.y0 - c.y0; });
        }
        var title = at(0);
        if (!title.length) return null;
        /* 换行的标题不靠固定偏移找：从第一行往下，凡是「紧邻的居中行」都算同一块标题。
         * 固定 SUB_OFF 一旦槽位学偏就正好躲开真第二行（上面 0.609 那个事故），
         * 而且天然只支持两行；实测有三行标题。 */
        var sub = [], lastY = title[title.length - 1].y0 / H;
        for (;;) {
            var nxt = null;
            for (var j2 = 0; j2 < txt.length; j2++) {
                var bb2 = txt[j2], yy = bb2.y0 / H;
                if (yy - lastY <= 0.005 || yy - lastY > SUB_GAP) continue;
                if (Math.abs((bb2.x0 + bb2.x1) / 2 - W / 2) / W >= CENTER_TOL) continue;
                if (!nxt || yy < nxt.y0 / H) nxt = bb2;
            }
            if (!nxt) break;
            sub.push(nxt); lastY = nxt.y0 / H;
        }
        var kick = at(-KICK_OFF);
        var clean = function (arr) {
            return arr.map(function (b) { return String(b.text).replace(/\s+/g, ' ').trim(); })
                .join(' ').trim();
        };
        var t = clean(title.concat(sub)), k = clean(kick);
        if (!t || RX_SENTENCE.test(t)) return null;
        var kc = 0, kn = 0;
        for (i = 0; i < kick.length; i++) { kc += kick[i].conf; kn++; }
        return { text: t, kicker: k, kickConf: kn ? kc / kn : 0,
                 level: RX_CHAPTER.test(k) ? 1 : 2 };
    }

    /* 编号读数解析。置信度门槛比正文低（KICK_MIN_CONF=60）—— 大号孤立数字
     * 的 conf 天然偏低（实测 67~93），用 85 会白扔掉 3 页。 */
    function parseKicker(text, conf) {
        var s = String(text || '').replace(/\s+/g, ' ').trim();
        if (!s || conf < KICK_MIN_CONF) return null;
        var ch = s.match(/^chapter\s+(\d+)/i);
        if (ch) return { kind: 'chapter', major: +ch[1], minor: 0 };
        var m = s.match(/(\d+)\.(\d+)/);
        if (m) return { kind: 'section', major: +m[1], minor: +m[2] };
        var half = s.match(/^(\d+)\.?[^0-9]*$/);
        if (half) return { kind: 'partial', major: +half[1], minor: 0 };
        return null;
    }

    /* 从补识别的结果里**只取编号那一行**。
     * 不能直接套 dividerFromLines：稀疏模式（PSM 11）会把整页拆得更多，实测每页多吐
     * 若干碎行，「文本带 ≤ BAND_MAX」这道整页门槛会把补识别结果整个否掉 ——
     * ch07 第 67 页的 7.5 就是这么丢的。页面是不是标题页已经由主识别那轮判定过了，
     * 这一趟只负责读数，所以只按槽位取行即可。 */
    function kickerFromLines(lines, W, H, slot) {
        var best = null, i;
        for (i = 0; i < lines.length; i++) {
            var l = lines[i];
            if ((l.x1 - l.x0) >= W * DECO_W) continue;
            if (Math.abs(l.y0 / H - (slot - KICK_OFF)) > SLOT_TOL) continue;
            if (Math.abs((l.x0 + l.x1) / 2 - W / 2) / W >= CENTER_TOL) continue;
            if ((l.y1 - l.y0) < W * LINE_MIN_H) continue;
            var t = String(l.text || '').replace(/\s+/g, ' ').trim();
            if (!t) continue;
            if (!best || t.length > best.text.length) best = { kicker: t, kickConf: l.conf };
        }
        return best;
    }

    /* 序列裁决：形状与置信度都过关的读数，仍可能是**错读**（实测 ch07 第 104 页
     * 把 7.7 读成 7.1，conf 83 —— 单看这一行毫无破绽）。但同章小节号必须随页序
     * 严格递增，重复/倒退即说明这一行不可信，降级为「无有效读数」再走缺口推断。
     * 推断只在缺口唯一时动手：前 7.6 后 7.8 且中间只有这一页 ⇒ 7.7。
     * 拿不准就留空 —— 少一个编号比错一个编号好。 */
    function resolveSections(items) {
        var i, major = 0, tally = {};
        for (i = 0; i < items.length; i++) {
            items[i].p = parseKicker(items[i].kicker, items[i].kickConf);
            if (items[i].p && items[i].p.kind === 'chapter') { major = items[i].p.major; continue; }
            if (items[i].p && items[i].p.kind === 'section')
                tally[items[i].p.major] = (tally[items[i].p.major] || 0) + 1;
        }
        if (!major) {
            for (var m in tally) if (!major || tally[m] > tally[major]) major = +m;
        }
        if (!major) {
            return items.map(function (it) {
                return { page: it.page, title: it.text, level: it.level };
            });
        }
        var last = 0;
        for (i = 0; i < items.length; i++) {
            var p = items[i].p;
            if (p && p.kind === 'section' && (p.major !== major || p.minor <= last)) {
                items[i].p = { kind: 'wrong', major: major };      // 重复或倒退 ⇒ 不可信
            } else if (p && p.kind === 'section') last = p.minor;
        }
        return items.map(function (it, idx) {
            var p = it.p;
            if (p && p.kind === 'chapter')
                return { page: it.page, title: 'Chapter ' + major + ' ' + it.text, level: 1 };
            if (p && p.kind === 'section')
                return { page: it.page, title: major + '.' + p.minor + ' ' + it.text, level: 2 };
            var prev = null, next = null;
            for (i = idx - 1; i >= 0; i--)
                if (items[i].p && items[i].p.kind === 'section') { prev = items[i].p; break; }
            for (i = idx + 1; i < items.length; i++)
                if (items[i].p && items[i].p.kind === 'section') { next = items[i].p; break; }
            var guess = 0;
            var prevChap = idx > 0 && items[idx - 1].p && items[idx - 1].p.kind === 'chapter';
            if (prevChap && next && next.minor === 2) guess = 1;
            else if (prev && next && next.minor - prev.minor === 2) guess = prev.minor + 1;
            if (guess && (!p || p.major === major))
                return { page: it.page, title: major + '.' + guess + ' ' + it.text, level: 2 };
            return { page: it.page, title: it.text, level: p && p.kind === 'chapter' ? 1 : 2 };
        });
    }

    // 章页作一级、其下小节作二级；没有章页就全部平铺一级
    function buildOutline(pages, slot) {
        var items = [], i;
        for (i = 0; i < pages.length; i++) {
            var d = pages[i].divider;
            if (!d) continue;
            items.push({ page: i + 1, text: d.text, kicker: d.kicker,
                         kickConf: d.kickConf, level: d.level });
        }
        if (!items.length) return [];
        var out = resolveSections(items);
        var hasChapter = out.some(function (o) { return o.level === 1; });
        if (!hasChapter) out.forEach(function (o) { o.level = 1; });
        else if (out[0].level !== 1) out[0].level = 1;      // 章页之前的小节提为一级
        // 误检兜底：一份课件不该有超过三成页是标题页
        if (out.length > Math.max(3, pages.length * 0.3)) return [];
        return out;
    }

    /* =========================================================
       手写 PDF
       - 每页一个 DCTDecode 图片对象，JPEG 原始字节直接内联
       - 文字层用 3 Tr（不可见渲染）叠加，不嵌入字体：
         西文走 Helvetica / WinAnsiEncoding，任何阅读器都能抽取与搜索
       - 逐「词」定位，而不是逐行：每个词按自己的 OCR 框落位、按自身
         自然宽度算 Tz，因此不会出现整行累积漂移
       ========================================================= */

    // 从 JPEG 字节里读真实宽高（编码器可能对齐尺寸，不能想当然）。
    function jpegSize(b) {
        var i = 2;
        while (i + 9 < b.length) {
            if (b[i] !== 0xFF) { i++; continue; }
            var mk = b[i + 1];
            if (mk === 0xD8 || mk === 0x01 || (mk >= 0xD0 && mk <= 0xD7)) { i += 2; continue; }
            var len = (b[i + 2] << 8) | b[i + 3];
            if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
                return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
            }
            i += 2 + len;
        }
        return null;
    }

    function asciiBytes(s) {
        var b = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
        return b;
    }

    // Helvetica 标准字宽（单位 1/1000 em，对应 ASCII 32..126）。
    // 逐词定位必须用真实字宽算自然宽度，否则 Tz 会算错、选中框对不齐。
    // CJK 判定。不带 g：.test 用在无 g 的正则上才没有 lastIndex 状态。
    var RX_CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
    function isCjk(ch) { return RX_CJK.test(ch); }
    function cjkLen(s) {
        var n = 0, i;
        for (i = 0; i < s.length; i++) if (isCjk(s.charAt(i))) n++;
        return n;
    }

    var HELV_W = [
        278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
        1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
        333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
        556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
    ];

    function helvWidth(ch) {
        var c = ch.charCodeAt(0);
        if (isCjk(ch)) return 1000;                   // 汉字全宽：1000/1000 em
        return (c >= 32 && c <= 126) ? HELV_W[c - 32] : 556;
    }

    // OCR 偶尔吐出花式标点/箭头；WinAnsiEncoding 只能表示 Latin-1，
    // 先把常见的换回 ASCII，其余不可表示的字符直接丢弃（保证抽取出来的文字干净）。
    var PUNCT = {
        '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201B': "'",
        '\u201C': '"', '\u201D': '"', '\u201E': '"',
        '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-',
        '\u2015': '-', '\u2212': '-', '\u00AD': '',
        '\u2026': '...', '\u2022': '\u00B7', '\u00A0': ' ', '\u2032': "'", '\u2033': '"'
    };

    function toLatin1(s) {
        var out = '', i, ch, c;
        for (i = 0; i < s.length; i++) {
            ch = s.charAt(i);
            c = ch.charCodeAt(0);
            if (c === 9 || c === 32) { out += ' '; continue; }
            if (c < 32 || c === 127) continue;                  // 控制字符
            if (c < 127 || (c >= 160 && c <= 255)) { out += ch; continue; }
            if (PUNCT[ch] !== undefined) { out += PUNCT[ch]; continue; }
        }
        return out;
    }

    function escLiteral(s) {
        var o = '', i, ch, c;
        for (i = 0; i < s.length; i++) {
            ch = s.charAt(i);
            c = s.charCodeAt(i);
            if (ch === '\\' || ch === '(' || ch === ')') o += '\\' + ch;
            else if (c < 32 || c > 126) o += '\\' + ('000' + c.toString(8)).slice(-3);
            else o += ch;
        }
        return o;
    }

    // 一个词的「自然宽度」（pt）：Helvetica 各字宽之和 × 字号 / 1000
    function naturalWidth(text, fsz) {
        var u = 0, i;
        for (i = 0; i < text.length; i++) u += helvWidth(text.charAt(i));
        return u * fsz / 1000;
    }

    // 取垂直方向的排版参数。
    // 实测（61 页 274 行逐行量过）：tesseract 行框上沿只比真实墨迹顶低约 1.7% 行框高，
    // 下沿比墨迹底多出约 3.8%，墨迹高 ≈ 0.945 倍行框高 —— 行框其实相当紧。
    // 阅读器画选中框用的是字体度量：Helvetica 在 pdf.js 里是 ascent 0.718 / descent 0.207
    //（合计 0.925em，已用真实截图反推核对过）。所以取
    //   字号 = 墨迹高 / 0.925、基线 = 墨迹顶下方 0.718em
    // 则选中框上下沿正好落在墨迹顶与墨迹底上。
    function lineMetrics(L, sc, dy, ih) {
        var boxH = (L.y1 - L.y0) * sc;
        if (!(boxH > 0)) return null;
        var fsz = boxH * 0.945 / 0.925;
        if (!(fsz > 0)) return null;
        return {
            fsz: fsz,
            baseY: dy + (ih - (L.y0 + 0.017 * (L.y1 - L.y0))) * sc - 0.718 * fsz
        };
    }

    // 一个 OCR 词切成「拉丁段 / 汉字段」交替的连续片段。
    // 拉丁段在这里就过 toLatin1（它是逐字符独立的，所以纯英文词的结果与旧版逐字相同），
    // 汉字段原样留着 —— 它们走 Type0/Identity-H 那条路，不经 WinAnsi。
    function prepRuns(s) {
        var runs = [], i, ch, cj, out2, cur = '', curCjk = null;
        for (i = 0; i < s.length; i++) {
            ch = s.charAt(i);
            cj = isCjk(ch);
            out2 = cj ? ch : toLatin1(ch);
            if (!out2) continue;
            if (cur && cj === curCjk) cur += out2;
            else { if (cur) runs.push({ s: cur, cjk: curCjk }); cur = out2; curCjk = cj; }
        }
        if (cur) runs.push({ s: cur, cjk: curCjk });
        return runs;
    }

    // 符号密度过高的拉丁段不进文字层。实测：δQ→"5Q"、ΔH→"AH" 这类错字**没有任何模型档位能修**
    // （chi_sim fast/standard/best_int 三档全错成一样的；只有 grc 吐得出真 δ，但它不认中文、
    // 还把 Q 读成 α），词级置信度也挡不住（"8Q"@89 与对的词一样高）。
    // 既然修不好，就别把错的写进可搜索层 —— 与 keepLine 挡公式行同一个原则。
    function symbolDense(s) {
        var letters = 0, ops = 0, i, ch;
        for (i = 0; i < s.length; i++) {
            ch = s.charAt(i);
            if (/[A-Za-z]/.test(ch)) letters++;
            // 括号是普通排版，不是数学符号 —— 否则 "(a)" 这种图标签会被一起丢掉
            else if (ch !== '(' && ch !== ')' && MATH_CHARS.indexOf(ch) >= 0) ops++;
        }
        if (!letters) return ops > 0;
        // 至少要两个符号、且符号多于字母，才算「符号汤」。
        // 只按比例卡会把 x=3 这种本来认对的简式一起丢掉（一个字母配一个符号就超阈值）。
        return ops >= 2 && ops / letters > 0.5;
    }

    function textLayer(p, sc, dx, dy, CJ) {
        var lines = p.lines || [];
        if (!lines.length) return '';
        if (!CJ) CJ = { m: {}, n: 0 };         // 单独调用（测试里）也要能出中文
        var out = 'BT\n3 Tr\n';
        var lastF = 0, lastTz = 100, lastFont = '';

        function codeOf(ch) {
            var c = CJ.m[ch];
            if (c === undefined) c = CJ.m[ch] = ++CJ.n;   // 从 1 起，0 留给 .notdef
            return c;
        }
        function hexRun(s) {
            var h = '', i;
            for (i = 0; i < s.length; i++) {
                h += ('000' + codeOf(s.charAt(i)).toString(16)).slice(-4);
            }
            return '<' + h + '>';
        }
        function useFont(f, fsz) {
            if (lastFont === f && Math.abs(fsz - lastF) <= 0.01) return;
            out += '/' + f + ' ' + fsz.toFixed(2) + ' Tf\n';
            lastFont = f; lastF = fsz;
        }

        for (var li = 0; li < lines.length; li++) {
            var L = lines[li];
            var m = lineMetrics(L, sc, dy, p.h);
            if (!m) continue;

            useFont('F1', m.fsz);

            var ws = L.words || [];
            var lineHasCjk = cjkLen(String(L.text || '')) > 0, zc;
            if (!lineHasCjk) {
                for (zc = 0; zc < ws.length; zc++) {
                    if (cjkLen(String(ws[zc].text || ''))) { lineHasCjk = true; break; }
                }
            }
            // chi_sim 常把汉字一个一个字切成独立 word。逐词发会被阅读器按间隙补成「热 力 学」，
            // 短语就搜不到；但**把整段并成一个 Tj 会毁掉几何** —— 实测真课件上一行中文被均分成
            // 等差 88px 的格子，每个字偏几十像素、字宽还被拉到 297%（用户报的「透明文字整体偏移」就是这个）。
            // 所以只并**真的挨在一起**的字：下一个字的左边界落在「当前字右边界 + 不足半个字宽」以内才并，
            // 一旦有空隙就断段，各段用自己的真实词框落位。
            var segs = [], si0;
            for (si0 = 0; si0 < ws.length; si0++) {
                var w0 = ws[si0];
                var t0 = String(w0.text || '').trim();
                if (!t0) continue;
                var cj0 = isCjk(t0.charAt(0));
                var cw = segs[segs.length - 1];
                if (cj0 && cw && cw.cjk) {
                    // 半个「字」宽 —— 必须按**上一个字自己的**宽度算。
                    // 之前用整段跨度（cw.x1-cw.x0）当字宽，段越长容差越大，
                    // 于是一路并成整行、又退回均分 —— 用户复测的「水平偏移」就是这个。
                    var last = cw.parts[cw.parts.length - 1];
                    var adv = last.x1 - last.x0;
                    if (adv > 0 && w0.x0 - last.x1 <= adv * 0.5) {
                        cw.parts.push(w0); cw.x1 = w0.x1;
                        continue;
                    }
                }
                segs.push({ cjk: cj0, x0: w0.x0, x1: w0.x1, parts: [w0] });
            }

            for (var wi = 0; wi < segs.length; wi++) {
                var seg = segs[wi];
                var boxW = (seg.x1 - seg.x0) * sc;
                if (!(boxW > 0)) continue;
                var pi2, natAll = 0;
                for (pi2 = 0; pi2 < seg.parts.length; pi2++) {
                    seg.parts[pi2]._runs = prepRuns(String(seg.parts[pi2].text || '').trim());
                    for (var rr = 0; rr < seg.parts[pi2]._runs.length; rr++)
                        natAll += naturalWidth(seg.parts[pi2]._runs[rr].s, m.fsz);
                }
                if (!(natAll > 0)) continue;

                // 逐词定位后内容流里没有空格字符，阅读器只能靠「间隙」猜词边界，
                // 字号一大就会猜错（实测曾抽成 "differentialequation"）。
                // 词边界 OCR 本来就是知道的，所以直接按它的词序列补空格，不靠猜：
                // 每个非句尾的词都带一个尾随空格，抽取出来就是原文的空格。
                // 汉字例外 —— 中文词之间不该有空格，补了抽出来就是「内 能 增 量」。
                var x = dx + seg.x0 * sc;
                for (pi2 = 0; pi2 < seg.parts.length; pi2++) {
                    var runs = seg.parts[pi2]._runs;
                    for (var ri = 0; ri < runs.length; ri++) {
                        var r = runs[ri];
                        var nat = naturalWidth(r.s, m.fsz);
                        var rw = boxW * nat / natAll;
                        var tail = (!r.cjk && (ri < runs.length - 1 || pi2 < seg.parts.length - 1 ||
                                               wi < segs.length - 1)) ? ' ' : '';
                        if (!(nat > 0) || !(rw > 0)) { x += rw; continue; }
                        // 符号段照样占位（否则后面的字会跟着挪位），只是不写进层里。
                        // 只管**含汉字的行**：纯英文行里 keepLine 已经把公式行整行挡掉了，
                        // 能活下来的英文行都是干净的 —— 在那儿丢符号段，实测丢的全是认对的字
                        // （61 页样本 5,762 个字符、1.7%，收益 0）。
                        if (!r.cjk && lineHasCjk && symbolDense(r.s)) { x += rw; continue; }
                        useFont(r.cjk ? 'F2' : 'F1', m.fsz);
                        var tzW = Math.max(20, Math.min(500, rw / nat * 100));
                        out += '1 0 0 1 ' + x.toFixed(2) + ' ' + m.baseY.toFixed(2) + ' Tm\n';
                        if (Math.abs(tzW - lastTz) > 0.5) {
                            out += tzW.toFixed(1) + ' Tz\n';
                            lastTz = tzW;
                        }
                        out += (r.cjk ? hexRun(r.s) : '(' + escLiteral(r.s + tail) + ')') + ' Tj\n';
                        x += rw;
                    }
                }
            }
        }
        return out + 'ET\n';
    }

    // 书签标题用 UTF-16BE 十六进制字面量：大纲是元数据、不画字形，所以不受
    // 「隐形文字层只能用 Helvetica/WinAnsi」的限制，中文标题也能正常显示。
    function pdfHexText(s) {
        var out = 'FEFF', i, c;
        for (i = 0; i < s.length; i++) {
            c = s.charCodeAt(i) & 0xFFFF;
            out += ('000' + c.toString(16)).slice(-4);
        }
        return '<' + out + '>';
    }

    // 上一次导出真正进了文字层的**不同汉字数**（0 = 这趟没有中文）。
    // 诊断里要能回答「中文到底进没进层」，否则「中文页搜不到」只能靠猜。
    var LAST_CJK = 0;

    function buildPdfBlob(pages, pageW, pageH, fit, outline) {
        var N = pages.length;
        var parts = [], size = 0, offsets = [];
        function put(x) {
            var b = (typeof x === 'string') ? asciiBytes(x) : x;
            size += (b && typeof b.size === 'number') ? b.size : b.length;
            parts.push(b);
        }

        var OL = outline || [];
        /* 中文（Type0/Identity-H 那一组）只在**真的出现汉字时**才导出，并且编号排在所有
         * 既有对象之后 —— 纯英文课件的字节流因此与加中文之前逐字相同，回归测试能直接证这点。 */
        var CJ = { m: {}, n: 0 };
        var needCjk = false, np, nl2, nw2;
        for (np = 0; np < N && !needCjk; np++) {
            var ls2 = pages[np].lines || [];
            for (nl2 = 0; nl2 < ls2.length && !needCjk; nl2++) {
                var wsl = ls2[nl2].words || [];
                for (nw2 = 0; nw2 < wsl.length; nw2++) {
                    if (cjkLen(String(wsl[nw2].text || ''))) { needCjk = true; break; }
                }
            }
        }
        var CJK_BASE = 3 + 3 * N + (OL.length ? 1 + OL.length : 0) + 1;

        /* 对象编号：1 目录 / 2 页树 / 3 Helvetica / 每页 3 个（页 / 内容流 / 图片）
         * / 有书签时再追加 1 个 Outlines 字典 + 每条书签 1 个 / 有中文时追加 4 个字体对象 */
        var total = 3 + 3 * N + (OL.length ? 1 + OL.length : 0) + (needCjk ? 4 : 0), pi;
        var OL_ROOT = 3 + 3 * N + 1;

        put('%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n');

        offsets[1] = size;
        put('1 0 obj\n<< /Type /Catalog /Pages 2 0 R' +
            (OL.length ? ' /Outlines ' + OL_ROOT + ' 0 R /PageMode /UseOutlines' : '') +
            ' >>\nendobj\n');

        var kids = [];
        for (pi = 0; pi < N; pi++) kids.push((4 + 3 * pi) + ' 0 R');
        offsets[2] = size;
        put('2 0 obj\n<< /Type /Pages /Count ' + N + ' /Kids [' + kids.join(' ') + '] >>\nendobj\n');

        offsets[3] = size;
        put('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica ' +
            '/Encoding /WinAnsiEncoding >>\nendobj\n');

        for (pi = 0; pi < N; pi++) {
            var p = pages[pi];
            var sc = Math.min(pageW * fit / p.w, pageH * fit / p.h);
            var dw = p.w * sc, dh = p.h * sc;
            var dx = (pageW - dw) / 2, dy = (pageH - dh) / 2;

            var content = 'q ' + dw.toFixed(2) + ' 0 0 ' + dh.toFixed(2) + ' ' +
                          dx.toFixed(2) + ' ' + dy.toFixed(2) + ' cm /Im0 Do Q\n' +
                          textLayer(p, sc, dx, dy, CJ);

            var pageNum = 4 + 3 * pi, contNum = pageNum + 1, imgNum = pageNum + 2;

            offsets[pageNum] = size;
            put(pageNum + ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
                pageW.toFixed(2) + ' ' + pageH.toFixed(2) + '] /Resources << /XObject << /Im0 ' +
                imgNum + ' 0 R >> /Font << /F1 3 0 R' +
                (needCjk ? ' /F2 ' + CJK_BASE + ' 0 R' : '') + ' >> >> /Contents ' +
                contNum + ' 0 R >>\nendobj\n');

            offsets[contNum] = size;
            put(contNum + ' 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' +
                content + 'endstream\nendobj\n');

            offsets[imgNum] = size;
            put(imgNum + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + p.w +
                ' /Height ' + p.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode' +
                ' /Length ' + p.blob.size + ' >>\nstream\n');
            put(p.blob);
            put('\nendstream\nendobj\n');
        }

        if (OL.length) {
            /* 下标 -1 一律表示「没有」（0 是合法的条目下标，不能当哨兵用） */
            var items = [], stack = [], groups = {}, oi, pk;
            for (oi = 0; oi < OL.length; oi++) {
                items.push({ page: OL[oi].page, title: OL[oi].title, level: OL[oi].level,
                             parent: -1, prev: -1, next: -1, first: -1, last: -1, count: 0 });
            }
            for (oi = 0; oi < items.length; oi++) {
                while (stack.length && items[stack[stack.length - 1]].level >= items[oi].level) stack.pop();
                if (stack.length) {
                    pk = stack[stack.length - 1];
                    items[oi].parent = pk;
                    if (items[pk].first < 0) items[pk].first = oi;
                    items[pk].last = oi;
                    items[pk].count++;
                }
                stack.push(oi);
            }
            for (oi = 0; oi < items.length; oi++) {
                pk = items[oi].parent;
                if (!groups[pk]) groups[pk] = [];
                groups[pk].push(oi);
            }
            for (pk in groups) {
                for (oi = 1; oi < groups[pk].length; oi++) {
                    items[groups[pk][oi]].prev = groups[pk][oi - 1];
                    items[groups[pk][oi - 1]].next = groups[pk][oi];
                }
            }
            var objOf = function (idx) { return idx < 0 ? OL_ROOT : OL_ROOT + 1 + idx; };
            var top = groups[-1] || [];

            offsets[OL_ROOT] = size;
            put(OL_ROOT + ' 0 obj\n<< /Type /Outlines /First ' + objOf(top[0]) + ' 0 R /Last ' +
                objOf(top[top.length - 1]) + ' 0 R /Count ' + top.length + ' >>\nendobj\n');

            for (oi = 0; oi < items.length; oi++) {
                var it = items[oi], num = OL_ROOT + 1 + oi;
                var s = '<< /Title ' + pdfHexText(String(it.title)) +
                    ' /Parent ' + objOf(it.parent) + ' 0 R' +
                    ' /Dest [' + (4 + 3 * (it.page - 1)) + ' 0 R /Fit]';
                if (it.prev >= 0) s += ' /Prev ' + objOf(it.prev) + ' 0 R';
                if (it.next >= 0) s += ' /Next ' + objOf(it.next) + ' 0 R';
                if (it.count) s += ' /First ' + objOf(it.first) + ' 0 R /Last ' +
                    objOf(it.last) + ' 0 R /Count ' + it.count;
                s += ' >>';
                offsets[num] = size;
                put(num + ' 0 obj\n' + s + '\nendobj\n');
            }
        }

        /* 中文这一组：Type0 + Identity-H + 后代 CIDFont + ToUnicode。
         * 故意**不嵌字体文件**（嵌一套 CJK 字体是 10 MB 量级）：隐形层用 Tr 3，字形根本不画，
         * 阅读器要的是「这段字节对应哪个 Unicode 字符」，那是 ToUnicode 管的。
         * 所以我们自分配 CID（1 起，0 留给 .notdef）、/DW 1000 给全宽，
         * 再用 bfchar 把 CID 映回码点。抽取/搜索/复制出来的就是原汉字。 */
        if (needCjk) {
            var F2 = CJK_BASE, CD = F2 + 1, FD = F2 + 2, TU = F2 + 3;
            offsets[F2] = size;
            put(F2 + ' 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light ' +
                '/Encoding /Identity-H /DescendantFonts [' + CD + ' 0 R] /ToUnicode ' +
                TU + ' 0 R >>\nendobj\n');
            offsets[CD] = size;
            put(CD + ' 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light ' +
                '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ' +
                '/FontDescriptor ' + FD + ' 0 R /DW 1000 >>\nendobj\n');
            offsets[FD] = size;
            put(FD + ' 0 obj\n<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 ' +
                '/FontBBox [0 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -200 ' +
                '/CapHeight 740 /StemV 80 >>\nendobj\n');

            var chars = Object.keys(CJ.m), ck, gi;
            chars.sort(function (a, b) { return CJ.m[a] - CJ.m[b]; });
            var tu = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
                '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
                '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
                '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
            for (ck = 0; ck < chars.length; ck += 100) {
                var grp = chars.slice(ck, ck + 100);
                tu += grp.length + ' beginbfchar\n';
                for (gi = 0; gi < grp.length; gi++) {
                    tu += '<' + ('000' + CJ.m[grp[gi]].toString(16)).slice(-4) + '> <' +
                          ('000' + grp[gi].charCodeAt(0).toString(16)).slice(-4) + '>\n';
                }
                tu += 'endbfchar\n';
            }
            tu += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
            offsets[TU] = size;
            put(TU + ' 0 obj\n<< /Length ' + tu.length + ' >>\nstream\n' +
                tu + 'endstream\nendobj\n');
        }

        var xrefOff = size;
        var xref = 'xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n';
        for (var n = 1; n <= total; n++) {
            xref += String(offsets[n] || 0).padStart(10, '0') + ' 00000 n \n';
        }
        put(xref);
        put('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefOff + '\n%%EOF\n');

        LAST_CJK = needCjk ? CJ.n : 0;
        return new Blob(parts, { type: 'application/pdf' });
    }

    function saveBlob(blob, name) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.style.cssText = 'position:fixed;left:-9999px;top:0;';
        (document.body || document.documentElement).appendChild(a);
        a.click();
        setTimeout(function () {
            URL.revokeObjectURL(url);
            if (a.parentNode) a.parentNode.removeChild(a);
        }, 120000);      // 慢速设备下载可能还没读完，留足时间再回收
    }

    /* ================= 主导出流程 ================= */

    /* 书签检测：像素剖面筛候选 → 槽位学习 → 只为候选页补 OCR → 出书签表。
     * 文字层开着时候选页已经识别过，直接复用，一次 OCR 都不多跑。 */
    /* 书签检测：像素剖面筛候选 → 槽位学习 → 用**本轮已识别过**的行确认。
     * 不发起任何额外 OCR：文字层关闭时直接跳过，那种模式下脚本依旧一个字节都不碰 CDN。 */
    async function detectOutline(pages, ocrOn, cancelled) {
        var res = { outline: [], slot: SLOT_TITLE, learned: false, cand: 0, extra: 0 };
        if (!ocrOn) return res;
        var bands = [], i, ok = [];
        for (i = 0; i < pages.length; i++) {
            var b = pages[i].prof ? pageBands(pages[i].prof) : null;
            bands.push(b);
            if (b) ok.push(b);
        }
        if (!ok.length) return res;

        var s = learnTitleSlot(ok);
        res.slot = s.slot; res.learned = s.learned;
        var cand = [];
        for (i = 0; i < bands.length; i++) {
            if (bands[i] && isOutlineCandidate(bands[i], s.slot)) cand.push(i);
        }
        res.cand = cand.length;
        // 整页识别常把大号编号当图形跳过（实测 25 个标题页里只有 8 页给出编号行），
        // 所以主识别没拿到有效编号时补一趟稀疏模式；只取编号，标题仍用主识别的。
        // 补识别并行投递（以前是一页一页 await，标题页多时这段就是纯串行尾巴）
        var jobs = [];
        for (var c = 0; c < cand.length; c++) {
            var p = pages[cand[c]];
            if (!p.rawLines.length) continue;
            var d = dividerFromLines(p.rawLines, p.w, p.h, s.slot);
            if (!d) continue;
            p.divider = d;
            if (cancelled && cancelled()) break;
            if (parseKicker(d.kicker, d.kickConf) || !OCR.count()) continue;
            res.extra++;
            (function (pg, dv) {
                jobs.push(OCR.submitPsm(pg.blob, OCR_PSM_SPARSE).then(function (got) {
                    var k = kickerFromLines(got, pg.w, pg.h, s.slot);
                    if (k && parseKicker(k.kicker, k.kickConf)) {
                        dv.kicker = k.kicker; dv.kickConf = k.kickConf;
                    }
                }, function (e) { console.warn('[雨课堂助手] 编号补识别失败', e); }));
            })(p, d);
        }
        if (jobs.length && !(cancelled && cancelled())) await Promise.all(jobs);
        res.outline = buildOutline(pages, s.slot);
        return res;
    }

    // 点「取消生成」= 立刻停工。三件事缺一不可，少了任何一件都是真机上看到的
    // 「按了没反应」：
    //   ① 先停掉「等待剩余 N 页」的定时器 —— 它每 400ms 刷一次状态语，不停就会把
    //      「正在停止…」盖回去，看上去像根本没点着；
    //   ② 置标志位，让后续每个检查点走退出分支；
    //   ③ 终止 worker，并由 OCR.stop() 放掉所有在途 await。
    // ③ 单独是不成立的：tesseract.js 7 的 terminate() 直接杀线程（库里优雅退出那段
    // 是注释掉的），线程一死，在途 recognize 的承诺**永远不会落定**，于是
    // `await Promise.all(...)` 卡死、finally 跑不到、按钮状态也回不来 —— v11.2.0
    // 真机反馈的「提示词仍是等待剩余、按键状态没变」就是这个。靠 underGate 释放。
    function requestCancel() {
        if (!exporting) return;
        exportCancel = true;
        stopWaitTimer();
        setStatus('正在停止…');
        OCR.stop().catch(function (e) { console.warn('[雨课堂助手] 停止识别器失败', e); });
    }

    async function exportPdf() {
        if (exporting) { requestCancel(); return; }

        exporting = true;
        exportCancel = false;
        var t0 = Date.now();
        TM = { prep: 0, load: 0, img: 0, draw: 0, enc: 0, ocr: 0, outline: 0, pdf: 0 };
        resetFail();
        setMainBtn(true);
        setProgress(0);

        var ocrOn = state.ocr !== 'off';
        var ocrFail = 0, ocrKept = 0, ocrRaw = 0;

        try {
            // 建识别池与「逐屏滚动预热图片」并行：平板上这段实测 2.4s，
            // 压在按键之后干等是白丢的时间。文字层关闭时这两步整个都不存在，不碰 CDN。
            var loadP = null, loadErr = null, _tl0 = Date.now();
            if (ocrOn) {
                setStatus('准备图片 + 加载识别引擎…中英识别模型（' + OCR_LANG_SIZE +
                          '）仅在首次使用时下载。');
                loadP = OCR.ensure().then(function () {}, function (e) { loadErr = e; });
            }

            var _tp = Date.now();
            var cards = await prepareImages();
            TM.prep += Date.now() - _tp;
            if (!cards) {
                await OCR.stop();
                setStatus(exportCancel ? '已停止（未下载）' : '未找到幻灯片卡片，请确认已进入打印页');
                return;
            }
            var total = cards.length;

            if (loadP) {
                await loadP;
                TM.load += Date.now() - _tl0;
                if (loadErr) {
                    ocrOn = false;
                    await OCR.stop();
                    setStatus('OCR 初始化失败，本次退回纯图片 PDF：' +
                              (loadErr.message ? loadErr.message : loadErr));
                    console.warn('[雨课堂助手] OCR 初始化失败', loadErr);
                }
                if (exportCancel) { setStatus('已取消（未下载）'); await OCR.stop(); return; }
            }

            var pages = [], failed = 0, bad = [];
            var doneOcr = 0;
            var ocrFrom = 0, ocrTo = 0;                         // 动态加档的结果留痕
            var probes = 0, nextProbeAt = OCR_PROBE_PAGES;      // 第几次观测 / 下次观测的完成页数
            var qPeak = 0;                                     // 在途页数峰值

            // 攒够样本后判断要不要加档；满足条件就加，最多判 OCR_MAX_PROBES 次。
            // 一次定终身不够：平板实测 2→3 之后主线程合成被拖慢，池利用率会掉下来，
            // 于是后一次判断自然止步 —— 让设备自己的数据决定停在哪一档。
            function probeScale() {
                if (exportCancel || probes >= OCR_MAX_PROBES || doneOcr < nextProbeAt) return;
                probes++;
                nextProbeAt = doneOcr + OCR_PROBE_GAP;
                var st = OCR.stats(doneOcr);
                var add = planScale(st.u, st.W, st.pageMs, total - doneOcr, OCR.loadMs, ocrFail, st.queued);
                lastOcr = { init: OCR_WORKERS, u: st.u, pageMs: st.pageMs, probes: probes,
                            queued: st.queued,
                            remain: total - doneOcr, from: st.W, to: st.W, add: add };
                if (add <= 0) return;
                ocrFrom = st.W;
                OCR.grow(add).then(function (n) { ocrTo = st.W + n; lastOcr.to = ocrTo; },
                                   function () { ocrTo = ocrFrom; });
            }

            // 投递识别后立刻返回，不阻塞下一页的合成 —— 主线程与识别池重叠执行。
            // rec 由参数传进来（不是闭包捕获循环变量），这是 §11.11 那次「94 页只剩 1 页」的教训。
            function trackOcr(rec) {
                var sub = OCR.submit(rec.blob);
                if (OCR.queued() > qPeak) qPeak = OCR.queued();   // 在途峰值：池有没有被压满
                rec.ocrP = sub.then(function (got) {
                    var kept = [];
                    ocrRaw += got.length;
                    for (var q = 0; q < got.length; q++) {
                        if (keepLine(got[q], state.ocr)) kept.push(got[q]);
                    }
                    rec.lines = kept;
                    // 书签要的是**未经 keepLine 过滤**的行：keepLine 会丢掉「9.3」这种
                    // 纯数字行（letters<8），而那正是小节编号。同一批对象，不额外占内存。
                    rec.rawLines = got;
                    ocrKept += kept.length;
                    doneOcr++;
                    probeScale();
                }, function (e) {
                    var m = e && e.message ? String(e.message) : String(e);
                    // 取消时放掉的那批、识别池根本没建起来的那批、和「真的识别失败」
                    // 是三件不同的事，混成一个数字就没法查
                    if (exportCancel) failTally('cancel', rec.no, m);
                    else if (m.indexOf('尚未就绪') >= 0) failTally('notReady', rec.no, m);
                    else { ocrFail++; failTally('ocr', rec.no, m); }
                    doneOcr++;
                    console.warn('[雨课堂助手] 一页 OCR 失败', e);
                });
                return rec;
            }

            for (var i = 0; i < total; i++) {
                if (exportCancel) {
                    await OCR.stop();
                    setStatus('已取消（已合成 ' + pages.length + ' 页，未下载）');
                    return;
                }

                setStatus('合成第 ' + (i + 1) + '/' + total + ' 页' +
                          (ocrOn ? ' · 已识别 ' + doneOcr + '/' + total : '') +
                          ' · 请保持本页在前台（可再点按钮取消）');
                setProgress(ocrOn ? (i + 1 + doneOcr) / (2 * total) : (i + 1) / total);
                if (cards[i + 1]) prefetchLayers(cards[i + 1]);   // 下一页的图层现在就开始取

                let rec = null;
                try {
                    var comp = await compositeCard(cards[i], state.hd);
                    rec = { no: i, blob: comp.blob, prof: comp.prof, w: comp.w, h: comp.h,
                            lines: [], rawLines: [] };
                    pages.push(rec);
                } catch (e) {
                    failed++;
                    var cm = e && e.message ? String(e.message) : String(e);
                    failTally('compose', i, cm);
                    bad.push('#' + (i + 1) + ' [合成] ' + cm);
                    console.warn('[雨课堂助手] 第 ' + (i + 1) + ' 张合成失败', e);
                    await sleep(0);
                    continue;
                }

                // 关键：投递识别后立即放行，主线程接着去合成下一页 —— 两者重叠执行
                if (ocrOn) trackOcr(rec);
                await sleep(0);
            }

            if (ocrOn && pages.length) {
                ocrWaitTimer = setInterval(function () {
                    setStatus('等待剩余 ' + Math.max(0, pages.length - doneOcr) +
                              ' 页识别完成…（' + OCR.count() + ' 个识别器）');
                    setProgress((pages.length + doneOcr) / (2 * total));
                }, 400);
                var _to = Date.now();
                try {
                    await Promise.all(pages.map(function (p) { return p.ocrP; }));
                } finally {
                    // 放在 finally：任何一条路径都不能把表留在台上转
                    TM.ocr += Date.now() - _to;
                    // 收尾时把池的真实吞吐记下来（之后 OCR.stop() 就把忙时表清空了）。
                    // 「用上几个」= 累计识别毫秒 ÷ 墙钟窗口：它明显小于识别器个数，
                    // 就说明再加档只会互相抢核；它约等于个数，才说明还有并行可吃。
                    var st2 = OCR.stats(doneOcr);
                    if (!lastOcr) {
                        lastOcr = { init: OCR_WORKERS, u: st2.u, pageMs: st2.pageMs, probes: 0,
                                    remain: 0, from: st2.W, to: st2.W, add: 0 };
                    }
                    lastOcr.endW = st2.W; lastOcr.endBusy = st2.busyMs;
                    lastOcr.endWindow = st2.windowMs;
                    lastOcr.endPeak = qPeak;
                    // 把这台设备实际吃住的档位数记下来，下次导出直接从那儿起步（同标签页内）
                    if (!exportCancel) saveLearnedTier(OCR_CORES, st2.W);
                    lastOcr.endEff = st2.windowMs > 0 ? st2.busyMs / st2.windowMs : 0;
                    stopWaitTimer();
                }
                if (exportCancel) { setStatus('已停止（未下载）'); return; }
            }

            var ol = { outline: [], slot: SLOT_TITLE, learned: false, cand: 0, extra: 0 };
            if (exportCancel) { setStatus('已停止（未下载）'); return; }
            if (OUTLINE_ON && pages.length) {
                var _tl = Date.now();
                try { ol = await detectOutline(pages, ocrOn, function () { return exportCancel; }); }
                catch (e) { console.warn('[雨课堂助手] 书签检测失败', e); }
                TM.outline += Date.now() - _tl;
            }
            lastOl = ol;

            await OCR.stop();
            setProgress(null);

            if (exportCancel) { setStatus('已取消（未下载）'); return; }

            if (!pages.length) {
                setStatus('全部合成失败：' + bad.slice(0, 2).join('；'));
                return;
            }

            var pw = A4_LAND.w, ph = A4_LAND.h;
            if (state.pdfPage === 'slide') {
                ph = Math.round(pw / (pages[0].w / pages[0].h) * 100) / 100;   // 页面贴合幻灯片比例
            }

            setStatus('正在写出 PDF（' + pages.length + ' 页）…');
            var _tf = Date.now();
            var pdf = buildPdfBlob(pages, pw, ph, PDF_FIT, ol.outline);
            TM.pdf += Date.now() - _tf;
            var name = safeName(document.title);
            saveBlob(pdf, name);

            var msg = '已生成 ' + pages.length + ' 页 PDF（' +
                      (pdf.size / 1048576).toFixed(1) + ' MB），开始下载：' + name + '。';
            if (ocrOn) {
                msg += ' 文字层：保留 ' + ocrKept + '/' + ocrRaw + ' 行，覆盖 ' +
                       pages.filter(function (p) { return p.lines && p.lines.length; }).length +
                       '/' + pages.length + ' 页。';
                if (ocrFail) msg += ' 有 ' + ocrFail + ' 页 OCR 失败。';
                if (ocrRaw && ocrKept / pages.length < 2) {
                    msg += ' 识别出的文字很少，请确认课件正文是否为英文。';
                }
            } else {
                msg += ' 文字层：已关闭（PDF 内文字不可搜索）。';
            }
            if (!OUTLINE_ON) {
                msg += ' 书签：已关闭（OUTLINE_ON=false）。';
            } else if (!ocrOn) {
                msg += ' 书签：本次未生成（书签复用文字层的识别结果，文字层关闭即不启用）。';
            } else if (ol.outline.length) {
                msg += ' 书签：' + ol.outline.length + ' 条，标题槽 ' + ol.slot.toFixed(3) +
                       (ol.learned ? '（按这套课件学到）' : '（实测默认值）') +
                       (ol.extra ? '，为书签额外识别了 ' + ol.extra + ' 页。' : '。');
            } else {
                msg += ' 书签：未检出小节标题页（候选 ' + ol.cand + ' 页）。';
            }
            msg += ' 耗时 ' + fmtDur(Date.now() - t0) + '。';
            msg += ' 分段（秒）：准备 ' + (TM.prep / 1000).toFixed(1) +
                   ' · 载入引擎 ' + (TM.load / 1000).toFixed(1) +
                   ' · 画页 ' + (TM.draw / 1000).toFixed(1) +
                   '（等图 ' + (TM.img / 1000).toFixed(1) + '）' +
                   ' · 等编码 ' + (TM.enc / 1000).toFixed(1) +
                   ' · 等识别 ' + (TM.ocr / 1000).toFixed(1) +
                   ' · 书签 ' + (TM.outline / 1000).toFixed(1) +
                   ' · 写 PDF ' + (TM.pdf / 1000).toFixed(1) +
                   (ocrOn && lastOcr && lastOcr.endW
                       ? ' · 识别器 ' + lastOcr.endW + ' 个（实际用上 ' + lastOcr.endEff.toFixed(1) + ' 个）'
                       : '') +
                   (ocrTo > ocrFrom ? '，' + ocrFrom + '→' + ocrTo : '') + '。';
            if (failed) msg += ' 有 ' + failed + ' 张失败：' + bad.slice(0, 2).join('；');
            if (failed) msg += ' 失败归口：' + failSummary() + '。';
            setStatus(msg);
        } catch (e) {
            await OCR.stop();
            setStatus('生成 PDF 出错：' + (e && e.message ? e.message : e));
            console.error('[雨课堂助手] exportPdf', e);
        } finally {
            exporting = false;
            exportCancel = false;
            stopWaitTimer();             // 不管从哪条路退出，都不留一张还在刷状态语的表
            IMG_CACHE = {};              // 释放本次缓存的所有图片
            IMG_ORDER = [];
            releaseCanvas();
            releaseProfile();
            setMainBtn(false);
            setProgress(null);
        }
    }

    /* ================= 诊断导出 ================= */

    // 取回第一部分留在 sessionStorage 里的信标（门户页的判定结果）。
    // 两个作用域各写一份，取时间戳更新的那个。
    function readBeacon() {
        var best = null, keys = ['YKT_DESK_P', 'YKT_DESK_S'], i, o;
        for (i = 0; i < keys.length; i++) {
            try { o = JSON.parse(sessionStorage.getItem(keys[i]) || 'null'); } catch (e) { o = null; }
            if (o && (!best || (o.t || 0) > (best.t || 0))) best = o;
        }
        return best;
    }

    function dumpDiagnostics() {
        pickCardSelector();
        var cards = all(CARD_SEL);
        var L = [];

        L.push('版本: v' + VERSION);
        L.push('UA: ' + navigator.userAgent);
        L.push('桌面版补丁: ' + (window.__YKT_DESK_P__ ? '页面作用域已生效 (v' + window.__YKT_DESK_P__ + ')'
            : (window.__YKT_DESK_S__ ? '仅脚本作用域 (v' + window.__YKT_DESK_S__ + ')' : '未运行')));

        var be = readBeacon();
        L.push('门户页信标: ' + (be
            ? ('v' + be.v + '/' + be.scope + ' | UA命中 "' + (be.hit || '无') + '" → 伪装 ' +
               (be.spoofed ? '成功' : '失败/无需') + ' | 视口上报 ' + be.iw + 'x' + be.ih +
               (be.wLie ? '(已改宽)' : '') + ' | G()复算 = ' + (be.g ? '会跳' : '不会跳'))
            : '(无记录 —— 可能是首次进入、换了标签页或站点换了子域)'));

        L.push('视口: ' + window.innerWidth + 'x' + window.innerHeight +
               ' | DPR: ' + window.devicePixelRatio);
        L.push('选择器: ' + CARD_SEL + ' | 卡片数: ' + cards.length +
               ' | PDF页面: ' + state.pdfPage + ' | 清晰度: ' + (state.hd ? '高清' : '标准'));
        // 这里原来直接印 OCR.count() —— 导出收尾时池已经收了，count() 恒为 0，
        // 于是每次都显示「未创建」，把人往「识别池没建起来」的方向带（这一轮就被它带偏过一次）。
        // 改成印上一次导出真正用过的识别器个数。
        L.push('文字层: ' + state.ocr + ' | OCR语言: ' + OCR_LANG + '（单趟） | 上次导出进文字层的汉字: ' +
               LAST_CJK + ' 个不同字' +
               ' | OCR worker: ' + (OCR.count()
                   ? OCR.count() + ' 个（在池）'
                   : (state.ocr === 'off' ? '未创建（文字层关闭）'
                       : (lastOcr ? '未创建（上次导出用过 ' + (lastOcr.to || lastOcr.from || lastOcr.init) +
                                    ' 个，收尾时已收池）' : '未创建'))));
        L.push('OCR 并发: ' + OCR_WORKERS + ' / 上限 ' + OCR_MAX_WORKERS +
               ' | CPU 核数: ' + (navigator.hardwareConcurrency || '(未知)') +
               ' | 图层缓存上限: ' + IMG_MAX);
        L.push('书签: 标题槽 ' + SLOT_TITLE + '±' + SLOT_TOL +
               ' | 编号偏移 ' + KICK_OFF + ' | 标题行距 ' + SUB_GAP +
               ' | 候选上限 带数' + BAND_MAX + '/墨迹' + INK_MAX);
        L.push('分段耗时(ms): 准备 ' + TM.prep + ' | 载入引擎 ' + TM.load +
               ' | 画页 ' + TM.draw + '（其中等图 ' + TM.img + '） | 等编码 ' + TM.enc + ' | 等识别 ' + TM.ocr +
               ' | 书签 ' + TM.outline + ' | 写PDF ' + TM.pdf);
        L.push('起步档位: ' + OCR_WORKERS + ' 个识别器（核数 ' + OCR_CORES + ' · 核数定档 ' +
               (OCR_CORES >= 12 ? OCR_MAX_WORKERS : (OCR_CORES >= 6 ? 2 : 1)) +
               ' · 本机上次实测 ' + (readLearnedTier(OCR_CORES) || '无记录') + '）');
        L.push('失败归口: ' + failSummary());
        if (FAIL && FAIL.sample.length) {
            L.push('失败样本(前 ' + FAIL.sample.length + ' 条): ' + FAIL.sample.join(' || '));
        }
        L.push('识别核心: WebAssembly SIMD ' + (wasmSimd() ? '支持（加载 simd 版 core）'
               : '不支持（加载无 SIMD 版 core，识别会慢 1.5~2 倍）'));
        L.push('识别器: 初值 ' + OCR_WORKERS + ' 个（核数 ' + OCR_CORES + ' · 上限 ' +
               OCR_MAX_WORKERS + ' · 动态加档到 ' + OCR_SCALE_CAP + (OCR_AUTO_SCALE ? '' : '·关') + '）' +
               (lastOcr
                   ? ' | 第 ' + lastOcr.probes + ' 次观测 利用率 ' + (lastOcr.u * 100).toFixed(0) + '% / 在途 ' +
                     lastOcr.queued + ' 页 / 单页 ' +
                     lastOcr.pageMs.toFixed(0) + ' ms / 剩余 ' + lastOcr.remain + ' 页' +
                     ' | 判定 +' + lastOcr.add + ' → 实际 ' + lastOcr.from + '→' + lastOcr.to
                   : ' | 本次未观测（完成页数的样本没凑够 ' + OCR_PROBE_PAGES + ' 页）') +
               (lastOcr && lastOcr.endW
                   ? ' | 终值：' + lastOcr.endW + ' 个识别器，累计识别 ' +
                     (lastOcr.endBusy / 1000).toFixed(1) + 's ÷ 窗口 ' + (lastOcr.endWindow / 1000).toFixed(1) +
                     's = 实际用上 ' + lastOcr.endEff.toFixed(1) + ' 个' +
                     '，在途峰值 ' + lastOcr.endPeak + ' 页' +
                     (lastOcr.endEff < lastOcr.endW * 0.8 ? '（再加档多半只是互相抢核）'
                                                         : '（识别器基本排满，加档还能吃到吞吐）')
                   : ''));
        L.push('上次导出书签: ' + (lastOl
            ? (lastOl.outline.length + ' 条 | 槽位 ' + lastOl.slot.toFixed(3) +
               (lastOl.learned ? '(学到)' : '(默认)') + ' | 候选 ' + lastOl.cand +
               ' 页 | 为书签补识别 ' + lastOl.extra + ' 页')
            : '(本次会话还没导出过)'));

        var pp = document.querySelector('[class*="print-page"]');
        L.push('print-page class: ' + (pp ? pp.className : '(未找到)'));

        if (cards.length) {
            var c = cards[0];
            L.push('卡片[0] 尺寸: ' + c.offsetWidth + 'x' + c.offsetHeight +
                   ' | class: ' + c.className);
            L.push('卡片[0] inline style: ' + (c.getAttribute('style') || '(无)'));

            var chain = [], node = c, d = 0;
            while (node && node.tagName !== 'HTML' && d < 8) {
                chain.push(node.tagName + '.' + (node.className || ''));
                node = node.parentElement; d++;
            }
            L.push('祖先链: ' + chain.join(' < '));

            var layers = cardLayers(c) || [];
            L.push('可合成图层数: ' + layers.length + layers.map(function (t, i) {
                return '  #' + i + ' @' + (t.x * 100).toFixed(1) + '%/' +
                       (t.y * 100).toFixed(1) + '% ' + (t.w * 100).toFixed(1) + '%×' +
                       (t.h * 100).toFixed(1) + '%';
            }).join(''));
        }

        var text = L.join('\n');
        console.log(text);

        var panel = document.getElementById(PANEL_ID);
        if (diagBox && !diagBox.isConnected) diagBox = null;
        if (!diagBox) {
            diagBox = el('textarea', 'y-diag');
            diagBox.readOnly = true;
            var host = panel && (panel.querySelector('.y-body') || panel);
            if (host) host.appendChild(diagBox);
        }
        diagBox.value = text;

        /* 剪贴板是用户点按钮触发的一次性写入，且写入内容就是下面这个只读文本框里
         * 已经展示给用户的同一段文字 —— 没有藏东西。写不进就如实说，让用户手复制。 */
        var manual = '诊断信息已生成：在下面文本框里长按全选复制后发我。';
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () {
                setStatus('诊断信息已生成，并已复制到剪贴板 —— 直接粘贴发我即可。');
            }, function () {
                setStatus(manual);
            });
        } else {
            setStatus(manual);
        }
    }

    /* ================= 可拖动悬浮面板（Material Design 3） =================
       配色取自 MD3 基线调色板，并跟系统深浅色自动切换；组件只用
       分段按钮组 / 填充按钮 / 文字按钮 / 线性进度条 四种，尽量少而清晰。 */

    var STYLE_ID = 'ykt-pf-style';
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var ICONS = {
        check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
        chevDown: 'M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z',
        chevUp: 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z',
        drag: 'M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s' +
              '.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z' +
              'm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2' +
              ' 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
        download: 'M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z',
        stop: 'M6 6h12v12H6z'
    };

    var PANEL_CSS = `
#ykt-pf-panel{
  --y-pri:#6750A4;--y-on-pri:#FFFFFF;
  --y-pri-c:#EADDFF;
  --y-sec-c:#E8DEF8;--y-on-sec-c:#1D192B;
  --y-surf:#FEF7FF;--y-cont:#F3EDF7;--y-cont-hi:#ECE6F0;
  --y-on-surf:#1D1B20;--y-on-surf-v:#49454F;
  --y-line:#79747E;--y-line-v:#CAC4D0;--y-hover:rgba(103,80,164,.10);
  --y-shadow:0 1px 2px rgba(0,0,0,.28),0 3px 8px 2px rgba(0,0,0,.13);
}
@media (prefers-color-scheme:dark){
#ykt-pf-panel{
  --y-pri:#D0BCFF;--y-on-pri:#381E72;
  --y-pri-c:#4F378B;
  --y-sec-c:#4A4458;--y-on-sec-c:#E8DEF8;
  --y-surf:#1D1B20;--y-cont:#211F26;--y-cont-hi:#2B2930;
  --y-on-surf:#E6E0E9;--y-on-surf-v:#CAC4D0;
  --y-line:#938F99;--y-line-v:#49454F;--y-hover:rgba(208,188,255,.12);
  --y-shadow:0 1px 2px rgba(0,0,0,.55),0 3px 10px 2px rgba(0,0,0,.40);
}
}
#ykt-pf-panel{
  position:fixed;z-index:2147483647;width:296px;max-width:calc(100vw - 20px);
  box-sizing:border-box;padding:8px 14px 14px;border-radius:24px;
  background:var(--y-surf);color:var(--y-on-surf);
  border:1px solid var(--y-line-v);box-shadow:var(--y-shadow);
  font-family:Roboto,"Noto Sans SC","Noto Sans CJK SC","Source Han Sans SC",
    "PingFang SC","Microsoft YaHei",system-ui,-apple-system,sans-serif;
  font-size:14px;line-height:1.45;letter-spacing:.15px;
  -webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;
}
#ykt-pf-panel *{box-sizing:border-box;}
#ykt-pf-panel .y-hd{display:flex;align-items:center;gap:2px;min-height:44px;cursor:move;
  touch-action:none;user-select:none;-webkit-user-select:none;}
#ykt-pf-panel .y-grip{flex:0 0 auto;display:flex;color:var(--y-line);margin-right:4px;}
#ykt-pf-panel .y-hd-tx{flex:1;min-width:0;}
#ykt-pf-panel .y-hd-t{font-size:16px;font-weight:500;letter-spacing:.15px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#ykt-pf-panel .y-hd-s{font-size:11px;line-height:1.4;letter-spacing:.4px;
  color:var(--y-on-surf-v);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#ykt-pf-panel .y-ib{display:inline-flex;align-items:center;justify-content:center;
  width:40px;height:40px;flex:0 0 auto;padding:0;border:0;border-radius:50%;
  background:transparent;color:var(--y-on-surf-v);cursor:pointer;
  transition:background .16s ease;}
#ykt-pf-panel .y-ib:active{background:var(--y-hover);}
#ykt-pf-panel .y-body{max-height:min(60vh,520px);overflow-y:auto;overscroll-behavior:contain;
  margin:0 -4px;padding:0 4px;}
#ykt-pf-panel .y-cap{font-size:11px;font-weight:500;letter-spacing:.5px;
  color:var(--y-on-surf-v);margin:14px 4px 6px;}
#ykt-pf-panel .y-seg{display:flex;width:100%;border:1px solid var(--y-line);
  border-radius:20px;overflow:hidden;}
#ykt-pf-panel .y-seg>button{flex:1 1 0;min-width:0;height:40px;padding:0 5px;border:0;
  border-left:1px solid var(--y-line);background:transparent;color:var(--y-on-surf);
  font:inherit;font-size:12.5px;letter-spacing:.1px;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:3px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  transition:background .16s ease;touch-action:manipulation;}
#ykt-pf-panel .y-seg>button:first-child{border-left:0;}
#ykt-pf-panel .y-seg>button>svg{display:none;flex:0 0 auto;}
#ykt-pf-panel .y-seg>button[aria-pressed="true"]{background:var(--y-sec-c);
  color:var(--y-on-sec-c);font-weight:500;}
#ykt-pf-panel .y-seg>button[aria-pressed="true"]>svg{display:block;}
#ykt-pf-panel .y-seg>button:active{background:var(--y-hover);}
#ykt-pf-panel .y-fill{display:inline-flex;align-items:center;justify-content:center;gap:8px;
  width:100%;height:44px;margin:16px 0 0;padding:0 20px;border:0;border-radius:22px;
  background:var(--y-pri);color:var(--y-on-pri);font:inherit;font-size:14px;font-weight:500;
  cursor:pointer;touch-action:manipulation;
  transition:background .2s ease,filter .16s ease;}
#ykt-pf-panel .y-fill[data-mode="busy"]{background:var(--y-sec-c);color:var(--y-on-sec-c);}
#ykt-pf-panel .y-fill:active{filter:brightness(.92);}
#ykt-pf-panel .y-status{margin-top:14px;padding:10px 12px;border-radius:14px;
  background:var(--y-cont);color:var(--y-on-surf-v);
  font-size:12px;line-height:1.55;word-break:break-word;}
#ykt-pf-panel .y-prog{display:none;height:4px;margin:12px 2px 0;border-radius:2px;
  background:var(--y-pri-c);overflow:hidden;}
#ykt-pf-panel .y-prog[data-on="1"]{display:block;}
#ykt-pf-panel .y-prog>i{display:block;height:100%;width:0;border-radius:2px;
  background:var(--y-pri);transition:width .3s ease;}
#ykt-pf-panel .y-tip{font-size:11px;line-height:1.5;letter-spacing:.2px;
  color:var(--y-on-surf-v);margin:12px 4px 0;opacity:.9;}
#ykt-pf-panel .y-text{display:inline-flex;align-items:center;justify-content:center;gap:6px;
  width:100%;height:40px;margin-top:4px;border:0;border-radius:20px;background:transparent;
  color:var(--y-pri);font:inherit;font-size:13.5px;font-weight:500;
  cursor:pointer;touch-action:manipulation;transition:background .16s ease;}
#ykt-pf-panel .y-text:active{background:var(--y-hover);}
#ykt-pf-panel .y-diag{width:100%;height:140px;margin-top:10px;padding:8px 10px;
  border-radius:14px;border:1px solid var(--y-line-v);background:var(--y-cont-hi);
  color:var(--y-on-surf);font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  resize:vertical;}
@media print{#ykt-pf-panel{display:none !important;}}
`;

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function icon(name, size) {
        var s = document.createElementNS(SVG_NS, 'svg');
        s.setAttribute('viewBox', '0 0 24 24');
        s.setAttribute('width', String(size || 18));
        s.setAttribute('height', String(size || 18));
        s.setAttribute('aria-hidden', 'true');
        s.setAttribute('focusable', 'false');
        var p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('fill', 'currentColor');
        p.setAttribute('d', ICONS[name]);
        s.appendChild(p);
        return s;
    }

    function ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        var s = document.createElement('style');
        s.id = STYLE_ID;
        s.textContent = PANEL_CSS;
        (document.head || document.documentElement).appendChild(s);
    }

    // MD3 分段按钮组：整体一个描边容器，选中项填 secondary-container 并带对勾
    function segRow(parent, caption, options, current, onPick) {
        parent.appendChild(el('div', 'y-cap', caption));
        var row = el('div', 'y-seg');
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', caption);

        var btns = [];
        options.forEach(function (o) {
            var b = el('button');
            b.type = 'button';
            b.setAttribute('aria-pressed', o.value === current ? 'true' : 'false');
            b.appendChild(icon('check', 16));
            b.appendChild(el('span', null, o.label));
            b.addEventListener('click', function () {
                onPick(o.value);
                btns.forEach(function (x) {
                    x.el.setAttribute('aria-pressed', x.val === o.value ? 'true' : 'false');
                });
            });
            row.appendChild(b);
            btns.push({ el: b, val: o.value });
        });
        parent.appendChild(row);
        return row;
    }

    // 拖动：pointer 事件统一处理鼠标/触摸；拖动只改 left/top，
    // 不碰内容与状态，松手后把位置记到 panelPos 供面板重建时沿用。
    function makeDraggable(panel, handle) {
        var startX = 0, startY = 0, originX = 0, originY = 0, active = false;

        function clamp(v, max) { return Math.min(Math.max(0, v), Math.max(0, max)); }

        handle.addEventListener('pointerdown', function (e) {
            var t = e.target;
            if (t && t.closest && t.closest('button')) return;   // 让头部按钮正常工作
            var r = panel.getBoundingClientRect();
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.left = r.left + 'px';
            panel.style.top = r.top + 'px';
            startX = e.clientX; startY = e.clientY;
            originX = r.left; originY = r.top;
            active = true;
            try { handle.setPointerCapture(e.pointerId); } catch (err) { /* 老引擎 */ }
            e.preventDefault();
        });

        handle.addEventListener('pointermove', function (e) {
            if (!active) return;
            var left = clamp(originX + e.clientX - startX, window.innerWidth - panel.offsetWidth);
            var top = clamp(originY + e.clientY - startY, window.innerHeight - panel.offsetHeight);
            panel.style.left = left + 'px';
            panel.style.top = top + 'px';
            panelPos = { left: left, top: top };
        });

        function end(e) {
            if (!active) return;
            active = false;
            try { handle.releasePointerCapture(e.pointerId); } catch (err) { /* 同上 */ }
        }
        handle.addEventListener('pointerup', end);
        handle.addEventListener('pointercancel', end);
    }

    function buildPanel() {
        var exist = document.getElementById(PANEL_ID);
        if (exist && exist.isConnected) { restorePanelVisibility(); return exist; }
        if (exist) exist.remove();

        ensureStyle();

        var panel = el('div');
        panel.id = PANEL_ID;
        if (panelPos) {
            panel.style.left = panelPos.left + 'px';
            panel.style.top = panelPos.top + 'px';
        } else {
            panel.style.right = '10px';
            panel.style.bottom = '10px';
        }

        /* 头部即拖动把手 */
        var header = el('div', 'y-hd');
        var grip = el('span', 'y-grip');
        grip.appendChild(icon('drag', 18));
        var tx = el('div', 'y-hd-tx');
        tx.appendChild(el('div', 'y-hd-t', '雨课堂助手'));
        tx.appendChild(el('div', 'y-hd-s', 'v' + VERSION + ' · 桌面版 + 课件导出'));

        var collapse = el('button', 'y-ib');
        collapse.type = 'button';
        var chev = icon('chevUp', 20);
        var chevPath = chev.querySelector('path');
        collapse.appendChild(chev);

        function paintChevron() {
            chevPath.setAttribute('d', collapsed ? ICONS.chevDown : ICONS.chevUp);
            collapse.title = collapsed ? '展开' : '收起';
            collapse.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        }
        paintChevron();

        header.appendChild(grip);
        header.appendChild(tx);
        header.appendChild(collapse);
        panel.appendChild(header);

        var content = el('div', 'y-body');
        content.style.display = collapsed ? 'none' : 'block';
        panel.appendChild(content);

        collapse.addEventListener('click', function () {
            collapsed = !collapsed;
            content.style.display = collapsed ? 'none' : 'block';
            paintChevron();
        });

        /* 主操作：MD3 填充按钮（导出中变为「取消」，样式转 tonal） */
        var pdfBtn = el('button', 'y-fill');
        pdfBtn.type = 'button';
        pdfBtn.id = 'yktPdfBtn';
        pdfBtn.setAttribute('data-mode', exporting ? 'busy' : 'idle');
        var pdfIcon = icon('download', 18);
        mainBtnPath = pdfIcon.querySelector('path');
        mainBtnLabel = el('span', null, exporting ? '取消生成' : '生成 PDF');
        if (exporting) mainBtnPath.setAttribute('d', ICONS.stop);
        pdfBtn.appendChild(pdfIcon);
        pdfBtn.appendChild(mainBtnLabel);
        pdfBtn.addEventListener('click', function () { exportPdf(); });
        content.appendChild(pdfBtn);

        statusEl = el('div', 'y-status', '初始化中…');
        content.appendChild(statusEl);

        var progWrap = el('div', 'y-prog');
        progBar = el('i');
        progWrap.appendChild(progBar);
        progEl = progWrap;
        content.appendChild(progWrap);

        segRow(content, '页面尺寸', [
            { label: '贴合幻灯片', value: 'slide' },
            { label: 'A4 横向', value: 'a4' }
        ], state.pdfPage, function (v) { state.pdfPage = v; });

        segRow(content, '清晰度', [
            { label: '标准', value: false },
            { label: '高清', value: true }
        ], state.hd, function (v) {
            state.hd = v;
            setStatus(v ? '清晰度：高清（长边 2200px、质量 94%，默认）。'
                        : '清晰度：标准（长边 1600px、质量 90%），合成更快、体积更小。');
        });

        segRow(content, '文字层', [
            { label: '关闭', value: 'off' },
            { label: '仅正文', value: 'body' },
            { label: '全部', value: 'all' }
        ], state.ocr, function (v) {
            state.ocr = v;
            setStatus(v === 'off' ? '文字层已关闭：PDF 内文字不可搜索，也不生成书签。'
                : v === 'body' ? '文字层：仅正文（自动丢弃数学公式行与图形噪声）。'
                : '文字层：全部（含公式行，识别质量较差）。');
        });

        var tip = el('div', 'y-tip',
            '文字层是按课件逐词叠加的隐形英文文字：页面外观不变，PDF 可搜索、可复制。' +
            '首次使用需联网下载约 ' + OCR_LANG_SIZE + ' 识别模型。');
        content.appendChild(tip);

        var diagBtn = el('button', 'y-text');
        diagBtn.type = 'button';
        diagBtn.appendChild(el('span', null, '导出诊断信息'));
        diagBtn.addEventListener('click', function () { dumpDiagnostics(); });
        content.appendChild(diagBtn);

        (document.body || document.documentElement).appendChild(panel);
        makeDraggable(panel, header);
        return panel;
    }

    /* ============ 抗站点重建：看门狗 + DOM 观察器 ============ */

    function inPrintMedia() {
        try { return window.matchMedia('print').matches; } catch (e) { return false; }
    }

    function panelAlive() {
        var p = document.getElementById(PANEL_ID);
        if (!p || !p.isConnected) return false;
        if (inPrintMedia()) return true;
        var cs = getComputedStyle(p);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        return p.offsetWidth > 0 && p.offsetHeight > 0;
    }

    function restorePanelVisibility() {
        if (inPrintMedia()) return;
        var p = document.getElementById(PANEL_ID);
        if (!p) return;
        p.style.removeProperty('display');
        p.style.removeProperty('visibility');
        if (getComputedStyle(p).display === 'none' || getComputedStyle(p).visibility === 'hidden') {
            p.style.setProperty('display', 'block', 'important');
        }
    }

    function reinject(reason) {
        if (exporting) return;          // 导出期间站点若重建 DOM，结束后看门狗会自愈
        buildPanel();
        restorePanelVisibility();
        console.log('[雨课堂助手] 面板异常（' + reason + '），已恢复');
    }

    function startWatchdog() {
        if (watchdogTimer) return;
        watchdogTimer = setInterval(function () {
            ensureStyle();               // 站点若连 <head> 一起重建，样式表也要跟着回来
            if (!panelAlive()) reinject('看门狗');
        }, 800);

        if (typeof MutationObserver !== 'undefined' && !observer) {
            var scheduled = false;
            observer = new MutationObserver(function () {
                if (exporting || scheduled) return;
                scheduled = true;
                setTimeout(function () {
                    scheduled = false;
                    if (!exporting && !panelAlive()) reinject('DOM 观察器');
                }, 300);
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
        }
    }

    /* ================= 启动 ================= */

    function boot() {
        buildPanel();
        startWatchdog();

        var tries = 0, stable = 0, lastN = -1;
        var timer = setInterval(function () {
            tries++;
            pickCardSelector();
            var n = all(CARD_SEL).length;

            if (!n) {
                stable = 0; lastN = -1;
                if (tries > 40) {
                    clearInterval(timer);
                    setStatus('等待超时：未找到幻灯片卡片（已尝试 ' + CARD_CANDIDATES.length +
                              ' 组选择器）。请点「导出诊断信息」把内容发我。');
                }
                return;
            }

            if (n === lastN) stable++; else stable = 0;
            lastN = n;

            if (stable >= 2) {
                clearInterval(timer);
                setStatus('已就绪：共 ' + n + ' 张幻灯片。点「生成 PDF（下载）」即可，' +
                          '生成期间请勿切走本页。文字层默认开启，可搜索。');
            } else {
                setStatus('等待页面渲染稳定… 当前 ' + n + ' 张');
            }
        }, 500);
    }

    // 本脚本 @run-at document-start（桌面版补丁必须抢在页面脚本之前），
    // 所以导出面板要自己等 DOM 就绪。
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 0); }, { once: true });
    } else {
        setTimeout(boot, 0);
    }
})();
