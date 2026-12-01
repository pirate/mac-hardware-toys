import {spectrum} from './spectrum.js';

const [name, channelName] = location.hash.slice(1).split('/');
const rate = 44100;
const status = document.querySelector('#status');
const full = document.querySelector('#full');
const canvas = document.querySelector('#classic');

function fail(error) {
  status.textContent = error.message || String(error);
  status.hidden = false;
}

full.hidden = !document.fullscreenEnabled;
full.onclick = () => document.documentElement.requestFullscreen().catch(fail);

async function soundview() {
  const base = 'https://pirate.github.io/soundview/';
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = base + 'styles/main.css';
  document.head.append(css);
  const [filter, pitch, features, scene, wall, {store}] = await Promise.all([
    'audio/filterbank', 'audio/pitch', 'audio/features', 'scene/engine', 'scene/layers/spectrum-wall', 'store/feature-store',
  ].map(path => import(base + 'src/' + path + '.js')));

  // Use soundview's own band centers, Q and buffer sizes. Its features read
  // these windows synchronously, so a silent viewer needs no playback queue.
  const graph = new OfflineAudioContext(1, 1, rate);
  const bands = filter.createFilterbank(graph, graph.createGain());
  const filters = bands.map(band => {
    const omega = 2 * Math.PI * band.filter.frequency.value / rate;
    const alpha = Math.sin(omega) / (2 * band.filter.Q.value);
    const b = alpha / (1 + alpha), a1 = -2 * Math.cos(omega) / (1 + alpha);
    const a2 = (1 - alpha) / (1 + alpha);
    const history = new Float32Array(band.timeDomainData.length);
    let pos = 0, s1 = 0, s2 = 0;
    band.analyser = {getFloatTimeDomainData(target) {
      target.set(history.subarray(pos));
      target.set(history.subarray(0, pos), history.length - pos);
    }};
    return samples => {
      for (let i = 0; i < samples.length; i++) {
        const x = samples[i], y = b * x + s1;
        s1 = s2 - a1 * y;
        s2 = -b * x - a2 * y;
        history[pos] = y;
        pos = (pos + 1) % history.length;
      }
    };
  });
  const history = new Float32Array(2048);
  const real = new Float64Array(history.length), imag = new Float64Array(history.length);
  const analyser = {
    fftSize: history.length, frequencyBinCount: history.length / 2,
    getFloatTimeDomainData(target) { target.set(history); },
    getFloatFrequencyData(target) {
      // Pitch detection retains the full bass periods. The wall needs a
      // shorter window so a transient is visible on the next display frame.
      const length = 768;
      spectrum(history, length, 0, real, imag);
      for (let i = 0; i < target.length; i++) {
        target[i] = 20 * Math.log10(Math.max(1e-8, 2 * Math.hypot(real[i], imag[i]) / length));
      }
      // The lowest octaves need whole bass cycles to distinguish pitches.
      // Blend their longer spectrum into the transient window around 100 Hz.
      spectrum(history, history.length, 0, real, imag);
      for (let i = 0; i < 6; i++) {
        const db = 20 * Math.log10(Math.max(1e-8, 2 * Math.hypot(real[i], imag[i]) / history.length));
        target[i] += (db - target[i]) * Math.min(1, (6 - i) / 3);
      }
    },
  };
  function append(samples) {
    const tail = samples.subarray(-history.length);
    history.copyWithin(0, tail.length);
    history.set(tail, history.length - tail.length);
    for (const process of filters) process(samples);
  }
  const silence = new Float32Array(history.length);
  let silenceAfter = performance.now(), cleared = 0;
  pitch.initPitch(rate);
  features.initFeatures(analyser, rate);
  scene.initScene();
  scene.setPreRenderHook(() => {
    // A stopped pipe has no audio clock to advance its tail into silence.
    const missing = Math.min(silence.length * 4, Math.max(0,
      Math.floor((performance.now() - silenceAfter) * rate / 1000)));
    while (missing > cleared) {
      const count = Math.min(missing - cleared, silence.length);
      append(silence.subarray(0, count));
      cleared += count;
    }
    features.updateFeatures();
    // The wall labels 4096 bins at 44.1 kHz. Keep those labels aligned with
    // the shorter FFT used for low-latency pitch and energy measurements.
    const bins = store.spectrumDb, count = analyser.frequencyBinCount;
    const ratio = count / bins.length;
    for (let i = bins.length - 1; i > 0; i--) {
      const pos = i * ratio, j = Math.floor(pos);
      bins[i] = bins[j] + (pos - j) * (bins[Math.min(j + 1, count - 1)] - bins[j]);
    }
  });
  scene.addLayer(wall.createSpectrumWall());
  scene.renderLoop();
  document.querySelector('#settings').hidden = false;
  document.querySelector('#sens').oninput = e => wall.setSensitivity(Number(e.target.value));
  document.querySelector('#speed').oninput = e => wall.setScrollSpeed(Number(e.target.value));
  return samples => {
    silenceAfter = performance.now() + Math.max(20, samples.length * 1000 / rate);
    cleared = 0;
    append(samples);
  };
}

async function classic() {
  canvas.hidden = false;
  // Browsers that grant automatic fullscreen can enter it at launch. Other
  // browsers keep the canvas edge-to-edge and use the Full screen button.
  navigator.permissions?.query({name: 'fullscreen', allowWithoutGesture: true})
    .then(permission => {
      if (permission.state === 'granted') return document.documentElement.requestFullscreen();
    }).catch(() => {});
  const {createVisualizer} = await import('https://pirate.github.io/itunes-visualizer/music/load.js?v=b85c583');
  function dimensions() {
    // The original engine draws several full-surface passes per tick. Bound
    // the working resolution while letting CSS fill the entire Retina display.
    const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
    const factor = Math.min(devicePixelRatio, Math.sqrt(960 * 600 / (width * height)));
    return {width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor))};
  }
  let size = dimensions();
  function backing() {
    canvas.width = size.width;
    canvas.height = size.height;
  }
  backing();
  const engine = await createVisualizer(canvas, size);
  let dirty = false, busy = false, raf = 0, elapsed = 0;
  const stereo = new Float32Array(1024);
  function accept(samples) {
    // Music consumes 512 stereo frames. Give it a sliding window ending at the
    // newest sample, including short taps that arrive between render frames.
    const last = samples.subarray(-512);
    stereo.copyWithin(0, last.length * 2);
    let at = stereo.length - last.length * 2;
    for (const value of last) { stereo[at++] = value; stereo[at++] = value; }
    elapsed += samples.length;
    dirty = true;
    // An input arriving just after vsync can start the native FFT immediately.
    // While Music is busy, coalesce incoming windows into one pending update.
    if (!busy && !document.hidden) {
      cancelAnimationFrame(raf);
      frame();
    }
  }
  async function frame() {
    busy = true;
    try {
      const view = dimensions();
      if (size.width !== view.width || size.height !== view.height) {
        size = view;
        backing();
        await engine.resize(size.width, size.height);
      }
      if (dirty) {
        dirty = false;
        await engine.audio(stereo, {milliseconds: Math.floor(elapsed * 1000 / rate) >>> 0});
      }
      await engine.tick();
      busy = false;
      raf = requestAnimationFrame(frame);
    } catch (error) { fail(error); }
  }
  raf = requestAnimationFrame(frame);
  document.addEventListener('keydown', e => {
    if (!e.metaKey && !e.ctrlKey && /^[a-z/]$/i.test(e.key)) engine.key(e.key).catch(fail);
  });
  return accept;
}

async function receive(accept) {
  if (channelName) {
    const channel = new BroadcastChannel(channelName);
    let active = true, last = performance.now();
    function request(now) {
      if (!active) return;
      const count = Math.round((now - last) * rate / 1000);
      if (count >= 512) {
        channel.postMessage(Math.min(count, 2048));
        last = now;
      }
      requestAnimationFrame(request);
    }
    channel.onmessage = ({data}) => {
      if (data instanceof Float32Array && data.length) accept(data);
      else if (data === 'end') { active = false; accept.finish?.(); channel.close(); }
    };
    requestAnimationFrame(request);
    return;
  }
  const response = await fetch('./pcm', {cache:'no-store'});
  if (!response.ok) throw Error('Could not connect to the local signal.');
  const reader = response.body.getReader();
  let tail = new Uint8Array();
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    // HTTP chunks may split even a single float across two reads.
    const bytes = new Uint8Array(tail.length + value.length);
    bytes.set(tail);
    bytes.set(value, tail.length);
    const count = Math.floor(bytes.length / 4);
    if (count) accept(new Float32Array(bytes.buffer, 0, count));
    tail = bytes.slice(count * 4);
  }
  if (tail.length) throw Error('Incomplete sample at the end of the stream.');
  accept.finish?.();
}

try {
  if (!['soundview', 'itunes-visualizer'].includes(name)) throw Error('Choose a viewer from the patch bay.');
  document.title = name === 'soundview' ? name : 'iTunes Classic Visualizer';
  const accept = await (name === 'soundview' ? soundview() : classic());
  status.hidden = true;
  await receive(accept);
} catch (error) { fail(error); }
