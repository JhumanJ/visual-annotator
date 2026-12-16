// Both the toolbar popup and the full settings page control the same preference.
const autoDictation = document.getElementById("auto-dictation");
chrome.storage.local.get({ autoDictation: true }).then(settings => {
  autoDictation.checked = settings.autoDictation;
  autoDictation.disabled = false;
});
autoDictation.onchange = () => chrome.storage.local.set({ autoDictation: autoDictation.checked });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.autoDictation) {
    autoDictation.checked = changes.autoDictation.newValue ?? true;
  }
});
