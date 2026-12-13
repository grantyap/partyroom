import type { EffectSlot, VocalProcessor } from "./effects";
import { createWebAudioProcessor } from "./web-audio";

// One capture owns one context. Closing it also discards pending delay/reverb tails.
export class Microphone {
  readonly #context = new AudioContext({ latencyHint: "interactive" });
  #stream?: MediaStream;
  #output?: MediaStreamTrack;
  #processor?: VocalProcessor;
  #stopped = false;

  async start(chain: EffectSlot[], onEnded: () => void) {
    const context = this.#context;
    // Resume during the click gesture, before the browser's permission prompt.
    const ready = context.resume().catch(() => undefined);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (this.#stopped) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.#stream = stream;
      const [source] = stream.getAudioTracks();
      source.addEventListener("ended", onEnded, { once: true });
      await ready;
      if (this.#stopped) return;
      if (context.state !== "running" || source.readyState === "ended")
        throw new Error("Mic unavailable");
      const destination = context.createMediaStreamDestination();
      this.#output = destination.stream.getAudioTracks()[0];
      this.#processor = createWebAudioProcessor(
        context.createMediaStreamSource(stream),
        destination,
        chain,
      );
      return this.#output;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  update(index: number, slot: EffectSlot) {
    this.#processor?.update(index, slot);
  }

  stop() {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#output?.stop();
    this.#stream?.getTracks().forEach((track) => track.stop());
    this.#processor?.dispose();
    void this.#context.close();
  }
}
