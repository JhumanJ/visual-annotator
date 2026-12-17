/**
 * Visual Annotator — Content Script
 *
 * Universal annotation toolbar for any web page.
 * Click elements, add comments, copy as structured markdown.
 * Paste into any AI coding agent.
 *
 * Optional voice input uses the OpenAI API through a local helper.
 */

(() => {
  const LOADED_KEY = "__visualAnnotator_" + chrome.runtime.id;
  if (window[LOADED_KEY]) return;
  window[LOADED_KEY] = true;

  // ─── Constants ───────────────────────────────────────────────────────

  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const isTop = window === window.top;
  const TEXT_MAX = 200;
  const Z_HIGHLIGHT = 2147483644;
  const Z_MARKERS = 2147483645;
  const Z_TOOLBAR = 2147483646;
  const Z_POPUP = 2147483647;

  function esc(s) {
    if (s == null) return "";
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function isOurs(el) {
    if (!el) return false;
    if (el.closest?.("[data-va]")) return true;
    return false;
  }

  // ─── State ───────────────────────────────────────────────────────────

  let toolbarVisible = false;
  let isAnnotating = false;
  let autoCopyEnabled = false;
  let autoScreenshotEnabled = false;
  let autoDictationEnabled = false;
  let dictation = null;
  let annotations = [];
  let nextId = 1;
  const historyKey = "annotationHistory:" + location.origin;
  let copyingAnnotations = false;
  const annotationsKey = "savedAnnotations:" + location.origin;
  const annotationsReady = isTop && chrome.storage.local.get(annotationsKey).then((result) => {
    annotations = (result[annotationsKey] || []).map((a) => ({ ...a, element: null }));
    nextId = Math.max(0, ...annotations.map((a) => a.id)) + 1;
    if (annotations.length) showToolbar();
    syncMarkers(); updateBadge(); updateFabBadge();
  });

  function saveAnnotations() {
    // DOM nodes cannot be serialized. Screenshots already saved on disk need
    // only their path, keeping the browser storage small.
    const saved = annotations.map(({ element, ...a }) => ({
      ...a, screenshot: a.screenshotPath ? null : a.screenshot,
    }));
    chrome.storage.local.set({ [annotationsKey]: saved }).catch((error) => {
      console.error("[visual-annotator] Could not save annotations", error);
      alert("Visual Annotator: annotations could not be saved. Copy them before leaving this page.");
    });
  }

  function pageKey(url) {
    // Preserve query strings and hashes: they can identify distinct SPA pages.
    return new URL(url).href;
  }

  // Element picker
  let hoverStack = [];
  let stackIdx = 0;

  // DOM refs
  let toolbarHost = null;
  let toolbarShadow = null;
  let highlightEl = null;
  let tooltipEl = null;
  let markersContainer = null;
  const markerByNote = new Map();
  let popupHost = null;
  let popupFrame = null;
  let frameBlocked = false;
  let globalStyleEl = null;

  // Console capture
  const consoleLogs = [];

  // Toolbar buttons
  let annotateBtn = null;
  let copyBtn = null;
  let consoleBtn = null;

  // Drag
  let dragging = false;
  let dragOffset = { x: 0, y: 0 };
  let minimized = false;

  function getAccessibilityContext(el) {
    return Object.fromEntries(["role", "aria-label", "aria-describedby", "data-testid", "data-test", "name", "type"]
      .map((name) => [name, el.getAttribute(name)]).filter(([, value]) => value !== null));
  }

  function getComponentContext(el) {
    return new Promise((resolve) => {
      const requestId = crypto.getRandomValues(new Uint32Array(4)).join("-");
      const finish = (context) => {
        clearTimeout(timer);
        window.removeEventListener("message", receive);
        if (el.getAttribute("data-va-component-request") === requestId) {
          el.removeAttribute("data-va-component-request");
        }
        resolve(context);
      };
      const receive = (event) => {
        if (event.source !== window || event.data?.type !== "__VA_COMPONENT_RESULT__" ||
            event.data.requestId !== requestId) return;
        // Treat page-world data as untrusted; only accept bounded metadata.
        const c = event.data.context;
        if (!c || !["Vue 2", "Vue 3"].includes(c.framework) || !Array.isArray(c.components)) {
          finish(null); return;
        }
        finish({
          framework: c.framework,
          isNuxt: c.isNuxt === true,
          components: c.components.slice(0, 12).map((item) => ({
            name: typeof item?.name === "string" ? item.name.trim().slice(0, 200) : "",
            file: typeof item?.file === "string" ? item.file.slice(0, 1000) : null,
          })),
          propNames: Array.isArray(c.propNames) ? c.propNames.slice(0, 50).map((p) => String(p).slice(0, 100)) : [],
        });
      };
      const timer = setTimeout(() => finish(null), 400);
      window.addEventListener("message", receive);
      el.setAttribute("data-va-component-request", requestId);
      el.dispatchEvent(new Event("__va_component_request__", { bubbles: true }));
    });
  }

  function getNamedComponent(context) {
    return context?.components?.find((component) => component.name && component.name !== "Anonymous");
  }

  // ─── Styles ──────────────────────────────────────────────────────────

  const TOOLBAR_CSS = `
:host {
  all: initial;
  display: block;
  position: fixed;
  z-index: ${Z_TOOLBAR};
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}
* { box-sizing: border-box; }

:host {
  --bg: #1c1c1e; --bg2: #2c2c2e; --border: #38383a;
  --text: #f4f4f5; --muted: #a1a1aa;
  --accent: #6366f1; --accent-h: #4f46e5;
  --shadow: 0 8px 32px rgba(0,0,0,.4), 0 0 0 1px rgba(255,255,255,.06);
}
@media (prefers-color-scheme: light) {
  :host {
    --bg: #ffffff; --bg2: #f4f4f5; --border: #e4e4e7;
    --text: #18181b; --muted: #71717a;
    --accent: #6366f1; --accent-h: #4f46e5;
    --shadow: 0 8px 32px rgba(0,0,0,.08), 0 0 0 1px rgba(0,0,0,.04);
  }
}

.toolbar {
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  background: var(--bg); border-radius: 14px; padding: 6px;
  box-shadow: var(--shadow); user-select: none;
}

.drag-handle {
  display: flex; align-items: center; justify-content: center;
  width: 100%; height: 12px; cursor: grab; opacity: 0.35;
  transition: opacity 0.15s; margin-bottom: 2px;
}
.drag-handle:hover { opacity: 0.7; }
.drag-handle:active { cursor: grabbing; opacity: 0.9; }

.btn {
  display: flex; align-items: center; justify-content: center;
  width: 36px; height: 36px; border-radius: 8px; border: none;
  background: transparent; color: var(--muted); cursor: pointer;
  padding: 0; position: relative; transition: background .15s, color .15s;
}
.btn svg { display: block; }
.btn:hover { background: var(--bg2); color: var(--text); }

.btn[data-tip]::before {
  content: attr(data-tip);
  position: absolute; right: calc(100% + 10px); top: 50%;
  transform: translateY(-50%); white-space: nowrap;
  font-size: 11px; padding: 4px 8px; border-radius: 6px;
  background: var(--text); color: var(--bg);
  pointer-events: none; opacity: 0; transition: opacity .12s;
}
.btn[data-tip]:hover::before { opacity: 1; }

.btn.active { background: var(--accent); color: #fff; }
.btn.active:hover { background: var(--accent-h); }

.divider { width: 20px; height: 1px; background: var(--border); margin: 3px 0; }

.badge {
  position: absolute; top: -3px; right: -3px;
  min-width: 16px; height: 16px; background: #ef4444; color: #fff;
  border-radius: 8px; font-size: 10px; font-weight: 600;
  display: flex; align-items: center; justify-content: center;
  padding: 0 4px; line-height: 1;
}

.dot {
  position: absolute; top: -1px; right: -1px;
  width: 8px; height: 8px; background: #ef4444;
  border-radius: 50%; pointer-events: none;
}

.btn.danger { color: var(--muted); opacity: .6; }
.btn.danger:hover { opacity: 1; color: #ef4444; }

/* Minimized FAB */
.fab {
  display: none; align-items: center; justify-content: center;
  width: 36px; height: 36px; border-radius: 50%; border: none;
  background: var(--bg); color: var(--muted);
  box-shadow: var(--shadow); cursor: pointer; padding: 0;
  transition: color .15s, transform .15s; position: relative;
}
.fab:hover { color: var(--accent); transform: scale(1.1); }
.fab .fab-badge {
  position: absolute; top: -4px; right: -4px;
  min-width: 16px; height: 16px; background: var(--accent); color: #fff;
  border-radius: 8px; font-size: 9px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
  padding: 0 3px; line-height: 1;
}

#va-wrap { display:flex; justify-content:flex-end; align-items:flex-end; }
.toolbar { transform-origin:bottom right; animation:va-expand 160ms ease-out; }
.minimized .toolbar { display: none; }
.minimized .fab { display: flex; animation:va-collapse 160ms ease-out; }
@keyframes va-expand {
  from { opacity:0; transform:translateY(6px) scale(.96); }
  to { opacity:1; transform:translateY(0) scale(1); }
}
@keyframes va-collapse {
  from { opacity:0; transform:translateY(-5px) scale(.88); }
  to { opacity:1; transform:translateY(0) scale(1); }
}
@media(prefers-reduced-motion:reduce) {
  .toolbar, .minimized .fab { animation:none; }
  .fab { transition:none; }
}
  `;

  const POPUP_CSS = `
:host {
  all: initial;
  display: block;
  position: fixed;
  z-index: ${Z_POPUP};
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
}
* { box-sizing: border-box; }

:host {
  --bg: #1c1c1e; --bg2: #2c2c2e; --border: #3a3a3c;
  --text: #f4f4f5; --muted: #a1a1aa;
  --accent: #6366f1; --accent-h: #4f46e5;
  --framework-bg: #183229;
  --shadow: 0 12px 32px rgba(0,0,0,.40), 0 2px 6px rgba(0,0,0,.22);
}
@media (prefers-color-scheme: light) {
  :host {
    --bg: #ffffff; --bg2: #f8f8fb; --border: #e4e4eb;
    --text: #202034; --muted: #626275;
    --framework-bg: #e9f8f0;
    --shadow: 0 12px 32px rgba(32,32,52,.12), 0 2px 6px rgba(32,32,52,.06);
  }
}

.popup {
  width: min(320px, calc(100vw - 24px)); background: var(--bg); border: 1px solid var(--border);
  border-radius: 12px; box-shadow: var(--shadow); padding: 10px;
  font-size: 13px; color: var(--text);
  animation: pop .12s ease;
}
@keyframes pop {
  from { opacity:0; transform: scale(.95) translateY(4px); }
  to   { opacity:1; transform: scale(1) translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .popup { animation: none; }
}

.header { display:flex; align-items:center; gap:8px; margin-bottom:8px; }
.element-icon {
  display:grid; place-items:center; flex:0 0 26px; height:26px;
  border-radius:7px; background:var(--bg2); color:var(--muted);
}
.element-icon.framework { background:var(--framework-bg); }
.element-icon svg { max-width:18px; max-height:16px; }
.el-tag {
  flex:1; min-width:0; color:var(--text); font:12px ui-monospace,monospace;
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
}
.el-tag.component-name { font-weight:600; }
.close-btn {
  flex:0 0 24px; height:24px;
  background:none; border:none; color:var(--muted); cursor:pointer;
  font-size:19px; line-height:1; padding:0; border-radius:7px;
}
.close-btn:hover { color:var(--text); background:var(--bg2); }

.note-tools { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; margin-bottom:8px; }
.note-tools button {
  display:flex; justify-content:center; align-items:center; gap:6px;
  min-height:30px; padding:5px 6px; border:1px solid var(--border); border-radius:8px;
  background:var(--bg2); color:var(--text); font-family:inherit;
  font-size:12px; font-weight:500; cursor:pointer;
}
.note-tools button:enabled:hover { border-color:var(--accent); }
.note-tools button:disabled { opacity:.65; cursor:wait; }
.note-tools svg { color:var(--muted); flex:none; }
#dictate svg { color:var(--accent); }
#dictate[aria-pressed=true] { color:#fff; background:#be123c; border-color:transparent; }
#dictate[aria-pressed=true] svg { color:inherit; }
#elapsed { font-variant-numeric:tabular-nums; }
#elapsed:empty, .voice-message:has(#voice-status:empty) { display:none; }
.voice-message { display:flex; align-items:center; gap:6px; margin-bottom:8px; color:var(--muted); font-size:12px; }
#voice-setup { flex:none; border:none; font:inherit; cursor:pointer; padding:4px; color:var(--accent); background:none; }
.screenshot-preview {
  margin-bottom:8px;
  position: relative; border-radius: 6px; overflow: hidden;
  border: 1px solid var(--border);
}
.screenshot-preview img {
  display: block; width: 100%; max-height: 180px;
  object-fit: contain; background: var(--bg2);
}
.saved-screenshot { padding:7px 30px 7px 9px; font-size:12px; color:var(--muted); }
.screenshot-remove {
  position: absolute; top: 4px; right: 4px;
  width: 20px; height: 20px; border-radius: 50%; border: none;
  background: rgba(0,0,0,.6); color: #fff; font-size: 12px;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  padding: 0;
}
.screenshot-remove:hover { background: #ef4444; }

textarea {
  display:block;
  width:100%; min-height:60px; resize:vertical;
  border:1px solid var(--border); border-radius:8px;
  background:var(--bg2); color:var(--text);
  font-family:inherit; font-size:13px; line-height:1.45; padding:7px 9px;
  outline:none; margin-bottom:8px;
}
textarea:focus { border-color:color-mix(in srgb, var(--accent) 70%, var(--border)); }
textarea::placeholder { color:var(--muted); }

.actions { display:flex; gap:6px; }

.btn-secondary {
  padding:6px 16px; border-radius:6px; border:1px solid var(--border);
  background:transparent; color:var(--muted); font-size:12px;
  font-family:inherit; cursor:pointer;
}
.btn-secondary:hover { border-color:var(--muted); color:var(--text); }

.btn-primary {
  margin-left:auto; padding:6px 16px; border-radius:6px; border:none;
  background:var(--accent); color:#fff;
  font-size:12px; font-weight:600; font-family:inherit; cursor:pointer;
}
.btn-primary:hover { background:var(--accent-h); }
.btn-primary:disabled { opacity:.5; cursor:not-allowed; }
  `;

  const GLOBAL_CSS = `
body.va-annotating, body.va-annotating * { cursor: crosshair !important; }
.va-marker {
  position: absolute; z-index: ${Z_MARKERS};
  width: 24px; height: 24px; border-radius: 50%;
  background: #6366f1; color: #fff;
  font: 700 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; box-shadow: 0 2px 8px rgba(99,102,241,.4);
  transition: transform .15s; pointer-events: all; user-select: none;
}
.va-marker:hover { transform: scale(1.15); }
.va-marker.has-screenshot { background: #22c55e; box-shadow: 0 2px 8px rgba(34,197,94,.4); }
`;

  // ─── Icons ───────────────────────────────────────────────────────────

  const ICONS = {
    annotate: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>`,
    screenshot: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
    copy: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    check: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    clear: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
    minimize: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 13 12 18 17 13"/><line x1="12" y1="6" x2="12" y2="18"/></svg>`,
    logo: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>`,
    code: `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16"/></svg>`,
    // Framework marks from vuejs/art and the Nuxt Design Kit.
    vue: `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 196.32 170.02">
      <path fill="#42b883" d="M120.83 0L98.16 39.26 75.49 0H0l98.16 170.02L196.32 0h-75.49z"/>
      <path fill="#35495e" d="M120.83 0L98.16 39.26 75.49 0H39.26l58.9 102.01L157.06 0h-36.23z"/>
    </svg>`,
    nuxt: `<svg aria-hidden="true" width="23" height="19" viewBox="44 115 424 283">
      <path fill="#00DC82" d="M281.44 397.667H438.32C443.326 397.667 448.118 395.908 452.453 393.427C456.789 390.946 461.258 387.831 463.76 383.533C466.262 379.236 468.002 374.36 468 369.399C467.998 364.437 466.266 359.563 463.76 355.268L357.76 172.947C355.258 168.65 352.201 165.534 347.867 163.053C343.532 160.573 337.325 158.813 332.32 158.813C327.315 158.813 322.521 160.573 318.187 163.053C313.852 165.534 310.795 168.65 308.293 172.947L281.44 219.587L227.733 129.13C225.229 124.834 222.176 120.307 217.84 117.827C213.504 115.346 208.713 115 203.707 115C198.701 115 193.909 115.346 189.573 117.827C185.238 120.307 180.771 124.834 178.267 129.13L46.8267 355.268C44.3208 359.563 44.0022 364.437 44 369.399C43.9978 374.36 44.3246 379.235 46.8267 383.533C49.3288 387.83 53.7979 390.946 58.1333 393.427C62.4688 395.908 67.2603 397.667 72.2667 397.667H171.2C210.401 397.667 238.934 380.082 258.827 346.787L306.88 263.4L332.32 219.587L410.053 352.44H306.88L281.44 397.667ZM169.787 352.44H100.533L203.707 174.36L256 263.4L221.361 323.784C208.151 345.387 193.089 352.44 169.787 352.44Z"/>
    </svg>`,
    camera: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
    console: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
    grip: `<svg width="16" height="6" viewBox="0 0 16 6" fill="currentColor"><circle cx="4" cy="1.5" r="1.2"/><circle cx="8" cy="1.5" r="1.2"/><circle cx="12" cy="1.5" r="1.2"/><circle cx="4" cy="4.5" r="1.2"/><circle cx="8" cy="4.5" r="1.2"/><circle cx="12" cy="4.5" r="1.2"/></svg>`,
  };

  // ─── Message Handling ────────────────────────────────────────────────

  if (isTop) chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "TOGGLE_TOOLBAR") toggleToolbar();
    if (msg.type === "SHOW_TOOLBAR") { if (!toolbarVisible) showToolbar(); }
    if (msg.type === "HIDE_TOOLBAR") hideToolbar();
    if (msg.type === "PING") sendResponse("PONG");
    if (msg.type === "GET_STATE") sendResponse({ toolbarVisible });
  });

  // ─── Toolbar ─────────────────────────────────────────────────────────

  function toggleToolbar() {
    if (!toolbarVisible) showToolbar();
    if (!isAnnotating) toggleAnnotateMode();
  }

  function ensurePicker() {
    // Global styles
    if (!globalStyleEl) {
      globalStyleEl = document.createElement("style");
      globalStyleEl.id = "va-global";
      globalStyleEl.textContent = isTop ? GLOBAL_CSS : "body.va-annotating, body.va-annotating * { cursor: crosshair !important; }";
      document.head.appendChild(globalStyleEl);
    }

    // Highlight overlay
    if (!highlightEl) {
      highlightEl = document.createElement("div");
      highlightEl.setAttribute("data-va", "highlight");
      Object.assign(highlightEl.style, {
        position: "fixed", pointerEvents: "none", zIndex: Z_HIGHLIGHT, boxSizing: "border-box",
        border: "2px solid rgba(99,102,241,0.7)", background: "rgba(99,102,241,0.08)",
        borderRadius: "3px", transition: "all 0.06s ease", display: "none",
      });
      document.body.appendChild(highlightEl);
    }

    // Tooltip
    if (!tooltipEl) {
      tooltipEl = document.createElement("div");
      tooltipEl.setAttribute("data-va", "tooltip");
      Object.assign(tooltipEl.style, {
        position: "fixed", pointerEvents: "none", zIndex: Z_POPUP,
        background: "#1c1c1e", color: "#f4f4f5", padding: "5px 10px",
        borderRadius: "6px", font: "12px ui-monospace, monospace",
        boxShadow: "0 2px 8px rgba(0,0,0,.5)", display: "none", maxWidth: "400px",
      });
      document.body.appendChild(tooltipEl);
    }
  }

  function showToolbar() {
    if (toolbarVisible) return;
    toolbarVisible = true;
    ensurePicker();

    // Markers
    if (!markersContainer) {
      markersContainer = document.createElement("div");
      markersContainer.setAttribute("data-va", "markers");
      Object.assign(markersContainer.style, {
        position: "absolute", top: "0", left: "0", width: "0", height: "0",
        overflow: "visible", pointerEvents: "none", zIndex: Z_MARKERS,
      });
      document.body.appendChild(markersContainer);
    }

    // Toolbar (Shadow DOM)
    if (!toolbarHost) {
      toolbarHost = document.createElement("div");
      toolbarHost.setAttribute("data-va", "toolbar");
      toolbarShadow = toolbarHost.attachShadow({ mode: "open" });

      const style = document.createElement("style");
      style.textContent = TOOLBAR_CSS;
      toolbarShadow.appendChild(style);

      const wrapper = document.createElement("div");
      wrapper.className = minimized ? "minimized" : "";
      wrapper.id = "va-wrap";

      const bar = document.createElement("div");
      bar.className = "toolbar";

      const drag = document.createElement("div");
      drag.className = "drag-handle";
      drag.innerHTML = ICONS.grip;
      bar.appendChild(drag);

      annotateBtn = makeBtn(ICONS.annotate, `Annotate (${IS_MAC ? "⌘" : "Ctrl"}+Shift+.)`, () => toggleAnnotateMode());
      copyBtn = makeBtn(ICONS.copy, "Copy as markdown", () => copyMarkdown());
      consoleBtn = makeBtn(ICONS.console, "Copy console logs", () => copyConsoleLogs());
      const clearBtn = makeBtn(ICONS.clear, "Clear all (X)", () => clearAll());
      clearBtn.classList.add("danger");
      const historyBtn = makeBtn("↶", "Restore a copied batch", () => showHistory(historyBtn));
      const minBtn = makeBtn(ICONS.minimize, "Minimize", () => setMinimized(true));

      bar.append(annotateBtn, mkDiv(), copyBtn, historyBtn, consoleBtn, mkDiv(), clearBtn, mkDiv(), minBtn);

      // FAB
      const fab = document.createElement("button");
      fab.className = "fab";
      fab.title = "Open Visual Annotator";
      fab.innerHTML = ICONS.logo;
      fab.addEventListener("click", (e) => { e.stopPropagation(); setMinimized(false); });

      wrapper.append(bar, fab);
      toolbarShadow.appendChild(wrapper);

      Object.assign(toolbarHost.style, {
        position: "fixed", zIndex: Z_TOOLBAR,
        bottom: "16px", right: "16px", top: "auto", left: "auto",
      });

      setupDrag(drag);

      toolbarHost.addEventListener("click", (e) => e.stopPropagation());
      toolbarHost.addEventListener("mousedown", (e) => e.stopPropagation());
      toolbarHost.addEventListener("pointerdown", (e) => e.stopPropagation());

      document.body.appendChild(toolbarHost);
    }

    toolbarHost.style.display = "";
    syncMarkers();
  }

  function hideToolbar() {
    if (!toolbarVisible) return;
    toolbarVisible = false;
    if (isAnnotating) toggleAnnotateMode();
    if (toolbarHost) toolbarHost.style.display = "none";
    if (highlightEl) highlightEl.style.display = "none";
    if (tooltipEl) tooltipEl.style.display = "none";
    markersContainer?.replaceChildren();
    markerByNote.clear();
    closePopup();
  }

  function makeBtn(icon, tip, onClick) {
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.setAttribute("data-tip", tip);
    btn.innerHTML = icon;
    btn.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    return btn;
  }

  function mkDiv() {
    const d = document.createElement("div");
    d.className = "divider";
    return d;
  }

  function setMinimized(v) {
    if (minimized === v || !toolbarHost) return;
    const wrap = toolbarShadow?.getElementById("va-wrap");
    if (!wrap) return;
    // Dragging uses top/left. Re-anchor to the current bottom/right before
    // changing height, so collapsing never jumps to the top of the bar.
    const rect = toolbarHost.getBoundingClientRect();
    Object.assign(toolbarHost.style, {
      top: "auto", left: "auto",
      bottom: `${Math.max(8, window.innerHeight - rect.bottom)}px`,
      right: `${Math.max(8, window.innerWidth - rect.right)}px`,
    });
    closeHistory?.(false);
    if (v) {
      if (isAnnotating) toggleAnnotateMode();
      closePopup();
    }
    minimized = v;
    wrap.className = v ? "minimized" : "";
    // Keep the expanded bar within the viewport after a resize while collapsed.
    const expanded = toolbarHost.getBoundingClientRect();
    if (expanded.top < 8) toolbarHost.style.bottom = `${Math.max(8, window.innerHeight - expanded.height - 8)}px`;
    updateFabBadge();
    toolbarShadow.querySelector(v ? ".fab" : ".btn")?.focus({ preventScroll: true });
  }

  function updateFabBadge() {
    if (!toolbarShadow) return;
    const fab = toolbarShadow.querySelector(".fab");
    if (!fab) return;
    let badge = fab.querySelector(".fab-badge");
    if (annotations.length > 0 && minimized) {
      if (!badge) { badge = document.createElement("span"); badge.className = "fab-badge"; fab.appendChild(badge); }
      badge.textContent = annotations.length > 99 ? "99+" : String(annotations.length);
    } else {
      badge?.remove();
    }
  }

  function updateBadge() {
    if (!annotateBtn) return;
    let badge = annotateBtn.querySelector(".badge");
    if (annotations.length > 0) {
      if (!badge) { badge = document.createElement("span"); badge.className = "badge"; annotateBtn.appendChild(badge); }
      badge.textContent = annotations.length > 99 ? "99+" : String(annotations.length);
    } else {
      badge?.remove();
    }
  }

  function setupDrag(handle) {
    handle.addEventListener("mousedown", (e) => {
      dragging = true;
      const rect = toolbarHost.getBoundingClientRect();
      dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      e.preventDefault();
    });
    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      Object.assign(toolbarHost.style, {
        left: `${e.clientX - dragOffset.x}px`, top: `${e.clientY - dragOffset.y}px`,
        right: "auto", bottom: "auto",
      });
    });
    document.addEventListener("mouseup", () => { dragging = false; });
  }

  // ─── Annotate Mode ──────────────────────────────────────────────────

  function toggleAnnotateMode() {
    setAnnotateMode(!isAnnotating);
    publishState();
  }

  function clearHover() {
    hoverStack = [];
    hideHighlight();
    hideTooltip();
  }

  function onMouseOut(e) {
    if (!e.relatedTarget || e.relatedTarget.tagName === "IFRAME") clearHover();
  }

  function setAnnotateMode(enabled) {
    if (enabled === isAnnotating) return;
    if (enabled) ensurePicker();
    isAnnotating = enabled;
    annotateBtn?.classList.toggle("active", isAnnotating);
    document.body.classList.toggle("va-annotating", isAnnotating);

    if (isAnnotating) {
      document.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mouseout", onMouseOut, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("wheel", onWheel, { passive: false, capture: true });
      document.addEventListener("keydown", onAnnotateKeyDown, true);
    } else {
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("wheel", onWheel, { capture: true });
      document.removeEventListener("keydown", onAnnotateKeyDown, true);
      clearHover();
    }
  }

  function onMouseMove(e) {
    if (popupHost || frameBlocked) return;
    if (isOurs(e.target)) return clearHover();

    highlightEl.style.display = "none";
    const el = document.elementFromPoint(e.clientX, e.clientY);
    highlightEl.style.display = "";

    if (!el || el === document.body || el === document.documentElement || isOurs(el)
        || el.tagName === "IFRAME" || el.tagName === "FRAME") return clearHover();

    hoverStack = [];
    let cur = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (!isOurs(cur)) hoverStack.push(cur);
      cur = cur.parentElement;
    }
    stackIdx = 0;

    showHighlight(hoverStack[0]);
    showTooltip(hoverStack[0], e.clientX, e.clientY);
  }

  function onWheel(e) {
    if (!hoverStack.length || isOurs(e.target)) return;
    if (!e.altKey) return;
    e.preventDefault(); e.stopPropagation();
    stackIdx = e.deltaY > 0
      ? Math.min(stackIdx + 1, hoverStack.length - 1)
      : Math.max(stackIdx - 1, 0);
    showHighlight(hoverStack[stackIdx]);
    showTooltip(hoverStack[stackIdx], e.clientX, e.clientY);
  }

  function onClick(e) {
    if (!e.isTrusted || isOurs(e.target) || popupHost || frameBlocked || !isContextValid()) return;
    e.preventDefault(); e.stopPropagation();

    const el = hoverStack[0] === e.target ? hoverStack[stackIdx] : e.target;
    clearHover();
    if (!el || el === document.body || el === document.documentElement) return;
    if (!isTop) {
      const pick = { ...describeElement(el), rect: el.getBoundingClientRect().toJSON(), frames: [] };
      getComponentContext(el).then(componentContext => {
        if (isAnnotating && !frameBlocked && el.isConnected) bridge.pick({ ...pick, componentContext }, el);
      });
      return;
    }
    const existing = annotations.find((a) => a.element === el);
    showPopup(el, existing || null, autoDictationEnabled);
  }

  function onAnnotateKeyDown(e) {
    if (e.key === "Escape" && e.isTrusted) {
      if (!isTop) bridge.action("escape");
      else if (popupHost) closePopup();
      else toggleAnnotateMode();
      e.preventDefault();
    }
  }

  // ─── Highlight & Tooltip ─────────────────────────────────────────────

  function showHighlight(el) {
    if (!el || !highlightEl) return;
    const r = el.getBoundingClientRect();
    Object.assign(highlightEl.style, {
      display: "block", left: `${r.left}px`, top: `${r.top}px`,
      width: `${r.width}px`, height: `${r.height}px`,
    });
  }
  function hideHighlight() { if (highlightEl) highlightEl.style.display = "none"; }

  function showTooltip(el, mx, my) {
    if (!el || !tooltipEl) return;
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `<span style="color:#f0c674">#${esc(el.id)}</span>` : "";
    const cls = el.classList.length
      ? `<span style="color:#5f87ff">.${esc(Array.from(el.classList).slice(0, 3).join("."))}</span>` : "";
    const size = `<span style="color:#666;margin-left:8px">${Math.round(r.width)}×${Math.round(r.height)}</span>`;
    const hint = hoverStack.length > 1
      ? `<span style="color:#6366f1;font-size:11px;display:block;margin-top:3px">${IS_MAC ? "⌥" : "Alt"}+scroll ${stackIdx + 1}/${hoverStack.length}</span>` : "";
    tooltipEl.innerHTML = `<span style="color:#cc6666">${tag}</span>${id}${cls}${size}${hint}`;
    tooltipEl.style.display = "";

    let tx = mx + 15, ty = my + 15;
    const tr = tooltipEl.getBoundingClientRect();
    if (tx + tr.width > window.innerWidth - 10) tx = mx - tr.width - 10;
    if (ty + tr.height > window.innerHeight - 10) ty = my - tr.height - 10;
    tooltipEl.style.left = tx + "px"; tooltipEl.style.top = ty + "px";
  }
  function hideTooltip() { if (tooltipEl) tooltipEl.style.display = "none"; }

  // ─── Annotation Popup ───────────────────────────────────────────────

  let currentScreenshot = null;   // base64 for popup preview
  let currentScreenshotPath = null; // saved file path

  function bindDictation(shadow, save) {
    const input = shadow.querySelector("#comment");
    const button = shadow.querySelector("#dictate");
    const status = shadow.querySelector("#voice-status");
    const setup = shadow.querySelector("#voice-setup");
    const elapsed = shadow.querySelector("#elapsed");
    const submit = shadow.querySelector("#submit");
    const label = button.querySelector("span");
    const events = new AbortController();
    let port, timer, observer, saving = false, saveAfter = false;
    let before, after, partial;

    function reset(message = "", needsSetup = false) {
      port?.disconnect();
      port = null;
      observer?.disconnect();
      clearInterval(timer);
      input.readOnly = false;
      button.disabled = submit.disabled = false;
      button.setAttribute("aria-pressed", "false");
      label.textContent = "Transcribe";
      elapsed.textContent = "";
      status.textContent = message;
      setup.hidden = !needsSetup;
      saveAfter = false;
    }
    function render(text) {
      const prefix = before && !/\s$/.test(before) ? " " : "";
      const suffix = after && !/^\s/.test(after) ? " " : "";
      input.value = before + prefix + text + suffix + after;
      const caret = before.length + prefix.length + text.length;
      input.setSelectionRange(caret, caret);
      input.scrollTop = input.scrollHeight;
    }
    function finish() {
      if (!port || button.disabled) return;
      button.disabled = true;
      clearInterval(timer);
      elapsed.textContent = "";
      label.textContent = "Finishing…";
      port.postMessage({ type: "stop" });
    }
    function submitNote() {
      if (saving || saveAfter) return;
      if (port) {
        saveAfter = submit.disabled = true;
        finish();
      } else {
        saving = submit.disabled = true;
        button.disabled = true;
        save();
      }
    }
    function start() {
      if (port || saving || document.hidden || !shadow.host.isConnected) return;
      if (!isContextValid()) return reset("Reload the page to dictate.");
      const initial = input.value;
      before = initial.slice(0, input.selectionStart);
      after = initial.slice(input.selectionEnd);
      partial = "";
      setup.hidden = true;
      button.disabled = submit.disabled = input.readOnly = true;
      status.textContent = "";
      label.textContent = "Starting…";
      input.focus({ preventScroll: true });
      const session = chrome.runtime.connect({ name: "dictation" });
      port = session;
      observer = new MutationObserver(() => {
        if (!shadow.host.isConnected) closePopup();
      });
      observer.observe(document, { childList: true, subtree: true });
      session.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === session) reset("Dictation interrupted.");
      });
      session.onMessage.addListener(msg => {
        if (session !== port) return;
        if (msg.type === "listening") {
          button.disabled = false;
          submit.disabled = saveAfter;
          button.setAttribute("aria-pressed", "true");
          label.textContent = "Stop";
          if (saveAfter) return finish();
          const startTime = Date.now();
          const tick = () => {
            const seconds = Math.floor((Date.now() - startTime) / 1000);
            elapsed.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
          };
          tick();
          timer = setInterval(tick, 1000);
        } else if (msg.type === "finishing") {
          clearInterval(timer);
          button.disabled = true;
          elapsed.textContent = "";
          label.textContent = "Finishing…";
        } else if (msg.type === "delta") {
          partial += msg.text;
          render(partial.trim());
        } else if (msg.type === "final") {
          const shouldSave = saveAfter;
          render(msg.text);
          reset();
          if (shouldSave) submitNote();
          else input.focus({ preventScroll: true });
        } else if (msg.type === "error") {
          reset(msg.message, msg.setup);
          input.focus({ preventScroll: true });
        }
      });
    }
    button.onclick = event => {
      if (!event.isTrusted) return;
      if (port) { finish(); input.focus({ preventScroll: true }); }
      else start();
    };
    setup.onclick = event => {
      if (event.isTrusted) chrome.runtime.sendMessage({ type: "DICTATION_SETUP" });
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && port) reset("Dictation stopped. Review your note.");
    }, { signal: events.signal });
    window.addEventListener("pagehide", () => reset(), { signal: events.signal });
    return { start, submitNote, destroy() { events.abort(); reset(); } };
  }

  function showPopup(el, existing, autoStart = false, frameTarget = null) {
    closePopup(false);
    popupFrame = frameTarget;
    const targetRect = () => el ? el.getBoundingClientRect() : DOMRect.fromRect(frameTarget.rect);
    currentScreenshot = existing?.screenshot || null;
    currentScreenshotPath = existing?.screenshotPath || null;

    popupHost = document.createElement("div");
    popupHost.setAttribute("data-va", "popup");
    // Keep the popup inside the modal's DOM subtree so focus traps and
    // dismissable layers treat annotation controls as inside interactions.
    const anchor = el || document.querySelector(frameTarget.frames[0].selector);
    const modal = anchor?.closest('dialog, [role="dialog"], [role="alertdialog"]');
    const popupParent = modal || document.body;
    popupHost.style.pointerEvents = "auto";
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "focusin", "focusout"]) {
      popupHost.addEventListener(type, (event) => event.stopPropagation());
    }
    const shadow = popupHost.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = POPUP_CSS;
    shadow.appendChild(style);

    const tag = el ? el.tagName.toLowerCase() : frameTarget.tag;
    const id = el ? el.id : frameTarget.idAttr;
    const classes = el ? Array.from(el.classList) : frameTarget.classes;
    const label = `<${tag}${id ? "#" + id : ""}${classes.length ? "." + classes.slice(0, 2).join(".") : ""}>`;

    const comment = existing?.comment || "";

    const popup = document.createElement("div");
    popup.className = "popup";
    popup.innerHTML = `
      <div class="header">
        <span class="element-icon" title="HTML element">${ICONS.code}</span>
        <span class="el-tag" title="${esc(label)}">${esc(label)}</span>
        <button class="close-btn" id="close" aria-label="Close annotation">×</button>
      </div>
      <textarea id="comment" aria-label="Comment" placeholder="Add a comment…" title="Enter to add · ${IS_MAC ? "⌘" : "Ctrl"}+Enter for a new line">${esc(comment)}</textarea>
      <div class="note-tools">
        <button id="dictate" aria-pressed="false" title="Transcribe microphone audio with OpenAI">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6"/></svg>
          <span>Transcribe</span><span id="elapsed" aria-hidden="true"></span>
        </button>
        <button id="ss-capture">${ICONS.camera} Screenshot</button>
      </div>
      <div class="voice-message">
        <span id="voice-status" role="status"></span>
        <button id="voice-setup" hidden>Setup ↗</button>
      </div>
      <div id="ss-slot"></div>
      <div class="actions">
        <button class="btn-secondary" id="cancel">Cancel</button>
        ${existing ? `<button class="btn-secondary" id="remove" style="color:#ef4444;border-color:#ef4444;">Remove</button>` : ""}
        <button class="btn-primary" id="submit">${existing ? "Update" : "Add"}</button>
      </div>
    `;
    shadow.appendChild(popup);

    const q = (s) => shadow.querySelector(s);
    const componentContext = el ? getComponentContext(el) : Promise.resolve(frameTarget.componentContext);
    componentContext.then((context) => {
      if (!context || popupHost !== shadow.host) return;
      const icon = q(".element-icon");
      icon.innerHTML = context.isNuxt ? ICONS.nuxt : ICONS.vue;
      icon.title = context.isNuxt ? "Nuxt" : context.framework;
      icon.classList.add("framework");
      const component = getNamedComponent(context);
      if (component) {
        const heading = q(".el-tag");
        heading.textContent = `<${component.name}/>`;
        heading.title = `${heading.textContent} · ${label}`;
        heading.classList.add("component-name");
      }
    });
    let pendingScreenshot;
    const voice = bindDictation(shadow, async () => {
      q("#ss-capture").disabled = true;
      if (pendingScreenshot) await pendingScreenshot;
      if (popupHost === shadow.host) await submitAnnotation(el, existing, shadow, componentContext);
    });
    dictation = voice;
    const submit = voice.submitNote;

    // Screenshot slot rendering
    function renderScreenshotSlot() {
      const slot = q("#ss-slot");
      const attached = currentScreenshot || currentScreenshotPath;
      q("#ss-capture").title = attached ? "Retake screenshot" : "Screenshot";
      if (attached) {
        slot.innerHTML = `<div class="screenshot-preview"><button class="screenshot-remove" id="ss-remove" aria-label="Remove screenshot">×</button></div>`;
        const preview = q(".screenshot-preview");
        if (currentScreenshot) {
          const image = new Image();
          image.src = currentScreenshot;
          preview.prepend(image);
        } else {
          preview.classList.add("saved-screenshot");
          preview.prepend("Screenshot saved");
        }
        q("#ss-remove").addEventListener("click", () => {
          currentScreenshot = currentScreenshotPath = null;
          renderScreenshotSlot();
          focusComment();
        });
      } else {
        slot.replaceChildren();
      }
    }
    q("#ss-capture").addEventListener("click", () => takeScreenshot());
    async function takeScreenshot(onVisible) {
      if (frameTarget && (frameTarget.url !== location.href || frameTarget.unavailable)) {
        q("#voice-status").textContent = "Return to the selected element to capture it.";
        return;
      }
      q("#ss-capture").disabled = true;
      shadow.host.style.visibility = "hidden";
      const dataUrl = await captureScreenshot(targetRect);
      if (popupHost !== shadow.host) return;
      shadow.host.style.visibility = "";
      focusComment();
      if (dataUrl) {
        currentScreenshot = dataUrl;
        currentScreenshotPath = null;
        pendingScreenshot = saveScreenshotFile(dataUrl).then(path => {
          if (popupHost === shadow.host && currentScreenshot === dataUrl) currentScreenshotPath = path;
        });
        renderScreenshotSlot();
      }
      onVisible?.();
      await pendingScreenshot;
      q("#ss-capture").disabled = false;
    }
    renderScreenshotSlot();

    // Wire events
    q("#close").addEventListener("click", closePopup);
    q("#cancel").addEventListener("click", closePopup);
    q("#submit").addEventListener("click", submit);

    if (q("#remove")) q("#remove").addEventListener("click", async () => {
      await annotationsReady;
      annotations = annotations.filter((a) => a !== existing);
      saveAnnotations();
      closePopup(); syncMarkers(); updateBadge(); updateFabBadge();
    });

    popup.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing && e.target === q("#comment")) {
        if (e.metaKey || e.ctrlKey) {
          if (e.target.readOnly) return;
          e.preventDefault();
          const input = e.target;
          input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (!e.shiftKey && !e.altKey) {
          e.preventDefault();
          submit();
        }
      }
      if (e.key === "Escape" && popupHost === shadow.host) { closePopup(); e.stopPropagation(); }
      e.stopPropagation();
    });

    publishState();
    // Position popup near element
    const rect = targetRect();
    let px = rect.right + 12;
    let py = Math.max(8, rect.top);
    if (px + 340 > window.innerWidth) px = Math.max(8, rect.left - 340);
    if (py + 420 > window.innerHeight) py = Math.max(8, window.innerHeight - 420);
    Object.assign(popupHost.style, { position: "fixed", zIndex: Z_POPUP, left: `${px}px`, top: `${py}px` });

    popupParent.appendChild(popupHost);
    // A manual popover escapes modal transforms/clipping and native dialog's
    // top layer without adding a backdrop or closing on outside clicks.
    if (typeof popupHost.showPopover === "function") {
      popupHost.setAttribute("popover", "manual");
      Object.assign(popupHost.style, { margin: "0", padding: "0", border: "0", overflow: "visible", background: "transparent" });
      popupHost.showPopover();
    }
    const openedPopup = popupHost;
    const focusComment = () => {
      if (popupHost === openedPopup) q("#comment")?.focus({ preventScroll: true });
    };
    focusComment();
    requestAnimationFrame(focusComment);
    // Never auto-start while the popup is hidden for a screenshot.
    const startIfEnabled = () => {
      if (!autoStart || !autoDictationEnabled || popupHost !== openedPopup) return;
      const input = q("#comment");
      input.setSelectionRange(input.value.length, input.value.length);
      voice.start();
    };
    if (autoScreenshotEnabled && !currentScreenshot && !currentScreenshotPath) takeScreenshot(startIfEnabled);
    else startIfEnabled();
  }

  function closePopup(notify = true) {
    dictation?.destroy();
    dictation = null;
    popupHost?.remove();
    popupHost = null;
    popupFrame = null;
    currentScreenshot = null;
    currentScreenshotPath = null;
    if (notify) publishState();
  }

  function describeElement(el) {
    return {
      selector: genSelector(el),
      tag: el.tagName.toLowerCase(),
      idAttr: el.id || null,
      classes: Array.from(el.classList),
      text: (el.textContent || "").slice(0, TEXT_MAX).trim().replace(/\s+/g, " "),
      accessibility: getAccessibilityContext(el),
      shopifySection: detectShopifySection(el),
      keyStyles: getKeyStyles(el),
    };
  }

  async function submitAnnotation(el, existing, shadow, contextPromise) {
    const comment = shadow.querySelector("#comment").value.trim();
    await annotationsReady;
    const componentContext = (await contextPromise) ?? existing?.componentContext ?? null;
    // The popup may have been dismissed while metadata was being read.
    if (popupHost !== shadow.host) return;
    const details = el ? describeElement(el) : popupFrame;
    const rect = el ? el.getBoundingClientRect() : details.rect;
    const note = existing || { id: nextId++, url: popupFrame?.url || location.href };
    Object.assign(note, {
      selector: details.selector, tag: details.tag, idAttr: details.idAttr,
      classes: details.classes, text: details.text, accessibility: details.accessibility,
      shopifySection: details.shopifySection, keyStyles: details.keyStyles,
      element: el, componentContext, comment,
      rect: {
        x: Math.round(rect.x + window.scrollX), y: Math.round(rect.y + window.scrollY),
        width: Math.round(rect.width), height: Math.round(rect.height),
      },
      screenshot: currentScreenshot, screenshotPath: currentScreenshotPath,
    });
    if (details.frames) note.frames = details.frames;
    if (!existing) annotations.push(note);

    saveAnnotations();
    closePopup();
    syncMarkers();
    updateBadge();
    updateFabBadge();
    if (autoCopyEnabled) copyMarkdown({ offerClear: false });
  }

  // ─── Frames and markers ──────────────────────────────────────────────

  function sameFrames(a, b) {
    return a?.length === b.length && a.every((f, index) =>
      f.selector === b[index].selector && f.url === b[index].url);
  }

  // Children need only the selectors to measure. Comments, screenshots and
  // the rest of the batch never leave the top document.
  function publishState(frameId) {
    if (!isTop) return;
    const targets = [];
    if (toolbarVisible) {
      for (const a of annotations) {
        if (a.frames && a.url === location.href) {
          targets.push({ id: a.id, selector: a.selector, url: a.frames.at(-1).url });
        }
      }
      if (popupFrame && popupFrame.url === location.href) {
        targets.push({ id: "popup", selector: popupFrame.selector, url: popupFrame.frames.at(-1).url });
      }
    }
    bridge.publish({ visible: toolbarVisible, active: isAnnotating, blocked: !!popupHost, targets }, frameId);
  }

  const bridge = createFrameBridge({
    selectorFor: genSelector,
    schedule: scheduleSyncMarkers,
    onState(state) {
      toolbarVisible = state.visible;
      frameBlocked = state.blocked;
      setAnnotateMode(state.active);
      if (frameBlocked) clearHover();
    },
    onAction(name, frameId) {
      if (!toolbarVisible) return;
      if (name === "ready") return publishState(frameId);
      if (name === "escape" && popupHost) closePopup();
      else if (name === "escape" && isAnnotating) toggleAnnotateMode();
      else if (name === "annotate" && !isAnnotating && !popupHost) toggleAnnotateMode();
    },
    onPick(pick) {
      if (!toolbarVisible || !isAnnotating || popupHost || document.hidden) return;
      clearHover();
      pick.url = location.href;
      const existing = annotations.find(a => a.url === pick.url &&
        pick.matchingIds.includes(a.id) && sameFrames(a.frames, pick.frames));
      showPopup(null, existing, autoDictationEnabled, pick);
    },
  });

  function syncMarkers() {
    const locations = bridge.refresh();
    if (!isTop || !markersContainer || !toolbarVisible) return;
    publishState();
    if (popupFrame) {
      const current = locations.find(l => l.id === "popup" && sameFrames(popupFrame.frames, l.frames));
      if (current) popupFrame.rect = current.rect;
      popupFrame.unavailable = !current;
    }
    const remaining = new Set(markerByNote.keys());

    annotations.forEach((a, i) => {
      if (pageKey(a.url) !== pageKey(location.href)) return;
      let r;
      if (a.frames) {
        const location = locations.find(l => l.id === a.id && sameFrames(a.frames, l.frames));
        if (!location) return;
        r = DOMRect.fromRect(location.rect);
      } else {
        if (!a.element || !document.contains(a.element)) {
          try { a.element = document.querySelector(a.selector); } catch { return; }
        }
        if (!a.element || isOurs(a.element)) return;
        r = a.element.getBoundingClientRect();
      }
      remaining.delete(a);
      let marker = markerByNote.get(a);
      if (!marker) {
        marker = document.createElement("div");
        marker.addEventListener("click", (e) => {
          e.stopPropagation();
          showPopup(a.element, a, false, a.frames ? { ...a, rect: marker.targetRect } : null);
        });
        markerByNote.set(a, marker);
        markersContainer.appendChild(marker);
      }
      marker.targetRect = r;
      marker.className = `va-marker${a.screenshot || a.screenshotPath ? " has-screenshot" : ""}`;
      if (marker.textContent !== String(i + 1)) marker.textContent = String(i + 1);
      marker.style.left = `${r.right + window.scrollX - 12}px`;
      marker.style.top = `${r.top + window.scrollY - 12}px`;
    });
    for (const note of remaining) {
      markerByNote.get(note).remove();
      markerByNote.delete(note);
    }
  }

  let syncTimer = null;
  function scheduleSyncMarkers() {
    if (syncTimer || (!(isTop && toolbarVisible) && !bridge.needsRefresh())) return;
    syncTimer = requestAnimationFrame(() => { syncTimer = null; syncMarkers(); });
  }
  window.addEventListener("scroll", scheduleSyncMarkers, true);
  window.addEventListener("resize", scheduleSyncMarkers);
  // SPAs can replace annotated elements without a document navigation.
  const pageObserver = new MutationObserver((mutations) => {
    if (mutations.some((m) => !isOurs(m.target))) scheduleSyncMarkers();
  });
  pageObserver.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", scheduleSyncMarkers);
  window.addEventListener("hashchange", scheduleSyncMarkers);
  window.navigation?.addEventListener("currententrychange", scheduleSyncMarkers);

  // ─── Shopify Section Detection ───────────────────────────────────────

  function detectShopifySection(el) {
    let cur = el;
    while (cur && cur !== document.documentElement) {
      if (cur.classList?.contains("shopify-section")) {
        const sectionClass = Array.from(cur.classList).find((c) => c.startsWith("shopify-section--"));
        const sectionName = sectionClass ? sectionClass.replace("shopify-section--", "") : null;
        return {
          id: cur.id || null,
          name: sectionName,
          file: sectionName ? `sections/${sectionName}.liquid` : null,
        };
      }
      cur = cur.parentElement;
    }
    return null;
  }

  // ─── Selector Generation ────────────────────────────────────────────

  function genSelector(el) {
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) return `#${el.id}`;
    for (const attr of ["data-testid", "data-test", "name"]) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      const sel = `${el.localName}[${attr}="${CSS.escape(value)}"]`;
      if (document.querySelectorAll(sel).length === 1) return sel;
    }
    if (el.classList.length) {
      const cls = Array.from(el.classList).filter((c) => /^[a-zA-Z][\w-]*$/.test(c));
      if (cls.length) {
        const sel = el.tagName.toLowerCase() + "." + cls.join(".");
        try { if (document.querySelectorAll(sel).length === 1) return sel; } catch {}
      }
    }
    const path = [];
    let cur = el;
    while (cur && cur !== document.body) {
      let part = cur.tagName.toLowerCase();
      if (cur.id && /^[a-zA-Z][\w-]*$/.test(cur.id)) { path.unshift(`#${cur.id}`); break; }
      const parent = cur.parentElement;
      if (parent) {
        const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(cur) + 1})`;
      }
      path.unshift(part);
      cur = parent;
    }
    return path.join(" > ");
  }

  // ─── Key Styles ──────────────────────────────────────────────────────

  const STYLE_DEFAULTS = {
    position: new Set(["static"]),
    overflow: new Set(["visible"]),
    zIndex: new Set(["auto"]),
    opacity: new Set(["1"]),
    backgroundColor: new Set(["rgba(0, 0, 0, 0)", "transparent"]),
    fontSize: new Set(["16px"]),
    fontWeight: new Set(["400", "normal"]),
  };

  function getKeyStyles(el) {
    const cs = window.getComputedStyle(el);
    const s = {};
    if (cs.display) s.display = cs.display;
    for (const [k, defs] of Object.entries(STYLE_DEFAULTS)) {
      const v = cs[k];
      if (v && !defs.has(v)) s[k] = v;
    }
    return s;
  }

  // ─── Screenshot ──────────────────────────────────────────────────────

  function isContextValid() {
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  async function captureScreenshot(targetRect) {
    if (!isContextValid()) {
      alert("Visual Annotator was updated. Please reload the page.");
      return null;
    }
    try {
      if (highlightEl) highlightEl.style.display = "none";
      if (tooltipEl) tooltipEl.style.display = "none";
      if (toolbarHost) toolbarHost.style.display = "none";
      if (markersContainer) markersContainer.style.display = "none";

      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const rect = targetRect();
      const resp = await chrome.runtime.sendMessage({ type: "CAPTURE_SCREENSHOT" });
      if (!resp?.dataUrl) throw new Error("No screenshot");

      const cropped = await cropToElement(resp.dataUrl, rect);

      if (toolbarHost) toolbarHost.style.display = "";
      if (markersContainer) markersContainer.style.display = "";
      return cropped;
    } catch (err) {
      console.error("[visual-annotator] Screenshot failed:", err);
      if (toolbarHost) toolbarHost.style.display = "";
      if (markersContainer) markersContainer.style.display = "";
      return null;
    }
  }

  function cropToElement(dataUrl, r) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const dpr = img.naturalWidth / window.innerWidth;
        const pad = 20;
        const x1 = Math.max(0, r.left - pad), y1 = Math.max(0, r.top - pad);
        const x2 = Math.min(window.innerWidth, r.right + pad);
        const y2 = Math.min(window.innerHeight, r.bottom + pad);
        const w = Math.max(1, (x2 - x1) * dpr), h = Math.max(1, (y2 - y1) * dpr);
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) { resolve(dataUrl); return; }
        ctx.drawImage(img, x1 * dpr, y1 * dpr, w, h, 0, 0, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  // ─── Save Screenshot File ────────────────────────────────────────────

  function saveScreenshotFile(dataUrl) {
    if (!isContextValid()) return Promise.resolve(null);
    const loc = window.location;
    const isLocalhost = /^localhost$|^127\.|^\[::1\]/.test(loc.hostname);
    let slug;
    if (isLocalhost) {
      slug = (loc.host + loc.pathname).replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
    } else {
      slug = (loc.hostname + loc.pathname).replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
    }
    slug = slug.slice(0, 60);
    const filename = `visual-annotator/${slug}-${Date.now()}.png`;
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "SAVE_SCREENSHOT", dataUrl, filename }, (resp) => {
        resolve(resp?.path || null);
      });
    });
  }

  // ─── Copy Markdown ──────────────────────────────────────────────────

  function exportMarkdown() {
    const vw = window.innerWidth, vh = window.innerHeight;

    let md = `# Visual Feedback — ${document.title}\n`;
    md += `**Viewport:** ${vw}×${vh}\n\n`;

    if (!annotations.length) { md += "*No annotations*\n"; return md; }

    md += `---\n\n`;

    annotations.forEach((a, i) => {
      const component = getNamedComponent(a.componentContext);
      const elementLabel = a.idAttr ? `#${a.idAttr}` : `${a.tag}${a.classes[0] ? "." + a.classes[0] : ""}`;
      md += `## ${i + 1}. \`${component?.name || elementLabel}\`\n\n`;
      if (a.comment) md += `- **Comment:** ${a.comment}\n`;
      if (component) {
        if (component.file) md += `- **Component file:** \`${component.file}\`\n`;
        const components = a.componentContext.components;
        const parent = components.slice(components.indexOf(component) + 1).find((item) => item.file);
        if (parent) md += `- **Parent component:** ${parent.name} (${parent.file})\n`;
      }
      if (a.accessibility && Object.keys(a.accessibility).length) {
        md += `- **Element attributes:** ${JSON.stringify(a.accessibility)}\n`;
      }
      if (a.shopifySection?.file) md += `- **Shopify Section:** \`${a.shopifySection.file}\`\n`;
      if (a.url) md += `- **URL:** ${a.url}\n`;
      for (const frame of a.frames || []) {
        md += `- **Iframe:** \`${frame.selector}\` (${frame.url})\n`;
      }
      md += `- **Element:** \`<${a.tag}${a.idAttr ? ` id="${a.idAttr}"` : ""}${a.classes.length ? ` class="${a.classes.join(" ")}"` : ""}>\`\n`;
      md += `- **Selector:** \`${a.selector}\`\n`;
      if (a.text) md += `- **Text:** "${a.text.slice(0, 100)}${a.text.length > 100 ? "..." : ""}"\n`;
      md += `- **Bounding Box:** ${a.rect.width}×${a.rect.height} at (${a.rect.x}, ${a.rect.y})\n`;
      if (a.keyStyles && Object.keys(a.keyStyles).length) {
        md += `- **Styles:** ${Object.entries(a.keyStyles).map(([k, v]) => `${k}: ${v}`).join(", ")}\n`;
      }
      if (a.screenshotPath) md += `- **Screenshot:** ![screenshot-${i + 1}](${a.screenshotPath})\n`;
      else if (a.screenshot) md += `- **Screenshot:** [image attached]\n`;
      md += `\n---\n\n`;
    });

    return md;
  }

  async function copyMarkdown({ offerClear = true } = {}) {
    if (copyingAnnotations) return;
    copyingAnnotations = true;
    try {
      await performCopyMarkdown(offerClear);
    } finally {
      copyingAnnotations = false;
    }
  }

  async function performCopyMarkdown(offerClear) {
    await annotationsReady;
    const copiedAnnotations = annotations.slice();
    const md = exportMarkdown();
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = md; ta.style.cssText = "position:fixed;left:-9999px;top:-9999px";
      let copied = false;
      try {
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
      } finally {
        ta.remove();
      }
      if (!copied) {
        alert("Copy failed. Your annotations have been kept. Please try again.");
        return;
      }
    }
    if (copyBtn) {
      copyBtn.innerHTML = ICONS.check;
      setTimeout(() => { copyBtn.innerHTML = ICONS.copy; }, 1500);
    }
    if (offerClear && copiedAnnotations.length) {
      try {
        const stored = await chrome.storage.local.get(historyKey);
        const history = stored[historyKey] || [];
        const serialize = (items) => items.map(({ element, ...a }) => ({
          ...a, screenshot: a.screenshotPath ? null : a.screenshot,
        }));
        const remaining = annotations.filter((a) => !copiedAnnotations.includes(a));
        const batch = {
          id: crypto.randomUUID(), createdAt: new Date().toISOString(),
          title: document.title, markdown: md, annotations: serialize(copiedAnnotations),
        };
        // Archive and clear in the same write. Never clear if archiving fails.
        await chrome.storage.local.set({
          [historyKey]: [batch, ...history],
          [annotationsKey]: serialize(remaining),
        });
        annotations = annotations.filter((a) => !copiedAnnotations.includes(a));
        closePopup();
        syncMarkers(); updateBadge(); updateFabBadge();
      } catch (error) {
        console.error("[visual-annotator] Archive failed", error);
        alert("Copied, but archiving failed. Your annotations have been kept.");
      }
    }
  }

  let closeHistory = null;
  async function showHistory(anchor) {
    if (closeHistory) { closeHistory(); return; }
    await annotationsReady;
    const stored = await chrome.storage.local.get(historyKey);
    const history = stored[historyKey] || [];
    const host = document.createElement("div");
    host.setAttribute("data-va", "history");
    host.setAttribute("popover", "manual");
    host.style.cssText = "position:fixed;inset:auto;margin:0;padding:0;border:0;background:transparent;z-index:2147483647;pointer-events:auto";
    const shadow = host.attachShadow({ mode: "open" });
    const panel = document.createElement("div");
    const style = document.createElement("style");
    style.textContent = `
      :host { color-scheme:light dark; --bg:#fff; --fg:#202023; --muted:#71717a; --line:#e7e7eb; --hover:#f5f5f7; font:13px -apple-system,BlinkMacSystemFont,sans-serif; }
      @media(prefers-color-scheme:dark) { :host { --bg:#222225; --fg:#f4f4f5; --muted:#a1a1aa; --line:#3a3a40; --hover:#303035; } }
      * { box-sizing:border-box; }
      .panel { width:min(340px,calc(100vw - 24px)); max-height:min(460px,calc(100vh - 24px)); overflow:auto; background:var(--bg); color:var(--fg); border:1px solid var(--line); border-radius:14px; box-shadow:0 12px 40px #0003; }
      header { display:flex; align-items:center; justify-content:space-between; padding:16px; position:sticky; top:0; background:var(--bg); border-bottom:1px solid var(--line); }
      strong { font-size:14px; letter-spacing:-.2px; }
      .subtitle { color:var(--muted); font-size:11px; margin-top:4px; }
      button { font:inherit; cursor:pointer; color:var(--fg); border:1px solid var(--line); border-radius:7px; background:var(--bg); padding:6px 10px; }
      button:hover { background:var(--hover); }
      button:focus-visible { outline:2px solid #818cf8; outline-offset:2px; }
      button:disabled { opacity:.5; cursor:wait; }
      .close { border:0; font-size:20px; padding:0 5px; color:var(--muted); }
      .row { padding:14px 16px; border-bottom:1px solid var(--line); }
      .row:last-child { border-bottom:0; }
      .meta { display:flex; justify-content:space-between; gap:8px; color:var(--muted); font-size:11px; margin-bottom:7px; }
      .name { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .preview { color:var(--muted); font-size:12px; line-height:1.5; margin:5px 0 10px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      .empty { text-align:center; padding:28px 20px; color:var(--muted); line-height:1.6; }
    `;
    shadow.append(style);
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Annotation history");
    const title = document.createElement("strong");
    title.textContent = "History";
    const header = document.createElement("header");
    const heading = document.createElement("div");
    const subtitle = document.createElement("div");
    subtitle.className = "subtitle";
    subtitle.textContent = `${history.length} copied batch${history.length === 1 ? "" : "es"} · this site`;
    heading.append(title, subtitle);
    const close = document.createElement("button");
    close.textContent = "×";
    close.className = "close";
    close.setAttribute("aria-label", "Close history");
    close.onclick = () => dismiss();
    header.append(heading, close);
    panel.append(header);
    if (!history.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No batches yet. Copied annotations will appear here, ready to restore.";
      panel.append(empty);
    }
    for (const batch of history) {
      const row = document.createElement("div");
      row.className = "row";
      const meta = document.createElement("div");
      meta.className = "meta";
      const date = document.createElement("span");
      date.textContent = new Date(batch.createdAt).toLocaleString([], { month:"short", day:"numeric", hour:"2-digit", minute:"2-digit" });
      const count = document.createElement("span");
      count.textContent = `${batch.annotations.length} annotation${batch.annotations.length === 1 ? "" : "s"}`;
      meta.append(date, count);
      const label = document.createElement("div");
      label.className = "name";
      label.textContent = batch.title;
      label.title = batch.title;
      const preview = document.createElement("div");
      preview.className = "preview";
      preview.textContent = batch.annotations.map((a) => a.comment || a.text).filter(Boolean).join(" · ") || "Annotations without comments";
      const restore = document.createElement("button");
      restore.textContent = "Restore batch";
      restore.style.cursor = "pointer";
      restore.onclick = async () => {
        restore.disabled = true;
        // Restore as new annotations; keep the archived batch available.
        const restored = batch.annotations.map((a) => ({ ...a, element: null, id: nextId++ }));
        const combined = [...annotations, ...restored];
        try {
          await chrome.storage.local.set({ [annotationsKey]: combined.map(({ element, ...a }) => a) });
          annotations.push(...restored);
          syncMarkers(); updateBadge(); updateFabBadge();
          dismiss();
        } catch {
          restore.disabled = false;
          alert("Could not restore the batch. Please try again.");
        }
      };
      row.append(meta, label, preview, restore);
      panel.append(row);
    }
    shadow.append(panel);
    for (const type of ["pointerdown", "mousedown", "click", "keydown", "focusin"]) {
      host.addEventListener(type, (event) => event.stopPropagation());
    }
    const modal = document.querySelector('dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
    (modal || document.body).append(host);
    host.showPopover?.();
    const position = () => {
      const r = anchor.getBoundingClientRect();
      const width = host.getBoundingClientRect().width;
      const height = host.getBoundingClientRect().height;
      const left = r.left - width - 10;
      host.style.left = `${Math.max(12, Math.min(left >= 12 ? left : r.right + 10, innerWidth - width - 12))}px`;
      host.style.top = `${Math.max(12, Math.min(r.top, innerHeight - height - 12))}px`;
    };
    const outside = (event) => {
      if (!event.composedPath().includes(host) && !event.composedPath().includes(anchor)) dismiss(false);
    };
    const escape = (event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); }
    };
    const dismiss = (returnFocus = true) => {
      host.remove();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      anchor.setAttribute("aria-expanded", "false");
      closeHistory = null;
      if (returnFocus) anchor.focus({ preventScroll: true });
    };
    closeHistory = dismiss;
    anchor.setAttribute("aria-haspopup", "dialog");
    anchor.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    position();
    close.focus({ preventScroll: true });
  }

  // ─── Console Capture ─────────────────────────────────────────────────

  // Inject page-level script to intercept console calls
  if (isTop) {
    const captureScript = document.createElement("script");
    captureScript.src = chrome.runtime.getURL("console-capture.js");
    document.documentElement.appendChild(captureScript);
    captureScript.onload = () => captureScript.remove();
  }

  if (isTop) window.addEventListener("message", (e) => {
    if (e.data?.type === "__VA_CONSOLE__") {
      consoleLogs.push({ level: e.data.level, text: e.data.parts.join(" "), ts: e.data.ts });
      if (e.data.level === "error" && consoleBtn) {
        if (!consoleBtn.querySelector(".dot")) {
          const dot = document.createElement("span");
          dot.className = "dot";
          consoleBtn.appendChild(dot);
        }
      }
    }
  });

  function exportConsoleLogs() {
    const url = window.location.href;
    const errors = consoleLogs.filter((l) => l.level === "error").length;
    const warns = consoleLogs.filter((l) => l.level === "warn").length;

    let md = `# Console Output — ${document.title}\n`;
    md += `**URL:** ${url}\n`;
    md += `**Messages:** ${consoleLogs.length}`;
    if (errors || warns) md += ` (${errors} errors, ${warns} warnings)`;
    md += `\n\n---\n\n`;

    if (!consoleLogs.length) { md += "*No console messages captured*\n"; return md; }

    consoleLogs.forEach((entry) => {
      const time = new Date(entry.ts).toLocaleTimeString("de-DE", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 });
      md += `[${entry.level.toUpperCase()}] ${time}\n${entry.text}\n\n`;
    });

    return md;
  }

  async function copyConsoleLogs() {
    const md = exportConsoleLogs();
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = md; ta.style.cssText = "position:fixed;left:-9999px;top:-9999px";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
    }
    if (consoleBtn) {
      consoleBtn.querySelector(".dot")?.remove();
      consoleBtn.innerHTML = ICONS.check;
      setTimeout(() => { consoleBtn.innerHTML = ICONS.console; }, 1500);
    }
  }

  // ─── Clear ───────────────────────────────────────────────────────────

  async function clearAll() {
    await annotationsReady;
    annotations = [];
    saveAnnotations();
    syncMarkers(); updateBadge(); updateFabBadge();
  }

  // ─── Global Keyboard Shortcuts ──────────────────────────────────────

  document.addEventListener("keydown", (e) => {
    if (!toolbarVisible || isAnnotating || popupHost || frameBlocked || !e.isTrusted) return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable) return;
    const k = e.key.toLowerCase();
    if (k === "a" && !e.metaKey && !e.ctrlKey) {
      if (isTop) toggleAnnotateMode();
      else bridge.action("annotate");
      e.preventDefault();
    }
    if (isTop && k === "x" && !e.metaKey && !e.ctrlKey) { clearAll(); e.preventDefault(); }
  });

  // ─── Settings ────────────────────────────────────────────────────────

  if (!isTop) return;
  chrome.storage.local.get(["alwaysOn", "autoCopy", "autoScreenshot", "autoDictation"], (result) => {
    if (result.alwaysOn) showToolbar();
    autoCopyEnabled = !!result.autoCopy;
    autoScreenshotEnabled = !!result.autoScreenshot;
    autoDictationEnabled = result.autoDictation ?? true;
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.alwaysOn && changes.alwaysOn.newValue && !toolbarVisible) showToolbar();
    if (changes.autoDictation) autoDictationEnabled = changes.autoDictation.newValue ?? true;
    if (changes.autoCopy) autoCopyEnabled = !!changes.autoCopy.newValue;
    if (changes.autoScreenshot) autoScreenshotEnabled = !!changes.autoScreenshot.newValue;
  });

})();
