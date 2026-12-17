// Runs in the extension's isolated world. Only the top document owns the UI,
// storage and microphone. Each frame measures its own DOM, even across origins.
function createFrameBridge({ selectorFor, onState, onAction, onPick, schedule }) {
  const top = window === window.top;
  const children = new Map();
  const anchors = new Map();
  let targets = [];
  let lastState, lastLocations;

  function send(message) {
    if (chrome.runtime?.id) chrome.runtime.sendMessage(message).catch(() => {});
  }

  // WindowProxy indices work across origins. They are used for routing only.
  // Persist the embedding elements' selectors and URLs, never these indices.
  function route() {
    const path = [];
    for (let win = window; win !== win.top; win = win.parent) {
      const parent = win.parent;
      let i = 0;
      while (i < parent.length && parent[i] !== win) i++;
      if (i === parent.length) return null;
      path.unshift(i);
    }
    return path;
  }

  function up(data) {
    const path = route();
    if (path?.length) send({ type: "VA_UP", route: path, url: location.href, ...data });
  }

  // Convert the child's viewport into its parent's CSS pixels. Repeat at
  // each boundary, including the frame's border, padding, zoom and clipping.
  function project(frame, url, items) {
    if (!frame.offsetWidth || !frame.offsetHeight) return [];
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    if (!box.width || !box.height || style.visibility !== "visible") return [];
    const sx = box.width / frame.offsetWidth, sy = box.height / frame.offsetHeight;
    const px = parseFloat(style.paddingLeft), py = parseFloat(style.paddingTop);
    const x = box.left + sx * (frame.clientLeft + px);
    const y = box.top + sy * (frame.clientTop + py);
    const width = frame.clientWidth - px - parseFloat(style.paddingRight);
    const height = frame.clientHeight - py - parseFloat(style.paddingBottom);
    const boundary = { selector: selectorFor(frame), url };
    const result = [];
    for (const item of items) {
      const r = item.rect;
      const left = Math.max(0, r.x), right = Math.min(width, r.x + r.width);
      const above = Math.max(0, r.y), below = Math.min(height, r.y + r.height);
      if (left >= right || above >= below) continue;
      result.push({
        ...item, frames: [boundary, ...item.frames],
        rect: { x: x + left * sx, y: y + above * sy, width: (right - left) * sx, height: (below - above) * sy },
      });
    }
    return result;
  }

  const resize = new ResizeObserver(schedule);
  function forget(frame) {
    if (!children.delete(frame)) return;
    resize.unobserve(frame);
    schedule();
  }

  // Keep the actual node through keyed Vue reorders. A positional selector
  // may refer to another row after a sort. Re-resolve on replacement only.
  function resolveTarget({ id, url, selector }) {
    if (url !== location.href) return;
    const saved = anchors.get(id);
    if (saved?.url === url && saved.selector === selector && saved.el.isConnected) return saved.el;
    let el;
    try { el = document.querySelector(selector); } catch { return; }
    if (!el || el.closest("[data-va]")) return;
    anchors.set(id, { url, selector, el });
    return el;
  }

  function pick(details, el) {
    const matchingIds = targets.filter(t => resolveTarget(t) === el).map(t => t.id);
    up({ pick: { ...details, matchingIds } });
  }

  function refresh() {
    const locations = [];
    for (const [frame, child] of children) {
      if (!frame.isConnected) { forget(frame); continue; }
      locations.push(...project(frame, child.url, child.items));
    }
    if (top) return locations;

    for (const target of targets) {
      const el = resolveTarget(target);
      if (el) locations.push({ id: target.id, frames: [], rect: el.getBoundingClientRect().toJSON() });
    }
    const signature = JSON.stringify([location.href, locations]);
    if (signature !== lastLocations && (locations.length || lastLocations)) {
      up({ locations });
      lastLocations = locations.length ? signature : null;
    }
  }

  function publish(state, frameId) {
    const signature = JSON.stringify(state);
    if (window.length && (frameId || signature !== lastState)) {
      send({ type: "VA_STATE", ...state, frameId });
    }
    if (!frameId) lastState = signature;
  }

  function action(name) {
    send({ type: "VA_CHILD", name });
  }

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg.type === "VA_STATE" && !top) {
      targets = msg.targets;
      const ids = new Set(targets.map(t => t.id));
      for (const id of anchors.keys()) if (!ids.has(id)) anchors.delete(id);
      onState(msg);
      schedule();
    }
    if (msg.type === "VA_CHILD" && top) onAction(msg.name, msg.frameId);
    if (msg.type !== "VA_UP") return;
    const path = route();
    if (!path || msg.route.length !== path.length + 1 ||
        path.some((index, i) => index !== msg.route[i])) return;
    const source = window[msg.route.at(-1)];
    const frame = source && Array.from(document.querySelectorAll("iframe,frame"))
      .find(el => el.contentWindow === source);
    if (!frame) return;
    if (msg.pick) {
      const [pick] = project(frame, msg.url, [msg.pick]);
      if (pick) top ? onPick(pick) : up({ pick });
    } else if (msg.locations) {
      if (!msg.locations.length) return forget(frame);
      children.set(frame, { items: msg.locations, url: msg.url });
      resize.observe(frame);
      schedule();
    }
  });

  // Drop stale geometry if a frame navigates away or goes into the back/forward cache.
  if (!top) {
    window.addEventListener("pagehide", () => {
      if (lastLocations) up({ locations: [] });
      lastLocations = null;
    });
    window.addEventListener("pageshow", e => { if (e.persisted) action("ready"); });
    action("ready");
  }
  const needsRefresh = () => children.size > 0 || targets.length > 0 || !!lastLocations;
  return { action, publish, refresh, pick, needsRefresh };
}
