import { resample } from './processing.js';
import { drawWave } from './wave.js';
import { createOutputDriver, drawHardware, drawVisualizer } from './hardware.js';
import { hardwareSources } from './sensors.js';
import { createDemo, mountDemoArt } from './demos.js';
import { initInput } from './input.js';
import { initPatch } from './patch.js';

const el = id => document.getElementById(id);
const surface = el('surface');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let state = {x:.5, y:.5, level:0, frequency:440, active:false, points:[], kind:'Idle'};
let patch, sound = false;
const driver = createOutputDriver();
let haptics = false, played = false, drawNeeded = true;
let rackSound, rackHaptics, viewerChannel;
function closeViewer() {
  viewerChannel?.postMessage('end');
  viewerChannel?.close();
  viewerChannel = null;
}
const colorScreen = el('color-output');
let mutedClicks = 0, soundPromptDone = false;
const soundPrompt = el('sound-prompt');
const hints = {
  'trackpad-xy': ['↔ Pitch', '↕ Volume'],
  'trackpad-force': ['Press a force-sensitive surface'],
  sine: ['Set frequency on the sine module'],
  metronome: ['Set tempo on the metronome module'],
};
function gestureHints() {
  let instructions = hints[patch.source] || [];
  if (patch.source==='trackpad-xy') {
    const axis = (name,dflt) => patch.sourceArgs?.match(new RegExp('--'+name+' (x|y)'))?.[1] || dflt;
    if (patch.axisMix) instructions = [(axis('pitch','x')==='x'?'↔':'↕')+' Pitch 1','↔ Pitch 2'];
    else instructions = [(axis('pitch','x')==='x'?'↔':'↕')+' Pitch',(axis('volume','y')==='x'?'↔':'↕')+' Volume'];
  }
  if (state.demoEnabled) instructions = ['Adjust the '+patch.source+' controls'];
  else if (state.micEnabled) instructions = ['Play into your microphone'];
  else if (patch.source === 'trackpad-force') instructions = hints['trackpad-force'];
  else if (state.sensorEnabled) instructions = [patch.source === 'ambient-light' ? 'Vary the light' :
    patch.source === 'camera-motion' ? 'Move in view of the camera' : patch.source === 'latency-bandwidth' ? 'HTTP latency · download rate' : 'Move your device'];
  else if (hardwareSources.has(patch.source) && !input.sensorAvailable(patch.source,patch.sourceArgs)) {
    instructions = ['Use ' + [patch.source, patch.sourceArgs].filter(Boolean).join(' ') + ' on macOS'];
  }
  const keyHint = patch.source === 'trackpad-xy';
  const container = el('gestures');
  const signature = instructions.join(' ') + keyHint;
  if (container.dataset.hint === signature) return;
  container.dataset.hint = signature;
  container.replaceChildren(...instructions.map(hint => {
    const item = document.createElement('span'); item.textContent = hint; return item;
  }));
  if (keyHint) container.insertAdjacentHTML('beforeend', '<span class="key-hint"><kbd>A</kbd>–<kbd>K</kbd> Play</span>');
}

const segments = Array.from({length:13}, () => el('meter').appendChild(document.createElement('i')));
const sensors = new Map();
let pendingSource = null, demoSource = '', demoArt=null;
function stopDemo() {
  if (!demoSource) return;
  demoArt?.close(); demoArt=null; demoSource=''; input.setDemo(null);
}
function startDemo(name) {
  const control = sensors.get(name);
  if (!control || demoSource === name) return;
  const {card, panel} = control;
  const model=createDemo(name);
  if (!model) return;
  const sliders=new Map();
  const labels=model.controls.map(c=>{
    const label=document.createElement('label'), text=document.createElement('span'), slider=document.createElement('input');
    const reading=document.createElement('output');
    text.textContent=c.label; slider.type='range'; slider.min=c.min;slider.max=c.max;slider.step=c.step;slider.value=model.value[c.key];
    slider.setAttribute('aria-label',name+' '+c.label);
    const update = () => {
      model.value[c.key]=Number(slider.value);
      reading.textContent=slider.value+(c.unit ? ' '+c.unit : '');
      slider.setAttribute('aria-valuetext',reading.textContent);
    };
    slider.addEventListener('input', update);sliders.set(c.key,slider);update();
    label.append(text,reading,slider);return label;
  });
  panel.replaceChildren(...labels);
  if (model.action) {
    const trigger=document.createElement('button');trigger.type='button';trigger.textContent=model.action;
    trigger.addEventListener('click',model.trigger);panel.append(trigger);
  }
  demoArt=mountDemoArt(name,model,card.querySelector('.pb-face'),sliders);
  if (demoArt.hint) {
    const hint=document.createElement('small');hint.textContent=demoArt.hint;panel.prepend(hint);
  }
  demoSource=name;input.setDemo(model);
}
const input = initInput(surface, next => {
  state = next;
  played ||= next.active;
  if (patch) {
    // Resume the selected instrument when a live stream ends or permission is denied.
    if (!pendingSource && !next.sensorEnabled && !next.micEnabled) startDemo(patch.source);
    sensorControls(); gestureHints();
  }
  drawNeeded = true;
  el('freq').textContent = next.rms > 0.0001 && next.frequency > 0 ? Math.round(next.frequency) + ' Hz' : '— Hz';
  el('meter').setAttribute('aria-valuenow', Math.round(next.level * 100));
  segments.forEach((seg, i) => seg.classList.toggle('on', i < Math.ceil(next.level * segments.length)));
});
function showNotice(text = '') {
  el('notice').textContent = text;
  el('notice').hidden = !text;
}
function audioControls() {
  const speaker = patch.output === 'speaker';
  el('sound').hidden = !speaker;
  soundPrompt.hidden = !speaker || sound || soundPromptDone || mutedClicks < 2;
  el('haptics').hidden = patch.output !== 'trackpad-vibration' || !driver.hapticsAvailable;
  for (const button of [el('sound'), rackSound].filter(Boolean)) {
    const enabled = speaker && sound;
    button.setAttribute('aria-pressed', String(enabled));
    (button.querySelector('span') || button).textContent = enabled ? 'Sound on' : 'Sound off';
  }
  for (const button of [el('haptics'), rackHaptics].filter(Boolean)) {
    button.setAttribute('aria-pressed', String(haptics));
    button.textContent = haptics ? 'Vibration on' : 'Vibration off';
  }
}
async function toggleSound() {
  try {
    sound = await input.setSound(!sound);
    // Once the visitor has tried audio, a later mute is an intentional choice.
    if (sound) soundPromptDone = true;
    showNotice();
  } catch { showNotice('Audio could not start.'); }
  audioControls();
}
function toggleHaptics() {
  haptics = driver.setHaptics(!haptics);
  audioControls();
}
el('sound').addEventListener('click', toggleSound);
el('enable-sound').addEventListener('click', async () => {
  await toggleSound();
  if (sound) surface.focus({preventScroll:true});
});
el('dismiss-sound').addEventListener('click', () => {
  soundPromptDone = true;
  audioControls();
  surface.focus({preventScroll:true});
});
function countMutedInteraction(event) {
  if (soundPromptDone || mutedClicks >= 2 || patch.output !== 'speaker' || !event.isTrusted ||
      event.target.closest('#sound, #sound-prompt') || rackSound?.contains(event.target)) return;
  mutedClicks++;
  if (mutedClicks === 2) audioControls();
}
// Mobile browsers can omit click events for taps on ordinary page content.
// Count the physical release once, independently of clicks forwarded by labels.
document.addEventListener('pointerup', event => {
  if (event.isPrimary && event.button === 0) countMutedInteraction(event);
});
document.addEventListener('click', event => {
  if (event.detail === 0 && event.target.closest('button, a')) countMutedInteraction(event);
});
el('haptics').addEventListener('click', toggleHaptics);
function sensorControls() {
  for (const [name, control] of sensors) {
    const {button, output, link, card, panel} = control;
    const selected = patch.source === name;
    const available = input.sensorAvailable(name, selected ? patch.sourceArgs : card.dataset.arguments);
    const demoOn = demoSource === name;
    panel.hidden = !demoOn;
    button.hidden = !available;
    link.hidden = available && !control.error && !(selected && state.sensorError);
    const on = selected && (name === 'microphone' ? state.micEnabled : state.sensorEnabled);
    const waiting = pendingSource === name;
    const label = name === 'microphone' ? 'Use microphone' : input.sensorLabel(name);
    const text = waiting ? 'Connecting…' : on ? 'Disconnect' : label;
    if (button.textContent !== text) button.textContent = text;
    button.disabled = waiting;
    button.setAttribute('aria-pressed', String(Boolean(on)));
    if (selected) {
      const top = el('source-connect');
      top.hidden = !available; top.textContent = text; top.disabled = waiting;
      top.setAttribute('aria-pressed', String(Boolean(on)));
      const reading = name === 'microphone' ? 'Live mic' : state.sensorReading;
      const status = demoOn ? '' : on ? reading : control.error || (name === 'microphone' ? '' : state.sensorError) || '';
      if (output.textContent !== status) output.textContent = status;
    } else {
      control.error = '';
      if (output.textContent) output.textContent = '';
    }
  }
  el('source-connect').hidden = !sensors.has(patch.source) || !input.sensorAvailable(patch.source,patch.sourceArgs);
  let origin = state.kind === 'Idle' ? 'PREVIEW' : state.kind.toUpperCase();
  if (hardwareSources.has(patch.source)) {
    if (state.sensorEnabled || state.micEnabled) origin = 'LIVE';
    else if (demoSource === patch.source) origin='DEMO';
    else if (pendingSource === patch.source) origin = 'CONNECTING';
    else if (state.sensorError || sensors.get(patch.source)?.error) origin = 'NO SIGNAL';
    else if (patch.source === 'trackpad-force') origin = 'AWAITING FORCE';
    else origin = input.sensorAvailable(patch.source,patch.sourceArgs) ? 'DISCONNECTED' : 'UNAVAILABLE';
  }
  if (el('signal-origin').textContent !== origin) el('signal-origin').textContent = origin;
}
async function connectSource(name) {
  const {radio, output} = sensors.get(name);
  if (!radio.checked) radio.click();
  if (!input.sensorAvailable(name,patch.sourceArgs)) return;
  const enable = !(name === 'microphone' ? state.micEnabled : state.sensorEnabled);
  const request = Symbol(name);
  sensors.get(name).request = request;
  sensors.get(name).error = '';
  pendingSource = name; output.textContent = ''; showNotice(); sensorControls();
  try {
    const connected = name === 'microphone' ? await input.setMic(enable) : await input.setSensor(enable);
    if (patch.source === name && sensors.get(name).request === request) {
      // Keep the instrument playable while the browser asks for access.
      if (connected) stopDemo();
      else startDemo(name);
    }
  } catch (error) {
    if (patch.source === name && sensors.get(name).request === request) {
      const msg = error.name === 'NotAllowedError' ? 'Permission denied.' : error.message;
      sensors.get(name).error = msg; showNotice(msg);
    }
  } finally {
    if (pendingSource === name && sensors.get(name).request === request) pendingSource = null;
    sensorControls();
  }
}
el('source-connect').addEventListener('click', () => connectSource(patch.source));

const updatePatch = initPatch(el('patch'), next => {
  const sourceChanged = patch?.source !== next.source;
  if (sourceChanged) stopDemo();
  if (sourceChanged || !input.sensorAvailable(next.source,next.sourceArgs)) {
    pendingSource = null;
    state = {...state, sensorEnabled:false, micEnabled:false, sensorReading:'', sensorError:''};
  }
  if (patch && next.output !== patch.output) {
    closeViewer();
    driver.stop(); haptics = false;
    if (colorScreen.open) colorScreen.close();
  }
  patch = next;
  const playable = patch.source === 'trackpad-xy' || patch.source === 'trackpad-force';
  surface.dataset.playable = String(playable);
  surface.tabIndex = patch.source === 'trackpad-xy' ? 0 : -1;
  surface.setAttribute('aria-label', patch.source === 'trackpad-xy' ? 'Play trackpad-xy with pointer, touch, or keys A to K' : patch.source + ' signal');
  el('scope-route').textContent = [patch.source, patch.transform, patch.output].filter(Boolean).join(' → ');
  // Establish the new route before a gesture on its output can enable vibration.
  driver.update(state, patch, performance.now()/1000);
  gestureHints();
  input.setPatch(next);
  if (sourceChanged) startDemo(next.source);
  showNotice();
  audioControls();
  sensorControls();
  drawNeeded = true;
}, input);
function outputControl(name, callback) {
  const card = el('patch').querySelector(`.pb-column:last-child .pb-module[data-tool="${name}"]`);
  const row = document.createElement('div');
  row.className = 'pb-sensor';
  const button = document.createElement('button');
  button.type = 'button';
  button.addEventListener('click', () => {
    const radio = card.querySelector('input');
    if (!radio.checked) radio.click();
    callback();
  });
  row.append(button); card.append(row);
  return button;
}
for (const name of ['soundview', 'itunes-visualizer']) {
  outputControl(name, () => {
    closeViewer();
    const id = crypto.randomUUID();
    const channel = viewerChannel = new BroadcastChannel(id);
    channel.onmessage = ({data: count}) => {
      if (!Number.isInteger(count) || count < 1 || count > 2048) return;
      input.sampleForViewer();
      if (state.outputWave) channel.postMessage(resample(state.outputWave, state.sampleRate, 44100, count));
    };
    window.open('./viewer.html#' + name + '/' + id, '_blank', 'noopener');
  }).textContent = 'Open viewer ↗';
}
window.addEventListener('pagehide', closeViewer);
outputControl('screen-color', () => colorScreen.showModal()).textContent = 'Show color';
colorScreen.querySelector('button').addEventListener('click', () => colorScreen.close());
const ledLink = document.createElement('a');
ledLink.href = 'https://github.com/pirate/mac-hardware-toys#magsafe-led';
ledLink.textContent = 'macOS CLI ↗';
const ledControls = document.createElement('div');
ledControls.className = 'pb-sensor'; ledControls.append(ledLink);
el('patch').querySelector('[data-tool="magsafe-led"]').append(ledControls);
rackSound = outputControl('speaker', toggleSound);
if (driver.hapticsAvailable) rackHaptics = outputControl('trackpad-vibration', toggleHaptics);
audioControls();
// Connect from the source widget itself so permission requests always follow
// an explicit gesture on the device the visitor intends to use.
for (const card of el('patch').querySelector('.pb-column').querySelectorAll('.pb-module')) {
  const name = card.dataset.tool;
  if (!hardwareSources.has(name)) continue;
  const link = document.createElement('a');
  link.href = 'https://github.com/pirate/mac-hardware-toys#' + name;
  link.textContent = 'macOS CLI ↗';
  const row = document.createElement('div');
  row.className = 'pb-sensor';
  const button = document.createElement('button');
  const output = document.createElement('output');
  output.setAttribute('aria-live', 'off');
  const radio = card.querySelector('input');
  const panel = document.createElement('div');
  panel.className = 'pb-demo'; panel.id = name+'-demo'; panel.hidden = true;
  sensors.set(name, {button, output, link, card, radio, panel});
  row.append(button, output, link); card.append(row,panel);
  button.addEventListener('click', () => connectSource(name));
}
startDemo(patch.source);
sensorControls();

for (const button of document.querySelectorAll('.install-command')) {
  const command = button.querySelector('code').textContent;
  const icon = button.querySelector('.copy-icon');
  let copyTimer;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command);
      icon.textContent = '✓';
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { icon.textContent = '⧉'; }, 1400);
    } catch { window.prompt('Copy install command', command); }
  });
}

// Scrolling and background tabs shouldn't pay for canvases that are out of view.
const visible = new Set();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) visible.add(entry.target.id);
    else visible.delete(entry.target.id);
  }
  drawNeeded = true;
});
observer.observe(surface);observer.observe(el('patch'));
let raf = 0, last = -100;
function frame(ms) {
  raf = 0;
  if (document.hidden) return;
  const interval = patch.output === 'visualizer' ? 0 : 1000/30 - 1;
  if (ms - last >= interval && (drawNeeded || !reduce.matches || haptics)) {
    const outputResponse = driver.update(state, patch, ms/1000);
    if (patch.output === 'screen-color') colorScreen.style.backgroundColor = outputResponse.color;
    const rendered = {...state, played:played || patch.source !== 'trackpad-xy', outputResponse, patch:patch.index, reducedMotion:reduce.matches};
    const time = reduce.matches ? 0 : ms/1000;
    if (visible.has('surface')) {
      // Both drawings use the same frame so the hardware responds to the signal on screen.
      drawHardware(el('hardware'), rendered, patch, time);
      if (patch.output === 'visualizer') drawVisualizer(el('wave'), rendered, patch, time);
      else drawWave(el('wave'), rendered, time);
    }
    if (visible.has('patch')) {
      updatePatch(rendered,time);
      if (state.demoEnabled) demoArt?.draw(time,state);
    }
    drawNeeded=false;last=ms;
  }
  raf=requestAnimationFrame(frame);
}
function stopHaptics() {
  driver.stop();
  haptics = false;
  audioControls();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopHaptics();
  else if (!raf) raf = requestAnimationFrame(frame);
});
window.addEventListener('pagehide', stopHaptics);
window.addEventListener('resize',()=>{drawNeeded=true});
reduce.addEventListener('change',()=>{drawNeeded=true});
raf=requestAnimationFrame(frame);
