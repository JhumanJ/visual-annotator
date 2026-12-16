import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { transcribe } from "../native/session.mjs";

function fixture(lang = "fr") {
  const sent = [], received = [];
  const socket = new EventEmitter();
  socket.send = json => sent.push(JSON.parse(json));
  socket.terminate = () => socket.emit("close");
  const send = transcribe(socket, msg => received.push(msg), lang);
  const event = (type, extra) => socket.emit("message", JSON.stringify({ type, ...extra }));
  socket.emit("open");
  const audio = () => send({ type: "audio", audio: Buffer.alloc(4800).toString("base64") });
  const stop = () => send({ type: "stop" });
  return { sent, received, socket, event, audio, stop };
}

test("a fast stop buffers audio through setup and commits once", () => {
  const { sent, received, event, audio, stop } = fixture();
  audio(); stop(); stop(); audio();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].session.audio.input.transcription.languages, ["fr"]);
  event("session.updated");
  assert.deepEqual(sent.map(e => e.type), ["session.update", "input_audio_buffer.append", "input_audio_buffer.commit"]);
  event("conversation.item.input_audio_transcription.delta", { delta: "Bon" });
  event("conversation.item.input_audio_transcription.completed", { item_id: "other", transcript: "other" });
  event("conversation.item.input_audio_transcription.completed", { item_id: "a", transcript: " Bonjour " });
  assert.equal(received.length, 1);
  event("input_audio_buffer.committed", { item_id: "a" });
  assert.deepEqual(received, [{ type: "delta", text: "Bon" }, { type: "final", text: "Bonjour" }]);
});

test("no language hint for auto, silence is not submitted", () => {
  const { sent, received, event, audio, stop } = fixture("auto");
  assert.equal(sent[0].session.audio.input.transcription.languages, undefined);
  event("session.updated"); audio(); stop();
  event("input_audio_buffer.committed", { item_id: "a" });
  event("conversation.item.input_audio_transcription.completed", { item_id: "a", transcript: "" });
  assert.equal(received[0].type, "error");
});
test("no audio means no commit", () => {
  const { received, sent, stop } = fixture();
  stop();
  assert.equal(sent.length, 1);
  assert.equal(received[0].type, "error");
});
test("connection errors do not leak upstream messages or double-fail", () => {
  const { received, event, socket } = fixture();
  event("error", { error: { message: "private" } });
  socket.emit("close");
  assert.equal(received.length, 1);
  assert.equal(received[0].type, "error");
  assert.ok(!received[0].message.includes("private"));
});
