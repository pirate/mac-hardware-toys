import { drawOutputPreview } from './hardware.js';

const presets = [
  ['Trackpad instrument', 'trackpad-xy', 'autotune', 'speaker'],
  ['Keyboard heartbeat', 'accelerometer', 'heartbeat', 'keyboard-brightness'],
  ['Microphone octave', 'microphone', 'frequency-shift', 'speaker'],
  ['Trackpad + metronome', 'trackpad-xy', 'mix', 'visualizer'],
  ['Haptic oscillator', 'sine', '', 'trackpad-vibration'],
  ['Caps Lock pulse', 'metronome', '', 'capslock-light'],
  ['Camera motion → color', 'camera-motion', '', 'screen-color'],
  ['Trackpad force → haptics', 'trackpad-force', '', 'trackpad-vibration'],
  ['Trackpad X + Y', 'trackpad-xy', 'mix', 'speaker', 'xy'],
];
const signals = {
  'trackpad-xy': 'Position → tones', microphone: 'Air pressure', accelerometer: 'Acceleration',
  'ambient-light': 'Light → pitch', gyroscope: 'Rotation → pitch', 'lid-angle': 'Angle → pitch',
  sine: 'Periodic tone', metronome: 'Beat pulses', autotune: 'Pitch → scale', bandpass: 'Passband',
  'frequency-shift': 'Pitch ratio', 'volume-shift': 'Amplitude × gain', heartbeat: 'Motion · BPM',
  mix: 'Two signals → one', speaker: 'Pressure wave', visualizer: 'Frequency spectrum',
  'trackpad-vibration': 'Haptic bursts', 'keyboard-brightness': 'Light envelope',
  'screen-brightness': 'Light envelope', 'capslock-light': 'LED on / off', 'fan-speed': 'Fan speed',
  magnetometer:'Magnetic field · µT', 'trackpad-force':'Contact pressure',
  'temp-sensor':'Thermal sensor', 'power-sensor':'Power draw', 'wifi-signal':'RSSI · noise', 'latency-bandwidth':'Latency · bandwidth',
  'camera-motion':'Frame difference', 'airpods-gyroscope':'AirPods rotation', 'airpods-accelerometer':'AirPods acceleration', 'lid-magnetic-flux':'Hinge magnetic flux',
  'screen-color':'Pitch → hue', 'magsafe-led':'MagSafe indicator',
  '': 'Signal through',
};
const gestures = {
  'trackpad-xy':'Drag X/Y · A–K',
  sine:'Set frequency below', metronome:'Set tempo below',
};
function mappingDefault(name, channel, args, mappings) {
  if (name === 'ambient-light') return channel === 'pitch' && args === '--color-aware' ?
    'chromaticity-x' : args.match(/^--channel (\w+)$/)?.[1] || 'lux';
  if (name === 'power-sensor') return args.match(/^--source (\w+)$/)?.[1] || 'system';
  if (name === 'accelerometer' && !mappings.some(select => select.value)) return 'waveform';
  if (name === 'gyroscope') return 'roll';
  if (name === 'trackpad-xy') return channel === 'pitch' ? 'x' : 'y';
  if (name === 'trackpad-force') return 'force';
  if (name === 'wifi-signal') return channel === 'pitch' ? 'rssi' : 'noise';
  if (name === 'latency-bandwidth') return channel === 'pitch' ? 'latency' : 'bandwidth';
  if (name === 'temp-sensor') return 'hottest';
  return 'mag';
}
function argumentLabel(name,value) {
  if (name === 'mix' && value.includes('<(trackpad-xy')) return '+ trackpad X';
  if (!value) return name ? 'Default' : 'Direct';
  if (name === 'sine') return value + ' Hz';
  if (name === 'metronome' && !value.startsWith('--')) return value + ' BPM';
  if (name === 'bandpass') return value.replace(' ', '–') + ' Hz';
  if (name === 'frequency-shift' || name === 'volume-shift') return value + '×';
  return value;
}
const custom = 'Custom patch';
const option = (value, label) => new Option(label, value);

export function initPatch(container, onChange, input) {
  // The static rack is also the command catalog, so the first paint and the
  // interactive controls always present the same tools and CLI arguments.
  const stages = [...container.querySelectorAll('.pb-column')].map(column => ({
    label: column.querySelector('legend').textContent.trim().replace(/s$/, ''),
    art: Object.fromEntries([...column.querySelectorAll('.pb-module')].map(card => [card.dataset.tool,card.querySelector('.pb-art')])),
    axes: Object.fromEntries([...column.querySelectorAll('[data-axes]')].map(card => [card.dataset.tool, card.dataset.axes.split(card.dataset.axes.includes('|') ? '|' : ' ')])),
    tools: Object.fromEntries([...column.querySelectorAll('.pb-module')].map(card => [
      card.dataset.tool, [...card.querySelector('.pb-param').options].map(option => option.value),
    ])),
  }));
  container.classList.add('pb');
  container.innerHTML = `
    <div class="pb-presets"><label>Preset <select aria-label="Patch preset"></select></label></div>

    <div class="pb-command"><span class="pb-prompt" aria-hidden="true">$</span><code></code>
      <button type="button" class="pb-copy" aria-label="Copy command"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 7h10v10H7zM3 13V3h10"/></svg><span>Copy</span></button>
    </div><span class="pb-sr" role="status"></span>
    <div class="pb-rack" id="tools">
      <svg class="pb-wires" aria-hidden="true"><g class="pb-connected"><path/><path/></g><g class="pb-current"><path pathLength="1"/><path pathLength="1"/></g><path class="pb-loose"/></svg>
    </div>`;
  const presetSelect = container.querySelector('.pb-presets select');
  presets.forEach(([title], i) => presetSelect.add(option(i, title)));
  const customOption = option(-1, custom);
  customOption.disabled = true;
  presetSelect.add(customOption);
  const rack = container.querySelector('.pb-rack');
  const columns = stages.map(({label, tools, axes, art}, stage) => {
    const column = document.createElement('fieldset');
    column.className = 'pb-column';
    const heading = document.createElement('legend');
    heading.textContent = label + 's';
    column.append(heading);
    rack.append(column);
    return Object.entries(tools).map(([name, choices], i) => {
      const card = document.createElement('div');
      card.className = 'pb-module';
      const id = `module-${stage}-${i}`;
      card.innerHTML = `
        <input type="radio" class="pb-radio" name="stage-${stage}" id="${id}" aria-label="Select ${name || 'bypass'} ${label.toLowerCase()}">
        <label class="pb-face" for="${id}">
          <span class="pb-name">${name || 'Bypass'}</span>
          <canvas class="pb-screen" aria-hidden="true"></canvas>
          <small class="pb-caption" aria-hidden="true">${signals[name]}</small>
          ${stage === 0 && name === 'trackpad-xy' ? '<span class="pb-contacts" aria-hidden="true"></span>' : ''}</label>
        <div class="pb-live"><span class="pb-readout"></span></div>
        <select class="pb-param" aria-label="${label} ${name || 'bypass'} arguments"></select>
        ${stage > 0 ? '<button type="button" class="pb-jack pb-in"></button>' : ''}
        ${stage < 2 ? '<button type="button" class="pb-jack pb-out"></button>' : ''}`;
      // Reuse the first-paint image and its in-flight request when the static rack becomes interactive.
      card.querySelector('.pb-name').after(art[name]);
      card.dataset.tool = name;
      card.dataset.stage = stage;
      for (const jack of card.querySelectorAll('.pb-jack')) {
        const side = jack.classList.contains('pb-in') ? 'input' : 'output';
        jack.setAttribute('aria-label', `${name || 'Bypass'} ${label.toLowerCase()} ${side} socket`);
        jack.title = 'Patch by dragging or choosing two sockets';
      }
      const face = card.querySelector('.pb-face');
      if (stage === 0 && gestures[name]) {
        face.title = gestures[name];
        const hint = document.createElement('span');
        hint.className = 'pb-gesture';
        hint.textContent = gestures[name];
        card.querySelector('.pb-live').append(hint);
      }
      column.append(card);
      const radio = card.querySelector('input');
      const canvas = card.querySelector('canvas');
      const args = card.querySelector('select');
      for (const value of choices) args.add(option(value, argumentLabel(name,value)));
      args.disabled = choices.length === 1;
      const mappings = [];
      if (axes[name]) {
        const controls = document.createElement('div');
        controls.className = 'pb-mappings';
        for (const channel of ['pitch','volume']) {
          const label = document.createElement('label');
          const select = document.createElement('select');
          label.textContent = channel[0].toUpperCase()+channel.slice(1);
          select.setAttribute('aria-label',name+' '+channel);
          select.dataset.channel = channel;
          select.add(option('',mappingDefault(name,channel,args.value,mappings)));
          axes[name].forEach(axis => select.add(option(axis,axis)));
          label.append(select); controls.append(label); mappings.push(select);
        }
        args.after(controls);
        if (choices.length === 1) args.hidden = true;
      }
      return {name, stage, card, face, radio, args, mappings, canvas, ctx:canvas.getContext('2d'),
              marks: face.querySelector('.pb-contacts'), readout:card.querySelector('.pb-readout')};
    });
  });
  const widgets = columns.flat();
  function selected() {
    return columns.map(column => column.find(widget => widget.radio.checked));
  }
  function connect() {
    const route = selected();
    if (route.some(widget => !widget)) return;
    const bounds = rack.getBoundingClientRect();
    const paths = rack.querySelectorAll('.pb-connected path');
    const flows = rack.querySelectorAll('.pb-current path');
    // Keep each cable in the gutter, even when its two sockets are rows apart.
    paths.forEach((path, i) => {
      const from = route[i].card.querySelector('.pb-out').getBoundingClientRect();
      const to = route[i+1].card.querySelector('.pb-in').getBoundingClientRect();
      const x = from.left + from.width/2 - bounds.left, y = from.top + from.height/2 - bounds.top;
      const endX = to.left + to.width/2 - bounds.left, endY = to.top + to.height/2 - bounds.top;
      const mid = (x + endX)/2;
      const shape = `M${x},${y} C${mid},${y} ${mid},${endY} ${endX},${endY}`;
      if (path.getAttribute('d') !== shape) {
        path.setAttribute('d', shape);
        flows[i].setAttribute('d', shape);
      }
    });
  }
  const code = container.querySelector('code');
  const copy = container.querySelector('.pb-copy');
  const status = container.querySelector('[role=status]');
  let index = 0;
  let copyTimer;
  let activeRoute = [];
  function emit() {
    const route = selected();
    activeRoute = route;
    const [source, transform, output] = route.map(widget => widget.name);
    if (source !== 'trackpad-xy' && transform === 'mix' && route[1].args.value.includes('<(trackpad-xy')) {
      route[1].args.selectedIndex = 0;
    }
    for (const widget of route) widget.card.dataset.arguments = [widget.args.value,...widget.mappings
      .filter(select => select.value).map(select => '--'+select.dataset.channel+' '+(select.value.includes(' ') ? `'${select.value}'` : select.value))].filter(Boolean).join(' ');
    const axisMix = source === 'trackpad-xy' && transform === 'mix' && route[1].args.value.includes('<(trackpad-xy');
    const stages = route.filter(widget => widget.name)
      .map(({name, card}) => [name, card.dataset.arguments].filter(Boolean).join(' '));
    let command = stages.join(' | ');
    if (axisMix) {
      // Both readers observe the same contacts with their own mapping. Use two
      // process substitutions so the copied command mirrors both patch inputs.
      const primary = [source,...route[0].mappings.filter(select => select.value)
        .map(select => '--'+select.dataset.channel+'='+select.value),route[0].args.value].filter(Boolean).join(' ');
      command = 'mix <('+primary+') '+route[1].args.value.slice(2)+' | '+stages.at(-1);
    }
    code.textContent = command;
    for (const pad of columns[0].filter(widget => ['trackpad-xy','trackpad-force'].includes(widget.name))) {
      pad.face.dataset.inputActive = String(pad.radio.checked);
      pad.face.tabIndex = pad.name === 'trackpad-xy' && pad.radio.checked ? 0 : -1;
    }
    for (const widget of widgets) {
      // Each active cable endpoint is keyboard-reachable. Radio arrow keys
      // still give a direct path through every module, including unwired ones.
      for (const jack of widget.card.querySelectorAll('.pb-jack')) jack.tabIndex = widget.radio.checked ? 0 : -1;
    }
    copy.querySelector('span').textContent = 'Copy';
    connect();
    const sourceWidget = route[0];
    for (const select of sourceWidget.mappings) {
      select.options[0].textContent = mappingDefault(source,select.dataset.channel,sourceWidget.args.value,sourceWidget.mappings);
    }
    const sourceArgs = sourceWidget.card.dataset.arguments;
    const caption = route[0].face.querySelector('.pb-caption');
    caption.textContent = source === 'ambient-light' && sourceArgs.includes('--color-aware') ? 'Optical color channels' :
      source === 'ambient-light' && /^--channel [xyz]$/.test(sourceArgs) ? 'CIE ' + sourceArgs.at(-1).toUpperCase() : signals[source];
    onChange?.({index, command, source, sourceArgs, transform, output, axisMix});
  }
  function setSplitPad(pad) {
    pad.radio.checked = true;
    pad.args.value = '--low-hz 110 --high-hz 880';
    pad.mappings[0].value = 'y';
    pad.mappings[1].value = 'x';
  }
  function loadPreset(n) {
    if (origin) unplug();
    index = n;
    columns.forEach((column, i) => {
      const widget = column.find(item => item.name === presets[n][i + 1]);
      widget.radio.checked = true;
      widget.args.selectedIndex = 0;
      widget.mappings.forEach(select => { select.selectedIndex = 0; });
    });
    if (presets[n][4] === 'xy') {
      const [pad,mix] = selected();
      setSplitPad(pad);
      mix.args.value = [...mix.args.options].find(option => option.value.includes('<(trackpad-xy')).value;
    }
    presetSelect.value = String(n);
    emit();
  }
  presetSelect.addEventListener('change', () => loadPreset(Number(presetSelect.value)));
  for (const {stage, name, face, radio, args, mappings} of widgets) {
    function activate() {
      radio.checked = true;
      presetSelect.value = '-1';
      emit();
    }
    if (stage === 0 && name === 'trackpad-force') {
      input?.bindSurface?.(face, () => { if (!radio.checked) activate(); });
    }
    if (stage === 0 && name === 'trackpad-xy') {
      input?.bindSurface?.(face, () => { if (!radio.checked) activate(); });
      face.setAttribute('aria-keyshortcuts', 'A S D F G H J K');
      face.addEventListener('click', event => {
        // Native label clicks move focus to the radio; keep pointer players on
        // the playable surface so the next letter key can immediately sound.
        if (event.detail > 0) {
          event.preventDefault();
          if (!radio.checked) activate();
          face.focus({preventScroll:true});
        }
      });
    }
    radio.addEventListener('change', activate);
    args.addEventListener('change', () => {
      if (name === 'mix' && args.value.includes('<(trackpad-xy')) {
        const pad = columns[0].find(widget => widget.name === 'trackpad-xy');
        if (!pad.radio.checked || !pad.mappings.some(select => select.value)) setSplitPad(pad);
      }
      if (name==='accelerometer' && args.value.startsWith('--axis')) mappings.forEach(select => {select.value='';});
      activate();
    });
    mappings.forEach(select => select.addEventListener('change', () => {
      if (name==='accelerometer' && select.value && args.value.startsWith('--axis')) args.value='';
      activate();
    }));
  }
  // The same two sockets work with a pointer drag or with two taps / Enter.
  // Capture stays on the first socket, so hit-test the destination at release.
  const loose = rack.querySelector('.pb-loose');
  let origin = null;
  let dragStart = null;
  let skipClick = false;
  function jackStage(jack) { return Number(jack.closest('.pb-module').dataset.stage); }
  function opposite(jack) {
    return jack && origin && jackStage(jack) === jackStage(origin) + (origin.matches('.pb-out') ? 1 : -1)
      && jack.matches(origin.matches('.pb-out') ? '.pb-in' : '.pb-out');
  }
  function cableTo(clientX, clientY) {
    const r = rack.getBoundingClientRect(), b = origin.getBoundingClientRect();
    const x = b.left + b.width/2 - r.left, y = b.top + b.height/2 - r.top;
    const tx = clientX - r.left, ty = clientY - r.top;
    const bend = (origin.matches('.pb-out') ? 1 : -1) * Math.max(12, Math.abs(tx-x)*.4);
    loose.setAttribute('d', `M${x} ${y} C${x+bend} ${y} ${tx-bend} ${ty} ${tx} ${ty}`);
  }
  function unplug() {
    origin = null;
    dragStart = null;
    rack.classList.remove('pb-patching');
    loose.removeAttribute('d');
    for (const jack of rack.querySelectorAll('.pb-jack')) {
      jack.classList.remove('pb-pick','pb-target');
      jack.tabIndex = jack.closest('.pb-module').querySelector('input').checked ? 0 : -1;
    }
  }
  function startCable(jack) {
    unplug();
    origin = jack;
    origin.classList.add('pb-pick');
    rack.classList.add('pb-patching');
    for (const candidate of rack.querySelectorAll('.pb-jack')) {
      if (opposite(candidate)) { candidate.classList.add('pb-target'); candidate.tabIndex = 0; }
    }
    const b = jack.getBoundingClientRect();
    cableTo(b.left+b.width/2+(jack.matches('.pb-out') ? 12 : -12), b.top+b.height/2+8);
    status.textContent = 'Choose a socket in the adjacent column';
  }
  function finishCable(jack) {
    if (!opposite(jack)) return false;
    for (const end of [origin, jack]) end.closest('.pb-module').querySelector('input').checked = true;
    unplug();
    presetSelect.value = '-1';
    emit();
    status.textContent = 'Patch connected';
    return true;
  }
  rack.addEventListener('pointerdown', event => {
    const jack = event.target.closest('.pb-jack');
    if (!jack || event.button !== 0) return;
    skipClick = false;
    if (origin === jack || opposite(jack)) return;
    startCable(jack);
    dragStart = [event.clientX,event.clientY];
    jack.setPointerCapture(event.pointerId);
    // The release of the starting tap should leave the socket selected.
    skipClick = true;
  });
  rack.addEventListener('pointermove', event => {
    if (origin && dragStart) cableTo(event.clientX,event.clientY);
  });
  rack.addEventListener('pointerup', event => {
    if (!dragStart) return;
    const moved = Math.hypot(event.clientX-dragStart[0],event.clientY-dragStart[1]) > 4;
    dragStart = null;
    if (moved && !finishCable(document.elementFromPoint(event.clientX,event.clientY)?.closest('.pb-jack'))) unplug();
  });
  rack.addEventListener('pointercancel', unplug);
  rack.addEventListener('click', event => {
    const jack = event.target.closest('.pb-jack');
    if (!jack) { if (origin) unplug(); return; }
    if (skipClick && event.detail !== 0) { skipClick = false; return; }
    if (finishCable(jack)) return;
    if (origin === jack) unplug(); else startCable(jack);
  });
  document.addEventListener('keydown', event => { if (origin && event.key === 'Escape') unplug(); });
  document.addEventListener('pointerdown', event => {
    if (origin && !rack.contains(event.target)) unplug();
  });
  copy.addEventListener('click', async () => {
    clearTimeout(copyTimer);
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = 'Command copied';
      copy.querySelector('span').textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.textContent = 'Command selected for copying';
      copy.querySelector('span').textContent = 'Selected';
    }
    copyTimer = setTimeout(() => { copy.querySelector('span').textContent = 'Copy'; status.textContent = ''; }, 1600);
  });

  let lastState = {}, lastTime = 0;
  let resizeFrame = 0;
  function sizeCanvases() {
    resizeFrame = 0;
    for (const column of rack.querySelectorAll('.pb-column ~ .pb-column')) {
      column.style.setProperty('--column-height', column.offsetHeight + 'px');
    }
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    for (const panel of widgets) {
      const {canvas} = panel;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      const pixelsWide = Math.round(width * scale), pixelsHigh = Math.round(height * scale);
      if (panel.width === width && panel.height === height && panel.scale === scale &&
          canvas.width === pixelsWide && canvas.height === pixelsHigh) continue;
      panel.width = width; panel.height = height; panel.scale = scale;
      // Assigning even the current backing size clears the canvas and resets
      // its context. Leave unchanged axes alone when only a card row grows.
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      panel.ctx?.setTransform(scale, 0, 0, scale, 0, 0);
      const active = activeRoute.includes(panel);
      drawModule(panel, active ? lastState : {}, active ? lastTime : 0, active);
    }
    connect();
  }
  // Socket positions can move even when scopes keep their dimensions. Batch
  // nested card and rack notifications outside the observer's layout pass.
  const resize = new ResizeObserver(() => {
    if (!resizeFrame) resizeFrame = requestAnimationFrame(sizeCanvases);
  });
  // Sticky cards move relative to the rack as the page scrolls. Their sockets
  // must remain connected even when no sensor is currently producing samples.
  let wireFrame = 0;
  window.addEventListener('scroll', () => {
    if (!wireFrame) wireFrame = requestAnimationFrame(() => { wireFrame = 0; connect(); });
  }, {passive:true});
  resize.observe(rack);
  for (const {card} of widgets) resize.observe(card);
  loadPreset(0);
  sizeCanvases();
  // Park inactive modules on their first frame. Only the routed modules need
  // continuous animation, regardless of how many widgets the rack contains.
  let previousRoute = [];
  const update = (state = {}, time = 0) => {
    lastState = state; lastTime = time;
    const route = activeRoute;
    for (const widget of previousRoute) {
      if (!route.includes(widget)) drawModule(widget, {}, 0);
    }
    for (const widget of route) drawModule(widget, state, time, true);
    // Keep selected routes visible in silence; moving highlights follow the
    // actual before/after signal level rather than an always-running animation.
    const flows = rack.querySelectorAll('.pb-current path');
    for (let i = 0; i < flows.length; i++) {
      const level = Math.min(1, Math.max(0, (i ? state.rms : state.sourceRms) || 0));
      flows[i].style.opacity = String(Math.min(1, 3 * Math.sqrt(level)));
      flows[i].style.strokeDashoffset = String(state.reducedMotion ? -.44 : -((time * (.6 + level)) % 1));
    }
    previousRoute = route;
  };
  update({}, 0);
  return update;
}

function drawModule(panel, state, time, selected = false) {
  const {ctx, name, args, width, height} = panel;
  if (!ctx || !width || !height) return;
  if (selected && state.sourceTones) {
    drawSignal(panel, state, time);
    return;
  }
  if (panel.readout.textContent) panel.readout.textContent = '';
  if (panel.marks?.childElementCount) panel.marks.replaceChildren();
  const phase = state.reducedMotion ? 0 : time * 2;
  const isSource = panel.radio.name === 'stage-0';
  const tone = isSource ? state.sourceTones?.[0] : null;
  const pitch = tone?.hz ?? state.frequency;
  const cycles = state.active && pitch > 0 ? Math.min(10, Math.max(1, 2.5 + Math.log2(pitch/220))) : 3.4;
  const amplitude = state.active ? Math.min(1, Math.sqrt(tone?.level ?? state.level)) : 0.78;
  const sine = (u, c=cycles) => Math.sin(Math.PI * 2 * u * c - phase);
  const beat = u => Math.exp(-((u*3+phase*.10)%1)*14);
  const envelope = u => .23 + .66 * Math.sin(u*4.8 + phase*.35)**2;
  const sensor = isSource && state.sensorEnabled && Number.isFinite(state.sensorSample);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.scale(width/120, height/36);
  ctx.lineWidth=.6;ctx.strokeStyle='#454545';ctx.beginPath();
  ctx.moveTo(0,18);ctx.lineTo(120,18);
  for (let x=0;x<120;x+=12){ctx.moveTo(x,16);ctx.lineTo(x,20)}
  ctx.stroke();

  function trace(sample, color='#f5f5f2', weight=1.55) {
    ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.beginPath();
    for (let i=0;i<=160;i++) {
      const u=i/160, x=u*120, y=18-15*Math.max(-1,Math.min(1,sample(u)));
      if (i) ctx.lineTo(x,y); else ctx.moveTo(x,y);
    }
    ctx.stroke();
  }
  if (sensor) {
    // Keep real motion/light history separate from the illustrative waveform.
    panel.history ??= [];
    panel.history.push(state.sensorSample);
    if (panel.history.length > 100) panel.history.shift();
    trace(u => panel.history[Math.round(u*(panel.history.length-1))], '#f5f5f2');
  } else if (name==='microphone' && state.micEnabled && state.micWave?.length) {
    const wave=state.micWave;
    trace(u => (wave[Math.floor(u*(wave.length-1))]-128)/128);
  } else {
    panel.history = null;
    switch (name) {
      case 'microphone':
        trace(u => (sine(u,8)*.55+sine(u,19)*.29+sine(u,35)*.16)*envelope(u)); break;
      case 'accelerometer':
        trace(u => .9*Math.sin(48*u-phase)*Math.exp(-((u-.56)**2)/.024)+.05*sine(u,13)); break;
      // Parked source modules show the shape of their physical reading.
      // Selected modules always use the measured buffer, including silence.
      case 'temp-sensor':
        trace(u=>-.57+1.35*(1-Math.exp(-Math.max(0,u-.12)*6))*Math.exp(-Math.max(0,u-.62)*2.8)); break;
      case 'power-sensor':
        trace(u=>-.56 + .8*Number(u>.13 && u<.42) + .44*Number(u>.23 && u<.36) + 1.14*Number(u>.61 && u<.78)); break;
      case 'wifi-signal':
        trace(u=>-.58+.07*sine(u,20),'#888',.9); trace(u=>.13+.2*Math.round(2.5*Math.sin(4.5*u)+1.3*Math.sin(15*u))); break;
      case 'lid-magnetic-flux':
        trace(u=>u<.13 || u>.87 ? -.66 : u<.34 || u>.65 ? 0 : .68); break;
      case 'trackpad-force':
        trace(u=>-.66 + 1.34*Math.exp(-(((u-.35)/.15)**4)) + .7*Math.exp(-(((u-.77)/.09)**2))); break;
      case 'airpods-accelerometer':
        trace(u=>.76*sine(u,4)*Math.exp(-(((u-.38)/.29)**2))+.15*sine(u,7)); break;
      case 'airpods-gyroscope':
        trace(u=>.69*Math.sin(2*Math.PI*(u+.47*u*u)),'#888',1);
        trace(u=>.7*Math.sin(2*Math.PI*(1.4*u-.18))+.17*sine(u,3)); break;
      case 'magnetometer':
        trace(u=>.61*Math.cos(u*6.3),'#777',.9); trace(u=>.42*Math.sin(u*6.3+.45),'#aaa',1);
        trace(u=>.71*Math.sin(u*6.3-.39)); break;
      case 'latency-bandwidth':
        trace(u=>-.45+.18*Math.floor(4*Math.exp(-((u-.6)**2)/.013)),'#888',1);
        trace(u=>-.1+.16*Math.floor(4*Math.sin(3.14*u)**2)+.1*sine(u,19)); break;
      case 'camera-motion':
        trace(u=>-.6+Math.abs(sine(u,13))*(1.3*Math.exp(-((u-.34)**2)/.018)+.87*Math.exp(-((u-.76)**2)/.008))); break;
      case 'heartbeat':
        trace(u => {const v=(u*2+.08*phase)%1; return .87*Math.sin((v-.3)*33)*Math.exp(-((v-.35)**2)/.010)+.06*sine(u,9)}); break;
      case 'metronome':trace(u=>beat(u)*sine(u,36)); break;
      case 'ambient-light': case 'lid-angle': case 'gyroscope':
        trace(u=>Math.sin(u*(10+u*25)-phase)*(.25+.65*u)); break;
      case 'bandpass':
        trace(u=>(.55*sine(u,4)+.42*sine(u,24)),'#777',1); trace(u=>.64*sine(u,4)); break;
      case 'mix':
        trace(u=>.45*sine(u,3),'#888',.85); trace(u=>.48*sine(u,3)+.45*sine(u,7)); break;
      case 'frequency-shift':case 'volume-shift':
        trace(u=>.4*sine(u),'#888',1);
        trace(u=>name==='frequency-shift' ? .7*sine(u,cycles*Number(args.value)) : Math.min(.98,.4*Number(args.value))*sine(u));break;
      case 'autotune':
        trace(u=>.82*Math.sin(6*u+phase*.2),'#888',1);
        trace(u=>Math.round(3*Math.sin(6*u+phase*.2))*.27);break;
      case 'magsafe-led': case 'capslock-light':trace(u=>envelope(u)>.54 ? .75 : -.75);break;
      case 'keyboard-brightness':case 'screen-brightness':case 'fan-speed':
        trace(u=>name==='fan-speed' ? .5*Math.tanh(5*Math.sin(u*8-phase)) : 1.5*envelope(u)-.7);break;
      case 'trackpad-vibration':trace(u=>sine(u,14)*envelope(u));break;
      case 'visualizer':
        ctx.fillStyle='#eee';
        for(let i=0;i<20;i++){const bar=2+25*(.38+.62*Math.sin(i*.88+phase)**2)*Math.exp(-(((i-6)/6)**2));ctx.fillRect(6*i,34-bar,3.6,bar)}
        break;
      case 'trackpad-xy':
        if (state.sourceTones?.length) {
          // Show the mono sum of the actual contacts across a five-millisecond window.
          const tones = state.sourceTones;
          const gain = Math.max(1, tones.reduce((sum, t) => sum + t.level, 0));
          trace(u => tones.reduce((sum, t) => sum + t.level*sine(u, .005*t.hz), 0)/gain);
          break;
        }
        trace(u => .6*sine(u, 3)+.23*sine(u, 4.5)); break;
      default:
        trace(u=>sine(u)*(state.active ? amplitude : .75));
    }
  }
  ctx.restore();
}

function drawSignal(panel, state, time) {
  const {ctx, canvas, width, height, stage, name, readout} = panel;
  const before = stage === 0;
  if (panel.marks) {
    const contacts = ['Mouse','Touch','Keys','Scroll','Pen'].includes(state.kind) ? (state.points || []) : [];
    const marks = panel.marks;
    while (marks.childElementCount > contacts.length) marks.lastElementChild.remove();
    contacts.forEach((point,i) => {
      const mark = marks.children[i] || marks.appendChild(document.createElement('i'));
      mark.style.left = (100 * point.x).toFixed(2) + '%';
      mark.style.top = (100 * (1-point.y)).toFixed(2) + '%';
    });
  }
  const wave = before ? state.sourceWave : stage === 1 ? state.transformedWave : state.outputWave;
  const tones = before ? state.sourceTones : state.tones;
  const rms = (before ? state.sourceRms : state.rms) || 0;
  const loudest = tones?.reduce((winner,t) => !winner || t.level > winner.level ? t : winner, null);
  const hz = loudest?.hz;
  const pitch = rms > .0001 && hz ? Math.round(hz) + ' Hz' : '— Hz';
  const decibels = rms > .0001 ? Math.round(20 * Math.log10(rms)) + ' dBFS' : '−∞ dBFS';
  let reading = pitch + ' · ' + decibels;
  if (stage === 1 && name === 'mix' && state.mixPitches?.length) {
    reading = state.mixPitches.map(hz => Math.round(hz)).join(' + ')+' Hz · '+decibels;
  }
  if (stage === 1 && name === 'heartbeat') reading = (state.bpm ? Math.round(state.bpm) : '—') + ' BPM · ' + decibels;
  if (before && (state.sensorEnabled || state.demoEnabled) && state.sensorReading) reading = (state.demoEnabled ? 'Demo · ' : '') + state.sensorReading;
  if (stage === 2 && state.outputResponse?.readout) reading = state.outputResponse.readout;
  if (readout.textContent !== reading) readout.textContent = reading;
  if (stage === 2 && state.outputResponse) {
    drawOutputPreview(canvas, name, state.outputResponse, time, state.reducedMotion);
    return;
  }
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = '#484846'; ctx.lineWidth = .75;
  ctx.beginPath(); ctx.moveTo(0,height/2); ctx.lineTo(width,height/2);
  for (let i=0; i<10; i++) {
    const x = i * width / 10;
    ctx.moveTo(x,height/2-2);ctx.lineTo(x,height/2+2);
  }
  ctx.stroke();
  // Use the same time scale before and after a transform. A full audio buffer
  // can contain hundreds of high-frequency cycles, obscuring pitch changes.
  const fundamental = state.sourceTones?.find(t => t.hz > 0)?.hz || hz || 220;
  const sweep = state.sourceRate < 1000 ? .9 : Math.max(.002, Math.min(.035, 3.5 / fundamental));
  function trace(buffer, rate, stroke) {
    if (!buffer?.length) return;
    const data = buffer.subarray(Math.max(0,buffer.length - Math.max(2,Math.round(sweep * rate))));
    ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.beginPath();
    // Retain individual transients when mapping many signal samples to one
    // pixel. The extrema are drawn in their original temporal order.
    for (let x=0; x < Math.ceil(width); x++) {
      const i = Math.floor(x * data.length / width);
      const end = Math.min(data.length, Math.max(i+1, Math.floor((x+1)*data.length/width)));
      let min = i, max = i;
      for (let j=i+1; j<end; j++) {
        if (data[j] < data[min]) min = j;
        if (data[j] > data[max]) max = j;
      }
      const a = height * (.5 - .47 * Math.max(-1, Math.min(1,data[Math.min(min,max)])));
      const b = height * (.5 - .47 * Math.max(-1, Math.min(1,data[Math.max(min,max)])));
      if (!x) ctx.moveTo(x,a); else ctx.lineTo(x,a);
      ctx.lineTo(x,b);
    }
    ctx.stroke();
  }
  // Overlay input in gray so gain, filtering and pitch changes stay visible.
  if (stage === 1 && name) trace(state.sourceWave, state.sourceRate, '#898985');
  trace(wave, before ? state.sourceRate : state.sampleRate, '#f5f5f0');
}
