import type { SynthesizedName } from "./synth";

type Recording = {
  label: string;
  /** The button-sounds file, without its extension */
  recording: string;
  /** How many takes the file holds */
  takes: number;
  /** Plays only the press, without the release that follows it */
  pressOnly?: boolean;
};
type Synthesized = { label: string; synthesized: SynthesizedName };

export type Sound = Recording | Synthesized;

export const meanings = {
  placed: { name: "Placed", description: "A task lands in a column" },
  claimed: { name: "Claimed", description: "Someone takes a task" },
  released: { name: "Released", description: "A task is free again" },
  done: { name: "Done", description: "A task reaches Done" },
  attention: { name: "Needs you", description: "An agent hands a task over for review" },
} as const;

export type Meaning = keyof typeof meanings;

export const soundSets = {
  latch: {
    name: "Latch",
    sounds: {
      placed: { label: "Rubber button", recording: "low-thumps", takes: 6, pressOnly: true },
      claimed: { label: "Lock closing", recording: "lock-closed", takes: 5 },
      released: { label: "Lock opening", recording: "lock-open", takes: 6 },
      done: { label: "Muted string", recording: "tonal-on", takes: 4 },
      attention: { label: "Two knocks", synthesized: "two-knocks" },
    },
  },
  flint: {
    name: "Flint",
    sounds: {
      placed: { label: "Gritty click", recording: "treadmill-flinty", takes: 4, pressOnly: true },
      claimed: { label: "Camera latch", recording: "camera-latch", takes: 5 },
      released: { label: "Dome pop", recording: "popper-empty", takes: 5 },
      done: { label: "Trigger snap", recording: "sd-resonant", takes: 6 },
      attention: { label: "Tin cry", synthesized: "tin-cry" },
    },
  },
  tin: {
    name: "Tin",
    sounds: {
      placed: { label: "Tin tap", synthesized: "tin-tap" },
      claimed: { label: "High to low", synthesized: "tin-close" },
      released: { label: "Low to high", synthesized: "tin-open" },
      done: { label: "Tin ring", synthesized: "tin-ring" },
      attention: { label: "Tin cup, twice", synthesized: "tin-cup" },
    },
  },
} satisfies Record<string, { name: string; sounds: Record<Meaning, Sound> }>;

export type SoundSet = keyof typeof soundSets;

// The set each meaning takes its sound from when the page loads
export const defaultPicks: Record<Meaning, SoundSet> = {
  placed: "flint",
  claimed: "latch",
  released: "latch",
  done: "tin",
  attention: "tin",
};
