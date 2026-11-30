import { hardwareDiagram } from './tool-diagrams.js';
import { signalDiagram } from './signal-diagrams.js';

// Options hold complete CLI argument lists so the diagram and copied command agree.
const stages = [
  {
    label: 'Source',
    tools: {
      'trackpad-xy': ['', '--low-hz 110 --high-hz 880', '--low-hz 220 --high-hz 1760'],
      microphone: ['', '--rate 24000', '--rate 48000'],
      accelerometer: ['', '--axis x', '--axis y', '--axis z'],
      'ambient-light': ['', '--low-hz 100 --high-hz 800'],
      gyroscope: ['', '--axis roll', '--axis pitch', '--axis yaw'],
      'lid-angle': ['', '--low-hz 110 --high-hz 880'],
      sine: ['440', '110', '220', '880'],
      metronome: ['120', '60', '90', '150'],
    },
  },
  {
    label: 'Transformer',
    tools: {
      autotune: ['--scale pentatonic', '--scale major', '--scale minor', '--scale chromatic'],
      bandpass: ['1 40', '100 1000', '400 4000'],
      'frequency-shift': ['2', '0.5', '1.5'],
      'volume-shift': ['0.5', '1.5', '2'],
      metronome: ['', '--min-bpm 60 --max-bpm 160'],
      heartbeat: ['', '--interval 1'],
      mix: ['- <(metronome 120)', '- <(sine 220)', '- <(sine 440)'],
      '': [''],
    },
  },
  {
    label: 'Output',
    tools: {
      speaker: ['', '--device-rate 48000'],
      visualizer: ['', '--fps 30', '--fps 60'],
      'trackpad-vibration': ['', '--level 0.5'],
      'keyboard-brightness': ['', '--gain 2'],
      'screen-brightness': ['', '--gain 2'],
      'capslock-light': ['', '--threshold 0.2'],
      'fan-speed': ['', '--alternate'],
    },
  },
];

const presets = [
  ['Trackpad instrument', 'trackpad-xy', 'autotune', 'speaker'],
  ['Keyboard heartbeat', 'accelerometer', 'heartbeat', 'keyboard-brightness'],
  ['Microphone octave', 'microphone', 'frequency-shift', 'speaker'],
  ['Trackpad + metronome', 'trackpad-xy', 'mix', 'visualizer'],
  ['Haptic oscillator', 'sine', '', 'trackpad-vibration'],
  ['Caps Lock pulse', 'metronome', '', 'capslock-light'],
];
const signals = {
  'trackpad-xy': 'Position → tones', microphone: 'Air pressure', accelerometer: 'Acceleration',
  'ambient-light': 'Light → pitch', gyroscope: 'Rotation → pitch', 'lid-angle': 'Angle → pitch',
  sine: 'Periodic tone', metronome: 'Beat pulses', autotune: 'Pitch → scale', bandpass: 'Passband',
  'frequency-shift': 'Pitch ratio', 'volume-shift': 'Amplitude × gain', heartbeat: 'Motion · BPM',
  mix: 'Two signals → one', speaker: 'Pressure wave', visualizer: 'Frequency spectrum',
  'trackpad-vibration': 'Haptic bursts', 'keyboard-brightness': 'Light envelope',
  'screen-brightness': 'Light envelope', 'capslock-light': 'LED on / off', 'fan-speed': 'Fan speed',
  '': 'Signal through',
};
const custom = 'Custom patch';
const option = (value, label) => new Option(label, value);

export function initPatch(container, onChange) {
  container.classList.add('pb');
  container.innerHTML = `
    <div class="pb-presets"><label>Preset <select aria-label="Patch preset"></select></label></div>

    <div class="pb-command"><span class="pb-prompt" aria-hidden="true">$</span><code></code>
      <button type="button" class="pb-copy" aria-label="Copy command"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 7h10v10H7zM3 13V3h10"/></svg><span>Copy</span></button>
    </div><span class="pb-sr" role="status"></span>
    <div class="pb-rack" id="tools">
      <svg class="pb-wires" aria-hidden="true"><path/><path/></svg>
    </div>`;
  const presetSelect = container.querySelector('.pb-presets select');
  presets.forEach(([title], i) => presetSelect.add(option(i, title)));
  const customOption = option(-1, custom);
  customOption.disabled = true;
  presetSelect.add(customOption);
  const rack = container.querySelector('.pb-rack');
  const columns = stages.map(({label, tools}, stage) => {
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
        <input type="radio" class="pb-radio" name="stage-${stage}" id="${id}">
        <label class="pb-face" for="${id}">
          <span class="pb-name">${name || 'Bypass'}</span>
          <span class="pb-art" aria-hidden="true">${hardwareDiagram(name) || signalDiagram(name)}</span>
          <canvas class="pb-screen" aria-hidden="true"></canvas>
          <small aria-hidden="true">${signals[name]}</small></label>
        <select class="pb-param" aria-label="${label} ${name || 'bypass'} arguments"></select>
        ${stage > 0 ? '<i class="pb-jack pb-in" aria-hidden="true"></i>' : ''}
        ${stage < 2 ? '<i class="pb-jack pb-out" aria-hidden="true"></i>' : ''}`;
      card.dataset.tool = name;
      column.append(card);
      const radio = card.querySelector('input');
      const canvas = card.querySelector('canvas');
      const args = card.querySelector('select');
      for (const value of choices) args.add(option(value, value || (name ? 'Default' : 'Direct')));
      args.disabled = choices.length === 1;
      return {name, card, radio, args, canvas, ctx:canvas.getContext('2d')};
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
    const paths = rack.querySelectorAll('.pb-wires path');
    // Keep each cable in the gutter, even when its two sockets are rows apart.
    paths.forEach((path, i) => {
      const from = route[i].card.querySelector('.pb-out').getBoundingClientRect();
      const to = route[i+1].card.querySelector('.pb-in').getBoundingClientRect();
      const x = from.left + from.width/2 - bounds.left, y = from.top + from.height/2 - bounds.top;
      const endX = to.left + to.width/2 - bounds.left, endY = to.top + to.height/2 - bounds.top;
      const mid = (x + endX)/2;
      path.setAttribute('d', `M${x},${y} C${mid},${y} ${mid},${endY} ${endX},${endY}`);
    });
  }
  const code = container.querySelector('code');
  const copy = container.querySelector('.pb-copy');
  const status = container.querySelector('[role=status]');
  let index = 0;
  let copyTimer;
  function emit() {
    const route = selected();
    const [source, transform, output] = route.map(widget => widget.name);
    const command = route.filter(widget => widget.name)
      .map(({name, args}) => [name, args.value].filter(Boolean).join(' ')).join(' | ');
    code.textContent = command;
    copy.querySelector('span').textContent = 'Copy';
    connect();
    onChange?.({index, command, source, transform, output});
  }
  function loadPreset(n) {
    index = n;
    columns.forEach((column, i) => {
      const widget = column.find(item => item.name === presets[n][i + 1]);
      widget.radio.checked = true;
      widget.args.selectedIndex = 0;
    });
    presetSelect.value = String(n);
    emit();
  }
  presetSelect.addEventListener('change', () => loadPreset(Number(presetSelect.value)));
  for (const {radio, args} of widgets) {
    function activate() {
      radio.checked = true;
      presetSelect.value = '-1';
      emit();
    }
    radio.addEventListener('change', activate);
    args.addEventListener('change', activate);
  }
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

  function sizeCanvases() {
    for (const panel of widgets) {
      const {canvas} = panel;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      panel.width = canvas.clientWidth;
      panel.height = canvas.clientHeight;
      canvas.width = Math.round(panel.width * scale);
      canvas.height = Math.round(panel.height * scale);
      panel.ctx?.setTransform(scale, 0, 0, scale, 0, 0);
      drawModule(panel, {}, 0);
    }
    connect();
  }
  const resize = new ResizeObserver(sizeCanvases);
  resize.observe(rack);
  for (const {card} of widgets) resize.observe(card);
  loadPreset(0);
  sizeCanvases();
  // Park inactive modules on their first frame. Only the routed modules need
  // continuous animation, regardless of how many widgets the rack contains.
  let previousRoute = [];
  const update = (state = {}, time = 0) => {
    const route = selected();
    for (const widget of previousRoute) {
      if (!route.includes(widget)) drawModule(widget, {}, 0);
    }
    for (const widget of route) drawModule(widget, state, time);
    previousRoute = route;
  };
  update({}, 0);
  return update;
}

function drawModule(panel, state, time) {
  const {ctx, name, args, width, height} = panel;
  if (!ctx || !width || !height) return;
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
      case 'capslock-light':trace(u=>envelope(u)>.54 ? .75 : -.75);break;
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
