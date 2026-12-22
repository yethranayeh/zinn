import type { Sound } from "./sounds";

import { renderStrikes, synthesized } from "./synth";

const RECORDINGS_URL = "https://cdn.jsdelivr.net/npm/button-sounds@1.0.2/assets";

// In a recording, take N starts at second N with its press. The release follows 200 ms later.
const PRESS_SECONDS = 0.19;
const TAKE_SECONDS = 0.99;
const SAMPLE_RATE = 48_000;
// Every sound plays at the same peak, so a louder recording does not stand out
const PEAK_LEVEL = 0.3;

const recordings = new Map<string, Promise<AudioBuffer>>();
let context: AudioContext | undefined;

function loadRecording(name: string) {
  let recording = recordings.get(name);
  if (!recording) {
    // An offline context decodes before the first click, when a browser does not allow playback yet
    recording = fetch(`${RECORDINGS_URL}/${name}.mp3`)
      .then((response) => response.arrayBuffer())
      .then((data) => new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(data));
    recordings.set(name, recording);
  }
  return recording;
}

export function preload(sounds: Array<Sound>) {
  for (const sound of sounds) {
    if ("recording" in sound) {
      void loadRecording(sound.recording);
    }
  }
}

function peakOf(buffer: AudioBuffer, offset: number, duration: number) {
  const start = Math.floor(offset * buffer.sampleRate);
  const end = Math.floor((offset + duration) * buffer.sampleRate);
  let peak = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    for (const sample of buffer.getChannelData(channel).subarray(start, end)) {
      peak = Math.max(peak, Math.abs(sample));
    }
  }
  return peak;
}

async function clipOf(sound: Sound) {
  if ("recording" in sound) {
    return {
      buffer: await loadRecording(sound.recording),
      offset: 1 + Math.floor(Math.random() * sound.takes),
      duration: sound.pressOnly ? PRESS_SECONDS : TAKE_SECONDS,
    };
  }
  const samples = renderStrikes(synthesized[sound.synthesized](), SAMPLE_RATE);
  const buffer = new AudioBuffer({ length: samples.length, sampleRate: SAMPLE_RATE });
  buffer.copyToChannel(samples, 0);
  return { buffer, offset: 0, duration: buffer.duration };
}

export async function play(sound: Sound) {
  context ??= new AudioContext();
  const resumed = context.resume();
  const { buffer, offset, duration } = await clipOf(sound);
  await resumed;

  const gain = new GainNode(context, { gain: PEAK_LEVEL / peakOf(buffer, offset, duration) });
  const source = new AudioBufferSourceNode(context, { buffer });
  source.connect(gain).connect(context.destination);
  source.start(0, offset, duration);
}
