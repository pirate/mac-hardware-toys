import { drawWave } from './wave.js';
import { drawHardware } from './hardware.js';
import { initInput } from './input.js';
import { initPatch, stages } from './patch.js';

const el = id => document.getElementById(id);
const surface = el('surface');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let state = {x:.5, y:.5, level:0, frequency:440, active:false, points:[], kind:'Idle'};
let patch, sound = false, mic = false, view = 'wave';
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
const input = initInput(surface, next => {
  state = next;
  if (patch && mic !== next.micEnabled) { mic = next.micEnabled; audioControls(); }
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
  const micButton = el('mic');
  micButton.hidden = patch.source !== 'microphone';
  micButton.setAttribute('aria-pressed', String(mic));
  micButton.textContent = mic ? 'Mic on' : 'Enable mic';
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
el('mic').addEventListener('click', async () => {
  el('mic').disabled = true;
  try {
    mic = await input.setMic(!mic);
    showNotice();
  } catch { showNotice('Microphone access is unavailable. You can still play with the pointer or keys.'); }
  el('mic').disabled = false;
  audioControls();
});

const toolButtons = [];
const updatePatch = initPatch(el('patch'), next => {
  if (patch && next.output !== patch.output) chooseView(['speaker','visualizer'].includes(next.output) ? 'wave' : 'hardware');
  patch = next;
  if (next.source !== 'microphone') mic = false;
  input.setPatch(next);
  showNotice();
  audioControls();
  toolButtons.forEach(({button, name}) => button.setAttribute('aria-pressed', String([next.source,next.transform,next.output].includes(name))));
  drawNeeded = true;
});
const seen = new Set();
for (const {label, tools} of stages) {
  const group = document.createElement('div');
  group.className = 'tool-group';
  const title = document.createElement('h3');
  title.textContent = label + 's';
  group.append(title);
  for (const name of Object.keys(tools)) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const button = document.createElement('button');
    button.textContent = name;
    button.title = 'Patch in ' + name;
    button.setAttribute('aria-pressed', String([patch.source,patch.transform,patch.output].includes(name)));
    button.addEventListener('click', () => {
      updatePatch.selectTool(name);
      el('patch-bay').scrollIntoView({behavior:reduce.matches ? 'instant' : 'smooth'});
      el('patch').querySelector('select.pb-tool[aria-label="'+label+' command"]').focus({preventScroll:true});
    });
    toolButtons.push({name,button});group.append(button);
  }
  el('tool-list').append(group);
}
document.querySelector('.tools-count').textContent = seen.size + ' COMMANDS';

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
