import { drawWave } from './wave.js';
import { drawHardware } from './hardware.js';
import { initInput } from './input.js';
import { initPatch } from './patch.js';

const el = id => document.getElementById(id);
const surface = el('surface');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let state = {x:.5, y:.5, level:0, frequency:440, active:false, points:[], kind:'Idle'};
let patch, sound = false, view = 'wave';
let drawNeeded = true;

function chooseView(name) {
  view = name;
  for (const tab of document.querySelectorAll('[data-view]')) tab.setAttribute('aria-pressed', String(tab.dataset.view === name));
  el('wave').hidden = name !== 'wave';
  el('hardware').hidden = name !== 'hardware';
  drawNeeded = true;
}
document.querySelectorAll('[data-view]').forEach(tab => tab.addEventListener('click', () => chooseView(tab.dataset.view)));

const segments = Array.from({length:13}, () => el('meter').appendChild(document.createElement('i')));
const sensors = new Map();
let pendingSource = null;
const input = initInput(surface, next => {
  state = next;
  const origin = next.sensorEnabled || next.micEnabled ? 'LIVE' : next.active ? next.kind.toUpperCase() : 'PREVIEW';
  el('signal-origin').textContent = origin;
  if (patch) sensorControls();
  drawNeeded = true;
  el('freq').textContent = next.active ? Math.round(next.frequency) + ' Hz' : '— Hz';
  el('meter').setAttribute('aria-valuenow', Math.round(next.level * 100));
  segments.forEach((seg, i) => seg.classList.toggle('on', i < Math.ceil(next.level * segments.length)));
});
function showNotice(text = '') {
  el('notice').textContent = text;
  el('notice').hidden = !text;
}
function audioControls() {
  const audible = patch.output === 'speaker';
  const button = el('sound');
  button.disabled = !audible;
  button.title = audible ? 'Toggle speaker audio' : 'Select the speaker output to hear the patch';
  button.setAttribute('aria-pressed', String(audible && sound));
  button.querySelector('span').textContent = audible && sound ? 'Sound on' : 'Sound off';
}
el('sound').addEventListener('click', async () => {
  try {
    sound = await input.setSound(!sound);
    showNotice();
    surface.focus({preventScroll:true});
  } catch { showNotice('Audio could not start. Try enabling sound again.'); }
  audioControls();
});
function sensorControls() {
  for (const [name, control] of sensors) {
    const {button, output} = control;
    const selected = patch.source === name;
    const on = selected && (name === 'microphone' ? state.micEnabled : state.sensorEnabled);
    const waiting = pendingSource === name;
    const label = name === 'microphone' ? 'Use microphone' : input.sensorLabel(name);
    const text = waiting ? 'Connecting…' : on ? 'Disconnect' : label;
    if (button.textContent !== text) button.textContent = text;
    button.disabled = waiting;
    button.setAttribute('aria-pressed', String(Boolean(on)));
    if (selected) {
      const top = el('source-connect');
      top.textContent = text; top.disabled = waiting;
      top.setAttribute('aria-pressed', String(Boolean(on)));
      const reading = name === 'microphone' ? 'Live mic' : state.sensorReading;
      const status = on ? reading : control.error || (name === 'microphone' ? '' : state.sensorError) || '';
      if (output.textContent !== status) output.textContent = status;
    } else {
      control.error = '';
      if (output.textContent) output.textContent = '';
    }
  }
  el('source-connect').hidden = !sensors.has(patch.source);
}
async function connectSource(name) {
  const {radio, output} = sensors.get(name);
  if (!radio.checked) radio.click();
  const enable = !(name === 'microphone' ? state.micEnabled : state.sensorEnabled);
  const request = Symbol(name);
  sensors.get(name).request = request;
  sensors.get(name).error = '';
  pendingSource = name; output.textContent = ''; showNotice(); sensorControls();
  try {
    if (name === 'microphone') await input.setMic(enable);
    else await input.setSensor(enable);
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
  if (patch && next.output !== patch.output) chooseView(['speaker','visualizer'].includes(next.output) ? 'wave' : 'hardware');
  if (patch && next.source !== patch.source) {
    pendingSource = null;
    state = {...state, sensorEnabled:false, micEnabled:false, sensorReading:'', sensorError:''};
  }
  patch = next;
  input.setPatch(next);
  showNotice();
  audioControls();
  sensorControls();
  drawNeeded = true;
});
// Connect from the source widget itself so permission requests always follow
// an explicit gesture on the device the visitor intends to use.
for (const card of el('patch').querySelector('.pb-column').querySelectorAll('.pb-module')) {
  const name = card.dataset.tool;
  if (name !== 'microphone' && !input.sensorAvailable(name)) continue;
  const row = document.createElement('div');
  row.className = 'pb-sensor';
  const button = document.createElement('button');
  const output = document.createElement('output');
  output.setAttribute('aria-live', 'off');
  sensors.set(name, {button, output, radio:card.querySelector('input')});
  row.append(button, output); card.append(row);
  button.addEventListener('click', () => connectSource(name));
}
sensorControls();

let copyTimer;
el('install').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('uv tool install mac-hardware-toys');
    el('install').querySelector('.copy-icon').textContent = '✓';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(()=>{el('install').querySelector('.copy-icon').textContent='⧉'},1400);
  } catch { window.prompt('Copy install command', 'uv tool install mac-hardware-toys'); }
});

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
  if (ms-last>=30 && (drawNeeded || !reduce.matches)) {
    const rendered = {...state, patch:patch.index, reducedMotion:reduce.matches};
    const time = reduce.matches ? 0 : ms/1000;
    if (visible.has('surface')) {
      if (view==='wave') drawWave(el('wave'),rendered,time);
      else drawHardware(el('hardware'),rendered,patch,time);
    }
    if (visible.has('patch')) updatePatch(rendered,time);
    drawNeeded=false;last=ms;
  }
  raf=requestAnimationFrame(frame);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!raf) raf=requestAnimationFrame(frame)});
window.addEventListener('resize',()=>{drawNeeded=true});
reduce.addEventListener('change',()=>{drawNeeded=true});
raf=requestAnimationFrame(frame);
