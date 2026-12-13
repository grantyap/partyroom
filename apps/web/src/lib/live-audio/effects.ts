// Presets contain only stable effect/parameter IDs and values. Audio nodes belong to the engine.
export interface Parameter {
  id: string;
  label: string;
  min: number;
  max: number;
  initial: number;
  unit: string;
}

export const vocalEffects = {
  gain: {
    label: "Input gain",
    parameters: [{ id: "level", label: "Level", min: -24, max: 6, initial: 0, unit: "dB" }],
  },
  delay: {
    label: "Delay",
    parameters: [
      { id: "time", label: "Time", min: 50, max: 750, initial: 250, unit: "ms" },
      { id: "mix", label: "Mix", min: 0, max: 100, initial: 20, unit: "%" },
    ],
  },
  reverb: {
    label: "Reverb",
    parameters: [{ id: "mix", label: "Mix", min: 0, max: 100, initial: 25, unit: "%" }],
  },
} satisfies Record<string, { label: string; parameters: Parameter[] }>;

export type EffectId = keyof typeof vocalEffects;
export interface EffectSlot {
  effect: EffectId;
  bypassed: boolean;
  values: Record<string, number>;
}

export function createVocalChain(): EffectSlot[] {
  return (["gain", "delay", "reverb"] as const).map((effect) => ({
    effect,
    bypassed: effect !== "gain",
    values: Object.fromEntries(vocalEffects[effect].parameters.map((p) => [p.id, p.initial])),
  }));
}

export interface VocalProcessor {
  readonly latencySamples: number;
  update(slot: number, settings: EffectSlot): void;
  dispose(): void;
}
