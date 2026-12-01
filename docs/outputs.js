// Keep output conversion after the transformer. The RMS and FFT must describe
// the signal reaching the output socket, including filtering and mixed tones.
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const follow = (old, next, dt, tau) => next + (old - next) * Math.exp(-dt / tau);
const percent = v => Math.round(v * 100) + '%';

function resetEnvelope() {
  return { fast:0, baseline:0, peak:1e-6, out:0, noise:0, excessPeak:.02, direct:0,
           low:0, lowFloor:0, band:0, onsetEnergy:0, lowEnergy:0, lowMode:0,
           left:0, right:0, side:1, armed:true, switched:-1, angles:[0,0] };
}

function runEnvelope(e, wave, dt, rate, device, gain, alternate, rms) {
  const n = Math.min(wave.length, Math.max(1, Math.round(rate * dt)));
  const step = n ? dt / n : dt;
  const keyboard = device === 'keyboard-brightness';
  const fan = device === 'fan-speed';
  let out = 0;
  for (let i = 0; i < Math.max(1,n); i++) {
    const s = n ? wave[wave.length - n + i] : rms;
    const k = keyboard ? follow(e.low, s, step, 1/(2*Math.PI*6)) : 0;
    const x = Math.abs(s-k);
    e.fast = follow(e.fast, x, step, x > e.fast ? (fan ? .015 : .012) : fan ? .65 : keyboard ? .22 : .26);
    if (fan && !alternate) {
      // The CLI slowly learns the noise floor and holds direct fan changes
      // long enough for a mechanical rotor to respond.
      e.noise = follow(e.noise,e.fast,step,e.fast > e.noise ? 24 : 1.2);
      const excess = Math.max(0, e.fast - Math.max(.00025,e.noise * 1.02));
      e.excessPeak = Math.max(excess, e.excessPeak*Math.exp(-step/2.6));
      const target = clamp(Math.pow(excess / Math.max(.0012,e.excessPeak),.65)*gain*1.6);
      e.direct = follow(e.direct, target, step, target > e.direct ? .05 : .3);
      out = e.out = Math.max(e.direct, e.out * Math.exp(-step/1.2));
      continue;
    }
    e.baseline = follow(e.baseline, e.fast, step, fan ? 1.2 : keyboard ? .8 : .9);
    const onset = Math.max(0,e.fast-e.baseline);
    e.peak += (onset > e.peak ? .08 : .002)*(onset-e.peak);
    out = e.out = Math.max(clamp(gain*onset/Math.max(1e-7,e.peak)),e.out*Math.exp(-(fan ? 2 : 6)*step));
    if (keyboard) {
      // Preserve signed low-frequency motion: a 1 Hz sensor wave lights the
      // keyboard once per cycle, rather than once for each absolute peak.
      e.low = k;
      e.lowFloor = follow(e.lowFloor, s, step, 1/(2*Math.PI*.3));
      e.band = follow(e.band, s-e.lowFloor, step, 1/(2*Math.PI*6));
      e.lowEnergy = follow(e.lowEnergy,Math.abs(e.band),step,1);
      e.onsetEnergy = follow(e.onsetEnergy,onset,step,1);
      e.lowMode = follow(e.lowMode, Number(e.lowEnergy > Math.max(1e-6,e.onsetEnergy*1.2)),step,.06);
      if (e.lowMode >= .5) out = Number(e.band > 0 && rms > 1e-6);
    }
  }
  return out;
}

function fftBands(wave, rate, bins) {
  bins.fill(0);
  const n = 2 ** Math.floor(Math.log2(Math.min(wave.length, 2048)));
  if (n < 8 || !rate) return;
  const real = new Float64Array(n), imag = new Float64Array(n);
  let mean = 0;
  for (let i=0; i<n; i++) mean += wave[wave.length-n+i] / n;
  for (let i=0,j=0; i<n; i++) {
    real[j] = (wave[wave.length-n+i]-mean)*(.5-.5*Math.cos(2*Math.PI*i/n));
    let bit = n >> 1;
    while (bit && (j & bit)) { j ^= bit; bit >>= 1; }
    j ^= bit;
  }
  for (let width=2; width<=n; width*=2) {
    const angle = -2*Math.PI/width, c = Math.cos(angle), s = Math.sin(angle);
    for (let i=0; i<n; i+=width) {
      let wr=1, wi=0;
      for (let k=0; k<width/2; k++) {
        const a=i+k, b=a+width/2;
        const re=wr*real[b]-wi*imag[b], im=wr*imag[b]+wi*real[b];
        real[b]=real[a]-re; imag[b]=imag[a]-im;
        real[a]+=re; imag[a]+=im;
        const next=wr*c-wi*s; wi=wr*s+wi*c; wr=next;
      }
    }
  }
  const lo = Math.max(rate/n, Math.min(20,rate/16)), hi = Math.min(10000,rate/2);
  for (let i=1; i<=n/2; i++) {
    const hz = i*rate/n;
    if (hz < lo || hz > hi) continue;
    const band = clamp(Math.floor(bins.length*Math.log(hz/lo)/Math.log(hi/lo)),0,bins.length-1);
    const amp = 4*Math.hypot(real[i],imag[i])/n;
    bins[band] = Math.max(bins[band],clamp(1+20*Math.log10(Math.max(1e-6,amp))/60));
  }
}

export function createOutputDriver() {
  // Desktop Chromium can expose vibrate() on Macs whose trackpad cannot be
  // actuated from a webpage. Only offer device pulses on touch hardware.
  const canVibrate = navigator.maxTouchPoints > 0 && typeof navigator.vibrate === 'function';
  let enabled = false, vibrating = false, nextPulse = 0, last = null, command = null, device = '';
  let e = resetEnvelope(), gain = 1, threshold = .1, strength = 1, alternate = false, fps = 20;
  let ledColor = 'green', swapped = false, colorPitch = 0;
  let nextSpectrum = 0, nextColumn = 0, column = -1;
  const spectrogram = Array.from({length:120}, () => new Uint8Array(38));
  const history = new Float32Array(96), rightHistory = new Float32Array(96), bands = new Float32Array(38);
  const stop = () => {
    if (enabled || vibrating) navigator.vibrate(0);
    enabled = vibrating = false; nextPulse = 0;
  };
  return {
    hapticsAvailable:canVibrate,
    setHaptics(on) {
      if (!on) { stop(); return false; }
      // The web actuator accepts duration only. Use pulse duty cycle for RMS;
      // the model and carrier trace independently display the actual pitch.
      enabled = canVibrate && !document.hidden && navigator.vibrate(0) === true;
      return enabled;
    },
    stop,
    update(state, patch, now) {
      if (!patch?.output) { stop(); return null; }
      state ??= {};
      if (command !== patch.command || device !== patch.output) {
        if (device === 'trackpad-vibration' && device !== patch.output) stop();
        command = patch.command || ''; device = patch.output;
        const args = command.split('|').at(-1).trim().split(/\s+/);
        const flag = (name,dflt) => {
          const i = args.findIndex(t => t === name || t.startsWith(name+'='));
          if (i<0) return dflt;
          const v = Number(args[i].split('=')[1] ?? args[i+1]);
          return Number.isFinite(v) ? v : dflt;
        };
        swapped = /--pitch(?:=|\s+)(?:brightness|level)\b/.test(args.join(' '));
        colorPitch = 0;
        ledColor = args.includes('amber') ? 'amber' : 'green';
        gain = flag('--gain', device === 'screen-color' ? 2 : ['screen-brightness','keyboard-brightness','fan-speed'].includes(device) ? 1.4 : 1);
        strength = flag('--level',1); threshold = flag('--threshold',.1);
        fps = flag('--fps',20); alternate = args.includes('--alternate'); nextSpectrum=0;
        e = resetEnvelope(); last=null; history.fill(0); rightHistory.fill(0); bands.fill(0);
        column = -1; nextColumn = 0; spectrogram.forEach(line => line.fill(0));
      }
      const dt = clamp(now-(last ?? now-1/60),0,.15); last=now;
      const wave = state.transformedWave ?? state.outputWave ?? [];
      const rate = state.sampleRate || 24000;
      const rms = clamp(state.rms ?? state.level ?? 0);
      let level = rms, hz = state.frequency || 0;
      let readout = percent(rms)+' RMS';
      let color = '';
      if (device === 'screen-color') {
        if (hz > 0) colorPitch = clamp(Math.log2(hz/110)/5);
        const amplitude = clamp(rms*gain);
        const hue = 288*(swapped ? amplitude : colorPitch);
        level = !rms ? 0 : swapped ? colorPitch : amplitude;
        // At full saturation, HSL lightness = HSV brightness / 2.
        color = `hsl(${hue.toFixed(1)} 100% ${(level*50).toFixed(1)}%)`;
        readout = Math.round(hue) + '° · ' + percent(level);
      } else if (device === 'magsafe-led') {
        level = Number(rms * gain >= threshold);
        color = level ? (ledColor === 'green' ? '#85eb39' : '#ffad25') : '#171717';
        readout = level ? ledColor : 'off';
      } else if (device === 'capslock-light') {
        level = Number(rms*gain >= threshold); readout = level ? 'LED on' : 'LED off';
      } else if (device === 'trackpad-vibration') {
        const pitchHz = clamp(hz || 200,100,4000);
        const amplitude = clamp(rms*gain);
        hz = swapped ? 100 * 40**amplitude : pitchHz;
        level = (swapped ? rms > 0 ? Math.log(pitchHz/100)/Math.log(40) : 0 : amplitude) * strength;
        readout = Math.round(hz)+' Hz · '+percent(level);
        if (enabled && !document.hidden && level > .001 && now >= nextPulse) {
          nextPulse = now + .10;
          vibrating = navigator.vibrate(Math.max(1,Math.round(85*level)));
        } else if (vibrating && (level <= .001 || document.hidden)) {
          navigator.vibrate(0); vibrating = false; nextPulse = 0;
        }
      } else if (['keyboard-brightness','screen-brightness','fan-speed'].includes(device)) {
        level = runEnvelope(e,wave,dt,rate,device,gain,alternate,rms);
        if (device==='fan-speed') {
          if (level < .58*.55) e.armed = true;
          if (alternate && e.armed && level >= .58 && now-e.switched >= .18) {
            e.armed=false; e.switched=now; e.side=1-e.side;
          }
          e.left = (!alternate || e.side===0) ? level : .2*level;
          e.right = (!alternate || e.side===1) ? level : .2*level;
          // Integrate speed instead of using time × speed, which would rotate
          // the blades backwards whenever the target drops.
          e.angles[0]=(e.angles[0]+dt*(1+14*e.left))%(2*Math.PI);
          e.angles[1]=(e.angles[1]+dt*(1+14*e.right))%(2*Math.PI);
          readout = 'L '+percent(e.left)+' · R '+percent(e.right);
        } else {
          if (device==='screen-brightness') level=.08+.92*level;
          readout = percent(level)+' brightness';
        }
      } else if ((device==='visualizer' || device==='soundview') && now>=nextSpectrum) {
        fftBands(wave,rate,bands); nextSpectrum=now+1/Math.max(1,fps);
        if (now >= nextColumn) {
          nextColumn=now+1/(device==='soundview' ? 20 : 6);column=(column+1)%spectrogram.length;
          for (let i=0;i<bands.length;i++) spectrogram[column][i]=Math.round(bands[i]*255);
        }
      }
      history.copyWithin(0,1); history[history.length-1]=device==='fan-speed' ? e.left : level;
      rightHistory.copyWithin(0,1); rightHistory[rightHistory.length-1]=e.right;
      return {device,level,color,frequency:hz,left:e.left,right:e.right,angles:e.angles,readout,history,rightHistory,wave,bands,spectrogram,column,rate};
    }
  };
}
