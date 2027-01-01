// Headless behavioural tests for Quicksilver.js.
//
//   node test/quicksilver-behaviour.js
//
// Evaluates the userscript against a stubbed DOM and GM_* API, then asserts the
// behaviour 4.x depends on: learning that does not wait for pagehide, routes
// attributed to the page that actually painted the hero, the confidence gate,
// and the scope limits on what transition prediction will store or act on.
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const results = [];
const check = (name, ok, extra) => {
    results.push([name, ok]);
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

function makeEl(tag) {
    return {
        tagName: String(tag).toUpperCase(), style: { setProperty() {} }, attributes: {},
        children: [], firstElementChild: null, sheet: null,
        rel: '', href: '', src: '', type: '', textContent: '', crossOrigin: undefined,
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
        hasAttribute(k) { return k in this.attributes; },
        removeAttribute(k) { delete this.attributes[k]; },
        addEventListener() {}, removeEventListener() {},
        remove() {
            if (!this.parentNode) return;
            const i = this.parentNode.children.indexOf(this);
            if (i >= 0) this.parentNode.children.splice(i, 1);
            this.parentNode = null;
        },
        appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
        querySelectorAll: () => [], querySelector: () => null, closest: () => null,
        matches: () => false,
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 10, height: 10 })
    };
}

const FAST = { effectiveType: '4g', rtt: 80, downlink: 10, saveData: false };
const MODERATE = { effectiveType: '3g', rtt: 300, downlink: 1.5, saveData: false };
const SLOW = { effectiveType: '2g', rtt: 900, downlink: 0.2, saveData: false };
const SAVE_DATA = { effectiveType: '4g', rtt: 80, downlink: 10, saveData: true };
// $QS_SCRIPT runs another build, e.g. an older release, to see what it fails.
const SCRIPT_PATH = process.env.QS_SCRIPT || path.join(__dirname, '..', 'Quicksilver.js');
const SCRIPT_VERSION = (fs.readFileSync(SCRIPT_PATH, 'utf8')
    .match(/@version\s+(\S+)/) || [])[1];

function build({ gm = {}, referrer = '', pathname = '/article', navigationApi = true, anchors = 17, navEntries = [], prerendering = false, speculation = true, localStorageSeed = {}, connection = FAST, topFrame = true, viewport = { width: 1280, dpr: 2 }, trustedTypesEnforced = false, chromeVersion = 154, softNav = false, bareDocument = false, activation = null, gmAddElement = null, host = 'site.test', search = '' } = {}) {
    const origin = 'https://' + host;
    const replaced = [];
    const assigned = [];
    const historyCalls = [];
    const winListeners = new Map();
    const docListeners = new Map();
    const navListeners = new Map();
    const connListeners = new Map();
    const sightings = [];
    const head = makeEl('head');
    const store = new Map(Object.entries(gm));
    const menu = new Map();
    const alerts = [];
    // PerformanceObserver callbacks by entry type.
    const perfObservers = new Map();
    const mutationCallbacks = [];

    const add = (map, t, f) => { if (!map.has(t)) map.set(t, []); map.get(t).push(f); };
    const fire = (map, t, ev) => { for (const f of (map.get(t) || []).slice()) f(ev || {}); };

    const document = {
        readyState: 'loading', visibilityState: 'visible', referrer,
        prerendering,
        // bareDocument: injected before the parser has made <html>, as CDP
        // and some userscript managers do at document-start.
        head: bareDocument ? null : head, body: makeEl('body'), documentElement: bareDocument ? null : makeEl('html'),
        images: [], styleSheets: [],
        // Trusted Types enforcement, as on YouTube: a script element's text
        // refuses plain strings and accepts only a policy's output.
        createElement: tag => {
            const el = makeEl(tag);
            if (trustedTypesEnforced && String(tag).toLowerCase() === 'script') {
                let text = '';
                Object.defineProperty(el, 'textContent', {
                    get: () => text,
                    set: v => {
                        if (typeof v === 'string') throw new TypeError("This document requires 'TrustedScript' assignment.");
                        text = v;
                    }
                });
            }
            return el;
        },
        querySelectorAll: sel => (String(sel).includes('a[href]')
            ? new Array(anchors).fill(0).map(() => makeEl('a')) : []),
        querySelector: () => null,
        addEventListener: (t, f) => add(docListeners, t, f),
        removeEventListener() {}, dispatchEvent: () => true
    };

    // replaceState moves the URL, as it does in a browser; pushState is left
    // to the tests that drive routes themselves.
    const history = {
        state: null,
        pushState() {},
        replaceState(state, title, url) {
            historyCalls.push(url);
            if (!url) return;
            const next = new URL(url, sandbox.location.href);
            Object.assign(sandbox.location, { href: next.href, pathname: next.pathname, search: next.search, hash: next.hash });
        }
    };

    const lsMap = new Map(Object.entries(localStorageSeed));
    const sandbox = {
        console, document, history,
        localStorage: {
            getItem: k => (lsMap.has(k) ? lsMap.get(k) : null),
            setItem: (k, v) => lsMap.set(k, String(v)),
            removeItem: k => lsMap.delete(k)
        },
        location: {
            href: origin + pathname + search, origin, pathname, search, hash: '', protocol: 'https:', hostname: host,
            replace: u => replaced.push(u), assign: u => assigned.push(u)
        },
        navigator: {
            userAgent: 'Mozilla/5.0 Chrome/' + chromeVersion + '.0.0.0 Safari/537.36',
            userAgentData: { brands: [{ brand: 'Google Chrome', version: String(chromeVersion) }] },
            onLine: true,
            connection: Object.assign({ addEventListener: (t, f) => add(connListeners, t, f) }, connection),
            serviceWorker: { controller: null, addEventListener() {} }
        },
        performance: { getEntriesByType: t => (t === 'navigation' ? navEntries : []) },
        MutationObserver: class {
            constructor(cb) { this.cb = cb; this.live = false; }
            observe() { if (!this.live) { this.live = true; mutationCallbacks.push(this); } }
            disconnect() { this.live = false; }
        },
        // Per entry type, like the real thing. Soft Navigations (Chrome
        // 151+) are only advertised when the test asks for them.
        PerformanceObserver: Object.assign(class {
            constructor(cb) { this.cb = cb; }
            observe(opts) { add(perfObservers, opts && opts.type, this.cb); }
            disconnect() {}
        }, { supportedEntryTypes: ['largest-contentful-paint', 'navigation', 'resource']
            .concat(softNav ? ['soft-navigation', 'interaction-contentful-paint'] : []) }),
        IntersectionObserver: class {
            constructor(cb, options) { this.cb = cb; this.options = options; this.targets = new Set(); sightings.push(this); }
            observe(el) { this.targets.add(el); }
            unobserve(el) { this.targets.delete(el); }
            disconnect() {}
        },
        HTMLScriptElement: { supports: () => speculation },
        CSSFontFaceRule: class {}, CSS: { supports: () => true },
        URL, URLSearchParams, Element: class {},
        innerWidth: viewport.width, devicePixelRatio: viewport.dpr, innerHeight: 900,
        setTimeout, clearTimeout, setInterval, clearInterval,
        requestAnimationFrame: fn => setTimeout(fn, 0),
        requestIdleCallback: fn => setTimeout(() => fn({ timeRemaining: () => 5 }), 0),
        scheduler: undefined,
        alert: msg => alerts.push(String(msg)),
        GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
        GM_setValue: (k, v) => store.set(k, String(v)),
        GM_deleteValue: k => store.delete(k),
        GM_registerMenuCommand: (label, fn) => menu.set(label, fn),
        GM_addElement: gmAddElement || undefined,
        GM_info: { script: { version: SCRIPT_VERSION } },
        trustedTypes: trustedTypesEnforced
            ? { createPolicy: () => ({ createScript: s => ({ trusted: s, toString: () => s }) }) }
            : undefined
    };

    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
    sandbox.top = topFrame ? sandbox : {};
    sandbox.unsafeWindow = sandbox;
    sandbox.window.addEventListener = (t, f) => add(winListeners, t, f);
    sandbox.window.removeEventListener = () => {};
    if (navigationApi) {
        sandbox.navigation = { addEventListener: (t, f) => add(navListeners, t, f), activation };
    }

    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(SCRIPT_PATH, 'utf8'),
        sandbox, { filename: 'Quicksilver.js' });

    return {
        head, store, menu, alerts, sandbox, replaced, assigned, historyCalls,
        emitLcp: entry => fire(perfObservers, 'largest-contentful-paint', { getEntries: () => [entry] }),
        emitEntry: (type, entry) => fire(perfObservers, type, { getEntries: () => [entry] }),
        // Clicks a link without navigating, as a router does before its data arrives.
        clickLink(href) {
            const link = { href: new URL(href, sandbox.location.href).href, getAttribute: () => href };
            const target = Object.assign(Object.create(sandbox.Element.prototype), { closest: () => link });
            fire(docListeners, 'click', { target });
        },
        load() { document.readyState = 'complete'; fire(winListeners, 'load'); },
        // The parser creates <html> and <head>; observers hear about it.
        growHead() {
            document.documentElement = makeEl('html');
            document.head = head;
            for (const o of mutationCallbacks.slice()) if (o.live) o.cb([], o);
        },
        // DOMContentLoaded bubbles from document to window; listeners exist on both.
        domReady() {
            document.readyState = 'interactive';
            fire(docListeners, 'DOMContentLoaded');
            fire(winListeners, 'DOMContentLoaded');
        },
        // `click` presses a link first, the way a router-driven navigation
        // starts; `push: false` models replaceState.
        navigateTo(p, { push = true, click = false, clickHref = p } = {}) {
            if (click) {
                const link = { href: new URL(clickHref, sandbox.location.href).href, getAttribute: () => clickHref };
                const target = Object.assign(Object.create(sandbox.Element.prototype), { closest: () => link });
                fire(docListeners, 'click', { target });
            }
            const navigationType = push ? 'push' : 'replace';
            // As in Chrome: navigate before the URL commits, then
            // currententrychange after it.
            if (navigationApi) fire(navListeners, 'navigate', { navigationType });
            sandbox.location.pathname = p;
            sandbox.location.href = origin + p;
            if (navigationApi) fire(navListeners, 'currententrychange', { navigationType });
            else if (push) sandbox.history.pushState({}, '', p);
            else sandbox.history.replaceState({}, '', p);
        },
        // A router's precommitHandler: navigate fires now, the URL commits
        // when the returned function is called.
        deferredNavigateTo(p) {
            fire(navListeners, 'navigate', { navigationType: 'push' });
            return () => {
                sandbox.location.pathname = p;
                sandbox.location.href = origin + p;
                fire(navListeners, 'currententrychange', { navigationType: 'push' });
            };
        },
        fireWin: (type, ev) => fire(winListeners, type, ev),
        setConnection(next, { silent = false } = {}) {
            Object.assign(sandbox.navigator.connection, next);
            if (!silent) fire(connListeners, 'change');
        },
        mediaEl: (tag, attrs = {}) => {
            const el = Object.assign(Object.create(sandbox.Element.prototype), makeEl(tag));
            for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
            return el;
        },
        addNodes(nodes) {
            for (const o of mutationCallbacks.slice()) if (o.live) o.cb([{ addedNodes: nodes }], o);
        },
        isWatched: el => sightings.some(io => io.targets.has(el)),
        sight(el, { isIntersecting = false, top = 5000, width = 300, height = 200 } = {}) {
            for (const io of sightings.slice()) {
                if (io.targets.has(el)) {
                    io.cb([{ target: el, isIntersecting, boundingClientRect: { top, width, height }, rootBounds: { bottom: 1350 } }], io);
                }
            }
        },
        activatePrerender() {
            document.prerendering = false;
            fire(docListeners, 'prerenderingchange');
        },
        // Presses a link whose raw href attribute is `href`.
        pointerdown(href, attrs = {}) {
            const link = {
                href: new URL(href, sandbox.location.href).href,
                getAttribute: k => (k === 'href' ? href : (k in attrs ? attrs[k] : null)),
                target: '', download: false, rel: ''
            };
            const target = Object.assign(Object.create(sandbox.Element.prototype), { closest: () => link });
            fire(docListeners, 'pointerdown', { button: 0, target });
        },
        fireDoc: (type, ev) => fire(docListeners, type, ev),
        blanketRules() {
            const script = head.children.find(c => c.type === 'speculationrules' && String(c.textContent).includes('"where"'));
            return script ? JSON.parse(String(script.textContent)) : null;
        },
        specRules: () => head.children.filter(c => c.type === 'speculationrules').map(c => String(c.textContent)).join(' ')
    };
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const lcpOf = h => JSON.parse(h.store.get('tm-qs-lcp::https://site.test') || '{}');
const transOf = h => JSON.parse(h.store.get('tm-qs-transitions::https://site.test') || '{}');

(async () => {
    // ---- learning no longer depends on pagehide ---------------------------
    const a = build();
    a.domReady();
    await wait(20);
    a.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 1200, element: makeEl('img') });
    a.load();
    await wait(3400);
    check('LCP persisted without pagehide', Boolean(lcpOf(a)['/article']),
        Object.keys(lcpOf(a)).join(',') || 'nothing stored');
    check('hero URL recorded correctly',
        lcpOf(a)['/article'] && lcpOf(a)['/article'].url === 'https://cdn.site.test/hero.jpg');

    // ---- SPA route change must not misattribute the hero ------------------
    const b = build();
    b.domReady();
    await wait(20);
    b.emitLcp({ url: 'https://cdn.site.test/first.jpg', startTime: 900, element: makeEl('img') });
    b.load();
    await wait(20);
    b.navigateTo('/other');
    await wait(80);
    check('route change finalises under the OLD route', Boolean(lcpOf(b)['/article']),
        Object.keys(lcpOf(b)).join(',') || 'nothing stored');
    check('hero not attributed to the new route', !lcpOf(b)['/other']);

    // ---- confidence gate ---------------------------------------------------
    const once = build({ gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': { url: 'https://cdn.site.test/hero.jpg', vw: '1280x2', at: Date.now(), seen: 1 } }) } });
    await wait(20);
    check('single sighting does not preload', !once.head.children.some(c => c.rel === 'preload'));

    const twice = build({ gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': { url: 'https://cdn.site.test/hero.jpg', vw: '1280x2', at: Date.now(), seen: 2 } }) } });
    await wait(20);
    const preload = twice.head.children.find(c => c.rel === 'preload');
    check('second sighting emits the preload', Boolean(preload) && preload.href === 'https://cdn.site.test/hero.jpg');
    check('preload carries fetchpriority=high', Boolean(preload) && preload.getAttribute('fetchpriority') === 'high');

    // ---- transitions from document.referrer --------------------------------
    const r = build({ referrer: 'https://site.test/list?q=personal#frag' });
    await wait(20);
    check('records a transition from the referrer', Boolean(transOf(r)['/list']),
        Object.keys(transOf(r)).join(',') || 'nothing stored');
    check('strips query and fragment before storing',
        !(r.store.get('tm-qs-transitions::https://site.test') || '').includes('personal'));

    const x = build({ referrer: 'https://elsewhere.test/page' });
    await wait(20);
    check('refuses a cross-origin referrer transition', Object.keys(transOf(x)).length === 0);

    // ---- transitions from same-document navigation -------------------------
    const spa = build();
    spa.load();
    await wait(20);
    spa.navigateTo('/detail');
    await wait(80);
    check('records a same-document route transition', Boolean(transOf(spa)['/article']),
        Object.keys(transOf(spa)).join(',') || 'nothing stored');

    // Same, without the Navigation API — exercises the pushState fallback.
    const legacy = build({ navigationApi: false });
    legacy.load();
    await wait(20);
    legacy.navigateTo('/detail');
    await wait(80);
    check('pushState fallback records the transition when Navigation API is absent',
        Boolean(transOf(legacy)['/article']),
        Object.keys(transOf(legacy)).join(',') || 'nothing stored');

    // ---- prediction --------------------------------------------------------
    const seeded = t => ({ 'tm-qs-transitions::https://site.test': JSON.stringify({
        '/article': { t, at: Date.now() } }) });

    const p = build({ gm: seeded({ '/next': 4 }) });
    p.load();
    await wait(80);
    // Part 2's blanket ruleset is also present; match only the prediction's.
    const predictionRule = (p.specRules().match(/\{"(?:prerender|prefetch)":\[\{"urls":[^}]*\}\]\}/) || [])[0];
    check('repeated target installs a speculation rule', p.specRules().includes('/next'),
        predictionRule || 'no prediction rule');

    const weak = build({ gm: seeded({ '/next': 1 }) });
    weak.load();
    await wait(80);
    check('single sighting prefetches but does not prerender',
        weak.specRules().includes('{"prefetch":[{"urls":["https://site.test/next"]')
        && !weak.specRules().includes('{"prerender":[{"urls":["https://site.test/next"]'),
        weak.specRules().match(/\{"(?:prerender|prefetch)":\[\{"urls":[^}]*\}\]\}/)?.[0] || 'no rule');

    const pair = build({ gm: seeded({ '/next': 3, '/other': 1 }) });
    pair.load();
    await wait(80);
    const pairRule = pair.specRules();
    check('top prediction prerenders, runner-up prefetches',
        pairRule.includes('"prerender":[{"urls":["https://site.test/next"]')
        && pairRule.includes('"prefetch":[{"urls":["https://site.test/other"]'));

    const mod = build({ gm: seeded({ '/next': 2 }), connection: MODERATE });
    mod.load();
    await wait(80);
    check('moderate tier prerenders a two-sighting prediction',
        mod.specRules().includes('"prerender":[{"urls":["https://site.test/next"]'));

    const vote = build({ gm: seeded({ '/vote': 9 }) });
    vote.load();
    await wait(80);
    check('action-verb predicted target is refused', !vote.specRules().includes('/vote'));

    const unsafe = build({ gm: seeded({ '/account/delete': 9 }) });
    unsafe.load();
    await wait(80);
    check('sensitive predicted target is refused', !unsafe.specRules().includes('/account/delete'));

    const dl = build({ gm: seeded({ '/files/report.pdf': 9 }) });
    dl.load();
    await wait(80);
    check('download predicted target is refused', !dl.specRules().includes('report.pdf'));

    // ---- reloads are not chosen navigations (4.0.0 review fix) -------------
    const rl = build({ referrer: 'https://site.test/list', navEntries: [{ type: 'reload' }] });
    await wait(20);
    check('reload does not re-record the referrer transition', Object.keys(transOf(rl)).length === 0,
        Object.keys(transOf(rl)).join(',') || 'store empty');

    const bf = build({ referrer: 'https://site.test/list', navEntries: [{ type: 'back_forward' }] });
    await wait(20);
    check('back/forward traversal does not record a transition', Object.keys(transOf(bf)).length === 0);

    // ---- prerendered documents neither record nor persist ------------------
    const pr = build({ referrer: 'https://site.test/list', prerendering: true });
    pr.domReady();
    await wait(20);
    pr.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 800, element: makeEl('img') });
    pr.load();
    await wait(3400);
    check('prerendered page records no phantom transition', Object.keys(transOf(pr)).length === 0,
        Object.keys(transOf(pr)).join(',') || 'store empty');
    check('prerendered page persists no LCP record', Object.keys(lcpOf(pr)).length === 0);

    pr.activatePrerender();
    await wait(3500);
    check('activation records the transition', Boolean(transOf(pr)['/list']),
        Object.keys(transOf(pr)).join(',') || 'nothing stored');
    check('activation lets the LCP record persist', Boolean(lcpOf(pr)['/article']),
        Object.keys(lcpOf(pr)).join(',') || 'nothing stored');

    // ---- soft-nav revisits must not erode learned records ------------------
    const er = build({ gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/other': { url: 'https://cdn.site.test/other.jpg', vw: '1280x2', at: Date.now(), seen: 2 } }) } });
    er.domReady();
    er.load();
    await wait(20);
    er.navigateTo('/other');
    await wait(3500);
    const erRec = lcpOf(er)['/other'];
    check('soft-nav revisit does not erode the learned record',
        Boolean(erRec) && Number(erRec.seen) === 2,
        erRec ? 'seen=' + erRec.seen : 'record deleted');

    // The legitimate decrement — initial hard-navigation route with no image
    // LCP — must survive the erosion fix.
    const dec = build({ gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': { url: 'https://cdn.site.test/hero.jpg', vw: '1280x2', at: Date.now(), seen: 2 } }) } });
    dec.domReady();
    dec.load();
    await wait(3500);
    const decRec = lcpOf(dec)['/article'];
    check('hard-nav route with no image LCP still decrements',
        Boolean(decRec) && Number(decRec.seen) === 1,
        decRec ? 'seen=' + decRec.seen : 'record deleted');

    // ---- 3.x migration (runs at script eval, so seed before build) ---------
    const mig = build({ localStorageSeed: {
        'tm-qs-content-visibility': '1',
        'tm-cache-lru-metadata': '{"a":1}',
        'tm-cache-stats': '{"hits":9}'
    } });
    check('migration stays off the document-start path',
        mig.sandbox.localStorage.getItem('tm-cache-stats') !== null);
    mig.load();
    await wait(20);
    check('CV preference migrates from localStorage into GM storage',
        mig.store.get('tm-qs-content-visibility::https://site.test') === '1');
    check('legacy localStorage keys are removed',
        mig.sandbox.localStorage.getItem('tm-qs-content-visibility') === null
        && mig.sandbox.localStorage.getItem('tm-cache-lru-metadata') === null
        && mig.sandbox.localStorage.getItem('tm-cache-stats') === null);

    // ---- status must show prediction as off when speculation is off --------
    const off = build({ speculation: false });
    await wait(20);
    off.menu.get('Quicksilver: Status')();
    const offReport = off.alerts[0] || '';
    check('status shows prediction as off when speculation unsupported',
        offReport.includes('○ Next-page prediction') && offReport.includes('not supported'),
        (offReport.split('\n').find(l => l.includes('Next-page')) || '').trim());

    // ---- menu commands -----------------------------------------------------
    const m = build({ gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': { url: 'https://cdn.site.test/hero.jpg', vw: '1280x2', at: Date.now(), seen: 1 } }) } });
    await wait(20);
    check('registers the four menu commands', m.menu.size === 4, [...m.menu.keys()].join(' | '));

    m.menu.get('Quicksilver: Status')();
    const report = m.alerts[0] || '';
    check('status distinguishes "learned but waiting"', report.includes('1 more visit before it acts'),
        (report.split('\n').find(l => l.includes('hero')) || '').trim());
    check('status reports eligible link count', report.includes('17 eligible links'));
    check('status names the connection tier', report.includes('fast (4g)'));

    m.menu.get('Quicksilver: Forget this site')();
    check('forget-this-site clears the learned record', !m.store.has('tm-qs-lcp::https://site.test'));
    check('status reports the header version', report.startsWith('Quicksilver ' + SCRIPT_VERSION + ' '),
        report.split('\n')[0]);

    // ---- 4.1.0: blanket rules ---------------------------------------------
    const bl = build();
    bl.domReady();
    await wait(20);
    const blRules = bl.blanketRules();
    const sameOrigin = blRules && blRules.prefetch.find(r => JSON.stringify(r.where).includes('{"href_matches":"https://site.test/*"}'));
    check('blanket rules install at DOMContentLoaded, before load', Boolean(blRules));
    check('same-origin prefetch is eager', Boolean(sameOrigin) && sameOrigin.eagerness === 'eager');
    const blText = JSON.stringify(blRules || {});
    check('declarative excludes cover action verbs at any depth, case-insensitively',
        blText.includes("a[href*='/vote' i]") && blText.includes("a[href^='hide' i]"));
    check('declarative excludes cover CSRF-token query strings',
        blText.includes("a[href*='auth=' i]") && blText.includes("a[href*='sesskey' i]"));
    const crossOrigin = blRules && blRules.prefetch.find(r => JSON.stringify(r.where).includes('{"not":{"href_matches":"https://site.test/*"}}'));
    check('cross-origin links prefetch on pointerdown', Boolean(crossOrigin) && crossOrigin.eagerness === 'conservative');

    const blMod = build({ connection: MODERATE });
    blMod.domReady();
    await wait(20);
    const blModRules = blMod.blanketRules();
    check('moderate tier: eager prefetch, no blanket prerender',
        Boolean(blModRules) && blModRules.prefetch[0].eagerness === 'eager' && !blModRules.prerender);

    const frame = build({ topFrame: false });
    frame.domReady();
    frame.load();
    await wait(80);
    check('no speculation rules inside an iframe', frame.specRules() === '');

    // ---- 4.1.0: pointerdown refuses action links ---------------------------
    const pd = build({ pathname: '/news' });
    pd.domReady();
    await wait(20);
    pd.head.children.length = 0;
    pd.pointerdown('vote?id=1&how=up&auth=abc123&goto=news');
    pd.pointerdown('ucp.php?mode=logout&sid=deadbeef');
    pd.pointerdown('/wp-admin/post.php?post=9&action=trash&_wpnonce=abc');
    check('pointerdown refuses vote, logout and nonce links', pd.specRules() === '', pd.specRules() || 'nothing installed');
    pd.pointerdown('item?id=1');
    check('pointerdown still warms an ordinary link', pd.specRules().includes('https://site.test/item?id=1'));

    // ---- 4.2.0: lists re-checked against Jev ----------------------------------
    const warms = href => { pd.head.children.length = 0; pd.pointerdown(href); return pd.specRules() !== ''; };
    check('refused: /notifications/mark-all-read', !warms('/notifications/mark-all-read'));
    check('refused: /basket/add and /wishlist/add/12', !warms('/basket/add?item=12') && !warms('/wishlist/add/12'));
    check('refused: ?do=vote and ?action=trash as query values', !warms('/forum.php?do=vote&id=3') && !warms('/post.php?action=trash&post=9'));
    check('refused: /delete-account and /logout.php', !warms('/delete-account') && !warms('/logout.php'));
    check('warmed: Wikipedia ?action=history', warms('/w/index.php?title=X&action=history'));
    check('warmed: an article slug that starts with a verb', warms('/2025/06/like-a-pro-guide'));
    check('warmed: a plural index page', warms('/reports/annual-2025'));

    // ---- 4.1.0: learned origins and viewport matching ----------------------
    const orig = build({ gm: { 'tm-qs-origins::https://site.test': JSON.stringify({
        origins: [{ o: 'https://cdn.other.test', c: false, n: 1, t: 100, u: Date.now() }] }) } });
    await wait(20);
    check('a once-seen critical origin is preconnected',
        orig.head.children.some(c => c.rel === 'preconnect' && c.href === 'https://cdn.other.test'));

    const lcpSeed = rec => ({ 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': Object.assign({ url: 'https://cdn.site.test/hero.jpg', at: Date.now(), seen: 2 }, rec) }) });
    const hasPreload = h => h.head.children.some(c => c.rel === 'preload');

    const zoomSrcset = build({ gm: lcpSeed({ vw: '1280x1', srcset: 'hero-1x.jpg 1x, hero-2x.jpg 2x' }) });
    await wait(20);
    check('4.0.x record with srcset survives a DPR change', hasPreload(zoomSrcset));

    const zoomPlain = build({ gm: lcpSeed({ vw: '1280x1' }) });
    await wait(20);
    check('src-only record is still tied to its DPR', !hasPreload(zoomPlain));

    const nudged = build({ gm: lcpSeed({ vw: 1280, dpr: 2 }), viewport: { width: 1350, dpr: 2 } });
    await wait(20);
    check('new-format record matches its width bucket', hasPreload(nudged));

    check('new records store width bucket and DPR separately',
        lcpOf(a)['/article'] && lcpOf(a)['/article'].vw === 1280 && lcpOf(a)['/article'].dpr === 2);

    // ---- 4.1.0: Trusted Types (YouTube) -----------------------------------
    const tt = build({ trustedTypesEnforced: true });
    tt.domReady();
    await wait(20);
    check('rules install under Trusted Types enforcement', Boolean(tt.blanketRules()));
    tt.head.children.length = 0;
    tt.pointerdown('/item?id=7');
    check('pointerdown warms under Trusted Types enforcement', tt.specRules().includes('/item?id=7'));

    // ---- 4.1.0: target="" and target="_self" stay in this tab -------------
    check('blanket excludes only targets that leave the tab',
        blText.includes("a[target]:not([target='']):not([target='_self' i])"));
    const self = build({ pathname: '/news' });
    self.domReady();
    await wait(20);
    self.head.children.length = 0;
    self.pointerdown('/weather', { target: '_self' });
    check('pointerdown warms a target="_self" link', self.specRules().includes('/weather'));
    self.head.children.length = 0;
    self.pointerdown('/elsewhere', { target: '_blank' });
    check('pointerdown prerenders a target="_blank" link into the new tab',
        self.specRules().includes('"prerender":[{"urls":["https://site.test/elsewhere"],"eagerness":"immediate","target_hint":"_blank"}]'),
        self.specRules() || 'nothing installed');
    self.head.children.length = 0;
    self.pointerdown('/named', { target: 'preview' });
    check('pointerdown skips a link into a named window', self.specRules() === '');

    const oldTab = build({ pathname: '/news', chromeVersion: 137 });
    oldTab.domReady();
    await wait(20);
    const oldPrerender = JSON.stringify(oldTab.blanketRules()?.prerender || []);
    oldTab.head.children.length = 0;
    oldTab.pointerdown('/elsewhere', { target: '_blank' });
    check('before Chrome 138, target="_blank" is left alone', oldTab.specRules() === '');
    check('before Chrome 138, blanket prerender excludes new-tab links',
        oldPrerender.includes("a[target]:not([target='']):not([target='_self' i])")
        && !oldPrerender.includes("not([target='_blank' i])"));

    const blNewTab = JSON.stringify(bl.blanketRules() || {});
    check('Chrome 138+: blanket prerender admits new-tab links, prefetch still skips them',
        JSON.stringify(bl.blanketRules()?.prerender?.[0] || {}).includes(":not([target='_blank' i])")
        && !JSON.stringify(bl.blanketRules()?.prefetch?.[0] || {}).includes(":not([target='_blank' i])"),
        blNewTab.length + ' chars');

    // ---- 4.1.0: SPA detection ---------------------------------------------
    const spaKey = 'tm-qs-spa::https://site.test';
    const sp = build();
    sp.domReady();
    sp.load();
    await wait(20);
    check('blanket rules present before any soft navigation', Boolean(sp.blanketRules()));
    sp.navigateTo('/watch', { click: true });
    await wait(40);
    check('click-driven pushState marks the origin as an SPA', sp.store.has(spaKey));
    check('blanket rules are withdrawn the moment the SPA shows itself', !sp.blanketRules());

    const rs = build();
    rs.load();
    await wait(20);
    rs.navigateTo('/canonical', { push: false, click: true });
    const scroll = build();
    scroll.load();
    await wait(20);
    scroll.navigateTo('/scrolled-to', { push: true });
    await wait(40);
    check('replaceState is not an SPA signal', !rs.store.has(spaKey));
    check('a push with no link click is not an SPA signal', !scroll.store.has(spaKey));

    const legacySpa = build({ navigationApi: false });
    legacySpa.load();
    await wait(20);
    legacySpa.navigateTo('/watch', { click: true });
    await wait(40);
    check('pushState fallback also detects the SPA', legacySpa.store.has(spaKey));

    const scrollAfterAnchor = build({ pathname: '/blog/' });
    scrollAfterAnchor.load();
    await wait(20);
    scrollAfterAnchor.navigateTo('/blog/page/2/', { click: true, clickHref: '/blog/#comments' });
    await wait(40);
    check('a push to a URL other than the clicked link is not an SPA signal (infinite scroll)',
        !scrollAfterAnchor.store.has(spaKey));

    const known = build({ gm: Object.assign({ [spaKey]: JSON.stringify({ at: Date.now() }) }, seeded({ '/next': 5 })) });
    known.domReady();
    known.load();
    await wait(80);
    check('known SPA: no blanket rules, no prediction', known.specRules() === '', known.specRules() || 'nothing installed');
    known.pointerdown('/item?id=1');
    check('known SPA: pointerdown does not warm', known.specRules() === '');
    known.menu.get('Quicksilver: Status')();
    check('status explains why speculation is off on an SPA',
        (known.alerts[0] || '').includes('answers link clicks in-page'));

    // ---- 4.1.0: measured outcomes -----------------------------------------
    const statsOf = h => JSON.parse(h.store.get('tm-qs-stats::https://site.test') || '{}');
    const navOutcome = entry => build({ referrer: 'https://site.test/list', navEntries: [Object.assign({ type: 'navigate' }, entry)] });

    const hitPre = navOutcome({ activationStart: 140, deliveryType: '' });
    const hitPf = navOutcome({ activationStart: 0, deliveryType: 'navigational-prefetch' });
    const miss = build({ referrer: 'https://site.test/list', navEntries: [{ type: 'navigate', activationStart: 0, deliveryType: '' }],
        gm: { 'tm-qs-pending-nav::https://site.test': JSON.stringify({ href: 'https://site.test/article', at: Date.now() }) } });
    const unclicked = navOutcome({ activationStart: 0, deliveryType: '' });
    await wait(20);
    check('prerendered arrival counts as a prerender hit', (statsOf(hitPre).nav || {}).prerender === 1);
    check('prefetched arrival counts as a prefetch hit', (statsOf(hitPf).nav || {}).prefetch === 1);
    check('arrival from a clicked eligible link counts as a miss', (statsOf(miss).nav || {}).miss === 1);
    check('the click marker is consumed', !miss.store.has('tm-qs-pending-nav::https://site.test'));
    check('arrival with no eligible click (new tab, form, excluded link) is not scored',
        !unclicked.store.has('tm-qs-stats::https://site.test'));

    const clicker = build({ pathname: '/list' });
    clicker.load();
    await wait(20);
    const clickOn = (h, href, attrs = {}) => {
        const link = { href: new URL(href, h.sandbox.location.href).href,
            getAttribute: k => (k === 'href' ? href : (k in attrs ? attrs[k] : null)), rel: '', download: false };
        const target = Object.assign(Object.create(h.sandbox.Element.prototype), { closest: () => link });
        h.fireDoc('click', { button: 0, target });
    };
    clickOn(clicker, '/item?id=3', { target: 'preview' });
    check('a link into a named window leaves no marker', !clicker.store.has('tm-qs-pending-nav::https://site.test'));
    clickOn(clicker, '/item?id=4', { target: '_blank' });
    check('a new-tab link leaves a marker (it is prerenderable now)',
        (clicker.store.get('tm-qs-pending-nav::https://site.test') || '').includes('/item?id=4'));
    clickOn(clicker, '/item?id=3');
    check('an eligible click leaves a marker for the next page',
        (clicker.store.get('tm-qs-pending-nav::https://site.test') || '').includes('https://site.test/item?id=3'));

    // ---- 4.2.0: pointerdown on every tier -----------------------------------
    const slow = build({ connection: SLOW, pathname: '/news' });
    slow.domReady();
    await wait(20);
    const slowRules = slow.blanketRules();
    check('slow link: blanket rules still install, pointerdown only',
        Boolean(slowRules) && slowRules.prefetch.every(r => r.eagerness === 'conservative') && !slowRules.prerender,
        JSON.stringify(slowRules && slowRules.prefetch.map(r => r.eagerness)));
    slow.head.children.length = 0;
    slow.pointerdown('/item?id=9');
    check('slow link: pointerdown prefetches, never prerenders',
        slow.specRules().includes('"prefetch":[{"urls":["https://site.test/item?id=9"]') && !slow.specRules().includes('prerender'));
    slow.head.children.length = 0;
    slow.pointerdown('/elsewhere', { target: '_blank' });
    check('slow link: a new-tab link is not warmed (prefetch cannot follow it)', slow.specRules() === '');
    slow.menu.get('Quicksilver: Status')();
    check('status says slow links speculate on pointerdown', (slow.alerts[0] || '').includes('on pointerdown only'));

    const modPd = build({ connection: MODERATE, pathname: '/news' });
    modPd.domReady();
    await wait(20);
    modPd.head.children.length = 0;
    modPd.pointerdown('/item?id=5');
    check('3g: pointerdown prerenders', modPd.specRules().includes('"prerender":[{"urls":["https://site.test/item?id=5"]'));

    const slowStats = build({ connection: SLOW, referrer: 'https://site.test/list',
        navEntries: [{ type: 'navigate', activationStart: 0, deliveryType: 'navigational-prefetch' }] });
    await wait(20);
    check('slow link: outcomes are counted', (statsOf(slowStats).nav || {}).prefetch === 1);

    // ---- 4.2.0: wider prediction budgets ------------------------------------
    const three = seeded({ '/a': 4, '/b': 3, '/c': 1 });
    const pFast = build({ gm: three });
    pFast.load();
    await wait(80);
    const pFastRule = pFast.specRules();
    check('fast: two strong predictions prerender, the third prefetches',
        pFastRule.includes('"prerender":[{"urls":["https://site.test/a","https://site.test/b"]')
        && pFastRule.includes('"prefetch":[{"urls":["https://site.test/c"]'),
        (pFastRule.match(/\{"prerender":\[\{"urls":[^}]*\}\][^}]*\}/) || [''])[0].slice(0, 160));
    const pMod = build({ gm: three, connection: MODERATE });
    pMod.load();
    await wait(80);
    const pModRule = pMod.specRules();
    check('3g: one prediction prerenders, the rest prefetch',
        pModRule.includes('"prerender":[{"urls":["https://site.test/a"]')
        && pModRule.includes('"prefetch":[{"urls":["https://site.test/b","https://site.test/c"]'));

    // ---- 4.2.0 review fixes ---------------------------------------------------
    const rv = build({ pathname: '/home' });
    rv.domReady();
    await wait(20);
    const rvRules = JSON.stringify(rv.blanketRules() || {});
    const rvWarms = (href, attrs) => { rv.head.children.length = 0; rv.pointerdown(href, attrs); return rv.specRules() !== ''; };
    check('refused regardless of case: /Account/LogOff, /Cart/Remove/5, /Orders/Cancel/7',
        !rvWarms('/Account/LogOff') && !rvWarms('/Cart/Remove/5') && !rvWarms('/Orders/Cancel/7'));
    check('refused: the logoff family (/owa/logoff.owa, /sap/public/bc/icf/logoff)',
        !rvWarms('/owa/logoff.owa') && !rvWarms('/sap/public/bc/icf/logoff'));
    check('refused: read-on-view pages (/message/unread/, /notifications)',
        !rvWarms('/message/unread/') && !rvWarms('/notifications'));
    check('refused: compound and camelCase actions (/remove-from-cart/5, /cancelOrder, /DeleteItem)',
        !rvWarms('/remove-from-cart/5') && !rvWarms('/vote-up-comment/5') && !rvWarms('/cancelOrder') && !rvWarms('/DeleteItem?id=3'));
    check('warmed: WordPress-style slug with trailing slash', rvWarms('/blog/like-a-pro-guide/'));
    check('refused: a bare <a download>', !rvWarms('/files/export', { download: '' }));
    check('hover rules exclude mixed-case paths via case-insensitive selectors',
        rvRules.includes("a[href*='/account' i]") && rvRules.includes("a[href*='/logoff' i]") && !rvRules.includes('/*/'));

    const unreadPrediction = build({ gm: seeded({ '/message/unread/': 5 }) });
    unreadPrediction.load();
    await wait(80);
    check('prediction refuses a read-on-view page', !unreadPrediction.specRules().includes('unread'));

    const now = Date.now();
    const full = build({ pathname: '/fresh', referrer: 'https://site.test/list', gm: { 'tm-qs-transitions::https://site.test': JSON.stringify({
        '/list': { t: { '/a': { n: 3, at: now - 1000 }, '/b': { n: 3, at: now - 1000 }, '/c': { n: 3, at: now - 1000 }, '/d': { n: 3, at: now - 1000 } }, at: now - 1000 } }) } });
    await wait(20);
    const fullTargets = (transOf(full)['/list'] || {}).t || {};
    check('a new destination is learned even when four are already stored',
        Boolean(fullTargets['/fresh']) && Object.keys(fullTargets).length === 4, Object.keys(fullTargets).join(','));

    const staleTargets = build({ gm: { 'tm-qs-transitions::https://site.test': JSON.stringify({
        '/article': { t: { '/old': { n: 9, at: now - 15 * 24 * 3600 * 1000 }, '/new': { n: 2, at: now } }, at: now } }) } });
    staleTargets.load();
    await wait(80);
    check('targets age out on their own, even while the source stays active',
        !staleTargets.specRules().includes('/old') && staleTargets.specRules().includes('/new'));

    const legacyCounts = build({ gm: seeded({ '/next': 3 }) });
    legacyCounts.load();
    await wait(80);
    check('4.1.x bare-count targets still predict', legacyCounts.specRules().includes('/next'));

    const textWins = build();
    textWins.domReady();
    await wait(20);
    textWins.emitLcp({ url: 'https://cdn.site.test/logo.png', startTime: 300, element: makeEl('img') });
    textWins.emitLcp({ url: '', startTime: 900, element: makeEl('h1') });
    textWins.load();
    const picture = build({ pathname: '/gallery' });
    picture.domReady();
    await wait(20);
    const pictureImg = makeEl('img');
    pictureImg.parentElement = { tagName: 'PICTURE' };
    pictureImg.setAttribute('srcset', 'hero-800.jpg 800w, hero-1600.jpg 1600w');
    picture.emitLcp({ url: 'https://cdn.site.test/hero-1600.avif', startTime: 700, element: pictureImg });
    picture.load();
    const activated = build({ pathname: '/landed', navEntries: [{ type: 'navigate', activationStart: 400 }] });
    activated.domReady();
    await wait(20);
    activated.emitLcp({ url: 'https://cdn.site.test/h.jpg', startTime: 1000, element: makeEl('img') });
    activated.load();
    await wait(3400);
    check('a text LCP that outgrows an earlier logo leaves no hero record', !lcpOf(textWins)['/article']);
    const pictureRec = lcpOf(picture)['/gallery'];
    check('a <picture> hero records the exact URL and no fallback srcset',
        Boolean(pictureRec) && pictureRec.url.endsWith('.avif') && !pictureRec.srcset);
    const vitalsOf = h => JSON.parse(h.store.get('tm-qs-vitals::https://site.test') || '{}');
    check('LCP samples are measured from activation', (vitalsOf(activated).lcp || [])[0] === 600,
        JSON.stringify(vitalsOf(activated).lcp));

    const csp = build({ pathname: '/home' });
    csp.domReady();
    await wait(20);
    csp.fireDoc('securitypolicyviolation', { disposition: 'report', violatedDirective: 'script-src-elem', blockedURI: 'inline' });
    csp.fireDoc('securitypolicyviolation', { disposition: 'enforce', violatedDirective: 'script-src-elem', blockedURI: 'https://ads.test/x.js' });
    csp.head.children.length = 0;
    csp.pointerdown('/item?id=1');
    check('report-only or unrelated script-src violations keep speculation rules',
        csp.specRules().includes('prerender'), csp.specRules() || 'no rules');
    csp.fireDoc('securitypolicyviolation', { disposition: 'enforce', violatedDirective: 'script-src-elem', blockedURI: 'inline' });
    csp.head.children.length = 0;
    csp.pointerdown('/item?id=2');
    check('an enforced inline block still falls back to <link rel=prefetch>',
        csp.head.children.some(c => c.rel === 'prefetch' && String(c.href).includes('/item?id=2')));

    const fonts = build();
    const fontRule = family => Object.assign(Object.create(fonts.sandbox.CSSFontFaceRule.prototype), {
        style: { fontDisplay: '', getPropertyValue: k => (k === 'font-family' ? family : '') } });
    const iconRule = fontRule('"FontAwesome"');
    const textRule = fontRule('"Inter"');
    fonts.sandbox.document.styleSheets.push({ cssRules: [iconRule, textRule] });
    fonts.domReady();
    await wait(20);
    check('font-display is set on text fonts but not on icon fonts',
        textRule.style.fontDisplay === 'swap' && iconRule.style.fontDisplay === '');

    check('the script declares @noframes', /\/\/ @noframes/.test(fs.readFileSync(path.join(__dirname, '..', 'Quicksilver.js'), 'utf8')));

    const old = build({ chromeVersion: 140 });
    old.domReady();
    await wait(20);
    check('before Chrome 143, same-origin prefetch stays moderate', old.blanketRules()?.prefetch[0].eagerness === 'moderate');
    const crossText = JSON.stringify(bl.blanketRules()?.prefetch[1] || {});
    check('cross-origin rule excludes action paths on any host', crossText.includes("a[href*='/vote' i]"));
    check('all-sites totals are kept alongside', JSON.parse(miss.store.get('tm-qs-stats-all') || '{}').nav?.miss === 1);

    const typed = build({ navEntries: [{ type: 'navigate' }] });
    const spaNav = build({ referrer: 'https://site.test/list', navEntries: [{ type: 'navigate' }],
        gm: { [spaKey]: JSON.stringify({ at: Date.now() }) } });
    await wait(20);
    check('typed URLs and known-SPA origins are not counted',
        !typed.store.has('tm-qs-stats::https://site.test') && !spaNav.store.has('tm-qs-stats::https://site.test'));

    const hero = build({ gm: lcpSeed({ vw: 1280, dpr: 2 }) });
    hero.domReady();
    await wait(20);
    hero.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 700, element: makeEl('img') });
    hero.load();
    const heroWrong = build({ gm: lcpSeed({ vw: 1280, dpr: 2 }) });
    heroWrong.domReady();
    await wait(20);
    heroWrong.emitLcp({ url: 'https://cdn.site.test/other.jpg', startTime: 700, element: makeEl('img') });
    heroWrong.load();
    await wait(3400);
    check('hero preload that painted counts as a hit', (statsOf(hero).hero || {}).hit === 1);
    check('hero preload of the wrong image counts as a miss', (statsOf(heroWrong).hero || {}).miss === 1);

    const rep = build({ gm: {
        'tm-qs-stats::https://site.test': JSON.stringify({ nav: { prerender: 3, prefetch: 5, miss: 2 }, hero: { hit: 4, miss: 1 } }),
        'tm-qs-stats-all': JSON.stringify({ nav: { prerender: 0, prefetch: 0, miss: 12 } })
    } });
    await wait(20);
    rep.menu.get('Quicksilver: Status')();
    const repText = rep.alerts[0] || '';
    check('status reports the site hit rate', repText.includes('80% hit (8 of 10) — prerendered 3, prefetched 5, missed 2'),
        (repText.split('\n').find(l => l.includes('% hit')) || '').trim());
    check('status reports hero accuracy', repText.includes('this site: 4 of 5'));
    check('status flags speculation that never lands', repText.includes('"Preload pages"'));


    // ---- 4.3.0: Soft Navigations (Chrome 151+) -----------------------------
    // Entry shapes are the ones Chrome 153 produced for a real click →
    // pushState → paint: the soft-navigation entry is named by the new URL,
    // and the interaction-contentful-paint entry wraps an LCP entry and
    // shares the soft navigation's interactionId.
    const ROUTE_HERO = 'https://cdn.site.test/route-hero.jpg';
    const softNavTo = (h, p, interactionId) => h.emitEntry('soft-navigation',
        { name: 'https://site.test' + p, interactionId, navigationId: interactionId + 1000 });
    const icp = (h, interactionId, url, element) => h.emitEntry('interaction-contentful-paint', {
        interactionId, navigationId: interactionId + 1000,
        largestContentfulPaint: { url, startTime: 40, element: element || makeEl(url ? 'img' : 'h1') }
    });
    const spaFlagOf = h => h.store.get('tm-qs-spa::https://site.test');

    const softA = build({ softNav: true });
    softA.domReady();
    await wait(20);
    softA.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 900, element: makeEl('img') });
    softA.load();
    await wait(20);
    softA.navigateTo('/spa-route', { click: true });
    await wait(10);
    softNavTo(softA, '/spa-route', 7);
    icp(softA, 7, ROUTE_HERO);

    // The paint can be delivered before its soft-navigation entry.
    const softEarly = build({ softNav: true });
    softEarly.load();
    await wait(20);
    softEarly.navigateTo('/spa-route', { click: true });
    await wait(10);
    icp(softEarly, 9, ROUTE_HERO);
    softNavTo(softEarly, '/spa-route', 9);

    // ...and the soft-navigation entry can beat the route watcher's deferred turn.
    const softRace = build({ softNav: true });
    softRace.load();
    await wait(20);
    softRace.navigateTo('/spa-route', { click: true });
    softNavTo(softRace, '/spa-route', 11);
    await wait(10);
    icp(softRace, 11, ROUTE_HERO);

    // A later click on the same route (a modal opening) paints under the
    // same navigationId in Chrome 153, but is a different interaction.
    const softModal = build({ softNav: true });
    softModal.load();
    await wait(20);
    softModal.navigateTo('/spa-route', { click: true });
    await wait(10);
    softNavTo(softModal, '/spa-route', 13);
    icp(softModal, 13, '');
    softModal.emitEntry('interaction-contentful-paint', { interactionId: 14, navigationId: 1013,
        largestContentfulPaint: { url: 'https://cdn.site.test/modal.jpg', startTime: 900, element: makeEl('img') } });

    // A headline that outgrows the first image paint replaces it, as with LCP.
    const softText = build({ softNav: true });
    softText.load();
    await wait(20);
    softText.navigateTo('/spa-route', { click: true });
    await wait(10);
    softNavTo(softText, '/spa-route', 15);
    icp(softText, 15, ROUTE_HERO);
    icp(softText, 15, '');

    // Silence is not evidence the hero is gone: the browser reports no soft
    // navigation for some route changes at all.
    const softSilent = build({ softNav: true, gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/spa-route': { url: ROUTE_HERO, vw: 1280, dpr: 2, at: Date.now(), seen: 3 } }) } });
    softSilent.load();
    await wait(20);
    softSilent.navigateTo('/spa-route', { click: true });

    // Without the API, 4.2.0's behaviour: nothing learned client-side.
    const softOff = build({ softNav: false });
    softOff.load();
    await wait(20);
    softOff.navigateTo('/spa-route', { click: true });
    await wait(10);
    softNavTo(softOff, '/spa-route', 17);
    icp(softOff, 17, ROUTE_HERO);

    // Chrome flags a load slowed by a busy machine; keep it out of the median.
    const busy = build({ navEntries: [{ type: 'navigate', confidence: { value: 'low', randomizedTriggerRate: 0.5 } }] });
    busy.domReady();
    await wait(20);
    busy.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 4000, element: makeEl('img') });
    busy.load();
    const calm = build({ navEntries: [{ type: 'navigate', confidence: { value: 'high', randomizedTriggerRate: 0.5 } }] });
    calm.domReady();
    await wait(20);
    calm.emitLcp({ url: 'https://cdn.site.test/hero.jpg', startTime: 1000, element: makeEl('img') });
    calm.load();

    await wait(3400);
    const softRec = lcpOf(softA)['/spa-route'];
    check('soft navigation: route hero learned from interaction-contentful-paint',
        Boolean(softRec) && softRec.url === ROUTE_HERO && softRec.seen === 1, JSON.stringify(softRec || null));
    check('soft navigation: hard-load hero still recorded under its own route',
        Boolean(lcpOf(softA)['/article']) && lcpOf(softA)['/article'].url === 'https://cdn.site.test/hero.jpg');
    check('soft navigation: route paint kept out of the page-load LCP median',
        (vitalsOf(softA).lcp || []).length === 1 && vitalsOf(softA).lcp[0] === 900, JSON.stringify(vitalsOf(softA)));
    check('soft navigation: paint delivered before its entry is still claimed',
        (lcpOf(softEarly)['/spa-route'] || {}).url === ROUTE_HERO);
    check('soft navigation: entry delivered before the route watcher is still claimed',
        (lcpOf(softRace)['/spa-route'] || {}).url === ROUTE_HERO);
    check('soft navigation: a later interaction on the route (modal) is not the hero',
        !lcpOf(softModal)['/spa-route'], JSON.stringify(lcpOf(softModal)['/spa-route'] || null));
    check('soft navigation: a larger text paint displaces the image candidate',
        !lcpOf(softText)['/spa-route']);
    check('soft navigation: silence does not erode an existing record',
        (lcpOf(softSilent)['/spa-route'] || {}).seen === 3);
    check('soft navigation: ignored where the browser does not advertise it',
        !lcpOf(softOff)['/spa-route']);
    check('low-confidence navigation kept out of the LCP median',
        Boolean(lcpOf(busy)['/article']) && !(vitalsOf(busy).lcp || []).length, JSON.stringify(vitalsOf(busy)));
    check('high-confidence navigation still sampled', (vitalsOf(calm).lcp || [])[0] === 1000);

    // Second and third visits: two sightings, then the route hero is preloaded
    // the moment the router navigates there.
    const softB = build({ softNav: true, gm: Object.fromEntries(softA.store) });
    softB.load();
    await wait(20);
    softB.navigateTo('/spa-route', { click: true });
    await wait(10);
    softNavTo(softB, '/spa-route', 21);
    icp(softB, 21, ROUTE_HERO);
    await wait(3400);
    check('soft navigation: second sighting raises confidence', (lcpOf(softB)['/spa-route'] || {}).seen === 2);
    const softC = build({ softNav: true, gm: Object.fromEntries(softB.store) });
    softC.load();
    await wait(20);
    softC.navigateTo('/spa-route', { click: true });
    await wait(20);
    check('soft navigation: learned route hero preloaded on the client-side navigation',
        softC.head.children.some(c => c.rel === 'preload' && c.href === ROUTE_HERO));

    // SPA detection from soft-navigation entries: a router that pushes only
    // after a slow fetch, past the 5 s click window.
    const slowRouter = build({ softNav: true });
    slowRouter.domReady();
    await wait(20);
    const hadRules = Boolean(slowRouter.blanketRules());
    slowRouter.clickLink('/detail');
    const anchorPage = build({ softNav: true });
    anchorPage.domReady();
    await wait(20);
    anchorPage.clickLink('/article#comments');
    const strayPush = build({ softNav: true });
    strayPush.domReady();
    await wait(20);
    strayPush.clickLink('/detail');
    await wait(5200);
    slowRouter.navigateTo('/detail');
    await wait(10);
    check('slow router: click-window heuristic alone misses it', !spaFlagOf(slowRouter));
    softNavTo(slowRouter, '/detail', 31);
    check('slow router: soft-navigation entry for the clicked link marks the SPA', Boolean(spaFlagOf(slowRouter)));
    check('slow router: blanket rules withdrawn for this visit', hadRules && !slowRouter.blanketRules());
    anchorPage.navigateTo('/article');
    softNavTo(anchorPage, '/article#comments', 33);
    check('in-page anchor soft navigation does not mark the SPA', !spaFlagOf(anchorPage));
    strayPush.navigateTo('/page/2');
    softNavTo(strayPush, '/page/2', 35);
    check('soft navigation to a URL nobody clicked does not mark the SPA', !spaFlagOf(strayPush));


    // ---- 4.3.0: hints survive injection before <html> exists ---------------
    const bare = build({ bareDocument: true, gm: { 'tm-qs-lcp::https://site.test': JSON.stringify({
        '/article': { url: 'https://cdn.site.test/hero.jpg', vw: 1280, dpr: 2, at: Date.now(), seen: 2 } }) } });
    await wait(10);
    const earlyEmpty = !bare.head.children.some(c => c.rel === 'preload');
    bare.growHead();
    check('hero preload waits for <head> when injected before <html> exists',
        earlyEmpty && bare.head.children.some(c => c.rel === 'preload' && c.href === 'https://cdn.site.test/hero.jpg'));


    // A block of their own: these names are taken higher up.
    {
    // ---- 4.3.0: route changes come from the commit, not the navigate event --
    const deferred = build({ pathname: '/app' });
    deferred.load();
    await wait(10);
    const commit = deferred.deferredNavigateTo('/app/route');
    await wait(20);
    check('a deferred commit records nothing before the URL changes', !transOf(deferred)['/app']);
    commit();
    await wait(20);
    check('a precommitHandler route change is still recorded',
        Boolean(transOf(deferred)['/app'] && transOf(deferred)['/app'].t['/app/route']),
        Object.keys(transOf(deferred)).join(',') || 'nothing stored');

    const deferredHero = build({ softNav: true });
    deferredHero.domReady();
    await wait(10);
    deferredHero.load();
    await wait(10);
    deferredHero.clickLink('/spa-route');
    const commitHero = deferredHero.deferredNavigateTo('/spa-route');
    await wait(20);
    commitHero();
    await wait(10);
    softNavTo(deferredHero, '/spa-route', 41);
    icp(deferredHero, 41, ROUTE_HERO);
    deferredHero.fireWin('pagehide');
    check('a precommitHandler route still learns its hero',
        lcpOf(deferredHero)['/spa-route'] && lcpOf(deferredHero)['/spa-route'].url === ROUTE_HERO,
        JSON.stringify(Object.keys(lcpOf(deferredHero))));

    // ---- 4.3.0: bfcache ----------------------------------------------------
    const bf = build({ pathname: '/news' });
    bf.domReady();
    await wait(20);
    const bfRules = () => bf.head.children.filter(c => c.type === 'speculationrules' && String(c.textContent).includes('item?id=7'));
    bf.pointerdown('/item?id=7');
    const firstWarm = bfRules()[0];
    bf.pointerdown('/item?id=7');
    check('pressing the same link twice keeps one rule', bfRules().length === 1 && bfRules()[0] === firstWarm);
    bf.fireWin('pageshow', { persisted: false });
    check('an ordinary pageshow leaves the warm link alone', bfRules()[0] === firstWarm);
    bf.fireWin('pageshow', { persisted: true });
    check('bfcache restore drops the spent rule', bfRules().length === 0);
    bf.pointerdown('/item?id=7');
    check('the link that left the page warms again after a bfcache restore',
        bfRules().length === 1 && bfRules()[0] !== firstWarm);

    const bfPredict = build({ gm: seeded({ '/next': 4 }) });
    bfPredict.load();
    await wait(80);
    const predictedRule = () => bfPredict.head.children.find(c => c.type === 'speculationrules' && String(c.textContent).includes('/next'));
    const predictedBefore = predictedRule();
    bfPredict.fireWin('pageshow', { persisted: true });
    check('a bfcache restore renews the prediction', Boolean(predictedRule()) && predictedRule() !== predictedBefore);

    // ---- 4.3.0: blanket rules follow the connection -------------------------
    const tierTab = build({ pathname: '/news' });
    tierTab.domReady();
    await wait(20);
    const blanketScripts = h => h.head.children.filter(c => c.type === 'speculationrules' && String(c.textContent).includes('"where"'));
    check('fast link starts with hover prerender', Boolean(tierTab.blanketRules().prerender));
    const fastScript = blanketScripts(tierTab)[0];
    tierTab.setConnection(FAST);
    check('a change within the tier keeps the rules', blanketScripts(tierTab)[0] === fastScript);
    tierTab.setConnection(SLOW);
    check('moving to a slow link drops hover prerender and hover prefetch',
        blanketScripts(tierTab).length === 1 && !tierTab.blanketRules().prerender
        && tierTab.blanketRules().prefetch.every(r => r.eagerness === 'conservative'));
    tierTab.setConnection(FAST);
    check('moving back restores hover prerender', blanketScripts(tierTab).length === 1 && Boolean(tierTab.blanketRules().prerender));
    tierTab.setConnection(SLOW, { silent: true });
    tierTab.fireWin('pageshow', { persisted: true });
    check('a change missed in the bfcache is picked up on restore', !tierTab.blanketRules().prerender);

    const tierSpa = build({ gm: { 'tm-qs-spa::https://site.test': JSON.stringify({ at: Date.now() }) } });
    tierSpa.domReady();
    await wait(20);
    tierSpa.setConnection(SLOW);
    check('a connection change does not bring rules back on a known SPA', tierSpa.blanketRules() === null);

    // ---- 4.3.0: the no-vary hint is gone -------------------------------------
    const noVary = build({ pathname: '/news' });
    noVary.domReady();
    await wait(20);
    check('no rule claims expects_no_vary_search', noVary.specRules() !== '' && !noVary.specRules().includes('expects_no_vary_search'));

    // ---- 4.3.0: Save-Data blocks speculation --------------------------------
    const hintOf = h => h.head.children.find(c => c.rel === 'prefetch');
    const saver = build({ connection: SAVE_DATA, pathname: '/news' });
    saver.domReady();
    await wait(20);
    check('Save-Data: no blanket rules', saver.specRules() === '');
    saver.pointerdown('/item?id=9');
    check('Save-Data: a press warms nothing, by rule or by hint', saver.specRules() === '' && !hintOf(saver));
    saver.menu.get('Quicksilver: Status')();
    check('Save-Data: status says Chrome blocks it', (saver.alerts[0] || '').includes('blocks speculation under Save-Data'));

    const saverArrival = build({ connection: SAVE_DATA, referrer: 'https://site.test/list', navEntries: [{ type: 'navigate', activationStart: 0, deliveryType: '' }],
        gm: { 'tm-qs-pending-nav::https://site.test': JSON.stringify({ href: 'https://site.test/article', at: Date.now(), from: '/list' }) } });
    await wait(20);
    check('Save-Data: a click is not scored as a miss', !saverArrival.store.has('tm-qs-stats::https://site.test'));
    check('Save-Data: the transition is still learned, and the marker consumed',
        Boolean(transOf(saverArrival)['/list']) && !saverArrival.store.has('tm-qs-pending-nav::https://site.test'));

    // ---- 4.3.0: the prefetch fallback can double a page; not on a slow link --
    const blockInline = h => h.fireDoc('securitypolicyviolation', { disposition: 'enforce', violatedDirective: 'script-src-elem', blockedURI: 'inline' });
    const slowCsp = build({ connection: SLOW, pathname: '/news' });
    slowCsp.domReady();
    await wait(20);
    slowCsp.head.children.length = 0;
    blockInline(slowCsp);
    slowCsp.pointerdown('/item?id=3');
    check('strict CSP on a slow link: no prefetch fallback', !hintOf(slowCsp));
    const fastCsp = build({ pathname: '/news' });
    fastCsp.domReady();
    await wait(20);
    blockInline(fastCsp);
    fastCsp.pointerdown('/item?id=3');
    check('strict CSP on a fast link: prefetch fallback stays', Boolean(hintOf(fastCsp)));

    // ---- 4.3.0: sizes="auto" is never replayed into a preload -----------------
    const heroWith = (sizes) => {
        const el = makeEl('img');
        el.setAttribute('srcset', 'small.jpg 400w, big.jpg 1600w');
        el.setAttribute('sizes', sizes);
        return el;
    };
    const learnedSizes = async sizes => {
        const h = build();
        h.domReady();
        await wait(5);
        h.emitLcp({ url: 'https://cdn.site.test/small.jpg', startTime: 900, element: heroWith(sizes) });
        h.load();
        h.fireWin('pagehide');
        return lcpOf(h)['/article'];
    };
    const autoOnly = await learnedSizes('auto');
    check('sizes="auto" alone: learned as the exact URL, no srcset', Boolean(autoOnly) && !autoOnly.srcset && !autoOnly.sizes, JSON.stringify(autoOnly));
    const autoFallback = await learnedSizes('auto, 50vw');
    check('sizes="auto, 50vw": the author fallback is kept',
        Boolean(autoFallback) && autoFallback.sizes === '50vw' && Boolean(autoFallback.srcset), JSON.stringify(autoFallback));
    const plainSizes = await learnedSizes('(min-width: 800px) 50vw, 100vw');
    check('ordinary sizes are untouched', Boolean(plainSizes) && plainSizes.sizes === '(min-width: 800px) 50vw, 100vw');

    const oldAuto = build({ gm: lcpSeed({ vw: 1280, dpr: 2, srcset: 'small.jpg 400w, big.jpg 1600w', sizes: 'auto' }) });
    await wait(10);
    const oldAutoLink = oldAuto.head.children.find(c => c.rel === 'preload');
    check('a stored sizes="auto" record preloads the exact URL',
        Boolean(oldAutoLink) && oldAutoLink.getAttribute('imagesizes') === null && oldAutoLink.getAttribute('imagesrcset') === null);
    const oldAutoFallback = build({ gm: lcpSeed({ vw: 1280, dpr: 2, srcset: 'small.jpg 400w, big.jpg 1600w', sizes: 'auto, 50vw' }) });
    await wait(10);
    const oldFallbackLink = oldAutoFallback.head.children.find(c => c.rel === 'preload');
    check('a stored "auto, 50vw" record replays only the fallback', Boolean(oldFallbackLink) && oldFallbackLink.getAttribute('imagesizes') === '50vw');
    const zoomedAuto = build({ gm: lcpSeed({ vw: 1280, dpr: 1, srcset: 'small.jpg 400w, big.jpg 1600w', sizes: 'auto' }) });
    await wait(10);
    check('a sizes="auto" record is a src-only hero when the density changed', !hasPreload(zoomedAuto));

    // ---- 4.3.0: where a navigation came from, by Referrer-Policy --------------
    const arrival = (referrer, activationValue, gm = {}) => build({ referrer, pathname: '/dest', activation: activationValue, gm,
        navEntries: [{ type: 'navigate', activationStart: 0, deliveryType: '' }] });
    const marker = (extra = {}) => ({ 'tm-qs-pending-nav::https://site.test': JSON.stringify(
        Object.assign({ href: 'https://site.test/dest', at: Date.now(), from: '/list/page' }, extra)) });

    const strictOrigin = arrival('https://site.test/', { from: { url: 'https://site.test/list/page' }, navigationType: 'push' });
    await wait(10);
    check('strict-origin: activation.from beats the bare-origin referrer',
        Boolean(transOf(strictOrigin)['/list/page']) && !transOf(strictOrigin)['/'], Object.keys(transOf(strictOrigin)).join(','));

    const originOnly = arrival('https://site.test/', { from: { url: null }, navigationType: 'push' });
    await wait(10);
    check('origin: a hidden source is not filed under the homepage', Object.keys(transOf(originOnly)).length === 0, Object.keys(transOf(originOnly)).join(','));

    const noReferrer = arrival('', { from: { url: null }, navigationType: 'push' }, marker());
    await wait(10);
    check('no-referrer: the click marker supplies the source',
        Boolean(transOf(noReferrer)['/list/page'] && transOf(noReferrer)['/list/page'].t['/dest']));
    check('no-referrer: the click is scored', (statsOf(noReferrer).nav || {}).miss === 1);

    const staleMarker = arrival('', { from: { url: null }, navigationType: 'push' }, marker({ at: Date.now() - 2 * 60 * 1000 }));
    const wrongMarker = arrival('', { from: { url: null }, navigationType: 'push' }, marker({ href: 'https://site.test/other' }));
    await wait(10);
    check('a stale or mismatched marker supplies nothing',
        Object.keys(transOf(staleMarker)).length === 0 && Object.keys(transOf(wrongMarker)).length === 0);
    check('a stale marker is still consumed', !staleMarker.store.has('tm-qs-pending-nav::https://site.test'));

    const newTabArrival = arrival('https://site.test/list', { from: null, navigationType: 'push' });
    await wait(10);
    check('new tab: with no activation entry the referrer still counts', Boolean(transOf(newTabArrival)['/list']));

    const reloadArrival = build({ referrer: 'https://site.test/list', pathname: '/dest', navEntries: [{ type: 'reload' }],
        activation: { from: { url: 'https://site.test/dest' }, navigationType: 'reload' } });
    await wait(10);
    check('a reload still records nothing', Object.keys(transOf(reloadArrival)).length === 0);

    const pressed = build({ pathname: '/list/page' });
    pressed.load();
    await wait(10);
    clickOn(pressed, '/dest');
    check('the click marker records where it was pressed',
        (pressed.store.get('tm-qs-pending-nav::https://site.test') || '').includes('"from":"/list/page"'));

    // ---- 4.3.0: rules try GM_addElement first ---------------------------------
    const added = [];
    const viaGm = build({ pathname: '/news', gmAddElement: (parent, tag, attrs) => {
        const el = Object.assign(makeEl(tag), attrs);
        parent.appendChild(el);
        added.push(el);
        return el;
    } });
    viaGm.domReady();
    await wait(20);
    check('blanket rules go through GM_addElement', added.length === 1 && Boolean(viaGm.blanketRules()));
    viaGm.pointerdown('/item?id=1');
    viaGm.pointerdown('/item?id=2');
    check('a press goes through GM_addElement and replaces the last',
        added.length === 3 && viaGm.specRules().includes('id=2') && !viaGm.specRules().includes('id=1'));

    const gmNull = build({ pathname: '/news', gmAddElement: () => null });
    const gmThrows = build({ pathname: '/news', gmAddElement: () => { throw new Error('refused'); } });
    gmNull.domReady();
    gmThrows.domReady();
    await wait(20);
    check('GM_addElement returning null falls back', Boolean(gmNull.blanketRules()));
    check('GM_addElement throwing falls back', Boolean(gmThrows.blanketRules()));

    // ---- 4.3.0: Part 7 only touches media that starts empty ---------------------
    const media = build({ pathname: '/feed' });
    await wait(5);
    const emptyImg = media.mediaEl('img');
    const emptyFrame = media.mediaEl('iframe');
    const sourced = media.mediaEl('img', { src: '/a.jpg' });
    const sourcedSet = media.mediaEl('img', { srcset: '/a.jpg 1x' });
    const authored = media.mediaEl('img', { loading: 'eager' });
    media.addNodes([emptyImg, emptyFrame, sourced, sourcedSet, authored]);
    check('media with a source, or an author loading attribute, is never watched',
        !media.isWatched(sourced) && !media.isWatched(sourcedSet) && !media.isWatched(authored));
    check('sourced media gets no attributes', sourced.getAttribute('loading') === null && sourced.getAttribute('fetchpriority') === null);
    check('empty media is watched', media.isWatched(emptyImg) && media.isWatched(emptyFrame));
    media.sight(emptyImg);
    media.sight(emptyFrame);
    check('empty media below the fold goes lazy', emptyImg.getAttribute('loading') === 'lazy' && emptyFrame.getAttribute('loading') === 'lazy');
    check('no fetchpriority hint any more', emptyImg.getAttribute('fetchpriority') === null);
    check('a sighting ends the watch', !media.isWatched(emptyImg));

    const near = media.mediaEl('img');
    const above = media.mediaEl('img');
    const boxless = media.mediaEl('img');
    const filled = media.mediaEl('img');
    media.addNodes([near, above, boxless, filled]);
    media.sight(near, { isIntersecting: true, top: 1000 });
    media.sight(above, { top: -3000 });
    media.sight(boxless, { width: 0, height: 0 });
    filled.setAttribute('src', '/late.jpg');
    media.sight(filled);
    check('near the viewport, above it, boxless, or filled by now: left alone',
        [near, above, boxless, filled].every(el => el.getAttribute('loading') === null));

    const noLayout = build({ pathname: '/feed' });
    let layoutReads = 0;
    const measured = noLayout.mediaEl('img');
    measured.getBoundingClientRect = () => { layoutReads++; return { top: 5000, width: 300, height: 200 }; };
    noLayout.sandbox.document.images = [measured];
    noLayout.domReady();
    noLayout.load();
    noLayout.addNodes([measured]);
    await wait(60);
    check('Part 7 forces no layout', layoutReads === 0, layoutReads + ' reads');

    }

    {
    // ---- 5.0.0: site layer -----------------------------------------------------
    // Everything an element can be added through, so a test sees styles and
    // page-world scripts whichever path they took.
    const capture = () => {
        const added = [];
        const fn = (parent, tag, attrs) => {
            const el = makeEl(tag);
            Object.assign(el, attrs);
            added.push({ tag, attrs });
            parent.appendChild(el);
            return el;
        };
        fn.added = added;
        fn.styles = () => added.filter(a => a.tag === 'style').map(a => a.attrs.textContent);
        fn.pageScripts = () => added.filter(a => a.tag === 'script' && a.attrs.type !== 'speculationrules').map(a => a.attrs.textContent);
        return fn;
    };
    const siteBuild = (host, opts = {}) => {
        const gmAddElement = capture();
        const env = build(Object.assign({ host, gmAddElement }, opts));
        env.cap = gmAddElement;
        return env;
    };
    const linkOn = (env, href) => {
        const link = {
            href: new URL(href, env.sandbox.location.href).href, attrs: { href }, target: '', rel: '',
            getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
            setAttribute(k, v) { this.attrs[k] = v; if (k === 'href') this.href = new URL(v, env.sandbox.location.href).href; }
        };
        const target = Object.assign(Object.create(env.sandbox.Element.prototype), { closest: () => link });
        return { link, target };
    };

    // Host gating: anchored, so a lookalike or a sibling service gets nothing.
    const styled = host => siteBuild(host).cap.styles().join('\n');
    check('Amazon AU and US get the Amazon tweaks', styled('www.amazon.com.au').includes('AdHolder') && styled('www.amazon.com').includes('AdHolder'));
    const lookalikes = ['amazonaws.com', 'www.amazon-adsystem.com', 'aws.amazon.com', 'www.amazon.com.au.evil.test',
        'youtube.com.evil.test', 'notyoutube.com', 'ithome.com.cn', 'site.test'];
    const leaked = lookalikes.filter(h => styled(h) !== '');
    check('lookalikes and sibling services get nothing', leaked.length === 0, leaked.join(',') || 'none');
    check('rednote and xiaohongshu get the login-wall fix',
        styled('www.rednote.com').includes('xhs-login-card') && styled('www.xiaohongshu.com').includes('xhs-login-card'));
    check('IT之家 gets its tweaks', styled('www.ithome.com').includes('down_app'));
    check('the rednote fix restores scrolling only while the login card exists',
        /html:has\(\.xhs-login-card\), body:has\(\.xhs-login-card\) \{ overflow: auto !important; \}/.test(styled('www.rednote.com')));

    // Amazon: every product link shape becomes /dp/<ASIN>.
    const amz = siteBuild('www.amazon.com.au', { pathname: '/s', search: '?k=usb+c+cable' });
    const rewrite = (href, type = 'pointerover') => {
        const { link, target } = linkOn(amz, href);
        amz.fireWin(type, { target, button: 0 });
        return link.getAttribute('href');
    };
    const shapes = [
        ['/UGREEN-Extension/dp/B08NTCD6VQ/ref=sr_1_5_pp?dib=eyJ2&dib_tag=se&keywords=usb&qid=1&sr=8-5', 'https://www.amazon.com.au/dp/B08NTCD6VQ'],
        ['/gp/product/B0GNCPWJH9/ref=ewc_pr_img_1', 'https://www.amazon.com.au/dp/B0GNCPWJH9'],
        ['/sspa/click?ie=UTF8&spc=MTo0&url=%2FAmazon-Basics%2Fdp%2FB07CWNJLQ8%2Fref%3Dsr_1_1_sspa%3Fpsc%3D1', 'https://www.amazon.com.au/dp/B07CWNJLQ8?psc=1'],
        ['/Some-Title/dp/B0DPKLYCLK/ref=x?th=1&smid=A1B2C3&keywords=k', 'https://www.amazon.com.au/dp/B0DPKLYCLK?th=1&smid=A1B2C3'],
        ['/Some-Title/dp/B0DPKLYCLK/ref=cm_cr#customerReviews', 'https://www.amazon.com.au/dp/B0DPKLYCLK#customerReviews'],
        ['https://www.amazon.com.au/gp/aw/d/0141439513/ref=mw', 'https://www.amazon.com.au/dp/0141439513']
    ];
    const wrong = shapes.filter(([from, to]) => rewrite(from) !== to).map(([from]) => from.slice(0, 30));
    check('each product link shape becomes /dp/<ASIN>, keeping variation, seller and hash', wrong.length === 0, wrong.join(' | ') || 'all six');
    const untouched = ['/dp/B0DPKLYCLK', '/gp/cart/view.html?ref_=nav_cart', '/s?k=usb', '/gp/buy/spc/handlers/display.html',
        'https://sponsored-ads.amazon.com.au/clk?p=eAFVj19', 'https://www.amazon.com/dp/B0DPKLYCLK/ref=x',
        '/sspa/click?ie=UTF8&url=https%3A%2F%2Fevil.test%2Fdp%2FB0DPKLYCLK'];
    const touched = untouched.filter(h => rewrite(h) !== h);
    check('canonical, cart, search, checkout, cross-origin and off-site redirects are left alone', touched.length === 0, touched.join(' | ') || 'none');
    check('focus and pointerdown rewrite too',
        rewrite('/A/dp/B08NTCD6VQ/ref=sr_1_2', 'focusin') === 'https://www.amazon.com.au/dp/B08NTCD6VQ'
        && rewrite('/A/dp/B08NTCD6VQ/ref=sr_1_3', 'pointerdown') === 'https://www.amazon.com.au/dp/B08NTCD6VQ');

    // The browser runs window capture before document listeners, so Part 4
    // warms the clean URL. The stub fires them in that order.
    amz.domReady();
    await wait(20);
    const pressed = linkOn(amz, '/UGREEN-Extension/dp/B08NTCD6VQ/ref=sr_1_5_pp?dib=eyJ2&qid=1');
    const pressEvent = { target: pressed.target, button: 0 };
    amz.fireWin('pointerdown', pressEvent);
    amz.fireDoc('pointerdown', pressEvent);
    const warmed = amz.specRules();
    check('Part 4 warms the canonical URL, not the result position',
        warmed.includes('https://www.amazon.com.au/dp/B08NTCD6VQ') && !warmed.includes('ref=sr_1'), warmed.slice(0, 120) || 'nothing warmed');

    // A product page arrives under its canonical path, without looking like an SPA.
    const pdp = siteBuild('www.amazon.com.au', { pathname: '/UGREEN-Extension/dp/B08NTCD6VQ/ref=sr_1_5_pp', search: '?dib=abc&keywords=usb&th=1' });
    check('a product page is renamed to /dp/<ASIN> at document-start',
        pdp.historyCalls[0] === 'https://www.amazon.com.au/dp/B08NTCD6VQ?th=1' && pdp.sandbox.location.pathname === '/dp/B08NTCD6VQ',
        pdp.historyCalls.join(',') || 'no replaceState');
    pdp.domReady();
    pdp.load();
    await wait(20);
    pdp.navigateTo('/dp/B08NTCD6VQ', { push: false, click: true, clickHref: '/dp/B08NTCD6VQ' });
    await wait(20);
    check('renaming the product page does not mark Amazon as an SPA', !pdp.store.has('tm-qs-spa::https://www.amazon.com.au'));
    const canonicalPdp = siteBuild('www.amazon.com.au', { pathname: '/dp/B08NTCD6VQ', search: '?th=1' });
    check('an already canonical product page is left alone', canonicalPdp.historyCalls.length === 0);

    // YouTube: a Short goes to the normal player.
    const shortLoad = siteBuild('www.youtube.com', { pathname: '/shorts/abcDEF12345' });
    check('a Short loaded directly is replaced with the watch page, before the AV1 script goes in',
        shortLoad.replaced[0] === 'https://www.youtube.com/watch?v=abcDEF12345' && shortLoad.cap.pageScripts().length === 0,
        shortLoad.replaced.join(',') || 'not replaced');
    const mobileShort = siteBuild('m.youtube.com', { pathname: '/shorts/abcDEF12345' });
    check('m.youtube.com too', mobileShort.replaced[0] === 'https://m.youtube.com/watch?v=abcDEF12345');

    const yt = siteBuild('www.youtube.com', { pathname: '/' });
    check('YouTube gets the AV1 script in its page world, once', yt.cap.pageScripts().length === 1
        && yt.cap.pageScripts()[0].startsWith('(function preferAv1PageWorld()'), 'scripts=' + yt.cap.pageScripts().length);
    check('YouTube gets the Shorts CSS', yt.cap.styles().join('').includes('ytd-rich-shelf-renderer[is-shorts]'));
    check('nothing is redirected off a Short', yt.replaced.length === 0);

    const ytClick = (href, mods = {}) => {
        const { target } = linkOn(yt, href);
        const ev = Object.assign({ target, button: 0, defaultPrevented: false, prevented: false, stopped: false,
            preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } }, mods);
        const before = yt.assigned.length;
        yt.fireWin('click', ev);
        return { ev, assigned: yt.assigned.slice(before) };
    };
    const shortClick = ytClick('/shorts/zzzZZZ98765');
    check('clicking a Short opens the watch page instead, ahead of the router',
        shortClick.assigned[0] === 'https://www.youtube.com/watch?v=zzzZZZ98765' && shortClick.ev.prevented && shortClick.ev.stopped);
    const passThrough = [ytClick('/shorts/zzzZZZ98765', { metaKey: true }), ytClick('/shorts/zzzZZZ98765', { button: 1 }),
        ytClick('/watch?v=abc'), ytClick('/@chan/shorts'), ytClick('/shorts/'),
        ytClick('/shorts/zzzZZZ98765', { defaultPrevented: true })];
    check('modified, middle, already-handled and non-Short clicks pass through',
        passThrough.every(r => r.assigned.length === 0 && !r.ev.prevented));
    await wait(10);
    yt.navigateTo('/shorts/qqqQQQ55555');
    await wait(20);
    check('an in-page route to a Short is replaced too', yt.replaced.includes('https://www.youtube.com/watch?v=qqqQQQ55555'), yt.replaced.join(','));

    const chat = siteBuild('www.youtube.com', { pathname: '/live_chat', search: '?v=abc' });
    check('live chat gets nothing', chat.cap.pageScripts().length === 0 && chat.cap.styles().length === 0);

    // The per-site switch.
    const offKey = 'tm-qs-site-off::https://www.youtube.com';
    const off = siteBuild('www.youtube.com', { pathname: '/shorts/abcDEF12345', gm: { [offKey]: '1' } });
    check('switched off: no redirect, no CSS, no AV1 script',
        off.replaced.length === 0 && off.cap.styles().length === 0 && off.cap.pageScripts().length === 0);
    const toggleLabel = 'Quicksilver: Site tweaks on/off (this site)';
    check('the switch is in the menu on a matched site, and only there',
        off.menu.has(toggleLabel) && !build().menu.has(toggleLabel));
    off.menu.get(toggleLabel)();
    check('the switch turns tweaks back on', off.store.get(offKey) === '0' && /enabled/.test(off.alerts[off.alerts.length - 1]));
    const keep = siteBuild('www.youtube.com', { pathname: '/' });
    keep.menu.get(toggleLabel)();
    keep.menu.get('Quicksilver: Forget this site')();
    check('"Forget this site" keeps the switch', keep.store.get(offKey) === '1');

    // Status.
    const statusOf = env => { env.menu.get('Quicksilver: Status')(); return env.alerts[env.alerts.length - 1] || ''; };
    check('Status names the site tweaks in use', /Site tweaks \(amazon\)\n\s+product links rewritten/.test(statusOf(siteBuild('www.amazon.com.au', { pathname: '/s' }))));
    const protocolLine = navEntries => (/Page loaded over +(.*)/.exec(statusOf(build({ navEntries }))) || [])[1];
    for (const [protocol, expected] of [['h3', 'HTTP/3 over QUIC (h3)'], ['h2', 'HTTP/2, not QUIC (h2)'],
        ['http/1.1', 'http/1.1, not QUIC'], ['', 'not reported by Chrome for this load']]) {
        check('Status names the page protocol: ' + (protocol || 'none given'),
            protocolLine([{ type: 'navigate', nextHopProtocol: protocol }]) === expected);
    }
    check('Status copes with no navigation entry', protocolLine([]) === 'not reported by Chrome for this load');
    check('Status says when a site has none', /Site tweaks\n\s+none for this site/.test(statusOf(build())));
    check('Status says when they are off', /Site tweaks \(youtube\)\n\s+off for this origin/.test(statusOf(siteBuild('www.youtube.com', { pathname: '/', gm: { [offKey]: '1' } }))));
    const heldBack = build({ gm: { 'tm-qs-stats::https://site.test': JSON.stringify({ nav: { miss: 12 } }), 'tm-qs-stats-all': JSON.stringify({ nav: { miss: 40 } }) } });
    const heldBackStatus = statusOf(heldBack);
    check('zero hits points at Chrome\'s preloading holdback and the way out',
        heldBackStatus.includes('Holdback') && heldBackStatus.includes('--disable-features=PreloadingConfig'));

    // Injected before <html> exists: the style waits on the document node.
    const bare = build({ host: 'www.ithome.com', bareDocument: true });
    const bareStylesBefore = bare.head.children.filter(c => c.tagName === 'STYLE').length;
    bare.growHead();
    bare.addNodes([]);
    const bareStylesAfter = bare.head.children.filter(c => c.tagName === 'STYLE').length;
    check('with no <html> yet, the site style waits for it, then goes in once', bareStylesBefore === 0 && bareStylesAfter === 1,
        bareStylesBefore + ' then ' + bareStylesAfter);

    }
    const bad = results.filter(r => !r[1]).length;
    console.log(bad ? `\n${bad} CHECK(S) FAILED` : `\nALL ${results.length} CHECKS PASSED`);
    process.exit(bad ? 1 : 0);
})();
