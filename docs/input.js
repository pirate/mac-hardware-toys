import { size, rms, Oscillators, pulse, clickWave, bandGain, filter, resample, MotionHistory, Beats, shiftMotion, motionPitch } from './processing.js';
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
  const paired = command.match(/^mix <\((trackpad-xy\b[^)]*)\) <\((trackpad-xy\b[^)]*)\)/);
  const sourceCommand = paired?.[1] ?? command.split('|')[0];
  const mixInput = command.match(/<\((sine|metronome)\s+([\d.]+)\)/);
  const inputArgs = sourceCommand.trim().split(/\s+/);
  const sourceFlag = name => {
    const match = sourceCommand.match(new RegExp('--'+name+"(?:=|\\s+)(?:'([^']*)'|([^\\s]+))"));
    return match?.[1] ?? match?.[2];
  };
  return {
    low: +(sourceCommand.match(/--low-hz(?:=|\s+)([\d.]+)/)?.[1] ?? 500),
    high: +(sourceCommand.match(/--high-hz(?:=|\s+)([\d.]+)/)?.[1] ?? 5000),
    // Output mappings use the same flags; only parse the source segment here.
    pitch: sourceFlag('pitch'), volume: sourceFlag('volume'),
    axis: flag('--axis', null), sine: arg('sine', 440),
    shift: arg('frequency-shift', 1.5), gain: arg('volume-shift', 2),
    lowCut: arg('bandpass', 100), highCut: arg('bandpass', 2000, 2),
    sourceRate: +(sourceCommand.match(/--rate(?:=|\s+)([\d.]+)/)?.[1] ?? 0),
    sineAmp: +flag('--amp', .2), sourceBeat: inputArgs[0]==='metronome' ? Number(inputArgs[1]) || 120 : 120,
    secondPad: paired ? patchOptions(paired[2]) : null,
    mixSource: mixInput?.[1] || 'metronome', mixValue: Number(mixInput?.[2] ?? 120),
    minBpm: +flag('--min-bpm', 90), maxBpm: +flag('--max-bpm', 170),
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
  const monitor = ctx.createAnalyser();
  monitor.fftSize = 4096; monitor.smoothingTimeConstant = 0.15;
  source.connect(highpass).connect(lowpass).connect(dry).connect(monitor);
  wet.connect(monitor); monitor.connect(master);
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
    analyser: monitor,
    update(enabled, transform, ratio, options) {
      const time = ctx.currentTime;
      const amplitude = enabled ? (transform === 'volume-shift' ? options.gain : 1) : 0;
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
      monitor.disconnect(); lfo.stop(); lfo.disconnect(); split.disconnect();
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
  let started = performance.now(), detectorStarted = started, transient;
  let motion = new MotionHistory(), detector = new Beats();
  let lastTick = 0, motionBaseline = null, motionFrequency=0, nextMotionEstimate=0;
  const sourceOsc = new Oscillators(), resultOsc = new Oscillators(), sideOsc = new Oscillators();
  let sensorRequest, demo = null, reading = null, sensorError = '', preferCamera = false;
  let pressureSeen = false, webkitPressure = false;
  const forces = new Map(), fingers = new Set();
  const countOnly = () => options.pitch === 'fingers' && options.volume === 'fingers';

  function forcePoint(id, value, position, native = false) {
    if (patch.source !== 'trackpad-force' || !Number.isFinite(value)) return;
    // Pointer Events mandates 0.5 for a pressed mouse without force hardware.
    // Admit that value only after a real variable measurement on this contact.
    if (!native && (value <= 0 || (value === .5 && !forces.has(id)))) return;
    pressureSeen = true;
    forces.set(id, {id, ...position, level:clamp(value), kind:'Pressure'});
    wake();
  }

  function wake() {
    if (!frame && alive && !document.hidden) frame = requestAnimationFrame(tick);
  }

  function coords(event, element) {
    const rect = element.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / (rect.width || 1)),
             y: clamp(1 - (event.clientY - rect.top) / (rect.height || 1)) };
  }

  function input(id, position, kind, sustained, hz) {
    // Only trackpad-xy turns gestures into samples. An unconnected physical
    // source must stay silent even when someone plays or scrolls the rack.
    if (patch.source !== 'trackpad-xy') return;
    x = position.x; y = position.y;
    const point = {id, x, y, kind, hz, time:performance.now()};
    if (sustained) { contacts.set(id, point); transient = null; }
    else transient = point;
    wake();
  }

  function bindSurface(element, onActivate) {
    const listen = (type, fn) => on(element, type, fn);
    listen('pointerdown', event => {
      if (editable(event.target) || event.button !== 0) return;
      onActivate?.();
      if (patch.source === 'trackpad-force') {
        element.setPointerCapture?.(event.pointerId);
        if (event.isTrusted && event.pointerType === 'touch') { fingers.add(event.pointerId); wake(); }
        if (event.isTrusted && !webkitPressure) forcePoint(event.pointerId,event.pressure,coords(event,element));
        return;
      }
      if (patch.source !== 'trackpad-xy') return;
      element.setPointerCapture?.(event.pointerId);
      input(event.pointerId, coords(event, element), event.pointerType === 'touch' ? 'Touch' : 'Mouse', true);
    });
    listen('pointermove', event => {
      if (element.dataset.inputActive === 'false') return;
      if (patch.source === 'trackpad-force' && event.isTrusted && event.buttons && !webkitPressure) {
        forcePoint(event.pointerId,event.pressure,coords(event,element));
        return;
      }
      if (patch.source !== 'trackpad-xy') return;
      if (editable(event.target) && !contacts.has(event.pointerId)) return;
      if (!contacts.has(event.pointerId) && event.pointerType === 'touch') return;
      input(event.pointerId, coords(event, element), event.pointerType === 'touch' ? 'Touch' : 'Mouse', contacts.has(event.pointerId));
    });
    // Safari delivers Force Touch via MouseEvent.webkitForce (0..3) even when
    // ordinary mouse pointer events have only the fallback pressure value.
    listen('webkitmouseforcewillbegin', event => {
      if (patch.source === 'trackpad-force' && element.dataset.inputActive !== 'false') event.preventDefault();
    });
    listen('webkitmouseforcechanged',event => {
      if (patch.source !== 'trackpad-force' || element.dataset.inputActive === 'false' || !event.isTrusted) return;
      if (!Number.isFinite(event.webkitForce)) return;
      if (!webkitPressure) { forces.clear(); webkitPressure=true; }
      if (event.webkitForce > 0) forcePoint('force', event.webkitForce/3, coords(event,element), true);
      else { forces.delete('force'); wake(); }
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      listen(name, event => { contacts.delete(event.pointerId); fingers.delete(event.pointerId); forces.delete(event.pointerId); forces.delete('force'); wake(); });
    }
    listen('pointerleave', () => { if (transient?.kind === 'Mouse') transient = null; wake(); });
    listen('wheel', event => {
      if (patch.source !== 'trackpad-xy' || element.dataset.inputActive === 'false' || event.defaultPrevented || event.ctrlKey || editable(event.target)) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
      input('wheel', { x: clamp(x + event.deltaX * unit / 1100), y: clamp(y - event.deltaY * unit / 1100) }, 'Scroll', false);
    });
  }
  bindSurface(surface);
  on(window, 'keydown', event => {
    // Leave text entry and native select/typeahead alone. Letter keys can still
    // play immediately after the visitor enables sound with a button.
    const target = event.target;
    if (target instanceof Element && (target.isContentEditable || target.closest('input:not([type="radio"]):not([type="checkbox"]), textarea, select, [role="combobox"]'))) return;
    if (patch.source !== 'trackpad-xy' || event.repeat || event.metaKey || event.altKey || event.ctrlKey || event.isComposing) return;
    const index = keys.indexOf(event.key.toLowerCase());
    if (index < 0 || event.key.length !== 1) return;
    const fraction = (index + 0.5) / keys.length;
    const position = {x:fraction, y:event.shiftKey ? .95 : .72};
    input('key' + index, position, 'Keys', true, toHz(60 + notes[index]));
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
    voice.gain.gain.cancelScheduledValues(t);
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
    if (mic) mic.monitor.update(Boolean(monitorMic), patch.transform,
      monitorMic ? clamp(liveVoice.hz / mic.hz, 0.125, 8) : 1, options);
    // Each voice keeps its envelope when another finger is added or lifted.
    // Source normalization already happened before any downstream gain effect.
    if (audible) for (const tone of tones) {
      if ((!tone.period && Math.abs(tone.level) < 0.0002) || (tone.id === 'mic' && monitorMic)) continue;
      playing.add(tone.id);
      let voice = voices.get(tone.id);
      if (!voice) {
        const osc = tone.hz ? audio.createOscillator() : audio.createConstantSource();
        const gain = audio.createGain();
        gain.gain.value = 0;
        if (osc.frequency) osc.frequency.value = tone.hz;
        else osc.offset.value = 1;
        osc.connect(gain); gain.connect(master);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
        osc.start();
        voice = { osc, gain };
        voices.set(tone.id, voice);
      }
      voice.osc.frequency?.setTargetAtTime(tone.hz, audio.currentTime, 0.009);
      const amp = voice.gain.gain;
      if (tone.period && tone.elapsed >= 0) {
        // Schedule the next click on the audio clock. A late animation frame
        // must not swallow a 35 ms pulse, especially while scrolling the rack.
        const index = Math.floor(tone.elapsed / tone.period);
        const stamp = [index, tone.period, tone.gain ?? 1].join('/');
        const reanchored = tone.elapsed < (voice.lastElapsed ?? 0);
        voice.lastElapsed = tone.elapsed;
        if (voice.schedule !== stamp || reanchored) {
          voice.schedule = stamp;
          const t = audio.currentTime;
          const phase = tone.elapsed % tone.period;
          const next = t + tone.period - phase;
          const gain = tone.gain ?? 1;
          amp.cancelScheduledValues(t);
          amp.setValueAtTime(tone.level, t);
          if (phase < .035) {
            amp.setTargetAtTime(0, t, .01155);
            amp.setValueAtTime(0, t + .035 - phase);
          }
          amp.setValueAtTime(gain * ((index+1)%4===0 ? 1 : .8), next);
          amp.setTargetAtTime(0, next, .01155);
          amp.setValueAtTime(0, next+.035);
        }
      } else {
        if (voice.schedule) { amp.cancelScheduledValues(audio.currentTime); voice.schedule = ''; }
        amp.setTargetAtTime(tone.level, audio.currentTime, 0.012);
      }
    }
    for (const id of voices.keys()) if (!playing.has(id)) release(id);
    master.gain.setTargetAtTime(audible ? 0.09 : 0, audio.currentTime, 0.012);
  }

  function readMic() {
    mic.analyser.getByteTimeDomainData(mic.wave);
    mic.analyser.getFloatTimeDomainData(mic.sourcePcm);
    let sum = 0;
    for (const sample of mic.wave) sum += ((sample - 128) / 128) ** 2;
    const level = clamp(Math.SQRT2 * Math.sqrt(sum / mic.wave.length));
    if (level > 0.002) {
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

  // Choose the producer before processing. Effects such as mix can still
  // supply a second signal when the selected hardware has no samples.
  function sourcePoints(time, now, measurement) {
    if (patch.source === 'trackpad-xy') {
      if (contacts.size) return [...contacts.values()];
      if (transient) {
        const weight = clamp(1 - (time - transient.time - 160) / 420);
        if (weight > 0) return [{...transient, weight}];
        transient = null;
      }
    }
    if (patch.source === 'trackpad-force' && (forces.size || (countOnly() && fingers.size))) {
      const level = clamp([...forces.values()].reduce((sum,p) => sum + p.level, 0));
      const values = {force:level, fingers:clamp(Math.max(forces.size,fingers.size)/5)};
      return [{id:'force', x:values[options.pitch ?? 'force'], y:values[options.volume ?? 'force'], level,kind:'Pressure'}];
    }
    if (patch.source === 'microphone' && mic) return [readMic()];
    if (measurement) return [measurement];
    if (patch.source === 'sine') return [{id:'generator', x:.5, y:options.sineAmp, kind:'Sine'}];
    if (patch.source === 'metronome') return [{id:'generator', x:.5, y:pulse(now,60/options.sourceBeat), kind:'Beat'}];
    return [];
  }

  function tick(time) {
    frame = 0;
    const now = (time - started) / 1000;
    const dt = Math.max(.001, Math.min(.1, (time-lastTick)/1000)); lastTick=time;
    // A real force-sensitive contact takes over for the duration of the press.
    const liveForce = patch.source === 'trackpad-force' && (forces.size || (countOnly() && fingers.size));
    const activeDemo = liveForce ? null : demo;
    const measurement = activeDemo ? activeDemo.point(options,patch.sourceArgs ?? '',dt) : reading && sensorPoint(reading, options);
    const liveMic = patch.source === 'microphone' && !!mic;
    const points = sourcePoints(time, now, measurement);
    const acceleration = patch.source === 'accelerometer' && !options.pitch && !options.volume;
    const sourceRate = acceleration ? 60 : liveMic ? (options.sourceRate || audio.sampleRate) :
      patch.source==='sine' ? 48000 : patch.source==='metronome' ? 44100 : 24000;
    let sampleRate = sourceRate;
    const sourceTones = [];
    const scalar = acceleration ? measurement?.sample ?? 0 : 0;
    for (const point of points) {
      if (acceleration) continue;
      const normalized = point.y;
      let hz = point.hz ?? options.low + point.x * (options.high-options.low);
      let level = measurement ? .02 + .68 * normalized : (point.level ?? normalized*.7) * (point.weight ?? 1);
      if (patch.source==='sine') { hz=options.sine; level=options.sineAmp; }
      if (patch.source==='metronome') { hz=1200; level=pulse(now,60/options.sourceBeat); }
      if (patch.source === 'trackpad-xy') {
        const coord = point[options.pitch ?? 'x'];
        hz = point.hz && (!options.pitch || options.pitch==='x') ? point.hz : options.low + coord*(options.high-options.low);
        level = point[options.volume ?? 'y']*.7*(point.weight ?? 1);
      }
      if (patch.source === 'trackpad-force') {
        hz = options.low + point.x * (options.high-options.low);
        level = point.y * .7;
      }
      if (demo && patch.source === 'microphone') {hz=point.hz;level=point.level;}
      if (patch.source === 'camera-motion') {
        const motion = clamp((measurement?.sample || 0)*8);
        hz = options.low + motion*(options.high-options.low); level = motion*.7;
      }
      const t = {id:point.id,hz,level};
      if (patch.source === 'metronome') { t.period=60/options.sourceBeat; t.elapsed=now; }
      sourceTones.push(t);
    }
    if (patch.source==='trackpad-xy') {
      const sum=sourceTones.reduce((v,t)=>v+t.level,0);
      if (sum>1) for (const t of sourceTones) t.level/=sum;
    }
    if (acceleration) sourceTones.push({id:'motion',hz:0,level:scalar});
    const sourceWave = liveMic ? resample(mic.sourcePcm,audio.sampleRate,sourceRate) :
      acceleration ? motion.update(now,scalar) : patch.source==='metronome' ?
      clickWave(now,60/options.sourceBeat,1200,sourceRate) : sourceOsc.render(sourceTones,now,sourceRate);
    if (acceleration && now>=nextMotionEstimate) {
      motionFrequency=motionPitch(sourceWave,sourceRate);
      nextMotionEstimate=now+.2;
    }
    const sourceRms = rms(acceleration ? sourceWave.subarray(size-3) : sourceWave);
    if (motionBaseline === null) motionBaseline=scalar;
    motionBaseline += (1-Math.exp(-dt*3))*(scalar-motionBaseline);
    const measure = acceleration ? Math.abs(scalar-motionBaseline) : sourceRms;
    const isHeart = patch.transform==='heartbeat';
    const rhythm = detector.update(now,measure,isHeart ? 50 : options.minBpm,isHeart ? 200 : options.maxBpm);
    let tones = sourceTones.map(t=>({...t}));
    let transformedWave = sourceWave;
    const transform = patch.transform;
    if (transform==='metronome') {
      const amp=time-detectorStarted>=3000 ? pulse(rhythm.elapsed,rhythm.period) : 0;
      const elapsed=time-detectorStarted>=3000 ? rhythm.elapsed : -1;
      tones=[{id:'follow',hz:Math.min(1200, .45*sourceRate),level:amp,period:elapsed>=0 ? rhythm.period : 0,elapsed}];
      transformedWave=clickWave(elapsed,rhythm.period,tones[0].hz,sourceRate);
    } else if (transform==='autotune' || transform==='frequency-shift') {
      for (const t of tones) if (t.hz) t.hz=clamp(transform==='autotune' ? snap(t.hz,options) : t.hz*options.shift,0,sourceRate*.48);
      if (!liveMic && !acceleration) transformedWave = patch.source==='metronome' ?
        clickWave(now,60/options.sourceBeat,tones[0].hz,sourceRate) : resultOsc.render(tones,now,sourceRate);
      if (acceleration) {
        // Estimate periodic motion from actual repeated onsets. A stationary
        // acceleration remains DC; pitch correction has no note to move.
        const motionHz=motionFrequency;
        const ratio=transform==='frequency-shift' ? options.shift : motionHz ? snap(motionHz,options)/motionHz : 1;
        transformedWave=shiftMotion(sourceWave,ratio,sourceRate,now);
        tones[0].level=transformedWave[size-1];
      }
    } else if (transform==='volume-shift') {
      for (const t of tones) { t.level *= options.gain; t.gain=options.gain; }
      transformedWave=sourceWave.map(v=>v*options.gain);
    } else if (transform==='bandpass') {
      for (const t of tones) { t.gain=bandGain(t.hz,options.lowCut,options.highCut,sourceRate); t.level*=t.gain; }
      transformedWave=filter(sourceWave,options.lowCut,options.highCut,sourceRate);
      if (acceleration) tones[0].level=transformedWave[size-1];
    }
    // Heartbeat estimates BPM on a side channel; its piped samples pass
    // through unchanged. A metronome transformer waits for measured onsets.
    let sideTone;
    let mixPitches;
    if (transform === 'mix' && options.secondPad) {
      const mapping = options.secondPad;
      const second = points.map(point => ({
        id:'mix-xy-'+point.id, hz:mapping.low + point[mapping.pitch]*(mapping.high-mapping.low),
        level:point[mapping.volume]*.7*(point.weight ?? 1)
      }));
      // Each native trackpad-xy first normalizes all of its own fingers.
      // mix adds the two independently mapped streams at unity gain.
      const divisor = Math.max(1,second.reduce((total,tone)=>total+tone.level,0));
      for (const tone of second) tone.level /= divisor;
      const side = sideOsc.render(second,now,sampleRate);
      transformedWave = sourceWave.map((sample,i)=>sample+side[i]);
      mixPitches = [sourceTones.at(-1)?.hz,second.at(-1)?.hz].filter(Number.isFinite);
      tones.push(...second);
    } else if (transform==='mix') {
      const sine=options.mixSource==='sine';
      const sideRate=sine ? 48000 : 44100;
      sampleRate=Math.max(sourceRate,sideRate);
      sideTone={id:'mix',hz:sine ? options.mixValue : 1200,
        level:sine ? .2 : pulse(now,60/options.mixValue)};
      if (!sine) { sideTone.period=60/options.mixValue; sideTone.elapsed=now; sideTone.gain=1; }
      tones.push(sideTone);
      const sideWave=sine ? sideOsc.render([sideTone],now,sampleRate) : clickWave(now,60/options.mixValue,1200,sampleRate);
      const primary=resample(sourceWave,sourceRate,sampleRate);
      transformedWave=primary.map((v,i)=>v+sideWave[i]);
    }
    play(tones);
    if (liveMic && ['frequency-shift','autotune','bandpass'].includes(transform)) {
      // Meter the processed audio graph even when the speaker monitor is muted.
      mic.monitor.analyser.getFloatTimeDomainData(mic.processedPcm);
      transformedWave=resample(mic.processedPcm,audio.sampleRate,sampleRate);
    }
    const recent = acceleration && sampleRate===sourceRate ? transformedWave.subarray(size-3) : transformedWave;
    const level=rms(recent);
    const loudest=tones.reduce((best,t)=>!best || Math.abs(t.level)>Math.abs(best.level) ? t : best,null);
    let signalHz=loudest?.hz ?? 0;
    if (acceleration && !signalHz && motionFrequency) {
      signalHz=transform==='frequency-shift' ? motionFrequency*options.shift :
               transform==='autotune' ? snap(motionFrequency,options) : motionFrequency;
    }
    frequency=level>0.0001 ? signalHz : 0;
    const last=points.at(-1);
    onChange({ micWave:mic?.wave ?? null, sourceTones, tones, sourceWave, transformedWave, outputWave:transformedWave,
      sourceRate, sampleRate, sourceRms, mixPitches, rms:level, bpm:rhythm.bpm, beat:rhythm.beat, sensorSample:measurement?.sample ?? null,
      sensorReading:measurement?.label ?? (patch.source==='trackpad-force' && countOnly() && fingers.size ? fingers.size+' touches' :
        patch.source==='trackpad-force' && pressureSeen ? Math.round(100*Math.max(0,...points.map(p=>p.level))) + '% pressure' : ''),
      demoModel:activeDemo,sensorData:activeDemo ? null : reading,demoEnabled:Boolean(activeDemo),sensorEnabled:!activeDemo && (Boolean(measurement) || (patch.source==='trackpad-force' && (pressureSeen || Boolean(countOnly() && fingers.size)))), sensorError,
      x:last?.x ?? .5, y:last?.y ?? .5, frequency, level:clamp(level), active:level>.0001,
      points:patch.source === 'trackpad-xy' ? points.map(({x,y})=>({x,y})) : [], kind:last?.kind ?? (sideTone ? 'Mix' : 'Idle'),
      micEnabled:mic?.stream.getAudioTracks().some(track=>track.readyState==='live') ?? false, patch:patch.index });
    if (points.length || sideTone || rhythm.bpm || (acceleration && sourceRms>.0001)) wake();
  }

  function stopSensor() {
    sensorRequest?.abort(); sensorRequest = undefined;
    if (reading) {
      motion = new MotionHistory(); motionBaseline = null; motionFrequency = 0;
      detector.reset();
    }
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
    contacts.clear(); forces.clear(); fingers.clear(); transient = null;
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
    bindSurface,
    sampleForViewer() {
      // Hidden tabs suspend animation frames. Let the visible viewer drive the
      // same sensor and effects clock while the patch bay is in the background.
      if (document.hidden && alive) tick(performance.now());
    },
    setDemo(model) {
      clear(); demo=model;
      motion=new MotionHistory(); motionBaseline=null; motionFrequency=0; detector.reset();
      wake();
    },
    sensorAvailable(source, variant = patch.source === source ? patch.sourceArgs : '') {
      return sensorAvailable(source, variant);
    },
    sensorLabel(source) {
      if (source === 'latency-bandwidth') return 'Measure connection';
      if (source === 'camera-motion') return 'Use camera';
      return cameraLight(source, preferCamera) ? 'Use camera light' : source === 'ambient-light' ? 'Use light sensor' : 'Use motion sensor';
    },
    async setSensor(enabled) {
      stopSensor();
      if (!enabled || !sensorAvailable(patch.source, patch.sourceArgs)) return false;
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
          if (!sensorPoint(value, options)) return false;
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
      if (micRequest !== request || !alive) return false;
      // Voice-call processing treats sustained musical notes as noise.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...(options.sourceRate ? {sampleRate:{ideal:options.sourceRate}} : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      // A permission prompt can finish after the visitor has selected another
      // source. Release that device immediately, even if the caller is gone.
      if (micRequest !== request || !alive) { stream.getTracks().forEach(track => track.stop()); return false; }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0.2;
      const source = ctx.createMediaStreamSource(stream); source.connect(analyser);
      mic = { source, stream, analyser, hz: 440, sourcePcm:new Float32Array(4096), processedPcm:new Float32Array(4096), monitor: micMonitor(ctx, source, master), wave: new Uint8Array(analyser.fftSize), spectrum: new Float32Array(analyser.frequencyBinCount) };
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { if (mic?.stream === stream) { stopMic(); wake(); } }, { once: true });
      wake();
      return true;
    },
    setPatch(next) {
      if (next.source !== patch.source) demo=null;
      if (next.source !== 'microphone') stopMic();
      if (next.command === patch.command && next.index === patch.index) return;
      if (next.source !== patch.source || !sensorAvailable(next.source,next.sourceArgs) && sensorRequest) {
        stopSensor(); contacts.clear(); forces.clear(); fingers.clear(); pressureSeen=false; webkitPressure=false; transient=null; x=.5; y=.5;
      }
      const oldStages = patch.command.split('|').map(s => s.trim());
      const newStages = next.command.split('|').map(s => s.trim());
      const sourceChanged = oldStages[0] !== newStages[0];
      if (sourceChanged) {
        started = performance.now(); nextMotionEstimate = 0;
        motion = new MotionHistory(); motionBaseline = null; motionFrequency = 0;
      }
      if (sourceChanged || next.transform !== patch.transform || (next.transform && oldStages[1] !== newStages[1])) {
        detector.reset(); detectorStarted = performance.now();
      }
      patch = { ...patch, ...next };
      options = patchOptions(patch.command);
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
