// Project the keys, lid and touch contacts through the same three axes so they
// stay attached to the laptop while the lid opens and the chassis vibrates.
export function drawHardware(canvas, state, patch, time) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
    canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr);
  }
  const c = canvas.getContext('2d');
  c.setTransform(dpr,0,0,dpr,0,0); c.clearRect(0,0,w,h);
  const size = Math.min(w*.325,h*.465), cx = w/2, cy = h*.77;
  const {level, x, y} = state;
  const effect = patch.output;
  const shake = effect === 'trackpad-vibration' ? 3*level*Math.sin(40*time) : 0;
  const p = (a,b,z=0) => [cx+shake+size*(a+.67*b),cy+size*(.13*a-.49*b-z)];
  function line(points, color='#efefed', width=1, fill) {
    c.beginPath(); c.moveTo(...points[0]); points.slice(1).forEach(pt=>c.lineTo(...pt));
    if(fill){c.closePath();c.fillStyle=fill;c.fill()}
    c.strokeStyle=color;c.lineWidth=width;c.stroke();
  }
  function rect(a,b,width,depth,fill,color='#999') {
    line([p(a,b),p(a+width,b),p(a+width,b+depth),p(a,b+depth),p(a,b)],color,.8,fill);
  }
  const lid = patch.source === 'lid-angle' ? .28+.81*y : 1.02;
  const screen = (a,b) => p(a,.62+b*.24,b*lid);
  const bright = Math.round((effect==='screen-brightness'? .1+.8*level:.08)*255);
  line([screen(-1,0),screen(-1,1),screen(1,1),screen(1,0),screen(-1,0)],'#ddd',1.6,'#121212');
  line([screen(-.94,.055),screen(-.94,.945),screen(.94,.945),screen(.94,.055),screen(-.94,.055)],'#aaa',.8,`rgb(${bright},${bright},${bright})`);
  const pen=bright>130?'#111':'#ddd';
  if(effect==='fan-speed'){
    for(let fan of [-.48,.48])for(let blade=0;blade<7;blade++){
      const phi=blade*2*Math.PI/7+time*(1+level*9);
      const points=Array.from({length:16},(_,i)=>{const r=i/16*.31;return screen(fan+r*Math.cos(phi+r*4),.5+r*Math.sin(phi+r*4))});
      line(points,pen,2);
    }
  } else {
    for(let n=0;n<5;n++){
      line(Array.from({length:95},(_,i)=>{const u=i/94;return screen(-.87+1.74*u,.5+.055*(n-2)+Math.sin(u*(11+x*14)-time*2+n*.42)*(.08+level*.14)*Math.sin(Math.PI*u))}),pen,n===2?1.6:.7);
    }
  }
  rect(-1,-.65,2,1.27,'#101010','#eee');
  line([p(-1,-.65),p(-1,-.65,-.035),p(1,-.65,-.035),p(1,.62,-.035),p(1,.62)],'#aaa',1);
  for(let r=0;r<5;r++)for(let k=0;k<14;k++){
    const cap=effect==='capslock-light' && r===2 && k===0;
    const ink=cap && level>.05?'#fff':effect==='keyboard-brightness'?`hsl(0 0% ${18+level*76}%)`:'#292929';
    rect(-.87+k*.125,.45-r*.103,.105,.079,ink,'#999');
  }
  rect(-.36,-.53,.72,.41,'#151515','#bdbdbb');
  for(const point of state.points){
    const [px,py]=p(-.36+.72*point.x,-.53+.41*point.y);
    c.beginPath();c.arc(px,py,3,0,Math.PI*2);c.fillStyle='#fff';c.fill();
  }
  if(effect==='speaker'||effect==='trackpad-vibration'){
    for(let side of [-1,1])for(let ring=0;ring<3;ring++){
      const [px,py]=p(side*(1.08+ring*.08),0);
      c.beginPath();c.ellipse(px,py,size*(.12+level*.06),size*(.16+ring*.04),0,side>0?-.85:Math.PI-.85,side>0?.85:Math.PI+.85);
      c.strokeStyle=`rgba(245,245,245,${.22+level*.5})`;c.stroke();
    }
  }
  // Pin the leader to the relevant physical part even when the lid moves.
  const sourceAnchors = {
    'trackpad-xy': p(0,-.35), microphone: p(-.89,.38), 'lid-angle': p(.8,.62),
    'ambient-light': screen(0,.94), accelerometer: p(-.36,.37), gyroscope: p(-.36,.37),
  };
  const outputAnchors = {
    'trackpad-vibration': p(0,-.35), 'fan-speed': p(.62,.37),
    speaker: p(.93,.22), 'keyboard-brightness': p(.05,.2), 'capslock-light': p(-.83,.24),
  };
  const sourceAnchor = sourceAnchors[patch.source];
  const outputAnchor = outputAnchors[effect] ?? screen(.68,.58);
  for (const point of [sourceAnchor, outputAnchor]) {
    if (!point) continue;
    c.beginPath(); c.arc(...point,4+level*2,0,Math.PI*2);
    c.strokeStyle='#fff'; c.lineWidth=1.4; c.stroke();
  }
  if(w>620){
    const label=(name,side,pt)=>{
      const tx=side<0?36:w-36,levelY=side<0?h*.38:h*.62;
      c.font='13px ui-monospace, monospace';c.textAlign=side<0?'left':'right';c.fillStyle='#ddd';c.fillText(name,tx,levelY-8);
      line([[tx,levelY],[cx+side*size*1.65,levelY],pt],'#777',.8);
      c.beginPath();c.arc(...pt,2.2,0,Math.PI*2);c.fill();
    };
    if (sourceAnchor) label(patch.source,-1,sourceAnchor);
    label(patch.output,1,outputAnchor);
  }
}
