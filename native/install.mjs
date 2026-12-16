import { copyFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (parseInt(process.versions.node, 10) < 22 || !["darwin", "linux"].includes(process.platform))
  throw new Error("Use Node 22+ on macOS or Linux.");
const mac = process.platform === "darwin";
const base = join(homedir(), mac ? "Library/Application Support" : ".config");
const runtime = join(base, "Visual Annotator");
const hosts = join(base, mac ? "Google/Chrome" : "google-chrome", "NativeMessagingHosts");
const source = fileURLToPath(new URL(".", import.meta.url));
// Chrome derives an unpacked extension ID from the absolute folder path.
const folder = realpathSync(process.argv[2] || join(source, ".."));
const id = createHash("sha256").update(folder).digest("hex").slice(0, 32)
  .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
const name = "com.visual_annotator.dictation";
mkdirSync(runtime, { recursive: true, mode: 0o700 });
mkdirSync(hosts, { recursive: true });
for (const file of ["host.mjs", "session.mjs", "package.json", "package-lock.json"])
  copyFileSync(join(source, file), join(runtime, file));
execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: runtime });
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const path = join(runtime, "run");
writeFileSync(path, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(runtime, "host.mjs"))}\n`, { mode: 0o700 });
writeFileSync(join(hosts, name + ".json"), JSON.stringify({
  name, description: "Visual Annotator OpenAI dictation", path, type: "stdio",
  allowed_origins: [`chrome-extension://${id}/`],
}, null, 2));
console.log("Installed for", id, "in", runtime);
