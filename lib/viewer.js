const [name, channelName] = location.hash.slice(1).split('/');
const rate = 44100;
const status = document.querySelector('#status');
const start = document.querySelector('#start');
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

  // soundview's spectrum uses 44.1 kHz bin positions. Feed its analyser graph
  // at that rate and keep the analysis branch silent at the speakers.
  const context = new AudioContext({sampleRate: rate, latencyHint: 'interactive'});
  const input = context.createGain();
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0;
  input.connect(analyser);
  const mute = context.createGain();
  mute.gain.value = 0;
  analyser.connect(mute).connect(context.destination);
  if (context.state !== 'running') {
    status.hidden = true;
    start.hidden = false;
    start.onclick = () => context.resume().catch(fail);
    await context.resume();
    start.hidden = true;
  }
  filter.createFilterbank(context, input);
  pitch.initPitch(rate);
  features.initFeatures(analyser, rate);
  scene.initScene();
  scene.setPreRenderHook(() => {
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
  let next = 0;
  const playing = new Set();
  return samples => {
    const now = context.currentTime;
    // Fetch may deliver many packets together after a tab or renderer stall.
    // Replace queued audio with the latest window before it reaches the analyser.
    if (Math.max(0, next - now) + samples.length / rate > .032) {
      for (const node of playing) node.stop();
      playing.clear();
      next = now;
      samples = samples.subarray(-1024);
    }
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(input);
    playing.add(source);
    source.onended = () => { playing.delete(source); source.disconnect(); };
    next = Math.max(next, now);
    source.start(next);
    next += buffer.duration;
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
  const {createVisualizer} = await import('https://pirate.github.io/itunes-visualizer/music/load.js');
  function dimensions() {
    // The original engine draws several full-surface passes per tick. Bound
    // the working resolution while letting CSS fill the entire Retina display.
    const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
    const factor = Math.min(devicePixelRatio, Math.sqrt(1280 * 800 / (width * height)));
    return {width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor))};
  }
  let size = dimensions();
  function backing() {
    canvas.width = size.width;
    canvas.height = size.height;
  }
  backing();
  const engine = await createVisualizer(canvas, size);
  let dirty = false, elapsed = 0;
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
  }
  async function frame() {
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
      requestAnimationFrame(frame);
    } catch (error) { fail(error); }
  }
  requestAnimationFrame(frame);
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
