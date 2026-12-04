/**
 * Builds the ringback tones in assets/sound/tones.
 *
 *   node scripts/generate-ringback-tones.mjs
 *
 * Every tone is synthesized here rather than downloaded: no library, no
 * licence to track, and files small enough not to matter. They are mono,
 * 16-bit, 8 kHz WAV, the same bandwidth as a phone line, which is all a sound
 * played into a phone call's earpiece can use anyway. Each file is exactly one
 * cycle of its cadence, so looping it plays the pattern forever.
 *
 * The output is committed. Re-run only to change a tone.
 */

import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RATE = 8000;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "sound", "tones");

/** Short fades on every edge, so a tone starting or stopping never clicks. */
const FADE_S = 0.012;

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => {
    const clamped = Math.max(-1, Math.min(1, value));
    data.writeInt16LE(Math.round(clamped * 32767), i * 2);
  });
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** A buffer of silence `seconds` long. */
function silence(seconds) {
  return new Float64Array(Math.round(seconds * RATE));
}

/** Two summed sine waves, steady, with soft edges: a telephone ringback burst. */
function dualTone(f1, f2, seconds, level = 0.35) {
  const out = silence(seconds);
  const fade = FADE_S * RATE;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const edge = Math.min(1, i / fade, (out.length - 1 - i) / fade);
    out[i] = level * edge * 0.5 * (Math.sin(2 * Math.PI * f1 * t) + Math.sin(2 * Math.PI * f2 * t));
  }
  return out;
}

/**
 * A struck note: a fundamental plus a few quieter overtones, dying away.
 * `partials` are [frequency multiple, level] pairs.
 */
function struck(freq, seconds, decay, partials, level = 0.45) {
  const out = silence(seconds);
  const attack = 0.004 * RATE;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    let value = 0;
    for (const [multiple, amount] of partials) {
      const f = freq * multiple;
      if (f >= RATE / 2) continue; // above what 8 kHz can carry
      // Higher overtones fade faster, as they do on a real bar or bell.
      value += amount * Math.sin(2 * Math.PI * f * t) * Math.exp((-t * decay * multiple) / 2);
    }
    const edge = Math.min(1, i / attack, (out.length - 1 - i) / (FADE_S * RATE));
    out[i] = level * edge * value * Math.exp(-t * decay);
  }
  return out;
}

/** Lays clips at given start times over a silent buffer of `seconds`. */
function arrange(seconds, placements) {
  const out = silence(seconds);
  for (const [start, clip] of placements) {
    const offset = Math.round(start * RATE);
    for (let i = 0; i < clip.length && offset + i < out.length; i++) out[offset + i] += clip[i];
  }
  return out;
}

const BELL = [
  [1, 1],
  [2.0, 0.35],
  [3.0, 0.15],
  [4.2, 0.08],
];
const BAR = [
  [1, 1],
  [4.0, 0.25],
  [9.2, 0.05],
];

const TONES = {
  // North American ringback: 440 + 480 Hz, 2 s on, 4 s off.
  us_ring: arrange(6, [[0, dualTone(440, 480, 2)]]),

  // British double ring: 400 + 450 Hz, 0.4 on, 0.2 off, 0.4 on, 2 s off.
  uk_ring: arrange(3, [
    [0, dualTone(400, 450, 0.4)],
    [0.6, dualTone(400, 450, 0.4)],
  ]),

  // The CEPT tone used across most of Europe: 425 Hz, 1 s on, 4 s off.
  euro_ring: arrange(5, [[0, dualTone(425, 425, 1)]]),

  // A low tone that swells and fades, once every 2.5 s. Nothing sharp in it.
  soft_pulse: (() => {
    const out = silence(2.5);
    const length = 1.1 * RATE;
    for (let i = 0; i < length; i++) {
      const t = i / RATE;
      const swell = Math.sin((Math.PI * i) / length) ** 2;
      out[i] = 0.32 * swell * (Math.sin(2 * Math.PI * 392 * t) + 0.25 * Math.sin(2 * Math.PI * 784 * t));
    }
    return out;
  })(),

  // Two bell notes, high then low (E5, C5), every 3 s.
  chime: arrange(3, [
    [0, struck(659.25, 1.4, 2.2, BELL)],
    [0.45, struck(523.25, 1.8, 1.8, BELL)],
  ]),

  // Three soft ascending marimba notes (C5, E5, G5), every 3 s.
  marimba: arrange(3, [
    [0, struck(523.25, 0.9, 5, BAR, 0.5)],
    [0.22, struck(659.25, 0.9, 5, BAR, 0.5)],
    [0.44, struck(783.99, 1.1, 4.5, BAR, 0.5)],
  ]),
};

mkdirSync(OUT, { recursive: true });
for (const [name, samples] of Object.entries(TONES)) {
  const file = join(OUT, `${name}.wav`);
  const bytes = wav(samples);
  writeFileSync(file, bytes);
  console.log(`${name}.wav  ${(samples.length / RATE).toFixed(1)}s  ${(bytes.length / 1024).toFixed(0)} KB`);
}
