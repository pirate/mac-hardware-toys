// All wave buffers contain mono time-domain samples, oldest first. The scopes
// and hardware meters consume these same buffers at their stated sample rate.
export const size = 1024;
const tau = 2 * Math.PI;
export const clamp = (n, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, n));

export function rms(samples) {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / samples.length);
}

export class Oscillators {
  constructor() {
    this.phases = new Map();
  }
  render(tones, time, rate) {
    const out = new Float32Array(size);
    const next = new Map();
    for (const tone of tones) {
      const prev = this.phases.get(tone.id);
      const hz = Math.min(Math.max(tone.hz, 0), 0.48 * rate);
      const phase = prev
        ? (prev.phase + (tau * Math.min(0.1, time - prev.time) * (hz + prev.hz)) / 2) % tau
        : 0;
      next.set(tone.id, { hz, phase, time });
      if (!tone.level || !hz) continue;
      const step = (tau * hz) / rate;
      for (let i = 0; i < size; i++) out[i] += tone.level * Math.sin(phase + (i - size + 1) * step);
    }
    this.phases = next;
    return out;
  }
}

export function pulse(time, period, amplitude = 0.8) {
  if (time < 0 || !(period > 0)) return 0;
  const beat = Math.floor(time / period);
  const phase = time - beat * period;
  return phase < 0.035
    ? Math.min(1, amplitude * (beat % 4 === 0 ? 1.35 : 1)) * Math.exp(-phase / 0.01155)
    : 0;
}

export function clickWave(elapsed, period, hz, rate, gain = 1) {
  const samples = new Float32Array(size);
  if (!(period > 0)) return samples;
  for (let i = 0; i < samples.length; i++) {
    const time = elapsed + (i - size + 1) / rate;
    if (time >= 0) {
      const phase = time % period;
      samples[i] = gain * pulse(time, period) * Math.sin(tau * hz * phase);
    }
  }
  return samples;
}

// The local CLI uses a first-order high pass followed by a first-order low
// pass. Evaluate its transfer function for a tone and its recurrence for PCM.
export function bandGain(hz, low, high, rate) {
  const poleHigh = rate / (rate + tau * low);
  const poleLow = rate / (rate + tau * high);
  const s = 4 * Math.sin((Math.PI * hz) / rate) ** 2;
  return (
    (poleHigh * Math.sqrt(s / ((1 - poleHigh) ** 2 + poleHigh * s)) * (1 - poleLow)) /
    Math.sqrt((1 - poleLow) ** 2 + poleLow * s)
  );
}

export function filter(samples, low, high, rate) {
  const out = new Float32Array(samples.length);
  const hp = rate / (rate + tau * low),
    lp = (tau * high) / (rate + tau * high);
  let previous = 0,
    highPass = 0,
    lowPass = 0;
  for (let i = 0; i < samples.length; i++) {
    highPass = hp * (highPass + samples[i] - previous);
    lowPass += lp * (highPass - lowPass);
    out[i] = lowPass;
    previous = samples[i];
  }
  return out;
}

export function resample(wave, from, to, count = size) {
  // Align the most recent sample in both streams; the microphone analyser may
  // contain more history than a single scope window.
  const result = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const pos = wave.length - 1 - ((count - 1 - i) * from) / to;
    if (pos < 0) continue;
    const j = Math.floor(pos),
      f = pos - j;
    result[i] = wave[j] + f * ((wave[j + 1] ?? wave[j]) - wave[j]);
  }
  return result;
}

export class MotionHistory {
  constructor() {
    this.samples = new Float32Array(size);
    this.index = null;
    this.last = 0;
  }
  update(time, value) {
    // Browser motion events arrive irregularly. Regrid to a 60 Hz history
    // so a motion waveform and its spectrum share an honest time axis.
    const index = Math.floor(time * 60);
    const n = this.index === null ? 1 : Math.min(size, Math.max(0, index - this.index));
    if (n) {
      this.samples.copyWithin(0, n);
      for (let i = 0; i < n; i++)
        this.samples[size - n + i] = this.last + ((value - this.last) * (i + 1)) / n;
    } else this.samples[size - 1] = value;
    this.index = index;
    this.last = value;
    return this.samples;
  }
}

export class Beats {
  constructor() {
    this.reset();
  }
  reset() {
    this.baseline = 0;
    this.previous = 0;
    this.armed = true;
    this.last = -Infinity;
    this.period = 0;
    this.intervals = [];
  }
  update(time, value, minBpm, maxBpm) {
    if (time - this.last > 2.4 && this.intervals.length) this.reset();
    this.baseline += 0.065 * (value - this.baseline);
    if (value < this.baseline * 1.04 + 0.002) this.armed = true;
    const threshold = Math.max(0.004, this.baseline * 1.2);
    if (
      this.armed &&
      value > threshold &&
      value > this.previous + 0.001 &&
      time - this.last > (60 / maxBpm) * 0.8
    ) {
      const gap = time - this.last;
      if (gap >= (60 / maxBpm) * 0.95 && gap <= (60 / minBpm) * 1.05) {
        this.intervals.push(gap);
        if (this.intervals.length > 6) this.intervals.shift();
        const sorted = [...this.intervals].sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        this.period =
          sorted.length >= 2 && sorted.filter((v) => Math.abs(v - med) < med * 0.18).length >= 2
            ? med
            : 0;
      } else {
        this.intervals = [];
        this.period = 0;
      }
      this.last = time;
      this.armed = false;
    }
    this.previous = value;
    const locked = this.period > 0 && time - this.last < Math.min(2.4, 2.3 * this.period);
    const phase = locked ? time - this.last : -1;
    return {
      bpm: locked ? 60 / this.period : null,
      elapsed: phase,
      period: this.period,
      beat: time - this.last >= 0 && time - this.last < 0.08,
    };
  }
}

export function motionPitch(samples, rate) {
  const block = samples.subarray(samples.length - 256);
  let mean = 0;
  for (const v of block) mean += v / block.length;
  let energy = 0;
  const window = block.map(
    (v, i) => (v - mean) * (0.5 - 0.5 * Math.cos((tau * i) / (block.length - 1)))
  );
  for (const v of window) energy += v * v;
  if (energy < 0.00001) return 0;
  // A short Goertzel bank can resolve subaudio motion, including a shake
  // below the audible range. Reject a broadband impulse as an unpitched tap.
  let peak = 0,
    index = 0;
  for (let k = 2; k < block.length / 2; k++) {
    const coeff = 2 * Math.cos((tau * k) / block.length);
    let a = 0,
      b = 0;
    for (const v of window) {
      const next = v + coeff * a - b;
      b = a;
      a = next;
    }
    const power = a * a + b * b - coeff * a * b;
    if (power > peak) {
      peak = power;
      index = k;
    }
  }
  return peak > energy * block.length * 0.08 ? (index * rate) / block.length : 0;
}

export function shiftMotion(samples, ratio, rate, time) {
  if (ratio === 1) return samples;
  const result = new Float32Array(samples.length),
    span = 1.2;
  const read = (pos) => {
    if (pos < 0) return 0;
    const i = Math.floor(pos);
    return samples[i] + (pos - i) * ((samples[i + 1] ?? samples[i]) - samples[i]);
  };
  for (let i = 0; i < result.length; i++) {
    const t = time + (i - size + 1) / rate;
    const phase = ((((t * Math.abs(1 - ratio)) / span) % 1) + 1) % 1,
      other = (phase + 0.5) % 1;
    const mix = Math.sin(Math.PI * phase) ** 2;
    const delay = (p) => (ratio > 1 ? 1 - p : p) * span * rate;
    result[i] = mix * read(i - delay(phase)) + (1 - mix) * read(i - delay(other));
  }
  return result;
}
