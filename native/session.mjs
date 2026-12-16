// One manually committed turn per note. The page never supplies a URL or credentials.
export function transcribe(socket, emit, language) {
  const pending = [];
  let ready = false, committed = false, done = false;
  let itemId, samples = 0;
  const finals = new Map();
  const send = (event) => socket.send(JSON.stringify(event));
  function finish(result) {
    if (done) return;
    done = true;
    clearTimeout(deadline);
    emit(result);
    socket.terminate();
  }
  const fail = (message) => finish({ type: "error", message });
  let deadline = setTimeout(() => fail("OpenAI connection timed out."), 12000);

  socket.on("open", () => send({
    type: "session.update",
    session: { type: "transcription", audio: { input: {
      format: { type: "audio/pcm", rate: 24000 },
      transcription: {
        model: "gpt-live-transcribe", delay: "low",
        ...(language === "auto" ? {} : { languages: [language === "en" ? "en" : "fr"] }),
        keywords: ["Vue", "Nuxt UI", "Tailwind CSS", "dropdown", "padding", "sidebar"],
      },
      turn_detection: null,
    } } },
  }));
  socket.on("unexpected-response", (_, response) => {
    response.destroy();
    fail([401, 403].includes(response.statusCode) ? "Check your OpenAI key and project access."
      : response.statusCode === 429 ? "Check your OpenAI quota." : "OpenAI connection failed.");
  });
  socket.on("error", () => fail("Could not reach OpenAI."));
  socket.on("close", () => fail("OpenAI disconnected."));
  socket.on("message", (data) => {
    if (done) return;
    let event;
    try { event = JSON.parse(data); } catch { return fail("Invalid OpenAI response."); }
    switch (event.type) {
      case "session.updated":
        if (ready) return;
        ready = true;
        clearTimeout(deadline);
        for (const packet of pending.splice(0)) send(packet);
        if (committed) commit();
        return;
      case "input_audio_buffer.committed":
        itemId = event.item_id;
        break;
      case "conversation.item.input_audio_transcription.delta":
        if (event.delta) emit({ type: "delta", text: event.delta });
        return;
      case "conversation.item.input_audio_transcription.completed":
        finals.set(event.item_id, event.transcript?.trim());
        break;
      case "conversation.item.input_audio_transcription.failed":
      case "error":
        return fail(event.error?.code === "insufficient_quota"
          ? "Check your OpenAI quota." : "OpenAI could not transcribe this note.");
      default: return;
    }
    // Completion and commit acknowledgement can arrive in either order.
    if (committed && itemId && finals.has(itemId)) {
      const text = finals.get(itemId);
      if (text) finish({ type: "final", text });
      else fail("No speech detected. Try again.");
    }
  });

  function commit() {
    send({ type: "input_audio_buffer.commit" });
    deadline = setTimeout(() => fail("Transcription timed out."), 15000);
  }
  return (packet) => {
    if (done || committed) return;
    if (packet.type === "audio") {
      samples += Buffer.byteLength(packet.audio, "base64") / 2;
      if (samples > 125 * 24000) return fail("Dictation limit reached.");
      const event = { type: "input_audio_buffer.append", audio: packet.audio };
      if (ready) send(event);
      else pending.push(event);
    } else if (packet.type === "stop") {
      if (samples < 2400) return fail("Recording too short. Try again.");
      committed = true;
      if (ready) commit();
    }
  };
}
