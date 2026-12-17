/**
 * Visual Annotator — Background Service Worker
 *
 * Handles:
 * - Extension icon click → toggle toolbar in active tab
 * - Keyboard shortcut → toggle toolbar
 * - Screenshot capture requests from content script
 */

function isRestrictedUrl(url) {
  if (!url) return true;
  return /^(chrome|chrome-extension|edge|about|devtools|view-source):/.test(url);
}

async function toggleToolbar(tab) {
  if (!tab?.id || isRestrictedUrl(tab.url)) {
    return;
  }

  // Ensure content script is injected
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "PING" }, { frameId: 0 });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["frames.js", "content.js"],
      });
      await new Promise((r) => setTimeout(r, 150));
    } catch (err) {
      console.error("[visual-annotator] Injection failed:", err.message);
      return;
    }
  }

  chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_TOOLBAR" }, { frameId: 0 });
}

// Keyboard shortcut
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-toolbar") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) toggleToolbar(tab);
  }
});

// The extension channel keeps selections, shortcuts and microphone triggers
// out of page scripts. Always route within the sender's own tab.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab || sender.id !== chrome.runtime.id) return;
  const top = sender.frameId === 0;
  let destination;
  if (msg.type === "VA_STATE" && top) destination = msg.frameId ? { frameId: msg.frameId } : {};
  if (msg.type === "VA_CHILD" && !top) destination = { frameId: 0 };
  if (msg.type === "VA_UP" && !top && msg.route?.length) {
    destination = msg.route.length === 1 ? { frameId: 0 } : {};
  }
  if (destination) {
    // The target may be navigating or not yet injected.
    const payload = msg.type === "VA_CHILD" ? { ...msg, frameId: sender.frameId } : msg;
    chrome.tabs.sendMessage(sender.tab.id, payload, destination).catch(() => {});
  }
});

// Messages from the top-level content script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.frameId !== 0) return;
  if (msg.type === "SAVE_SCREENSHOT") {
    chrome.downloads.download({
      url: msg.dataUrl,
      filename: msg.filename,
      conflictAction: "uniquify",
      saveAs: false,
    }, (downloadId) => {
      if (chrome.runtime.lastError || !downloadId) {
        sendResponse({ error: chrome.runtime.lastError?.message || "Download failed" });
        return;
      }
      // Data-URL downloads complete near-instantly; fetch resolved absolute path
      chrome.downloads.search({ id: downloadId }, (results) => {
        const item = results?.[0];
        if (item?.state === "complete") {
          sendResponse({ path: item.filename });
        } else {
          // Rare: still in progress — poll once
          const onChanged = (delta) => {
            if (delta.id !== downloadId || !delta.state) return;
            chrome.downloads.onChanged.removeListener(onChanged);
            chrome.downloads.search({ id: downloadId }, (r) => {
              sendResponse({ path: r[0]?.filename || msg.filename });
            });
          };
          chrome.downloads.onChanged.addListener(onChanged);
        }
      });
    });
    return true;
  }

  if (msg.type === "CAPTURE_SCREENSHOT") {
    if (!sender.tab?.windowId) {
      sendResponse({ error: "No window ID" });
      return true;
    }
    chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" }, (dataUrl) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ dataUrl });
      }
    });
    return true;
  }
});


// A port belongs to one popup in one tab. Disconnecting it cancels both
// capture and the native process, including during navigation or startup.
let activeNote;
let creatingAudio;
async function ensureAudio() {
  if (await chrome.offscreen.hasDocument()) return;
  creatingAudio ??= chrome.offscreen.createDocument({
    url: "audio.html", reasons: ["USER_MEDIA"],
    justification: "Capture microphone audio while dictating an annotation.",
  }).finally(() => { creatingAudio = null; });
  await creatingAudio;
}

chrome.runtime.onConnect.addListener(note => {
  if (note.name !== "dictation" || !note.sender.tab || note.sender.frameId !== 0) return;
  if (activeNote) {
    note.postMessage({ type: "error", message: "Finish the other dictation first." });
    note.disconnect();
    return;
  }
  activeNote = note;
  let native, mic, timer, listening = false;
  function end(result) {
    if (activeNote !== note) return;
    activeNote = null;
    clearTimeout(timer);
    mic?.disconnect();
    native?.disconnect();
    if (result) {
      note.postMessage(result);
      note.disconnect();
    }
  }
  const fail = (message, setup = false) => end({ type: "error", message, setup });
  function stop() {
    if (!listening || activeNote !== note) return;
    listening = false;
    clearTimeout(timer);
    timer = setTimeout(() => fail("Transcription timed out."), 30000);
    note.postMessage({ type: "finishing" });
    mic.postMessage("stop");
  }
  note.onDisconnect.addListener(() => end());
  note.onMessage.addListener(msg => { if (msg.type === "stop") stop(); });
  timer = setTimeout(() => fail("Dictation took too long to start."), 15000);

  async function startCapture() {
    await ensureAudio();
    if (activeNote !== note) return;
    mic = chrome.runtime.connect({ name: "capture" });
    mic.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      fail("Microphone connection closed.");
    });
    mic.onMessage.addListener(msg => {
      if (activeNote !== note) return;
      if (msg.type === "listening") {
        listening = true;
        clearTimeout(timer);
        timer = setTimeout(stop, 120000);
        note.postMessage(msg);
      } else if (msg.type === "error") end(msg);
      else if (msg.type === "audio" || msg.type === "stop") native.postMessage(msg);
    });
  }
  async function start() {
    const { dictationLanguage } = await chrome.storage.local.get("dictationLanguage");
    if (activeNote !== note) return;
    native = chrome.runtime.connectNative("com.visual_annotator.dictation");
    native.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      fail("Check the local dictation helper.", true);
    });
    native.onMessage.addListener(msg => {
      if (activeNote !== note) return;
      if (msg.type === "capture") startCapture().catch(() => fail("Cannot start microphone."));
      if (msg.type === "delta") note.postMessage(msg);
      if (msg.type === "final" || msg.type === "error") end(msg);
    });
    native.postMessage({ type: "start", language: dictationLanguage });
  }
  start().catch(() => fail("Could not start dictation."));
});

chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === "DICTATION_SETUP") chrome.runtime.openOptionsPage();
});
