// Run with Playwright's Chrome for Testing on macOS, with a synthetic
// microphone and a temporary native host. No API connection or key is used.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, statSync, realpathSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "va-test-")));
const ext = join(tmp, "extension");
mkdirSync(ext); mkdirSync(join(ext, "icons"));
const id = createHash("sha256").update(ext).digest("hex").slice(0,32).replace(/./g,c=>String.fromCharCode(97+parseInt(c,16)));
const name = "com.visual_annotator.test_" + id;
const host = join(tmp, "run");

let context, page;
try {
  for (const file of ["manifest.json","frames.js","auto-dictation.js","audio.js","audio.html","pcm.js","popup.html","popup.js","dictation.html","console-capture.js","vue-context.js","icons/icon16.png","icons/icon48.png","icons/icon128.png"])
    copyFileSync(file, join(ext,file));
  // Make the shadow root inspectable for the assertions in this test copy only.
  if (process.env.TEST_CLOSED_SHADOW) copyFileSync("content.js", join(ext,"content.js"));
  else writeFileSync(join(ext,"content.js"), readFileSync("content.js","utf8").replace('mode: "closed"', 'mode: "open"'));
  writeFileSync(join(ext,"background.js"), readFileSync("background.js","utf8").replace("com.visual_annotator.dictation",name));
  writeFileSync(join(ext,"dictation.js"), readFileSync("dictation.js","utf8").replace("com.visual_annotator.dictation",name));
  const stub = `import { EventEmitter } from "node:events";
  class WebSocket extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit("open")); }
    event(type, data) { this.emit("message", JSON.stringify({ type, item_id:"note", ...data })); }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === "session.update") {
        this.fail = msg.session.audio.input.transcription.languages?.[0] === "en";
        setTimeout(() => this.event("session.updated"), 80);
      }
      if (msg.type === "input_audio_buffer.append" && Buffer.from(msg.audio, "base64").length === 2400) {
        this.count = (this.count || 0) + 1;
        if (this.count === 4) this.event("conversation.item.input_audio_transcription.delta", { delta:"Réduire" });
      }
      if (msg.type === "input_audio_buffer.commit") {
        this.event("input_audio_buffer.committed");
        setTimeout(() => this.fail ? this.event("error") : this.event("conversation.item.input_audio_transcription.completed", { transcript:"Réduire la marge." }), 150);
      }
    }
    terminate() {}
  }`;
  copyFileSync("native/session.mjs",join(tmp,"session.mjs"));
  writeFileSync(join(tmp,"host.mjs"),readFileSync("native/host.mjs","utf8")
    .replace('import WebSocket from "ws";',stub));
  writeFileSync(host, `#!/bin/sh\nexec "${process.execPath}" "${join(tmp,"host.mjs")}"\n`,{mode:0o700});
  const dir = join(tmp,"profile","NativeMessagingHosts");
  mkdirSync(dir, {recursive:true});
  writeFileSync(join(dir,name + ".json"), JSON.stringify({ name, description:"Dictation test", path:host, type:"stdio", allowed_origins:[`chrome-extension://${id}/`] }));
  context = await chromium.launchPersistentContext(join(tmp,"profile"), { channel:"chromium", headless:true, downloadsPath:join(tmp,"downloads"),
    args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,"--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"] });
  context.setDefaultTimeout(5000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  assert.equal(worker.url(), `chrome-extension://${id}/background.js`);
  const settings = data => worker.evaluate(data => chrome.storage.local.set(data),data);
  await settings({alwaysOn:true});
  page = context.pages()[0];
  page.on("pageerror", e => console.error(e.message));
  await page.route("https://fixture.test/**", route => route.fulfill({ contentType:"text/html", body:'<button id="one">Button 1</button><div style="height:300px"></div><button id="two">Button 2</button>' }));
  await page.goto("https://fixture.test/");
  await page.waitForSelector("[data-va=toolbar]");
  await page.keyboard.press("a");
  const note = page.locator("#comment");
  const status = page.locator("#voice-status");
  const saved = () => worker.evaluate(async () => (await chrome.storage.local.get("savedAnnotations:https://fixture.test"))["savedAnnotations:https://fixture.test"]);
  const partial = () => page.waitForFunction(() => document.querySelector("[data-va=popup]")?.shadowRoot.querySelector("#comment").value.includes("Réduire"));
  const click = async id => { await page.hover(id); await page.click(id); };
  if (process.env.TEST_CLOSED_SHADOW) {
    await settings({autoScreenshot:true});
    writeFileSync(join(tmp,".env.local"), "OPENAI_API_KEY=simulation");
    await click("#one");
    await page.waitForSelector("[data-va=popup]");
    assert.equal(await page.locator("[data-va=popup]").evaluate(el=>el.shadowRoot),null);
    const readStatus = () => worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
      const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id}, func:() =>
        chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-va=popup]")).querySelector("#comment").value });
      return result.result;
    });
    async function finishDictation() {
      for (let n=0; n<50 && (await readStatus()) !== "Réduire"; n++) await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal(await readStatus(),"Réduire");
      await page.keyboard.press("Enter");
      await page.locator("[data-va=popup]").waitFor({state:"detached"});
    }
    await finishDictation();
    assert.equal((await saved())[0].comment, "Réduire la marge.");
    assert.equal(readFileSync((await saved())[0].screenshotPath).subarray(1,4).toString(),"PNG");
    console.log("PASS unchanged production content script, automatic screenshot, closed shadow and Enter");

    await page.route("https://fixture.test/preview", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><button id="frame-target" aria-label="Annotate this"
        style="position:absolute;left:64px;top:96px;width:160px;height:80px;
               border:0;background:rgb(25,191,113)"></button>`,
    }));
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.id = "preview";
      frame.src = "/preview";
      frame.style.cssText = "position:absolute;left:354px;top:143px;width:420px;height:300px;" +
        "margin:11px 21px;border:8px solid;transform-origin:top left;transform:scale(.75)";
      document.body.append(frame);
    });
    const preview = page.frameLocator("#preview");
    const target = preview.locator("#frame-target");
    await target.waitFor();
    // Keep successive captures apart to respect Chrome's captureVisibleTab quota.
    await new Promise(resolve => setTimeout(resolve, 550));
    const box = await target.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await page.locator("[data-va=popup]").waitFor();
    assert.equal(await page.locator("[data-va=popup]").count(), 1);
    assert.equal(await preview.locator("[data-va=popup], [data-va=toolbar]").count(), 0);
    await finishDictation();
    const notes = await saved();
    assert.deepEqual(notes.map(n => n.selector), ["#one", "#frame-target"]);
    assert.equal(notes[1].comment, "Réduire la marge.");
    const png = readFileSync(notes[1].screenshotPath).toString("base64");
    const crop = await page.evaluate(async data => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return {
        width: img.width / devicePixelRatio, height: img.height / devicePixelRatio,
        center: [...ctx.getImageData(img.width / 2, img.height / 2, 1, 1).data],
      };
    }, png);
    // The screenshot includes 20 CSS pixels of padding on each side.
    assert.deepEqual(crop, { width: box.width + 40, height: box.height + 40, center: [25, 191, 113, 255] });
    console.log("PASS dynamic iframe, single parent dictation, Enter and scaled screenshot crop");
  } else {
    const checkRow = async () => {
      const screenshot = page.getByRole("button", { name: "Screenshot", exact: true });
      const [mic, camera] = await Promise.all([page.locator("#dictate").boundingBox(), screenshot.boundingBox()]);
      assert.equal(mic.y, camera.y);
      assert.equal(mic.height, camera.height);
      assert.ok(mic.x + mic.width <= camera.x);
    };
    await click("#one");
    await page.getByText("OpenAI key missing. Check dictation setup.").waitFor();
    await checkRow();
    await note.fill("À faire");
    await page.click("#dictate");
    await page.getByText("OpenAI key missing. Check dictation setup.").waitFor();
    assert.equal(await note.inputValue(), "À faire");
    assert.ok(await note.isEditable());
    console.log("PASS missing configuration, keyboard still available");
    const env = join(tmp,".env.local");
    writeFileSync(env, "PRESERVE=yes\nOPENAI_API_KEY=\n");
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.waitForSelector("#auto-dictation:enabled", {state:"attached"});
    assert.equal(await popup.locator("#auto-dictation").isChecked(), true);
    const [options] = await Promise.all([context.waitForEvent("page"), popup.click("#setup")]);
    await options.waitForURL(`chrome-extension://${id}/dictation.html`);
    await options.waitForSelector("#auto-dictation:enabled");
    assert.equal(await options.locator("#auto-dictation").isChecked(), true);
    await options.uncheck("#auto-dictation");
    await popup.waitForFunction(()=>!document.querySelector("#auto-dictation").checked);
    await options.reload();
    await options.waitForSelector("#auto-dictation:enabled");
    assert.equal(await options.locator("#auto-dictation").isChecked(), false);
    console.log("PASS default on, synchronized opt-out in both settings pages");
    const input = options.locator("#key");
    assert.equal(await input.getAttribute("type"), "password");
    await input.fill("invalid");
    await options.click("#save");
    await options.getByText(/Paste a complete/).waitFor();
    assert.equal(readFileSync(env,"utf8"), "PRESERVE=yes\nOPENAI_API_KEY=\n");
    const fake = "sk-" + "simulation".repeat(4);
    await input.fill(fake);
    await input.press("Enter");
    await options.getByText(/Key saved on/).waitFor();
    assert.equal(await input.inputValue(),"");
    assert.equal(statSync(env).mode & 0o777, 0o600);
    await options.reload();
    await options.getByText("Replace key").waitFor();
    assert.equal(await input.inputValue(),"");
    assert.ok(!(await options.content()).includes(fake));
    assert.ok(!JSON.stringify(await worker.evaluate(()=>chrome.storage.local.get(null))).includes(fake));
    await input.fill(fake + "_next");
    await options.click("#save");
    await options.waitForFunction(()=>!document.querySelector("#save").disabled);
    assert.equal(readFileSync(env,"utf8"), "PRESERVE=yes\nOPENAI_API_KEY=" + fake + "_next\n");
    await input.fill("bad");
    await options.click("#save");
    await options.getByText(/Paste a complete/).waitFor();
    assert.equal(readFileSync(env,"utf8"), "PRESERVE=yes\nOPENAI_API_KEY=" + fake + "_next\n");
    await options.close();
    await popup.close();
    await page.bringToFront();
    console.log("PASS popup opens settings, masked entry, save, replace, private file and invalid key handling");
    await page.click("#dictate");
    await partial();
    await page.click("#dictate");
    await page.waitForSelector("#comment:not([readonly])");
    assert.equal(await note.inputValue(), "À faire Réduire la marge.");
    await page.keyboard.press("Enter");
    await note.waitFor({state:"detached"});
    assert.equal((await saved())[0].comment, "À faire Réduire la marge.");
    console.log("PASS manual dictation, real PCM, editable result and save");
    await click("#two");
    assert.equal(await note.isEditable(), true);
    await checkRow();
    await page.click("#ss-capture");
    await page.waitForSelector("#ss-remove");
    await checkRow();
    await page.click("#ss-remove");
    assert.ok(await note.evaluate(el => el.matches(":focus")));
    await checkRow();
    await page.keyboard.press("Escape");
    console.log("PASS manual mode and both buttons stay aligned after screenshot and removal");
    await worker.evaluate(()=>chrome.storage.local.remove("autoDictation"));
    await click("#two");
    await partial();
    await page.keyboard.press("Escape");
    await note.waitFor({state:"detached"});
    assert.equal((await saved()).length,1);
    console.log("PASS auto-start, Escape and no accidental save");
    await click("#two"); await partial();
    await checkRow();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await note.waitFor({state:"detached"});
    assert.equal((await saved())[1].comment,"Réduire la marge.");
    assert.equal((await saved()).length,2);
    console.log("PASS Enter waits for final result and saves once");
    const idBefore = (await saved())[1].id;
    await click("#two");
    await page.waitForFunction(() => document.querySelector("[data-va=popup]").shadowRoot.querySelector("#comment").value === "Réduire la marge. Réduire");
    await checkRow();
    await page.keyboard.press("Enter");
    await note.waitFor({state:"detached"});
    const updated = await saved();
    assert.equal(updated.length,2);
    assert.equal(updated[1].id,idBefore);
    assert.equal(updated[1].comment,"Réduire la marge. Réduire la marge.");
    console.log("PASS auto-start on existing area and Enter updates the original annotation");
    await page.locator(".va-marker").first().click();
    assert.equal(await note.isEditable(),true);
    assert.equal(await status.textContent(),"");
    await settings({dictationLanguage:"en"});
    await page.click("#dictate"); await page.waitForFunction(() => document.querySelector("[data-va=popup]").shadowRoot.querySelector("#comment").value.split("Réduire").length === 3);
    await page.keyboard.press("Enter");
    await page.getByText("OpenAI could not transcribe this note.").waitFor();
    assert.equal(await note.isEditable(),true);
    assert.equal((await saved())[0].comment,"À faire Réduire la marge.");
    console.log("PASS edit stays manual, API failure preserves original note");
    await page.keyboard.press("Escape");
    await settings({dictationLanguage:"fr"});
    await page.locator(".va-marker").first().click();
    await note.fill("Révision");
    await page.click("#dictate");
    await page.getByText("Stop", {exact:true}).waitFor();
    await page.evaluate(() => document.querySelector("[data-va=popup]").remove());
    await page.locator(".va-marker").last().click();
    await note.fill("Suivant");
    await page.click("#dictate");
    await partial();
    await page.keyboard.press("Escape");
    assert.equal((await saved())[1].comment,updated[1].comment);
    console.log("PASS interrupted capture cannot fill the next note");
    const config = await context.newPage();
    await config.goto(`chrome-extension://${id}/popup.html`);
    assert.equal(await config.locator("#auto-dictation").isChecked(),true);
    await config.selectOption("#language","auto");
    await config.locator("label:has(#auto-dictation)").click();
    await config.reload();
    await config.waitForFunction(() => document.querySelector("#language").value === "auto");
    assert.equal(await config.locator("#auto-dictation").isChecked(),false);
    await config.goto(`chrome-extension://${id}/dictation.html`);
    await config.click("#allow");
    await config.getByText(/Microphone allowed/).waitFor();
    console.log("PASS settings stored and permission check");
  }
} catch (error) {
  console.error(await page?.locator("[data-va=popup]").evaluateAll(els=>els.map(e=>e.shadowRoot?.querySelector(".popup")?.innerText)));
  throw error;
} finally {
  await context?.close();
  rmSync(tmp,{recursive:true,force:true});
}
