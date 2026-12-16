// The extension owns the microphone. Only the worker can open this port.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "capture" || port.sender.tab) return;
  let stream, context, node, closed = false;
  function release() {
    closed = true;
    stream?.getTracks().forEach(t => t.stop());
    if (context && context.state !== "closed") context.close();
  }
  port.onDisconnect.addListener(release);
  port.onMessage.addListener(() => {
    if (node && !closed) node.port.postMessage("flush");
  });

  async function capture() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (closed) return release();
      context = new AudioContext({ sampleRate: 24000 });
      await context.audioWorklet.addModule("pcm.js");
      if (closed) return;
      node = new AudioWorkletNode(context, "pcm", { channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = ({ data }) => {
        if (closed) return;
        if (!data) {
          release();
          port.postMessage({ type: "stop" });
          return;
        }
        const audio = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
        port.postMessage({ type: "audio", audio });
      };
      stream.getAudioTracks()[0].onended = () => {
        if (!closed) port.postMessage({ type: "error", message: "Microphone disconnected." });
      };
      context.createMediaStreamSource(stream).connect(node).connect(context.destination);
      await context.resume();
      if (!closed) port.postMessage({ type: "listening" });
    } catch (error) {
      if (!closed) port.postMessage({ type: "error", setup: error.name === "NotAllowedError",
        message: error.name === "NotAllowedError" ? "Allow microphone access in setup." : "Microphone unavailable." });
      release();
    }
  }
  capture();
});
