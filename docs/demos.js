// Each control describes a physical input at this module. Only an explicit
// Simulate action creates a model; no demo value enters a live sensor stream.
const clamp = (value, low=0, high=1) => Math.max(low,Math.min(high,value));
const rad = deg => deg*Math.PI/180;
const normalized = (value,min,max) => clamp((value-min)/(max-min));
const lerp = (value,target,dt,seconds) => target+(value-target)*Math.exp(-dt/seconds);
const control = (key,label,min,max,value,unit='',step=1) => ({key,label,min,max,value,unit,step});
const angle = (key,label,value=0) => control(key,label,-180,180,value,'°');
const percent = (key,label,value) => control(key,label,0,100,value,'%');
const models = {
  'lid-angle':[control('angle','Open lid',0,180,105,'°')],
  'lid-magnetic-flux':[control('gap','Magnet gap',0,30,12,'mm')],
  'trackpad-force':[percent('force','Press',34),control('fingers','Fingers',0,5,1)],
  magnetometer:[control('field','Field',0,100,48,'µT'),angle('azimuth','Heading',25),control('elevation','Elevation',-90,90,20,'°')],
  'temp-sensor':[percent('cpu','CPU load',28),percent('storage','Storage load',15)],
  'power-sensor':[percent('cpu','CPU load',25),percent('gpu','GPU load',15)],
  'wifi-signal':[control('rssi','Signal',-95,-35,-62,'dBm'),control('noise','Noise',-105,-65,-94,'dBm')],
  'latency-bandwidth':[control('latency','Round trip',0,100,18,'ms'),control('rx','Receive',0,100,25,'Mbit/s'),control('tx','Send',0,100,4,'Mbit/s')],
  'ambient-light':[control('light','Lamp',0,20000,470,'lx',10),control('hue','Lamp hue',0,359,42,'°')],
  gyroscope:[angle('roll','Roll',10),angle('pitch','Pitch',15),angle('yaw','Yaw',60)],
  accelerometer:[angle('roll','Tilt left/right',5),angle('pitch','Tilt fore/aft',-10)],
  'airpods-accelerometer':[control('sway','Sway',0,1,.3,'g',.01),control('bob','Bob',0,1,.2,'g',.01),control('nod','Nod',0,1,.1,'g',.01)],
  'airpods-gyroscope':['Roll','Pitch','Yaw'].map((label,i)=>control('xyz'[i],label+' rate',-180,180,[20,0,0][i],'°/s')),
  'camera-motion':[percent('position','Move subject',30),control('speed','Walking speed',0,4,1,'steps/s',.1),percent('size','Subject size',35)],
  microphone:[control('pitch','Tuning fork',110,1760,440,'Hz'),control('distance','Distance',2,100,16,'cm')],
};

export function createDemo(name) {
  const controls = models[name];
  if (!controls) return null;
  const value = Object.fromEntries(controls.map(c=>[c.key,c.value]));
  let elapsed=0, impact=-10, chip=35, storage=31, cameraTime=-1, previousX=null, difference=0;
  const pose={elapsed:0,heading:0,thermal:0};
  const followHeat = (temperature,target,dt) => lerp(temperature,target,dt,target>temperature ? 1.7 : 3);
  // Volume can use an entirely different sensor dimension than pitch. Keep
  // both normalized controls alongside the signed sample for raw accelerometry.
  function point(options,args,dt) {
    elapsed+=dt;pose.elapsed=elapsed;
    let levels, defaultPitch, defaultVolume, label, sample, hz, level;
    const single = (v,text) => {levels={value:v};defaultPitch=defaultVolume='value';label=text;};
    const vector = (x,y,z,max,unit) => {
      const magnitude=Math.hypot(x,y,z);
      levels={x:normalized(x,-max,max),y:normalized(y,-max,max),z:normalized(z,-max,max),mag:clamp(magnitude/max)};
      defaultPitch=defaultVolume='mag';
      const digits=unit==='g' ? 2 : 1;
      label=`X ${x.toFixed(digits)} · Y ${y.toFixed(digits)} · Z ${z.toFixed(digits)} ${unit}`;
      sample=clamp(({x,y,z,mag:magnitude})[options.axis ?? 'mag'],-1,1);
    };
    const arg = flag => args.match(new RegExp('--'+flag+'(?:=|\\s+)([^\\s]+)'))?.[1];
    switch (name) {
      case 'lid-angle':
        single(value.angle/180,value.angle+'° open'); break;
      case 'lid-magnetic-flux': {
        const state=value.gap<6 ? 2 : value.gap<17 ? 1 : 0;
        single(state/2,'Field state '+state+' / 2'); break;
      }
      case 'trackpad-force': {
        const force=value.fingers ? 300*value.force/100 : 0;
        levels={force:force/300,fingers:value.fingers/5}; defaultPitch=defaultVolume='force';
        label=Math.round(force)+' force · '+value.fingers+(value.fingers===1?' finger':' fingers'); break;
      }
      case 'magnetometer': {
        const az=rad(value.azimuth), el=rad(value.elevation), horizontal=value.field*Math.cos(el);
        vector(horizontal*Math.cos(az),horizontal*Math.sin(az),value.field*Math.sin(el),100,'µT'); break;
      }
      case 'temp-sensor':
        chip=followHeat(chip,29+.69*value.cpu,dt);
        storage=followHeat(storage,26+.48*value.storage+.08*value.cpu,dt);
        pose.thermal=normalized(Math.max(chip,storage),20,100);
        levels={hottest:normalized(Math.max(chip,storage),20,100),'NAND CH0 temp':normalized(storage,20,100)};
        defaultPitch=defaultVolume='hottest';
        label=`Hottest ${Math.max(chip,storage).toFixed(1)} · NAND ${storage.toFixed(1)} °C`; break;
      case 'power-sensor': {
        const gpu=.25+.29*value.gpu, system=4+.63*value.cpu+gpu;
        levels={system:clamp(system/100),gpu:clamp(gpu/30)};
        defaultPitch=defaultVolume=arg('source') ?? 'system';
        label=`System ${system.toFixed(1)} · GPU ${gpu.toFixed(1)} W`; break;
      }
      case 'wifi-signal':
        levels={rssi:normalized(value.rssi,-95,-35),noise:normalized(value.noise,-105,-65)};
        defaultPitch='rssi';defaultVolume='noise';label=`RSSI ${value.rssi} · noise ${value.noise} dBm`;break;
      case 'latency-bandwidth':
        levels={latency:1-value.latency/100,rx:value.rx/100,tx:value.tx/100,bandwidth:clamp((value.rx+value.tx)/100)};
        defaultPitch='latency';defaultVolume='bandwidth';label=`${value.latency} ms · ↓ ${value.rx} · ↑ ${value.tx} Mbit/s`;break;
      case 'ambient-light': {
        // Form a lamp spectrum in linear RGB, then convert it to CIE XYZ.
        // Setting Y to illuminance keeps illuminance independent of lamp hue.
        const rgb=[0,4,2].map(offset=>{const t=(offset+value.hue/60)%6;return .1+.9*clamp(Math.abs(t-3)-1);});
        const [r,g,b]=rgb, y0=.2126*r+.7152*g+.0722*b, scale=value.light/y0;
        const xyz=[(.4124*r+.3576*g+.1805*b)*scale,value.light,(.0193*r+.1192*g+.9505*b)*scale];
        const total=xyz.reduce((s,v)=>s+v,0),cx=total?xyz[0]/total:0,cy=total?xyz[1]/total:0;
        const lightLevel=n=>clamp(Math.log1p(n)/Math.log1p(20000));
        levels={lux:lightLevel(value.light),x:lightLevel(xyz[0]),y:lightLevel(xyz[1]),z:lightLevel(xyz[2]),
          'chromaticity-x':normalized(cx,.15,.65),'chromaticity-y':normalized(cy,.15,.65)};
        const counts=[1,...rgb].map(k=>Math.round(65535*clamp(k*value.light/20000)));
        counts.forEach((n,i)=>{levels['ch'+i]=Math.log1p(n)/Math.log1p(65535);});
        const channel=arg('channel') ?? 'lux';
        defaultPitch=args.includes('--color-aware') ? 'chromaticity-x' : channel;defaultVolume=channel;
        const raw=[...new Set([options.pitch ?? defaultPitch,options.volume ?? defaultVolume])].filter(k=>/^ch[0-3]$/.test(k));
        const cie=[...new Set([options.pitch ?? defaultPitch,options.volume ?? defaultVolume])].filter(k=>['x','y','z'].includes(k));
        label=[value.light+' lx',...cie.map(k=>k.toUpperCase()+' '+xyz['xyz'.indexOf(k)].toFixed(1)),...raw.map(k=>k+' '+counts[+k[2]]),
          'xy '+cx.toFixed(2)+', '+cy.toFixed(2)].join(' · ');break;
      }
      case 'gyroscope':
        levels=Object.fromEntries(['roll','pitch','yaw'].map(k=>[k,((value[k]+360)%360)/360]));
        defaultPitch=defaultVolume='roll';label=`Roll ${value.roll}° · pitch ${value.pitch}° · yaw ${value.yaw}°`;break;
      case 'accelerometer': {
        const roll=rad(value.roll),pitch=rad(value.pitch),age=elapsed-impact;
        // Gravity remains with a stationary chassis; a tap excites a short,
        // decaying vibration in all axes, including the raw waveform.
        const tap=Math.exp(-age*8)*Math.sin(age*96);
        vector(-Math.sin(pitch)+tap*.5,Math.sin(roll)*Math.cos(pitch)-tap*.35,Math.cos(roll)*Math.cos(pitch)+tap,2,'g');break;
      }
      case 'airpods-accelerometer':
        // Headphone userAcceleration excludes gravity. Periodic head motions
        // have opposing signed acceleration at the ends of each movement.
        vector(value.sway*Math.sin(elapsed*4),value.bob*Math.sin(elapsed*8+.3),value.nod*Math.sin(elapsed*4+.8),1,'g');break;
      case 'airpods-gyroscope':
        pose.heading=(pose.heading+dt*(value.x*.32+value.y*.6+value.z))%360;
        vector(value.x,value.y,value.z,180,'°/s');break;
      case 'camera-motion': {
        const position=value.position/100+.22*Math.sin(elapsed*value.speed*2);
        if (elapsed-cameraTime>=.12) {
          // Difference of two luma frames: pixels uncovered plus pixels newly
          // covered by the moving subject, capped at twice its silhouette.
          difference=previousX===null ? 0 : 2*Math.min(.25*value.size/100,Math.abs(position-previousX))*.6;
          previousX=position;cameraTime=elapsed;
        }
        single(clamp(difference*8),(100*difference).toFixed(2)+'% frame change');sample=difference;break;
      }
      case 'microphone': {
        const gain=.7*Math.exp(-Math.max(0,elapsed-impact)*1.15)/(1+value.distance/20);
        hz=value.pitch;level=gain;
        single(clamp(gain),hz+' Hz · '+(gain>.0001?Math.round(20*Math.log10(gain/Math.SQRT2))+' dBFS':'−∞ dBFS'));break;
      }
    }
    const x=levels[options.pitch ?? defaultPitch] ?? 0, y=levels[options.volume ?? defaultVolume] ?? 0;
    return {id:'demo',kind:'Demo',x,y,sample:sample ?? x,label,hz,level};
  }
  return {controls,value,point,pose,action:name==='accelerometer'?'Tap':name==='microphone'?'Strike':null,
    trigger(){impact=elapsed;}};
}

const icons=new Map();
export async function loadCommandSvg(url) {
  // Only inline elements used by our local diagrams, never an HTML fallback
  // returned for a missing asset. The static <img> is already on the page.
  if (!icons.has(url)) {
    icons.set(url,fetch(url,{mode:'same-origin',redirect:'error'}).then(async response=>{
      if (!response.ok) throw new Error('Icon unavailable');
      const svg=new DOMParser().parseFromString(await response.text(),'image/svg+xml').documentElement;
      if (svg.localName!=='svg' || svg.querySelector('*:not(g,path,rect,ellipse,circle,title)')) throw new Error('Invalid icon');
      for (const node of [svg,...svg.querySelectorAll('*')]) {
        for (const attr of [...node.attributes]) {
          if (/^on|href|url\(/i.test(attr.name) || /url\(/i.test(attr.value)) node.removeAttribute(attr.name);
        }
      }
      return svg;
    }).catch(error=>{icons.delete(url);throw error;}));
  }
  return document.importNode(await icons.get(url),true);
}

// Animate the same parts shown in the standalone command illustrations. The
// original SVG supplies the elements; pointer and key input stay on the rack.
export function mountDemoArt(name, model, face, sliders) {
  const art=face.querySelector('.pb-art'), image=art.querySelector('img');
  const object=document.createElement('span');
  object.setAttribute('aria-hidden','true');object.className='pb-demo-art';
  let parts=null, pointer=null;
  const listeners=new AbortController(), {signal}=listeners;
  loadCommandSvg(image.src).then(svg=>{
    if (signal.aborted || !svg) return;
    parts=Object.fromEntries([...svg.querySelectorAll('[data-part]')].map(node=>[node.dataset.part,node]));
    svg.setAttribute('width','100%');svg.setAttribute('height','100%');object.append(svg);
    object.classList.add('ready');
  }).catch(()=>{ /* The static image remains usable if its copy cannot be loaded. */ });
  art.append(object);
  const set=(key,value)=>{
    const slider=sliders.get(key);
    if (!slider) return;
    slider.value=clamp(value,+slider.min,+slider.max);
    slider.dispatchEvent(new Event('input'));
  };
  const positions={
    'lid-angle':['angle'], 'lid-magnetic-flux':['gap'], magnetometer:['azimuth','elevation'],
    'wifi-signal':['rssi','noise'], 'ambient-light':['hue','light'], gyroscope:['roll','pitch'],
    'airpods-accelerometer':['sway','bob'], 'airpods-gyroscope':['z','x'],
    'latency-bandwidth':['latency','rx'], 'camera-motion':['position'], 'trackpad-force':['force'],
  };
  const hint={
    'lid-angle':'Drag to open the lid', 'lid-magnetic-flux':'Drag the magnet',
    magnetometer:'Drag to turn the field', 'temp-sensor':'Hold to heat · release to cool',
    'power-sensor':'Hold for CPU load', 'wifi-signal':'Drag for signal and noise',
    'latency-bandwidth':'Drag for latency and throughput', 'ambient-light':'Drag to change the lamp',
    gyroscope:'Drag to tilt', accelerometer:'Tap the chassis', 'airpods-accelerometer':'Drag to sway and bob',
    'airpods-gyroscope':'Drag to turn', 'camera-motion':'Drag the subject', microphone:'Tap to strike the fork',
    'trackpad-force':'Drag to press',
  };
  const previousTitle=art.title;
  art.title=hint[name] || '';art.classList.add('interactive');
  const move = event => {
    if (event.pointerId!==pointer) return;
    const box=art.getBoundingClientRect();
    const coords=[clamp((event.clientX-box.left)/box.width),clamp(1-(event.clientY-box.top)/box.height)];
    (positions[name] ?? []).forEach((key,i)=>{
      const slider=sliders.get(key);
      set(key,+slider.min+coords[i]*(+slider.max-(+slider.min)));
    });
  };
  art.addEventListener('pointerdown',event=>{
    if (event.button || pointer!==null) return;
    event.preventDefault();event.stopPropagation();pointer=event.pointerId;
    art.setPointerCapture(pointer);
    if (name==='temp-sensor' || name==='power-sensor') set('cpu',100);
    if (name==='accelerometer' || name==='microphone') model.trigger();
    if (name==='camera-motion') set('speed',0);
    move(event);
  },{signal});
  art.addEventListener('pointermove',move,{signal});
  const release=event=>{
    if (event.pointerId!==pointer) return;
    pointer=null;
    if (name==='temp-sensor' || name==='power-sensor') set('cpu',0);
    if (name==='trackpad-force') set('force',0);
  };
  for (const type of ['pointerup','pointercancel','lostpointercapture']) art.addEventListener(type,release,{signal});
  return {
    hint:hint[name],
    draw(time,state) {paintDemoArt(name,parts,model,time,state);},
    close(){listeners.abort();art.title=previousTitle;art.classList.remove('interactive');object.remove();}
  };
}

export function paintDemoArt(name, parts, model, time, state) {
  const v=model.value;
  if (time) time=model.pose.elapsed;
  if (!parts) return;
  const attr=(key,name,value)=>parts[key]?.setAttribute(name,value);
  const pose=(key,value)=>attr(key,'transform',value);
  const rotate=(a,x,y)=>`rotate(${a.toFixed(2)} ${x} ${y})`;
  const translate=(x,y)=>`translate(${x.toFixed(2)} ${y.toFixed(2)})`;
  switch(name) {
    case 'lid-angle':pose('lid',rotate(106-v.angle,33,59));attr('arc','opacity',.45);break;
    case 'lid-magnetic-flux':
      for(const part of ['magnet','poles']) pose(part,translate(0,5-v.gap*.4));
      attr('field','opacity',1-v.gap/34);break;
    case 'magnetometer':
      for(const part of ['north','south']) pose(part,rotate(v.azimuth-40,62,40)+' '+translate(0,Math.sin(rad(v.elevation))*2));
      break;
    case 'temp-sensor':attr('mercury','d',`M62 ${55-38*model.pose.thermal}V55`);break;
    case 'power-sensor':pose('needle',rotate(-81+83*(4+.63*v.cpu+.25+.29*v.gpu)/100,64,48));break;
    case 'wifi-signal':attr('waves','opacity',.13+normalized(v.rssi,-95,-35)*.87);attr('radio','r',2+normalized(v.noise,-105,-65)*2);break;
    case 'latency-bandwidth':
      for(let i=0;i<5;i++) {pose('packet'+i,translate((time*20/(1+v.latency/30))%9,0));attr('packet'+i,'opacity',i<(v.rx+v.tx)/20?1:.25);} break;
    case 'ambient-light':
      attr('lamp','fill',`hsl(${v.hue} 70% 65%)`);attr('rays','stroke',`hsl(${v.hue} 65% 72%)`);
      attr('rays','opacity',clamp(.1+Math.log1p(v.light)/Math.log1p(20000)));break;
    case 'accelerometer':pose('mass',translate(4*(state.x-.5),3*(state.y-.5)+Math.sin(rad(v.pitch))*3));break;
    case 'gyroscope':pose('outer',rotate(-20+v.roll,64,38));pose('inner',rotate(38+v.pitch,64,38));break;
    case 'airpods-accelerometer': {
      // A fixed pose still communicates all three slider settings when motion
      // is reduced. A running demo follows the modeled head movement.
      const sway=time ? Math.sin(4*time) : .8, bob=time ? Math.sin(8*time) : -.8, nod=time ? Math.sin(4*time+.8) : .8;
      pose('earbud',translate(66+9*v.sway*sway,37+8*v.bob*bob)+' '+rotate(19+12*v.nod*nod,0,0));break;
    }
    case 'airpods-gyroscope':
      pose('earbud',translate(64,36)+' '+rotate(-57+(time?model.pose.heading:32*(v.x*.32+v.y*.6+v.z)/180),0,0));break;
    case 'camera-motion':
      for(const part of ['head','body']) pose(part,translate((v.position/100-.5)*40+9*Math.sin(time*v.speed*2),0));break;
    case 'trackpad-force':
      for(const part of ['finger','nail']) pose(part,translate(0,-6+8*v.force/100));
      pose('glass',translate(0,2*v.force/100));break;
    case 'microphone':attr('waves','opacity',.1+.9*clamp(state.level*6));break;
  }
}
