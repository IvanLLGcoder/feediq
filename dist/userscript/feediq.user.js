// ==UserScript==
// @name FeedIQ
// @namespace https://github.com/IvanLLGcoder/feediq
// @version 0.2.2
// @description An intelligence layer for your YouTube feed — every video graded before you click.
// @author Ivan LLGcoder
// @license MIT
// @homepageURL https://github.com/IvanLLGcoder/feediq
// @supportURL https://github.com/IvanLLGcoder/feediq/issues
// @match https://www.youtube.com/*
// @run-at document-idle
// @inject-into content
// @noframes
// @grant GM.xmlHttpRequest
// @grant GM.getValue
// @grant GM.setValue
// @grant GM.addStyle
// @downloadURL https://raw.githubusercontent.com/IvanLLGcoder/feediq/main/dist/userscript/feediq.user.js
// @updateURL https://raw.githubusercontent.com/IvanLLGcoder/feediq/main/dist/userscript/feediq.meta.js
// ==/UserScript==
(() => {
  // fiq-css:content-styles.css
  var content_styles_default = `/* FeedIQ content styles \u2014 plain stylesheet, injected by the manifest (never
 * imported from JS). Every rule is scoped under a .fiq-* class or an
 * html[data-fiq-*] attribute; no bare YouTube selector is styled outside the
 * opt-in html[data-fiq-hide-shorts] scope.
 *
 * Palette: our surfaces reference --fiq-* tokens which default to YouTube's
 * --yt-spec-* design tokens (native light/dark) and fall back to literal
 * colors if YouTube ever renames or drops them. data-fiq-theme is set from
 * JS; [dark] is matched too so the right theme applies before our JS runs.
 */

html[data-fiq-active] {
  --fiq-surface: var(--yt-spec-menu-background, #fff);
  --fiq-text: var(--yt-spec-text-primary, #0f0f0f);
  --fiq-text-2: var(--yt-spec-text-secondary, #606060);
  --fiq-border: rgba(0, 0, 0, .1);
  --fiq-layer: var(--yt-spec-badge-chip-background, rgba(0, 0, 0, .05));
  --fiq-layer-hover: var(--yt-spec-10-percent-layer, rgba(0, 0, 0, .1));
  --fiq-cta: var(--yt-spec-call-to-action, #065fd4);
  --fiq-base: var(--yt-spec-base-background, #fff);
  --fiq-err: #d93025;
  --fiq-shadow: 0 4px 18px rgba(0, 0, 0, .2);
  --fiq-green: #148a3a;
  --fiq-amber: #ca8a12;
  --fiq-red: #be2020;
  --fiq-orange: #e8710a;
  --fiq-gray: #5f6368;
}

html[data-fiq-active][dark],
html[data-fiq-active][data-fiq-theme="dark"] {
  --fiq-surface: var(--yt-spec-menu-background, #282828);
  --fiq-text: var(--yt-spec-text-primary, #f1f1f1);
  --fiq-text-2: var(--yt-spec-text-secondary, #aaa);
  --fiq-border: rgba(255, 255, 255, .2);
  --fiq-layer: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, .1));
  --fiq-layer-hover: var(--yt-spec-10-percent-layer, rgba(255, 255, 255, .2));
  --fiq-cta: var(--yt-spec-call-to-action, #3ea6ff);
  --fiq-base: var(--yt-spec-base-background, #0f0f0f);
  --fiq-err: #ff8080;
  --fiq-shadow: 0 4px 18px rgba(0, 0, 0, .6);
}

/* ---------- tile chips ---------- */

.fiq-wrap {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 100;
  display: flex;
  gap: 4px;
  align-items: center;
}

.fiq-chip {
  min-width: 22px;
  height: 22px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 12px/1 -apple-system, "Roboto", "Arial", sans-serif;
  color: #fff;
  background: rgba(0, 0, 0, .75);
  cursor: pointer;
  padding: 0 7px;
  user-select: none;
}

.fiq-stick {
  height: 22px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  font: 600 11px/1 -apple-system, "Roboto", "Arial", sans-serif;
  color: #fff;
  background: rgba(0, 0, 0, .55);
  padding: 0 7px;
  user-select: none;
  white-space: nowrap;
}

.fiq-chip[data-fiq-state="idle"] { background: rgba(0, 0, 0, .5); }
.fiq-chip[data-fiq-state="pending"] { background: rgba(0, 0, 0, .6); }
.fiq-chip[data-fiq-state="low"] { background: rgba(190, 32, 32, .92); }
.fiq-chip[data-fiq-state="mid"] { background: rgba(202, 138, 18, .92); }
.fiq-chip[data-fiq-state="high"] { background: rgba(20, 138, 58, .92); }
/* A low score the model could not support: neutral, not an accusation. */
.fiq-chip[data-fiq-state="unsure"] {
  background: rgba(95, 95, 95, .85);
  border: 1px dashed rgba(255, 255, 255, .55);
}
.fiq-chip[data-fiq-state="nocap"],
.fiq-chip[data-fiq-state="error"] { background: rgba(95, 95, 95, .85); }
.fiq-chip[data-fiq-user="1"] { outline: 2px solid #fff; }

.fiq-spin {
  display: inline-block;
  animation: fiq-rot 1s linear infinite;
}

@keyframes fiq-rot { to { transform: rotate(360deg); } }

/* ---------- tooltip ---------- */

.fiq-tip {
  position: fixed;
  z-index: 99999;
  max-width: 340px;
  background: var(--fiq-surface, #fff);
  color: var(--fiq-text, #0f0f0f);
  border: 1px solid var(--fiq-border, rgba(0, 0, 0, .1));
  border-radius: 8px;
  padding: 10px 12px;
  font: 12px/1.45 -apple-system, "Roboto", "Arial", sans-serif;
  box-shadow: var(--fiq-shadow, 0 4px 18px rgba(0, 0, 0, .2));
  pointer-events: none;
}

.fiq-tip b { color: var(--fiq-text, #0f0f0f); }

/* ---------- rating rows / popover ---------- */

.fiq-rate {
  position: fixed;
  z-index: 99999;
  max-width: 360px;
  background: var(--fiq-surface, #fff);
  color: var(--fiq-text, #0f0f0f);
  border: 1px solid var(--fiq-border, rgba(0, 0, 0, .1));
  border-radius: 8px;
  padding: 10px 12px;
  font: 12px/1.45 -apple-system, "Roboto", "Arial", sans-serif;
  box-shadow: var(--fiq-shadow, 0 4px 18px rgba(0, 0, 0, .2));
}

.fiq-rate b {
  color: var(--fiq-text, #0f0f0f);
  display: block;
  margin-right: 16px;
}

.fiq-rate-close {
  position: absolute;
  top: 6px;
  right: 9px;
  cursor: pointer;
  color: var(--fiq-text-2, #606060);
  font-size: 14px;
  line-height: 1;
}

.fiq-rate-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
}

.fiq-rate-row button {
  min-width: 22px;
  height: 22px;
  border-radius: 4px;
  border: 1px solid var(--fiq-border, rgba(0, 0, 0, .1));
  background: var(--fiq-layer, rgba(0, 0, 0, .05));
  color: var(--fiq-text, #0f0f0f);
  font: 600 11px/1 -apple-system, "Roboto", "Arial", sans-serif;
  cursor: pointer;
  padding: 0;
}

.fiq-rate-row button:hover { background: var(--fiq-layer-hover, rgba(0, 0, 0, .1)); }
.fiq-rate-row button.fiq-cur { background: rgba(20, 138, 58, .92); border-color: transparent; color: #fff; }

.fiq-axis {
  flex: none;
  width: 52px;
  align-self: center;
  opacity: .8;
  font: 600 11px/1 -apple-system, "Roboto", "Arial", sans-serif;
}

.fiq-err {
  color: var(--fiq-err, #d93025);
  margin-top: 6px;
}

.fiq-saved {
  color: #1e8e3e;
  align-self: center;
  font-size: 12px;
}

/* ---------- watch panel (replaces the description) ---------- */

.fiq-panel {
  margin: 4px 0 12px;
  font-family: "Roboto", "Arial", sans-serif;
  color: var(--fiq-text, #0f0f0f);
}

.fiq-panel b { font-size: 1.4rem; font-weight: 500; }

.fiq-panel p {
  margin: 6px 0 10px;
  font-size: 1.4rem;
  line-height: 2rem;
}

.fiq-scores {
  color: var(--fiq-text-2, #606060);
  margin-left: 8px;
  font-size: 1.2rem;
}

.fiq-toggle {
  cursor: pointer;
  color: var(--fiq-cta, #065fd4);
  margin-top: 10px;
  display: inline-block;
  user-select: none;
  font-size: 1.2rem;
  font-weight: 500;
}

.fiq-btn {
  border: none;
  background: var(--fiq-layer, rgba(0, 0, 0, .05));
  color: var(--fiq-text, #0f0f0f);
  border-radius: 18px;
  height: 32px;
  padding: 0 14px;
  font: 500 1.3rem/1 "Roboto", "Arial", sans-serif;
  cursor: pointer;
  margin: 6px 8px 0 0;
  vertical-align: middle;
}

.fiq-btn:hover { background: var(--fiq-layer-hover, rgba(0, 0, 0, .1)); }
.fiq-btn[disabled] { opacity: .6; cursor: default; }

.fiq-comment {
  flex: 1 1 100%;
  width: 100%;
  min-height: 34px;
  border-radius: 8px;
  border: 1px solid var(--fiq-layer-hover, rgba(0, 0, 0, .1));
  background: transparent;
  color: var(--fiq-text, #0f0f0f);
  font: 1.2rem/1.6 "Roboto", "Arial", sans-serif;
  padding: 6px 10px;
  outline: none;
  resize: vertical;
  box-sizing: border-box;
  margin-top: 6px;
}

.fiq-comment::placeholder { color: var(--fiq-text-2, #606060); }

/* panel-scoped rating rows: YouTube chip buttons (the popover keeps its own look) */
.fiq-panel .fiq-rate-row { gap: 6px; margin-top: 6px; }

.fiq-panel .fiq-rate-row button {
  min-width: 28px;
  height: 28px;
  border-radius: 8px;
  border: none;
  background: var(--fiq-layer, rgba(0, 0, 0, .05));
  color: var(--fiq-text, #0f0f0f);
  font: 500 1.2rem/1 "Roboto", "Arial", sans-serif;
  cursor: pointer;
  padding: 0 8px;
}

.fiq-panel .fiq-rate-row button:hover { background: var(--fiq-layer-hover, rgba(0, 0, 0, .1)); }

.fiq-panel .fiq-rate-row button.fiq-cur {
  background: var(--fiq-text, #0f0f0f);
  color: var(--fiq-base, #fff);
}

.fiq-panel .fiq-axis {
  width: 56px;
  color: var(--fiq-text-2, #606060);
  font: 500 1.2rem/1 "Roboto", "Arial", sans-serif;
}

.fiq-panel .fiq-err { color: #d93025; font-size: 1.2rem; }

/* ---------- fact-check ---------- */

.fiq-trust {
  display: inline-block;
  border-radius: 12px;
  padding: 4px 10px;
  margin: 6px 6px 4px 0;
  color: #fff;
  font: 500 1.2rem/1 "Roboto", "Arial", sans-serif;
  vertical-align: 1px;
}

.fiq-trust[data-fiq-band="high"] { background: #1e8e3e; }
.fiq-trust[data-fiq-band="mid"] { background: #c78a00; }
.fiq-trust[data-fiq-band="low"] { background: #d93025; }

.fiq-pill {
  display: inline-block;
  color: #fff;
  border-radius: 10px;
  padding: 3px 9px;
  margin-right: 8px;
  font: 500 1.1rem/1.4 "Roboto", "Arial", sans-serif;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  background: var(--fiq-gray, #5f6368);
}

/* assessment enum -> color; never a model-supplied color name */
.fiq-pill[data-fiq-assessment="false"] { background: var(--fiq-red, #d93025); }
.fiq-pill[data-fiq-assessment="misleading"] { background: var(--fiq-orange, #e8710a); }
.fiq-pill[data-fiq-assessment="questionable"] { background: var(--fiq-amber, #ca8a12); }
.fiq-pill[data-fiq-assessment="unverified"] { background: var(--fiq-gray, #5f6368); }

.fiq-pill-row {
  margin-top: 8px;
  font-size: 1.3rem;
  line-height: 1.9rem;
}

.fiq-pill-detail {
  margin: 4px 0 6px 16px;
  color: var(--fiq-text-2, #606060);
  font-size: 1.3rem;
  line-height: 1.9rem;
}

.fiq-fc-ok {
  color: var(--fiq-text-2, #606060);
  margin-top: 6px;
  font-size: 1.3rem;
}

/* ---------- toast ---------- */

.fiq-toast {
  position: fixed;
  z-index: 1000001;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  max-width: 520px;
  box-sizing: border-box;
  padding: 11px 16px;
  border-radius: 11px;
  border: 1px solid rgba(127, 127, 127, .32);
  background: #202327;
  color: #f2f2f2;
  box-shadow: 0 6px 22px rgba(0, 0, 0, .34);
  font: 1.3rem/1.35 "Roboto", "Arial", sans-serif;
}

/* ---------- bridge offline ---------- */

.fiq-offline-notice {
  position: fixed;
  z-index: 1000000;
  left: 50%;
  top: 16px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(560px, calc(100vw - 32px));
  box-sizing: border-box;
  padding: 10px 14px;
  border: 1px solid var(--fiq-border, rgba(0, 0, 0, .16));
  border-radius: 12px;
  background: var(--fiq-surface, #fff);
  color: var(--fiq-text, #0f0f0f);
  box-shadow: var(--fiq-shadow, 0 4px 18px rgba(0, 0, 0, .2));
  font: 1.3rem/1.4 "Roboto", "Arial", sans-serif;
}

.fiq-offline-notice .fiq-btn {
  flex: none;
  margin: 0;
}

/* ---------- Shorts / live hiding (opt-in via prefs) ---------- */

html[data-fiq-hide-shorts] ytd-rich-item-renderer:has(a[href^="/shorts/"]),
html[data-fiq-hide-shorts] ytd-rich-section-renderer:has([is-shorts]),
html[data-fiq-hide-shorts] ytd-rich-section-renderer:has(a[href^="/shorts/"]),
html[data-fiq-hide-shorts] ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model),
html[data-fiq-hide-shorts] ytd-reel-shelf-renderer,
html[data-fiq-hide-shorts] ytd-rich-item-renderer:has(ytd-thumbnail-overlay-time-status-renderer[overlay-style="LIVE"]),
html[data-fiq-hide-shorts] ytd-rich-item-renderer:has([class*="thumbnail-live"]),
html[data-fiq-hide-shorts] .fiq-hidden {
  display: none !important;
}
`;

  // extension/src/userscript/settings.css
  var settings_default = '.fiq-userscript-host { position: fixed; z-index: 2147483646; right: 18px; bottom: 18px; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }\n.fiq-userscript-gear { position: relative; width: 42px; height: 42px; border: 1px solid var(--fiq-border, rgba(0,0,0,.18)); border-radius: 50%; background: var(--fiq-surface, #fff); color: var(--fiq-text, #111); box-shadow: var(--fiq-shadow, 0 3px 14px rgba(0,0,0,.25)); cursor: pointer; font-size: 20px; }\n.fiq-userscript-badge { position: absolute; right: -2px; top: -2px; width: 11px; height: 11px; border: 2px solid var(--fiq-surface, #fff); border-radius: 50%; background: var(--fiq-err, #d93025); }\n.fiq-userscript-overlay { position: fixed; z-index: 2147483647; inset: 0; display: grid; place-items: center; padding: 24px; background: rgba(0,0,0,.58); }\n.fiq-userscript-overlay[hidden] { display: none; }\n.fiq-userscript-dialog { width: min(680px, 100%); max-height: min(860px, calc(100vh - 48px)); overflow: auto; border: 1px solid var(--fiq-border, rgba(0,0,0,.2)); border-radius: 14px; background: var(--fiq-surface, #fff); color: var(--fiq-text, #111); box-shadow: 0 18px 55px rgba(0,0,0,.4); }\n.fiq-userscript-dialog-head { position: sticky; z-index: 2; top: 0; display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--fiq-border, rgba(0,0,0,.15)); background: var(--fiq-surface, #fff); }\n.fiq-userscript-dialog-title { margin: 0; font-size: 18px; }\n.fiq-userscript-close { border: 0; border-radius: 50%; width: 34px; height: 34px; background: transparent; color: inherit; cursor: pointer; font-size: 22px; }\n.fiq-userscript-dialog-body { padding: 0 16px 18px; }\n.fiq-userscript-message { position: fixed; z-index: 2147483647; right: 18px; bottom: 18px; max-width: 420px; padding: 12px 14px; border-radius: 9px; background: #7b1b24; color: #fff; box-shadow: 0 4px 18px rgba(0,0,0,.3); font: 14px/1.45 -apple-system, sans-serif; }\n\n.fiq-userscript-dialog .fiq-settings-card { border: 1px solid var(--fiq-border, rgba(0,0,0,.15)); border-radius: 10px; padding: 15px; margin-top: 16px; background: var(--fiq-base, #fff); }\n.fiq-userscript-dialog .fiq-settings-heading { margin: 0; font-size: 15px; }\n.fiq-userscript-dialog .fiq-settings-row { margin-top: 15px; }\n.fiq-userscript-dialog .fiq-settings-label { display: block; margin: 0 0 5px; font-weight: 600; }\n.fiq-userscript-dialog .fiq-settings-sub-label { display: block; margin: 8px 0 3px; color: var(--fiq-text-2, #606060); font-size: 12px; }\n.fiq-userscript-dialog .fiq-settings-hint { margin: 5px 0 0; color: var(--fiq-text-2, #606060); font-size: 12px; }\n.fiq-userscript-dialog .fiq-settings-input { width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid var(--fiq-border, #bbb); border-radius: 7px; background: var(--fiq-layer, #f5f5f5); color: inherit; font: inherit; }\n.fiq-userscript-dialog .fiq-settings-number { width: 130px; }\n.fiq-userscript-dialog .fiq-settings-slider { width: 100%; max-width: 360px; accent-color: var(--fiq-cta, #065fd4); }\n.fiq-userscript-dialog .fiq-settings-check { display: flex; gap: 8px; align-items: center; margin-top: 10px; cursor: pointer; }\n.fiq-userscript-dialog .fiq-settings-inline { display: inline-flex; }\n.fiq-userscript-dialog .fiq-settings-health, .fiq-userscript-dialog .fiq-settings-actions { display: flex; align-items: center; gap: 9px; margin-top: 14px; }\n.fiq-userscript-dialog .fiq-settings-dot { width: 10px; height: 10px; border-radius: 50%; background: #999; }\n.fiq-userscript-dialog .fiq-settings-dot[data-state="ok"] { background: var(--fiq-green, #148a3a); }\n.fiq-userscript-dialog .fiq-settings-dot[data-state="warn"] { background: var(--fiq-amber, #ca8a12); }\n.fiq-userscript-dialog .fiq-settings-dot[data-state="bad"] { background: var(--fiq-red, #be2020); }\n.fiq-userscript-dialog .fiq-settings-health-text { font-weight: 600; }\n.fiq-userscript-dialog .fiq-settings-button { padding: 6px 12px; border: 1px solid var(--fiq-border, #bbb); border-radius: 7px; background: var(--fiq-layer, #f5f5f5); color: inherit; cursor: pointer; font: inherit; }\n.fiq-userscript-dialog .fiq-settings-primary { background: var(--fiq-cta, #065fd4); color: #fff; }\n.fiq-userscript-dialog .fiq-settings-quiet { padding: 4px 9px; font-size: 12px; }\n.fiq-userscript-dialog .fiq-settings-provider { margin-top: 10px; padding: 11px; border: 1px solid var(--fiq-border, #ccc); border-radius: 9px; background: var(--fiq-layer, #f5f5f5); }\n.fiq-userscript-dialog .fiq-settings-provider.fiq-settings-active { border-color: var(--fiq-cta, #065fd4); }\n.fiq-userscript-dialog .fiq-settings-pick { display: flex; gap: 8px; align-items: center; font-weight: 600; }\n.fiq-userscript-dialog .fiq-settings-fields { margin-left: 25px; }\n.fiq-userscript-dialog .fiq-settings-warning, .fiq-userscript-dialog .fiq-settings-error { margin-top: 8px; padding: 8px; border: 1px solid var(--fiq-amber, #ca8a12); border-radius: 7px; color: var(--fiq-amber, #ca8a12); }\n.fiq-userscript-dialog .fiq-settings-error { border-color: var(--fiq-red, #be2020); color: var(--fiq-red, #be2020); }\n.fiq-userscript-dialog .fiq-settings-status { color: var(--fiq-text-2, #606060); font-size: 12px; }\n.fiq-userscript-dialog .fiq-settings-status[data-tone="ok"] { color: var(--fiq-green, #148a3a); }\n.fiq-userscript-dialog .fiq-settings-status[data-tone="bad"] { color: var(--fiq-red, #be2020); }\n.fiq-userscript-dialog .fiq-settings-command { display: flex; gap: 8px; margin-top: 6px; }\n.fiq-userscript-dialog .fiq-settings-command code { flex: 1; overflow: auto; padding: 6px; background: var(--fiq-layer, #eee); }\n.fiq-userscript-dialog .fiq-settings-hidden { display: none; }\n';

  // extension/src/runtime/client-runtime.js
  var installedRuntime = null;
  function installClientRuntime(runtime) {
    if (!runtime || typeof runtime !== "object") {
      throw new TypeError("FeedIQ client runtime must be an object");
    }
    installedRuntime = runtime;
  }
  function getClientRuntime() {
    if (!installedRuntime) {
      throw new Error("FeedIQ client runtime is not installed; call installClientRuntime() first");
    }
    return installedRuntime;
  }
  function bridgeGet(route, opts) {
    return getClientRuntime().bridgeGet(route, opts);
  }
  function bridgePost(route, body, opts) {
    return getClientRuntime().bridgePost(route, body, opts);
  }
  function getPrefs() {
    return getClientRuntime().getPrefs();
  }
  function setPrefs(patch) {
    return getClientRuntime().setPrefs(patch);
  }
  function onPrefsChanged(cb) {
    return getClientRuntime().onPrefsChanged(cb);
  }
  function youtubeRequest(url, init, opts) {
    return getClientRuntime().youtubeRequest(url, init, opts);
  }
  function openSettings() {
    return getClientRuntime().openSettings();
  }
  function copyText(text) {
    return getClientRuntime().copyText(text);
  }
  var capabilities = Object.freeze({
    /** Whether authenticated page-context requests are available. @returns {boolean} */
    get mainWorldFetch() {
      return !!getClientRuntime().capabilities?.mainWorldFetch;
    }
  });

  // extension/src/shared/protocol.js
  var ROUTES = {
    GRADES: "/grades",
    GRADE: "/grade",
    RATE: "/rate",
    INTEREST: "/interest",
    FACTCHECK: "/factcheck",
    TRANSCRIPT: "/transcript",
    SETTINGS: "/settings",
    HEALTH: "/health"
  };
  var ERR = {
    UNREACHABLE: "UNREACHABLE",
    HTTP: "HTTP",
    TIMEOUT: "TIMEOUT",
    INTERRUPTED: "INTERRUPTED"
  };
  var TIMEOUTS = {
    health: 5e3,
    settings: 5e3,
    grades: 1e4,
    transcript: 1e4,
    rate: 1e4,
    interest: 1e4,
    grade: 18e4,
    factcheck: 6e5
  };
  var ROUTE_PATHS = new Set(Object.values(ROUTES));
  function routePath(route) {
    return String(route).split("?")[0];
  }
  function isRoutePath(path) {
    return typeof path === "string" && ROUTE_PATHS.has(path);
  }

  // extension/src/shared/bridge-errors.js
  var BridgeError = class extends Error {
    /**
     * @param {string} message
     * @param {{code?:string, status?:number, body?:unknown}} [info]
     */
    constructor(message, info = {}) {
      super(message);
      this.name = "BridgeError";
      this.code = info.code || ERR.UNREACHABLE;
      if (info.status !== void 0) this.status = info.status;
      if (info.body !== void 0) this.body = info.body;
    }
  };
  function isPermanentBridgeError(err) {
    const e = (
      /** @type {any} */
      err
    );
    if (!e || e.code !== ERR.HTTP) return false;
    const status = Number(e.status);
    if (!Number.isFinite(status)) return true;
    return status >= 400 && status < 500 && status !== 429;
  }
  function bridgeErrorText(err) {
    const e = (
      /** @type {any} */
      err
    );
    const status = Number(e && e.status);
    if (e && e.code === ERR.HTTP && (status === 401 || status === 403)) {
      return "bridge not paired (paste the pairing token in FeedIQ options)";
    }
    return String(e && e.message || "bridge error");
  }

  // extension/src/shared/constants.js
  var DEFAULT_BRIDGE_PORT = 8490;

  // extension/src/shared/pref-model.js
  var DEFAULT_PREFS = {
    enabled: true,
    bridgePort: DEFAULT_BRIDGE_PORT,
    bridgeToken: "",
    threshold: 5,
    goodScore: 6.5,
    autoGradeCount: 12,
    hideShorts: true,
    showWatchPanel: true,
    factcheckEnabled: true
  };
  var PREF_KEYS = Object.freeze(Object.keys(DEFAULT_PREFS));
  function isValidPref(key, value) {
    return Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key) && typeof value === typeof DEFAULT_PREFS[key] && (typeof value !== "number" || Number.isFinite(value));
  }
  function mergePrefs(stored) {
    const prefs2 = { ...DEFAULT_PREFS };
    if (!stored || typeof stored !== "object") return prefs2;
    for (const key of PREF_KEYS) {
      if (isValidPref(key, stored[key])) prefs2[key] = stored[key];
    }
    return prefs2;
  }

  // extension/src/yt/context.js
  function extractJson(txt, marker) {
    const i = txt.indexOf(marker);
    if (i === -1) return null;
    const start2 = txt.indexOf("{", i + marker.length);
    if (start2 === -1) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let k = start2; k < txt.length; k++) {
      const c = txt[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(txt.slice(start2, k + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }
  var MARKER = '"INNERTUBE_CONTEXT":';
  var cachedContext = null;
  function getContext() {
    if (cachedContext) return cachedContext;
    for (const s of document.scripts) {
      const t = s.textContent;
      if (!t || !t.includes(MARKER)) continue;
      const ctx = extractJson(t, MARKER);
      if (ctx && ctx.client) {
        cachedContext = ctx;
        return ctx;
      }
    }
    throw new Error("INNERTUBE_CONTEXT not found in page scripts");
  }
  function invalidateContext() {
    cachedContext = null;
  }

  // extension/src/yt/transcript.js
  var PANEL_ID = "PAmodern_transcript_view";
  var VIDEO_ID_RE = /^[\w-]{11}$/;
  var TranscriptUnavailable = class extends Error {
    /** @param {string} message @param {{cause?:unknown, status?:number, kind?:string}} [info] */
    constructor(message, info = {}) {
      super(message);
      this.name = "TranscriptUnavailable";
      if (info.cause !== void 0) this.cause = info.cause;
      if (info.status !== void 0) this.status = info.status;
      if (info.kind !== void 0) this.kind = info.kind;
    }
  };
  var TranscriptTimeout = class extends TranscriptUnavailable {
    /** @param {number} timeoutMs @param {{cause?:unknown}} [info] */
    constructor(timeoutMs, info = {}) {
      super(`transcript request timed out after ${timeoutMs}ms`, {
        ...info,
        kind: "timeout"
      });
      this.name = "TranscriptTimeout";
      this.code = ERR.TIMEOUT;
      this.timeoutMs = timeoutMs;
    }
  };
  async function sha1hex(str) {
    const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async function authHeaders(variant, origin, cookieText = document.cookie, ts = Math.floor(Date.now() / 1e3)) {
    const cookie = (name) => {
      const prefix = `${name}=`;
      for (const part of String(cookieText || "").split(";")) {
        const trimmed = part.trim();
        if (trimmed.startsWith(prefix)) return trimmed.slice(prefix.length);
      }
      return null;
    };
    const threeP = cookie("__Secure-3PAPISID");
    const primary = cookie("SAPISID") || threeP;
    if (!primary) return {};
    const primaryHex = await sha1hex(`${ts} ${primary} ${origin}`);
    let auth = `SAPISIDHASH ${ts}_${primaryHex}${variant === "dual" ? "_u" : ""}`;
    if (variant === "dual" && threeP) {
      const threePHex = await sha1hex(`${ts} ${threeP} ${origin}`);
      auth += ` SAPISID3PHASH ${ts}_${threePHex}_u`;
    }
    return { Authorization: auth, "X-Goog-AuthUser": "0" };
  }
  var authVariant = (
    /** @type {'single'|'dual'} */
    "single"
  );
  function paramsFor(videoId) {
    if (!VIDEO_ID_RE.test(videoId)) {
      throw new TranscriptUnavailable(`bad video id: ${videoId}`, { kind: "invalid" });
    }
    const bytes = "\xAA	\n\v" + videoId + "";
    return btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function tsToSec(s) {
    return String(s || "0").split(":").reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
  }
  function parsePanel(json) {
    const segments = [];
    const walk = (o) => {
      if (!o || typeof o !== "object") return;
      if (Array.isArray(o)) {
        o.forEach(walk);
        return;
      }
      for (const [k, v] of Object.entries(o)) {
        if (k === "transcriptSegmentViewModel" && v && typeof v === "object") {
          const text = String(v.simpleText || "").replace(/\s+/g, " ").trim();
          if (text) segments.push({ t: tsToSec(v.timestamp), text });
        } else if (k === "transcriptSegmentRenderer" && v && typeof v === "object") {
          const text = ((v.snippet || {}).runs || []).map((r) => r && r.text).join(" ").replace(/\s+/g, " ").trim();
          if (text) segments.push({ t: Math.round(Number(v.startMs) / 1e3) || 0, text });
        } else walk(v);
      }
    };
    walk(json);
    segments.sort((a, b) => a.t - b.t);
    return segments;
  }
  function dedupeSegments(segments) {
    return segments.filter((s, i) => !i || s.text !== segments[i - 1].text);
  }
  var LANG_KEYS = /* @__PURE__ */ new Set(["languageCode", "trackLanguageCode"]);
  var LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
  function findLanguage(json) {
    let found;
    const walk = (o) => {
      if (found || !o || typeof o !== "object") return;
      if (Array.isArray(o)) {
        for (const v of o) {
          walk(v);
          if (found) return;
        }
        return;
      }
      for (const [k, v] of Object.entries(o)) {
        if (LANG_KEYS.has(k) && typeof v === "string" && LANG_RE.test(v)) {
          found = v;
          return;
        }
        walk(v);
        if (found) return;
      }
    };
    walk(json);
    return found;
  }
  function buildRequest(videoId) {
    const origin = location.origin;
    const context = getContext();
    const headers = {
      "Content-Type": "application/json",
      "X-Youtube-Client-Name": "1",
      "X-Youtube-Client-Version": context.client && context.client.clientVersion || "",
      "X-Goog-Visitor-Id": context.client && context.client.visitorData || "",
      "X-Origin": origin
    };
    const body = JSON.stringify({ context, panelId: PANEL_ID, params: paramsFor(videoId) });
    return { url: `${origin}/youtubei/v1/get_panel?prettyPrint=false`, headers, body, origin };
  }
  async function postPanel(req, variant, viaMainWorld) {
    const headers = { ...req.headers, ...await authHeaders(variant, req.origin) };
    try {
      return await youtubeRequest(
        req.url,
        { method: "POST", headers, body: req.body },
        {
          mainWorld: viaMainWorld && capabilities.mainWorldFetch,
          timeoutMs: TIMEOUTS.transcript
        }
      );
    } catch (error) {
      if (error && error.code === ERR.TIMEOUT) {
        throw new TranscriptTimeout(TIMEOUTS.transcript, { cause: error });
      }
      if (error && error.code === "MAIN_WORLD_FETCH") {
        throw new TranscriptUnavailable(String(error.message || error), {
          cause: error,
          kind: "transport"
        });
      }
      throw error;
    }
  }
  async function fetchPanel(videoId) {
    let req = buildRequest(videoId);
    let res = await postPanel(req, authVariant, false);
    if (res.status === 401 && authVariant === "single") {
      authVariant = "dual";
      res = await postPanel(req, "dual", false);
    }
    if (res.status === 401 || res.status === 403) {
      invalidateContext();
      if (capabilities.mainWorldFetch) {
        req = buildRequest(videoId);
        res = await postPanel(req, authVariant, true);
      }
    }
    if (!res.ok) {
      const detail = String(res.text || "").replace(/\s+/g, " ").slice(0, 160);
      throw new TranscriptUnavailable(`get_panel HTTP ${res.status}: ${detail}`, {
        status: res.status,
        kind: res.status === 401 || res.status === 403 ? "auth" : res.status >= 500 || res.status === 408 || res.status === 429 ? "transport" : "http"
      });
    }
    try {
      return JSON.parse(res.text);
    } catch (err) {
      throw new TranscriptUnavailable("get_panel returned non-JSON", { cause: err, kind: "malformed" });
    }
  }
  async function fetchTranscript(videoId) {
    if (!VIDEO_ID_RE.test(String(videoId))) {
      throw new TranscriptUnavailable(`bad video id: ${videoId}`, { kind: "invalid" });
    }
    let json;
    try {
      json = await fetchPanel(videoId);
    } catch (err) {
      if (err instanceof TranscriptUnavailable) throw err;
      const message = String(err && err.message || err);
      throw new TranscriptUnavailable(`transcript fetch failed: ${message}`, {
        cause: err,
        kind: /INNERTUBE_CONTEXT/i.test(message) ? "context" : "transport"
      });
    }
    const segments = dedupeSegments(parsePanel(json));
    if (!segments.length) {
      throw new TranscriptUnavailable("no transcript segments in get_panel response", {
        kind: "unavailable"
      });
    }
    const out = { segments, text: segments.map((s) => s.text).join(" ") };
    const lang = findLanguage(json);
    if (lang) out.lang = lang;
    return out;
  }
  function createTranscriptQueue(load = fetchTranscript) {
    let tail = Promise.resolve();
    return (videoId) => {
      const run = tail.then(() => load(videoId));
      tail = run.then(() => {
      }, () => {
      });
      return run;
    };
  }

  // extension/src/content/chips.js
  var TILE_SELECTOR = "ytd-rich-item-renderer, yt-lockup-view-model, ytd-compact-video-renderer";
  var WATCH_HREF_RE = /[?&]v=([\w-]{11})/;
  var LIVE_BADGE_RE = /^(LIVE|EN DIRECT|EN VIVO|DIRECTO|AO VIVO|IN DIRETTA|LIVE-STREAM|ПРЯМОЙ ЭФИР|生放送|直播)$/i;
  var AXES = [
    { key: "insight", label: "insight" },
    { key: "depth", label: "depth" },
    { key: "craft", label: "craft" },
    { key: "novelty", label: "novelty" }
  ];
  var CAPS = {
    glance: 80,
    tldr: 600,
    summary: 300,
    label: 40,
    short: 200,
    detail: 2e3,
    title: 500,
    channel: 300
  };
  var UNSAFE_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
  function cleanText(value, cap = 0) {
    if (value == null) return "";
    let out = String(value).replace(UNSAFE_CHARS_RE, "");
    out = out.replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
    if (cap > 0 && out.length > cap) out = out.slice(0, cap);
    return out;
  }
  function videoIdFromHref(href) {
    const m = WATCH_HREF_RE.exec(String(href || ""));
    return m ? m[1] : null;
  }
  function isLiveTile(tile) {
    if (!tile) return false;
    if (tile.querySelector('[overlay-style="LIVE"]')) return true;
    const badges = tile.querySelectorAll(
      '[class*="badge"], ytd-thumbnail-overlay-time-status-renderer'
    );
    for (const b of badges) {
      if (LIVE_BADGE_RE.test((b.textContent || "").trim())) return true;
    }
    return false;
  }
  function tileVideoId(tile) {
    if (!tile) return null;
    const a = tile.querySelector('a[href*="/watch?v="]');
    return a ? videoIdFromHref(a.getAttribute("href")) : null;
  }
  function liveChipId(chip) {
    if (!chip || !chip.isConnected) return null;
    const tile = chip.closest(TILE_SELECTOR);
    if (!tile) return null;
    if (tile.querySelector('a[href*="/shorts/"]') || isLiveTile(tile)) return null;
    const id = tileVideoId(tile);
    return id && id === chip.dataset.fiqId ? id : null;
  }
  function hasLiveConsumer(id, { chipsById: chipsById2, watchId } = {}) {
    if (!id) return false;
    if (watchId && watchId === id) return true;
    const set = chipsById2 && chipsById2.get(id);
    if (!set) return false;
    for (const chip of set) {
      if (liveChipId(chip) === id) return true;
    }
    return false;
  }
  function bandFor(iq, { threshold = 5, goodScore = 6.5 } = {}) {
    const n = Number(iq);
    if (!Number.isFinite(n) || n < threshold) return "low";
    return n >= goodScore ? "high" : "mid";
  }
  var CONFIDENCE_FLOOR = 0.6;
  function gradeConfidence(grade) {
    const raw = grade == null ? null : grade.confidence;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 0.5;
    return Math.min(1, Math.max(0, raw));
  }
  function round1(x) {
    return Math.round(x * 10) / 10;
  }
  function modelComposite(grade) {
    if (!grade) return null;
    const iq = Number(grade.iq);
    if (Number.isFinite(iq)) return iq;
    const vals = AXES.map((ax) => Number(grade[ax.key]));
    if (vals.some((v) => !Number.isFinite(v))) return null;
    return round1(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  function hasUserScores(userScores) {
    return !!userScores && AXES.some((ax) => userScores[ax.key] != null);
  }
  function hasCompleteUserScores(userScores) {
    return !!userScores && AXES.every((ax) => userScores[ax.key] != null);
  }
  function overlayComposite(grade, userScores) {
    if (!grade) return null;
    const us = userScores || {};
    const vals = AXES.map((ax) => Number(us[ax.key] != null ? us[ax.key] : grade[ax.key]));
    if (vals.some((v) => !Number.isFinite(v))) return modelComposite(grade);
    return round1(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  function clampScore(value) {
    if (typeof value !== "number" && typeof value !== "string") return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.min(10, Math.max(1, Math.round(n)));
  }
  function normalizeGrade(grade) {
    if (!grade || typeof grade !== "object") return null;
    const out = { ...grade };
    for (const ax of AXES) out[ax.key] = clampScore(grade[ax.key]);
    const iq = Number(grade.iq);
    out.iq = Number.isFinite(iq) ? round1(Math.min(10, Math.max(1, iq))) : modelComposite(out);
    out.glance = cleanText(grade.glance, CAPS.glance);
    out.tldr = cleanText(grade.tldr, CAPS.tldr);
    out.title = cleanText(grade.title, CAPS.title);
    out.channel = cleanText(grade.channel, CAPS.channel);
    out.listenable = !!grade.listenable && grade.listenable !== "false";
    out.userScores = grade.userScores && typeof grade.userScores === "object" ? grade.userScores : null;
    return out;
  }
  function chipView(rec, prefs2) {
    const base = { state: "idle", text: "\xB7", spin: false, user: false, stick: "" };
    if (!rec) return base;
    switch (rec.status) {
      case "idle":
        return { ...base, text: "\u2728" };
      case "probing":
      case "queued":
      case "fetching":
      case "grading":
        return { ...base, state: "pending", text: "", spin: true };
      case "nocap":
        return { ...base, state: "nocap", text: "\u2205" };
      case "error":
        return { ...base, state: "error", text: "!" };
      case "done": {
        const grade = rec.grade;
        const user = hasUserScores(rec.userScores);
        const fullyRated = hasCompleteUserScores(rec.userScores);
        const iq = user ? overlayComposite(grade, rec.userScores) : modelComposite(grade);
        if (iq == null) return { ...base, state: "error", text: "!" };
        const band = bandFor(iq, prefs2);
        if (band === "low") {
          if (fullyRated || gradeConfidence(grade) >= CONFIDENCE_FLOOR) {
            return { ...base, state: "low", text: "\u2717", user };
          }
          return { ...base, state: "unsure", text: String(Math.round(iq)), user };
        }
        return {
          ...base,
          state: band,
          text: String(Math.round(iq)),
          user,
          stick: grade && grade.listenable ? "\u{1F50A}" : ""
        };
      }
      default:
        return base;
    }
  }
  var HOST_POSITION_ATTR = "data-fiq-pos";
  function releaseHostPosition(host) {
    if (!host || typeof host.getAttribute !== "function") return false;
    if (host.getAttribute(HOST_POSITION_ATTR) === null) return false;
    host.removeAttribute(HOST_POSITION_ATTR);
    if (host.style) host.style.position = "";
    return true;
  }
  function attachChip(tile, id, handlers) {
    const host = tile.querySelector(
      'ytd-thumbnail, [class*="content-image"], a[href*="/watch"]'
    ) || tile;
    if (getComputedStyle(host).position === "static") {
      host.style.position = "relative";
      host.setAttribute(HOST_POSITION_ATTR, "1");
    }
    const wrap = document.createElement("div");
    wrap.className = "fiq-wrap";
    const chip = document.createElement("div");
    chip.className = "fiq-chip";
    chip.dataset.fiqId = id;
    chip.dataset.fiqState = "idle";
    const stick = document.createElement("div");
    stick.className = "fiq-stick";
    stick.style.display = "none";
    chip.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handlers.onClick(chip);
    });
    wrap.addEventListener("mouseenter", () => handlers.onEnter(chip));
    wrap.addEventListener("mouseleave", () => handlers.onLeave());
    wrap.append(chip, stick);
    host.appendChild(wrap);
    return chip;
  }
  function paintChip(chip, rec, prefs2) {
    const view = chipView(rec, prefs2);
    chip.dataset.fiqState = view.state;
    if (view.user) chip.dataset.fiqUser = "1";
    else delete chip.dataset.fiqUser;
    chip.textContent = "";
    if (view.spin) {
      const sp = document.createElement("span");
      sp.className = "fiq-spin";
      sp.textContent = "\u21BB";
      chip.appendChild(sp);
    } else {
      chip.textContent = view.text;
    }
    const stick = chip.parentElement && chip.parentElement.querySelector(".fiq-stick");
    if (stick) {
      stick.textContent = view.stick;
      stick.style.display = view.stick ? "" : "none";
    }
  }
  function paintChips(id, rec, prefs2, chipsById2) {
    const set = chipsById2.get(id);
    if (!set) return;
    for (const chip of [...set]) {
      if (!chip.isConnected) {
        set.delete(chip);
        continue;
      }
      paintChip(chip, rec, prefs2);
    }
    if (set.size === 0) chipsById2.delete(id);
  }
  function detachChip(tile, chip, id, chipsById2) {
    const set = id ? chipsById2.get(id) : null;
    if (set) {
      set.delete(chip);
      if (set.size === 0) chipsById2.delete(id);
    }
    const wrap = chip.closest(".fiq-wrap") || chip;
    const host = wrap.parentElement;
    wrap.remove();
    releaseHostPosition(host);
    if (tile) delete tile.dataset.fiqSeen;
  }

  // extension/src/content/retention.js
  var MAX_INACTIVE_VIDEO_RECORDS = 300;
  var IN_FLIGHT_STATES = /* @__PURE__ */ new Set(["probing", "queued", "fetching", "grading"]);
  function sweepDisconnectedChips(chipsById2) {
    let removed = 0;
    for (const [id, set] of chipsById2) {
      for (const chip of [...set]) {
        if (chip && chip.isConnected) continue;
        set.delete(chip);
        removed += 1;
      }
      if (set.size === 0) chipsById2.delete(id);
    }
    return removed;
  }
  function inFlight(rec) {
    return IN_FLIGHT_STATES.has(rec && rec.status) || !!(rec && (rec.probePending || rec.probeTimer || rec.gradeTimer || rec.gradeRequest));
  }
  function evictInactiveRecords(videos2, {
    chipsById: chipsById2,
    watchId,
    maxInactive = MAX_INACTIVE_VIDEO_RECORDS
  } = {}) {
    const candidates = [];
    for (const [id, rec] of videos2) {
      if (inFlight(rec) || hasLiveConsumer(id, { chipsById: chipsById2, watchId })) continue;
      candidates.push([id, Number(rec && rec.lastTouched) || 0]);
    }
    candidates.sort((a, b) => a[1] - b[1]);
    const excess = Math.max(0, candidates.length - Math.max(0, maxInactive));
    const evicted = [];
    for (let i = 0; i < excess; i += 1) {
      const id = candidates[i][0];
      videos2.delete(id);
      chipsById2?.delete(id);
      evicted.push(id);
    }
    return evicted;
  }

  // extension/src/content/scanner.js
  var FEED_TILE_SELECTOR = "ytd-rich-item-renderer";
  var SIDEBAR_CONTAINER_SELECTOR = "ytd-watch-next-secondary-results-renderer, #related";
  var SIDEBAR_TILE_SELECTOR = "yt-lockup-view-model, ytd-compact-video-renderer";
  var SCAN_MUTATION_OPTIONS = Object.freeze({
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "title", "aria-label", "overlay-style"]
  });
  function handleScanMutations(records, schedule) {
    let relevant = false;
    for (const record of records || []) {
      if (record && record.type === "childList") {
        relevant = true;
        continue;
      }
      if (!record || record.type !== "attributes") continue;
      const target = record.target;
      const tile = target && typeof target.closest === "function" ? target.closest(TILE_SELECTOR) : null;
      if (!tile) continue;
      if (record.attributeName === "title" && tile.dataset.fiqSeen === tileBinding(tile)) {
        delete tile.dataset.fiqSeen;
      }
      relevant = true;
    }
    if (relevant) schedule();
    return relevant;
  }
  var SHORTS_LINK_SELECTOR = 'a[href*="/shorts/"]';
  var DURATION_SELECTOR = 'ytd-thumbnail-overlay-time-status-renderer, [class*="time-status"], [class*="badge-shape"]';
  var TITLE_SELECTOR = '#video-title, h3, [class*="__title"], a[title]';
  var CHANNEL_SELECTOR = 'ytd-channel-name a, ytd-channel-name yt-formatted-string, yt-content-metadata-view-model a, [class*="metadata-text"]';
  var WATCH_TITLE_SELECTOR = 'ytd-watch-metadata h1, #title h1, h1[class*="title"]';
  var WATCH_CHANNEL_SELECTOR = "ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a, ytd-channel-name#channel-name a";
  function tsToSec2(text) {
    const s = String(text || "").trim();
    if (!/^\d+(:\d{1,2})+$/.test(s)) return null;
    const secs = s.split(":").reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
    return Number.isFinite(secs) && secs > 0 ? secs : null;
  }
  function textOf(root, selector) {
    const node = root && root.querySelector ? root.querySelector(selector) : null;
    if (!node) return null;
    const text = (node.textContent || "").replace(/\s+/g, " ").trim();
    return text || null;
  }
  function tileInfo(tile) {
    if (!tile || tile.querySelector("ytd-ad-slot-renderer")) return null;
    const id = tileVideoId(tile);
    if (!id) return null;
    const duration = textOf(tile, DURATION_SELECTOR);
    if (duration && /sponsor/i.test(duration)) return null;
    return {
      id,
      title: cleanText(textOf(tile, TITLE_SELECTOR), CAPS.title) || null,
      channel: cleanText(textOf(tile, CHANNEL_SELECTOR), CAPS.channel) || null,
      durationSec: tsToSec2(duration)
    };
  }
  function onFeedPage() {
    return location.pathname === "/" || location.pathname.startsWith("/feed/");
  }
  function onWatchPage() {
    return location.pathname === "/watch";
  }
  function watchVideoId() {
    if (!onWatchPage()) return null;
    return videoIdFromHref(location.search);
  }
  function isoDurationToSec(value) {
    const m = /^P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(String(value || "").trim().toUpperCase());
    if (!m || m[1] === void 0 && m[2] === void 0 && m[3] === void 0) return null;
    const secs = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
    return Number.isFinite(secs) && secs > 0 ? Math.round(secs) : null;
  }
  function watchDurationSec() {
    const meta = document.querySelector('meta[itemprop="duration"], meta[itemprop="videoDuration"]');
    const fromMeta = meta && isoDurationToSec(meta.getAttribute("content"));
    if (fromMeta) return fromMeta;
    const video = document.querySelector(".html5-main-video, video");
    const raw = video ? Number(video.duration) : NaN;
    if (!Number.isFinite(raw) || raw <= 0) return null;
    if (document.querySelector(".ad-showing, .ytp-ad-player-overlay")) return null;
    return Math.round(raw);
  }
  function watchInfo() {
    const id = watchVideoId();
    if (!id) return null;
    const heading = textOf(document, WATCH_TITLE_SELECTOR) || (document.title || "").replace(/ - YouTube$/, "").trim() || null;
    return {
      id,
      title: cleanText(heading, CAPS.title) || null,
      channel: cleanText(textOf(document, WATCH_CHANNEL_SELECTOR), CAPS.channel) || null,
      durationSec: watchDurationSec()
    };
  }
  function isSkippableTile(tile) {
    return !!tile && (!!tile.querySelector(SHORTS_LINK_SELECTOR) || isLiveTile(tile));
  }
  var SKIP_MARK = "-";
  function tileBinding(tile) {
    if (isSkippableTile(tile)) return SKIP_MARK;
    return tileVideoId(tile) || SKIP_MARK;
  }
  function revalidateTiles(ctx) {
    for (const tile of document.querySelectorAll("[data-fiq-seen]")) {
      const bound = tileBinding(tile);
      const chip = tile.querySelector(".fiq-chip");
      if (tile.dataset.fiqSeen === bound) {
        if (chip && chip.dataset.fiqId !== bound) {
          detachChip(tile, chip, chip.dataset.fiqId, ctx.chipsById);
        }
        continue;
      }
      if (chip) detachChip(tile, chip, chip.dataset.fiqId, ctx.chipsById);
      delete tile.dataset.fiqSeen;
      tile.classList.remove("fiq-hidden");
    }
  }
  function scanFeed(ctx) {
    for (const tile of document.querySelectorAll(FEED_TILE_SELECTOR)) {
      if (tile.dataset.fiqSeen) continue;
      const bound = tileBinding(tile);
      tile.dataset.fiqSeen = bound;
      if (bound === SKIP_MARK) {
        if (ctx.hideShorts && isSkippableTile(tile)) tile.classList.add("fiq-hidden");
        continue;
      }
      ctx.processTile(tile, true);
    }
  }
  function scanSidebar(ctx) {
    const column = document.querySelector(SIDEBAR_CONTAINER_SELECTOR);
    if (!column) return;
    for (const tile of column.querySelectorAll(SIDEBAR_TILE_SELECTOR)) {
      if (tile.dataset.fiqSeen) continue;
      const bound = tile.closest("ytd-ad-slot-renderer") ? SKIP_MARK : tileBinding(tile);
      tile.dataset.fiqSeen = bound;
      if (bound === SKIP_MARK) continue;
      ctx.processTile(tile, false);
    }
  }
  function scan(ctx) {
    revalidateTiles(ctx);
    if (onFeedPage()) scanFeed(ctx);
    if (onWatchPage()) scanSidebar(ctx);
  }
  function removeAllChips(chipsById2) {
    for (const wrap of document.querySelectorAll(".fiq-wrap")) wrap.remove();
    for (const host of document.querySelectorAll(`[${HOST_POSITION_ATTR}]`)) {
      releaseHostPosition(host);
    }
    for (const tile of document.querySelectorAll("[data-fiq-seen]")) {
      delete tile.dataset.fiqSeen;
      tile.classList.remove("fiq-hidden");
    }
    chipsById2.clear();
  }

  // extension/src/content/tooltip.js
  var tipEl = null;
  var suppressed = false;
  function placeNear(el, anchor) {
    const r = anchor.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - er.width - 12))}px`;
    const below = r.bottom + 8;
    el.style.top = `${below + er.height > window.innerHeight ? Math.max(8, r.top - er.height - 8) : below}px`;
  }
  function setTipSuppressed(value) {
    suppressed = !!value;
    if (suppressed) hideTip();
  }
  function showTip(anchor, build) {
    if (suppressed || !anchor || !anchor.isConnected) return null;
    hideTip();
    tipEl = document.createElement("div");
    tipEl.className = "fiq-tip";
    build(tipEl);
    document.body.appendChild(tipEl);
    placeNear(tipEl, anchor);
    return tipEl;
  }
  function showTipText(anchor, text) {
    return showTip(anchor, (el) => {
      el.textContent = String(text ?? "");
    });
  }
  function hideTip() {
    if (tipEl) {
      tipEl.remove();
      tipEl = null;
    }
  }

  // extension/src/content/rating.js
  var COMMENT_MAX = 2e3;
  function ratingBody(videoId, patch, comment, grade) {
    const body = { videoId, ...patch };
    if (grade && grade.gradeVersion != null && grade.transcriptVersion != null && typeof grade.contentHash === "string" && grade.contentHash) {
      body.gradeVersion = grade.gradeVersion;
      body.transcriptVersion = grade.transcriptVersion;
      body.contentHash = grade.contentHash;
    }
    const text = (comment || "").trim();
    if (text) body.comment = text.slice(0, COMMENT_MAX);
    return body;
  }
  function submitRating(videoId, patch, comment, grade) {
    return bridgePost(
      ROUTES.RATE,
      ratingBody(videoId, patch, comment, grade),
      { timeoutMs: TIMEOUTS.rate }
    );
  }
  function buildRatingRows(initial, onPick) {
    const wrap = document.createElement("div");
    const buttons = {};
    for (const ax of AXES) {
      const row = document.createElement("div");
      row.className = "fiq-rate-row";
      const label = document.createElement("span");
      label.className = "fiq-axis";
      label.textContent = ax.label;
      row.appendChild(label);
      buttons[ax.key] = [];
      for (let n = 1; n <= 10; n++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = String(n);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          btn.blur();
          onPick(ax.key, n);
        });
        buttons[ax.key].push(btn);
        row.appendChild(btn);
      }
      wrap.appendChild(row);
    }
    const rehighlight = (us) => {
      for (const ax of AXES) {
        buttons[ax.key].forEach((btn, i) => {
          btn.classList.toggle("fiq-cur", !!us && us[ax.key] === i + 1);
        });
      }
    };
    rehighlight(initial);
    return { el: wrap, rehighlight };
  }
  function buildCommentBox({ placeholder = "", onSave }) {
    const input = document.createElement("textarea");
    input.className = "fiq-comment";
    input.placeholder = placeholder;
    input.maxLength = COMMENT_MAX;
    input.rows = 2;
    for (const type of ["click", "mousedown", "keydown", "keyup", "keypress"]) {
      input.addEventListener(type, (e) => e.stopPropagation());
    }
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    });
    let sent = "";
    const save = () => {
      const text = input.value.trim();
      if (!text || text === sent) return;
      sent = text;
      onSave(text);
    };
    input.addEventListener("blur", save);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        save();
      }
    });
    return {
      el: input,
      value: () => input.value.trim(),
      /** Forget the last saved text so a failed save can be retried. */
      markSent: () => {
        sent = "";
      }
    };
  }
  var popoverEl = null;
  var popoverAnchor = null;
  function isRatePopoverFor(anchor) {
    return !!popoverEl && popoverAnchor === anchor;
  }
  function closeRatePopover() {
    if (!popoverEl) return;
    popoverEl.remove();
    popoverEl = null;
    popoverAnchor = null;
    document.removeEventListener("click", onDocumentClick, true);
    window.removeEventListener("scroll", closeRatePopover);
    setTipSuppressed(false);
  }
  function onDocumentClick(e) {
    if (!popoverEl) return;
    if (popoverEl.contains(e.target)) return;
    if (popoverAnchor && popoverAnchor.contains(e.target)) return;
    closeRatePopover();
  }
  function openRatePopover(anchor, { title, subtitle, userScores, isStale, onPick }) {
    closeRatePopover();
    hideTip();
    setTipSuppressed(true);
    popoverEl = document.createElement("div");
    popoverEl.className = "fiq-rate";
    popoverAnchor = anchor;
    const close = document.createElement("span");
    close.className = "fiq-rate-close";
    close.textContent = "\u2715";
    close.addEventListener("click", closeRatePopover);
    const heading = document.createElement("b");
    heading.textContent = cleanText(title, CAPS.title);
    const err = document.createElement("div");
    err.className = "fiq-err";
    const rows = buildRatingRows(userScores, (axis, n) => {
      err.textContent = "";
      if (isStale && isStale()) {
        closeRatePopover();
        return;
      }
      Promise.resolve(onPick(axis, n)).then(
        (next) => {
          if (popoverEl) rows.rehighlight(next);
        },
        (e) => {
          err.textContent = `Rating failed: ${e && e.message ? e.message : "unknown error"}`;
        }
      );
    });
    popoverEl.append(close, heading, cleanText(subtitle, 200), rows.el, err);
    document.body.appendChild(popoverEl);
    placeNear(popoverEl, anchor);
    document.addEventListener("click", onDocumentClick, true);
    window.addEventListener("scroll", closeRatePopover, { passive: true });
  }

  // extension/src/content/toast.js
  var toastEl = null;
  var toastTimer = 0;
  function showToast(text, ms = 6e3) {
    hideToast();
    toastEl = document.createElement("div");
    toastEl.className = "fiq-toast";
    toastEl.textContent = String(text ?? "");
    document.body.appendChild(toastEl);
    toastTimer = setTimeout(hideToast, ms);
    return toastEl;
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastTimer = 0;
    if (toastEl) {
      toastEl.remove();
      toastEl = null;
    }
  }

  // extension/src/content/discuss.js
  var TRANSCRIPT_CHAR_CAP = 2e5;
  var TRUNCATION_MARKER = "[transcript truncated]";
  var CLAUDE_URL = "https://claude.ai/new";
  function capTranscript(text) {
    if (text == null) return null;
    const s = String(text);
    if (s.length <= TRANSCRIPT_CHAR_CAP) return s;
    return `${s.slice(0, TRANSCRIPT_CHAR_CAP)}

${TRUNCATION_MARKER}`;
  }
  function countWords(text) {
    const s = String(text || "").trim();
    return s ? s.split(/\s+/).length : 0;
  }
  function buildClaudeMessage(videoId, title, channel, transcript) {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const head = [
      "I just watched this YouTube video and I'd like to discuss it with you.",
      "",
      `Title: ${title || "(unknown)"}`,
      channel ? `Channel: ${channel}` : null,
      `URL: ${url}`,
      "",
      transcript ? "The full transcript is below for context. I'll follow up with what I want to talk about \u2014 no need to summarize it unless I ask." : "(No transcript was available for this video.)"
    ].filter((line) => line !== null).join("\n");
    return transcript ? `${head}

--- TRANSCRIPT ---
${transcript}` : head;
  }
  async function resolveTranscript(videoId, { memory, fromBridge, fromYouTube } = {}) {
    const inMemory = memory ? memory() : null;
    if (inMemory) return inMemory;
    if (fromBridge) {
      try {
        const cached = await fromBridge(videoId);
        if (cached) return cached;
      } catch {
      }
    }
    if (fromYouTube) {
      try {
        const fresh = await fromYouTube(videoId);
        if (fresh) return fresh;
      } catch {
      }
    }
    return null;
  }
  function pasteHint() {
    const platform = navigator.userAgentData && navigator.userAgentData.platform || navigator.platform || "";
    return /mac|iphone|ipad/i.test(platform) ? "\u2318V" : "Ctrl+V";
  }
  function createDiscussButton({
    getContext: getContext2,
    getTranscript,
    isCurrent,
    openWindow = () => window.open("about:blank", "_blank"),
    copy = copyText,
    notify = showToast
  }) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fiq-btn";
    btn.textContent = "\u{1F4AC} Discuss with Claude";
    btn.title = "Copies this video + transcript to your clipboard and opens a new Claude chat";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const preparedWindow = openWindow();
      if (preparedWindow) {
        try {
          preparedWindow.opener = null;
        } catch {
        }
      }
      void runDiscuss(btn, {
        getContext: getContext2,
        getTranscript,
        isCurrent,
        preparedWindow,
        copy,
        notify
      });
    });
    return btn;
  }
  async function runDiscuss(btn, {
    getContext: getContext2,
    getTranscript,
    isCurrent,
    preparedWindow,
    copy = copyText,
    notify = showToast
  }) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Preparing\u2026";
    try {
      const ctx = getContext2();
      if (!ctx || !ctx.videoId) {
        preparedWindow?.close?.();
        return;
      }
      const transcript = capTranscript(await getTranscript());
      if (isCurrent && !isCurrent()) {
        preparedWindow?.close?.();
        return;
      }
      const message = buildClaudeMessage(
        ctx.videoId,
        cleanText(ctx.title, CAPS.title) || null,
        cleanText(ctx.channel, CAPS.channel) || null,
        transcript
      );
      const copied = await copy(message);
      if (preparedWindow) {
        if (preparedWindow.location && typeof preparedWindow.location.replace === "function") {
          preparedWindow.location.replace(CLAUDE_URL);
        } else if (preparedWindow.location) preparedWindow.location.href = CLAUDE_URL;
      }
      const what = transcript ? `Transcript (~${countWords(transcript)} words) + video details copied` : "Video details copied (no transcript available)";
      if (!copied) {
        notify(`Copy was blocked by the browser \u2014 ${what.replace("copied", "not copied")}. Open ${CLAUDE_URL} and describe the video there.`);
      } else if (!preparedWindow) {
        notify(`${what} \u2014 open ${CLAUDE_URL} and press ${pasteHint()} (pop-up blocked).`);
      } else {
        notify(`${what} \u2014 press ${pasteHint()} in the new Claude tab.`);
      }
    } catch (error) {
      preparedWindow?.close?.();
      notify(`Could not prepare the Claude discussion: ${error && error.message || "unknown error"}`);
    } finally {
      if (!isCurrent || isCurrent()) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  // extension/src/content/watch-panel.js
  var DESCRIPTION_SELECTOR = "ytd-watch-metadata #description-inline-expander";
  var ASSESSMENTS = ["false", "misleading", "questionable", "unverified"];
  var FACTCHECK_REPOLL_ATTEMPTS = 5;
  var FACTCHECK_REPOLL_SPACING_MS = 3e3;
  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function assessmentOf(value) {
    const s = String(value == null ? "" : value).trim().toLowerCase();
    return ASSESSMENTS.includes(s) ? (
      /** @type {any} */
      s
    ) : "unverified";
  }
  function trustBand(trust) {
    const n = clampScore(trust);
    if (n == null || n < 5) return "low";
    return n >= 8 ? "high" : "mid";
  }
  function cachedFactcheckOf(rec) {
    const value = rec && (rec.factcheck || rec.grade && rec.grade.factcheck);
    return value && value.trust != null ? value : null;
  }
  function scoresLine(grade, userScores) {
    if (!grade) return "";
    const parts = AXES.filter((ax) => grade[ax.key] != null).map((ax) => `${ax.label} ${grade[ax.key]}`);
    const model = modelComposite(grade);
    if (model != null) parts.push(`iq ${round1(model)}`);
    if (grade.listenable) parts.push("\u{1F50A}");
    if (grade.glance) parts.push(cleanText(grade.glance, CAPS.glance));
    let line = parts.join(" \xB7 ");
    if (hasUserScores(userScores)) {
      const yours = AXES.filter((ax) => userScores[ax.key] != null).map((ax) => `${ax.label} ${userScores[ax.key]}`).join(" \xB7 ");
      const overlay = overlayComposite(grade, userScores);
      line += ` \xB7 you: ${yours}`;
      if (overlay != null) line += ` \xB7 iq ${round1(overlay)}`;
    }
    return line;
  }
  function createWatchPanel(deps) {
    let st = null;
    const currentId = () => st ? st.id : null;
    function teardown() {
      if (!st) return;
      for (const el of st.hidden || []) el.style.display = "";
      st.panel.remove();
      hideTip();
      st = null;
    }
    function build(id) {
      const panel2 = document.createElement("div");
      panel2.className = "fiq-panel";
      panel2.addEventListener("click", (e) => e.stopPropagation());
      const content = document.createElement("div");
      const head = document.createElement("div");
      const name = document.createElement("b");
      name.textContent = "FeedIQ";
      const scoresEl = document.createElement("span");
      scoresEl.className = "fiq-scores";
      head.append(name, scoresEl);
      const tldrEl = document.createElement("p");
      tldrEl.textContent = "Grading\u2026";
      const rateEl = document.createElement("div");
      const actionsEl = document.createElement("div");
      const factEl = document.createElement("div");
      content.append(head, tldrEl, rateEl, actionsEl, factEl);
      const toggleEl = document.createElement("div");
      toggleEl.className = "fiq-toggle";
      toggleEl.textContent = "show original description";
      toggleEl.addEventListener("click", () => {
        if (!st || st.panel !== panel2) return;
        st.showOriginal = !st.showOriginal;
        content.style.display = st.showOriginal ? "none" : "";
        for (const el of st.hidden || []) el.style.display = st.showOriginal ? "" : "none";
        toggleEl.textContent = st.showOriginal ? "show FeedIQ panel" : "show original description";
      });
      panel2.append(content, toggleEl);
      st = {
        id,
        panel: panel2,
        content,
        scoresEl,
        tldrEl,
        rateEl,
        actionsEl,
        factEl,
        hidden: [],
        box: null,
        autoExpanded: false,
        showOriginal: false,
        renderedGrade: null,
        rows: null,
        comment: null,
        factRunning: false
      };
      actionsEl.appendChild(createDiscussButton({
        getContext: () => {
          const info = deps.watchInfo() || {};
          const rec = deps.getRecord(id);
          return {
            videoId: id,
            title: rec && rec.info && rec.info.title || info.title || null,
            channel: rec && rec.info && rec.info.channel || info.channel || null
          };
        },
        getTranscript: () => transcriptFor(id),
        isCurrent: () => !!st && st.id === id
      }));
    }
    function transcriptFor(id) {
      return resolveTranscript(id, {
        memory: () => {
          const rec = deps.getRecord(id);
          return rec && rec.transcript || null;
        },
        fromBridge: async (videoId) => {
          const res = await bridgeGet(ROUTES.TRANSCRIPT, {
            query: { v: videoId },
            timeoutMs: TIMEOUTS.transcript
          });
          return res && typeof res.text === "string" && res.text || null;
        },
        fromYouTube: (videoId) => deps.fetchTranscriptQueued(videoId)
      }).then((text) => {
        if (text) deps.rememberTranscript(id, text);
        return text;
      });
    }
    function mount() {
      if (!st) return;
      const box = document.querySelector(DESCRIPTION_SELECTOR);
      if (!box) return;
      if (st.box !== box || st.panel.parentElement !== box) {
        for (const el of st.hidden) el.style.display = "";
        st.hidden = [];
        box.insertBefore(st.panel, box.firstChild);
        if (st.box !== box) st.autoExpanded = false;
        st.box = box;
      }
      if (!st.autoExpanded) {
        const expand = box.querySelector("#expand");
        if (expand) {
          expand.click();
          st.autoExpanded = true;
        }
      }
      for (const el of box.children) {
        if (el === st.panel) continue;
        if (!st.hidden.includes(el)) st.hidden.push(el);
        if (!st.showOriginal && el.style.display !== "none") el.style.display = "none";
      }
    }
    function sync() {
      const info = deps.watchInfo();
      const id = info ? info.id : null;
      if (st && st.id === id) {
        mount();
        return;
      }
      teardown();
      if (!id || !deps.prefs().showWatchPanel) return;
      build(id);
      mount();
      deps.requestGrade(info);
      const rec = deps.getRecord(id);
      if (rec) applyRecord(id, rec);
    }
    function applyRecord(id, rec) {
      if (!st || st.id !== id || !rec) return;
      switch (rec.status) {
        case "fetching":
          if (!rec.grade) st.tldrEl.textContent = "Fetching transcript\u2026";
          break;
        case "probing":
        case "queued":
        case "grading":
          if (!rec.grade) st.tldrEl.textContent = "Grading\u2026";
          break;
        case "nocap":
          st.scoresEl.textContent = "";
          st.tldrEl.textContent = "No transcript \u2014 grading and fact-check unavailable.";
          st.factEl.textContent = "";
          break;
        case "error":
          if (!rec.grade) renderError(rec);
          break;
        case "done":
          renderGrade(rec);
          break;
        default:
          if (!rec.grade) st.tldrEl.textContent = "Grading\u2026";
      }
    }
    function renderError(rec) {
      const actionable = rec.errorRetryable !== false || rec.errorAction === "settings";
      st.tldrEl.textContent = `Grading failed: ${cleanText(rec.error, 200) || "unknown error"}` + (actionable ? " \u2014 " : "");
      st.factEl.textContent = "";
      if (!actionable) return;
      const retry = document.createElement("span");
      retry.className = "fiq-toggle";
      retry.textContent = rec.errorAction === "settings" ? "open settings" : "retry";
      retry.addEventListener("click", () => {
        if (!st) return;
        st.tldrEl.textContent = "Grading\u2026";
        deps.retryGrade(st.id);
      });
      st.tldrEl.appendChild(retry);
    }
    function renderGrade(rec) {
      const grade = rec.grade;
      if (!grade) return;
      st.scoresEl.textContent = scoresLine(grade, rec.userScores);
      if (st.renderedGrade === grade) {
        if (st.rows) st.rows.rehighlight(rec.userScores);
        return;
      }
      st.renderedGrade = grade;
      st.tldrEl.textContent = cleanText(grade.tldr, CAPS.tldr);
      renderRating(rec);
      renderFactSection(rec);
    }
    function renderRating(rec) {
      const id = st.id;
      const displayedGrade = rec.grade;
      st.rateEl.textContent = "";
      const note = document.createElement("span");
      const showSaved = () => {
        note.className = "fiq-saved";
        note.textContent = "saved \u2713";
        clearTimeout(st.savedTimer);
        st.savedTimer = setTimeout(() => {
          if (note.textContent === "saved \u2713") note.textContent = "";
        }, 2e3);
      };
      const showError = (err) => {
        note.className = "fiq-err";
        note.textContent = `Rating failed: ${err && err.message || "unknown error"}`;
      };
      const comment = buildCommentBox({
        placeholder: "optional: why? it feeds your profile (saved on blur, or \u2318/Ctrl+\u21A9)",
        onSave: (text) => {
          const us = (deps.getRecord(id) || {}).userScores || {};
          const axis = AXES.map((ax) => ax.key).find((key) => us[key] != null);
          if (!axis) return;
          submitRating(id, { [axis]: us[axis] }, text, displayedGrade).then(
            () => {
              if (st && st.id === id) showSaved();
            },
            (err) => {
              if (!st || st.id !== id) return;
              comment.markSent();
              showError(err);
            }
          );
        }
      });
      const rows = buildRatingRows(rec.userScores, (axis, n) => {
        note.className = "";
        note.textContent = "";
        submitRating(id, { [axis]: n }, comment.value(), displayedGrade).then(
          (res) => {
            if (!st || st.id !== id) return;
            const next = res && res.userScores || { ...(deps.getRecord(id) || {}).userScores || {}, [axis]: n };
            deps.onUserScores(id, next);
            rows.rehighlight(next);
            const current = deps.getRecord(id);
            if (current && current.grade) st.scoresEl.textContent = scoresLine(current.grade, next);
            showSaved();
          },
          (err) => {
            if (!st || st.id !== id) return;
            showError(err);
          }
        );
      });
      st.rows = rows;
      st.comment = comment;
      const commentRow = document.createElement("div");
      commentRow.className = "fiq-rate-row";
      commentRow.append(comment.el, note);
      st.rateEl.append(rows.el, commentRow);
    }
    function renderFactSection(rec) {
      st.factEl.textContent = "";
      if (!deps.prefs().factcheckEnabled) return;
      const cached = cachedFactcheckOf(rec);
      if (cached) {
        renderFactCheck(st.factEl, cached);
        return;
      }
      st.factEl.appendChild(factButton());
      restoreCachedFactcheck(rec);
    }
    function restoreCachedFactcheck(rec) {
      const id = st && st.id;
      if (!id) return;
      const post = deps.post || bridgePost;
      post(ROUTES.FACTCHECK, { videoId: id, cacheOnly: true }, { timeoutMs: TIMEOUTS.grades }).then((res) => {
        if (!res || res.cached !== true || res.trust == null) return;
        if (!st || st.id !== id) return;
        const record = rec || deps.getRecord(id);
        if (record) record.factcheck = res;
        st.factEl.textContent = "";
        renderFactCheck(st.factEl, res);
      }).catch(() => {
      });
    }
    function factButton() {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fiq-btn";
      btn.textContent = "Fact-check";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        runFactCheck();
      });
      return btn;
    }
    async function runFactCheck() {
      if (!st || st.factRunning) return;
      const id = st.id;
      st.factRunning = true;
      st.factEl.textContent = "Fact-checking\u2026 (~1 min) ";
      const spinner = document.createElement("span");
      spinner.className = "fiq-spin";
      spinner.textContent = "\u21BB";
      st.factEl.appendChild(spinner);
      try {
        const res = await requestFactcheck(id, () => !!st && st.id === id);
        if (!st || st.id !== id) return;
        const rec = deps.getRecord(id);
        if (rec) rec.factcheck = res;
        renderFactCheck(st.factEl, res);
      } catch (err) {
        if (!st || st.id !== id) return;
        st.factEl.textContent = "";
        const line = document.createElement("div");
        line.className = "fiq-err";
        line.textContent = `Fact-check unavailable: ${cleanText(err && err.message, 200) || "unknown error"}`;
        st.factEl.append(line, factButton());
      } finally {
        if (st && st.id === id) st.factRunning = false;
      }
    }
    return { sync, mount, teardown, currentId, applyRecord };
  }
  async function requestFactcheck(id, stillWanted = () => true, io = {}) {
    const post = io.post || bridgePost;
    const wait = io.wait || sleep;
    let last = null;
    for (let attempt = 0; attempt <= FACTCHECK_REPOLL_ATTEMPTS; attempt += 1) {
      try {
        return await post(ROUTES.FACTCHECK, { videoId: id }, { timeoutMs: TIMEOUTS.factcheck });
      } catch (err) {
        if (!err || err.code !== ERR.INTERRUPTED) throw err;
        last = err;
        if (!stillWanted()) throw err;
        await wait(FACTCHECK_REPOLL_SPACING_MS);
        if (!stillWanted()) throw err;
      }
    }
    throw last;
  }
  function renderFactCheck(el, fc) {
    el.textContent = "";
    if (!fc || fc.trust == null) {
      el.textContent = "No fact-check result.";
      return;
    }
    const trust = clampScore(fc.trust);
    const head = document.createElement("div");
    const pill = document.createElement("span");
    pill.className = "fiq-trust";
    pill.dataset.fiqBand = trustBand(trust);
    pill.textContent = `Trust ${trust == null ? "?" : trust}/10`;
    head.append(pill, cleanText(fc.summary, CAPS.summary));
    el.appendChild(head);
    const issues = Array.isArray(fc.issues) ? fc.issues : [];
    if (!issues.length) {
      const ok = document.createElement("div");
      ok.className = "fiq-fc-ok";
      ok.textContent = "No problems found in checked claims.";
      el.appendChild(ok);
      return;
    }
    for (const issue of issues) {
      const assessment = assessmentOf(issue && issue.assessment);
      const row = document.createElement("div");
      row.className = "fiq-pill-row";
      const chip = document.createElement("span");
      chip.className = "fiq-pill";
      chip.dataset.fiqAssessment = assessment;
      chip.textContent = cleanText(issue && issue.label, CAPS.label) || assessment;
      const detailText = cleanText(issue && issue.detail, CAPS.detail);
      const detail = document.createElement("div");
      detail.className = "fiq-pill-detail";
      detail.style.display = "none";
      detail.textContent = detailText;
      chip.addEventListener("mouseenter", () => showTipText(chip, detailText));
      chip.addEventListener("mouseleave", hideTip);
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        detail.style.display = detail.style.display === "none" ? "" : "none";
      });
      row.append(chip, cleanText(issue && issue.short, CAPS.short));
      el.append(row, detail);
    }
  }

  // extension/src/content/interest.js
  var WATCH_LATER_RE = /watch later|(à |a )?regarder plus tard|смотреть позже|ver más tarde|später ansehen/i;
  var WATCH_LATER_REMOVE_RE = /remove|retirer|supprimer|удалить|quitar|entfernen/i;
  var MENU_SOURCE_TTL_MS = 3e4;
  function labelOf(el) {
    if (!el) return "";
    const attrs = `${el.getAttribute("aria-label") || el.getAttribute("title") || ""} `;
    return (attrs + (el.textContent || "")).slice(0, 160);
  }
  function isWatchLaterAdd(label) {
    const s = String(label || "");
    return WATCH_LATER_RE.test(s) && !WATCH_LATER_REMOVE_RE.test(s);
  }
  function interestPayload(info) {
    return {
      videoId: info.id,
      title: cleanText(info.title, CAPS.title) || null,
      channel: cleanText(info.channel, CAPS.channel) || null
    };
  }
  function installInterestObserver({ getTileInfo, getWatchInfo }) {
    const sent = /* @__PURE__ */ new Set();
    let menuSource = null;
    const report = (info) => {
      if (!info || !info.id || sent.has(info.id)) return;
      sent.add(info.id);
      bridgePost(
        ROUTES.INTEREST,
        interestPayload(info),
        { timeoutMs: TIMEOUTS.interest }
      ).catch(() => sent.delete(info.id));
    };
    const onClick = (event) => {
      try {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const menuButton = target.closest(
          "ytd-menu-renderer yt-icon-button, ytd-menu-renderer button"
        );
        if (menuButton) {
          const tile = menuButton.closest(TILE_SELECTOR);
          if (tile) menuSource = { tile, at: Date.now() };
          return;
        }
        const overlay = target.closest(
          'ytd-thumbnail-overlay-toggle-button-renderer, [role="button"][aria-label], button[aria-label]'
        );
        if (overlay && isWatchLaterAdd(labelOf(overlay))) {
          const tile = overlay.closest(TILE_SELECTOR);
          if (tile) {
            report(getTileInfo(tile));
            return;
          }
        }
        const item = target.closest(
          'ytd-menu-service-item-renderer, tp-yt-paper-item, yt-list-item-view-model, [role="menuitem"], [role="option"], ytd-playlist-add-to-option-renderer, [role="checkbox"]'
        );
        if (!item || !isWatchLaterAdd(labelOf(item))) return;
        if (menuSource && Date.now() - menuSource.at < MENU_SOURCE_TTL_MS) {
          report(getTileInfo(menuSource.tile));
        } else {
          report(getWatchInfo());
        }
      } catch {
      }
    };
    document.addEventListener("click", onClick, { capture: true, passive: true });
    return () => document.removeEventListener("click", onClick, true);
  }

  // extension/src/content/offline.js
  var OFFLINE_FAILURE_LIMIT = 3;
  var OFFLINE_RETRY_MS = 3e4;
  function showBridgeOfflineNotice(doc, openSettings3) {
    const existing = doc.querySelector(".fiq-offline-notice");
    if (existing) return existing;
    const notice = doc.createElement("div");
    notice.className = "fiq-offline-notice";
    notice.setAttribute("role", "status");
    const text = doc.createElement("span");
    text.textContent = "FeedIQ bridge is not running. Start it, then FeedIQ will reconnect automatically.";
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "fiq-btn";
    button.textContent = "Open settings";
    button.addEventListener("click", () => openSettings3());
    notice.append(text, button);
    (doc.body || doc.documentElement).appendChild(notice);
    return notice;
  }
  function hideBridgeOfflineNotice(doc) {
    doc.querySelector(".fiq-offline-notice")?.remove();
  }
  function createBridgeOfflineCircuit(deps) {
    const failureLimit = deps.failureLimit || OFFLINE_FAILURE_LIMIT;
    const retryMs = deps.retryMs || OFFLINE_RETRY_MS;
    const setTimer = deps.setTimer || setTimeout;
    const clearTimer = deps.clearTimer || clearTimeout;
    let failures = 0;
    let open = false;
    let timer = null;
    const schedule = () => {
      if (!open || timer !== null) return;
      timer = setTimer(() => {
        timer = null;
        Promise.resolve().then(deps.retry).then(recordSuccess, recordFailure);
      }, retryMs);
    };
    const recordSuccess = () => {
      failures = 0;
      if (!open) return;
      open = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
      deps.hide?.();
      deps.onRecover?.();
    };
    const recordFailure = (error) => {
      if (!error || error.code !== ERR.UNREACHABLE) {
        failures = 0;
        return false;
      }
      failures += 1;
      if (!open && failures >= failureLimit) {
        open = true;
        deps.show?.();
        deps.onOpen?.();
      }
      schedule();
      return open;
    };
    const reset = () => {
      failures = 0;
      open = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
      deps.hide?.();
    };
    return {
      isOpen: () => open,
      failureCount: () => failures,
      recordFailure,
      recordSuccess,
      reset
    };
  }

  // extension/src/content/reliability.js
  var MAX_TRANSCRIPT_ATTEMPTS = 3;
  function transcriptFailureDecision(error, attempt) {
    const kind = String(error && error.kind || "");
    const status = Number(error && error.status);
    const message = String(error && error.message || "transcript request failed");
    if (kind === "unavailable" || kind === "invalid" || /no transcript segments|bad video id/i.test(message)) {
      return {
        state: "nocap",
        retry: false,
        retryable: false,
        action: null,
        message: "No transcript is available for this video."
      };
    }
    if (kind === "auth" || status === 401 || status === 403) {
      return {
        state: "error",
        retry: false,
        retryable: false,
        action: "settings",
        message: "YouTube denied transcript access. Open FeedIQ settings to repair access, then reload this page."
      };
    }
    if (kind === "context" || kind === "malformed" || kind === "http") {
      return {
        state: "error",
        retry: false,
        retryable: false,
        action: null,
        message: "YouTube transcript data is unavailable on this page. Reload the page and try again."
      };
    }
    const transient = kind === "transport" || kind === "timeout" || error && error.code === ERR.TIMEOUT || status === 408 || status === 429 || status >= 500;
    if (transient && attempt < MAX_TRANSCRIPT_ATTEMPTS) {
      return { state: "idle", retry: true, retryable: true, action: null, message };
    }
    return {
      state: "error",
      retry: false,
      retryable: true,
      action: null,
      message: transient ? `Transcript request failed after ${MAX_TRANSCRIPT_ATTEMPTS} attempts. Click to try again.` : "Transcript request failed. Click to try again."
    };
  }
  function isAutoEligible(recordPage, currentPage, onFeedPage2) {
    return !!onFeedPage2 && recordPage === currentPage;
  }

  // extension/src/content/main.js
  var docEl = document.documentElement;
  var BEAT_MS = 3e3;
  var STALE_LOCK_MS = 1e4;
  var SCAN_THROTTLE_MS = 700;
  var PROBE_BATCH_MS = 120;
  var MAX_PROBE_IDS = 100;
  var BACKOFF_START_MS = 2e3;
  var BACKOFF_MAX_MS = 3e4;
  var MAX_RETRY_AFTER_MS = 10 * 60 * 1e3;
  var REPOLL_ATTEMPTS = 5;
  var REPOLL_SPACING_MS = 3e3;
  var sleep2 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function claimLock() {
    if (docEl.hasAttribute("data-fiq-active")) {
      const last = Number(docEl.getAttribute("data-fiq-beat") || 0);
      if (Number.isFinite(last) && Date.now() - last < STALE_LOCK_MS) return false;
    }
    docEl.setAttribute("data-fiq-active", "1");
    docEl.setAttribute("data-fiq-beat", String(Date.now()));
    setInterval(() => docEl.setAttribute("data-fiq-beat", String(Date.now())), BEAT_MS);
    return true;
  }
  var prefs = { ...DEFAULT_PREFS };
  var videos = /* @__PURE__ */ new Map();
  var recordClock = 0;
  var chipsById = /* @__PURE__ */ new Map();
  var autoLeft = DEFAULT_PREFS.autoGradeCount;
  var pageGeneration = 0;
  var queue = [];
  var working = false;
  var probePending = /* @__PURE__ */ new Set();
  var probeTimer = null;
  var lastUrl = location.href;
  var scanTimer = null;
  var offlineCircuit = createBridgeOfflineCircuit({
    retry: () => bridgePost(ROUTES.GRADES, { ids: [] }, { timeoutMs: TIMEOUTS.grades }),
    show: () => showBridgeOfflineNotice(document, openSettings),
    hide: () => hideBridgeOfflineNotice(document),
    onOpen: suspendBridgeRetries,
    onRecover: resumeBridgeRetries
  });
  var queuedTranscript = createTranscriptQueue(fetchTranscript);
  function fetchTranscriptQueued(videoId) {
    return queuedTranscript(videoId).then((result) => {
      if (!result || !result.text) return null;
      return { text: result.text, segments: Array.isArray(result.segments) ? result.segments : [] };
    });
  }
  var fetchTranscriptText = (videoId) => fetchTranscriptQueued(videoId).then((result) => result && result.text || null);
  function ensureRecord(info) {
    let rec = videos.get(info.id);
    if (!rec) {
      rec = {
        id: info.id,
        info: { title: null, channel: null, durationSec: null, ...info },
        status: "idle",
        grade: null,
        userScores: null,
        transcript: null,
        transcriptSegments: null,
        transcriptAvailable: false,
        probed: false,
        autoPage: -1,
        wantsInteractive: false,
        priority: "background",
        error: null,
        probeDelay: 0,
        probeTimer: null,
        gradeDelay: 0,
        gradeTimer: null,
        gradeRequest: null,
        promotionSent: false,
        transcriptFailures: 0,
        errorRetryable: true,
        errorAction: null,
        resumeAfterOffline: false
      };
      videos.set(info.id, rec);
    } else {
      for (const key of ["title", "channel", "durationSec"]) {
        if (info[key] != null) rec.info[key] = info[key];
      }
    }
    rec.lastTouched = ++recordClock;
    return rec;
  }
  function liveConsumer(id) {
    return hasLiveConsumer(id, { chipsById, watchId: panel.currentId() });
  }
  function pruneChips(id) {
    const set = chipsById.get(id);
    if (!set || !set.size) return;
    let detached = false;
    for (const chip of [...set]) {
      if (liveChipId(chip) === id) continue;
      detachChip(chip.closest(TILE_SELECTOR), chip, id, chipsById);
      detached = true;
    }
    if (detached) scheduleScan();
  }
  function paint(id) {
    const rec = videos.get(id);
    if (!rec) return;
    pruneChips(id);
    paintChips(id, rec, prefs, chipsById);
    panel.applyRecord(id, rec);
  }
  function finish(id, patch) {
    const rec = videos.get(id);
    if (!rec) return;
    Object.assign(rec, patch);
    paint(id);
  }
  function repaintAll() {
    for (const id of chipsById.keys()) paint(id);
  }
  function queueProbe(id) {
    const rec = videos.get(id);
    if (!rec || rec.probePending) return;
    if (offlineCircuit.isOpen()) {
      rec.resumeAfterOffline = true;
      return;
    }
    rec.probePending = true;
    finish(id, { status: "probing" });
    probePending.add(id);
    if (!probeTimer) probeTimer = setTimeout(flushProbe, PROBE_BATCH_MS);
  }
  async function flushProbe() {
    probeTimer = null;
    const ids = [...probePending].slice(0, MAX_PROBE_IDS);
    for (const id of ids) probePending.delete(id);
    if (probePending.size && !probeTimer) probeTimer = setTimeout(flushProbe, PROBE_BATCH_MS);
    if (!ids.length) return;
    try {
      const res = await bridgePost(ROUTES.GRADES, { ids }, { timeoutMs: TIMEOUTS.grades });
      offlineCircuit.recordSuccess();
      const grades = res && res.grades || {};
      for (const id of ids) applyProbe(id, grades[id]);
    } catch (err) {
      const circuitOpen = offlineCircuit.recordFailure(err);
      const permanent = isPermanentBridgeError(err);
      for (const id of ids) {
        const rec = videos.get(id);
        if (!rec) continue;
        rec.probePending = false;
        if (permanent) {
          finish(id, { status: "error", error: bridgeErrorText(err) });
          continue;
        }
        finish(id, { status: "idle" });
        if (circuitOpen) rec.resumeAfterOffline = true;
        else scheduleProbeRetry(id);
      }
    }
  }
  function applyProbe(id, entry) {
    const rec = videos.get(id);
    if (!rec) return;
    rec.probePending = false;
    rec.probed = true;
    rec.probeDelay = 0;
    if (entry && entry.grade) {
      const grade = normalizeGrade(entry.grade);
      finish(id, {
        status: "done",
        grade,
        userScores: grade && grade.userScores || null,
        transcriptAvailable: !!entry.transcriptAvailable,
        error: null
      });
      return;
    }
    rec.transcriptAvailable = !!(entry && entry.transcriptAvailable);
    finish(id, { status: "idle" });
    maybeAutoGrade(id);
  }
  function scheduleProbeRetry(id) {
    const rec = videos.get(id);
    if (!rec || rec.probeTimer) return;
    const delay = rec.probeDelay || BACKOFF_START_MS;
    rec.probeDelay = Math.min(delay * 2, BACKOFF_MAX_MS);
    rec.probeTimer = setTimeout(() => {
      rec.probeTimer = null;
      if (!liveConsumer(id)) return;
      if (rec.status === "idle" && !rec.probed) queueProbe(id);
    }, delay);
  }
  function maybeAutoGrade(id) {
    const rec = videos.get(id);
    if (!rec || rec.status !== "idle") return;
    if (rec.wantsInteractive) {
      enqueue(id, "interactive");
      return;
    }
    if (isAutoEligible(rec.autoPage, pageGeneration, onFeedPage()) && autoLeft > 0) {
      autoLeft -= 1;
      enqueue(id, "background");
    }
  }
  function enqueue(id, priority) {
    const rec = videos.get(id);
    if (!rec || rec.status !== "idle") return;
    if (offlineCircuit.isOpen()) {
      rec.resumeAfterOffline = true;
      return;
    }
    rec.priority = priority;
    if (priority === "interactive") rec.wantsInteractive = true;
    finish(id, { status: "queued", error: null });
    const item = { id };
    if (priority === "interactive") queue.unshift(item);
    else queue.push(item);
    if (!working) workLoop().catch(() => {
      working = false;
    });
  }
  function promote(id) {
    const rec = videos.get(id);
    if (!rec) return;
    rec.priority = "interactive";
    rec.wantsInteractive = true;
    const at = queue.findIndex((item) => item.id === id);
    if (at > 0) queue.unshift(...queue.splice(at, 1));
    if (rec.status === "grading" && rec.gradeRequest && !rec.promotionSent) {
      rec.promotionSent = true;
      bridgePost(
        ROUTES.GRADE,
        { ...rec.gradeRequest, priority: "interactive" },
        { timeoutMs: TIMEOUTS.grade }
      ).catch(() => {
      });
    }
  }
  async function workLoop() {
    working = true;
    while (queue.length) {
      const { id } = queue.shift();
      const rec = videos.get(id);
      if (!rec) continue;
      if (!liveConsumer(id)) {
        finish(id, { status: "idle" });
        continue;
      }
      try {
        let transcript = rec.transcript;
        if (!rec.transcriptAvailable && transcript == null) {
          finish(id, { status: "fetching" });
          const fetched = await fetchTranscriptQueued(id);
          transcript = fetched && fetched.text || null;
          rec.transcript = transcript;
          rec.transcriptSegments = fetched && fetched.segments || null;
          rec.transcriptFailures = 0;
          if (!liveConsumer(id)) {
            finish(id, { status: "idle" });
            continue;
          }
        }
        if (offlineCircuit.isOpen()) {
          rec.resumeAfterOffline = true;
          finish(id, { status: "idle" });
          continue;
        }
        finish(id, { status: "grading" });
        fireGrade(id, rec.transcriptAvailable ? null : transcript);
      } catch (err) {
        rec.transcriptFailures += 1;
        const decision = transcriptFailureDecision(err, rec.transcriptFailures);
        finish(id, {
          status: decision.state,
          error: decision.message,
          errorRetryable: decision.retryable,
          errorAction: decision.action
        });
        if (decision.retry) {
          scheduleGradeRetry(id);
        }
      }
    }
    working = false;
  }
  function fireGrade(id, transcript) {
    const rec = videos.get(id);
    if (!rec) return;
    const body = {
      videoId: id,
      title: rec.info.title || null,
      channel: rec.info.channel || null,
      url: `https://www.youtube.com/watch?v=${id}`,
      priority: rec.priority === "interactive" ? "interactive" : "background"
    };
    if (rec.info.durationSec != null) body.durationSec = rec.info.durationSec;
    if (transcript != null) {
      body.transcript = { text: transcript };
      if (rec.transcriptSegments && rec.transcriptSegments.length) {
        body.transcript.segments = rec.transcriptSegments;
      }
    }
    rec.gradeRequest = body;
    rec.promotionSent = false;
    bridgePost(ROUTES.GRADE, body, { timeoutMs: TIMEOUTS.grade }).then(
      (grade) => applyGrade(id, grade),
      (err) => onGradeError(id, err)
    ).finally(() => {
      if (rec.gradeRequest === body) rec.gradeRequest = null;
    });
  }
  function applyGrade(id, raw) {
    offlineCircuit.recordSuccess();
    const grade = normalizeGrade(raw);
    if (!grade || grade.iq == null) {
      finish(id, { status: "error", error: "malformed grade payload" });
      return;
    }
    const rec = videos.get(id);
    if (rec) rec.gradeDelay = 0;
    finish(id, {
      status: "done",
      grade,
      userScores: grade.userScores || null,
      transcriptAvailable: true,
      error: null,
      errorRetryable: true,
      errorAction: null
    });
  }
  function onGradeError(id, err) {
    const code = err && err.code;
    const circuitOpen = offlineCircuit.recordFailure(err);
    if (code === ERR.INTERRUPTED) {
      repollGrades(id).catch(() => {
      });
      return;
    }
    if (code === ERR.HTTP) {
      const retryAfter = Number(err && err.body && err.body.retryAfter);
      if (err.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
        finish(id, { status: "idle" });
        scheduleGradeRetry(id, Math.min(
          Math.max(retryAfter * 1e3, BACKOFF_START_MS),
          MAX_RETRY_AFTER_MS
        ));
        return;
      }
      finish(id, { status: "error", error: bridgeErrorText(err) });
      return;
    }
    if (code === ERR.UNREACHABLE) {
      finish(id, { status: "idle" });
      const rec = videos.get(id);
      if (circuitOpen) {
        if (rec) rec.resumeAfterOffline = true;
      } else scheduleGradeRetry(id);
      return;
    }
    finish(id, { status: "idle" });
    scheduleGradeRetry(id);
  }
  async function repollGrades(id) {
    for (let attempt = 0; attempt < REPOLL_ATTEMPTS; attempt++) {
      if (!liveConsumer(id)) {
        finish(id, { status: "idle" });
        return;
      }
      await sleep2(REPOLL_SPACING_MS);
      try {
        const res = await bridgePost(ROUTES.GRADES, { ids: [id] }, { timeoutMs: TIMEOUTS.grades });
        offlineCircuit.recordSuccess();
        const entry = res && res.grades && res.grades[id];
        if (entry && entry.grade) {
          applyGrade(id, entry.grade);
          return;
        }
      } catch (error) {
        if (offlineCircuit.recordFailure(error)) {
          const rec = videos.get(id);
          if (rec) rec.resumeAfterOffline = true;
          finish(id, { status: "idle" });
          return;
        }
      }
    }
    finish(id, { status: "idle" });
    scheduleGradeRetry(id);
  }
  function scheduleGradeRetry(id, forcedDelay) {
    const rec = videos.get(id);
    if (!rec || rec.gradeTimer) return;
    if (offlineCircuit.isOpen()) {
      rec.resumeAfterOffline = true;
      return;
    }
    const delay = forcedDelay || rec.gradeDelay || BACKOFF_START_MS;
    if (!forcedDelay) rec.gradeDelay = Math.min(delay * 2, BACKOFF_MAX_MS);
    rec.gradeTimer = setTimeout(() => {
      rec.gradeTimer = null;
      if (rec.status !== "idle" || !liveConsumer(id)) return;
      enqueue(id, rec.priority === "interactive" ? "interactive" : "background");
    }, delay);
  }
  function registerChip(id, chip) {
    let set = chipsById.get(id);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      chipsById.set(id, set);
    }
    set.add(chip);
  }
  function buildChipTip(el, id) {
    const rec = videos.get(id);
    if (!rec) return;
    if (rec.status === "done" && rec.grade) {
      const heading = document.createElement("b");
      heading.textContent = cleanText(rec.grade.title || rec.info.title || id, CAPS.title);
      el.append(heading, document.createElement("br"), scoresLine(rec.grade, rec.userScores));
      const tldr = cleanText(rec.grade.tldr, CAPS.tldr);
      if (tldr) el.append(document.createElement("br"), document.createElement("br"), tldr);
      if (gradeConfidence(rec.grade) < CONFIDENCE_FLOOR) {
        const note = document.createElement("i");
        note.textContent = "The transcript did not clearly support this grade.";
        el.append(document.createElement("br"), document.createElement("br"), note);
      }
      return;
    }
    if (rec.status === "nocap") {
      el.textContent = "No transcript available for this video.";
      return;
    }
    if (rec.status === "error") {
      const action = rec.errorAction === "settings" ? " \u2014 click to open settings" : rec.errorRetryable === false ? "" : " \u2014 click to retry";
      el.textContent = `Grading failed: ${cleanText(rec.error, 200) || "unknown error"}${action}`;
      return;
    }
    if (rec.status === "idle") {
      el.textContent = "Click to analyze this video.";
      return;
    }
    el.textContent = "Analyzing\u2026";
  }
  var chipHandlers = {
    /** @param {Element} chip */
    onClick(chip) {
      const id = liveChipId(chip);
      if (!id) {
        if (isRatePopoverFor(chip)) closeRatePopover();
        scheduleScan();
        return;
      }
      const rec = videos.get(id);
      if (!rec) return;
      switch (rec.status) {
        case "idle":
          rec.wantsInteractive = true;
          if (!rec.probed) queueProbe(id);
          else enqueue(id, "interactive");
          break;
        case "error":
          if (rec.errorRetryable === false) {
            if (rec.errorAction === "settings") openSettings();
            break;
          }
          rec.error = null;
          rec.status = "idle";
          rec.wantsInteractive = true;
          rec.transcriptFailures = 0;
          rec.gradeDelay = 0;
          if (!rec.probed) queueProbe(id);
          else enqueue(id, "interactive");
          break;
        case "done":
          if (isRatePopoverFor(chip)) closeRatePopover();
          else openChipRating(chip, id);
          break;
        case "nocap":
          break;
        default:
          promote(id);
      }
    },
    /** @param {Element} chip */
    onEnter(chip) {
      const id = liveChipId(chip);
      if (!id) {
        scheduleScan();
        return;
      }
      showTip(chip, (el) => buildChipTip(el, id));
    },
    onLeave() {
      hideTip();
    }
  };
  function openChipRating(chip, id) {
    const rec = videos.get(id);
    if (!rec || !rec.grade) return;
    const displayedGrade = rec.grade;
    openRatePopover(chip, {
      title: displayedGrade.title || rec.info.title || id,
      subtitle: scoresLine(displayedGrade, rec.userScores),
      userScores: rec.userScores,
      isStale: () => liveChipId(chip) !== id,
      onPick: (axis, n) => submitRating(id, { [axis]: n }, void 0, displayedGrade).then((res) => {
        const next = res && res.userScores || { ...rec.userScores || {}, [axis]: n };
        rec.userScores = next;
        paint(id);
        return next;
      })
    });
  }
  function processTile(tile, allowAuto) {
    const info = tileInfo(tile);
    if (!info) return;
    const rec = ensureRecord(info);
    if (allowAuto) rec.autoPage = pageGeneration;
    const existing = tile.querySelector(".fiq-chip");
    if (existing && existing.dataset.fiqId !== info.id) {
      detachChip(tile, existing, existing.dataset.fiqId, chipsById);
      tile.dataset.fiqSeen = info.id;
    }
    const chip = existing && existing.dataset.fiqId === info.id ? existing : attachChip(tile, info.id, chipHandlers);
    registerChip(info.id, chip);
    paintChip(chip, rec, prefs);
    if (rec.status !== "idle") return;
    if (!rec.probed) queueProbe(info.id);
    else maybeAutoGrade(info.id);
  }
  var panel = createWatchPanel({
    prefs: () => prefs,
    watchInfo: () => watchInfo(),
    getRecord: (id) => videos.get(id),
    requestGrade: (info) => {
      if (!info || !info.id) return;
      const rec = ensureRecord(info);
      rec.wantsInteractive = true;
      if (rec.status === "done") {
        panel.applyRecord(info.id, rec);
        return;
      }
      if (rec.status === "idle") {
        if (!rec.probed) queueProbe(info.id);
        else enqueue(info.id, "interactive");
        return;
      }
      promote(info.id);
    },
    retryGrade: (id) => {
      const rec = videos.get(id);
      if (!rec) return;
      if (rec.errorRetryable === false) {
        if (rec.errorAction === "settings") openSettings();
        return;
      }
      rec.error = null;
      rec.wantsInteractive = true;
      rec.transcriptFailures = 0;
      rec.gradeDelay = 0;
      if (rec.status === "error" || rec.status === "nocap") rec.status = "idle";
      if (rec.status !== "idle") {
        promote(id);
        return;
      }
      if (!rec.probed) queueProbe(id);
      else enqueue(id, "interactive");
    },
    fetchTranscriptQueued: fetchTranscriptText,
    rememberTranscript: (id, text) => {
      const rec = videos.get(id);
      if (rec) rec.transcript = text;
    },
    onUserScores: (id, userScores) => {
      const rec = videos.get(id);
      if (!rec) return;
      rec.userScores = userScores;
      pruneChips(id);
      paintChips(id, rec, prefs, chipsById);
    }
  });
  function isDarkTheme() {
    if (docEl.hasAttribute("dark")) return true;
    for (const el of [document.body, docEl]) {
      if (!el) continue;
      const parts = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number);
      if (parts.length >= 3 && !(parts.length >= 4 && parts[3] === 0)) {
        return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2] < 128;
      }
    }
    return false;
  }
  function applyTheme() {
    docEl.setAttribute("data-fiq-theme", isDarkTheme() ? "dark" : "light");
  }
  function applyHideShorts() {
    if (prefs.hideShorts && prefs.enabled) docEl.setAttribute("data-fiq-hide-shorts", "1");
    else docEl.removeAttribute("data-fiq-hide-shorts");
  }
  function tearDownUi() {
    panel.teardown();
    closeRatePopover();
    hideTip();
    removeAllChips(chipsById);
    offlineCircuit.reset();
    evictInactiveRecords(videos, {
      chipsById,
      watchId: null,
      maxInactive: MAX_INACTIVE_VIDEO_RECORDS
    });
  }
  function suspendBridgeRetries() {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = null;
    probePending.clear();
    for (const { id } of queue.splice(0)) {
      const rec = videos.get(id);
      if (!rec) continue;
      rec.resumeAfterOffline = true;
      if (rec.status === "queued") finish(id, { status: "idle" });
    }
    for (const rec of videos.values()) {
      if (rec.probeTimer) clearTimeout(rec.probeTimer);
      if (rec.gradeTimer) clearTimeout(rec.gradeTimer);
      rec.probeTimer = null;
      rec.gradeTimer = null;
      rec.probePending = false;
      if (rec.status === "probing") {
        rec.resumeAfterOffline = true;
        finish(rec.id, { status: "idle" });
      }
    }
  }
  function resumeBridgeRetries() {
    for (const rec of videos.values()) {
      if (!rec.resumeAfterOffline || !liveConsumer(rec.id) || rec.status !== "idle") continue;
      rec.resumeAfterOffline = false;
      if (!rec.probed) queueProbe(rec.id);
      else enqueue(rec.id, rec.priority === "interactive" ? "interactive" : "background");
    }
    scheduleScan();
  }
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      tick();
    }, SCAN_THROTTLE_MS);
  }
  function tick() {
    if (location.href !== lastUrl) {
      onNavigate();
      return;
    }
    if (!prefs.enabled) return;
    scan({ processTile, chipsById, hideShorts: prefs.hideShorts });
    panel.mount();
    sweepDisconnectedChips(chipsById);
    evictInactiveRecords(videos, {
      chipsById,
      watchId: panel.currentId(),
      maxInactive: MAX_INACTIVE_VIDEO_RECORDS
    });
  }
  function onNavigate() {
    lastUrl = location.href;
    pageGeneration += 1;
    autoLeft = prefs.autoGradeCount;
    hideTip();
    closeRatePopover();
    applyTheme();
    if (prefs.enabled) panel.sync();
    else panel.teardown();
    sweepDisconnectedChips(chipsById);
    evictInactiveRecords(videos, {
      chipsById,
      watchId: panel.currentId(),
      maxInactive: MAX_INACTIVE_VIDEO_RECORDS
    });
    scheduleScan();
  }
  function start() {
    applyTheme();
    new MutationObserver(applyTheme).observe(docEl, { attributes: true, attributeFilter: ["dark"] });
    new MutationObserver((records) => handleScanMutations(records, scheduleScan)).observe(docEl, SCAN_MUTATION_OPTIONS);
    window.addEventListener("yt-navigate-finish", onNavigate);
    installInterestObserver({
      getTileInfo: (tile) => {
        if (!prefs.enabled) return null;
        const info = tileInfo(tile);
        return info ? { id: info.id, title: info.title, channel: info.channel } : null;
      },
      getWatchInfo: () => {
        if (!prefs.enabled) return null;
        const info = watchInfo();
        return info ? { id: info.id, title: info.title, channel: info.channel } : null;
      }
    });
    onPrefsChanged((next) => {
      const wasEnabled = prefs.enabled;
      const wasPanel = prefs.showWatchPanel;
      prefs = next;
      autoLeft = Math.max(autoLeft, 0);
      applyHideShorts();
      if (!next.enabled) {
        tearDownUi();
        return;
      }
      if (!wasEnabled) {
        panel.sync();
        scheduleScan();
        return;
      }
      if (wasPanel !== next.showWatchPanel) {
        panel.teardown();
        panel.sync();
      }
      repaintAll();
      scheduleScan();
    });
    getPrefs().then((loaded) => {
      prefs = loaded;
      autoLeft = loaded.autoGradeCount;
      applyHideShorts();
      if (!loaded.enabled) return;
      panel.sync();
      scheduleScan();
    }).catch(() => {
      applyHideShorts();
      panel.sync();
      scheduleScan();
    });
  }
  function startContent() {
    if (!claimLock()) return false;
    if (DEFAULT_PREFS.hideShorts) docEl.setAttribute("data-fiq-hide-shorts", "1");
    start();
    return true;
  }

  // extension/src/runtime/userscript-runtime.js
  function gm() {
    if (typeof GM !== "undefined" && GM) return GM;
    return (
      /** @type {any} */
      globalThis.GM
    );
  }
  var PREFS_STORAGE_KEY = "feediq:prefs:v1";
  var TOKEN_STORAGE_KEY = "feediq:bridge-token:v1";
  var YOUTUBE_STAMP_KEY = "feediq:last-youtube-call:v1";
  var YOUTUBE_LOCK = "feediq:youtube-network:v1";
  var PREFS_LOCK = "feediq:preferences:v1";
  var YOUTUBE_SPACING_MS = 2e3;
  var surface = {};
  var prefListeners = /* @__PURE__ */ new Set();
  var prefChannel = null;
  var lockNoticeShown = false;
  function missingUserscriptApis() {
    const required = ["xmlHttpRequest", "getValue", "setValue", "addStyle"];
    const api = gm();
    return required.filter((name) => !api || typeof api[name] !== "function");
  }
  function setUserscriptSurface(handlers) {
    surface = handlers && typeof handlers === "object" ? handlers : {};
  }
  function addUserscriptStyle(css) {
    const doc = globalThis.document;
    const parent = doc && (doc.head || doc.documentElement);
    if (parent && typeof doc.createElement === "function") {
      let style = null;
      try {
        style = doc.createElement("style");
        style.setAttribute("data-fiq-userscript-style", "1");
        style.textContent = css;
        parent.appendChild(style);
        if (style.sheet) return Promise.resolve(style);
      } catch {
      }
      try {
        style?.remove();
      } catch {
      }
    }
    return Promise.resolve(gm().addStyle(css));
  }
  function timeoutFor(route) {
    return TIMEOUTS[routePath(route).slice(1)] ?? TIMEOUTS.health;
  }
  function parseBody(value) {
    if (value === void 0 || value === null || value === "") return null;
    if (typeof value === "object") return value;
    try {
      return JSON.parse(String(value));
    } catch {
      return String(value);
    }
  }
  async function bridgeRequest(route, method, body, opts = {}) {
    const path = routePath(route);
    if (route !== path || !isRoutePath(path)) {
      throw new BridgeError(`unknown route: ${route}`, { code: ERR.HTTP });
    }
    const prefs2 = await getPrefs2();
    const port = prefs2.bridgePort;
    const url = new URL(route, "http://127.0.0.1:" + port);
    if (method === "GET") {
      for (const [key, value] of Object.entries(opts.query ?? {})) {
        url.searchParams.set(key, String(value));
      }
    }
    const timeout = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : timeoutFor(route);
    const headers = { "X-FeedIQ-Token": prefs2.bridgeToken };
    if (method === "POST") headers["Content-Type"] = "application/json";
    return new Promise((resolve, reject) => {
      let settled = false;
      let handle;
      const finish2 = (fn, value) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener?.("abort", abort);
        fn(value);
      };
      const fail = (message, info) => finish2(reject, new BridgeError(message, info));
      const onload = (response = {}) => {
        const status = Number(response.status) || 0;
        const parsed = parseBody(response.response ?? response.responseText);
        if (status === 0) {
          fail("bridge is unreachable", { code: ERR.UNREACHABLE });
        } else if (status < 200 || status >= 300) {
          const message = parsed && typeof parsed === "object" && "error" in parsed ? String(parsed.error) : `bridge HTTP ${status}`;
          fail(message, { code: ERR.HTTP, status, body: parsed });
        } else {
          finish2(resolve, parsed);
        }
      };
      const onerror = () => fail("bridge is unreachable", { code: ERR.UNREACHABLE });
      const ontimeout = () => fail(`bridge timeout after ${timeout}ms: ${route}`, { code: ERR.TIMEOUT });
      const onabort = () => fail("bridge request interrupted", { code: ERR.INTERRUPTED });
      const abort = () => {
        try {
          handle?.abort?.();
        } catch {
        }
        onabort();
      };
      if (opts.signal?.aborted) {
        abort();
        return;
      }
      opts.signal?.addEventListener?.("abort", abort, { once: true });
      const details = {
        method,
        url: url.href,
        headers,
        timeout,
        responseType: "json",
        onload,
        onerror,
        ontimeout,
        onabort
      };
      if (method === "POST") details.data = JSON.stringify(body ?? {});
      try {
        const transport = typeof globalThis.__fiqTransport === "function" ? globalThis.__fiqTransport : gm().xmlHttpRequest.bind(gm());
        handle = transport(details);
        if (handle && typeof handle.then === "function") {
          handle.then(onload, onerror);
        } else if (handle && Number.isFinite(Number(handle.status))) {
          queueMicrotask(() => onload(handle));
        }
      } catch (error) {
        fail(`bridge transport failed: ${error && error.message}`, { code: ERR.UNREACHABLE });
      }
    });
  }
  function bridgePost2(route, body, opts) {
    return bridgeRequest(route, "POST", body ?? {}, opts);
  }
  function bridgeGet2(route, opts) {
    return bridgeRequest(route, "GET", null, opts);
  }
  async function getPrefs2() {
    let stored = {};
    let token = "";
    try {
      stored = await gm().getValue(PREFS_STORAGE_KEY, {});
      token = await gm().getValue(TOKEN_STORAGE_KEY, "");
    } catch {
      return { ...DEFAULT_PREFS };
    }
    return mergePrefs({ ...stored && typeof stored === "object" ? stored : {}, bridgeToken: token });
  }
  function getPrefChannel() {
    if (prefChannel || typeof globalThis.BroadcastChannel !== "function") return prefChannel;
    prefChannel = new BroadcastChannel(PREFS_STORAGE_KEY);
    prefChannel.unref?.();
    prefChannel.addEventListener("message", (event) => {
      const keys = Array.isArray(event.data) ? event.data.filter((key) => key !== "bridgeToken" && PREF_KEYS.includes(key)) : [];
      if (!keys.length) return;
      notifyPrefListeners(keys);
    });
    return prefChannel;
  }
  function notifyPrefListeners(keys) {
    getPrefs2().then((prefs2) => {
      for (const listener of prefListeners) listener(prefs2, [...keys]);
    }).catch(() => {
    });
  }
  async function setPrefs2(patch) {
    const locks = globalThis.navigator?.locks;
    if (!locks || typeof locks.request !== "function") {
      throw new Error("Web Locks are unavailable; FeedIQ cannot safely update preferences across tabs.");
    }
    return locks.request(PREFS_LOCK, async () => {
      const current = await getPrefs2();
      const changed = [];
      const next = { ...current };
      for (const key of PREF_KEYS) {
        if (patch && Object.prototype.hasOwnProperty.call(patch, key) && isValidPref(key, patch[key])) {
          if (next[key] !== patch[key]) changed.push(key);
          next[key] = patch[key];
        }
      }
      const publicPrefs = {};
      for (const key of PREF_KEYS) {
        if (key !== "bridgeToken") publicPrefs[key] = next[key];
      }
      if (changed.some((key) => key !== "bridgeToken")) {
        await gm().setValue(PREFS_STORAGE_KEY, publicPrefs);
      }
      if (changed.includes("bridgeToken")) await gm().setValue(TOKEN_STORAGE_KEY, next.bridgeToken);
      const publicChanged = changed.filter((key) => key !== "bridgeToken");
      if (publicChanged.length) {
        notifyPrefListeners(publicChanged);
        getPrefChannel()?.postMessage(publicChanged);
      }
      return getPrefs2();
    });
  }
  function onPrefsChanged2(cb) {
    prefListeners.add(cb);
    getPrefChannel();
    return () => prefListeners.delete(cb);
  }
  var sleep3 = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function youtubeRequest2(url, init, { timeoutMs = TIMEOUTS.transcript } = {}) {
    const nav = globalThis.navigator;
    if (!nav?.locks || typeof nav.locks.request !== "function") {
      const error = new Error("Web Locks are unavailable; automatic grading is paused to protect YouTube.");
      if (!lockNoticeShown) {
        lockNoticeShown = true;
        reportClientError(error, "YouTube network safety");
      }
      throw error;
    }
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(Number(timeoutMs), TIMEOUTS.transcript) : TIMEOUTS.transcript;
    let responsePromise = null;
    const controller = new AbortController();
    let timedOut = false;
    let timer = null;
    try {
      await nav.locks.request(YOUTUBE_LOCK, async () => {
        let previous = Number(await gm().getValue(YOUTUBE_STAMP_KEY, 0));
        const now = Date.now();
        if (!Number.isFinite(previous) || previous < 0 || previous > now) previous = 0;
        const wait = previous + YOUTUBE_SPACING_MS - now;
        if (wait > 0) await sleep3(wait);
        await gm().setValue(YOUTUBE_STAMP_KEY, Date.now());
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, ms);
        responsePromise = fetch(url, { ...init, signal: controller.signal, credentials: "include" });
      });
      const response = await responsePromise;
      return { ok: response.ok, status: response.status, text: await response.text() };
    } catch (error) {
      if (timedOut) throw youtubeTimeoutError(ms);
      throw error;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  function youtubeTimeoutError(timeoutMs) {
    const error = (
      /** @type {Error & {code:string, timeoutMs:number}} */
      new Error(`YouTube request timed out after ${timeoutMs}ms`)
    );
    error.name = "YouTubeRequestTimeout";
    error.code = ERR.TIMEOUT;
    error.timeoutMs = timeoutMs;
    return error;
  }
  function openSettings2() {
    return surface.openSettings?.();
  }
  async function copyText2(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
    }
    const area = document.createElement("textarea");
    try {
      area.value = text;
      area.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      document.body.appendChild(area);
      area.focus();
      area.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
  function reportClientError(error, context = "client") {
    console.error(`[FeedIQ] ${context}`, error);
    const detail = String(error && error.message || error || "Unknown error");
    surface.reportError?.(`${context}: ${detail}`);
  }
  var userscriptRuntime = Object.freeze({
    bridgeGet: bridgeGet2,
    bridgePost: bridgePost2,
    getPrefs: getPrefs2,
    setPrefs: setPrefs2,
    onPrefsChanged: onPrefsChanged2,
    youtubeRequest: youtubeRequest2,
    openSettings: openSettings2,
    copyText: copyText2,
    reportClientError,
    capabilities: Object.freeze({ mainWorldFetch: false })
  });

  // extension/src/settings/view.js
  var PROVIDERS = ["codex", "claude", "anthropic", "fireworks", "openai-compat"];
  var KEY_PROVIDERS = ["anthropic", "fireworks", "openai-compat"];
  var PROVIDER_COPY = {
    codex: ["Codex CLI", "Runs the local codex binary \u2014 billed to your existing subscription, no API key."],
    claude: ["Claude Code CLI", "Runs the local claude binary \u2014 billed to your existing subscription, no API key."],
    anthropic: ["Anthropic API", "Metered API billing through api.anthropic.com."],
    fireworks: ["Fireworks", "OpenAI-compatible preset; use the full accounts/fireworks/models/\u2026 id."],
    "openai-compat": ["OpenAI-compatible", "Any HTTPS /chat/completions endpoint. Changing the URL clears its stored key."]
  };
  function createSettingsView(doc, { includePermissions = false, includeCommands = true } = {}) {
    const handlers = /* @__PURE__ */ new Map();
    const fields = {};
    const emit = (name, value) => {
      for (const handler of handlers.get(name) ?? []) handler(value);
    };
    const el = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== void 0) node.textContent = text;
      return node;
    };
    const identified = (tag, id, className, text) => {
      const node = el(tag, className, text);
      node.id = id;
      fields[id] = node;
      return node;
    };
    const label = (text, target, className = "fiq-settings-label") => {
      const node = el("label", className, text);
      node.htmlFor = target;
      return node;
    };
    const hint = (text) => el("p", "fiq-settings-hint", text);
    const input = (id, type = "text") => {
      const node = identified("input", id, "fiq-settings-input");
      node.type = type;
      node.autocomplete = "off";
      return node;
    };
    const row = () => el("div", "fiq-settings-row");
    const card = (title, id) => {
      const section = el("section", "fiq-settings-card");
      const heading = identified("h2", id, "fiq-settings-heading", title);
      section.setAttribute("aria-labelledby", id);
      section.appendChild(heading);
      return section;
    };
    const root = el("div", "fiq-settings-view");
    root.setAttribute("data-fiq-settings-view", "1");
    const errors = identified("div", "fiq-settings-last-error", "fiq-settings-error fiq-settings-hidden");
    errors.setAttribute("role", "alert");
    root.appendChild(errors);
    const bridge = card("Bridge", "fiq-settings-h-bridge");
    bridge.appendChild(hint("FeedIQ connects only to the bridge on 127.0.0.1."));
    let sectionRow = row();
    sectionRow.append(label("Port", "fiq-settings-port"));
    const port = input("fiq-settings-port", "number");
    port.classList.add("fiq-settings-number");
    port.min = "1";
    port.max = "65535";
    port.step = "1";
    port.inputMode = "numeric";
    sectionRow.append(port, hint("Restart the bridge with a matching --port after changing this."));
    bridge.appendChild(sectionRow);
    sectionRow = row();
    sectionRow.append(label("Pairing token", "fiq-settings-token"));
    const token = input("fiq-settings-token", "password");
    token.spellcheck = false;
    token.placeholder = "paste the token printed by the bridge";
    const showTokenLabel = el("label", "fiq-settings-check fiq-settings-inline");
    const showToken = identified("input", "fiq-settings-token-show");
    showToken.type = "checkbox";
    showTokenLabel.append(showToken, doc.createTextNode(" Show"));
    sectionRow.append(
      token,
      showTokenLabel,
      hint("This authenticates the browser to the local bridge; it is not an API key.")
    );
    bridge.appendChild(sectionRow);
    sectionRow = row();
    const health = el("div", "fiq-settings-health");
    const healthDot = identified("span", "fiq-settings-health-dot", "fiq-settings-dot");
    healthDot.dataset.state = "unknown";
    healthDot.setAttribute("aria-hidden", "true");
    const healthText = identified("span", "fiq-settings-health-text", "fiq-settings-health-text", "Checking\u2026");
    const refresh = identified("button", "fiq-settings-health-refresh", "fiq-settings-button fiq-settings-quiet", "Re-check");
    refresh.type = "button";
    health.append(healthDot, healthText, refresh);
    sectionRow.append(health, identified("p", "fiq-settings-health-detail", "fiq-settings-hint"));
    bridge.appendChild(sectionRow);
    if (includePermissions) {
      const permissions = identified("div", "fiq-settings-permissions", "fiq-settings-permissions");
      bridge.appendChild(permissions);
    }
    if (includeCommands) {
      sectionRow = row();
      sectionRow.appendChild(el("p", "fiq-settings-label", "Run the bridge"));
      for (const [id, command] of [
        ["run", "npm run bridge"],
        ["port", "npm run bridge -- --port 8490"],
        ["install", "node bridge/install/install.mjs"]
      ]) {
        const commandRow = el("div", "fiq-settings-command");
        const code = identified("code", `fiq-settings-command-${id}`, "", command);
        const copy = el("button", "fiq-settings-button fiq-settings-quiet", "Copy");
        copy.type = "button";
        copy.addEventListener("click", () => emit("copy", { id, text: code.textContent, button: copy }));
        commandRow.append(code, copy);
        sectionRow.appendChild(commandRow);
      }
      sectionRow.appendChild(hint("The installer runs the bridge as a background service and reprints the pairing token."));
      bridge.appendChild(sectionRow);
    }
    root.appendChild(bridge);
    const providerCard = card("Intelligence provider", "fiq-settings-h-provider");
    providerCard.appendChild(hint("Grading uses the selected provider. Fact-check requires a CLI provider."));
    providerCard.appendChild(identified(
      "p",
      "fiq-settings-provider-ready",
      "fiq-settings-warning fiq-settings-hidden"
    ));
    for (const provider of PROVIDERS) {
      const providerNode = identified("div", `fiq-settings-provider-${provider}`, "fiq-settings-provider");
      providerNode.dataset.provider = provider;
      const pick = el("label", "fiq-settings-pick");
      const radio = input(`fiq-settings-radio-${provider}`, "radio");
      radio.className = "";
      radio.name = "fiq-settings-provider";
      radio.value = provider;
      pick.append(radio, doc.createTextNode(` ${PROVIDER_COPY[provider][0]}`));
      providerNode.append(pick, hint(PROVIDER_COPY[provider][1]));
      const providerFields = el("div", "fiq-settings-fields");
      if (provider === "openai-compat") {
        providerFields.append(label("Base URL", "fiq-settings-baseurl-openai-compat", "fiq-settings-sub-label"));
        const base = input("fiq-settings-baseurl-openai-compat", "url");
        base.placeholder = "https://api.example.com/v1";
        providerFields.appendChild(base);
      }
      providerFields.append(label("Model", `fiq-settings-model-${provider}`, "fiq-settings-sub-label"));
      providerFields.appendChild(input(`fiq-settings-model-${provider}`));
      if (provider === "codex" || provider === "claude") {
        providerFields.append(label(
          "Binary path (optional)",
          `fiq-settings-${provider}-path`,
          "fiq-settings-sub-label"
        ));
        providerFields.appendChild(input(`fiq-settings-${provider}-path`));
      }
      if (KEY_PROVIDERS.includes(provider)) {
        providerFields.append(label("API key", `fiq-settings-key-${provider}`, "fiq-settings-sub-label"));
        const key = input(`fiq-settings-key-${provider}`, "password");
        key.spellcheck = false;
        key.placeholder = "write-only \u2014 leave blank to keep the stored key";
        providerFields.append(
          key,
          identified("p", `fiq-settings-keystate-${provider}`, "fiq-settings-hint fiq-settings-keystate")
        );
      }
      providerNode.appendChild(providerFields);
      providerCard.appendChild(providerNode);
    }
    const providerActions = el("div", "fiq-settings-actions");
    const providerSave = identified(
      "button",
      "fiq-settings-provider-save",
      "fiq-settings-button fiq-settings-primary",
      "Save provider settings"
    );
    providerSave.type = "button";
    providerActions.append(
      providerSave,
      identified("span", "fiq-settings-provider-status", "fiq-settings-status")
    );
    providerCard.append(
      providerActions,
      hint("Keys are written to the bridge, never browser storage, and shown only by fingerprint.")
    );
    root.appendChild(providerCard);
    const grading = card("Grading", "fiq-settings-h-grading");
    sectionRow = row();
    const thresholdLabel = label("Below-bar threshold ", "fiq-settings-threshold");
    thresholdLabel.appendChild(identified("output", "fiq-settings-threshold-output"));
    const threshold = input("fiq-settings-threshold", "range");
    threshold.className = "fiq-settings-slider";
    threshold.min = "1";
    threshold.max = "10";
    threshold.step = "0.5";
    sectionRow.append(thresholdLabel, threshold, hint("Videos below this score are flagged as below your bar."));
    grading.appendChild(sectionRow);
    sectionRow = row();
    const goodLabel = label("Good score ", "fiq-settings-good");
    goodLabel.appendChild(identified("output", "fiq-settings-good-output"));
    const good = input("fiq-settings-good", "range");
    good.className = "fiq-settings-slider";
    good.min = "1";
    good.max = "10";
    good.step = "0.5";
    sectionRow.append(goodLabel, good, hint("Green chips start here; this stays at or above the threshold."));
    grading.appendChild(sectionRow);
    sectionRow = row();
    sectionRow.append(label("Auto-graded tiles per page", "fiq-settings-autograde"));
    const autograde = input("fiq-settings-autograde", "number");
    autograde.classList.add("fiq-settings-number");
    autograde.min = "0";
    autograde.max = "60";
    autograde.step = "1";
    sectionRow.append(autograde, hint("Remaining tiles get an analyze button."));
    grading.appendChild(sectionRow);
    const checks = [
      ["fiq-settings-hide-shorts", "Hide Shorts and live streams"],
      ["fiq-settings-watch-panel", "Show the watch-page panel"],
      ["fiq-settings-factcheck", "Enable fact-check"]
    ];
    for (const [id, copy] of checks) {
      const checkLabel = el("label", "fiq-settings-check");
      const checkbox = input(id, "checkbox");
      checkbox.className = "";
      checkLabel.append(checkbox, doc.createTextNode(` ${copy}`));
      grading.appendChild(checkLabel);
    }
    grading.appendChild(identified(
      "p",
      "fiq-settings-factcheck-note",
      "fiq-settings-hint fiq-settings-hidden",
      "Fact-check requires the Codex CLI or Claude Code CLI provider."
    ));
    const gradingActions = el("div", "fiq-settings-actions");
    gradingActions.appendChild(identified("span", "fiq-settings-prefs-status", "fiq-settings-status"));
    grading.appendChild(gradingActions);
    root.appendChild(grading);
    const eventMap = [
      ["fiq-settings-port", "change", "port"],
      ["fiq-settings-token", "change", "token"],
      ["fiq-settings-threshold", "input", "thresholdInput"],
      ["fiq-settings-threshold", "change", "threshold"],
      ["fiq-settings-good", "input", "goodInput"],
      ["fiq-settings-good", "change", "good"],
      ["fiq-settings-autograde", "change", "autograde"],
      ["fiq-settings-hide-shorts", "change", "hideShorts"],
      ["fiq-settings-watch-panel", "change", "watchPanel"],
      ["fiq-settings-factcheck", "change", "factcheck"],
      ["fiq-settings-health-refresh", "click", "health"],
      ["fiq-settings-provider-save", "click", "providerSave"]
    ];
    for (const [id, eventName, action] of eventMap) {
      fields[id].addEventListener(eventName, () => emit(action));
    }
    showToken.addEventListener("change", () => {
      token.type = showToken.checked ? "text" : "password";
    });
    for (const provider of PROVIDERS) {
      fields[`fiq-settings-radio-${provider}`].addEventListener("change", () => emit("provider", provider));
    }
    const show = (node, visible) => node.classList.toggle("fiq-settings-hidden", !visible);
    const status = (id, message, tone) => {
      const node = fields[id];
      node.textContent = message || "";
      if (tone) node.dataset.tone = tone;
      else delete node.dataset.tone;
    };
    const keyText = (info) => {
      if (!info?.set) return "No key stored.";
      const fingerprint = String(info.fingerprint || "").replace(/[^0-9a-f]/gi, "").slice(0, 8);
      const source = info.source === "env" ? " (from environment)" : "";
      return fingerprint ? `set \xB7 SHA-256 ${fingerprint}${source} \u2014 type a new key to replace it` : `set${source} \u2014 type a new key to replace it`;
    };
    return {
      element: root,
      firstField: port,
      on(name, handler) {
        if (!handlers.has(name)) handlers.set(name, /* @__PURE__ */ new Set());
        handlers.get(name).add(handler);
      },
      value(name) {
        return fields[`fiq-settings-${name}`]?.value ?? "";
      },
      checked(name) {
        return !!fields[`fiq-settings-${name}`]?.checked;
      },
      renderRange(name, value) {
        fields[`fiq-settings-${name}-output`].textContent = Number(value).toFixed(1);
      },
      renderPrefs(prefs2) {
        port.value = String(prefs2.bridgePort);
        token.value = prefs2.bridgeToken;
        threshold.value = String(prefs2.threshold);
        good.value = String(prefs2.goodScore);
        autograde.value = String(prefs2.autoGradeCount);
        fields["fiq-settings-hide-shorts"].checked = prefs2.hideShorts;
        fields["fiq-settings-watch-panel"].checked = prefs2.showWatchPanel;
        fields["fiq-settings-factcheck"].checked = prefs2.factcheckEnabled;
        this.renderRange("threshold", prefs2.threshold);
        this.renderRange("good", prefs2.goodScore);
      },
      readProvider() {
        const selected = PROVIDERS.find((provider) => fields[`fiq-settings-radio-${provider}`].checked);
        const models = {};
        for (const provider of PROVIDERS) models[provider] = this.value(`model-${provider}`).trim();
        const secrets = {};
        for (const provider of KEY_PROVIDERS) {
          const secret = this.value(`key-${provider}`).trim();
          if (secret) secrets[provider] = secret;
        }
        return {
          provider: selected,
          models,
          baseUrls: { "openai-compat": this.value("baseurl-openai-compat").trim() },
          codexPath: this.value("codex-path").trim(),
          claudePath: this.value("claude-path").trim(),
          secrets
        };
      },
      renderSettings(settings) {
        for (const provider of PROVIDERS) {
          fields[`fiq-settings-radio-${provider}`].checked = settings.provider === provider;
          fields[`fiq-settings-model-${provider}`].value = settings.models[provider] || "";
          fields[`fiq-settings-provider-${provider}`].classList.toggle(
            "fiq-settings-active",
            settings.provider === provider
          );
        }
        fields["fiq-settings-baseurl-openai-compat"].value = settings.baseUrls["openai-compat"] || "";
        fields["fiq-settings-codex-path"].value = settings.codexPath;
        fields["fiq-settings-claude-path"].value = settings.claudePath;
        for (const provider of KEY_PROVIDERS) {
          fields[`fiq-settings-key-${provider}`].value = "";
          fields[`fiq-settings-keystate-${provider}`].textContent = keyText(settings.keys[provider]);
        }
      },
      clearSecrets() {
        for (const provider of KEY_PROVIDERS) fields[`fiq-settings-key-${provider}`].value = "";
      },
      setHealth(state, text, detail = "") {
        healthDot.dataset.state = state;
        healthText.textContent = text;
        fields["fiq-settings-health-detail"].textContent = detail;
      },
      setProviderReady(message) {
        fields["fiq-settings-provider-ready"].textContent = message || "";
        show(fields["fiq-settings-provider-ready"], !!message);
      },
      setProviderStatus(message, tone) {
        status("fiq-settings-provider-status", message, tone);
      },
      setPrefsStatus(message, tone) {
        status("fiq-settings-prefs-status", message, tone);
      },
      setFactcheckAvailable(available) {
        fields["fiq-settings-factcheck"].disabled = !available;
        show(fields["fiq-settings-factcheck-note"], !available);
      },
      setActiveProvider(provider) {
        for (const id of PROVIDERS) fields[`fiq-settings-provider-${id}`].classList.toggle(
          "fiq-settings-active",
          id === provider
        );
      },
      renderPermissions(entries) {
        const container = fields["fiq-settings-permissions"];
        if (!container) return;
        container.replaceChildren();
        for (const entry of entries) {
          const permissionRow = el("div", "fiq-settings-permission");
          permissionRow.appendChild(hint(`${entry.name} permission is missing (${entry.origin}).`));
          const button = el("button", "fiq-settings-button", `Grant ${entry.name}`);
          button.type = "button";
          button.addEventListener("click", () => emit("permission", entry));
          permissionRow.appendChild(button);
          container.appendChild(permissionRow);
        }
        show(container, entries.length > 0);
      },
      setLastError(message) {
        errors.textContent = message ? `Last error: ${message}` : "";
        show(errors, !!message);
      },
      setCopyResult(button, copied) {
        const previous = button.textContent;
        button.textContent = copied ? "Copied" : "Press \u2318C";
        setTimeout(() => {
          button.textContent = previous;
        }, 1200);
      },
      focusFirst() {
        port.focus();
      }
    };
  }

  // extension/src/settings/controller.js
  var CLI_PROVIDERS = /* @__PURE__ */ new Set(["codex", "claude"]);
  var MODEL_DEFAULTS = Object.freeze({
    codex: "gpt-5.6-luna",
    claude: "haiku",
    anthropic: "claude-opus-5",
    fireworks: "accounts/fireworks/models/deepseek-v4-flash-0731",
    "openai-compat": ""
  });
  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }
  var round05 = (value) => Math.round(value * 2) / 2;
  function readSettings(payload) {
    const raw = payload && typeof payload === "object" ? payload : {};
    const models = raw.models && typeof raw.models === "object" ? raw.models : {};
    const baseUrls = raw.baseUrls && typeof raw.baseUrls === "object" ? raw.baseUrls : {};
    const keys = raw.keys && typeof raw.keys === "object" ? raw.keys : {};
    const result = {
      provider: PROVIDERS.includes(raw.provider) ? raw.provider : "codex",
      models: {},
      baseUrls: {},
      keys: {},
      codexPath: typeof raw.codexPath === "string" ? raw.codexPath : "",
      claudePath: typeof raw.claudePath === "string" ? raw.claudePath : ""
    };
    for (const provider of PROVIDERS) {
      const camel = provider.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      const value = models[provider] ?? raw[`${camel}Model`];
      result.models[provider] = typeof value === "string" && value ? value : MODEL_DEFAULTS[provider];
    }
    const compatBase = baseUrls["openai-compat"] ?? raw.baseUrl;
    result.baseUrls["openai-compat"] = typeof compatBase === "string" ? compatBase : "";
    for (const provider of KEY_PROVIDERS) {
      const info = keys[provider];
      result.keys[provider] = info && typeof info === "object" ? {
        set: !!info.set,
        source: info.source === "env" ? "env" : "file",
        fingerprint: typeof info.fingerprint === "string" ? info.fingerprint : ""
      } : { set: false, source: "file", fingerprint: "" };
    }
    return result;
  }
  function buildSettingsPatch(form) {
    if (!PROVIDERS.includes(form.provider)) throw new Error("Choose an intelligence provider.");
    const models = {};
    const modelPattern = /^[A-Za-z0-9._:/-]{1,120}$/;
    for (const provider of PROVIDERS) {
      const model = String(form.models?.[provider] || MODEL_DEFAULTS[provider] || "").trim();
      if (!model && provider === form.provider || model && !modelPattern.test(model)) {
        throw new Error(`Enter a valid model for ${provider}.`);
      }
      models[provider] = model;
    }
    const baseUrl = String(form.baseUrls?.["openai-compat"] || "").trim();
    if (baseUrl || form.provider === "openai-compat") {
      let parsed;
      try {
        parsed = new URL(baseUrl);
      } catch {
        throw new Error("Enter a valid OpenAI-compatible base URL.");
      }
      const host = parsed.hostname.toLowerCase();
      if (parsed.protocol !== "https:" || host === "localhost" || host === "127.0.0.1" || host === "::1") {
        throw new Error("The OpenAI-compatible base URL must be non-loopback HTTPS.");
      }
    }
    const body = {
      provider: form.provider,
      models,
      baseUrls: { "openai-compat": baseUrl },
      codexPath: String(form.codexPath || "").trim(),
      claudePath: String(form.claudePath || "").trim()
    };
    const keys = {};
    for (const provider of KEY_PROVIDERS) {
      const value = form.secrets?.[provider];
      if (typeof value === "string" && value.trim()) keys[provider] = value.trim();
    }
    if (Object.keys(keys).length) body.keys = keys;
    return body;
  }
  function healthState(data, error, port) {
    if (error) {
      const value = (
        /** @type {any} */
        error
      );
      if (value.code === ERR.UNREACHABLE) return {
        state: "bad",
        text: "Bridge not reachable",
        detail: `Nothing is listening on 127.0.0.1:${port}. Start it with "npm run bridge".`,
        health: null
      };
      if (value.code === ERR.TIMEOUT) return {
        state: "bad",
        text: "Bridge timed out",
        detail: "The bridge did not answer in time.",
        health: null
      };
      if (value.code === ERR.INTERRUPTED) return {
        state: "warn",
        text: "Check interrupted",
        detail: "The client connection restarted \u2014 re-check.",
        health: null
      };
      if (value.code === ERR.HTTP && (value.status === 401 || value.status === 403)) {
        return {
          state: "warn",
          text: "Running, but unpaired",
          detail: "The bridge rejected the pairing token.",
          health: null
        };
      }
      if (value.code === ERR.HTTP) return {
        state: "bad",
        text: `Bridge error (HTTP ${value.status})`,
        detail: String(value.message || ""),
        health: null
      };
      return {
        state: "bad",
        text: "Bridge check failed",
        detail: String(value.message || value),
        health: null
      };
    }
    if (!data || data.ok !== true) return {
      state: "warn",
      text: "Unexpected bridge answer",
      detail: "The /health response was not recognised.",
      health: null
    };
    const version = typeof data.version === "string" ? ` v${data.version}` : "";
    if (!data.paired) return {
      state: "warn",
      text: `Running, but unpaired${version}`,
      detail: "Paste the pairing token above.",
      health: data
    };
    const parts = [
      data.provider,
      data.model,
      Number.isFinite(data.gradedCount) ? `${data.gradedCount} graded` : ""
    ].filter(Boolean).join(" \xB7 ");
    if (data.providerReady === false) return {
      state: "warn",
      text: `Paired${version} \u2014 provider not ready`,
      detail: [parts, data.reason].filter(Boolean).join(" \u2014 "),
      health: data
    };
    return { state: "ok", text: `Connected${version}`, detail: parts, health: data };
  }
  function createSettingsController(view, { permissions = null } = {}) {
    let settings = readSettings(null);
    let latestHealth = null;
    let statusTimer = null;
    const factcheckAvailability = () => view.setFactcheckAvailable(CLI_PROVIDERS.has(settings.provider));
    const renderProviderReady = () => {
      const message = latestHealth?.paired && latestHealth.providerReady === false ? `Provider not ready: ${String(latestHealth.reason || "check its setup")}` : "";
      view.setProviderReady(message);
    };
    const transientPrefStatus = (message, tone) => {
      view.setPrefsStatus(message, tone);
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => view.setPrefsStatus("", ""), 1800);
    };
    const savePrefs = async (patch) => {
      const prefs2 = await setPrefs(patch);
      view.renderPrefs(prefs2);
      transientPrefStatus("Saved", "ok");
      return prefs2;
    };
    const refreshHealth = async () => {
      view.setHealth("unknown", "Checking\u2026", "");
      const { bridgePort } = await getPrefs();
      let state;
      try {
        const data = await bridgeGet(ROUTES.HEALTH);
        state = healthState(data, null, bridgePort);
      } catch (error) {
        state = healthState(null, error, bridgePort);
      }
      latestHealth = state.health;
      view.setHealth(state.state, state.text, state.detail);
      renderProviderReady();
      return state;
    };
    const loadSettings = async () => {
      try {
        settings = readSettings(await bridgeGet(ROUTES.SETTINGS));
        view.setProviderStatus("", "");
      } catch {
        view.setProviderStatus("Could not load settings from the bridge.", "bad");
      }
      view.renderSettings(settings);
      factcheckAvailability();
    };
    const refreshPermissions = async () => {
      if (!permissions || !await permissions.available()) {
        view.renderPermissions([]);
        return;
      }
      const missing = [];
      for (const entry of permissions.entries) {
        try {
          if (!await permissions.contains(entry.origin)) missing.push(entry);
        } catch {
        }
      }
      view.renderPermissions(missing);
    };
    view.on("port", async () => {
      const bridgePort = Math.round(clampNumber(
        view.value("port"),
        1,
        65535,
        DEFAULT_PREFS.bridgePort
      ));
      await savePrefs({ bridgePort });
      await refreshHealth();
    });
    view.on("token", async () => {
      await savePrefs({ bridgeToken: view.value("token").trim() });
      await refreshHealth();
    });
    view.on("thresholdInput", () => view.renderRange("threshold", view.value("threshold")));
    view.on("threshold", async () => {
      const threshold = round05(clampNumber(view.value("threshold"), 1, 10, DEFAULT_PREFS.threshold));
      const current = await getPrefs();
      await savePrefs({ threshold, goodScore: Math.max(threshold, current.goodScore) });
    });
    view.on("goodInput", () => view.renderRange("good", view.value("good")));
    view.on("good", async () => {
      const current = await getPrefs();
      const goodScore = Math.max(
        current.threshold,
        round05(clampNumber(view.value("good"), 1, 10, DEFAULT_PREFS.goodScore))
      );
      await savePrefs({ goodScore });
    });
    view.on("autograde", () => savePrefs({ autoGradeCount: Math.round(
      clampNumber(view.value("autograde"), 0, 60, DEFAULT_PREFS.autoGradeCount)
    ) }));
    view.on("hideShorts", () => savePrefs({ hideShorts: view.checked("hide-shorts") }));
    view.on("watchPanel", () => savePrefs({ showWatchPanel: view.checked("watch-panel") }));
    view.on("factcheck", () => savePrefs({ factcheckEnabled: view.checked("factcheck") }));
    view.on("health", refreshHealth);
    view.on("provider", (provider) => {
      if (!PROVIDERS.includes(provider)) return;
      settings = { ...settings, provider };
      view.setActiveProvider(provider);
      factcheckAvailability();
    });
    view.on("providerSave", async () => {
      view.setProviderStatus("Saving\u2026", "");
      try {
        const form = view.readProvider();
        const payload = buildSettingsPatch(form);
        settings = readSettings(await bridgePost(ROUTES.SETTINGS, payload));
        view.renderSettings(settings);
        view.setProviderStatus("Saved", "ok");
        factcheckAvailability();
        await refreshHealth();
      } catch (error) {
        view.clearSecrets();
        view.setProviderStatus(`Save failed: ${String(error && error.message || error)}`, "bad");
      }
    });
    view.on("copy", async ({ text, button }) => view.setCopyResult(button, await copyText(text)));
    view.on("permission", (entry) => {
      const request = permissions?.request(entry.origin);
      Promise.resolve(request).then(async (granted) => {
        await refreshPermissions();
        if (granted) await refreshHealth();
      }).catch(() => {
      });
    });
    return {
      /** Load preferences, health, permissions and bridge settings. */
      async start() {
        view.renderPrefs(await getPrefs());
        await Promise.all([refreshPermissions(), refreshHealth(), loadSettings()]);
      },
      refreshHealth,
      refreshPermissions
    };
  }

  // extension/src/userscript/gear.js
  function syncGearVisibility(gear) {
    const hidden = !onFeedPage();
    if (gear.hidden !== hidden) gear.hidden = hidden;
    return !hidden;
  }

  // extension/src/userscript/modal.js
  var FOCUSABLE_SELECTOR = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';
  function modalFocusables(dialog) {
    return [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter((el) => !el.disabled && !el.hidden && el.getAttribute?.("aria-hidden") !== "true");
  }
  function trapModalTab(event, dialog, activeElement) {
    if (!event || event.key !== "Tab") return false;
    const focusable = modalFocusables(dialog);
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus?.();
      return true;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (!event.shiftKey && (activeElement === last || !dialog.contains(activeElement))) {
      event.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }
  function restoreModalFocus(opener, fallback) {
    const target = opener && opener.isConnected && typeof opener.focus === "function" ? opener : fallback;
    target?.focus?.();
    return target || null;
  }

  // extension/src/userscript/startup.js
  async function runUserscriptStartup(steps) {
    if (steps.missing.length) {
      steps.fail(`FeedIQ cannot start: this userscript manager is missing ${steps.missing.join(", ")}.`);
      return false;
    }
    try {
      steps.installRuntime();
      await steps.installStyle();
      steps.mount();
      steps.startContent();
      return true;
    } catch (error) {
      const detail = String(error && error.message || error || "unknown startup error");
      steps.fail(`FeedIQ cannot start: ${detail}`);
      return false;
    }
  }

  // extension/src/userscript/main.js
  function showStartupFailure(message) {
    const notice = document.createElement("div");
    notice.className = "fiq-userscript-message";
    notice.setAttribute("role", "alert");
    notice.textContent = message;
    notice.style.position = "fixed";
    notice.style.zIndex = "2147483647";
    notice.style.right = "18px";
    notice.style.bottom = "18px";
    notice.style.maxWidth = "420px";
    notice.style.padding = "12px 14px";
    notice.style.borderRadius = "9px";
    notice.style.background = "#7b1b24";
    notice.style.color = "#fff";
    (document.body || document.documentElement).appendChild(notice);
  }
  function mountUserscriptSurface() {
    const host = document.createElement("div");
    host.className = "fiq-userscript-host";
    host.setAttribute("data-fiq-userscript-host", "1");
    const gear = document.createElement("button");
    gear.className = "fiq-userscript-gear";
    gear.type = "button";
    gear.setAttribute("aria-label", "Open FeedIQ settings");
    gear.setAttribute("aria-expanded", "false");
    gear.textContent = "\u2699";
    const badge = document.createElement("span");
    badge.className = "fiq-userscript-badge";
    badge.hidden = true;
    badge.setAttribute("aria-label", "FeedIQ has an error");
    gear.appendChild(badge);
    const overlay = document.createElement("div");
    overlay.className = "fiq-userscript-overlay";
    overlay.hidden = true;
    const dialog = document.createElement("section");
    dialog.className = "fiq-userscript-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("tabindex", "-1");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "fiq-userscript-dialog-title");
    const head = document.createElement("header");
    head.className = "fiq-userscript-dialog-head";
    const title = document.createElement("h1");
    title.id = "fiq-userscript-dialog-title";
    title.className = "fiq-userscript-dialog-title";
    title.textContent = "FeedIQ settings";
    const close = document.createElement("button");
    close.className = "fiq-userscript-close";
    close.type = "button";
    close.setAttribute("aria-label", "Close settings");
    close.textContent = "\xD7";
    head.append(title, close);
    const body = document.createElement("div");
    body.className = "fiq-userscript-dialog-body";
    const view = createSettingsView(document, { includePermissions: false, includeCommands: true });
    body.appendChild(view.element);
    dialog.append(head, body);
    overlay.appendChild(dialog);
    host.append(gear, overlay);
    let opener = null;
    const open = () => {
      if (overlay.hidden) opener = document.activeElement;
      overlay.hidden = false;
      gear.setAttribute("aria-expanded", "true");
      view.focusFirst();
    };
    const shut = () => {
      if (overlay.hidden) return;
      overlay.hidden = true;
      gear.setAttribute("aria-expanded", "false");
      restoreModalFocus(opener, gear);
      opener = null;
    };
    gear.addEventListener("click", open);
    close.addEventListener("click", shut);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    document.addEventListener("keydown", (event) => {
      if (overlay.hidden) return;
      if (event.key === "Escape") {
        event.preventDefault();
        shut();
        return;
      }
      trapModalTab(event, dialog, document.activeElement);
    });
    const remount = () => {
      if (!host.isConnected && document.body) document.body.appendChild(host);
      syncGearVisibility(gear);
    };
    remount();
    const observer = new MutationObserver(remount);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener("yt-navigate-finish", () => syncGearVisibility(gear));
    setUserscriptSurface({
      openSettings: open,
      reportError(message) {
        badge.hidden = false;
        view.setLastError(message);
      }
    });
    createSettingsController(view).start().catch((error) => {
      userscriptRuntime.reportClientError(error, "Settings");
    });
  }
  runUserscriptStartup({
    missing: missingUserscriptApis(),
    installRuntime: () => installClientRuntime(userscriptRuntime),
    installStyle: () => addUserscriptStyle(`${content_styles_default}
${settings_default}`),
    mount: mountUserscriptSurface,
    startContent,
    fail: showStartupFailure
  });
})();
