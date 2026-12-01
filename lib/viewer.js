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
  const [filter, pitch, features, scene, wall] = await Promise.all([
    'audio/filterbank', 'audio/pitch', 'audio/features', 'scene/engine', 'scene/layers/spectrum-wall',
  ].map(path => import(base + 'src/' + path + '.js')));

  // soundview's spectrum uses 44.1 kHz bin positions. Feed its analyser graph
  // at that rate and keep the analysis branch silent at the speakers.
  const context = new AudioContext({sampleRate: rate, latencyHint: 'interactive'});
  const input = context.createGain();
  const analyser = context.createAnalyser();
  analyser.fftSize = 8192;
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
  scene.setPreRenderHook(features.updateFeatures);
  scene.addLayer(wall.createSpectrumWall());
  scene.renderLoop();
  document.querySelector('#settings').hidden = false;
  document.querySelector('#sens').oninput = e => wall.setSensitivity(Number(e.target.value));
  document.querySelector('#speed').oninput = e => wall.setScrollSpeed(Number(e.target.value));
  let next = 0;
  return samples => {
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(input);
    source.onended = () => source.disconnect();
    // After a backgrounded tab resumes, display current audio immediately.
    if (next > context.currentTime + .16) return;
    next = Math.max(next, context.currentTime);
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
  const dimensions = () => ({width: canvas.clientWidth, height: canvas.clientHeight, scale: devicePixelRatio});
  let size = dimensions();
  function backing() {
    canvas.width = Math.round(size.width * size.scale);
    canvas.height = Math.round(size.height * size.scale);
  }
  backing();
  const engine = await createVisualizer(canvas, size);
  let latest, elapsed = 0;
  // Classic's native FFT takes 512 interleaved stereo frames. Like its web
  // player, keep the newest block if rendering falls behind the incoming PCM.
  let stereo = new Float32Array(1024), used = 0;
  function accept(samples) {
    for (const value of samples) {
      stereo[used++] = value;
      stereo[used++] = value;
      if (used === stereo.length) {
        elapsed += 512;
        latest = stereo;
        stereo = new Float32Array(1024);
        used = 0;
      }
    }
  }
  accept.finish = () => {
    if (used) { elapsed += used / 2; latest = stereo; }
  };
  async function frame() {
    try {
      const view = dimensions();
      if (size.width !== view.width || size.height !== view.height || size.scale !== view.scale) {
        size = view;
        backing();
        await engine.resize(size.width, size.height);
      }
      if (latest) {
        const block = latest;
        latest = null;
        await engine.audio(block, {milliseconds: Math.floor(elapsed * 1000 / rate) >>> 0});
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
