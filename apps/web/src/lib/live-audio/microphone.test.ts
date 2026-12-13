import { afterEach, expect, test, mock } from "bun:test";
import { createVocalChain } from "./effects";
import { Microphone } from "./microphone";
import { createWebAudioProcessor } from "./web-audio";

const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
const originalMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

afterEach(() => {
  if (originalAudioContext) Object.defineProperty(globalThis, "AudioContext", originalAudioContext);
  else Reflect.deleteProperty(globalThis, "AudioContext");
  if (originalMedia) Object.defineProperty(navigator, "mediaDevices", originalMedia);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

test("muting during the permission prompt releases a late stream without connecting it", async () => {
  const pending = Promise.withResolvers<MediaStream>();
  const close = mock(async () => {});
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: class {
      async resume() {}
      close = close;
    },
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => pending.promise },
  });
  const stop = mock(() => {});
  const mic = new Microphone();
  const result = mic.start(createVocalChain(), () => {});
  mic.stop();
  pending.resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  expect(await result).toBeUndefined();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test("the chain round-trips as data and applies bypass and bounded parameters in place", () => {
  const chain = createVocalChain();
  expect(JSON.parse(JSON.stringify(chain))).toEqual(chain);
  const param = () => ({
    value: 1,
    setTargetAtTime(value: number) {
      this.value = value;
    },
  });
  const gains: ReturnType<typeof param>[] = [];
  const delayTime = param();
  const context = {
    createGain() {
      const gain = param();
      gains.push(gain);
      return { ...node, gain };
    },
    createDelay: () => ({ ...node, delayTime }),
    currentTime: 0,
  };
  const node = { context, connect: mock(() => {}), disconnect: mock(() => {}) };
  const processor = createWebAudioProcessor(node as unknown as AudioNode, {} as AudioNode, chain);
  expect(gains[0].value).toBe(1);
  processor.update(0, { effect: "gain", bypassed: false, values: { level: -6 } });
  expect(gains[0].value).toBeCloseTo(0.501, 3);
  processor.update(0, { ...chain[0], bypassed: true });
  expect(gains[0].value).toBe(1);
  processor.update(1, { effect: "delay", bypassed: false, values: { time: 5000, mix: 25 } });
  expect(delayTime.value).toBe(0.75);
  expect(gains[1].value).toBe(0.75);
  processor.update(1, chain[1]);
  expect(gains[1].value).toBe(1);
  expect(processor.latencySamples).toBe(0);
  processor.dispose();
  expect(node.disconnect).toHaveBeenCalled();
});
