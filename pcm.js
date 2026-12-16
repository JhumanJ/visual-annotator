// Send 50 ms mono frames. Flush the last incomplete frame before committing.
class PCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(1200);
    this.offset = 0;
    this.port.onmessage = () => {
      this.flush();
      this.port.postMessage(null);
      this.finished = true;
    };
  }
  flush() {
    if (this.offset) this.port.postMessage(this.frame.slice(0, this.offset));
    this.offset = 0;
  }
  process(inputs) {
    if (this.finished) return false;
    const channel = inputs[0][0];
    if (channel) for (const sample of channel) {
      this.frame[this.offset++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.offset === this.frame.length) this.flush();
    }
    return true;
  }
}
registerProcessor("pcm", PCM);
