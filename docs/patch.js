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
const custom = 'Custom patch';
const option = (value, label) => new Option(label, value);
const limit = (v, def = 0.5) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def;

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
        <label class="pb-face" for="${id}"><span>${name || 'Bypass'}</span>
          <canvas class="pb-screen" aria-hidden="true"></canvas></label>
        <select class="pb-param" aria-label="${label} ${name || 'bypass'} arguments"></select>
        ${stage > 0 ? '<i class="pb-jack pb-in" aria-hidden="true"></i>' : ''}
        ${stage < 2 ? '<i class="pb-jack pb-out" aria-hidden="true"></i>' : ''}`;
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
  new ResizeObserver(sizeCanvases).observe(rack);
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

function drawModule({ctx: c, canvas, width: w, height: h, name: kind, args}, state, time) {
  if (!c || !w || !h || !canvas.width) return;
  const x = limit(state.x), y = limit(state.y), level = limit(state.level, .22);
  const t = state.reducedMotion ? 0 : time;

  c.clearRect(0, 0, w, h);
  // Draw in a fixed-height workspace; scale horizontal position to the panel.
  c.save();
  c.scale(w / 240, h / 78);
  c.lineWidth = 1;
  function line(points, color = '#e8e8e8', width = 1) {
    c.strokeStyle = color; c.lineWidth = width; c.beginPath();
    points.forEach(([a,b], i) => i ? c.lineTo(a,b) : c.moveTo(a,b));
    c.stroke();
  }
  function ring(cx, cy, rx, ry, color = '#ededed', weight = 1, start = 0, end = Math.PI * 2) {
    c.strokeStyle = color; c.lineWidth = weight; c.beginPath(); c.ellipse(cx,cy,rx,ry,0,start,end); c.stroke();
  }
  function dot(cx, cy, r = 2) {
    c.fillStyle = '#fff'; c.beginPath(); c.arc(cx,cy,r,0,Math.PI*2); c.fill();
  }
  // Scope traces share the same frequency and envelope as the interactive wave.
  function scope(a, b, base, amplitude, fn) {
    const points = [];
    for (let j = 0; j <= 96; j++) points.push([a + (b-a)*j/96, base + amplitude*fn(j/96)]);
    line(points);
  }
  function knobs() {
    for (let i=0; i<2; i++) {
      const cx = 183 + i*34, cy = 37;
      for (let j=0; j<11; j++) {
        const theta = 2.30 + j*.486;
        line([[cx+12*Math.cos(theta), cy+12*Math.sin(theta)], [cx+15*Math.cos(theta), cy+15*Math.sin(theta)]], '#888');
      }
      ring(cx,cy,9,9);
      const theta = 2.3 + (i ? level : x)*4.86;
      line([[cx,cy],[cx+7*Math.cos(theta),cy+7*Math.sin(theta)]], '#fff', 1.6);
    }
  }
  const phase = t*2.1;
  const freq = Math.min(8,Math.max(1,Math.log2(Math.max(1, state.frequency || 220)/55)+2));
  if (kind === 'trackpad-xy') {
    const px = 22 + x*125, py = 60-y*44;
    c.strokeStyle='#aaa'; c.strokeRect(12,8,145,62);
    for(let i=1; i<8; i++) line([[12+i*18,9],[12+i*18,69]], '#333');
    for(let i=1; i<4; i++) line([[13,8+i*15],[156,8+i*15]], '#333');
    line([[px,9],[px,69]], '#8a8a8a'); line([[13,py],[156,py]], '#8a8a8a');
    ring(px,py,7,7); dot(px,py);
    for(const pt of state.points || []) ring(22+limit(pt.x)*125,60-limit(pt.y)*44,4,4);
    knobs();
  } else if (kind === 'speaker' || kind === 'trackpad-vibration') {
    const cy=40;
    if(kind==='speaker'){
      line([[39,31],[53,31],[71,15],[71,64],[53,49],[39,49],[39,31]], '#f2f2f2',1.7);
      line([[48,31],[48,49]],'#777');
    } else {
      line([[19,48],[44,27],[74,34],[50,54],[19,48]], '#ededed',1.6);
      line([[19,52],[50,58],[73,39]], '#777');
    }
    for(let i=0;i<5;i++) {
      const radius=16+i*10+2*Math.sin(phase);
      ring(70,cy,radius,radius*.85, i%2 ? '#888' : '#eee',1.1,-.93,.93);
    }
    for(let i=0;i<12;i++){
      const bh=5+i*2.4; c.fillStyle=i<4+level*8?'#e4e4e4':'#444';
      c.fillRect(147+i*6,55-bh,3,bh);
    }
  } else if(kind==='autotune' || kind==='frequency-shift' || kind==='bandpass' || kind==='volume-shift' || kind==='mix'){
    c.strokeStyle='#777'; c.strokeRect(9,9,145,60);
    for(let i=1;i<8;i++) line([[9+i*18,10],[9+i*18,69]],'#333');
    for(let i=1;i<4;i++) line([[9,9+i*15],[154,9+i*15]],'#333');
    const amp=9+10*level;
    const wave = u=>Math.sin(phase+u*freq*2.3)*.7+Math.sin(phase*.7+u*freq*4.8)*.3;
    if(kind==='autotune') {
      const steps = args.value.includes('chromatic') ? 7 : args.value.includes('pentatonic') ? 3 : 5;
      const points=[]; let last;
      for(let i=0;i<=72;i++){
        const u=i/72, a=19+102*u, value=39+amp*Math.round(wave(u)*steps)/steps;
        if(i) points.push([a,last]);
        points.push([a,value]); last=value;
      }
      line(points,'#f5f5f5',1.55); dot(121,last,2.3);
    } else if(kind==='bandpass'){
      scope(14,149,55,34,u=>-Math.exp(-Math.pow((u-.53)*4,4)));
    } else {
      scope(14,149,39,amp,wave);
      if(kind==='mix') scope(14,149,42,5,u=>Math.sin(u*42-phase));
    }
    knobs();
  } else if(kind==='fan-speed'){
    const spin=phase*(.7+level),cx=78,cy=39;
    for(let i=0;i<7;i++){
      c.save(); c.translate(cx,cy); c.rotate(spin+i*Math.PI*2/7);
      c.beginPath(); c.moveTo(5,1); c.bezierCurveTo(15,-18,29,-15,29,-6); c.bezierCurveTo(24,6,16,7,5,3); c.strokeStyle='#ddd'; c.stroke(); c.restore();
    }
    ring(cx,cy,32,32,'#555'); ring(cx,cy,5,5); knobs();
  } else if(kind==='keyboard-brightness' || kind==='capslock-light' || kind==='screen-brightness'){
    if(kind==='screen-brightness'){
      c.strokeStyle='#ddd'; c.strokeRect(29,13,108,46); line([[68,65],[99,65]]);
      for(let i=0;i<11;i++) line([[36+i*9,53],[36+i*9,20]],i/11<level?'#ddd':'#333',3);
    } else {
      for(let row=0;row<3;row++) for(let col=0;col<8;col++){
        c.fillStyle=(kind==='capslock-light' ? row===1&&col===0 : (row+col)%4<level*4)?'#eee':'#242424';
        c.fillRect(10+15*col+row*3,16+row*14,12,10);
        c.strokeStyle='#777'; c.strokeRect(10+15*col+row*3,16+row*14,12,10);
      }
    }
    knobs();
  } else if(kind==='gyroscope' || kind==='lid-angle') {
    if(kind==='gyroscope'){
      for(let i=0;i<3;i++){
        c.save(); c.translate(83,39); c.rotate(i*Math.PI/3+phase*.25);
        ring(0,0,37,8+4*x,'#ddd'); c.restore();
      }
    } else {
      const angle=.45+y*1.8;
      line([[38,59],[88,63],[133,48],[85,45],[38,59]],'#ddd');
      line([[38,58],[38-35*Math.cos(angle),58-35*Math.sin(angle)],[85-35*Math.cos(angle),45-35*Math.sin(angle)],[85,45]],'#ddd');
    }
    knobs();
  } else {
    for(let i=0;i<11;i++) line([[8+i*21,16],[8+i*21,62]],'#282828');
    line([[8,40],[230,40]],'#505050');
    const envelope=u=>Math.sin(Math.PI*u)**.5;
    scope(8,231,40,19+10*level,u=>{
      if(kind==='') return 0;
      const pulse=(u*4+t*.9)%1;
      if(kind==='heartbeat') return -Math.exp(-((pulse-.5)**2)*1000)+.46*Math.exp(-((pulse-.58)**2)*700);
      if(kind==='metronome') return pulse<.065 ? -.9 : 0;
      if(kind==='ambient-light') return -.4+.45*Math.sin(u*3+phase);
      return envelope(u)*(Math.sin(u*freq*4.8+phase)*.74+((kind==='sine')?0:.26*Math.sin(u*102-phase)));
    });
  }
  c.restore();
}
