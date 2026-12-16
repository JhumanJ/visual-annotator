const input = document.getElementById("key");
const save = document.getElementById("save");
const keyStatus = document.getElementById("key-status");
const statusLine = document.getElementById("status");

function notice(target, message, error = false) {
  target.textContent = message;
  target.classList.toggle("error", error);
}

// Only the extension's options page handles key entry. The helper returns
// a boolean and never sends the saved value back to the browser.
async function configure(packet) {
  save.disabled = input.disabled = true;
  try {
    const result = await chrome.runtime.sendNativeMessage("com.visual_annotator.dictation", packet);
    if (result.type === "error") {
      notice(keyStatus, result.message, true);
    } else if (result.type === "key-status") {
      save.textContent = result.configured ? "Replace key" : "Save key";
      input.placeholder = result.configured ? "Paste a new key to replace" : "Paste your key (sk-…)";
      notice(keyStatus, result.configured ? "Key saved on this computer." : "");
    } else throw new Error();
    save.disabled = input.disabled = false;
  } catch {
    notice(keyStatus, "Local helper unavailable. Install or update it, then reload this page.", true);
    document.getElementById("help").open = true;
  }
}

document.getElementById("key-form").onsubmit = event => {
  event.preventDefault();
  if (save.disabled) return;
  const key = input.value.trim();
  input.value = "";
  configure({ type: "save-key", key });
};
window.addEventListener("pagehide", () => { input.value = ""; });
configure({ type: "key-status" });

document.getElementById("allow").onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
    notice(statusLine, "Microphone allowed. Close this tab and click Transcribe in a note.");
  } catch {
    notice(statusLine, "Microphone unavailable. Check Chrome and system microphone permissions.", true);
  }
};
