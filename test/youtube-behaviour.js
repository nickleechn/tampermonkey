// Headless checks for what Quicksilver.js runs on YouTube.
//
//   node test/youtube-behaviour.js
//
// Runs Quicksilver at document-start on a YouTube URL, takes the script it
// injects into the page's world, and runs that against YouTube's own inline
// ytcfg bootstrap. Asserts that the AV1 flags reach every player config, that
// nothing touches playback quality, and that the 4K preference 5.0.0 saved is
// deleted exactly once. $QS_SCRIPT runs another build.
//
// No browser required.
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const SCRIPT = fs.readFileSync(process.env.QS_SCRIPT || path.join(__dirname, '..', 'Quicksilver.js'), 'utf8');
const WATCH = 'https://www.youtube.com/watch?v=abc123';
const FLAGS = 'html5_force_av1_for_testing=true&html5_default_av1_threshold=8192';
const CONFIGS_KEY = 'WEB_PLAYER_CONTEXT_CONFIGS';
const OFF = { 'tm-qs-site-off::https://www.youtube.com': '1' };

const results = [];
const check = (name, ok, extra) => {
    results.push(ok);
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

// A Storage whose own keys are its entries, as in a browser.
function makeStorage(seed) {
    return Object.create({
        getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; },
        setItem(k, v) { this[k] = String(v); },
        removeItem(k) { delete this[k]; }
    }, Object.getOwnPropertyDescriptors(Object.assign({}, seed)));
}

// Just enough of a page for Part 10. The core goes on to want more than this;
// whatever it throws after that is not this suite's business.
function visit(href, { gm = {}, stored = {} } = {}) {
    const scripts = [];
    const localStorage = makeStorage(stored);
    const url = new URL(href);
    const sandbox = {
        console, URL, URLSearchParams, localStorage,
        setTimeout: () => 0, clearTimeout() {},
        location: {
            href, origin: url.origin, pathname: url.pathname, search: url.search, hash: '',
            protocol: url.protocol, hostname: url.hostname, replace() {}, assign() {}
        },
        navigator: { userAgent: 'Chrome/159.0.0.0', userAgentData: { brands: [{ brand: 'Google Chrome', version: '159' }] } },
        document: {
            readyState: 'loading', head: null, documentElement: { appendChild() {} },
            addEventListener() {}, createElement: () => ({}), querySelectorAll: () => [], querySelector: () => null
        },
        history: { state: null, replaceState() {}, pushState() {} },
        HTMLScriptElement: { supports: () => true },
        MutationObserver: class { observe() {} disconnect() {} },
        GM_getValue: (k, d) => (k in gm ? gm[k] : d),
        GM_setValue: (k, v) => { gm[k] = v; },
        GM_deleteValue: k => { delete gm[k]; },
        GM_registerMenuCommand() {},
        GM_addElement: (parent, tag, attrs) => {
            if (tag === 'script') scripts.push(attrs.textContent);
            return { remove() {} };
        },
        addEventListener() {}
    };
    sandbox.window = sandbox.self = sandbox.top = sandbox;
    try {
        vm.runInNewContext(SCRIPT, sandbox);
    } catch (_) {}
    return { scripts, localStorage, gm };
}

// The page's own inline bootstrap, as served on a watch page.
const YTCFG_PAGE = 'var ytcfg={d:function(){return window.yt&&yt.config_||ytcfg.data_||(ytcfg.data_={})},' +
    'get:function(k,o){return k in ytcfg.d()?ytcfg.d()[k]:o},' +
    'set:function(){var a=arguments;if(a.length>1)ytcfg.d()[a[0]]=a[1];' +
    'else{var k;for(k in a[0])ytcfg.d()[k]=a[0][k]}}};';
const set = configs => `ytcfg.set({${CONFIGS_KEY}:${JSON.stringify(configs)}});`;

const pageScript = visit(WATCH).scripts[0] || '';

// Runs `before`, the injected script, then `after`, in one page.
function flagsAfter(before, after) {
    const page = {};
    page.window = page;
    vm.createContext(page);
    for (const code of [before, pageScript, after]) vm.runInContext(code, page);
    const configs = vm.runInContext(`ytcfg.get('${CONFIGS_KEY}')`, page);
    return Object.values(configs).map(c => c.serializedExperimentFlags);
}
const checkFlags = (name, actual, expected) =>
    check(name, JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual));

console.log('AV1 flags');
checkFlags('reach every config when the script beats the page, keeping its own flags',
    flagsAfter('', YTCFG_PAGE + set({ A: { serializedExperimentFlags: 'a=1&b=2' }, B: {} })), ['a=1&b=2&' + FLAGS, FLAGS]);
checkFlags('the two-argument ytcfg.set is covered',
    flagsAfter('', YTCFG_PAGE + `ytcfg.set('${CONFIGS_KEY}',{A:{serializedExperimentFlags:'c=3'}})`), ['c=3&' + FLAGS]);
checkFlags('values YouTube serves are replaced, not duplicated',
    flagsAfter('', YTCFG_PAGE + set({ A: { serializedExperimentFlags: 'html5_force_av1_for_testing=false&html5_default_av1_threshold=0' } })), [FLAGS]);
checkFlags('configs already stored are patched when the script lands late',
    flagsAfter(YTCFG_PAGE + set({ A: { serializedExperimentFlags: 'd=4' } }), ''), ['d=4&' + FLAGS]);
checkFlags('later ytcfg.set calls are covered too',
    flagsAfter(YTCFG_PAGE, set({ A: {} })), [FLAGS]);

console.log('\nInjection');
const count = (href, options) => visit(href, options).scripts.length;
check('once on a watch page', count(WATCH) === 1);
check('on every YouTube page, ready for an in-page hop to a video', count('https://www.youtube.com/') === 1);
check('nothing off YouTube, lookalikes included', ['https://www.amazon.com.au/dp/B0DPKLYCLK',
    'https://www.youtube.com.evil.test/watch?v=abc123', 'https://notyoutube.com/watch?v=abc123'].every(h => count(h) === 0));
check('nothing with site tweaks off', count(WATCH, { gm: { ...OFF } }) === 0);
check('nothing in live chat', count('https://www.youtube.com/live_chat?v=abc123') === 0);

console.log('\nQuality is left alone');
check('the page script has no player, quality or storage calls',
    pageScript !== '' && !/setPlaybackQuality|getAvailableQuality|movie_player|ytp-settings|localStorage\.|setTimeout/.test(pageScript));
const saved = JSON.stringify({ data: '{"quality":2160,"previousQuality":2160}', expiration: 1, creation: 1 });
const leftovers = {
    'yt-player-quality': saved, 'crystalclear-stall-cap-v1': '{}',
    'crystalclear-frame-cap-v1:8.158': '{}', 'yt-player-volume': 'keep'
};
const first = visit(WATCH, { stored: leftovers });
check('the 4K preference and guard caps saved by 5.0.0 are deleted, and only those',
    Object.keys(first.localStorage).join() === 'yt-player-volume', Object.keys(first.localStorage).join());
const second = visit(WATCH, { gm: first.gm, stored: { 'yt-player-quality': saved } });
check('a quality picked afterwards is kept', second.localStorage.getItem('yt-player-quality') === saved);
check('they are deleted with site tweaks off too',
    visit(WATCH, { gm: { ...OFF }, stored: leftovers }).localStorage.getItem('yt-player-quality') === null);
check('nothing is deleted on another site',
    visit('https://example.com/', { stored: leftovers }).localStorage.getItem('yt-player-quality') === saved);

const failed = results.filter(ok => !ok).length;
console.log(failed ? `\n${failed} OF ${results.length} CHECKS FAILED` : `\nALL ${results.length} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
