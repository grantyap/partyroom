import { vocalEffects, type EffectId, type EffectSlot, type VocalProcessor } from "./effects";

interface Stage {
  output: AudioNode;
  latencySamples: number;
  apply(values: Record<string, number>, bypassed: boolean): void;
}

function createStage(input: AudioNode, effect: EffectId): Stage {
  const context = input.context;
  const ramp = (param: AudioParam, value: number) =>
    param.setTargetAtTime(value, context.currentTime, 0.01);
  const dry = context.createGain();
  input.connect(dry);
  if (effect === "gain") {
    return {
      output: dry,
      latencySamples: 0,
      apply: ({ level }, bypassed) => ramp(dry.gain, bypassed ? 1 : 10 ** (level / 20)),
    };
  }

  const output = context.createGain();
  const wet = context.createGain();
  wet.gain.value = 0;
  dry.connect(output);
  wet.connect(output);
  let delay: DelayNode | undefined;
  let processor: DelayNode | ConvolverNode | undefined;

  return {
    output,
    // An intentional echo doesn't shift the direct signal.
    latencySamples: 0,
    apply({ mix, time }, bypassed) {
      if (!processor && !bypassed) {
        if (effect === "delay") {
          processor = delay = context.createDelay(1);
          delay.delayTime.value = time / 1000;
        } else {
          const reverb = context.createConvolver();
          const impulse = context.createBuffer(
            1,
            Math.floor(context.sampleRate * 1.5),
            context.sampleRate,
          );
          const samples = impulse.getChannelData(0);
          for (let i = 0; i < samples.length; i++) {
            samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length) ** 3;
          }
          reverb.buffer = impulse;
          processor = reverb;
        }
        input.connect(processor);
        processor.connect(wet);
      }
      if (delay) ramp(delay.delayTime, time / 1000);
      const fraction = bypassed ? 0 : mix / 100;
      ramp(dry.gain, 1 - fraction);
      ramp(wet.gain, fraction);
    },
  };
}

export function createWebAudioProcessor(
  input: AudioNode,
  output: AudioNode,
  chain: EffectSlot[],
): VocalProcessor {
  let previous = input;
  const stages = chain.map((slot) => {
    const stage = createStage(previous, slot.effect);
    previous = stage.output;
    return { ...stage, effect: slot.effect };
  });
  function update(index: number, slot: EffectSlot) {
    const stage = stages[index];
    if (!stage || stage.effect !== slot.effect) throw new Error("Unknown vocal effect slot");
    const values: Record<string, number> = {};
    for (const { id, min, max, initial } of vocalEffects[slot.effect].parameters) {
      const value = slot.values[id];
      values[id] = Number.isFinite(value) ? Math.max(min, Math.min(value, max)) : initial;
    }
    stage.apply(values, slot.bypassed);
  }
  chain.forEach((slot, index) => update(index, slot));
  previous.connect(output);
  return {
    latencySamples: stages.reduce((total, stage) => total + stage.latencySamples, 0),
    update,
    dispose() {
      input.disconnect();
      for (const stage of stages) stage.output.disconnect();
    },
  };
}
