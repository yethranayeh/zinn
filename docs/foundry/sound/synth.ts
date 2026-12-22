// Synthesized sounds: each strike is a few fading tones, like a small struck object.

type Tone = { frequency: number; level: number; decay: number };
type Strike = { at: number; level?: number; tones: Array<Tone> };

// A tone is inaudible after this many decay times
const DECAYS_TO_SILENCE = 7;
// Each strike varies slightly in pitch, so repeats do not sound identical
const PITCH_VARIATION = 0.015;
// Ramps the start of a strike, so it does not begin with a digital click
const ATTACK_SECONDS = 0.001;

// Uneven frequency ratios are what make a struck sheet sound like metal
const tin = (frequency: number, decay: number): Array<Tone> => [
  { frequency, level: 1, decay },
  { frequency: frequency * 2.32, level: 0.5, decay: decay * 0.6 },
  { frequency: frequency * 3.87, level: 0.25, decay: decay * 0.35 },
  { frequency: frequency * 5.6, level: 0.12, decay: decay * 0.2 },
];

const knock: Array<Tone> = [
  { frequency: 190, level: 1, decay: 0.05 },
  { frequency: 430, level: 0.6, decay: 0.03 },
  { frequency: 900, level: 0.3, decay: 0.012 },
];

// Tin crackles when it is bent: many tiny strikes that swell and fade
function tinCry(): Array<Strike> {
  const grains = 70;
  const duration = 0.55;
  return Array.from({ length: grains }, () => {
    const position = Math.random();
    return {
      at: position * duration,
      level: Math.sin(position * Math.PI) * (0.3 + Math.random() * 0.7),
      tones: tin(1400 + Math.random() * 1600, 0.005),
    };
  });
}

export const synthesized = {
  "tin-tap": () => [{ at: 0, tones: tin(420, 0.045) }],
  "tin-close": () => [
    { at: 0, tones: tin(880, 0.05) },
    { at: 0.09, tones: tin(590, 0.08) },
  ],
  "tin-open": () => [
    { at: 0, tones: tin(590, 0.05) },
    { at: 0.09, tones: tin(880, 0.08) },
  ],
  "tin-ring": () => [
    { at: 0, tones: tin(660, 0.08) },
    { at: 0.1, tones: tin(990, 0.28) },
  ],
  "tin-cup": () => [
    { at: 0, tones: tin(990, 0.35) },
    { at: 0.22, tones: tin(990, 0.5) },
  ],
  "tin-cry": tinCry,
  "two-knocks": () => [
    { at: 0, tones: knock },
    { at: 0.16, tones: knock },
  ],
} satisfies Record<string, () => Array<Strike>>;

export type SynthesizedName = keyof typeof synthesized;

export function renderStrikes(
  strikes: Array<Strike>,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const endOf = ({ at, tones }: Strike) =>
    at + Math.max(...tones.map(({ decay }) => decay)) * DECAYS_TO_SILENCE;
  const samples = new Float32Array(Math.ceil(Math.max(...strikes.map(endOf)) * sampleRate));

  for (const strike of strikes) {
    const start = Math.floor(strike.at * sampleRate);
    const pitch = 1 + (Math.random() * 2 - 1) * PITCH_VARIATION;
    for (const { frequency, level, decay } of strike.tones) {
      const length = Math.floor(decay * DECAYS_TO_SILENCE * sampleRate);
      for (let index = 0; index < length && start + index < samples.length; index++) {
        const time = index / sampleRate;
        const envelope = Math.min(time / ATTACK_SECONDS, 1) * Math.exp(-time / decay);
        samples[start + index] +=
          Math.sin(2 * Math.PI * frequency * pitch * time) * envelope * level * (strike.level ?? 1);
      }
    }
  }

  return samples;
}
