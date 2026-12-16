import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { parseEnv } from "node:util";
import WebSocket from "ws";
import { transcribe } from "./session.mjs";

function reply(event) {
  const data = Buffer.from(JSON.stringify(event));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([size, data]));
}

const envFile = new URL(".env.local", import.meta.url);
function readConfig() {
  const stat = lstatSync(envFile, { throwIfNoEntry: false });
  if (!stat) return "";
  if (!stat.isFile()) throw new Error("Invalid configuration file");
  return readFileSync(envFile, "utf8");
}

function saveKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!/^sk-[A-Za-z0-9_-]{16,1024}$/.test(key))
    return reply({ type: "error", message: "Paste a complete OpenAI key starting with sk-." });

  const previous = readConfig();
  const entry = "OPENAI_API_KEY=" + key;
  const pattern = /^[ \t]*(?:export[ \t]+)?OPENAI_API_KEY[ \t]*=.*$/gm;
  const updated = pattern.test(previous)
    ? previous.replace(pattern, entry)
    : previous + (previous && !previous.endsWith("\n") ? "\n" : "") + entry + "\n";
  if (parseEnv(updated).OPENAI_API_KEY !== key) throw new Error("Invalid configuration");
  const tmp = new URL(".env-" + randomUUID(), import.meta.url);
  try {
    writeFileSync(tmp, updated, { mode: 0o600, flag: "wx" });
    renameSync(tmp, envFile);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
  reply({ type: "key-status", configured: true });
}

let handle;
function receive(packet) {
  if (handle) return handle(packet);
  let key;
  try {
    if (packet.type === "save-key") return saveKey(packet.key);
    key = parseEnv(readConfig()).OPENAI_API_KEY?.trim();
    if (packet.type === "key-status") return reply({ type: "key-status", configured: !!key });
  } catch {
    return reply({ type: "error", message: "Cannot access the local configuration file." });
  }
  if (packet.type !== "start") return;
  if (!key) return reply({ type: "error", setup: true, message: "OpenAI key missing. Check dictation setup." });
  const socket = new WebSocket("wss://api.openai.com/v1/realtime?intent=transcription", {
    headers: { Authorization: "Bearer " + key }, handshakeTimeout: 10000,
  });
  handle = transcribe(socket, reply, packet.language);
  reply({ type: "capture" });
}

// Chrome Native Messaging frames on macOS and Linux (little-endian).
let buffer = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (length > 65536) process.exit(1);
    if (buffer.length < length + 4) return;
    receive(JSON.parse(buffer.subarray(4, length + 4)));
    buffer = buffer.subarray(length + 4);
  }
});
process.stdin.on("end", () => process.exit(0));
