import { sensorAvailable, cameraLight, connectSensor, sensorPoint, sensorErrorMessage } from './sensors.js';

// The browser supplies positions in the interaction surface. Keep contacts by ID
// so moving or releasing one finger never retunes the other fingers in a chord.
const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));
const keys = 'asdfghjk';
const notes = [0, 2, 4, 5, 7, 9, 11, 12];
const scales = {
  chromatic: Array.from({ length: 12 }, (_, i) => i),
  major: notes.slice(0, -1),
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  'minor-pentatonic': [0, 3, 5, 7, 10],
};
const roots = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const toHz = note => 440 * 2 ** ((note - 69) / 12);

function patchOptions(command) {
  const tokens = command.replace(/[|()]/g, ' ').split(/\s+/).filter(Boolean);
  const flag = (name, fallback) => {
    const i = tokens.findIndex(token => token === name || token.startsWith(name + '='));
    return i < 0 ? fallback : tokens[i].split('=')[1] ?? tokens[i + 1] ?? fallback;
  };
  const arg = (name, fallback, offset = 1) => {
    const i = tokens.indexOf(name);
    return i >= 0 && Number.isFinite(Number(tokens[i + offset])) ? Number(tokens[i + offset]) : fallback;
  };
  const root = String(flag('--root', 'C'));
  return {
    low: +flag('--low-hz', 500), high: +flag('--high-hz', 5000),
    axis: flag('--axis', null), sine: arg('sine', 440), bpm: arg('metronome', 120),
    shift: arg('frequency-shift', 1.5), gain: arg('volume-shift', 2),
    lowCut: arg('bandpass', 100), highCut: arg('bandpass', 2000, 2),
    mixSine: Number(command.match(/<\(sine\s+([\d.]+)/)?.[1] ?? 0),
    outputGain: +flag('--gain', 1), motorLevel: +flag('--level', 1), threshold: +flag('--threshold', 0.1),
    scale: scales[flag('--scale', 'major')] ?? scales.major,
    strength: +flag('--strength', 1),
    root: (roots[root[0]?.toUpperCase()] ?? 0) + (root[1] === '#' ? 1 : root[1] === 'b' ? -1 : 0),
  };
}

function snap(hz, options) {
  const note = 69 + 12 * Math.log2(hz / 440);
  let target = note;
  let distance = Infinity;
  const octave = Math.floor((note - options.root) / 12);
  for (let o = octave - 1; o <= octave + 1; o++) {
    for (const degree of options.scale) {
      const candidate = 12 * o + options.root + degree;
      if (Math.abs(candidate - note) < distance) {
        distance = Math.abs(candidate - note);
        target = candidate;
      }
    }
  }
  return toHz(note + (target - note) * options.strength);
}

// Two overlapping delay taps change pitch while preserving the microphone's
// waveform. Opposite Hann envelopes hide the instant each tap wraps around.
function micMonitor(ctx, source, master) {
  const windowSeconds = 0.045;
  const cycle = ctx.createBuffer(4, 2048, ctx.sampleRate);
  const lfo = ctx.createBufferSource();
  const split = ctx.createChannelSplitter(4);
  const highpass = ctx.createBiquadFilter(), lowpass = ctx.createBiquadFilter();
  const dry = ctx.createGain(), wet = ctx.createGain();
  const taps = [];
  dry.gain.value = wet.gain.value = 0;
  source.connect(highpass).connect(lowpass).connect(dry).connect(master);
  wet.connect(master);
  lfo.buffer = cycle; lfo.loop = true; lfo.connect(split);
  for (let i = 0; i < 2; i++) {
    const ramp = cycle.getChannelData(2 * i), envelope = cycle.getChannelData(2 * i + 1);
    for (let n = 0; n < ramp.length; n++) {
      ramp[n] = (n / ramp.length + i / 2) % 1;
      envelope[n] = Math.sin(Math.PI * ramp[n]) ** 2;
    }
    const tap = ctx.createDelay(0.1), depth = ctx.createGain(), crossfade = ctx.createGain();
    depth.gain.value = crossfade.gain.value = 0;
    split.connect(depth, 2 * i); depth.connect(tap.delayTime);
    split.connect(crossfade.gain, 2 * i + 1);
    lowpass.connect(tap).connect(crossfade).connect(wet);
    taps.push({ tap, depth, crossfade });
  }
  lfo.start();
  return {
    update(enabled, transform, ratio, options) {
      const time = ctx.currentTime;
      const amplitude = enabled ? (transform === 'volume-shift' ? options.gain : transform === 'mix' ? 0.5 : 1) : 0;
      const shifted = Math.abs(ratio - 1) > 0.002;
      const filtering = transform === 'bandpass';
      highpass.type = filtering ? 'highpass' : 'allpass';
      lowpass.type = filtering ? 'lowpass' : 'allpass';
      highpass.frequency.value = clamp(options.lowCut, 1, ctx.sampleRate * 0.49);
      lowpass.frequency.value = clamp(options.highCut, 1, ctx.sampleRate * 0.49);
      dry.gain.setTargetAtTime(shifted ? 0 : amplitude, time, 0.012);
      wet.gain.setTargetAtTime(shifted ? amplitude : 0, time, 0.012);
      if (!shifted) return;
      for (const { tap, depth } of taps) {
        tap.delayTime.setTargetAtTime(ratio > 1 ? windowSeconds : 0, time, 0.012);
        depth.gain.setTargetAtTime(ratio > 1 ? -windowSeconds : windowSeconds, time, 0.012);
      }
      lfo.playbackRate.setTargetAtTime(Math.abs(1 - ratio) * cycle.duration / windowSeconds, time, 0.015);
    },
    close() {
      lfo.stop(); lfo.disconnect(); split.disconnect();
      for (const { tap, depth, crossfade } of taps) { tap.disconnect(); depth.disconnect(); crossfade.disconnect(); }
      highpass.disconnect(); lowpass.disconnect(); dry.disconnect(); wet.disconnect();
    },
  };
}

export function initInput(surface, onChange) {
  const contacts = new Map();
  const voices = new Map();
  const listeners = new AbortController();
  const on = (node, event, callback, options = {}) =>
    node.addEventListener(event, callback, { ...options, signal: listeners.signal });
  const editable = node => node instanceof Element &&
    (node.isContentEditable || node.closest('input, select, textarea, button, a, [role="combobox"], [role="button"]'));
  let patch = { index: 0, source: 'trackpad-xy', transform: 'autotune', output: 'speaker', command: '' };
  let options = patchOptions('');
  let x = 0.5, y = 0.5, frequency = 440;
  let frame = 0, alive = true;
  let audio, master, mic, micRequest = 0, soundRequest = 0, sound = false;
  let started = performance.now(), transient;
  let sensorRequest, reading = null, sensorError = '', preferCamera = false;

  function wake() {
    if (!frame && alive && !document.hidden) frame = requestAnimationFrame(tick);
  }

  function coords(event) {
    const rect = surface.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / (rect.width || 1)),
             y: clamp(1 - (event.clientY - rect.top) / (rect.height || 1)) };
  }

  function input(id, position, kind, sustained, hz) {
    const old = contacts.get(id);
    x = position.x; y = position.y;
    const speed = old ? Math.hypot(x - old.x, y - old.y) * 1000 / Math.max(8, performance.now() - old.time) : 0;
    const point = { id, x, y, kind, sustained, hz, time: performance.now(), speed };
    if (sustained) { contacts.set(id, point); transient = null; }
    else transient = point;
    wake();
  }

  on(surface, 'pointerdown', event => {
    if (editable(event.target) || event.button !== 0) return;
    surface.setPointerCapture?.(event.pointerId);
    input(event.pointerId, coords(event), event.pointerType === 'touch' ? 'Touch' : 'Mouse', true);
  });
  on(surface, 'pointermove', event => {
    if (editable(event.target) && !contacts.has(event.pointerId)) return;
    if (!contacts.has(event.pointerId) && event.pointerType === 'touch') return;
    input(event.pointerId, coords(event), event.pointerType === 'touch' ? 'Touch' : 'Mouse', contacts.has(event.pointerId));
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    on(surface, name, event => { contacts.delete(event.pointerId); wake(); });
  }
  on(surface, 'pointerleave', () => { if (transient?.kind === 'Mouse') transient = null; wake(); });
  on(window, 'wheel', event => {
    if (event.defaultPrevented || event.ctrlKey || editable(event.target)) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    input('wheel', { x: clamp(x + event.deltaX * unit / 1100), y: clamp(y - event.deltaY * unit / 1100) }, 'Scroll', false);
  }, { passive: true });
  on(window, 'keydown', event => {
    // Leave text entry and native select/typeahead alone. Letter keys can still
    // play immediately after the visitor enables sound with a button.
    const target = event.target;
    if (target instanceof Element && (target.isContentEditable || target.closest('input, textarea, select, [role="combobox"]'))) return;
    if (event.repeat || event.metaKey || event.altKey || event.ctrlKey || event.isComposing) return;
    const index = keys.indexOf(event.key.toLowerCase());
    if (index < 0 || event.key.length !== 1) return;
    input('key' + index, { x: (index + 0.5) / keys.length, y: event.shiftKey ? 0.95 : 0.72 }, 'Keys', true, toHz(60 + notes[index]));
  });
  on(window, 'keyup', event => {
    const index = keys.indexOf(event.key.toLowerCase());
    if (index >= 0 && event.key.length === 1) { contacts.delete('key' + index); wake(); }
  });

  function audioContext() {
    if (!audio) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('Audio unavailable');
      audio = new Context({ latencyHint: 'interactive' });
      master = audio.createGain();
      master.gain.value = 0;
      master.connect(audio.destination);
    }
    return audio;
  }

  function release(id) {
    const voice = voices.get(id);
    const t = audio.currentTime;
    voice.gain.gain.setTargetAtTime(0, t, 0.012);
    voice.osc.stop(t + 0.075);
    voices.delete(id);
  }

  function play(tones) {
    if (!audio) return;
    const audible = sound && patch.output === 'speaker' && !document.hidden;
    const playing = new Set();
    const liveVoice = tones.find(tone => tone.id === 'mic') ?? null;
    const monitorMic = liveVoice && patch.transform !== 'metronome';
    if (mic) mic.monitor.update(audible && monitorMic, patch.transform,
      monitorMic ? clamp(liveVoice.hz / mic.hz, 0.125, 8) : 1, options);
    // One gain envelope per contact avoids clicks at note-on/off. Dividing the
    // mix by its summed peak keeps chords at a comfortable listening level.
    const divisor = Math.max(1, tones.reduce((sum, tone) => sum + tone.level, 0));
    if (audible) for (const tone of tones) {
      if (tone.level < 0.002 || (tone.id === 'mic' && monitorMic)) continue;
      playing.add(tone.id);
      let voice = voices.get(tone.id);
      if (!voice) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        gain.gain.value = 0;
        osc.frequency.value = tone.hz;
        osc.connect(gain); gain.connect(master);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
        osc.start();
        voice = { osc, gain };
        voices.set(tone.id, voice);
      }
      voice.osc.frequency.setTargetAtTime(tone.hz, audio.currentTime, 0.009);
      voice.gain.gain.setTargetAtTime(tone.level / divisor, audio.currentTime, 0.012);
    }
    for (const id of voices.keys()) if (!playing.has(id)) release(id);
    master.gain.setTargetAtTime(audible ? 0.09 : 0, audio.currentTime, 0.012);
  }

  function readMic() {
    mic.analyser.getByteTimeDomainData(mic.wave);
    let sum = 0;
    for (const sample of mic.wave) sum += ((sample - 128) / 128) ** 2;
    const level = clamp(3 * Math.sqrt(sum / mic.wave.length));
    if (level > 0.015) {
      mic.analyser.getFloatFrequencyData(mic.spectrum);
      const step = audio.sampleRate / mic.analyser.fftSize;
      let peak = Math.ceil(60 / step);
      for (let i = peak + 1; i < Math.min(mic.spectrum.length, 4800 / step); i++) {
        if (mic.spectrum[i] > mic.spectrum[peak]) peak = i;
      }
      const left = mic.spectrum[peak - 1], mid = mic.spectrum[peak], right = mic.spectrum[peak + 1];
      const offset = 0.5 * (left - right) / (left - 2 * mid + right);
      mic.hz = (peak + (Number.isFinite(offset) ? clamp(offset, -0.5, 0.5) : 0)) * step;
    }
    return { id: 'mic', x: clamp(Math.log2(Math.max(60, mic.hz) / 60) / 6.4), y: level,
             kind: 'Mic', hz: mic.hz, level };
  }

  function tick(time) {
    frame = 0;
    const now = (time - started) / 1000;
    const beat = Math.exp(-((now * options.bpm / 60) % 1) * 16);
    const points = [...contacts.values()];
    if (!points.length && transient) {
      const weight = clamp(1 - (time - transient.time - 160) / 420);
      if (weight > 0) points.push({ ...transient, weight });
      else transient = null;
    }
    if (patch.source === 'microphone' && mic) points.splice(0, points.length, readMic());
    const measurement = reading && sensorPoint(reading, options.axis);
    if (measurement) points.splice(0, points.length, measurement);
    const generated = ['sine', 'metronome'].includes(patch.source);
    if (!points.length && generated) {
      points.push({ id: 'generated', x, y: patch.source === 'sine' ? 0.45 : beat, kind: patch.source === 'sine' ? 'Sine' : 'Beat' });
    }
    const sourceTones = [];
    const tones = points.map(p => {
      let hz = p.hz ?? options.low + p.x * (options.high - options.low);
      let level = p.level ?? p.y * 0.7;
      if (patch.source === 'sine') { hz = p.hz ?? options.sine; level = 0.45; }
      if (p.id !== 'sensor' && patch.source === 'accelerometer') {
        level = clamp(0.12 + (p.speed ?? 0) + level * 0.45);
        hz = 60 + 550 * level;
      }
      if (p.id !== 'sensor' && patch.source === 'gyroscope') hz = options.low + (1 - p.x) * (options.high - options.low);
      if (patch.source === 'lid-angle' || patch.source === 'ambient-light') hz = options.low + p.y * (options.high - options.low);
      if (patch.source === 'metronome') { hz = 1200; level = beat; }
      sourceTones.push({ hz, level: clamp(level * (p.weight ?? 1)) });
      if (patch.transform === 'metronome') { hz = 1200; level = beat; }
      if (patch.transform === 'autotune') hz = snap(hz, options);
      if (patch.transform === 'frequency-shift') hz *= options.shift;
      if (patch.transform === 'volume-shift') level *= options.gain;
      if (patch.transform === 'bandpass' && (hz < options.lowCut || hz > options.highCut)) level *= 0.12;
      if (patch.transform === 'mix') level *= 0.5;
      if (patch.transform === 'heartbeat') level *= 0.35 + 0.65 * Math.exp(-((now * 1.3) % 1) * 10);
      return { id: p.id, hz: clamp(hz, 1, 16000), level: clamp(level * (p.weight ?? 1)) };
    });
    if (patch.transform === 'mix') {
      tones.push({ id: 'mix', hz: options.mixSine || 1200, level: options.mixSine ? 0.2 : beat * 0.5 });
      if (!points.length) points.push({ x, y: options.mixSine ? 0.2 : beat, kind: options.mixSine ? 'Sine' : 'Beat' });
    }
    const loudest = tones.reduce((best, tone) => !best || tone.level > best.level ? tone : best, null);
    if (loudest) frequency = loudest.hz;
    let level = clamp(Math.hypot(...tones.map(tone => tone.level)) * options.outputGain);
    if (patch.output === 'capslock-light') level = Number(level >= options.threshold);
    if (patch.output === 'trackpad-vibration') {
      level *= options.motorLevel;
      frequency = clamp(frequency, 100, 4000);
    }
    const last = points.at(-1);
    onChange({ micWave: mic?.wave ?? null, sourceTones, sensorSample: measurement?.sample ?? null,
               sensorReading: measurement?.label ?? '', sensorEnabled: Boolean(measurement), sensorError,
               x: last?.x ?? x, y: last?.y ?? y, frequency, level, active: !!last,
               points: points.map(({ x, y }) => ({ x, y })), kind: last?.kind ?? 'Idle',
               micEnabled: mic?.stream.getAudioTracks().some(track => track.readyState === 'live') ?? false, patch: patch.index });
    play(tones);
    if (points.length || mic || generated) wake();
  }

  function stopSensor() {
    sensorRequest?.abort(); sensorRequest = undefined;
    reading = null; sensorError = ''; wake();
  }

  function stopMic() {
    micRequest++;
    if (mic) {
      mic.stream.getTracks().forEach(track => track.stop());
      mic.monitor.close(); mic.source.disconnect(); mic.analyser.disconnect(); mic = null;
    }
  }
  function clear() {
    contacts.clear(); transient = null;
    play([]);
    wake();
  }
  on(window, 'blur', clear);
  on(window, 'pagehide', () => { stopSensor(); stopMic(); clear(); });
  on(document, 'visibilitychange', () => {
    if (document.hidden) { clear(); if (frame) cancelAnimationFrame(frame); frame = 0; }
    else wake();
  });
  const api = {
    sensorAvailable,
    sensorLabel(source) {
      return cameraLight(source, preferCamera) ? 'Use camera light' : source === 'ambient-light' ? 'Use light sensor' : 'Use motion sensor';
    },
    async setSensor(enabled) {
      stopSensor();
      if (!enabled) return false;
      const source = patch.source;
      const camera = cameraLight(source, preferCamera);
      const request = new AbortController();
      sensorRequest = request;
      const fail = error => {
        if (request.signal.aborted) return;
        stopSensor();
        sensorError = sensorErrorMessage(error, source, camera);
        // Changing to the camera requires a second click with an explicit
        // camera label, even when the physical light sensor fails to open.
        if (source === 'ambient-light' && !camera) preferCamera = true;
        wake();
      };
      try {
        await connectSensor(source, camera, request.signal, value => {
          if (!sensorPoint(value, options.axis)) return false;
          reading = value; wake(); return true;
        }, fail);
      } catch (error) {
        if (request.signal.aborted) return false;
        fail(error);
        throw new Error(sensorError);
      }
      return !request.signal.aborted && Boolean(reading);
    },
    async setSound(enabled) {
      const request = ++soundRequest;
      if (enabled) await audioContext().resume();
      if (request !== soundRequest || !alive) return sound;
      sound = !!enabled;
      if (!sound) play([]);
      wake();
      return sound;
    },
    async setMic(enabled) {
      stopMic();
      if (!enabled || patch.source !== 'microphone') { wake(); return false; }
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone unavailable');
      const request = micRequest;
      const ctx = audioContext();
      await ctx.resume();
      // Voice-call processing treats sustained musical notes as noise.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      // A permission prompt can finish after the visitor has selected another
      // source. Release that device immediately, even if the caller is gone.
      if (micRequest !== request || !alive) { stream.getTracks().forEach(track => track.stop()); return false; }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0.2;
      const source = ctx.createMediaStreamSource(stream); source.connect(analyser);
      mic = { source, stream, analyser, hz: 440, monitor: micMonitor(ctx, source, master), wave: new Uint8Array(analyser.fftSize), spectrum: new Float32Array(analyser.frequencyBinCount) };
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { if (mic?.stream === stream) { stopMic(); wake(); } }, { once: true });
      wake();
      return true;
    },
    setPatch(next) {
      if (next.source !== 'microphone') stopMic();
      if (next.source !== patch.source) stopSensor();
      patch = { ...patch, ...next };
      options = patchOptions(patch.command);
      started = performance.now();
      wake();
    },
    destroy() {
      alive = false; soundRequest++; listeners.abort();
      stopSensor(); stopMic(); clear(); cancelAnimationFrame(frame); audio?.close();
    }
  };
  wake();
  return api;
}
