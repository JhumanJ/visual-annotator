# Visual Annotator

Chrome extension to annotate any web page and copy structured markdown — built for AI coding agents.

Annotate elements, capture screenshots, copy browser console logs, and paste everything into your agent of choice. The output is optimized for AI consumption: structured markdown with selectors, bounding boxes, computed styles, and file paths to screenshots.

**One-click console capture** — all `console.log`, `console.warn`, `console.error`, and unhandled exceptions are recorded in the background. Click the terminal icon in the toolbar to copy them as formatted markdown. A red dot on the icon alerts you when errors have occurred.

### Works with

**Markdown + Screenshots** — agents with local file system access can read the saved screenshot files directly:

| Agent | How |
|-------|-----|
| **[Claude Code CLI](https://code.claude.com/docs/en/quickstart)** | Paste markdown + screenshot paths into the CLI prompt |
| **[Claude Code VS Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)** | Paste into Claude Code chat panel |
| **[Cursor](https://cursor.com)** | Paste into chat or Cmd+K inline edit |
| **[Windsurf](https://windsurf.com)** | Paste into Cascade chat |
| **[Cline](https://cline.bot)** | Paste into chat panel in VS Code |
| **[Aider](https://github.com/Aider-AI/aider)** | Paste into CLI prompt |
| **[GitHub Copilot](https://github.com/features/copilot)** | Paste into Copilot Chat in VS Code |
| **[Pi](https://github.com/badlogic/pi-mono)** | Paste into CLI prompt |
| **[OpenCode](https://github.com/anomalyco/opencode)** | Paste into CLI prompt |
| **[Gemini CLI](https://geminicli.com)** | Paste into CLI prompt |
| **[Google Antigravity](https://antigravity.google)** | Paste into conversation |

**Markdown only** — web-based agents without file system access get the full structured markdown (selectors, styles, bounding boxes), but cannot load the screenshot files:

| Agent | How |
|-------|-----|
| **ChatGPT** | Paste into conversation |
| **[Gemini](https://gemini.google.com)** | Paste into conversation |
| Any other agent | If it reads markdown, it works |

Typed annotations run entirely in Chrome. Optional live dictation uses a local helper and the OpenAI API.

## Additions in this fork

- Annotations are saved locally per origin and restored after navigation or reload.
- Copy includes annotations from all pages on that origin; Clear removes the saved set.
- Markers reconnect to elements on their original URL, including dynamically rendered pages.
- Vue 2/3 metadata includes component ancestry, source paths when exposed, and prop names (not values).
- Accessibility and test attributes are included in Markdown.
- The Markdown header omits the date and global URL; each annotation retains its own URL.

Vue metadata depends on what the application exposes, especially in production builds.
Avoid editing annotations in multiple tabs on the same origin simultaneously: each tab saves its own snapshot.

## Annotating an iframe

Open the toolbar on the page containing the frame. In Storybook, stay in the regular story view with the sidebar and controls open. Select **Annotate**, hover over the component in the preview and click it. The comment editor opens on the main page. Press **Enter** to save. **Escape** exits selection even when the preview has focus.

The whole tab shares one toolbar, note history and dictation session. The Markdown includes the main URL, the selector and URL of each frame in order, and the selector inside the last frame. Screenshots use the visible part of the selection in the tab. Notes return when the page, frame chain and element match again.

Same-origin, cross-origin and nested frames work where Chrome allows the extension to run. Check site access for both the page and the embedded site if a frame does not respond. Coordinates support scrolling, borders and axis-aligned scaling. Rotation and skew are not supported.

## OpenAI dictation

Click **Transcribe** in a note to insert speech at the cursor. **Stop** leaves the transcript editable. **Enter** waits for the final transcript and saves once. **Escape** discards the note. Existing text outside the selection is preserved. The extension cancels capture if you switch tabs or close the popup and stops after two minutes.

In the extension menu, choose French (default), English or automatic language detection. **Auto-start dictation** is on by default. Change it in the extension menu or the dictation settings. Clicking an area in annotation mode starts dictation, appending to any existing comment. Enter saves the new or updated note after the final transcript arrives. Clicking a numbered marker opens the note without activating the microphone.

### Set up dictation

1. Load the unpacked extension from its permanent folder. On macOS or Linux with Google Chrome, Node 22+ and npm, run `node native/install.mjs` from that folder. If you keep a separate unpacked copy, pass its absolute path as the first argument. Chrome launches this local process on demand. No web server is required.
2. Reload the extension and the target page. Click **OpenAI API key & microphone** in the extension menu. Paste a dedicated OpenAI key in the masked field, then click **Save key**. **Replace key** updates the key for the next dictation. The saved status confirms local storage only. OpenAI checks the key when you dictate.
3. Click **Allow microphone**. The permission check stops the mic immediately.
4. Dictate a short note. If a connection fails, check your key, billing and access to [OpenAI Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription). You can still type or edit the partial text.

Run the installer again after moving the extension, changing Node paths or updating the helper. It preserves the key and registers only the unpacked extension ID derived from that folder. The installer targets standard Chrome user data paths. Windows currently supports typed notes only.

## Demo

https://github.com/user-attachments/assets/c954c6cb-d978-4980-a194-51a8702903c3

## Install

### Mac

1. Download or clone this repository
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (toggle in the top right corner)
4. Click **Load unpacked**
5. In the file dialog, navigate to the downloaded `visual-annotator` folder and select it
6. The extension icon appears in your toolbar — click the puzzle piece icon and pin **Visual Annotator** for quick access

### Windows

1. Download or clone this repository
2. Open Chrome and type `chrome://extensions` in the address bar
3. Enable **Developer mode** (toggle in the top right corner)
4. Click **Load unpacked**
5. Browse to the downloaded `visual-annotator` folder and select it
6. The extension icon appears in your toolbar — click the puzzle piece icon and pin **Visual Annotator** for quick access

### Updating

To update after pulling new changes:

1. Go to `chrome://extensions`
2. Find **Visual Annotator** and click the reload icon (circular arrow)

## Usage

1. **Toggle toolbar** — Click the extension icon or press `Cmd+Shift+.` (Mac) / `Ctrl+Shift+.` (Windows/Linux)
2. **Annotate** — Click the pen icon (or press `A`), then click any element on the page
3. **Comment** — Add an optional comment and press Enter to save. You can also capture a cropped screenshot.
4. **Copy** — Click the copy icon to get all annotations as structured markdown in your clipboard
5. **Console** — Click the terminal icon to copy all captured console logs as markdown
6. **Paste** — Into any AI agent prompt

## Extension Popup

Click the extension icon to open the popup with these options:

| Option | Description |
|--------|-------------|
| Show/Hide Toolbar | Toggle the annotation toolbar on the current page |
| Always On | Automatically show the toolbar on every page |
| Auto Copy | Automatically copy markdown to clipboard after each annotation |
| Auto Screenshot | Automatically capture a screenshot with each annotation |
| Auto-start dictation | Start the microphone on an area click and press Enter to save (on by default) |

## Toolbar Buttons

| Button | Key | Description |
|--------|-----|-------------|
| Annotate | `A` | Toggle element picker mode |
| Copy | — | Copy all annotations as markdown |
| Console | — | Copy browser console logs as markdown |
| Clear | `X` | Remove all annotations |
| Minimize | — | Collapse toolbar to a small floating button |

## Element Picker

When annotation mode is active:

- **Hover** elements to see a highlight and tooltip with tag, classes, dimensions
- **Alt/Option + Scroll** to cycle through parent elements
- **Click** to select an element and open the comment popup
- **Click a numbered marker** to edit an existing annotation
- **Escape** to exit annotation mode

## Component names

The annotation popup and Markdown heading show the nearest named Vue 2 or Vue 3 component when the page exposes it, typically in development. Otherwise they use the selected HTML element. The Markdown also includes the element's selector and the component's source path when available.

The popup shows the Vue or Nuxt mark when it detects the corresponding app. Marks are from [Vue.js Artworks](https://github.com/vuejs/art) (Evan You, CC BY-NC-SA 4.0 with additional permissions) and the [Nuxt Design Kit](https://nuxt.com/design-kit).

## Markdown Output

The copy button generates markdown like this:

```markdown
# Visual Feedback — My App
**Viewport:** 1440x900

---

## 1. `SubmitButton`

- **Comment:** The button should use the design system blue (#3B82F6), not green.
- **Component file:** `src/components/SubmitButton.vue`
- **URL:** https://myapp.com/dashboard
- **Element:** `<button class="btn-primary">`
- **Selector:** `main > div > button.btn-primary`
- **Text:** "Submit Form"
- **Bounding Box:** 120x40 at (350, 680)
- **Styles:** display: flex, backgroundColor: rgb(34, 197, 94)
- **Screenshot:** ![screenshot-1](/Users/.../Downloads/visual-annotator/myapp-com-dashboard-1743564000000.png)

---
```

## Console Output

The console button generates markdown like this:

```markdown
# Console Output — My App
**URL:** https://myapp.com/dashboard
**Messages:** 12 (2 errors, 1 warnings)

---

[ERROR] 10:30:15.123
Uncaught TypeError: Cannot read property 'foo' of undefined

[WARN] 10:30:16.456
Deprecation warning: componentWillMount has been renamed

[LOG] 10:30:17.789
App initialized
```

## Keyboard Shortcuts

All shortcuts only work when the toolbar is visible and no text input is focused.

| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl+Shift+.` | Open toolbar + start annotating |
| `A` | Toggle annotate mode |
| `X` | Clear all annotations |
| `Escape` | Exit annotate mode or close popup |

> **Tip:** By default the shortcut only works when Chrome is focused. To make it work globally (from any app), go to `chrome://extensions/shortcuts`, find **Visual Annotator** and change the scope from "In Chrome" to "Global".

## Screenshots

Screenshots are saved as PNG files to your Downloads folder under `visual-annotator/`:

- Regular sites: `{domain-and-path}-{timestamp}.png` (e.g. `flow-digitalsprung-de-home-1743564000000.png`)
- Localhost: `localhost-{port}-{path}-{timestamp}.png` (e.g. `localhost-3000-dashboard-1743564000000.png`)

## Privacy

- The helper stores the API key as plain text in a user-only file outside Chrome. The file is `~/Library/Application Support/Visual Annotator/.env.local` on macOS and `~/.config/Visual Annotator/.env.local` on Linux. Only the saved status is sent back to the settings page.
- Dictation streams microphone audio to OpenAI using `gpt-live-transcribe`. API billing and OpenAI data policies apply. Canceling stops the stream and cannot recall audio already sent.
- The extension and local helper do not save audio files. The helper sends audio, language preferences and fixed vocabulary hints. Page contents, screenshots, existing comments and console logs are excluded.
- Typed and transcribed comments use the same local annotation history and Markdown exports.
- Screenshots are captured locally via Chrome's `captureVisibleTab` API and saved to your Downloads folder
- Console logs are captured in-page — nothing is sent to any server

## Development

```bash
# Make changes to content.js, frames.js, background.js, popup.js, or manifest.json
# Then reload the extension in chrome://extensions
```

No build step required. The extension is plain JavaScript.

Run `node --test tests/session.test.mjs` for the transcription protocol. With Playwright and its Chrome for Testing installed on macOS, run `node tests/extension.mjs` and `TEST_CLOSED_SHADOW=1 node tests/extension.mjs`. These use an isolated profile, a synthetic microphone and simulated OpenAI responses. They require no API key.

Run `node tests/iframes.mjs` to exercise selection, scrolling, editing, nested and cross-origin frames, Markdown and history in an isolated profile. The closed-shadow test also checks the position and size of the cropped image and simulated dictation inside a scaled frame.

## License

MIT
