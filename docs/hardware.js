import { paintDemoArt } from './demos.js';

export { createOutputDriver } from './outputs.js';

const tau = 2*Math.PI;
const clamp = (v, lo=0, hi=1) => Math.max(lo,Math.min(hi,v));
function context(canvas) {
  const w=canvas.clientWidth, h=canvas.clientHeight;
  if (!w || !h) return null;
  const dpr=Math.min(2,devicePixelRatio||1);
  if (canvas.width!==Math.round(w*dpr) || canvas.height!==Math.round(h*dpr)) {
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
  }
  const c=canvas.getContext('2d');
  if (!c) return null;
  c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,w,h);
  c.lineCap='round'; c.lineJoin='round';
  return {c,w,h};
}
function line(c,points,color='#eee',width=1,fill) {
  if (!points.length) return;
  c.beginPath();c.moveTo(...points[0]);
  for(let i=1;i<points.length;i++) c.lineTo(...points[i]);
  if(fill) {c.closePath();c.fillStyle=fill;c.fill();}
  c.strokeStyle=color;c.lineWidth=width;c.stroke();
}
function series(n, f) {return Array.from({length:n},(_,i)=>f(i/(n-1)));}
function sample(data,u) {return data?.length ? data[Math.round(u*(data.length-1))] : 0;}
function gray(level) {const v=Math.round(255*clamp(level));return `rgb(${v},${v},${v})`;}
function dot(c,point,r,ink,fill) {
  c.beginPath();c.arc(...point,r,0,tau);
  if(fill){c.fillStyle=fill;c.fill();}
  c.strokeStyle=ink;c.lineWidth=1.2;c.stroke();
}

// On the output socket, draw the conversion the device applies. This keeps
// binary gates, smoothed light levels, two fan targets and audio distinct.
export function drawOutputPreview(canvas,name,response,time,reducedMotion=false) {
  if (!response || response.device!==name) return false;
  const viewport=context(canvas);if(!viewport)return false;
  const {c,w,h}=viewport,{level,frequency,history,wave,bands}=response;
  const floor=h*.88, span=h*.73, y=v=>floor-span*v;
  const axis=color=>line(c,[[0,h/2],[w,h/2]],color,.8);
  const graph=(fn,ink='#fff',weight=1.45)=>line(c,series(Math.min(180, Math.max(40,Math.round(w))),u=>[u*w,fn(u)]),ink,weight);
  if(name==='visualizer'){
    const width=w/bands.length;
    for(let i=0;i<bands.length;i++) {
      c.fillStyle=gray(.4+.6*bands[i]); const bar=h*.9*bands[i];
      c.fillRect(i*width,h-1-bar,Math.max(1,width*.74),Math.max(1,bar));
    }
  } else if(name==='trackpad-vibration') {
    axis('#555');
    // A fixed 10 ms oscilloscope sweep makes higher haptic carriers visibly denser.
    graph(u=>h*.5 - h*.44*level*Math.sin(tau*frequency*(u*.010+(reducedMotion?0:time))));
  } else if(name==='speaker') {
    axis('#555'); graph(u=>h*.5-clamp(sample(wave,u),-1,1)*h*.48);
  } else if(name==='screen-color') {
    c.fillStyle=response.color; c.fillRect(0,0,w,h);
  } else if(name==='capslock-light' || name==='magsafe-led') {
    const pts=[[0,y(history[0])]];
    for(let i=1;i<history.length;i++) {
      const x=i/(history.length-1)*w;
      if(history[i]!==history[i-1])pts.push([x,y(history[i-1])]);
      pts.push([x,y(history[i])]);
    }
    line(c,pts,'#fff',1.35);
    dot(c,[w-5,y(level)],2.5,'#fff',response.color || (level?'#fff':'#101010'));
  } else {
    line(c,[[0,floor],[w,floor]],'#454545',.8);
    const fan=name==='fan-speed';
    graph(u=>y(sample(history,u)), '#eee');
    if(fan) {
      c.setLineDash([3,2]);graph(u=>y(sample(response.rightHistory,u)),'#aaa',1);c.setLineDash([]);
    }
  }
  return true;
}

const iconImages = new Map();
const latestScene = new WeakMap();

function icon(name, canvas) {
  if (!iconImages.has(name)) {
    const img = new Image();
    iconImages.set(name, img);
    // A reduced-motion scene can be idle when an SVG finishes loading.
    // Repaint the current route, even if it changed while this image loaded.
    img.onload = () => {
      const scene = latestScene.get(canvas);
      if (scene && canvas.isConnected) drawHardware(canvas, ...scene);
    };
    // Pages embeds the bundled script in the page, so artwork lives alongside
    // the document on both the project URL and the local development server.
    img.src = new URL(`./icons/${name}.svg`, document.baseURI).href;
  }
  return iconImages.get(name);
}

const sourceArt = new WeakMap();
const svgTemplates = new Map();

function clearSourceArt(canvas) {
  sourceArt.get(canvas)?.svg?.remove();
  sourceArt.delete(canvas);
}

function paintLiveSource(name, parts, state) {
  const reading = state.sensorData;
  const axes = reading?.axes || {};
  const set = (part,key,value) => parts[part]?.setAttribute(key,value);
  const rotate = (part,angle,x,y) => set(part,'transform',`rotate(${angle} ${x} ${y})`);
  if (name === 'microphone') {
    set('waves','opacity',.12+.88*clamp(6*state.sourceRms));
  } else if (name === 'magnetometer') {
    // The projected field vector sets the compass heading. A purely vertical
    // field has no horizontal direction, so fade both ends of the needle.
    const horizontal = Math.hypot(axes.x,axes.y);
    if (!Number.isFinite(horizontal)) return;
    const bearing = Math.atan2(axes.y,axes.x)*180/Math.PI;
    for (const part of ['north','south']) {
      rotate(part,bearing-40,62,40);
      set(part,'opacity',clamp(horizontal/Math.max(.01,axes.mag)));
    }
  } else if (name === 'ambient-light' && Number.isFinite(reading?.value)) {
    const light=reading.unit === 'lx' ? Math.log1p(Math.max(0,reading.value))/Math.log1p(20000) : reading.value/100;
    set('rays','opacity',.1+.9*clamp(light));
  } else if (name === 'accelerometer') {
    const dx=clamp((axes.x || 0)/9.80665,-1,1)*5, dy=clamp((axes.y || 0)/9.80665,-1,1)*5;
    set('mass','transform',`translate(${dx} ${dy})`);
  } else if (name === 'gyroscope' && reading?.unit === '°') {
    rotate('outer',-20+(axes.roll || 0),64,38);
    rotate('inner',38+(axes.pitch || 0),64,38);
  } else if (name === 'gyroscope' && reading?.unit === '°/s') {
    // This API supplies angular velocity. Ring intensity shows how quickly
    // each axis is turning without inventing an absolute attitude.
    set('outer','opacity',.3+.7*clamp(Math.abs(axes.roll || 0)/180));
    set('inner','opacity',.3+.7*clamp(Math.abs(axes.pitch || 0)/180));
  } else if (name === 'camera-motion' && Number.isFinite(reading?.value)) {
    for (const part of ['body','head']) set(part,'opacity',.3+.7*clamp(reading.value/12.5));
  } else if (name === 'latency-bandwidth' && Number.isFinite(reading?.mbps)) {
    // Packet density follows the measured receive rate; spacing reflects RTT.
    for (let i=0;i<5;i++) {
      set('packet'+i,'opacity',.15+.85*clamp(reading.mbps/20-i));
      set('packet'+i,'transform',`translate(${(i-2)*clamp(reading.latency/100)*2} 0)`);
    }
  }
}

function drawSourceArt(canvas, name, state, time, img, x, y, width, height) {
  const mode = state.demoEnabled ? 'demo' : (state.sensorEnabled || state.micEnabled) ? 'live' : '';
  if (!mode) { clearSourceArt(canvas); return; }
  let layer = sourceArt.get(canvas);
  if (!layer || layer.name !== name || layer.mode !== mode) {
    clearSourceArt(canvas);
    layer = {name,mode};
    sourceArt.set(canvas,layer);
    // Each hero owns a separate SVG tree. The source card may be scrolled
    // offscreen while the pinned instrument continues reading the same model.
    if (!svgTemplates.has(name)) {
      svgTemplates.set(name,fetch(img.src).then(async response => {
        if (!response.ok) return null;
        const svg=new DOMParser().parseFromString(await response.text(),'image/svg+xml').documentElement;
        return svg.hasAttribute('viewBox') ? svg : null;
      }).catch(() => null));
    }
    svgTemplates.get(name).then(template => {
      if (!template || sourceArt.get(canvas)!==layer || !canvas.isConnected) return;
      const svg=document.importNode(template,true);
      layer.svg=svg;
      layer.parts=Object.fromEntries([...svg.querySelectorAll('[data-part]')].map(el => [el.dataset.part,el]));
      svg.setAttribute('class','hardware-source');
      svg.setAttribute('aria-hidden','true');
      svg.style.cssText='position:absolute;pointer-events:none';
      canvas.after(svg);
      const scene=latestScene.get(canvas);
      if (scene) drawHardware(canvas,...scene);
    });
  }
  if (!layer.svg) return;
  const left=canvas.offsetLeft+x-width/2, top=canvas.offsetTop+y-height/2;
  const bounds=[left,top,width,height].join('/');
  if (layer.bounds !== bounds) {
    Object.assign(layer.svg.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
    layer.bounds=bounds;
  }
  if (mode === 'demo' && state.demoModel) paintDemoArt(name,layer.parts,state.demoModel,time,state);
  else if (mode === 'live') paintLiveSource(name,layer.parts,state);
}

function paintInstrument(c,img,x,y,width,height,name,response,time,reduced) {
  c.save();
  const level = clamp(response?.level || 0);
  const shake = response && name === 'trackpad-vibration' && !reduced ? Math.sin(time*47)*level*2 : 0;
  c.translate(x-width/2+shake,y-height/2);
  c.scale(width/img.naturalWidth,height/img.naturalHeight);
  c.drawImage(img,0,0);
  // Draw directly in the SVG's viewBox so the moving element stays registered
  // to the key, rotor, cone or display at every scale and device pixel ratio.
  if (response) {
    if (name === 'fan-speed' && !reduced) {
      c.beginPath(); c.arc(59,40,27,0,tau); c.clip();
      c.translate(59,40); c.rotate(response.angles?.[0] || 0);
      c.drawImage(img,-59,-40);
    } else if (name === 'capslock-light') {
      dot(c,[76,23],3,level?'#111':'#444',level?'#fff':'#161616');
    } else if (name === 'magsafe-led') {
      c.beginPath(); c.ellipse(65,33,4.6,1.9,-.30,0,tau);
      c.fillStyle=response.color || '#171717'; c.fill();
    } else if (name === 'screen-color') {
      c.fillStyle=response.color || '#101010'; c.fillRect(29,20,71,32);
    } else if (name === 'screen-brightness') {
      c.fillStyle=gray(.05+.93*level); c.fillRect(24,16,79,40);
      dot(c,[64,36],7,level>.55?'#151515':'#aaa');
    } else if (name === 'keyboard-brightness') {
      for (let k=0;k<3;k++) {
        const x=24*k,y=-4*k;
        line(c,[[29+x,28+y],[36+x,27+y]],gray(.28+.72*level),1.8+level);
      }
    } else if (name === 'visualizer' && response.bands?.length) {
      c.fillStyle='#101010'; c.fillRect(31,18,79,31);
      c.fillStyle='#f5f5f0';
      for(let i=0;i<16;i++) {
        const height=Math.max(1,27*sample(response.bands,i/15));
        c.fillRect(33+i*4.8,47-height,2.8,height);
      }
    } else if (name === 'speaker' && !reduced) {
      const excursion=1+.18*clamp(sample(response.wave,.5),-1,1);
      c.beginPath(); c.ellipse(60,49,8.2*excursion,9.5*excursion,.19,0,tau);
      c.strokeStyle='#f5f5f0'; c.stroke();
    }
  }
  c.restore();
}

function drawInstruments(canvas, viewport, state, patch, time) {
  const {c,w,h} = viewport, compact = h < 110;
  const response = state.outputResponse || {};
  const imageWidth = w * .39, maxHeight = h * (compact ? .54 : .60);
  const mid = h * .48, left = w * .216, right = w * .784;
  const loudest = state.sourceTones?.reduce((prev, tone) => !prev || tone.level > prev.level ? tone : prev, null);
  const inputReading = state.sensorReading || (state.sourceRms > .0001 && loudest?.hz
    ? Math.round(loudest.hz) + ' Hz' : state.micEnabled ? Math.round(100 * state.sourceRms) + '% RMS' : '');
  const outputReading = response.readout || '';
  c.save();
  for (const [name, x, output] of [[patch.source,left,false],[patch.output,right,true]]) {
    const img = icon(name, canvas);
    if (!img.complete || !img.naturalWidth) continue;
    const scale = Math.min(imageWidth / img.naturalWidth, maxHeight / img.naturalHeight);
    const width = scale * img.naturalWidth, height = scale * img.naturalHeight;
    paintInstrument(c,img,x,mid,width,height,name,output ? response : null,time,state.reducedMotion);
    if (!output) drawSourceArt(canvas,name,state,time,img,x,mid,width,height);
  }

  // The wire carries the post-transform samples; limiting the sweep to 15 ms
  // leaves individual oscillations legible inside the narrow patch cable.
  const x1 = left + imageWidth*.48, x2 = right - imageWidth*.48;
  const wave = state.transformedWave, peak = compact ? 5 : 11;
  const count = Math.min(wave?.length || 0, Math.round(.015 * (state.sampleRate || 48000)));
  line(c, [[x1,mid],[x2,mid]], '#73736e', .8);
  if (count > 1) {
    line(c,series(90, u => {
      const v = wave[wave.length-count+Math.round(u*(count-1))];
      return [x1+u*(x2-x1), mid-peak*clamp(v,-1,1)*Math.sin(Math.PI*u)];
    }), '#f5f5ef', 1.3);
  }
  dot(c,[x1,mid],2,'#ddd','#080808');
  line(c,[[x2-4,mid-3],[x2,mid],[x2-4,mid+3]],'#ddd',1.2);

  const labelSize = compact ? 10 : 12;
  c.font = `${labelSize}px ui-monospace, monospace`;
  c.fillStyle = '#f3f3ee';
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.fillText(patch.source,left,compact ? 9 : h*.13,w*.41);
  c.fillText(patch.output,right,compact ? 9 : h*.13,w*.41);
  c.font = `${compact ? 9 : 10}px ui-monospace, monospace`;
  c.fillStyle = '#bebeb8';
  const readY = compact ? h-8 : h*.87;
  if (inputReading) c.fillText(inputReading,left,readY,w*.42);
  if (outputReading) {
    c.fillText(outputReading,right,readY,w*.41);
    if (response.color) {
      const span = Math.min(w*.41,c.measureText(outputReading).width);
      dot(c,[right-span/2-6,readY],2.5,'#aaa',response.color);
    }
  }
  c.restore();
}

// Project every component through the same axes so contours and contacts stay
// on the laptop as the sensor moves its lid or the motor shakes its chassis.
export function drawHardware(canvas,state,patch,time) {
  const viewport=context(canvas); if(!viewport)return;
  latestScene.set(canvas, [state,patch,time]);
  const layer=sourceArt.get(canvas);
  if (layer && layer.name !== patch.source) clearSourceArt(canvas);
  // Touches need a surface on which to land. Other inputs are legible as
  // their own instruments, including external sensors away from the laptop.
  if (patch.source !== 'trackpad-xy' && (patch.source !== 'trackpad-force' || state.demoEnabled)) {
    drawInstruments(canvas, viewport, state, patch, time);
    return;
  }
  clearSourceArt(canvas);
  const {c,w,h}=viewport, effect=patch.output;
  const r=state.outputResponse ?? {};
  const level=clamp(r.level??state.level??0), wave=r.wave??state.transformedWave??[];
  const reduced=state.reducedMotion;
  const phase=reduced?0:time;
  // Leave room for the sensor and output labels above and below the laptop
  // even when the waveform shares its width or the mobile layout is stacked.
  const wide = w/h > 2.6;
  const size=Math.min(w*.29,(h-(wide?10:28))*.465),cx=wide?w*.29:w/2,cy=(wide?6:14)+(h-(wide?10:28))*.77;
  const motor=effect==='trackpad-vibration',speaker=effect==='speaker',fan=effect==='fan-speed';
  // Slow the drawn motion enough to read. Actual carrier cycles appear on the pad.
  const vibrato=motor && !reduced ? level*Math.sin(phase*(15+4*Math.log2((r.frequency||200)/100))) : 0;
  const p=(a,b,z=0)=>[cx+size*(a+.67*b)+2*vibrato,cy+size*(.13*a-.49*b-z)];
  const stroke=(pts,ink,weight,fill)=>line(c,pts,ink,weight,fill);
  function rect(a,b,width,depth,fill,color='#999'){
    stroke([p(a,b),p(a+width,b),p(a+width,b+depth),p(a,b+depth),p(a,b)],color,.8,fill);
  }
  const lid=1.02;
  const screen=(a,b)=>p(a,.62+b*.24,b*lid);
  const brightness=effect==='screen-brightness' ? level : .055;
  stroke([screen(-1,0),screen(-1,1),screen(1,1),screen(1,0)],'#ddd',1.6,'#121212');
  stroke([screen(-.94,.055),screen(-.94,.945),screen(.94,.945),screen(.94,.055)],'#aaa',.8,effect==='screen-color'?r.color:gray(brightness));
  const pen=brightness>.54?'#101010':'#eee';
  // The screen displays the waveform actually routed to this output.
  stroke([screen(-.84,.5),screen(.84,.5)],brightness>.54?'#777':'#444',.7);
  if(effect==='visualizer'&&r.bands?.length) {
    for(let i=0;i<r.bands.length;i++){
      const u=i/r.bands.length, x=-.85+1.7*u, y=.13+.72*r.bands[i];
      stroke([screen(x,.13),screen(x,y)],pen,Math.max(1,size*.025));
    }
  } else {
    stroke(series(140,u=>screen(-.85+1.7*u,.5+.36*clamp(sample(wave,u),-1,1))),pen,1.6);
  }
  rect(-1,-.65,2,1.27,'#101010','#eee');
  stroke([p(-1,-.65),p(-1,-.65,-.035),p(1,-.65,-.035),p(1,.62,-.035),p(1,.62)],'#aaa',1);
  for(let row=0;row<5;row++)for(let k=0;k<14;k++){
    const cap=effect==='capslock-light' && row===2 && k===0;
    const light=effect==='keyboard-brightness';
    const fill=light?gray(.09+level*.82):cap&&level?'#a5a5a5':'#232323';
    const a=-.83+k*.117,b=.45-row*.103;
    rect(a,b,.095,.076,fill,light?gray(.35+level*.60):'#868686');
    if(cap){
      const led=p(a+.028,b+.045);dot(c,led,Math.max(2.2,size*.02),level?'#fff':'#aaa',level?'#fff':'#151515');
      if(level) dot(c,led,Math.max(4,size*.065),'#fff');
    }
  }
  if(effect==='magsafe-led') {
    const port = p(-1,.33), plug = p(-1.20,.33);
    stroke([port,plug], '#eee', Math.max(3,size*.08));
    stroke([plug,p(-1.42,.33),p(-1.54,.16)], '#aaa', 1.5);
    dot(c,plug,Math.max(2,size*.028),'#888',r.color);
  }
  for(const side of [-1,1]){
    for(let row=0;row<8;row++)stroke([p(side*.875,.005+row*.062),p(side*.958,.005+row*.062)],speaker?gray(.42+.58*level):'#686868',.9);
  }
  rect(-.37,-.55,.74,.42,motor?gray(.06+.33*level):'#191919','#bdbdbb');
  if(motor) {
    const hz=r.frequency||200;
    stroke(series(140,u=>p(-.34+.68*u,-.34+.14*level*Math.sin(tau*hz*(u*.007+(reduced?0:phase))))),'#fff',1.5);
    for(let n=1;n<=3;n++){
      const arc=series(15,u=>p(-.23+.46*u,-.58-.028*n*Math.sin(Math.PI*u)));
      if(level>.003)stroke(arc,gray(.3+.7*level),1.2);
    }
  }
  if(fan) {
    // X-ray the back of the base: the two blowers sit under the keys by the exhaust.
    for(const [i,a] of [-.52,.52].entries()){
      const speed=(i?r.right:r.left)??0, angle=reduced?0:r.angles?.[i]??0;
      const ring=radius=>series(45,u=>p(a+radius*Math.cos(tau*u),.31+radius*Math.sin(tau*u),.025));
      stroke(ring(.30),'#aaa',1.5,'#080808');
      for(let b=0;b<9;b++){
        stroke(series(10,u=>{const theta=angle+tau*b/9+.7*u, rad=.045+.18*u;
          return p(a+rad*Math.cos(theta),.31+rad*Math.sin(theta),.029);
        }),gray(.53+.47*speed),Math.max(1,size*.017));
      }
      stroke(ring(.05),'#ccc',1,'#ddd');
      for(let j=0;j<4;j++)stroke([p(a-.12+j*.07,.60),p(a-.12+j*.07,.64+.1*speed)],gray(.4+.6*speed),1.2);
    }
  }
  if(patch.source==='trackpad-xy')for(const touch of state.points??[]){
    dot(c,p(-.37+.74*touch.x,-.55+.42*touch.y),3,'#fff','#fff');
  }
  if(speaker && level>.001) {
    for(const side of [-1,1])for(let n=0;n<3;n++){
      const u=(n/3+(phase*.65)%1)%1,pt=p(side*.92,.23);
      c.beginPath();c.ellipse(...pt,size*(.09+.36*u),size*(.12+.32*u),0,side>0?-.84:Math.PI-.84,side>0?.84:Math.PI+.84);
      c.strokeStyle=gray(.22+Math.sqrt(level)*(1-u)*.78);c.lineWidth=1.25;c.stroke();
    }
  }
  const sourceAnchors={
    'trackpad-xy':p(0,-.35),microphone:p(-.89,.38),'lid-angle':p(.8,.62),
    'ambient-light':screen(0,.94),accelerometer:p(-.36,.37),gyroscope:p(-.36,.37)
  };
  const anchors={'trackpad-vibration':p(0,-.35),'fan-speed':p(.52,.31),speaker:p(.92,.22),
    'keyboard-brightness':p(.05,.2),'capslock-light':p(-.802,.289)};
  const src=sourceAnchors[patch.source] ?? p(0,-.35),dst=anchors[effect]??screen(.68,.58);
  if (patch.source === 'trackpad-force' && state.sensorEnabled && state.sourceRms > .0001) {
    // The pressure footprint responds to the actual strength of the contact.
    const radius = 3 + Math.min(1,state.sourceRms)*size*.21;
    c.beginPath(); c.ellipse(...src,radius,radius*.48,-.2,0,tau);
    c.strokeStyle='#eee'; c.lineWidth=1.25; c.stroke();
  }
  for(const pt of [src,dst])if(pt)dot(c,pt,4,'#fff');
  c.font='11px ui-monospace, monospace';
  if(src) {
    c.textAlign='left'; c.fillStyle='#ddd'; c.fillText(patch.source,10,12);
    const elbow=10+c.measureText(patch.source).width;
    stroke([[10,16],[elbow,16],src],'#777',.8);
  }
  if (patch.source === 'trackpad-force' && state.sensorReading) {
    c.fillStyle='#bbb'; c.fillText(state.sensorReading,10,29);
  }
  const label=r.readout ? effect+' · '+r.readout : effect;
  c.textAlign='right'; c.fillStyle='#ddd'; c.fillText(label,w-10,h-5);
  if (wide) {
    // The short mobile canvas has room for a transducer close-up beside the
    // laptop, leaving the actual pad and moving fingers visible together.
    const img = icon(effect,canvas), center = w*.76;
    if (img.complete && img.naturalWidth) {
      const scale=Math.min(w*.30/img.naturalWidth,h*.58/img.naturalHeight);
      const iw=img.naturalWidth*scale, ih=img.naturalHeight*scale;
      paintInstrument(c,img,center,h*.44,iw,ih,effect,r,time,reduced);
      const end=[center-iw*.50,h*.44];
      stroke([dst,[end[0]-10,dst[1]],end],'#90908b',.9);
      dot(c,end,2,'#ddd','#080808');
    }
  } else {
    const elbow=Math.max(5,w-10-c.measureText(label).width);
    stroke([[w-10,h-19],[elbow,h-19],dst],'#777',.8);
  }
}

const waterfallImages = new WeakMap();
function waterfall(canvas, response) {
  const cols=response.spectrogram, rows=response.bands.length;
  let image=waterfallImages.get(canvas);
  if(!image) {
    const bitmap=document.createElement('canvas');
    bitmap.width=cols.length; bitmap.height=rows;
    const ctx=bitmap.getContext('2d');
    image={bitmap,ctx,pixels:ctx.createImageData(cols.length,rows),column:-2};
    waterfallImages.set(canvas,image);
  }
  // The CLI scrolls six columns per second. Reuse the same bitmap between
  // column updates while the waveform/spectrum can redraw at their own rate.
  if(image.column!==response.column) {
    const data=image.pixels.data;
    for(let x=0; x<cols.length; x++) {
      const values=cols[(x+1+response.column+cols.length)%cols.length];
      for(let band=0;band<rows;band++) {
        const i=4*((rows-1-band)*cols.length+x), value=values[band];
        data[i]=data[i+1]=data[i+2]=value;data[i+3]=255;
      }
    }
    image.ctx.putImageData(image.pixels,0,0);image.column=response.column;
  }
  return image.bitmap;
}

export function drawVisualizer(canvas,state,patch,time) {
  const v=context(canvas);if(!v)return;
  const r=state.outputResponse;
  if(!r?.bands)return;
  const {c,w,h}=v, small=w<620, margin=small?12:28, gap=small?14:32;
  const labelH=small?18:22, meterH=13;
  const plotW=w-2*margin, top=8+labelH, mid=h*(small?.45:.40);
  const bottomTop=mid+labelH+4, bottom=h-17;
  const half=(plotW-gap)/2;
  const font=small?10:12;
  c.save();
  c.font=font+'px ui-monospace, monospace';c.textBaseline='alphabetic';c.textAlign='left';
  function label(text,x,y,color='#d9d9d9') {c.fillStyle=color;c.fillText(text,x,y);}
  function guides(x,y,width,height) {
    c.lineWidth=.7;c.strokeStyle='#363636';c.beginPath();
    for(let i=0;i<=4;i++) {const yy=y+height*i/4;c.moveTo(x,yy);c.lineTo(x+width,yy);}
    for(let i=0;i<=6;i++) {const xx=x+width*i/6;c.moveTo(xx,y);c.lineTo(xx,y+height);}
    c.stroke();
  }
  label('Waveform',margin,top-7);
  c.textAlign='right';
  const duration=r.wave.length*1000/r.rate;
  label(duration>=1000?(duration/1000).toFixed(1)+' s':Math.round(duration)+' ms',w-margin,top-7,'#aaa');
  c.textAlign='left'; guides(margin,top,plotW,mid-top);
  const center=(top+mid)/2;
  line(c,[[margin,center],[w-margin,center]],'#595959',.8);
  line(c,series(Math.max(80,Math.min(1400,r.wave.length)),u=>
    [margin+u*plotW,center-clamp(sample(r.wave,u),-1,1)*(mid-top)*.46]),'#fafafa',1.4);
  const fftX=margin, specX=margin+half+gap;
  label('FFT',fftX,bottomTop-6);label('Spectrogram',specX,bottomTop-6);
  const ph=Math.max(8,bottom-bottomTop-meterH);
  guides(fftX,bottomTop,half,ph);
  const bw=half/r.bands.length;
  for(let i=0;i<r.bands.length;i++) {
    const power=r.bands[i], bar=Math.max(1,ph*power);
    c.fillStyle=gray(.55+.45*power); c.fillRect(fftX+bw*i,bottomTop+ph-bar,Math.max(1,bw*.75),bar);
  }
  c.imageSmoothingEnabled=false;
  if(r.spectrogram) c.drawImage(waterfall(canvas,r),specX,bottomTop,half,ph);
  c.strokeStyle='#414141';c.lineWidth=.7;c.strokeRect(specX,bottomTop,half,ph);
  const n=2**Math.floor(Math.log2(Math.max(8,Math.min(2048,r.wave.length||1024))));
  const lo=Math.max(r.rate/n,Math.min(20,r.rate/16)), hi=Math.min(10000,r.rate/2);
  const unit=hz=>hz>=1000?+(hz/1000).toFixed(1)+' kHz':Math.round(hz)+' Hz';
  c.font=(small?9:10)+'px ui-monospace, monospace';
  label(unit(lo),fftX,bottom,'#aaa');label('−20 s',specX,bottom,'#aaa');
  c.textAlign='right';label(unit(hi),fftX+half,bottom,'#aaa');label('Now',specX+half,bottom,'#aaa');
  c.restore();
}
