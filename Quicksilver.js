// ==UserScript==
// @name         Quicksilver
// @namespace    http://tampermonkey.net/
// @version      5.0.0
// @description  Chrome-only: connection-tiered Speculation Rules prefetch/prerender, learned LCP preload (client-side routes too) + origin preconnect, navigation-transition prediction, lazy hints for media that starts empty, opt-in content-visibility — plus site tweaks: YouTube (CrystalClear: AV1, quality pin, frame/stall guards; Shorts hidden), Amazon (canonical product links, sponsored hidden), rednote (login wall), IT之家.
// @author       You
// @match        *://*/*
// @updateURL    https://raw.githubusercontent.com/nickleechn/tampermonkey/main/Quicksilver.js
// @downloadURL  https://raw.githubusercontent.com/nickleechn/tampermonkey/main/Quicksilver.js
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addElement
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==

// 5.0.0 — one script for everything. CrystalClear is folded in, and a site
// layer (Part 10) handles YouTube, Amazon, rednote and IT之家. Parts 2–9 are
// unchanged; Part 10 runs ahead of them.
//
// - CrystalClear 2.0 (YouTube: AV1 forced, quality pinned up to 4K, frame and
//   stall guards) moves in unchanged, with the same storage keys, so learned
//   caps carry over. It still has to run in YouTube's own world, and
//   Tampermonkey runs any script with GM_* grants in an isolated world,
//   whatever @sandbox says. Measured on YouTube in Tampermonkey 5 on Chrome
//   158: under @sandbox raw, window was not unsafeWindow and window.ytcfg was
//   undefined at DOMContentLoaded. A <script> added through GM_addElement
//   does run in the page's world, past YouTube's CSP and Trusted Types, so
//   that is how it gets there. CrystalClear.js 2.1 is a stub that does nothing.
// - YouTube Shorts are hidden (home shelf, grid items, search shelves, guide
//   entries) and a Short opens in the normal player. That happens on a
//   direct load, on a click, and on any in-page route that lands on one.
// - Amazon product links become /dp/<ASIN> before anything reads them. The
//   path carried the result's position (/ref=sr_1_5), so the same product had
//   a new URL in every search. Part 9 never saw a transition twice there, and
//   the three predictions it held for a search page were stale positions,
//   prefetched without the query string the real links had. Those are misses
//   by construction. Sponsored /sspa/click links lose their redirect hop. In a
//   clean Chrome 158, a prefetched /dp/<ASIN> page was served in 2 ms, with
//   Amazon's own cookie writes in between and its service worker in control.
//   Variation and seller parameters (th, psc, smid, m) are kept. Sponsored
//   results, video ads and the Rufus panel are hidden.
// - rednote (xiaohongshu.com redirects there outside China): the login modal
//   and its scroll lock are removed. IT之家: app-download buttons are hidden.
// - Measured, then left out. huawei, vmall and oppo product pages already
//   ship videos with preload="none" and no autoplay, so the planned autoplay
//   guard had nothing to stop. sspai and vmall show nothing worth hiding
//   behind a network-level ad block.
// - The site layer for an origin turns off from the menu, and "Forget this
//   site" keeps that choice. Status lists what it is doing.
// - Status's "nothing served" hint now names Chrome's preloading holdback.
//   That is a field trial (PreloadingConfig) that holds back every
//   speculation for some profiles while Preload pages still reads on.
//   DevTools > Application > Speculative loads shows "Holdback" for each
//   attempt. Relaunching Chrome with --disable-features=PreloadingConfig opts
//   out. One profile here measured 0% served for exactly this reason.
//
// 4.3.0 — tuned against current Chrome (stable 156; tested in 153 and 156).
// Chrome moved to a two-week release cycle at 153, so this version gates on
// feature detection rather than version numbers wherever it can.
//
// - Learned hero preload now covers client-side routes. The LCP API goes
//   quiet after the first interaction, so through 4.2.0 a route first
//   reached by an SPA router never got a hero record, and the preload that
//   runs on every route change had nothing to emit. Chrome 151 shipped Soft
//   Navigations, which report the largest paint of the interaction that
//   navigated. Only that interaction counts: in Chrome 153 a later click
//   that opens a modal reports its paint under the *same* navigationId, so
//   paints are matched on interactionId, and a paint delivered before its
//   soft-navigation entry is held until the entry claims it. Silence still
//   erodes nothing, because the browser reports no soft navigation at all
//   for some route changes (one that paints only an image, in testing).
// - A soft-navigation entry for the clicked link marks an origin as an SPA
//   with no time window, catching routers that push only after a fetch
//   slower than the 5 s click window. It adds to the click heuristic and
//   never replaces it; an in-page #anchor is excluded explicitly, since a
//   fragment change can be a soft navigation too.
// - The LCP median leaves out client-side routes (timed from the click,
//   not the load) and loads Chrome flags as slowed by a busy machine
//   (PerformanceNavigationTiming.confidence 'low', Chrome 145+).
// - Found by the new real-Chrome harness: injected before the parser has
//   created <html> (CDP does this; so can a userscript manager at
//   document-start), the learned hero preload and critical-origin
//   preconnects were dropped, and the media observer never started — both
//   watched documentElement and gave up when it was null. They watch the
//   document node now.
//
// Measured in Chromium 156 rather than assumed, and each overturned something:
//
// - Part 7 did almost nothing. Below-the-fold images and iframes that had a
//   source were requested exactly as often with loading=lazy as without, and
//   fetchpriority=low moved no request's priority; meanwhile the pass forced
//   layout at DOMContentLoaded. It now handles only the shape it changed, an
//   element inserted empty, through an IntersectionObserver. The <video>
//   preload="metadata" hint is gone: that is Chrome's default.
// - Through 4.2.0 a site sending Referrer-Policy origin or strict-origin
//   filed every arrival as a transition from its homepage, because the
//   referrer is then a bare origin. no-referrer sites learned nothing, and
//   their hits and misses weren't counted. navigation.activation.from gives
//   the real path under strict-origin and hides it under origin and
//   no-referrer, so the click marker now records where it was pressed.
// - 4.2.0's "pointerdown speculates on data-saver too" was wrong: Chrome's
//   docs say speculation is blocked under Save-Data, so the rule did nothing.
//   Nothing warms there now, and those clicks no longer count as misses. The
//   <link rel=prefetch> fallback is no substitute: a page sent no-store,
//   no-cache or max-age=0 is fetched a second time by the click, which is
//   also why that strict-CSP fallback is now off on slow links.
//
// Also fixed:
//
// - Since Chrome 141 a router's precommitHandler can hold a navigation's
//   commit, and the URL read after the navigate event was still the old one,
//   so the route change vanished, soft-route hero included. Route changes
//   come from currententrychange now, which fires after the commit.
// - Back from the bfcache, pressing the link that left the page warmed
//   nothing, because this document still recorded it as warm, and the
//   prediction was never renewed. Both are reset on pageshow.
// - The hover rules read the connection tier once, so a tab that moved from
//   wifi to a slow link kept prerendering on hover. They follow it now.
// - sizes="auto" was replayed into a preload as imagesizes, where it falls
//   back to 100vw. Ported from the Safari build's guard.
// - expects_no_vary_search is gone. Its comment said it let a prefetch of
//   /post serve a click on /post?utm_source=x, but the server has to send
//   No-Vary-Search for that; alone the hint can only make a click wait on a
//   prefetch it then discards.
// - Rules now try GM_addElement first, which Tampermonkey documents for pages
//   whose CSP restricts script tags. Not verifiable without real Tampermonkey;
//   if it is blocked, the violation handling behaves as before.
//
// Checked in Chrome 153 and left alone: every rule set this script emits
// parses (the CDP Preload domain reports no error for any of them), and the
// unload deprecation completed in 155 doesn't touch it (pagehide only). Checked
// in Chromium 156 and left alone: rule.style.fontDisplay does reach the rule
// and its FontFace, and this script doesn't stop a page entering the bfcache.
//
// Considered and left out: prerender_until_script (still an origin trial,
// now to 159; Chrome silently ignores the key without a token, so it would
// parse and do nothing), form_submission prerender (151: the query isn't
// known before the submit), the speculation-measurement and
// prefetch-activation-beacon origin trials, cross-origin-iframe prerender
// (158: the site opts in by header), the moderate-viewport origin trial, a
// speculation tag (sent to servers in Sec-Speculation-Tags, so it would
// identify users of this script to every site), cross-document view
// transitions (an animation on every navigation, and no faster), sizes="auto"
// on images (one with no definite width can pick too small a file), and
// Compute Pressure gating (no measured benefit).
//
// 4.2.0 — speculate wherever the click is already committed, and follow
// links into new tabs.
//
// - Pointerdown speculates on every connection, slow and data-saver
//   included, and prerenders (not just prefetches) on 3g. A pointerdown is
//   ~100ms ahead of its click, so what it fetches is what the click would
//   have fetched: nearly zero waste, which is why hover stays off on slow.
// - target="_blank" links are prerendered on Chrome 138+: document rules
//   read the target off the link, and pointerdown uses target_hint. Prefetch
//   still skips them, because a prefetch can't follow into a new tab.
// - Prediction prefetches the top three destinations and prerenders the
//   two strongest on a fast link (one on 3g), well under Chrome's limits of
//   10 immediate prerenders and 50 prefetches.
// - The action-link lists were checked against Jev (TypeSafe), asked
//   whether a cookie-carrying GET to each of 42 real link shapes would act.
//   It found gaps (/mark-all-read, /basket/add, /wishlist/add, poll
//   answers, /dismiss, /set-language) and over-exclusions: the blanket
//   'action=' refused Wikipedia's history and edit pages, and the precise
//   check refused article slugs that start with a verb and plural index
//   pages. Query values are now matched as =<verb>, and a final path
//   segment counts only if it is the verb plus at most one short suffix.
//
// Fixed after an independent review of this release:
// - Hover rules matched action paths with href_matches URL patterns, which
//   are case-sensitive: /Account/LogOff and /Cart/Remove/5 were prefetched
//   on hover while pointerdown refused them. They are case-insensitive
//   selectors now. logoff/signoff were missing entirely, and pages that act
//   by being viewed (/message/unread/, /notifications, /inbox) are refused.
// - Compound and camelCase actions (/remove-from-cart/5, /cancelOrder) got
//   past the precise check; a bare <a download> got past pointerdown.
// - Transition learning could never add a fifth destination and never let
//   the first four expire. Targets now carry their own last-seen time.
// - A text LCP that outgrew an earlier logo left the logo recorded as the
//   hero; <picture> heroes replayed the <img> fallback srcset (a JPEG the
//   page never used); prerendered pages inflated the LCP median.
// - Report-only or unrelated script-src violations switched pointerdown
//   to the weaker hint path. The SPA flag now needs the pushed URL to be
//   the clicked link, so infinite scroll can't trip it and slow routers
//   get a wider window. Icon fonts keep their blocking font-display, and
//   @noframes keeps the script (and its menu) out of iframes.
//
// Considered and left out: 'eager' prerender (a 10ms hover would start and
// cancel whole page loads as the pointer crosses a list, while eager
// prefetch already starts the HTML), cross-origin hover prefetch (tells a
// third party what you hovered), and prerender_until_script (origin trial,
// so a page needs its own token).
//
// 4.1.0 — more aggressive where it costs bytes, stricter where it could cost
// correctness.
//
// The correctness fix first, because every aggressive change depends on it.
// The sensitive-link list only knew account-ish path words, and destructive
// GETs mostly aren't shaped like that. Hacker News votes, hides and flags are
// plain links (vote?id=…&how=up&auth=…), so hovering an upvote arrow for the
// 200ms 'moderate' window cast the vote. Links are now also refused when the
// href carries a CSRF-style token (auth=, token=, nonce, sid=, sesskey…),
// because a URL that embeds a per-user token is an action by construction,
// and the path list gained the common action verbs. Declarative patterns
// now match those words at any depth, not only as the first segment.
//
// Chrome 143 redefined 'eager' for document rules: 10ms of hover on desktop,
// a short viewport dwell on mobile, capped at two in flight. It is no longer
// "fetch every link", so the 40-link budget that guarded against that is gone
// and same-origin prefetch is eager on every non-slow tier. Rules install at
// DOMContentLoaded rather than after load, so early hovers count.
//
// Also: learned critical origins act on the second visit (a preconnect is
// cheap); a single observed transition earns a prefetch and two earn a
// prerender, now on the moderate tier too; cross-origin links prefetch on
// pointerdown; the hero record survives zoom and small resizes when the
// browser resolves srcset itself; the learned-origin budget is 6 on fast
// links; Parts 2–5 no longer run inside iframes. The hero preload keeps its
// two-sighting gate: that gate is what stops a homepage with a daily
// rotating hero from preloading yesterday's image at high priority.
//
// Found by testing on live sites rather than stubs:
// - YouTube enforces Trusted Types, so assigning the rules JSON to a
//   script's text threw, and every caller's try/catch swallowed it: no
//   speculation there at all, in any 4.x. A private pass-through policy now
//   carries it.
// - Which exposed the bigger YouTube problem: its router answers link clicks
//   in-page, so a speculated document is never used. One click-driven
//   pushState now marks an origin as an SPA and switches link speculation
//   and prediction off there (learning continues).
// - target="" (YouTube) and target="_self" (BBC's whole nav) stay in the
//   tab, and are no longer excluded as if they opened a new one.
// - Status reports measured outcomes, this site and all sites: how many
//   same-site link clicks landed on a prefetched or prerendered page versus
//   missed, and how often the hero preload was the image that painted.
//
// 4.0.1 — pointerdown warming no longer strands the first link it tries on a
// strict-CSP origin. The securitypolicyviolation that tells us inline
// speculation rules are blocked arrives after speculate() has already
// returned, so the link was recorded as warmed and every later press on it
// took the early return instead of the <link rel=prefetch> fallback. The warm
// record now tracks which mechanism was used, and the violation handler
// re-warms the link that was in flight rather than waiting for a press that
// may never come.
//
// 4.0.0 — two changes worth knowing about, both driven by measurement rather
// than taste.
//
// The optimistic fetch cache (Part 1, roughly half the script) is gone. It
// could only ever intercept requests the page made through window.fetch, and a
// real page makes almost none. instagram.com issues 42 resource requests:
// 31 parser-discovered <link>, 8 XMLHttpRequest, 2 CSS-initiated, 1 beacon —
// and 0 fetch. Nothing available to a userscript or an extension caches page
// subresources either; a Chrome extension's declarativeNetRequest rule that
// rewrites Cache-Control is applied to responses on their way *out* of the HTTP
// cache, not on their way in. The browser's own cache is the only thing
// positioned to do that job, and it already does it. Removing the wrapper also
// removes the only part of this script that could serve a site stale
// JavaScript.
//
// Learning no longer waits for pagehide. That was the one moment the LCP was
// certainly final, but a single-page app may never reach it — and if it does,
// location.pathname has usually moved on, so the record landed under the wrong
// route. The route is now captured with the observation and finalised when the
// LCP settles: shortly after load, on a client-side route change, or at
// pagehide, whichever comes first.
//
// New in 4.0.0: Part 9 learns which page you actually go to from here and
// prerenders it, which is aimed at app shells where "prefetch every link" has
// almost nothing to work with.

(function () {
    'use strict';

    const uaBrands = navigator.userAgentData && navigator.userAgentData.brands;
    const isChromium = (uaBrands && uaBrands.some(b => /Chromium|Google Chrome/i.test(b.brand)))
        || /Chrome\//.test(navigator.userAgent);
    if (!isChromium) return;

    const chromiumMajor = (() => {
        const brand = uaBrands && uaBrands.find(b => /Chromium|Google Chrome/i.test(b.brand));
        const version = brand ? brand.version : (/Chrome\/(\d+)/.exec(navigator.userAgent) || [])[1];
        return Number.parseInt(version, 10) || 0;
    })();
    // target="_blank" prerender (document rules, and target_hint on lists).
    const NEW_TAB_PRERENDER_CHROME = 138;
    // 'eager' on document rules became 10ms of hover (desktop) / a short
    // viewport dwell (mobile) rather than "every link, now".
    const EAGER_HOVER_CHROME = 143;

    // =========================================================================
    // Shared helpers
    // =========================================================================

    const SECOND = 1000;
    const MINUTE = 60 * SECOND;
    const HOUR = 60 * MINUTE;

    // Ad-heavy pages carry 20+ cross-origin frames. Running the learning,
    // media and rendering passes in each one charges their setup cost to the
    // very page load this script exists to speed up, for hints that are
    // near-useless inside a 300x250 frame.
    const isTopFrame = (() => {
        try {
            return window.top === window.self;
        } catch (_) {
            return false;
        }
    })();

    const conn = navigator.connection;
    const supportsSpeculationRules = Boolean(HTMLScriptElement.supports && HTMLScriptElement.supports('speculationrules'));

    // Soft Navigations (Chrome 151+): the browser itself reports a
    // click-driven same-document navigation that painted, and the largest
    // paint each such interaction produced. Feature-detected, never assumed.
    const supportedEntryTypes = (() => {
        try {
            const types = PerformanceObserver.supportedEntryTypes;
            return Array.isArray(types) ? types : [];
        } catch (_) {
            return [];
        }
    })();
    const supportsSoftNavigations = supportedEntryTypes.includes('soft-navigation');
    const supportsInteractionPaint = supportsSoftNavigations
        && supportedEntryTypes.includes('interaction-contentful-paint');

    function observeEntries(type, handler) {
        try {
            const observer = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    if (!entry) continue;
                    try {
                        handler(entry);
                    } catch (_) {}
                }
            });
            observer.observe({ type, buffered: true });
        } catch (_) {}
    }

    // Set once Part 6 has read storage, and flipped live by the SPA detector
    // there. Declared up here because Parts 2 and 4 read it and can run
    // before Part 6's constants exist when the script is injected late.
    let knownSpa = false;

    // YouTube and other Trusted Types origins reject a plain string assigned
    // to a script's text. Every caller wraps this in try/catch, so before
    // 4.1.0 that TypeError silently switched all speculation off there. The
    // pass-through policy never leaves this closure and only ever sees JSON
    // built by this script.
    let trustedScriptPolicy;

    function makeRulesScript(rules) {
        const script = document.createElement('script');
        script.type = 'speculationrules';
        const text = JSON.stringify(rules);

        try {
            script.textContent = text;
        } catch (error) {
            // Compared by name: the error comes from the page's realm, not
            // the userscript sandbox's, so instanceof would miss it.
            if (!error || error.name !== 'TypeError' || typeof trustedTypes === 'undefined') throw error;
            if (trustedScriptPolicy === undefined) {
                try {
                    trustedScriptPolicy = trustedTypes.createPolicy('quicksilver', { createScript: s => s });
                } catch (_) {
                    // A trusted-types directive that doesn't list our name.
                    trustedScriptPolicy = null;
                }
            }
            if (!trustedScriptPolicy) throw error;
            script.textContent = trustedScriptPolicy.createScript(text);
        }

        return script;
    }

    // Tampermonkey documents GM_addElement for pages whose CSP restricts
    // script tags, which is what stops inline rules on a strict origin. If it
    // doesn't get through, the same violation fires and Part 4 falls back as
    // it always has; if the manager has no such API, this is the old path.
    function installRules(rules) {
        const parent = document.head || document.documentElement;
        if (parent && typeof GM_addElement === 'function') {
            try {
                const added = GM_addElement(parent, 'script', { type: 'speculationrules', textContent: JSON.stringify(rules) });
                if (added) return added;
            } catch (_) {}
        }
        const script = makeRulesScript(rules);
        parent.appendChild(script);
        return script;
    }

    // The Prioritized Task Scheduling API exposes `scheduler` as a Window
    // global, not on navigator (navigator.scheduling is a different API with
    // isInputPending), so the previous navigator.scheduler probe never matched
    // and every caller silently fell through to requestIdleCallback.
    const taskScheduler = (window.scheduler && typeof window.scheduler.postTask === 'function')
        ? window.scheduler
        : null;

    // Bandwidth is zero-sum on a constrained link: every speculative byte we
    // spend is a byte the current page does not get. A single slow/not-slow
    // flag is too coarse for that trade-off, so features below read a tier.
    // Always call getConnectionTier() rather than caching it — effectiveType
    // changes as the radio state changes mid-page.
    const TIER_SLOW = 1;
    const TIER_MODERATE = 2;
    const TIER_FAST = 3;

    function getConnectionTier() {
        if (!conn) return TIER_FAST;
        if (conn.saveData) return TIER_SLOW;

        switch (conn.effectiveType) {
            case 'slow-2g':
            case '2g': return TIER_SLOW;
            case '3g': return TIER_MODERATE;
        }

        // effectiveType buckets coarsely and rounds up; rtt/downlink catch a
        // '4g' label sitting on a congested or high-latency link.
        if (Number.isFinite(conn.rtt) && conn.rtt > 0) {
            if (conn.rtt >= 600) return TIER_SLOW;
            if (conn.rtt >= 270) return TIER_MODERATE;
        }
        if (Number.isFinite(conn.downlink) && conn.downlink > 0 && conn.downlink < 0.7) return TIER_SLOW;

        return TIER_FAST;
    }

    // Chrome blocks speculation outright under Save-Data, so a rule installed
    // here would parse and do nothing.
    function saveDataOn() {
        return Boolean(conn && conn.saveData);
    }

    function postBackgroundTask(fn, timeout) {
        const deadline = Number.isFinite(timeout) ? timeout : 3000;
        let ran = false;

        const run = () => {
            if (ran) return;
            ran = true;
            fn();
        };

        if (taskScheduler) {
            try {
                // postTask rejects if the task is aborted; nothing here passes a
                // signal, but an unhandled rejection would still surface.
                const task = taskScheduler.postTask(run, { priority: 'background' });
                if (task && typeof task.catch === 'function') task.catch(() => {});
                // Unlike requestIdleCallback's timeout, 'background' priority
                // carries no deadline at all — a busy page can starve it for as
                // long as it stays busy. Everything queued here is optional but
                // not indefinitely postponable (speculation rules, quota
                // pruning), so keep the guarantee the idle path always had.
                setTimeout(run, deadline);
                return;
            } catch (_) {}
        }

        if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: deadline });
        else setTimeout(run, Math.min(deadline, 750));
    }

    function runWhenDomReady(fn) {
        if (document.readyState === 'loading') {
            window.addEventListener('DOMContentLoaded', fn, { once: true });
        } else {
            fn();
        }
    }

    function runWhenLoadedIdle(fn) {
        const runIdle = () => postBackgroundTask(fn, 3000);

        if (document.readyState === 'complete') runIdle();
        else window.addEventListener('load', runIdle, { once: true });
    }

    function getClosestLinkTarget(target) {
        return target instanceof Element ? target.closest('a[href]') : null;
    }

    function toUrl(href, base) {
        try {
            return new URL(href, base || location.href);
        } catch (_) {
            return null;
        }
    }

    const DOWNLOAD_EXTENSIONS = [
        '.pdf', '.zip', '.tar', '.gz', '.rar', '.7z', '.exe', '.dmg', '.pkg',
        '.mp3', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.mkv',
        '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
        '.iso', '.img', '.bin', '.deb', '.rpm', '.apk'
    ];
    const DOWNLOAD_REGEX = new RegExp('\\.(?:' + DOWNLOAD_EXTENSIONS.map(ext => ext.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?:[?#]|$)', 'i');

    // Speculation issues a real, credentialed GET, and prerender runs the
    // page too, so any link whose GET *does* something must never match.
    // The account words were the original list; the action verbs are what
    // sites without CSRF-protected forms put in link paths (Hacker News:
    // vote, hide, flag, fave).
    const SENSITIVE_PATH_WORDS = [
        'logout', 'signout', 'log-out', 'sign-out', 'checkout', 'cart', 'account', 'admin',
        'order', 'orders', 'payment', 'payments', 'delete', 'auth', 'login', 'signin', 'sign-in',
        'session', 'destroy', 'revoke', 'unsubscribe', 'remove', 'transfer',
        'vote', 'upvote', 'downvote', 'unvote', 'hide', 'unhide', 'flag', 'unflag',
        'fave', 'unfave', 'favorite', 'favourite', 'like', 'unlike', 'follow', 'unfollow',
        'subscribe', 'report', 'markread', 'mark-read', 'mark_read', 'mark-all', 'archive', 'trash', 'spam',
        'cancel', 'confirm', 'approve', 'reject', 'accept', 'decline', 'leave', 'reset',
        'enable', 'disable', 'toggle',
        // Added in 4.2.0 after asking Jev (TypeSafe) to judge 42 real link
        // shapes: each of these was a GET it rated as acting, that 4.1.0
        // would have speculated.
        'add', 'answer', 'rsvp', 'dismiss', 'setlang', 'set-language', 'set-locale', 'set-currency',
        // Missing through 4.1.0: OWA's /owa/logoff.owa, SAP, Logoff.aspx.
        'logoff', 'log-off', 'signoff', 'sign-off',
        // Pages that act by being viewed: old.reddit's /message/unread/
        // marks messages read when fetched, and notification pages mark
        // themselves seen. Harmless to click, wrong to fetch unasked.
        'unread', 'inbox', 'message', 'messages', 'notification', 'notifications'
    ];
    // Hover rules match these as case-insensitive href substrings, "/word"
    // anywhere or "word" at the start of a relative href. Through 4.1.0
    // they were href_matches URL patterns, which are case-sensitive:
    // /account* never matched ASP.NET's /Account/LogOff, nor /Cart/Remove/5.
    // Substrings are prefixes at any depth, so they also refuse /author,
    // /reports, /2025/06/like-a-pro — erring the right way for hover, with
    // Part 4 still warming those on pointerdown via the precise check below.
    const SENSITIVE_PATH_SELECTORS = SENSITIVE_PATH_WORDS.flatMap(word => [
        "a[href*='/" + word + "' i]",
        "a[href^='" + word + "' i]"
    ]);
    // The precise check, used where a guess is expensive (pointerdown,
    // prediction). A segment is an action if it is the verb, optionally with
    // one short suffix (/vote, /delete-account, /logout.php,
    // /mark-all-read); or a verb-led compound followed by another segment,
    // which is its argument (/remove-from-cart/5, /vote-up-comment/5). Not
    // a final slug that happens to start with a verb (/like-a-pro-guide,
    // /report-finds-rise/) and not a plural index (/reports) — both of which
    // Jev rated as ordinary pages.
    const SENSITIVE_HREF_REGEX = new RegExp(
        '\\/(?:' + SENSITIVE_PATH_WORDS.join('|') + ')'
        + '(?:(?:[-_.][a-z0-9]+)?(?:[\\/?#;]|$)|(?:[-_][a-z0-9]+)+\\/[^/?#])',
        'i'
    );
    // camelCase and PascalCase compounds: /cancelOrder, /DeleteItem. Case
    // matters here, so the first letter of each word is spelled both ways.
    const SENSITIVE_CAMEL_REGEX = new RegExp(
        '\\/(?:' + SENSITIVE_PATH_WORDS
            .filter(word => /^[a-z]+$/.test(word))
            .map(word => '[' + word[0] + word[0].toUpperCase() + ']' + word.slice(1))
            .join('|') + ')(?=[A-Z])'
    );

    // Matched anywhere in the raw href, query string included. A URL
    // carrying a per-user CSRF token (HN auth=, phpBB sid=/hash=, WordPress
    // _wpnonce, Moodle sesskey) is an action link by construction: nobody
    // puts a token on a URL that only reads.
    const SENSITIVE_HREF_SUBSTRINGS = [
        'logout', 'log-out', 'log_out', 'signout', 'sign-out', 'sign_out', 'delete', 'unsubscribe',
        'auth=', 'token=', 'nonce', 'csrf', 'xsrf', 'sesskey', 'sesc=', 'sid=', 'hash=',
        'mark-all-read', 'markallread', 'logoff', 'log-off', 'log_off', 'signoff', 'sign-off'
    ];
    // The same verbs as query values: ?action=trash, ?do=vote, ?mode=hide.
    // This replaces 4.1.0's blanket 'action=', which also refused harmless
    // pages like Wikipedia's ?action=history and ?action=edit.
    const SENSITIVE_QUERY_SUBSTRINGS = SENSITIVE_PATH_WORDS.map(word => '=' + word);
    const SENSITIVE_SUBSTRINGS = SENSITIVE_HREF_SUBSTRINGS.concat(SENSITIVE_QUERY_SUBSTRINGS);
    const SENSITIVE_SUBSTRING_REGEX = new RegExp(
        SENSITIVE_SUBSTRINGS.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
        'i'
    );

    function isSensitiveHref(pathname, rawHref) {
        return SENSITIVE_HREF_REGEX.test(pathname) || SENSITIVE_CAMEL_REGEX.test(pathname)
            || SENSITIVE_SUBSTRING_REGEX.test(rawHref || pathname);
    }

    // Storage primitives. Declared here rather than with Part 6 because
    // Part 10 reads its per-origin switch at document-start, before Part 6's
    // declarations have run.
    const hasGmStorage = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

    function storeKey(key) {
        return hasGmStorage ? key + '::' + location.origin : key;
    }

    function rawRead(key) {
        try {
            return hasGmStorage ? GM_getValue(key, null) : localStorage.getItem(key);
        } catch (_) {
            return null;
        }
    }

    function rawWrite(key, raw) {
        try {
            if (hasGmStorage) GM_setValue(key, raw);
            else localStorage.setItem(key, raw);
        } catch (_) {}
    }

    function rawDelete(key) {
        try {
            if (hasGmStorage) {
                if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
                else GM_setValue(key, '');
            } else {
                localStorage.removeItem(key);
            }
        } catch (_) {}
    }

    // =========================================================================
    // Part 10: site layer (YouTube, Amazon, rednote, IT之家)
    // =========================================================================
    //
    // Runs before Parts 2–9 on purpose. Amazon's product URL has to be
    // canonical before Part 9 files this arrival and before the first hover
    // is warmed, and CrystalClear has to reach YouTube's player config before
    // the player boots. Every entry is keyed to an exact host; anywhere else
    // this part costs one regex test.
    //
    // Measured, then left out: huawei, vmall, oppo and sspai. Their product
    // pages already ship videos with preload="none" and no autoplay, and set
    // src only when a section scrolls into view, so a guard that strips
    // autoplay would have nothing to do. sspai and vmall show nothing worth
    // hiding behind Surge's REJECT list, and vmall's class names are hashed.

    const SITE_OFF_KEY = 'tm-qs-site-off';

    function siteTweaksOff() {
        return rawRead(storeKey(SITE_OFF_KEY)) === '1';
    }

    function hideCss(selectors) {
        return selectors.join(',\n') + ' { display: none !important; }';
    }

    // Each attach below wants <head> or <html>. Injected before the parser has
    // made <html> (CDP does this; so can a userscript manager at
    // document-start), it waits on the document node: 4.3.0 found that
    // watching documentElement there never starts at all.
    function whenRootExists(attach) {
        if (attach()) return;
        try {
            const observer = new MutationObserver(() => {
                if (attach()) observer.disconnect();
            });
            observer.observe(document, { childList: true, subtree: true });
        } catch (_) {}
    }

    // GM_addElement first: Tampermonkey documents it for pages whose CSP or
    // Trusted Types refuse a plain element, and YouTube enforces both.
    function addPageElement(tag, text) {
        const parent = document.head || document.documentElement;
        if (!parent) return false;
        if (typeof GM_addElement === 'function') {
            try {
                const added = GM_addElement(parent, tag, { textContent: text });
                if (added) {
                    // A script has run by the time it is attached.
                    if (tag === 'script' && typeof added.remove === 'function') added.remove();
                    return true;
                }
            } catch (_) {}
        }
        try {
            const el = document.createElement(tag);
            el.textContent = text;
            parent.appendChild(el);
            if (tag === 'script') el.remove();
        } catch (_) {}
        return true;
    }

    function addSiteStyle(css) {
        whenRootExists(() => addPageElement('style', css));
    }

    // Tampermonkey runs a script that has GM_* grants in an isolated world,
    // whatever @sandbox says (measured on YouTube in Tampermonkey 5 on Chrome
    // 158), so ytcfg and the player's own methods are out of reach from here.
    // A script element added through GM_addElement runs in the page's world,
    // past YouTube's CSP and Trusted Types. The function must be
    // self-contained: only its source text crosses over.
    function runInPageWorld(fn) {
        const source = '(' + fn.toString() + ')();';
        whenRootExists(() => addPageElement('script', source));
    }

    // ---- YouTube --------------------------------------------------------------

    const SHORTS_PATH = /^\/shorts\/([A-Za-z0-9_-]{6,})/;

    function shortsWatchUrl(href) {
        const url = toUrl(href);
        if (!url || !/(?:^|\.)youtube\.com$/.test(url.hostname)) return null;
        const match = SHORTS_PATH.exec(url.pathname);
        if (!match) return null;
        return url.origin + '/watch?v=' + match[1];
    }

    // Selectors read off youtube.com on 2026-11-27 (home feed, search, guide).
    const YOUTUBE_CSS = hideCss([
        'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
        'ytd-rich-shelf-renderer[is-shorts]',
        'ytd-rich-item-renderer:has(ytm-shorts-lockup-view-model-v2)',
        'grid-shelf-view-model:has(ytm-shorts-lockup-view-model-v2)',
        'ytd-reel-shelf-renderer',
        'ytd-video-renderer:has(a[href^="/shorts/"])',
        'ytd-guide-entry-renderer:has(a[title="Shorts"])',
        'ytd-mini-guide-entry-renderer[aria-label="Shorts"]'
    ]);

    function youtubeAtStart() {
        if (/^\/live_chat/.test(location.pathname || '')) return;

        // A Short opened directly, or in a new tab, goes straight to the
        // normal player before anything else loads.
        const direct = shortsWatchUrl(location.href);
        if (direct) {
            location.replace(direct);
            return;
        }

        runInPageWorld(crystalClearPageWorld);
        addSiteStyle(YOUTUBE_CSS);

        // Capture on window runs before YouTube's router sees the click.
        // Modified clicks open a new tab, which the check above handles.
        window.addEventListener('click', event => {
            if (event.defaultPrevented || event.button !== 0
                || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const link = getClosestLinkTarget(event.target);
            const target = link && shortsWatchUrl(link.href);
            if (!target) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            location.assign(target);
        }, { capture: true });

        // Anything else that lands on a Short in-page (a swipe, a button that
        // isn't a link). The route watcher's state is declared further down,
        // so this joins it once the script has finished running.
        setTimeout(() => {
            onRouteChange(() => {
                const target = shortsWatchUrl(location.href);
                if (target) location.replace(target);
            });
        }, 0);
    }

    // ---- Amazon ---------------------------------------------------------------

    const AMAZON_ASIN = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?=[/?#]|$)/;
    // Query parameters that change what the page shows: the variation (th,
    // psc) and the seller's offer (smid, m). Everything else is tracking.
    const AMAZON_KEPT_PARAMS = ['th', 'psc', 'smid', 'm'];

    // A product link's path carries its position in the results
    // (/ref=sr_1_5), so the same product had a different URL in every
    // search: Part 9 never saw a transition twice, and its predictions were
    // stale positions prefetched without the query the real link had.
    // Sponsored links add a redirect hop through /sspa/click.
    function amazonCanonical(href) {
        const url = toUrl(href);
        if (!url || url.origin !== location.origin) return null;

        let product = url;
        if (url.pathname === '/sspa/click') {
            product = toUrl(url.searchParams.get('url') || '', url.origin);
            if (!product || product.origin !== url.origin) return null;
        }

        const match = AMAZON_ASIN.exec(product.pathname);
        if (!match) return null;

        const kept = new URLSearchParams();
        for (const name of AMAZON_KEPT_PARAMS) {
            const value = product.searchParams.get(name);
            if (value !== null) kept.set(name, value);
        }
        const query = kept.toString();
        // The hash stays: a link to #customerReviews still scrolls there.
        const canonical = url.origin + '/dp/' + match[1] + (query ? '?' + query : '') + url.hash;
        return canonical === url.href ? null : canonical;
    }

    // Selectors read off amazon.com.au on 2026-11-27 (search and product pages).
    const AMAZON_CSS = hideCss([
        '.s-result-item.AdHolder',
        '.s-result-item:has([cel_widget_id^="MAIN-VIDEO_SINGLE_PRODUCT"])',
        '[cel_widget_id*="ad-placements"]',
        '[cel_widget_id*="sb-unified-search"]',
        '[cel_widget_id^="sb-themed-collection"]',
        '[cel_widget_id^="multi-brand-creative"]',
        '[cel_widget_id$="_hsa-id"]',
        '[cel_widget_id^="desktop-dp-sims_SponsoredProducts"]',
        '#nav-rufus-disco',
        '#nav-flyout-rufus'
    ]);

    function amazonAtStart() {
        // The arrival is filed under the canonical path too, so transitions
        // from a product page add up across visits.
        const here = amazonCanonical(location.href);
        if (here) {
            try {
                history.replaceState(history.state, '', here);
            } catch (_) {}
        }

        addSiteStyle(AMAZON_CSS);

        // The link under the pointer is rewritten before Chrome's hover
        // heuristic, Part 3's preconnect and Part 4's pointerdown warming
        // read it: window capture runs ahead of all of them.
        const canonicalise = event => {
            const link = getClosestLinkTarget(event.target);
            if (!link) return;
            const canonical = amazonCanonical(link.href);
            if (canonical) link.setAttribute('href', canonical);
        };
        for (const type of ['pointerover', 'focusin', 'pointerdown', 'touchstart']) {
            window.addEventListener(type, canonicalise, { capture: true, passive: true });
        }
    }

    // ---- rednote / 小红书 -------------------------------------------------------

    // xiaohongshu.com redirects to rednote.com outside China. Logged out, a
    // login modal covers the feed and locks scrolling on <html> and <body>.
    // Notes past the first page still need a login; the API refuses them.
    const REDNOTE_CSS = hideCss([
        '.xhs-login-backdrop',
        '.reds-modal:has(.xhs-login-card)'
    ]) + '\nhtml:has(.xhs-login-card), body:has(.xhs-login-card) { overflow: auto !important; }';

    // ---- IT之家 ----------------------------------------------------------------

    const ITHOME_CSS = hideCss([
        'a.down_app',
        '#side_func .sfa.app'
    ]);

    const SITES = [
        {
            id: 'youtube',
            hosts: /^(?:www\.|m\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/,
            summary: 'AV1 forced and quality pinned up to 4K with frame and stall guards (CrystalClear); Shorts hidden and opened in the normal player',
            atStart: youtubeAtStart
        },
        {
            id: 'amazon',
            hosts: /^(?:www\.)?amazon\.(?:com\.au|com|co\.uk|co\.jp|de|ca)$/,
            summary: 'product links rewritten to /dp/<ASIN> so speculation and prediction can match them; sponsored results, video ads and Rufus hidden',
            atStart: amazonAtStart
        },
        {
            id: 'rednote',
            hosts: /^(?:www\.)?(?:xiaohongshu|rednote)\.com$/,
            summary: 'login wall and scroll lock removed',
            atStart: () => addSiteStyle(REDNOTE_CSS)
        },
        {
            id: 'ithome',
            hosts: /^(?:www\.)?ithome\.com$/,
            summary: 'app-download buttons hidden',
            atStart: () => addSiteStyle(ITHOME_CSS)
        }
    ];

    const activeSite = (() => {
        const url = toUrl(location.href);
        const host = url ? url.hostname : '';
        return SITES.find(site => site.hosts.test(host)) || null;
    })();
    const siteTweaksOn = Boolean(activeSite) && !siteTweaksOff();

    if (siteTweaksOn) {
        try {
            activeSite.atStart();
        } catch (_) {}
    }

    // =========================================================================
    // Part 2: Speculation Rules prefetch/prerender (Chrome, aggressive)
    // =========================================================================

    let blanketRulesScript = null;
    let blanketRulesTier = null;

    function initSpeculationRules() {
        const tier = getConnectionTier();
        blanketRulesTier = tier;
        if (!supportsSpeculationRules || knownSpa || saveDataOn()) return;

        // Path words go through href_matches (segment-anchored, so no
        // href*='order'→border trap); the substring list is deliberately
        // unanchored, because its entries live in the query string.
        const baseExcludes = [
            "a[href^='javascript:']",
            "a[href^='mailto:']",
            "a[href^='tel:']",
            "a[href*='download' i]",
            "a[download]",
            "a[rel~='nofollow']",
            "a[rel~='external']",
            ...DOWNLOAD_EXTENSIONS.map(ext => "a[href$='" + ext + "' i]"),
            ...SENSITIVE_SUBSTRINGS.map(s => "a[href*='" + s + "' i]"),
            ...SENSITIVE_PATH_SELECTORS
        ];
        // BBC marks nav links target="_self" and YouTube target=""; both stay
        // in this tab and are fair game. A prefetch cannot follow a link into
        // a new tab, but since Chrome 138 a prerender can, and document rules
        // read target="_blank" off the link itself.
        const leavesTab = "a[target]:not([target='']):not([target='_self' i])";
        const prefetchExcludes = baseExcludes.concat(leavesTab).join(', ');
        const prerenderExcludes = baseExcludes.concat(chromiumMajor >= NEW_TAB_PRERENDER_CHROME
            ? leavesTab + ":not([target='_blank' i])"
            : leavesTab).join(', ');

        const sameOriginLinks = excludes => ({
            and: [
                { href_matches: '/*' },
                { not: { selector_matches: excludes } }
            ]
        });

        // Since Chrome 143 'eager' on a document rule means 10ms of hover on
        // desktop and a short viewport dwell on mobile, two in flight at most
        // (FIFO). Before 143 it meant "every link on the page, now", so older
        // builds keep the 200ms hover of 'moderate'. On a slow connection
        // nothing fires on hover, but pointerdown still does: by then the
        // click is ~100ms away and will spend those bytes anyway.
        const hoverEagerness = tier === TIER_SLOW
            ? 'conservative'
            : (chromiumMajor >= EAGER_HOVER_CHROME ? 'eager' : 'moderate');

        const rules = {
            prefetch: [
                {
                    where: sameOriginLinks(prefetchExcludes),
                    eagerness: hoverEagerness
                },
                // Cross-origin links on pointerdown: the click is usually on
                // its way, so this buys the gap before it lands. Cross-site
                // prefetches go without cookies, but a same-site subdomain's
                // may carry them, and pointerdown is not consent (see Part 4),
                // so the same exclusions apply; being substring selectors,
                // they are host-agnostic.
                {
                    where: {
                        and: [
                            { not: { href_matches: '/*' } },
                            { not: { selector_matches: prefetchExcludes } }
                        ]
                    },
                    eagerness: 'conservative'
                }
            ]
        };

        // Prerender downloads *and* executes the target page. On hover that is
        // the right trade only when the connection can absorb a guess; on 3g
        // Part 4 still prerenders on pointerdown, when it is no longer one.
        if (tier === TIER_FAST) {
            rules.prerender = [
                {
                    where: sameOriginLinks(prerenderExcludes),
                    eagerness: 'moderate'
                },
                // Speculation rules only ever match <a>/<area> elements, so a
                // link[rel=next] selector would be dead; ~= handles multi-token
                // rel values like "next nofollow".
                {
                    where: {
                        and: [
                            { selector_matches: "a[rel~='next']" },
                            { not: { selector_matches: prerenderExcludes } }
                        ]
                    },
                    eagerness: 'immediate'
                }
            ];
        }

        try {
            blanketRulesScript = installRules(rules);
        } catch (_) {}
    }

    // A long-lived tab outlasts the connection it started on, and a bfcached
    // page misses the change event altogether. The new rules go in before the
    // old come out, so whatever both keep isn't cancelled and restarted.
    function refreshSpeculationRules() {
        if (getConnectionTier() === blanketRulesTier) return;
        const previous = blanketRulesScript;
        blanketRulesScript = null;
        initSpeculationRules();
        if (previous) previous.remove();
    }

    // DOMContentLoaded, not load-then-idle: document rules match links as
    // they appear and fire only on hover, so installing late just throws
    // away every hover that happens while images are still loading. Top
    // frame only, like Parts 3–5 — a 300x250 ad frame has no navigation
    // worth speeding up, and its same-origin links are ad click URLs.
    // One task later than DOMContentLoaded strictly needs: if Tampermonkey
    // injects late, runWhenDomReady calls straight through, before Part 6
    // has read this origin's SPA flag further down.
    if (isTopFrame) {
        runWhenDomReady(() => setTimeout(() => {
            initSpeculationRules();
            if (conn && typeof conn.addEventListener === 'function') {
                conn.addEventListener('change', refreshSpeculationRules);
            }
            window.addEventListener('pageshow', event => {
                if (event && event.persisted) refreshSpeculationRules();
            });
        }, 0));
    }

    // =========================================================================
    // Part 3: preconnect + dns-prefetch on hover/focus
    // =========================================================================

    function initPreconnectOnIntent() {
        const connected = new Map();
        const dnsPrefetched = new Set();
        const currentOrigin = location.origin;
        const maxPreconnects = 16;
        let lastLink = null;

        function removeOldestPreconnect() {
            const oldest = connected.keys().next().value;
            if (!oldest) return;

            const oldLink = connected.get(oldest);
            if (oldLink) oldLink.remove();
            connected.delete(oldest);
        }

        function dnsPrefetch(origin) {
            if (!document.head || dnsPrefetched.has(origin) || origin === currentOrigin) return;
            dnsPrefetched.add(origin);
            const hint = document.createElement('link');
            hint.rel = 'dns-prefetch';
            hint.href = origin;
            document.head.appendChild(hint);
        }

        function preconnect(origin) {
            if (!document.head || connected.has(origin) || origin === currentOrigin) return;
            if (connected.size >= maxPreconnects) removeOldestPreconnect();

            // No crossorigin attribute: hovered links lead to document
            // navigations, which reuse the credentialed non-CORS connection.
            // An anonymous preconnect would warm a connection navigations
            // never use.
            const hint = document.createElement('link');
            hint.rel = 'preconnect';
            hint.href = origin;
            document.head.appendChild(hint);
            connected.set(origin, hint);
        }

        function maybePreconnect(target) {
            const link = getClosestLinkTarget(target);
            if (!link || link === lastLink) return;
            lastLink = link;

            const url = toUrl(link.href);
            if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
                dnsPrefetch(url.origin);
                preconnect(url.origin);
            }
        }

        document.addEventListener('pointerover', e => maybePreconnect(e.target), { passive: true, capture: true });
        document.addEventListener('focusin', e => maybePreconnect(e.target), { passive: true, capture: true });
    }

    if (isTopFrame) runWhenDomReady(initPreconnectOnIntent);

    // =========================================================================
    // Part 4: pointerdown warming (every tier, CSP and Trusted Types fallback)
    // =========================================================================

    function opensNewTab(link) {
        return (link.getAttribute('target') || '').toLowerCase() === '_blank';
    }

    // A same-origin link this script would warm. Shared with the outcome
    // counter in Part 6, which only scores clicks on links like these.
    function isSpeculableLink(link) {
        if (!link || !link.href) return false;

        const url = toUrl(link.href);
        if (!url) return false;
        if (url.origin !== location.origin) return false;
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        if (url.pathname + url.search === location.pathname + location.search) return false;

        const href = link.getAttribute('href') || '';
        if (DOWNLOAD_REGEX.test(href)) return false;
        // Pointerdown is not a click: a confirm() in the click handler,
        // or a drag off the link, means the user never agreed to this GET.
        if (isSensitiveHref(url.pathname, href) || /download/i.test(href)) return false;
        const target = (link.getAttribute('target') || '').toLowerCase();
        if (target === '_blank') {
            // Only a prerender can follow a link into a new tab, and only on
            // Chrome 138+; on a slow link nothing here prerenders.
            if (chromiumMajor < NEW_TAB_PRERENDER_CHROME || getConnectionTier() === TIER_SLOW) return false;
        } else if (target && target !== '_self') {
            return false;
        }
        // .download is "" for a bare <a download>, so ask for the attribute.
        if (link.getAttribute('download') !== null || /\b(?:nofollow|external)\b/i.test(link.rel || '')) return false;

        return true;
    }

    // Runs on every tier. A pointerdown is ~100ms ahead of the click it
    // starts, so what a speculation rule fetches is what the click would have
    // fetched: almost no waste even on a slow connection, where the hover
    // rules in Part 2 are off. Under Save-Data, which blocks those rules, and
    // down the <link> path on a slow link, it warms nothing (see warm()).
    function initPointerdownPrefetch() {

        // Deliberately not a growing memo of every link ever warmed: only one
        // speculation is installed at a time, and removing a rules script
        // cancels its prefetch/prerender outright. A Set would make a second
        // pointerdown on an earlier link a silent no-op after its rule had
        // already been torn down.
        let currentHref = null;
        let currentHint = null;
        let currentRuleScript = null;
        let rulesBlocked = false;
        // Which mechanism warmed currentHref. Without this the href alone is
        // an ambiguous record: a link warmed by a speculation rule that CSP
        // then blocked looks identical to one that is genuinely warm.
        let currentMethod = null;
        let currentNewTab = false;

        // Inline speculation-rules scripts need CSP 'inline-speculation-rules'.
        // On a strict-CSP origin every pointerdown would otherwise be a blocked
        // script plus a violation report, with no fallback ever reached.
        document.addEventListener('securitypolicyviolation', event => {
            // A report-only policy blocks nothing, and a violation for some
            // other script says nothing about inline rules; either used to
            // switch pointerdown to the weaker hint path for good.
            if (!event || event.disposition === 'report') return;
            if (event.blockedURI && event.blockedURI !== 'inline') return;
            if (typeof event.violatedDirective === 'string'
                && event.violatedDirective.indexOf('script-src') === 0) {
                const first = !rulesBlocked;
                rulesBlocked = true;

                // The blocked script was this link's only warm, and the click
                // it was meant to cover is usually already on its way. Re-warm
                // now down the hint path instead of waiting for another
                // pointerdown on the same link.
                if (first && currentHref && currentMethod === 'rules') {
                    const href = currentHref;
                    currentHref = null;
                    currentMethod = null;
                    warm(href, currentNewTab);
                }
            }
        });

        // A URL-scoped speculation rule beats <link rel=prefetch> here: the
        // navigation consults the speculation-rules prefetch cache, and
        // prerender hands over an already-rendered page instead of just
        // bytes. Prerender on 3g too: the page's subresources are about to
        // load anyway. Only one is kept alive at a time — Chrome caps
        // concurrent prerenders, and a rule for a link the user moved past is
        // pure cost.
        function speculate(href, newTab) {
            const action = getConnectionTier() === TIER_SLOW ? 'prefetch' : 'prerender';
            const rule = { urls: [href], eagerness: 'immediate' };
            // List rules can't read the link's target the way document rules
            // do, so a new-tab prerender has to say where it will activate.
            if (newTab) rule.target_hint = '_blank';
            const rules = {};
            rules[action] = [rule];

            const script = installRules(rules);

            if (currentRuleScript) currentRuleScript.remove();
            currentRuleScript = script;
        }

        function prefetchHint(href) {
            const hint = document.createElement('link');
            hint.rel = 'prefetch';
            hint.href = href;

            if (currentHint) currentHint.remove();
            (document.head || document.documentElement).appendChild(hint);
            currentHint = hint;
        }

        // A <link rel=prefetch> lands in the HTTP cache, which a new tab on
        // the same site shares, so the hint path serves new-tab links too.
        // But only the HTTP cache: measured in Chrome 156, a page sent as
        // no-store, no-cache or max-age=0 is fetched again by the click, so
        // the hint doubles it. Worth risking on a link that can absorb that,
        // not on a slow one or under Save-Data.
        function warm(href, newTab) {
            if (saveDataOn()) return;
            const method = (supportsSpeculationRules && !rulesBlocked) ? 'rules' : 'hint';
            if (method === 'hint' && getConnectionTier() === TIER_SLOW) return;
            // Re-warming the same href is a no-op only while the mechanism
            // stays the same. Once CSP has ruled speculation rules out, the
            // link that was warmed under the old assumption still needs its
            // fallback.
            if (currentHref === href && currentMethod === method) return;
            currentHref = href;
            currentMethod = method;
            currentNewTab = newTab;

            try {
                if (method === 'rules') speculate(href, newTab);
                else prefetchHint(href);
            } catch (_) {
                // makeRulesScript throws only when Trusted Types refuses the
                // rules and no policy could be made — as final as a CSP block.
                if (method !== 'rules') return;
                rulesBlocked = true;
                currentMethod = 'hint';
                if (getConnectionTier() === TIER_SLOW) return;
                try {
                    prefetchHint(href);
                } catch (_) {}
            }
        }

        // Back from the bfcache this document still believes its link is warm,
        // but the speculation was spent on the navigation that left it, and
        // warm() would treat another press on that link as a no-op.
        window.addEventListener('pageshow', event => {
            if (!event || !event.persisted) return;
            currentHref = null;
            currentMethod = null;
            if (currentRuleScript) currentRuleScript.remove();
            currentRuleScript = null;
        });

        document.addEventListener('pointerdown', e => {
            // An in-page router answers the click itself; the document we
            // would fetch is never used.
            if (knownSpa) return;
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const link = getClosestLinkTarget(e.target);
            if (isSpeculableLink(link)) warm(link.href, opensNewTab(link));
        }, { passive: true, capture: true });
    }

    if (isTopFrame) runWhenDomReady(initPointerdownPrefetch);

    // =========================================================================
    // Part 5: font-display swap injection
    // =========================================================================

    const ICON_FONT_FAMILY = /icon|awesome|glyph|symbol|fontello|icomoon|material|dashicons|octicon|feather|ionic|remixicon/i;

    function initFontDisplaySwap() {
        if (typeof CSSFontFaceRule === 'undefined') return;

        // `swap` still repaints and reflows when the webfont finally arrives —
        // on a slow link that can be several seconds after first paint, which
        // is the worst of both worlds. `optional` renders the fallback and
        // never swaps, so text is stable from the first frame.
        const displayValue = getConnectionTier() === TIER_SLOW ? 'optional' : 'swap';

        function patchSheet(sheet) {
            try {
                const rules = sheet.cssRules || sheet.rules;
                if (!rules) return false;

                for (const rule of rules) {
                    if (!(rule instanceof CSSFontFaceRule) || rule.style.fontDisplay) continue;
                    // An icon font has no readable fallback: 'swap' flashes
                    // ligature text or empty boxes, and 'optional' on a slow
                    // link can leave the hamburger menu blank all visit
                    // (Font Awesome 4.7, Glyphicons declare no display).
                    if (ICON_FONT_FAMILY.test(rule.style.getPropertyValue('font-family'))) continue;
                    rule.style.fontDisplay = displayValue;
                }

                return true;
            } catch (_) {
                return false;
            }
        }

        function patchStyleSheets() {
            for (const sheet of document.styleSheets) patchSheet(sheet);
        }

        let scanPending = false;
        function scheduleScan() {
            if (scanPending) return;
            scanPending = true;

            window.requestAnimationFrame(() => {
                scanPending = false;
                patchStyleSheets();
            });
        }

        patchStyleSheets();

        const observer = new MutationObserver(mutations => {
            let needsScan = false;

            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (!(node instanceof Element)) continue;

                    // Stylesheet links only: matching every <link> would make
                    // icons, preconnects and prefetches (including the hints
                    // this script injects) schedule full stylesheet rescans.
                    if (node.matches('link[rel~="stylesheet"], style')) {
                        const tryPatch = () => {
                            if (!node.sheet || !patchSheet(node.sheet)) scheduleScan();
                        };

                        // A <link>'s sheet only exists once the stylesheet has
                        // loaded, which is after this mutation fires.
                        if (node.matches('link') && !node.sheet) {
                            node.addEventListener('load', tryPatch, { once: true });
                        } else {
                            window.requestAnimationFrame(tryPatch);
                        }
                    } else if (node.querySelector('link[rel~="stylesheet"], style')) {
                        needsScan = true;
                    }
                }
            }

            if (needsScan) scheduleScan();
        });

        const options = { childList: true, subtree: true };
        if (document.head) observer.observe(document.head, options);
        if (document.body) observer.observe(document.body, options);
        else window.addEventListener('DOMContentLoaded', () => {
            if (document.body) observer.observe(document.body, options);
        }, { once: true });
    }

    if (isTopFrame) runWhenDomReady(initFontDisplaySwap);

    // =========================================================================
    // Part 6: cross-visit learning (LCP preload + critical-origin preconnect)
    // =========================================================================
    //
    // Everything above this point is reactive: it can only speed up a resource
    // once the page has already revealed that it wants it. The largest single
    // win left is starting the two things that gate first paint — the hero
    // image and the third-party connections — before the parser discovers
    // them. We cannot know those on a cold visit, but we saw them last time.

    const LEARN_LCP_KEY = 'tm-qs-lcp';
    const LEARN_ORIGINS_KEY = 'tm-qs-origins';
    const LEARN_VITALS_KEY = 'tm-qs-vitals';
    const LEARN_TRANSITIONS_KEY = 'tm-qs-transitions';
    const LEARN_SPA_KEY = 'tm-qs-spa';
    const STATS_KEY = 'tm-qs-stats';
    const PENDING_NAV_KEY = 'tm-qs-pending-nav';
    // Not origin-scoped: the all-sites totals behind the status report.
    const STATS_ALL_KEY = 'tm-qs-stats-all';
    const CV_FLAG_KEY = 'tm-qs-content-visibility';
    const LEARN_LCP_MAX_ENTRIES = 60;
    const LEARN_ORIGIN_MAX_ENTRIES = 8;
    const LEARN_VITALS_SAMPLES = 12;
    const LEARN_MAX_AGE = 14 * 24 * HOUR;
    // The hero acts on the third visit, after two sightings of the same
    // image. That gate is a stability test, not a delay: a homepage whose
    // hero rotates daily resets the count on every visit and never
    // qualifies, where a one-sighting gate would preload yesterday's image
    // at fetchpriority=high on every visit, against the real LCP.
    const LEARN_LCP_MIN_SIGHTINGS = 2;
    // A wrong preconnect costs one idle socket, so one sighting is enough.
    const LEARN_ORIGIN_MIN_SIGHTINGS = 1;
    const LEARN_EARLY_RESOURCE_MS = 4000;
    // LCP candidates stop arriving at the first user interaction, and in
    // practice well before this after load. Snapshotting here is what lets a
    // page the user simply sits on — the common case, and the one earlier
    // versions never recorded — contribute a record at all.
    const LEARN_SETTLE_MS = 3000;
    const FONT_EXTENSION = /\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/i;

    let learnedLcpUrl = null;

    // localStorage would put a durable visit log somewhere every script on the
    // origin can read — including analytics and ad tags, which run in the top
    // origin's context and would inherit history from before they were present.
    // Extension storage is invisible to the page. It is shared across origins
    // though, so keys are namespaced and the origin set is bounded.
    const LEARN_INDEX_KEY = 'tm-qs-origin-index';
    const LEARN_MAX_ORIGINS = 150;
    const ORIGIN_KEYS = [LEARN_LCP_KEY, LEARN_ORIGINS_KEY, LEARN_VITALS_KEY, LEARN_TRANSITIONS_KEY, LEARN_SPA_KEY, STATS_KEY, PENDING_NAV_KEY];
    function readStore(key) {
        try {
            const raw = rawRead(storeKey(key));
            if (!raw || typeof raw !== 'string') return null;
            const value = JSON.parse(raw);
            // Anything here may have been written by a hostile origin (in the
            // localStorage fallback) or by an older schema.
            return (value && typeof value === 'object' && !Array.isArray(value)) ? value : null;
        } catch (_) {
            return null;
        }
    }

    function writeStore(key, value) {
        try {
            rawWrite(storeKey(key), JSON.stringify(value));
        } catch (_) {}
        touchOriginIndex();
    }

    function deleteStore(key) {
        rawDelete(storeKey(key));
    }

    // Extension storage is not scoped per origin and nothing else would ever
    // evict it, so the set of origins we hold data for is capped explicitly.
    function touchOriginIndex() {
        if (!hasGmStorage) return;

        let index;
        try {
            const raw = rawRead(LEARN_INDEX_KEY);
            index = raw ? JSON.parse(raw) : null;
        } catch (_) {
            index = null;
        }
        if (!Array.isArray(index)) index = [];

        const now = Date.now();
        const kept = index.filter(entry => entry && typeof entry.o === 'string' && entry.o !== location.origin);
        kept.push({ o: location.origin, at: now });
        kept.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));

        for (const evicted of kept.slice(LEARN_MAX_ORIGINS)) {
            for (const key of ORIGIN_KEYS.concat([CV_FLAG_KEY])) {
                rawDelete(key + '::' + evicted.o);
            }
        }

        try {
            rawWrite(LEARN_INDEX_KEY, JSON.stringify(kept.slice(0, LEARN_MAX_ORIGINS)));
        } catch (_) {}
    }

    // -------------------------------------------------------------------------
    // 3.x migration
    // -------------------------------------------------------------------------
    //
    // 3.x kept an asset cache in CacheStorage plus its metadata in
    // localStorage, and the content-visibility toggle in localStorage. 4.0.0
    // removed the cache and moved the toggle into GM storage; without this,
    // every origin visited under 3.x keeps megabytes of dead cache forever and
    // silently loses its rendering preference on upgrade. All idempotent.

    function migrateLegacyStorage() {
        if (hasGmStorage) {
            try {
                const legacyFlag = localStorage.getItem(CV_FLAG_KEY);
                if (legacyFlag !== null) {
                    if (rawRead(storeKey(CV_FLAG_KEY)) === null) {
                        rawWrite(storeKey(CV_FLAG_KEY), legacyFlag);
                    }
                    localStorage.removeItem(CV_FLAG_KEY);
                }
            } catch (_) {}
        }

        try {
            localStorage.removeItem('tm-cache-lru-metadata');
            localStorage.removeItem('tm-cache-stats');
        } catch (_) {}
    }

    function purgeLegacyCache() {
        // The Cache API only exists in secure contexts, and deleting a cache
        // that is already gone is a cheap async no-op, so this is safe to run
        // on every load. 3.x cached in every frame, so no isTopFrame gate.
        try {
            if (typeof caches !== 'undefined') {
                caches.delete('tm-smart-lru-v3').catch(() => {});
            }
        } catch (_) {}
    }

    migrateLegacyStorage();
    runWhenLoadedIdle(purgeLegacyCache);

    // -------------------------------------------------------------------------
    // Same-document route changes
    // -------------------------------------------------------------------------
    //
    // A client-side router changes the URL without a navigation, so nothing in
    // the page lifecycle fires. Both the learning and the prediction parts need
    // to know, so the plumbing is shared.

    const routeChangeHandlers = [];
    let routeWatcherInstalled = false;

    function onRouteChange(handler) {
        routeChangeHandlers.push(handler);
        installRouteWatcher();
    }

    // A router answering a link click is the SPA signature. A push that no
    // click preceded is something else: Wikipedia's replaceState redirect
    // fixups, or a news page rewriting its URL as you scroll.
    // The pushed URL must also be the clicked link's: Jetpack's infinite
    // scroll pushes /page/2/ right after a click on an in-page #anchor, and
    // that is not a router answering the click. Matching the URL is what
    // lets the window be wide enough for routers that push only after their
    // data arrives (Next.js app router, Turbo) on a slow response.
    const LINK_CLICK_WINDOW_MS = 5000;
    let lastLinkClickAt = 0;
    let lastLinkClickHref = null;
    // The route the click was made on, so an in-page #anchor (same path) is
    // never mistaken for a router answering it.
    let lastLinkClickRoute = null;

    function withoutHash(href) {
        const url = toUrl(href);
        if (!url) return null;
        url.hash = '';
        return url.href;
    }

    function installRouteWatcher() {
        if (routeWatcherInstalled) return;
        routeWatcherInstalled = true;

        // Capture on document runs before the router's own click handler.
        document.addEventListener('click', event => {
            const link = getClosestLinkTarget(event.target);
            if (!link) return;
            lastLinkClickAt = Date.now();
            lastLinkClickHref = withoutHash(link.href);
            lastLinkClickRoute = pageKey();
        }, { passive: true, capture: true });

        // Deferred a turn so a route change never runs inside the router's own
        // pushState call. What kind of change it was is captured now, though,
        // while the click that caused it is still recent.
        const fire = push => {
            const recent = Date.now() - lastLinkClickAt < LINK_CLICK_WINDOW_MS;
            const info = { push, clickedHref: recent ? lastLinkClickHref : null };
            setTimeout(() => {
                for (const handler of routeChangeHandlers) {
                    try {
                        handler(info);
                    } catch (_) {}
                }
            }, 0);
        };

        // The Navigation API reports every same-document navigation without
        // touching page globals, so it is strongly preferred over patching
        // history.pushState. currententrychange, not navigate: since Chrome
        // 141 a router's precommitHandler holds the commit for as long as it
        // likes, so the URL read after navigate was still the old one and the
        // route change was lost. This one fires after the commit.
        if (window.navigation && typeof window.navigation.addEventListener === 'function') {
            window.navigation.addEventListener('currententrychange', event => fire(Boolean(event) && event.navigationType === 'push'));
            return;
        }

        window.addEventListener('popstate', () => fire(false));

        // Fallback only. A pushState-only router fires nothing else at all, so
        // without this the whole SPA case goes dark on builds that predate the
        // Navigation API.
        try {
            const target = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).history;
            for (const method of ['pushState', 'replaceState']) {
                const original = target[method];
                if (typeof original !== 'function') continue;
                target[method] = function (...args) {
                    const result = original.apply(this, args);
                    fire(method === 'pushState');
                    return result;
                };
            }
        } catch (_) {}
    }

    // -------------------------------------------------------------------------
    // SPA detection
    // -------------------------------------------------------------------------
    //
    // On a site whose router answers link clicks in-page (YouTube, GitHub),
    // a prefetched or prerendered document is never used: the click becomes
    // a pushState and a JSON fetch. Every hover-speculation there is a whole
    // page load thrown away, and 4.1.0's eager prefetch would multiply that.
    // One observed click-driven soft navigation switches Parts 2, 4 and 9
    // off for the origin; learning carries on.

    const SPA_FLAG_REFRESH = 24 * HOUR;

    function isKnownSpa() {
        const flag = readStore(LEARN_SPA_KEY);
        return Boolean(flag) && Date.now() - (Number(flag.at) || 0) < LEARN_MAX_AGE;
    }

    function markSpa() {
        // Kept alive by use and aged out like everything else, so a site
        // that drops its client-side router gets speculation back.
        const flag = readStore(LEARN_SPA_KEY);
        if (!flag || Date.now() - (Number(flag.at) || 0) > SPA_FLAG_REFRESH) {
            writeStore(LEARN_SPA_KEY, { at: Date.now() });
        }

        if (knownSpa) return;
        knownSpa = true;
        // Stop paying for this visit too, not only future ones.
        if (blanketRulesScript) {
            blanketRulesScript.remove();
            blanketRulesScript = null;
        }
    }

    function initSpaDetection() {
        let lastRoute = pageKey();

        onRouteChange(info => {
            const next = pageKey();
            if (next === lastRoute) return;
            lastRoute = next;
            if (!info || !info.push || !info.clickedHref) return;
            if (info.clickedHref !== withoutHash(location.href)) return;
            markSpa();
        });

        // Chrome 151+ says so itself: a soft-navigation entry is a URL change
        // that an interaction caused and that painted. Matched against the
        // clicked link, it needs no time window, so a router that pushes only
        // after a slow data fetch (past LINK_CLICK_WINDOW_MS) still counts.
        // It adds to the heuristic above and never replaces it: the browser
        // reports nothing for a route whose only change is an image.
        // replaceState counts as a soft navigation too; the link match is
        // what keeps a URL rewrite from being read as a router.
        if (supportsSoftNavigations) {
            observeEntries('soft-navigation', entry => {
                if (!lastLinkClickHref || typeof entry.name !== 'string') return;
                if (routeKeyOf(entry.name) === lastLinkClickRoute) return;
                if (withoutHash(entry.name) === lastLinkClickHref) markSpa();
            });
        }
    }

    // -------------------------------------------------------------------------
    // Measured outcomes
    // -------------------------------------------------------------------------
    //
    // 3.x reported a cache hit rate, which measured its own machinery. These
    // count what the user actually got: a navigation served from a prefetch
    // or prerender or not, and a hero preload that was the real LCP or not.

    function bumpStats(section, outcome) {
        const bump = previous => {
            const stats = (previous && typeof previous === 'object' && !Array.isArray(previous)) ? previous : {};
            const bucket = (stats[section] && typeof stats[section] === 'object') ? stats[section] : {};
            bucket[outcome] = (Number(bucket[outcome]) || 0) + 1;
            stats[section] = bucket;
            if (!stats.since) stats.since = Date.now();
            return stats;
        };

        writeStore(STATS_KEY, bump(readStore(STATS_KEY)));

        // The localStorage fallback is per-origin by nature; there is no
        // "all sites" to add to.
        if (!hasGmStorage) return;
        rawWrite(STATS_ALL_KEY, JSON.stringify(bump(readAllStats())));
    }

    function readAllStats() {
        try {
            return JSON.parse(rawRead(STATS_ALL_KEY) || 'null');
        } catch (_) {
            return null;
        }
    }

    // A same-site arrival is only a *miss* if it came from a click on a link
    // speculation could have served. New tabs, form posts, excluded links
    // and redirects arrive with a same-origin referrer too, and counting
    // them would make a site where every eligible click was prerendered
    // read as 60%. So the click leaves a marker for the page it opens.
    const PENDING_NAV_MAX_AGE = MINUTE;

    function initOutcomeMarker() {
        document.addEventListener('click', event => {
            if (knownSpa || !supportsSpeculationRules) return;
            // Modified clicks open a new tab or window: not this navigation.
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const link = getClosestLinkTarget(event.target);
            if (!isSpeculableLink(link)) return;
            writeStore(PENDING_NAV_KEY, { href: link.href, at: Date.now(), from: pageKey() });
        }, { passive: true, capture: true });
    }

    function isFreshPendingNav(pending) {
        return Boolean(pending) && pending.href === location.href
            && Date.now() - (Number(pending.at) || 0) < PENDING_NAV_MAX_AGE;
    }

    function recordNavigationOutcome(nav, pending) {
        // activationStart is non-zero only on a prerendered page (the moment
        // the user arrived); deliveryType names a navigation that Chrome
        // answered from a prefetch. Hits count without the marker: a
        // prerender activates instantly, possibly before the old page's
        // write has reached this one.
        if (nav && Number(nav.activationStart) > 0) return bumpStats('nav', 'prerender');
        if (nav && nav.deliveryType === 'navigational-prefetch') return bumpStats('nav', 'prefetch');

        if (isFreshPendingNav(pending)) bumpStats('nav', 'miss');
    }

    // -------------------------------------------------------------------------
    // Hint emission
    // -------------------------------------------------------------------------

    function appendToHead(node) {
        if (document.head) {
            document.head.appendChild(node);
            return;
        }

        // document-start can run before <head> exists. Resource hints are only
        // reliably processed once they are in the document, so wait for it.
        // Before 4.3.0 this watched documentElement and gave up when there
        // was none — which is the case for a script injected before the
        // parser has created <html> (CDP, some userscript managers): the
        // learned hero preload was silently dropped. The document node
        // always exists; the subtree watch ends as soon as <head> appears.
        const observer = new MutationObserver(() => {
            if (!document.head) return;
            observer.disconnect();
            document.head.appendChild(node);
        });
        observer.observe(document, { childList: true, subtree: true });
    }

    // A different viewport can mean a different layout and so a different
    // hero, so a record is only reused at a similar width. 320px buckets
    // survive a nudged window edge; 160px ones did not.
    const VIEWPORT_BUCKET_PX = 320;

    function viewportWidthBucket() {
        return Math.round((window.innerWidth || 0) / VIEWPORT_BUCKET_PX) * VIEWPORT_BUCKET_PX;
    }

    function currentDpr() {
        return Math.round(window.devicePixelRatio || 1);
    }

    function recordBucket(record) {
        // 4.0.x stored "1280x2" at 160px granularity. Re-bucket it rather
        // than make every learned hero start over.
        if (typeof record.vw === 'string') {
            const match = /^(\d+)x(\d+)$/.exec(record.vw);
            if (!match) return null;
            return {
                width: Math.round(Number(match[1]) / VIEWPORT_BUCKET_PX) * VIEWPORT_BUCKET_PX,
                dpr: Number(match[2])
            };
        }
        return { width: Number(record.vw), dpr: Number(record.dpr) };
    }

    // sizes="auto" on a lazy image means "use my layout box". A preload has
    // none, so imagesizes ignores the keyword and falls back to 100vw: a bigger
    // candidate than the <img> will take, downloaded as well as the right one.
    // An author's fallback after "auto," is kept; with nothing after it, false
    // says the srcset cannot be replayed.
    function withoutAutoSizes(sizes) {
        if (typeof sizes !== 'string') return sizes || null;
        const match = /^\s*auto\s*(?:,|$)/i.exec(sizes);
        if (!match) return sizes;
        return sizes.slice(match[0].length).trim() || false;
    }

    function canReplaySrcset(record) {
        return Boolean(record.srcset) && withoutAutoSizes(record.sizes) !== false;
    }

    function matchesViewport(record) {
        const bucket = recordBucket(record);
        if (!bucket || bucket.width !== viewportWidthBucket()) return false;
        // With srcset replayed as imagesrcset the browser picks the density
        // itself, so zoom (which changes devicePixelRatio) only invalidates a
        // src-only hero, whose URL was chosen for the old density.
        return canReplaySrcset(record) || bucket.dpr === currentDpr();
    }

    function pageKey() {
        // Exact pathname, deliberately not a normalised /post/* pattern: two
        // articles under the same route have different hero images, and
        // preloading the wrong one spends scarce bytes on an unused image.
        return location.pathname.slice(0, 200);
    }

    function routeKeyOf(href) {
        const url = toUrl(href);
        return url ? url.pathname.slice(0, 200) : null;
    }

    function capStore(store, limit) {
        const entries = Object.entries(store)
            .sort((a, b) => (Number(b[1] && b[1].at) || 0) - (Number(a[1] && a[1].at) || 0))
            .slice(0, limit);
        return Object.fromEntries(entries);
    }

    let emittedPreloadFor = null;
    // Which route a hero preload went out for, and every URL that would
    // count as it being right: with imagesrcset the browser may pick any
    // candidate, all of which are the same image.
    let heroPreload = null;

    function preloadUrls(record) {
        const urls = [record.url];
        for (const candidate of String(record.srcset || '').split(',')) {
            const url = toUrl(candidate.trim().split(/\s+/)[0]);
            if (url) urls.push(url.href);
        }
        return urls;
    }

    function applyLearnedHints(route) {
        const key = route || pageKey();
        const tier = getConnectionTier();

        const lcpStore = readStore(LEARN_LCP_KEY);
        const record = lcpStore && lcpStore[key];

        if (
            record
            && typeof record.url === 'string'
            && (Number(record.seen) || 0) >= LEARN_LCP_MIN_SIGHTINGS
            && matchesViewport(record)
            && Date.now() - (Number(record.at) || 0) < LEARN_MAX_AGE
            && emittedPreloadFor !== record.url
        ) {
            learnedLcpUrl = record.url;
            emittedPreloadFor = record.url;
            heroPreload = { route: key, urls: preloadUrls(record) };

            try {
                const link = document.createElement('link');
                link.rel = 'preload';
                link.as = 'image';
                link.href = record.url;
                link.setAttribute('fetchpriority', 'high');
                // The preload has to match how the element will fetch it. A
                // mismatched CORS mode produces a second request rather than a
                // warm cache entry, which is worse than not preloading at all.
                if (record.cors) link.crossOrigin = record.cors;
                // Replaying srcset/sizes lets the browser resolve the same
                // candidate the <img> will, instead of us betting on the
                // viewport bucket still matching.
                if (canReplaySrcset(record)) {
                    link.setAttribute('imagesrcset', record.srcset);
                    const sizes = withoutAutoSizes(record.sizes);
                    if (sizes) link.setAttribute('imagesizes', sizes);
                }
                // A hero that 404s or was removed should stop being preloaded
                // rather than cost a request a day for two weeks.
                link.addEventListener('error', () => {
                    const current = readStore(LEARN_LCP_KEY);
                    if (!current || !current[key]) return;
                    delete current[key];
                    writeStore(LEARN_LCP_KEY, current);
                }, { once: true });
                appendToHead(link);
            } catch (_) {}
        }

        // Origins are a property of the site, not the route, so they are only
        // worth emitting once per document.
        if (route) return;

        const originStore = readStore(LEARN_ORIGINS_KEY);
        const origins = (originStore && Array.isArray(originStore.origins)) ? originStore.origins : [];
        const budget = tier === TIER_SLOW ? 2 : (tier === TIER_MODERATE ? 3 : 6);

        let used = 0;
        for (const entry of origins) {
            if (used >= budget) break;
            if (!entry || typeof entry.o !== 'string') continue;
            if ((Number(entry.n) || 0) < LEARN_ORIGIN_MIN_SIGHTINGS) continue;
            if (entry.o === location.origin) continue;
            const updatedAt = Number(entry.u) || 0;
            if (updatedAt && Date.now() - updatedAt > LEARN_MAX_AGE) continue;

            try {
                const hint = document.createElement('link');
                hint.rel = 'preconnect';
                hint.href = entry.o;
                // Fonts and other CSS-initiated subresources fetch in CORS mode
                // and will not reuse an uncredentialed-mismatched connection.
                if (entry.c) hint.crossOrigin = 'anonymous';
                appendToHead(hint);
                used += 1;
            } catch (_) {}
        }
    }

    // -------------------------------------------------------------------------
    // Observation
    // -------------------------------------------------------------------------

    function initLearning() {
        let pending = null;
        let settleTimer = null;
        let sawLoad = document.readyState === 'complete';
        // A prerendered document reports 'hidden' while it loads, but a user
        // who activates it is looking at a normally-loaded page — that must
        // not latch the backgrounded-tab guard, or every route Part 9
        // successfully prerenders becomes a route Part 6 refuses to learn.
        let hiddenBeforeLoad = document.visibilityState === 'hidden' && !document.prerendering;
        let softNavigated = false;
        let currentRoute = pageKey();
        let persistedRoute = null;

        // LCP is reported repeatedly as larger candidates appear; the final
        // one wins. Text LCP has no url and nothing to preload — but it does
        // replace an earlier image: a logo that painted first and then lost
        // to a headline is not the hero, and used to be recorded as one.
        observeEntries('largest-contentful-paint', entry => {
            pending = snapshotCandidate(entry, currentRoute, false);
        });

        // The LCP API goes quiet after the first interaction, so through
        // 4.2.0 a route first reached client-side never got a hero record,
        // and applyLearnedHints(next) on a route change had nothing to
        // preload. Chrome 151+ reports the largest paint of each interaction
        // instead. Only the interaction that *was* the soft navigation
        // counts: in Chrome 153 a later click that opens a modal reports its
        // paint under the same navigationId, so matching on that alone would
        // learn the modal's image as the route's hero. The paint can arrive
        // before its soft-navigation entry does, so it waits briefly, keyed
        // by interaction.
        let routeInteraction = null;
        let unclaimedSoftNav = null;
        const earlyPaints = new Map();
        const EARLY_PAINTS_MAX = 8;

        const adoptSoftNav = (route, interactionId) => {
            routeInteraction = interactionId;
            if (earlyPaints.has(interactionId)) {
                const candidate = earlyPaints.get(interactionId);
                pending = candidate && Object.assign({}, candidate, { route });
            }
            earlyPaints.clear();
        };

        if (supportsInteractionPaint) {
            observeEntries('soft-navigation', entry => {
                const route = routeKeyOf(entry.name);
                if (!route || entry.interactionId == null) return;
                // Normally the route watcher has already moved currentRoute;
                // if this entry beats it, the route change claims it below.
                if (route === currentRoute) adoptSoftNav(route, entry.interactionId);
                else unclaimedSoftNav = { route, interactionId: entry.interactionId };
            });

            observeEntries('interaction-contentful-paint', entry => {
                const paint = entry.largestContentfulPaint;
                if (!paint || entry.interactionId == null) return;
                if (routeInteraction !== null && entry.interactionId === routeInteraction) {
                    pending = snapshotCandidate(paint, currentRoute, true);
                    return;
                }
                if (earlyPaints.size >= EARLY_PAINTS_MAX) earlyPaints.delete(earlyPaints.keys().next().value);
                earlyPaints.set(entry.interactionId, snapshotCandidate(paint, currentRoute, true));
            });
        }

        function persistLcp(route, observed) {
            if (!route || persistedRoute === route) return;
            persistedRoute = route;

            if (heroPreload && heroPreload.route === route) {
                const painted = observed && observed.url ? toUrl(observed.url) : null;
                bumpStats('hero', painted && heroPreload.urls.includes(painted.href) ? 'hit' : 'miss');
                heroPreload = null;
            }

            if (!observed || !observed.url) {
                // No image LCP for this route: redesigned to a text headline,
                // or the hero is gone. Returning early would leave the old
                // record authoritative for the full LEARN_MAX_AGE, preloading
                // an image the page no longer references against the real LCP.
                const existing = readStore(LEARN_LCP_KEY);
                if (!existing || !existing[route]) return;

                const seen = (Number(existing[route].seen) || 0) - 1;
                if (seen <= 0) delete existing[route];
                else existing[route] = Object.assign({}, existing[route], { seen });
                writeStore(LEARN_LCP_KEY, existing);
                return;
            }

            const url = toUrl(observed.url);
            if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return;

            const store = readStore(LEARN_LCP_KEY) || {};
            const previous = store[route];
            const sameTarget = Boolean(previous && previous.url === url.href && matchesViewport(previous));

            store[route] = {
                url: url.href,
                cors: observed.cors,
                srcset: observed.srcset,
                sizes: observed.sizes,
                vw: viewportWidthBucket(),
                dpr: currentDpr(),
                at: Date.now(),
                // A changed target resets confidence rather than accumulating
                // it, so a redesigned page stops being preloaded immediately.
                seen: sameTarget ? Math.min(Number(previous.seen) || 0, 50) + 1 : 1
            };

            writeStore(LEARN_LCP_KEY, capStore(store, LEARN_LCP_MAX_ENTRIES));

            // The median is a page-load figure. A client-side route's paint
            // is timed from the click, and a load Chrome itself flags as
            // slowed by a busy machine (confidence 'low', Chrome 145+) says
            // more about the machine than the site.
            if (observed.soft || navigationConfidence() === 'low') return;

            const vitals = readStore(LEARN_VITALS_KEY) || {};
            const samples = Array.isArray(vitals.lcp) ? vitals.lcp.filter(Number.isFinite) : [];
            // A prerendered page's clock starts at prerender, not arrival.
            samples.push(Math.round(Math.max(0, observed.startTime - navigationActivationStart())));
            writeStore(LEARN_VITALS_KEY, { lcp: samples.slice(-LEARN_VITALS_SAMPLES) });
        }

        function settle() {
            // Never persist from a document that is still prerendering: the
            // page has not been seen, so its timer-driven settle would record
            // a visit that never happened. Rescheduled on prerenderingchange.
            if (document.prerendering) return;
            // The LCP API only reports entries for the initial hard
            // navigation. Once a client-side route change has happened, an
            // empty pending is the API staying silent, not evidence the hero
            // is gone — running the no-image decrement then would erode every
            // learned record each time its route is revisited in an SPA.
            if (!pending && softNavigated) return;
            // A page backgrounded during load finalises its LCP on whatever had
            // painted — often the logo. That wrong value is *consistent* across
            // such visits, so the seen>=2 gate would endorse it rather than
            // filter it out, and the script would train itself to preload the
            // logo and shield it from lazying while the real hero stays
            // eligible for fetchpriority=low.
            if (!sawLoad || hiddenBeforeLoad) return;
            // pending.route is authoritative: it names the route that was
            // current when the hero actually painted, independent of handler
            // ordering on a route change.
            persistLcp(pending ? pending.route : currentRoute, pending);
        }

        function scheduleSettle() {
            if (settleTimer) clearTimeout(settleTimer);
            settleTimer = setTimeout(settle, LEARN_SETTLE_MS);
        }

        // A client-side route change ends the old route's observation window.
        // Finalise what we saw for it, then start again for the new one.
        onRouteChange(() => {
            const next = pageKey();
            if (next === currentRoute) return;

            settle();
            softNavigated = true;

            currentRoute = next;
            persistedRoute = null;
            pending = null;
            emittedPreloadFor = null;
            learnedLcpUrl = null;
            routeInteraction = null;
            if (unclaimedSoftNav && unclaimedSoftNav.route === next) {
                adoptSoftNav(next, unclaimedSoftNav.interactionId);
            }
            unclaimedSoftNav = null;

            applyLearnedHints(next);
            scheduleSettle();
        });

        if (sawLoad) scheduleSettle();
        else window.addEventListener('load', () => {
            sawLoad = true;
            scheduleSettle();
        }, { once: true });

        // Kept as a backstop: settle() is idempotent per route, so whichever of
        // these fires first wins and the rest are no-ops.
        window.addEventListener('pagehide', settle);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'hidden') return;
            if (!sawLoad) hiddenBeforeLoad = true;
            settle();
        });

        // Activation of a prerendered document is the moment the user really
        // arrives; the settle clock starts from here. Never fires otherwise.
        document.addEventListener('prerenderingchange', scheduleSettle, { once: true });
    }

    // Snapshot now, not at persist time: entry.element is null once the
    // element leaves the document, which is routine for carousels and SPA
    // route changes, and reading crossOrigin as null then is exactly the
    // CORS-mode mismatch that turns the preload into a second full download.
    // Returns null for a text paint, which displaces any earlier image.
    function snapshotCandidate(entry, route, soft) {
        if (!entry || !entry.url) return null;

        const element = entry.element;
        // Inside <picture>, the browser chose entry.url from a <source>
        // (often AVIF or WebP). The <img>'s own srcset is only the fallback,
        // so replaying it would preload a JPEG the page never uses; preload
        // the exact URL instead.
        const inPicture = Boolean(element && element.parentElement
            && element.parentElement.tagName === 'PICTURE');
        const readAttr = name => (!inPicture && element && element.getAttribute)
            ? element.getAttribute(name)
            : null;
        const sizes = withoutAutoSizes(readAttr('sizes'));
        return {
            url: entry.url,
            startTime: entry.startTime,
            cors: (element && element.crossOrigin) || null,
            srcset: sizes === false ? null : readAttr('srcset'),
            sizes: sizes === false ? null : sizes,
            // Bound to the route that was current when the hero painted.
            // Reading location.pathname at persist time is what used to file
            // an SPA's hero under the wrong page.
            route,
            soft
        };
    }

    function navigationConfidence() {
        try {
            const nav = performance.getEntriesByType('navigation')[0];
            const confidence = nav && nav.confidence;
            return (confidence && typeof confidence.value === 'string') ? confidence.value : null;
        } catch (_) {
            return null;
        }
    }

    function navigationActivationStart() {
        try {
            const nav = performance.getEntriesByType('navigation')[0];
            return (nav && Number(nav.activationStart)) || 0;
        } catch (_) {
            return 0;
        }
    }

    function persistOrigins() {
        let entries;
        try {
            entries = performance.getEntriesByType('resource') || [];
        } catch (_) {
            return;
        }

        const observed = new Map();
        for (const entry of entries) {
            // Only resources needed early are worth a preconnect; a lazily
            // loaded widget's origin is not on the critical path.
            if (!entry || entry.startTime > LEARN_EARLY_RESOURCE_MS) continue;

            const url = toUrl(entry.name);
            if (!url || url.origin === location.origin) continue;
            if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;

            const needsCors = entry.initiatorType === 'css' || FONT_EXTENSION.test(url.pathname);
            const existing = observed.get(url.origin);

            if (existing) {
                existing.cors = existing.cors || needsCors;
                existing.first = Math.min(existing.first, entry.startTime);
            } else {
                observed.set(url.origin, { origin: url.origin, cors: needsCors, first: entry.startTime });
            }
        }

        if (!observed.size) return;

        const store = readStore(LEARN_ORIGINS_KEY) || {};
        const previous = Array.isArray(store.origins) ? store.origins : [];
        const merged = new Map();

        const now = Date.now();
        for (const entry of previous) {
            if (!entry || typeof entry.o !== 'string') continue;
            // Without aging, a CDN that mattered a year ago outranks a
            // currently-critical origin forever and keeps costing a
            // DNS+TCP+TLS handshake on every visit.
            const updatedAt = Number(entry.u) || 0;
            if (updatedAt && now - updatedAt > LEARN_MAX_AGE) continue;

            merged.set(entry.o, {
                o: entry.o,
                c: Boolean(entry.c),
                n: Number(entry.n) || 0,
                t: Number(entry.t) || 0,
                u: updatedAt
            });
        }

        for (const info of observed.values()) {
            const existing = merged.get(info.origin);
            if (existing) {
                existing.n += 1;
                existing.c = existing.c || info.cors;
                existing.t = Math.min(existing.t || info.first, info.first);
                existing.u = now;
            } else {
                merged.set(info.origin, { o: info.origin, c: info.cors, n: 1, t: info.first, u: now });
            }
        }

        // Most consistently used first, ties broken by how early the origin is
        // needed — that is the order a preconnect budget should spend in.
        const ranked = Array.from(merged.values())
            .sort((a, b) => (b.n - a.n) || (a.t - b.t))
            .slice(0, LEARN_ORIGIN_MAX_ENTRIES);

        writeStore(LEARN_ORIGINS_KEY, { origins: ranked, at: Date.now() });
    }

    if (isTopFrame) {
        knownSpa = isKnownSpa();
        // Registered before Parts 6 and 9 hook route changes, so the flag is
        // already set by the time their handlers look at it.
        initSpaDetection();
        initOutcomeMarker();
        applyLearnedHints();
        initLearning();
        runWhenLoadedIdle(() => {
            // Origin sightings from a prerendered document would credit a
            // visit that never happened; count them only after activation.
            if (document.prerendering) {
                document.addEventListener('prerenderingchange', persistOrigins, { once: true });
            } else {
                persistOrigins();
            }
        });
    }

    // =========================================================================
    // Part 9: navigation-transition prediction
    // =========================================================================
    //
    // Parts 2 and 4 speculate from what is on the page: every eligible link, or
    // the one under the pointer. On a link-dense article that is a fair bet. On
    // an app shell with seventeen anchors and client-side routing it has almost
    // nothing to work with — which is the case that motivated this part.
    //
    // The browser already says which page you came from (see
    // navigationSourcePath for how, since no one source covers every site). Two
    // sightings of the same transition is a better prediction than "some link
    // on this page", and costs one prerender instead of dozens of prefetches.
    //
    // Scope limit, deliberate: only same-origin transitions are recorded, keyed
    // by pathname with query strings and fragments dropped before anything is
    // written. Those carry session tokens and search terms, and none of it
    // changes which page you are going to next. The result is in-site
    // prediction with no cross-site browsing graph anywhere in storage.

    const TRANSITION_MAX_SOURCES = 120;
    const TRANSITION_MAX_TARGETS = 4;
    // A wrong prefetch wastes bytes; a wrong prerender runs a whole page. So
    // one real navigation earns a prefetch, and it takes two for a prerender.
    const TRANSITION_PREFETCH_CONFIDENCE = 1;
    const TRANSITION_PRERENDER_CONFIDENCE = 2;
    // Chrome allows 10 immediate prerenders and 50 immediate prefetches per
    // page; these stay far under that, since each prerender is a live page
    // held in memory. On 3g only the strongest guess is prerendered.
    const PREDICTION_MAX_TARGETS = 3;
    const PREDICTION_MAX_PRERENDERS_FAST = 2;
    const PREDICTION_MAX_PRERENDERS_MODERATE = 1;

    let predictedTargets = [];
    let currentPredictionScript = null;

    function recordTransition(fromPath, toPath) {
        const from = String(fromPath || '').slice(0, 200);
        const to = String(toPath || '').slice(0, 200);
        if (!from || !to || from === to) return;

        const store = readStore(LEARN_TRANSITIONS_KEY) || {};
        const now = Date.now();

        const entry = (store[from] && typeof store[from] === 'object') ? store[from] : { t: {}, at: 0 };
        const targets = readTargets(entry, now);

        targets[to] = { n: (targets[to] ? targets[to].n : 0) + 1, at: now };

        // Keep only the strongest few targets per source. A page that leads
        // everywhere predicts nothing, and storing its whole fan-out just
        // spends quota to dilute the ranking. The destination just taken
        // always stays: through 4.1.0 a new one tied at 1 with the incumbents,
        // sorted last and was cut, so once a page had four targets it could
        // never learn another, and the source's refreshed timestamp kept the
        // stale four alive indefinitely.
        const ranked = Object.entries(targets)
            .filter(([path]) => path !== to)
            .sort((a, b) => (b[1].n - a[1].n) || (b[1].at - a[1].at))
            .slice(0, TRANSITION_MAX_TARGETS - 1);
        ranked.push([to, targets[to]]);

        store[from] = { t: Object.fromEntries(ranked), at: now };

        // Age out, then cap by recency. Without this a page visited once a year
        // outranks nothing but still occupies a slot forever.
        const live = Object.entries(store)
            .filter(([, value]) => value && (now - (Number(value.at) || 0)) < LEARN_MAX_AGE)
            .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
            .slice(0, TRANSITION_MAX_SOURCES);

        writeStore(LEARN_TRANSITIONS_KEY, Object.fromEntries(live));
    }

    // Targets are { n, at } since 4.2.0. A 4.1.x bare count inherits the
    // source's timestamp, and each target now ages out on its own.
    function readTargets(entry, now) {
        const raw = (entry && entry.t && typeof entry.t === 'object') ? entry.t : {};
        const targets = {};
        for (const [path, value] of Object.entries(raw)) {
            const n = typeof value === 'number' ? value : Number(value && value.n) || 0;
            const at = typeof value === 'number' ? Number(entry.at) || 0 : Number(value && value.at) || 0;
            if (n > 0 && now - at < LEARN_MAX_AGE) targets[path] = { n, at };
        }
        return targets;
    }

    function predictNext(fromPath) {
        const store = readStore(LEARN_TRANSITIONS_KEY);
        const entry = store && store[String(fromPath || '').slice(0, 200)];
        if (!entry || !entry.t) return [];

        return Object.entries(readTargets(entry, Date.now()))
            .filter(([, target]) => target.n >= TRANSITION_PREFETCH_CONFIDENCE)
            .sort((a, b) => (b[1].n - a[1].n) || (b[1].at - a[1].at))
            .slice(0, PREDICTION_MAX_TARGETS)
            .map(([path, target]) => ({ path, count: target.n }));
    }

    function isSpeculationEligible(url) {
        if (!url) return false;
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        if (url.origin !== location.origin) return false;
        if (url.pathname === location.pathname) return false;
        if (DOWNLOAD_REGEX.test(url.pathname)) return false;
        // Prerender *executes* the target. A destructive GET behind one of
        // these paths would be run, not merely fetched.
        if (isSensitiveHref(url.pathname)) return false;
        return true;
    }

    function speculateOnPrediction() {
        if (!supportsSpeculationRules) return;
        if (getConnectionTier() === TIER_SLOW) return;
        if (knownSpa) {
            // The router will answer the next click in-page; a live
            // prediction from before the site showed that is pure cost.
            if (currentPredictionScript) currentPredictionScript.remove();
            currentPredictionScript = null;
            return;
        }

        const candidates = predictNext(pageKey());
        if (!candidates.length) return;

        const eligible = [];
        for (const candidate of candidates) {
            const url = toUrl(candidate.path, location.origin);
            if (!isSpeculationEligible(url)) continue;
            eligible.push({ path: candidate.path, count: candidate.count, href: url.href });
        }

        if (!eligible.length) return;
        predictedTargets = eligible;

        // Destinations seen twice are prerendered, the strongest two on a fast
        // link and one on 3g, where a background page load is still a good
        // trade for a place the user keeps going. The rest are prefetched.
        const rules = {};
        const prerenderBudget = getConnectionTier() === TIER_FAST
            ? PREDICTION_MAX_PRERENDERS_FAST
            : PREDICTION_MAX_PRERENDERS_MODERATE;
        const prerendered = eligible
            .filter(c => c.count >= TRANSITION_PRERENDER_CONFIDENCE)
            .slice(0, prerenderBudget);
        if (prerendered.length) rules.prerender = [{ urls: prerendered.map(c => c.href), eagerness: 'immediate' }];

        const prefetchHrefs = eligible.filter(c => !prerendered.includes(c)).map(c => c.href);
        if (prefetchHrefs.length) rules.prefetch = [{ urls: prefetchHrefs, eagerness: 'immediate' }];

        try {
            const script = installRules(rules);
            // One prediction is live at a time. Removing a rules script cancels
            // its speculation, which is what we want when a route change makes
            // the previous prediction obsolete — and without this a long
            // single-page session would accumulate one script per navigation.
            if (currentPredictionScript) currentPredictionScript.remove();
            currentPredictionScript = script;
        } catch (_) {}
    }

    // Where this document was navigated from, as a same-origin pathname.
    // Measured in Chrome 156 on a link click, by the site's Referrer-Policy:
    //
    //   policy           document.referrer   activation.from.url
    //   default          /list/page          /list/page
    //   strict-origin    /                   /list/page
    //   origin           /                   null
    //   no-referrer      (empty)             null
    //
    // The '/' is the trap: it is an origin with no path, and read as a path it
    // files every arrival on the site as a transition from the homepage. So
    // the referrer is only trusted when there's no activation entry to ask,
    // as in a new tab. Where Chrome hides the URL on purpose, the click marker
    // still knows: it never leaves this script's own storage, and Part 9 only
    // ever stores a same-origin path.
    function navigationSourcePath(pending) {
        const activation = window.navigation && window.navigation.activation;
        const entry = activation && activation.from;
        const fromUrl = entry && entry.url ? toUrl(entry.url) : null;
        if (fromUrl && fromUrl.origin === location.origin) return fromUrl.pathname;

        if (isFreshPendingNav(pending) && typeof pending.from === 'string') return pending.from;
        if (entry) return null;

        const referrer = document.referrer ? toUrl(document.referrer) : null;
        return referrer && referrer.origin === location.origin ? referrer.pathname : null;
    }

    function initTransitionLearning() {
        let previousRoute = pageKey();

        // A reload or back/forward traversal keeps its source, so recording it
        // unconditionally would count /list → /item once per reload of /item,
        // letting a single real navigation reach the confidence gate by
        // itself. Only a fresh navigation is a choice.
        let navType = 'navigate';
        let navEntry = null;
        try {
            const nav = performance.getEntriesByType('navigation');
            navEntry = (nav && nav[0]) || null;
            if (navEntry && navEntry.type) navType = navEntry.type;
        } catch (_) {}

        if (navType === 'navigate') {
            const pending = readStore(PENDING_NAV_KEY);
            if (pending) deleteStore(PENDING_NAV_KEY);

            const source = navigationSourcePath(pending);
            if (source) {
                recordTransition(source, previousRoute);
                // Same-site link navigations are the ones speculation could
                // have served, so they are the hit-rate denominator. Skipped
                // where speculation is off (an SPA by choice, Save-Data by
                // Chrome), so a "no" doesn't read as a miss. Slow links count:
                // pointerdown still speculates there.
                if (supportsSpeculationRules && !knownSpa && !saveDataOn()) {
                    recordNavigationOutcome(navEntry, pending);
                }
            }
        }

        // A same-document navigation: no request is made, so nothing carries a
        // referrer and the transition would otherwise go unrecorded.
        onRouteChange(() => {
            const next = pageKey();
            if (next === previousRoute) return;

            recordTransition(previousRoute, next);
            previousRoute = next;

            predictedTargets = [];
            speculateOnPrediction();
        });

        runWhenLoadedIdle(speculateOnPrediction);

        // Back from the bfcache: nothing else re-runs, and the prediction that
        // was live here was spent or cancelled when this page was left.
        window.addEventListener('pageshow', event => {
            if (event && event.persisted) speculateOnPrediction();
        });
    }

    if (isTopFrame) {
        // A prerendered document runs this script too. Recording its referrer
        // there would count Part 9's own prerenders as navigations the user
        // made — a feedback loop where a wrong prediction reinforces itself
        // forever. Learn (and predict) only once the user actually arrives.
        if (document.prerendering) {
            document.addEventListener('prerenderingchange', initTransitionLearning, { once: true });
        } else {
            initTransitionLearning();
        }
    }

    // =========================================================================
    // Part 7: lazy hints for media that starts empty
    // =========================================================================
    //
    // loading=lazy only does anything if it lands before the fetch starts, and
    // a userscript is almost always too late. Measured in Chrome 156, against
    // a control run: images and iframes below the fold, parsed from the HTML
    // or inserted by script with their source already set, were all requested
    // exactly as often with the attribute as without it. fetchpriority=low
    // changed no request's priority either, and script-inserted images start
    // at Low anyway. Through 4.2.0 this part set both on all of them, and
    // forced layout at DOMContentLoaded to decide.
    //
    // The one shape it did change: an element inserted empty, whose source
    // arrives in a later task. So those are all it looks at now, and it asks
    // an IntersectionObserver rather than forcing layout.
    //
    // The <video> preload="metadata" hint is gone too: it is Chrome's default.
    // Chrome 148+ can lazy-load <video>, but not from here: added in a frame,
    // the attribute lost the race for a parsed <video>, and winning means
    // setting it in the mutation callback, before layout can say where the
    // element is. Chrome's guide warns against it above the fold and on any
    // element that may never intersect, such as a hidden <video> drawn to a
    // canvas, and it would apply to every site this runs on.

    const BELOW_FOLD_FACTOR = 1.5;

    function hasMediaSource(el) {
        return el.hasAttribute('src') || el.hasAttribute('srcset') || el.hasAttribute('srcdoc');
    }

    function initLazyEmptyMedia() {
        if (typeof IntersectionObserver === 'undefined') return;

        const sighting = new IntersectionObserver(entries => {
            for (const entry of entries) {
                const el = entry.target;
                sighting.unobserve(el);

                const rect = entry.boundingClientRect;
                if (entry.isIntersecting || !entry.rootBounds) continue;
                // No box yet (display:none, detached): leave it alone rather
                // than defer something about to become the hero.
                if (rect.width === 0 && rect.height === 0) continue;
                // Above the viewport also doesn't intersect; only below counts.
                if (rect.top < entry.rootBounds.bottom) continue;
                if (hasMediaSource(el) || el.hasAttribute('loading')) continue;

                el.setAttribute('loading', 'lazy');
            }
        }, { rootMargin: '0px 0px ' + (BELOW_FOLD_FACTOR - 1) * 100 + '% 0px' });

        const watch = el => {
            if (!hasMediaSource(el) && !el.hasAttribute('loading')) sighting.observe(el);
        };

        // The document node, not documentElement, which may not exist yet
        // at document-start (see appendToHead).
        const observer = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (!(node instanceof Element)) continue;

                    try {
                        const tag = node.tagName;
                        if (tag === 'IMG' || tag === 'IFRAME') watch(node);
                        else if (node.firstElementChild) {
                            for (const el of node.querySelectorAll('img, iframe')) watch(el);
                        }
                    } catch (_) {}
                }
            }
        });
        observer.observe(document, { childList: true, subtree: true });
    }

    if (isTopFrame) initLazyEmptyMedia();

    // =========================================================================
    // Part 8: content-visibility (opt-in)
    // =========================================================================
    //
    // Skipping layout and paint for offscreen sections is often a bigger win
    // than any network change on a low-end device, but it interacts badly with
    // sticky positioning, in-page anchors and some virtualised lists — so it
    // stays behind a per-origin toggle rather than defaulting on.

    const CV_MIN_HEIGHT = 300;
    const CV_MAX_ELEMENTS = 60;

    function contentVisibilityEnabled() {
        return rawRead(storeKey(CV_FLAG_KEY)) === '1';
    }

    function initContentVisibility() {
        if (!contentVisibilityEnabled()) return;
        if (typeof CSS === 'undefined' || !CSS.supports || !CSS.supports('content-visibility', 'auto')) return;

        const container = document.querySelector('main, [role="main"], article') || document.body;
        if (!container) return;

        const limit = (window.innerHeight || 0) * BELOW_FOLD_FACTOR;
        const candidates = [];

        // Measure everything first, then write: interleaving would thrash
        // layout once per section.
        for (const child of container.children) {
            if (candidates.length >= CV_MAX_ELEMENTS) break;
            if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE' || child.tagName === 'LINK') continue;

            const rect = child.getBoundingClientRect();
            if (rect.top <= limit || rect.height < CV_MIN_HEIGHT) continue;
            candidates.push([child, rect.height]);
        }

        for (const [child, height] of candidates) {
            // contain-intrinsic-size is what keeps the scrollbar and any
            // in-page anchor offsets stable while the section is skipped.
            child.style.setProperty('content-visibility', 'auto');
            child.style.setProperty('contain-intrinsic-size', 'auto ' + Math.round(height) + 'px');
        }
    }

    if (isTopFrame) runWhenLoadedIdle(initContentVisibility);

    // =========================================================================
    // Menu commands
    // =========================================================================
    //
    // The old commands reported a cache hit rate, which measured the machinery
    // rather than the outcome, and reported zeros in the two situations that
    // matter most: working-but-nothing-learned-yet, and switched-off. Each
    // feature now says which of the three it is.

    function statusReport() {
        const tier = getConnectionTier();
        const tierName = { 1: 'slow', 2: 'moderate', 3: 'fast' }[tier] || 'unknown';
        const route = pageKey();

        const lcpStore = readStore(LEARN_LCP_KEY);
        const originStore = readStore(LEARN_ORIGINS_KEY);
        const vitals = readStore(LEARN_VITALS_KEY);
        const transitions = readStore(LEARN_TRANSITIONS_KEY);
        const record = lcpStore && lcpStore[route];

        const lines = [];
        const feature = (mark, name, detail) => lines.push('  ' + mark + ' ' + name + '\n      ' + detail);

        // Read from the header so the two can't drift apart again (4.0.1
        // shipped reporting itself as 4.0.0).
        let version = '';
        try {
            version = GM_info.script.version || '';
        } catch (_) {}
        lines.push('Quicksilver ' + (version ? version + ' ' : '') + '— ' + location.origin + route);
        lines.push('');
        lines.push('ACTIVE ON THIS PAGE');

        let anchors = 0;
        try {
            anchors = document.querySelectorAll('a[href]').length;
        } catch (_) {}

        if (!supportsSpeculationRules) feature('○', 'Link speculation', 'not supported by this Chrome build');
        else if (saveDataOn()) feature('○', 'Link speculation', SAVE_DATA_OFF_REASON);
        else if (tier === TIER_SLOW) feature('◐', 'Link speculation', 'on pointerdown only — connection is ' + tierName);
        else if (knownSpa) feature('○', 'Link speculation', SPA_OFF_REASON);
        else feature('●', 'Link speculation', anchors + ' eligible links on this page');

        if (learnedLcpUrl) {
            feature('●', 'Learned hero preload', 'preloading this route’s hero image');
        } else if (record) {
            const seen = Number(record.seen) || 0;
            const need = Math.max(0, LEARN_LCP_MIN_SIGHTINGS - seen);
            feature('◐', 'Learned hero preload', need > 0
                ? 'seen ' + seen + '× — ' + need + ' more visit' + (need === 1 ? '' : 's') + ' before it acts'
                : 'record exists but did not match this viewport');
        } else {
            feature('◐', 'Learned hero preload', 'no record for this route yet');
        }

        if (!supportsSpeculationRules) {
            feature('○', 'Next-page prediction', 'not supported by this Chrome build');
        } else if (saveDataOn()) {
            feature('○', 'Next-page prediction', SAVE_DATA_OFF_REASON);
        } else if (tier === TIER_SLOW) {
            feature('○', 'Next-page prediction', 'paused — connection is ' + tierName);
        } else if (knownSpa) {
            feature('○', 'Next-page prediction', SPA_OFF_REASON);
        } else if (predictedTargets.length) {
            const next = predictedTargets[0];
            const how = next.count >= TRANSITION_PRERENDER_CONFIDENCE ? 'prerendering' : 'prefetching';
            feature('●', 'Next-page prediction', how + ' ' + next.path + ' (seen ' + next.count + '×)');
        } else {
            feature('◐', 'Next-page prediction',
                'learns where you go from here — prefetches after ' + TRANSITION_PREFETCH_CONFIDENCE
                + ' visit along the same path, prerenders after ' + TRANSITION_PRERENDER_CONFIDENCE);
        }

        feature(contentVisibilityEnabled() ? '●' : '○', 'Aggressive rendering',
            contentVisibilityEnabled() ? 'skipping layout for offscreen sections' : 'off for this origin');

        if (!activeSite) feature('○', 'Site tweaks', 'none for this site');
        else if (siteTweaksOn) feature('●', 'Site tweaks (' + activeSite.id + ')', activeSite.summary);
        else feature('○', 'Site tweaks (' + activeSite.id + ')', 'off for this origin');

        const samples = (vitals && Array.isArray(vitals.lcp) ? vitals.lcp : []).filter(Number.isFinite);
        let lcpText = 'no samples yet';
        if (samples.length) {
            const sorted = samples.slice().sort((a, b) => a - b);
            lcpText = Math.round(sorted[Math.floor(sorted.length / 2)]) + ' ms (median of ' + sorted.length + ')';
        }

        lines.push('');
        lines.push('LEARNED FOR THIS ORIGIN');
        lines.push('  Pages with a hero record   ' + (lcpStore ? Object.keys(lcpStore).length : 0));
        lines.push('  Critical origins           ' + ((originStore && Array.isArray(originStore.origins))
            ? originStore.origins.length : 0));
        lines.push('  Navigation sources         ' + (transitions ? Object.keys(transitions).length : 0));
        lines.push('  Median LCP                 ' + lcpText);
        lines.push('  Connection                 ' + tierName + ' (' + ((conn && conn.effectiveType) || 'unknown') + ')');

        const siteStats = readStore(STATS_KEY);
        const allStats = hasGmStorage ? readAllStats() : null;
        const siteNav = navCounts(siteStats);
        const allNav = navCounts(allStats);

        lines.push('');
        lines.push('MEASURED OUTCOMES');
        lines.push('  Same-site link clicks, this site');
        lines.push('      ' + describeNav(siteNav));
        if (allStats) {
            lines.push('  Same-site link clicks, all sites');
            lines.push('      ' + describeNav(allNav));
        }
        lines.push('  Hero preload was the real LCP');
        lines.push('      this site: ' + describeHero(siteStats)
            + (allStats ? '   all sites: ' + describeHero(allStats) : ''));

        // Zero hits over a real sample almost never means every guess was
        // wrong: it means Chrome isn't speculating at all.
        const sample = allStats ? allNav : siteNav;
        if (sample.total >= 10 && sample.served === 0) {
            lines.push('');
            lines.push('  Nothing has been served from a speculation in ' + sample.total + ' navigations.');
            lines.push('  Check Chrome Settings → Performance → "Preload pages", Energy Saver');
            lines.push('  and the system\'s data saver, each of which switches preloading off.');
            lines.push('  If those are fine, DevTools → Application → Speculative loads may say');
            lines.push('  "Holdback": Chrome has put this profile in an experiment that holds');
            lines.push('  preloading back. Relaunching Chrome with');
            lines.push('  --disable-features=PreloadingConfig opts out.');
        }

        return lines.join('\n');
    }

    const SPA_OFF_REASON = 'off — this site answers link clicks in-page, so a prefetched page is never used';
    const SAVE_DATA_OFF_REASON = 'off — Chrome blocks speculation under Save-Data';

    function navCounts(stats) {
        const nav = (stats && stats.nav && typeof stats.nav === 'object') ? stats.nav : {};
        const prerender = Number(nav.prerender) || 0;
        const prefetch = Number(nav.prefetch) || 0;
        const miss = Number(nav.miss) || 0;
        return { prerender, prefetch, miss, served: prerender + prefetch, total: prerender + prefetch + miss };
    }

    function describeNav(counts) {
        if (!counts.total) return 'none measured yet';
        return Math.round(counts.served * 100 / counts.total) + '% hit (' + counts.served + ' of ' + counts.total
            + ') — prerendered ' + counts.prerender + ', prefetched ' + counts.prefetch + ', missed ' + counts.miss;
    }

    function describeHero(stats) {
        const hero = (stats && stats.hero && typeof stats.hero === 'object') ? stats.hero : {};
        const hit = Number(hero.hit) || 0;
        const total = hit + (Number(hero.miss) || 0);
        return total ? hit + ' of ' + total : 'none yet';
    }

    if (typeof GM_registerMenuCommand !== 'undefined') {
        GM_registerMenuCommand('Quicksilver: Status', () => {
            alert(statusReport());
        });

        GM_registerMenuCommand('Quicksilver: Forget this site', () => {
            for (const key of ORIGIN_KEYS) deleteStore(key);
            learnedLcpUrl = null;
            emittedPreloadFor = null;
            predictedTargets = [];
            alert('Quicksilver forgot everything learned for ' + location.origin
                + '.\n\nThe aggressive-rendering preference was kept.');
        });

        GM_registerMenuCommand('Quicksilver: Forget navigation history (this site)', () => {
            deleteStore(LEARN_TRANSITIONS_KEY);
            predictedTargets = [];
            alert('Quicksilver forgot every page-to-page transition learned for '
                + location.origin + '.');
        });

        if (activeSite) {
            GM_registerMenuCommand('Quicksilver: Site tweaks on/off (this site)', () => {
                const next = siteTweaksOff() ? '0' : '1';
                rawWrite(storeKey(SITE_OFF_KEY), next);
                alert('Site tweaks (' + activeSite.id + ') ' + (next === '1' ? 'disabled' : 'enabled')
                    + ' for ' + location.origin + '. Reload to apply.\n\n' + activeSite.summary + '.');
            });
        }

        GM_registerMenuCommand('Quicksilver: Toggle aggressive rendering', () => {
            const next = contentVisibilityEnabled() ? '0' : '1';
            rawWrite(storeKey(CV_FLAG_KEY), next);
            alert('Aggressive rendering ' + (next === '1' ? 'enabled' : 'disabled')
                + ' for this origin. Reload to apply.\n\nSkips layout and paint for offscreen '
                + 'sections. Disable if dropdowns or tooltips appear clipped at a section '
                + 'edge, or if sticky headers or in-page anchors misbehave.');
        });
    }

    // =========================================================================
    // Part 11: CrystalClear 2.0 (YouTube, page world)
    // =========================================================================
    //
    // Never called here. Part 10 injects this function's source into
    // YouTube's own world, because that is where ytcfg and the player's
    // methods live. It must stay self-contained: nothing from the closure
    // above crosses over, only the text. The body is CrystalClear 2.0 as
    // shipped (CyrstalClear.js), re-indented.

    /*
     * WORLD: page, at document-start.
     *
     * The AV1 flag goes into YouTube's own ytcfg before the player reads it, and
     * the quality calls live on the player element as properties YouTube's code
     * attached. Neither is visible from an isolated content world, and neither is
     * in time at document-idle.
     *
     * Everything about YouTube's player below was read out of base.js 11a45ffb.
     */
    function crystalClearPageWorld() {
        'use strict';

        /* ==================================================================
         * Configuration
         * ================================================================== */

        // Logs each pick, and the codec and bandwidth in use every few seconds.
        const DEBUG = false;
        const DEBUG_INTERVAL_MS = 5000;

        // Use only the AV1 formats on every video that has some. Other videos play as
        // normal. On a machine with no AV1 hardware decoder this means decoding in
        // software above 1080p, which is what the frame guard below is for.
        const FORCE_AV1 = true;

        // Highest quality this script will ever ask for. This moves bandwidth more
        // than the codec does: within AV1, 4K to 1440p about halves the bitrate and
        // 4K to 1080p cuts it 5-8x. 'highres' means whatever the video offers, 8K
        // included.
        const MAX_QUALITY = 'hd2160';

        // After a level above 1080p is selected, this samples getVideoPlaybackQuality()
        // while the video is visibly playing at that level. If more than
        // FRAME_GUARD_DROP_RATIO of FRAME_GUARD_MIN_FRAMES frames are dropped, it steps
        // down one level. A limit that fails on two page loads is remembered for 30
        // days, keyed to this machine and Chrome version.
        const FRAME_GUARD = true;
        const FRAME_GUARD_DROP_RATIO = 0.1;
        const FRAME_GUARD_MIN_FRAMES = 300;

        // A pin turns off YouTube's adaptive quality, so a link that cannot sustain the
        // pick rebuffers instead of dropping down. Two stalls of at least STALL_MIN_MS
        // within STALL_WINDOW_MS, or one of STALL_LONG_MS, step down one level. The
        // limit lasts STALL_CAP_TTL_MS, since a rate limit comes and goes, and later
        // videos then try higher again. It never steps below STALL_FLOOR_HEIGHT.
        const STALL_GUARD = true;
        const STALL_MIN_MS = 1000;
        const STALL_LONG_MS = 5000;
        const STALL_WINDOW_MS = 60 * 1000;
        const STALL_STRIKES = 2;
        const STALL_CAP_TTL_MS = 30 * 60 * 1000;
        const STALL_FLOOR_HEIGHT = 720;
        // Pinning flushes the buffer, and that refill is the pin's doing, not the link's.
        const STALL_GRACE_MS = 8000;

        /* ==================================================================
         * PART A: document-start, synchronous
         * ================================================================== */

        if (FORCE_AV1) {
            // Without these the player uses AV1 only up to its own threshold, 1080p
            // unless media capabilities raise it, and mixes in VP9 above that, which is
            // where AV1 saves the most. The old localStorage['yt-player-av1-pref']
            // switch is gone. Two flags, because there are two paths:
            //  - html5_force_av1_for_testing uses only the AV1 formats, and only when the
            //    video has some, so a video without them still gets normal selection.
            //    A pre-roll can make the player skip that branch and walk a codec list
            //    with VP9 first instead, and a 4K video then plays in VP9.
            //  - html5_default_av1_threshold above 2160 puts AV1 first on that list.
            //
            // The player reads flags from yt.config_, which the page fills through
            // ytcfg.set(), so these have to be in place before that call lands.
            const AV1_FLAGS = {
                html5_force_av1_for_testing: 'true',
                html5_default_av1_threshold: '8192'
            };
            const PLAYER_CONFIGS_KEY = 'WEB_PLAYER_CONTEXT_CONFIGS';

            const addAv1Flags = (configs) => {
                if (!configs || typeof configs !== 'object') return;
                Object.keys(configs).forEach(id => {
                    const config = configs[id];
                    if (!config || typeof config !== 'object') return;
                    const flags = String(config.serializedExperimentFlags || '').split('&')
                        .filter(pair => pair && !(pair.split('=')[0] in AV1_FLAGS));
                    Object.keys(AV1_FLAGS).forEach(name => flags.push(name + '=' + AV1_FLAGS[name]));
                    config.serializedExperimentFlags = flags.join('&');
                });
            };

            const wrapYtcfgSet = (cfg) => {
                if (!cfg || typeof cfg.set !== 'function') return;
                const nativeSet = cfg.set;
                cfg.set = function (first, second) {
                    try {
                        if (first === PLAYER_CONFIGS_KEY) addAv1Flags(second);
                        else if (first && typeof first === 'object') addAv1Flags(first[PLAYER_CONFIGS_KEY]);
                    } catch (_) {}
                    return nativeSet.apply(this, arguments);
                };
            };

            // document-start usually beats the page's inline `var ytcfg = {...}`, and
            // an accessor catches that assignment. If the page got there first, patch
            // what it already stored as well.
            try {
                if (window.ytcfg) {
                    wrapYtcfgSet(window.ytcfg);
                    if (typeof window.ytcfg.get === 'function') addAv1Flags(window.ytcfg.get(PLAYER_CONFIGS_KEY));
                } else {
                    let currentYtcfg;
                    Object.defineProperty(window, 'ytcfg', {
                        configurable: true,
                        get: () => currentYtcfg,
                        set: (value) => {
                            if (value === currentYtcfg) return;
                            currentYtcfg = value;
                            try { wrapYtcfgSet(value); } catch (_) {}
                        }
                    });
                }
            } catch (_) {}
        }

        const QUALITY_ORDER = [
            'highres',
            'hd2880',
            'hd2160',
            'hd1440',
            'hd1080',
            'hd720',
            'large',
            'medium',
            'small',
            'tiny'
        ];
        const QUALITY_HEIGHTS = {
            highres: 4320, hd2880: 2880, hd2160: 2160, hd1440: 1440, hd1080: 1080,
            hd720: 720, large: 480, medium: 360, small: 240, tiny: 144
        };
        const DAY_MS = 24 * 60 * 60 * 1000;
        const HW_SIGNATURE = (() => {
            try {
                const version = (String(navigator.userAgent).match(/chrome\/(\d+)/i) || [])[1] || '0';
                return String(navigator.hardwareConcurrency || 0) + '.' + version;
            } catch (_) {
                return '0.0';
            }
        })();
        const FRAME_CAP_KEY = 'crystalclear-frame-cap-v1:' + HW_SIGNATURE;
        const FRAME_CAP_TTL_MS = 30 * DAY_MS;
        const STALL_CAP_KEY = 'crystalclear-stall-cap-v1';
        const PLAYER_QUALITY_KEY = 'yt-player-quality';
        // YouTube's own lifetime for this record (31104000 s).
        const PLAYER_QUALITY_TTL_MS = 360 * DAY_MS;

        function heightOf(quality) {
            return QUALITY_HEIGHTS[quality] || 0;
        }

        // The lowest height the frame guard has seen this machine fail to keep up
        // with. Exclusive: that level and everything above it are refused. A saved
        // record only counts once it has failed on two separate page loads; see
        // recordFrameFailure for why one is not enough.
        let frameCapHeight = Infinity;
        try {
            const saved = JSON.parse(localStorage.getItem(FRAME_CAP_KEY) || 'null');
            if (saved && saved.height > 0 && saved.strikes >= 2 && saved.until > Date.now()) {
                frameCapHeight = saved.height;
            }
        } catch (_) {}

        // Read every time rather than once: it expires while a tab stays open, and a
        // link that stalls in one tab is the same link in the others.
        function getStallCapHeight() {
            try {
                const saved = JSON.parse(localStorage.getItem(STALL_CAP_KEY) || 'null');
                if (saved && saved.height > 0 && saved.until > Date.now()) return saved.height;
            } catch (_) {}
            return Infinity;
        }

        function getCeilingHeight() {
            return Math.min(heightOf(MAX_QUALITY) || Infinity, frameCapHeight - 1, getStallCapHeight() - 1);
        }

        // The ceiling as an exact rung of YouTube's ladder. The stored preference is
        // looked up by exact height, so 2159 would silently mean "no ceiling at all".
        function getCeilingQuality() {
            const ceiling = getCeilingHeight();
            return QUALITY_ORDER.find(quality => heightOf(quality) <= ceiling) || 'tiny';
        }

        // YouTube reads this record whenever it creates a player and turns it into the
        // initial constraint "Auto, up to <height>", ignoring it once `creation` is
        // more than 30 days old. Its own writes look like
        //   {"data":"{\"quality\":2160,\"previousQuality\":1080}","expiration":…,"creation":…}
        // `data` is a JSON *string*. The legacy "data":"hd2160" form is still read.
        function persistPlayerQuality(height) {
            try {
                const now = Date.now();
                let previous = 0;
                const raw = localStorage.getItem(PLAYER_QUALITY_KEY);
                if (raw) {
                    const record = JSON.parse(raw);
                    let data = record && record.data;
                    try { data = JSON.parse(data); } catch (_) {}
                    previous = (data && typeof data === 'object') ? Number(data.quality) || 0 : heightOf(data);
                    // Refreshed daily even when unchanged so `creation` never ages out.
                    if (previous === height && now - Number(record.creation) < DAY_MS) return;
                }
                localStorage.setItem(PLAYER_QUALITY_KEY, JSON.stringify({
                    data: JSON.stringify({ quality: height, previousQuality: previous || height }),
                    expiration: now + PLAYER_QUALITY_TTL_MS,
                    creation: now
                }));
            } catch (_) {}
        }

        // Before the first player exists, so it boots under this ceiling instead of
        // whatever was last stored. A one-off 720p pick in another tab would otherwise
        // cap the opening seconds of every new video until the pin below lands.
        persistPlayerQuality(heightOf(getCeilingQuality()));

        /* ==================================================================
         * PART B: quality selection
         * ================================================================== */

        const APPLY_DELAYS_MS = [250, 1000, 2500, 5000];
        const MENU_WAIT_MS = 150;
        const OBSERVER_DEBOUNCE_MS = 250;
        const MAX_ATTEMPTS_PER_VIDEO = 4;
        const PREMIUM_RE = /\b(?:premium|enhanced bitrate)\b/i;
        const FRAME_GUARD_MIN_HEIGHT = 1440;
        const FRAME_GUARD_SAMPLE_MS = 2000;
        // ~3 minutes of sampling. Long enough to outlast a pause or a background tab,
        // short enough that a video left open does not keep a timer alive forever.
        const FRAME_GUARD_MAX_SAMPLES = 90;
        const VIDEO_SELECTORS = [
            '#movie_player video',
            '.html5-video-player video',
            'video'
        ];

        const applyTimers = new Set();

        let currentVideoKey = '';
        let completedVideoKey = '';
        let activeScheduleKey = '';
        let attempts = 0;
        let observer = null;
        let observerTimer = 0;
        let watchedVideo = null;
        let removeVideoListeners = null;
        let menuSelectionRunning = false;
        let frameGuard = null;
        let stallGuard = null;

        function log() {
            if (!DEBUG) return;
            console.debug('[CrystalClear]', ...arguments);
        }

        function wait(ms) {
            return new Promise(resolve => window.setTimeout(resolve, ms));
        }

        function normalizeText(value) {
            return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        }

        // Live streams are linked as /live/<id> and YouTube renders the ordinary
        // watch page there without rewriting the URL.
        function getWatchVideoId() {
            try {
                const url = new URL(location.href);
                const id = url.searchParams.get('v');
                if (id) return id;
                const live = url.pathname.match(/^\/live\/([\w-]{11})(?:[/?#]|$)/);
                return live ? live[1] : '';
            } catch (_) {
                return '';
            }
        }

        function getVideoKey() {
            const id = getWatchVideoId();
            if (id) return id;
            try {
                return new URL(location.href).pathname;
            } catch (_) {
                return location.href;
            }
        }

        // The home feed's hover previews and Shorts are left on Auto: pinning those
        // only spends bandwidth.
        function isWatchPage() {
            return Boolean(getWatchVideoId());
        }

        function getPlayer() {
            return document.getElementById('movie_player')
                || document.querySelector('.html5-video-player');
        }

        function getVideoElement() {
            // Deliberately one querySelector per selector: a grouped selector list
            // returns the first match in *document order*, which on a watch page can
            // be a hover-preview <video> in the sidebar rather than the real player.
            for (const selector of VIDEO_SELECTORS) {
                const video = document.querySelector(selector);
                if (video) return video;
            }
            return null;
        }

        // The quality API is attached to the player element a beat after the element
        // itself exists. Its absence is the one case the settings-menu fallback is
        // for; its presence with nothing to report only means "not loaded yet".
        function hasQualityApi(player) {
            return Boolean(player)
                && typeof player.getAvailableQualityLevels === 'function'
                && (typeof player.setPlaybackQualityRange === 'function'
                    || typeof player.setPlaybackQuality === 'function');
        }

        function getAvailableQualityLevels(player) {
            if (!player || typeof player.getAvailableQualityLevels !== 'function') return [];

            try {
                const levels = player.getAvailableQualityLevels();
                return Array.isArray(levels) ? levels.filter(Boolean) : [];
            } catch (_) {
                return [];
            }
        }

        function getAvailableQualityData(player) {
            if (!player || typeof player.getAvailableQualityData !== 'function') return [];

            try {
                const data = player.getAvailableQualityData();
                return Array.isArray(data) ? data.filter(entry => entry && entry.isPlayable !== false) : [];
            } catch (_) {
                return [];
            }
        }

        // The video the player has actually loaded. On an SPA navigation this lags
        // the URL, and a pin made in that window lands on the outgoing video's data
        // while the new one boots unpinned.
        function getPlayerVideoId(player) {
            try {
                const data = typeof player.getVideoData === 'function' ? player.getVideoData() : null;
                return (data && data.video_id) || '';
            } catch (_) {
                return '';
            }
        }

        // During an ad getAvailableQualityData() lists the ad's formats while
        // getVideoData() already names the video, so a pick made then pins a 4K video
        // at whatever the ad tops out at. The ad ending fires the <video> events that
        // bring selection back.
        function isPresentingMainVideo(player) {
            try {
                return typeof player.getPresentingPlayerType !== 'function' || player.getPresentingPlayerType() === 1;
            } catch (_) {
                return false;
            }
        }

        function isPremiumEntry(entry) {
            return Boolean(entry.paygatedQualityDetails)
                || PREMIUM_RE.test([entry.qualityLabel, entry.label, entry.name].filter(Boolean).join(' '));
        }

        function chooseTargetQuality(levels, qualityData) {
            // Prefer the levels the player reports as playable; fall back to the raw
            // level list when getAvailableQualityData is unavailable.
            const playableLevels = qualityData.map(entry => entry.quality).filter(Boolean);
            const candidates = playableLevels.length ? playableLevels : levels;

            // Filter while picking so the result is the best *allowed* level rather
            // than the best available one. 'auto' and unknown ids have no height and
            // drop out here too.
            const ceiling = getCeilingHeight();
            let bestQuality = null;
            for (const quality of candidates) {
                const height = heightOf(quality);
                if (height && height <= ceiling && height > heightOf(bestQuality)) bestQuality = quality;
            }
            if (!bestQuality) return null;

            // "1080p Premium" and plain "1080p" share the quality id hd1080; only the
            // formatId tells them apart, so it is carried along with the pick. Premium
            // is a higher-bitrate encode and pinning its formatId could leave AV1, so
            // FORCE_AV1 takes the plain entry instead.
            const matchingData = qualityData.filter(entry => entry.quality === bestQuality);
            const preferred = FORCE_AV1
                ? matchingData.find(entry => !isPremiumEntry(entry))
                : matchingData.find(isPremiumEntry);
            const entry = preferred || matchingData[0] || null;

            return {
                quality: bestQuality,
                formatId: (entry && entry.formatId) || ''
            };
        }

        function applyQualityViaApi(player, choice) {
            try {
                if (typeof player.setPlaybackQualityRange === 'function') {
                    // The same call YouTube's own quality menu makes for a pick, and the
                    // player only treats a range as locked when the two ends are equal.
                    if (choice.formatId) {
                        player.setPlaybackQualityRange(choice.quality, choice.quality, choice.formatId);
                    } else {
                        player.setPlaybackQualityRange(choice.quality, choice.quality);
                    }
                    return true;
                }
            } catch (_) {}

            try {
                if (typeof player.setPlaybackQuality === 'function') {
                    player.setPlaybackQuality(choice.quality);
                    return true;
                }
            } catch (_) {}

            return false;
        }

        /* --- Settings-menu fallback, for a player with no quality API ------- */

        function getSettingsButton(player) {
            return player && player.querySelector('.ytp-settings-button');
        }

        function getVisibleMenuItems(player) {
            return Array.from(player.querySelectorAll('.ytp-panel-menu .ytp-menuitem'))
                .filter(item => item.getClientRects().length > 0);
        }

        function closeSettings(player) {
            const button = getSettingsButton(player);
            if (button && button.getAttribute('aria-expanded') === 'true') button.click();
        }

        function parseMenuQuality(item) {
            const text = normalizeText([
                item.textContent,
                item.getAttribute('aria-label')
            ].filter(Boolean).join(' '));
            const resolutionMatch = text.match(/(?:^|\s)(\d{3,4})p(?:\d{2,3})?(?=\s|$)/i);
            if (!resolutionMatch) return null;

            return {
                item,
                resolution: Number(resolutionMatch[1]),
                premium: PREMIUM_RE.test(text),
                selected: item.getAttribute('aria-checked') === 'true'
            };
        }

        function chooseHighestMenuQuality(items) {
            // This path reads heights out of label text, so it shares the ceiling as a
            // height rather than through chooseTargetQuality.
            const ceiling = getCeilingHeight();
            const choices = items.map(parseMenuQuality).filter(Boolean)
                .filter(choice => choice.resolution <= ceiling);
            choices.sort((left, right) => {
                if (right.resolution !== left.resolution) return right.resolution - left.resolution;
                const premiumFirst = Number(right.premium) - Number(left.premium);
                return FORCE_AV1 ? -premiumFirst : premiumFirst;
            });
            return choices[0] || null;
        }

        async function openQualityMenu(player) {
            const settingsButton = getSettingsButton(player);
            if (!settingsButton) return false;

            if (settingsButton.getAttribute('aria-expanded') !== 'true') {
                settingsButton.click();
                await wait(MENU_WAIT_MS);
            }

            // Matched by the "720p" it shows as well as by name, so this works in any
            // interface language.
            const menuItems = getVisibleMenuItems(player);
            const qualityEntry = menuItems.find(item => normalizeText(item.textContent).includes('quality')
                || normalizeText(item.getAttribute('aria-label')).includes('quality'))
                || menuItems.find(item => {
                    const content = item.querySelector('.ytp-menuitem-content');
                    return content && /\b\d{3,4}p\b/i.test(content.textContent || '');
                });
            if (!qualityEntry) return false;

            qualityEntry.click();
            await wait(MENU_WAIT_MS);
            return true;
        }

        async function selectHighestQualityViaMenu(player) {
            if (!await openQualityMenu(player)) {
                closeSettings(player);
                return false;
            }

            const choice = chooseHighestMenuQuality(getVisibleMenuItems(player));
            if (!choice) {
                closeSettings(player);
                return false;
            }

            if (!choice.selected) choice.item.click();
            else closeSettings(player);
            return true;
        }

        async function selectViaMenuFallback(player, expectedVideoKey) {
            // Menu not built yet. Don't burn an attempt while the player initialises.
            if (!getSettingsButton(player)) return;

            menuSelectionRunning = true;
            attempts += 1;
            try {
                if (await selectHighestQualityViaMenu(player) && expectedVideoKey === getVideoKey()) {
                    markCompleted(expectedVideoKey);
                }
            } catch (_) {
                closeSettings(player);
            } finally {
                menuSelectionRunning = false;
            }
        }

        /* --- Selection ------------------------------------------------------ */

        function markCompleted(videoKey) {
            completedVideoKey = videoKey;
            clearApplyTimers();
        }

        // One pin per video. Everything after that is the viewer's: a manual pick
        // has to survive the next pause, resume or rebuffer.
        function selectHighestQuality() {
            if (menuSelectionRunning || attempts >= MAX_ATTEMPTS_PER_VIDEO) return;
            if (!isWatchPage()) return;

            const expectedVideoKey = getVideoKey();
            const player = getPlayer();
            if (!player) return;

            if (!hasQualityApi(player)) {
                selectViaMenuFallback(player, expectedVideoKey);
                return;
            }

            // Formats not loaded yet, the player still holds the previous video, or an
            // ad is on screen: wait for the next scheduled try or player event. None of
            // these spends an attempt or touches the settings menu.
            if (!isPresentingMainVideo(player)) return;
            const playerVideoId = getPlayerVideoId(player);
            if (playerVideoId && playerVideoId !== expectedVideoKey) return;
            const choice = chooseTargetQuality(getAvailableQualityLevels(player), getAvailableQualityData(player));
            if (!choice) return;

            attempts += 1;
            if (!applyQualityViaApi(player, choice)) return;
            log('Pinned', choice);

            // After the pin, not before: the player rewrites this record itself when
            // a pick lands below the top level on offer, and the ceiling, not this
            // video's pick, is what the next video should boot under.
            persistPlayerQuality(heightOf(getCeilingQuality()));
            markCompleted(expectedVideoKey);
            startGuards(expectedVideoKey, choice.quality);
        }

        function clearApplyTimers() {
            applyTimers.forEach(timerId => window.clearTimeout(timerId));
            applyTimers.clear();
            activeScheduleKey = '';
        }

        function scheduleQualitySelection(force) {
            if (!isWatchPage()) return;
            const videoKey = getVideoKey();
            if (completedVideoKey === videoKey || attempts >= MAX_ATTEMPTS_PER_VIDEO) return;
            if (!force && activeScheduleKey === videoKey) return;

            clearApplyTimers();
            activeScheduleKey = videoKey;
            APPLY_DELAYS_MS.forEach(delay => {
                const timerId = window.setTimeout(() => {
                    applyTimers.delete(timerId);
                    selectHighestQuality();
                    // A round spent without a pick must stop claiming the video is
                    // scheduled, or the next player event (an ad ending, a slow stream
                    // finally reaching canplay) is ignored and a load slower than the
                    // last delay never gets its quality set at all.
                    if (!applyTimers.size && activeScheduleKey === videoKey) activeScheduleKey = '';
                }, delay);
                applyTimers.add(timerId);
            });
        }

        /* --- Guards --------------------------------------------------------- */

        function startGuards(videoKey, quality) {
            startFrameGuard(videoKey, quality);
            startStallGuard(videoKey, quality);
        }

        // Asks for the best level the ceiling now allows. Callers lower the ceiling
        // first, so this only ever moves down, and it restarts the guards there.
        function stepDown(player, guard, why) {
            if (!hasQualityApi(player)) return;

            const choice = chooseTargetQuality(getAvailableQualityLevels(player), getAvailableQualityData(player));
            if (!choice || heightOf(choice.quality) >= heightOf(guard.quality)) return;
            try {
                console.info('[CrystalClear] ' + why + ' at ' + guard.quality + '; stepping down to ' + choice.quality + '.');
            } catch (_) {}
            if (!applyQualityViaApi(player, choice)) return;
            persistPlayerQuality(heightOf(getCeilingQuality()));
            startGuards(guard.videoKey, choice.quality);
        }

        // True while the main video is playing at the level this guard pinned, which
        // is also what keeps both guards off a manual pick and off ads.
        function isAtGuardedLevel(player, quality) {
            if (!isPresentingMainVideo(player)) return false;
            try {
                if (typeof player.getPlaybackQuality === 'function' && player.getPlaybackQuality() !== quality) return false;
            } catch (_) {
                return false;
            }
            return true;
        }

        /* --- Frame guard ---------------------------------------------------- */

        function readFrameCounts(video) {
            try {
                const quality = video.getVideoPlaybackQuality();
                return { total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames };
            } catch (_) {
                return null;
            }
        }

        function isInViewport(element) {
            if (typeof element.getBoundingClientRect !== 'function') return true;
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.bottom > 0 && rect.top < (window.innerHeight || Infinity);
        }

        // Only frames rendered while the stream is visibly playing at the guarded
        // level count. Paused, seeking, sped-up, background-tab, scrolled-away, ad
        // and mid-switch intervals all inflate droppedVideoFrames for reasons that
        // have nothing to do with decode speed, so they re-baseline instead of
        // being measured.
        function isMeasurable(player, video, quality) {
            if (!player || !video || typeof video.getVideoPlaybackQuality !== 'function') return false;
            if (video.paused || video.seeking || video.playbackRate > 1) return false;
            if (document.visibilityState === 'hidden') return false;
            if (!isInViewport(video)) return false;
            return isAtGuardedLevel(player, quality);
        }

        function stopFrameGuard() {
            if (!frameGuard) return;
            window.clearTimeout(frameGuard.timer);
            frameGuard = null;
        }

        function startFrameGuard(videoKey, quality) {
            stopFrameGuard();
            if (!FRAME_GUARD || heightOf(quality) < FRAME_GUARD_MIN_HEIGHT) return;
            frameGuard = {
                videoKey,
                quality,
                frames: 0,
                dropped: 0,
                samples: 0,
                baseline: null,
                video: null,
                timer: window.setTimeout(sampleFrameGuard, FRAME_GUARD_SAMPLE_MS)
            };
        }

        function sampleFrameGuard() {
            const guard = frameGuard;
            if (!guard) return;
            guard.timer = 0;
            guard.samples += 1;
            if (guard.videoKey !== getVideoKey() || guard.samples > FRAME_GUARD_MAX_SAMPLES) {
                frameGuard = null;
                return;
            }

            const player = getPlayer();
            const video = getVideoElement();
            const counts = isMeasurable(player, video, guard.quality) ? readFrameCounts(video) : null;
            if (counts && guard.baseline && guard.video === video) {
                const frames = counts.total - guard.baseline.total;
                const dropped = counts.dropped - guard.baseline.dropped;
                // The counters restart when the element loads a new stream; a
                // negative delta is that, not a measurement.
                if (frames > 0 && dropped >= 0 && dropped <= frames) {
                    guard.frames += frames;
                    guard.dropped += dropped;
                }
            }
            guard.baseline = counts;
            guard.video = video;

            if (guard.frames >= FRAME_GUARD_MIN_FRAMES) {
                frameGuard = null;
                if (guard.dropped / guard.frames > FRAME_GUARD_DROP_RATIO) {
                    recordFrameFailure(heightOf(guard.quality));
                    stepDown(player, guard, Math.round(100 * guard.dropped / guard.frames) + '% of frames dropped');
                }
                return;
            }
            guard.timer = window.setTimeout(sampleFrameGuard, FRAME_GUARD_SAMPLE_MS);
        }

        // One bad measurement steps this page down at once, but only a second one,
        // on a later page load, is remembered for the machine: a single stutter while
        // something else hogged the CPU should not cost a month of 1440p.
        function recordFrameFailure(height) {
            frameCapHeight = Math.min(frameCapHeight, height);
            try {
                const saved = JSON.parse(localStorage.getItem(FRAME_CAP_KEY) || 'null');
                const strikes = (saved && saved.height === height && saved.until > Date.now())
                    ? (Number(saved.strikes) || 0) + 1
                    : 1;
                localStorage.setItem(FRAME_CAP_KEY, JSON.stringify({
                    height,
                    strikes,
                    until: Date.now() + FRAME_CAP_TTL_MS
                }));
            } catch (_) {}
        }

        /* --- Stall guard ---------------------------------------------------- */

        function stopStallGuard() {
            if (!stallGuard) return;
            window.clearTimeout(stallGuard.timer);
            stallGuard = null;
        }

        function startStallGuard(videoKey, quality) {
            stopStallGuard();
            if (!STALL_GUARD || heightOf(quality) <= STALL_FLOOR_HEIGHT) return;
            stallGuard = {
                videoKey,
                quality,
                graceUntil: Date.now() + STALL_GRACE_MS,
                stalledAt: 0,
                strikes: [],
                timer: 0
            };
        }

        // Seeks, pauses and background tabs all wait for data for reasons that say
        // nothing about the link.
        function isStallCountable(guard) {
            const player = getPlayer();
            const video = getVideoElement();
            if (!player || !video || guard.videoKey !== getVideoKey()) return false;
            if (video.paused || video.seeking || document.visibilityState === 'hidden') return false;
            return isAtGuardedLevel(player, guard.quality);
        }

        function handleStallStart() {
            const guard = stallGuard;
            if (!guard || guard.stalledAt || !isStallCountable(guard)) return;
            guard.stalledAt = Date.now();
            // A stall that never ends has no `playing` to report it. One that starts
            // inside the grace period only counts for what it runs on past it.
            guard.timer = window.setTimeout(handleLongStall, Math.max(guard.graceUntil - guard.stalledAt, 0) + STALL_LONG_MS);
        }

        function handleLongStall() {
            const guard = stallGuard;
            if (!guard || !guard.stalledAt) return;
            guard.stalledAt = 0;
            guard.timer = 0;
            if (isStallCountable(guard)) stepDownForStalls(guard, 'A long stall');
        }

        function handleStallEnd() {
            const guard = stallGuard;
            if (!guard || !guard.stalledAt) return;
            const stalledAt = guard.stalledAt;
            const now = Date.now();
            guard.stalledAt = 0;
            window.clearTimeout(guard.timer);
            guard.timer = 0;
            if (now - stalledAt < STALL_MIN_MS || stalledAt < guard.graceUntil) return;
            // Asked again at the end: this `playing` may be an ad, a manual pick or the
            // next video starting.
            if (!isStallCountable(guard)) return;

            guard.strikes = guard.strikes.filter(at => now - at < STALL_WINDOW_MS);
            guard.strikes.push(now);
            if (guard.strikes.length >= STALL_STRIKES) stepDownForStalls(guard, 'Repeated stalls');
        }

        function handleStallCancel() {
            const guard = stallGuard;
            if (!guard || !guard.stalledAt) return;
            guard.stalledAt = 0;
            window.clearTimeout(guard.timer);
            guard.timer = 0;
        }

        function stepDownForStalls(guard, why) {
            const height = heightOf(guard.quality);
            try {
                localStorage.setItem(STALL_CAP_KEY, JSON.stringify({
                    height: Math.min(getStallCapHeight(), height),
                    until: Date.now() + STALL_CAP_TTL_MS
                }));
            } catch (_) {}
            stallGuard = null;
            stepDown(getPlayer(), guard, why);
        }

        /* --- Wiring --------------------------------------------------------- */

        function handleVideoChange() {
            const nextVideoKey = getVideoKey();
            const changed = nextVideoKey !== currentVideoKey;
            if (changed) {
                currentVideoKey = nextVideoKey;
                completedVideoKey = '';
                attempts = 0;
                menuSelectionRunning = false;
                attachVideoListeners();
                installObserver();
            }
            scheduleQualitySelection(changed);
        }

        function attachVideoListeners() {
            const video = getVideoElement();
            if (!video || video === watchedVideo) return;

            if (removeVideoListeners) removeVideoListeners();
            watchedVideo = video;

            const handlers = {
                loadedmetadata: handleVideoChange,
                loadeddata: handleVideoChange,
                canplay: handleVideoChange,
                playing: () => {
                    handleVideoChange();
                    handleStallEnd();
                },
                waiting: handleStallStart,
                seeking: handleStallCancel,
                pause: handleStallCancel
            };
            Object.keys(handlers).forEach(name => video.addEventListener(name, handlers[name], { passive: true }));

            removeVideoListeners = () => {
                Object.keys(handlers).forEach(name => video.removeEventListener(name, handlers[name]));
                if (watchedVideo === video) watchedVideo = null;
            };
        }

        function getObservationRoot() {
            return document.querySelector('#player')
                || document.querySelector('ytd-watch-flexy')
                || document.body
                || document.documentElement;
        }

        function installObserver() {
            if (observer) observer.disconnect();

            // Off the watch page there is no #player and no ytd-watch-flexy, so the root
            // falls back to <body> and every card the infinite feed appends fires the
            // callback. Nothing needs observing until a player exists.
            if (!isWatchPage()) {
                observer = null;
                return;
            }

            const root = getObservationRoot();
            if (!root) return;

            // subtree:true is not optional: #movie_player is a grandchild of #player,
            // so a childList-only observer would miss the player remount and the
            // ad -> content <video> swap. YouTube mutates this subtree about once a
            // second by rewriting .ytp-time-current, which adds a Text node, so the
            // nodeType check throws that whole class away before any timer work.
            observer = new MutationObserver(records => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (!node || node.nodeType !== 1) continue;
                        const carriesVideo = node.tagName === 'VIDEO'
                            || (typeof node.querySelector === 'function' && node.querySelector('video'));
                        if (!carriesVideo) continue;
                        window.clearTimeout(observerTimer);
                        observerTimer = window.setTimeout(() => {
                            observerTimer = 0;
                            attachVideoListeners();
                        }, OBSERVER_DEBOUNCE_MS);
                        return;
                    }
                }
            });
            observer.observe(root, { childList: true, subtree: true });
        }

        function logPlaybackStats() {
            try {
                const video = getVideoElement();
                const player = getPlayer();
                if (video && player && typeof player.getStatsForNerds === 'function') {
                    const stats = player.getStatsForNerds();
                    const frames = readFrameCounts(video);
                    log({
                        codecs: stats.codecs,
                        bandwidth: stats.bandwidth_kbps,
                        buffer: stats.buffer_health_seconds,
                        quality: player.getPlaybackQuality(),
                        ceiling: getCeilingQuality(),
                        dropped: frames && frames.dropped,
                        total: frames && frames.total
                    });
                }
            } catch (_) {}
            window.setTimeout(logPlaybackStats, DEBUG_INTERVAL_MS);
        }

        function start() {
            currentVideoKey = getVideoKey();
            attachVideoListeners();
            installObserver();
            scheduleQualitySelection(true);
            if (DEBUG) window.setTimeout(logPlaybackStats, DEBUG_INTERVAL_MS);
        }

        // On document only: these bubble, so also binding window would run every
        // handler twice per navigation.
        ['yt-navigate-finish', 'yt-page-data-updated'].forEach(eventName => {
            document.addEventListener(eventName, handleVideoChange, { passive: true });
        });
        window.addEventListener('popstate', handleVideoChange, { passive: true });

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', start, { once: true });
        } else {
            start();
        }
    }
})();
