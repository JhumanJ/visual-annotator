// Run with Playwright's Chrome for Testing. No server, real microphone or native host required.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const extension = fileURLToPath(new URL("../", import.meta.url));
const profile = mkdtempSync(join(tmpdir(), "va-frames-"));
const origin = "https://manager.test";
const manager = `<!doctype html>
  <button id="target">Outside</button>
  <iframe id="preview" src="/story" style="position:absolute;left:184px;top:82px;
    width:512px;height:340px;transform-origin:top left;transform:scale(.75);border:8px solid"></iframe>`;
const story = `<!doctype html>
  <body style="height:1200px">
    <button id="target" style="position:absolute;top:160px;left:64px;width:144px;height:48px"
      onclick="this.textContent='Activated'">Inside</button>
    <script>
      document.querySelector("button").__vueParentComponent = {
        type: { name: "StoryButton", __file: "StoryButton.vue" },
        props: { label: "Inside" }
      };
    </script>`;

let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      "--use-fake-device-for-media-stream"],
  });
  context.setDefaultTimeout(5000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(() => chrome.storage.local.set({ alwaysOn: true, autoDictation: false }));
  const saved = () => worker.evaluate(async key => (await chrome.storage.local.get(key))[key],
    `savedAnnotations:${origin}`);
  const page = context.pages()[0];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (![origin, "https://embed.test"].includes(url.origin)) return route.abort();
    return route.fulfill({ contentType: "text/html", body: url.pathname === "/" ? manager : story });
  });
  const toolbar = page.locator("[data-va=toolbar]");
  const popup = page.locator("[data-va=popup]");
  const markers = page.locator(".va-marker");
  const target = page.frameLocator("#preview").locator("#target");
  async function checkToolbar() {
    await toolbar.waitFor();
    assert.equal(await toolbar.count(), 1);
    for (const frame of page.frames().slice(1)) {
      assert.equal(await frame.locator("[data-va=toolbar], [data-va=popup], .va-marker").count(), 0);
    }
  }
  async function checkMarker(button, number) {
    const box = await button.boundingBox();
    await page.waitForFunction(({ box, number }) => {
      const marker = [...document.querySelectorAll(".va-marker")].find(m => m.textContent === String(number));
      const r = marker?.getBoundingClientRect();
      return r && Math.abs(r.x + r.width / 2 - box.x - box.width) < 3 &&
        Math.abs(r.y + r.height / 2 - box.y) < 3;
    }, { box, number });
  }
  async function select(button) {
    const box = await button.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    // A newly attached frame may still be receiving the current annotation mode.
    // Allow either a local or a top-level highlight, both measured in page coordinates.
    const deadline = Date.now() + 5000;
    let highlighted = false;
    for (let n = 0; !highlighted && Date.now() < deadline; n++) {
      await page.mouse.move(x + n % 2, y);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      for (const frame of page.frames()) {
        const overlay = frame.locator("[data-va=highlight]");
        if (!(await overlay.isVisible())) continue;
        const r = await overlay.boundingBox();
        if (r && Math.abs(r.x - box.x) < 3 && Math.abs(r.y - box.y) < 3 &&
          Math.abs(r.width - box.width) < 5 && Math.abs(r.height - box.height) < 5) highlighted = true;
      }
    }
    assert.ok(highlighted, "Hover should highlight the button at its visible position");
    await page.mouse.click(x, y);
    await popup.waitFor();
    assert.equal(await button.textContent(), "Inside");
    await checkToolbar();
  }
  async function submit(text) {
    await popup.waitFor();
    assert.equal(await popup.evaluate(el => el.shadowRoot), null);
    await page.waitForFunction(() => document.activeElement.matches("[data-va=popup]"));
    await page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
    await page.keyboard.insertText(text);
    await page.keyboard.press("Enter");
    await popup.waitFor({ state: "detached" });
  }

  await page.goto(`${origin}/?path=/story/tableaux--mandats`);
  await checkToolbar();
  await page.keyboard.press("a");
  await select(target);
  await submit("Inside the story");
  await checkMarker(target, 1);
  const [note] = await saved();
  assert.equal(note.comment, "Inside the story");
  assert.equal(note.selector, "#target");
  assert.deepEqual(note.frames, [{ selector: "#preview", url: origin + "/story" }]);
  assert.equal(note.componentContext.components[0].name, "StoryButton");
  await target.evaluate(el => el.ownerDocument.defaultView.scrollTo(0, 80));
  await checkMarker(target, 1);
  await markers.click();
  await submit("Updated");
  assert.deepEqual((await saved()).map(n => [n.id, n.comment]), [[note.id, "Updated"]]);
  console.log("PASS scaled, bordered preview, Vue metadata, scroll, edit and one toolbar");

  await page.reload();
  await checkToolbar();
  await checkMarker(target, 1);
  assert.equal(await markers.count(), 1);
  await page.keyboard.press("a");
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.id = "dynamic";
    frame.style.cssText = "position:absolute;left:620px;top:86px;width:430px;height:340px;border:0";
    frame.src = "https://embed.test/story";
    document.body.append(frame);
  });
  const other = page.frameLocator("#dynamic").locator("#target");
  await other.waitFor();
  await select(other);
  await submit("Cross-origin");
  await checkMarker(target, 1);
  await checkMarker(other, 2);
  assert.deepEqual((await saved()).map(n => n.comment), ["Updated", "Cross-origin"]);
  await page.locator("#dynamic").evaluate(frame => frame.remove());
  await page.waitForFunction(() => document.querySelectorAll(".va-marker").length === 1);
  await checkMarker(target, 1);
  console.log("PASS restored marker, duplicate selectors, dynamic cross-origin frame and removal");

  // Two levels, with a second instance of the same story under another origin.
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.id = "outer";
    frame.style.cssText = "position:absolute;left:610px;top:300px;width:560px;height:370px;border:0";
    frame.src = "https://embed.test/";
    document.body.append(frame);
  });
  const nested = page.frameLocator("#outer").frameLocator("#preview").locator("#target");
  await nested.waitFor();
  await select(nested);
  await submit("Nested");
  await checkMarker(nested, 3);
  const nestedNote = (await saved())[2];
  // Outer offset + inner offset + scaled inner border and button.
  assert.deepEqual(nestedNote.rect, { x: 610 + 184 + 72 * .75, y: 300 + 82 + 168 * .75, width: 108, height: 36 });
  assert.deepEqual(nestedNote.frames.map(f => f.selector), ["#outer", "#preview"]);
  await select(nested);
  await submit("Nested, edited");
  assert.deepEqual((await saved()).map(n => n.comment), ["Updated", "Cross-origin", "Nested, edited"]);
  await nested.focus();
  await page.keyboard.press("Escape");
  await page.locator("body.va-annotating").waitFor({ state: "detached" });
  await page.keyboard.press("a");
  await page.locator("body.va-annotating").waitFor();
  console.log("PASS nested frame projection, re-selection, shortcuts from iframe focus");

  // Keep the system clipboard untouched. Check the actual archived Markdown.
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } });
    } });
  });
  await toolbar.locator('[data-tip^="Copy as markdown"]').click();
  await markers.first().waitFor({ state: "detached" });
  const batch = await worker.evaluate(async key => (await chrome.storage.local.get(key))[key][0],
    `annotationHistory:${origin}`);
  assert.match(batch.markdown, /Iframe:.*#outer.*embed\.test/);
  assert.match(batch.markdown, /Iframe:.*#preview.*embed\.test\/story/);
  assert.match(batch.markdown, /StoryButton\.vue/);
  assert.equal((await saved()).length, 0);
  await toolbar.locator('[data-tip^="Restore a copied batch"]').click();
  await page.getByRole("button", { name: "Restore batch" }).click();
  await checkMarker(target, 1);
  await checkMarker(nested, 3);
  console.log("PASS Markdown frame chain, archive, restore and reattachment");

  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.id = "rows";
    frame.style.cssText = "position:absolute;left:40px;top:445px;width:460px;height:220px;border:0";
    frame.srcdoc = '<main><button style="display:block">Inside</button><button style="display:block">Inside</button></main>';
    document.body.append(frame);
  });
  const rows = page.frameLocator("#rows").locator("button");
  await rows.first().waitFor();
  await select(rows.first());
  await submit("First row");
  await checkMarker(rows.first(), 4);
  await rows.first().evaluate(el => el.parentNode.append(el));
  await checkMarker(rows.last(), 4);
  await select(rows.first());
  await submit("Other row");
  assert.deepEqual((await saved()).slice(-2).map(n => n.comment), ["First row", "Other row"]);
  await checkMarker(rows.first(), 5);
  await checkMarker(rows.last(), 4);
  console.log("PASS srcdoc and keyed row reorder without overwriting the first note");
} finally {
  await context?.close();
  rmSync(profile, { recursive: true, force: true });
}
