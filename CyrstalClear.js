// ==UserScript==
// @name         CrystalClear
// @namespace    https://youtube.com/
// @version      2.1
// @description  Retired: CrystalClear is now part of Quicksilver 5.0 (https://raw.githubusercontent.com/nickleechn/tampermonkey/main/Quicksilver.js). This version does nothing; remove it from Tampermonkey.
// @author       Codex
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @match        https://www.youtube-nocookie.com/*
// @exclude      https://www.youtube.com/live_chat*
// @noframes
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/nickleechn/tampermonkey/main/CyrstalClear.js
// @downloadURL  https://raw.githubusercontent.com/nickleechn/tampermonkey/main/CyrstalClear.js
// ==/UserScript==

// 2.1 — CrystalClear 2.0 now ships inside Quicksilver 5.0.0, which injects it
// into YouTube's page world unchanged and with the same storage keys, so
// learned frame and stall caps carry over. This release exists so copies that
// auto-update stop running the YouTube logic a second time. Quicksilver's menu
// switches it off per site ("Site tweaks on/off").

console.info('CrystalClear is now part of Quicksilver 5.0 — remove this script from Tampermonkey.');
