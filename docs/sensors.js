// A posture (folded/continuous) is not a hinge angle. Only advertise sources
// for which the browser can supply a physical reading with meaningful units.
const clamp = (number, min = 0, max = 1) => Math.max(min, Math.min(max, number));
const finite = Number.isFinite;
const has = name => typeof window[name] === 'function';
const cameraWorks = () => Boolean(navigator.mediaDevices?.getUserMedia);

export const hardwareSources = new Set(['microphone', 'accelerometer', 'gyroscope', 'ambient-light',
  'lid-angle', 'lid-magnetic-flux', 'magnetometer', 'trackpad-force', 'temp-sensor', 'power-sensor', 'wifi-signal',
  'latency-bandwidth', 'camera-motion', 'airpods-accelerometer', 'airpods-gyroscope']);

export function sensorAvailable(source, variant = '') {
  if (!window.isSecureContext) return false;
  // Lux and camera luminance are scalar readings. The native sensor supplies
  // its optical CIE XYZ channels; substituting camera RGB would change units.
  const arg = (name, fallback) => variant?.match(new RegExp('--'+name+'(?:=|\\s+)([^\\s]+)'))?.[1] ?? fallback;
  if (source === 'ambient-light') {
    const channel = arg('channel','lux');
    if (arg('pitch',variant?.includes('--color-aware') ? 'chromaticity-x' : channel) !== 'lux' || arg('volume',channel) !== 'lux') return false;
  }
  // Downloads supply HTTP timing and received bytes. OS-wide transmit counters
  // require the native command; inventing upload traffic would change the patch.
  if (source === 'latency-bandwidth') return typeof fetch === 'function' && !['pitch','volume'].some(k => arg(k,'')==='tx');
  if (source === 'magnetometer') return has('Magnetometer');
  if (source === 'camera-motion') return cameraWorks();
  if (source === 'microphone') return Boolean(navigator.mediaDevices?.getUserMedia);
  if (source === 'accelerometer') return ['DeviceMotionEvent', 'Accelerometer', 'LinearAccelerationSensor'].some(has);
  if (source === 'gyroscope') return ['DeviceOrientationEvent', 'Gyroscope', 'DeviceMotionEvent'].some(has);
  if (source === 'ambient-light') return has('AmbientLightSensor') || cameraWorks();
  return false;
}

export function cameraLight(source, preferCamera) {
  return source === 'ambient-light' && (preferCamera || !has('AmbientLightSensor')) && cameraWorks();
}

function acceleration(vector) {
  if (!vector || ![vector.x, vector.y, vector.z].every(finite)) return;
  const { x, y, z } = vector;
  return { kind: 'Acceleration', axes: { x, y, z, mag: Math.hypot(x, y, z) }, unit: 'm/s²' };
}

function orientation(roll, pitch, yaw) {
  if (![roll, pitch, yaw].some(finite)) return;
  return { kind: 'Orientation', axes: { roll, pitch, yaw }, unit: '°' };
}

function angularVelocity(roll, pitch, yaw) {
  if (![roll, pitch, yaw].some(finite)) return;
  return { kind: 'Gyroscope', axes: { roll, pitch, yaw }, unit: '°/s' };
}

export function sensorPoint(reading, {axis,pitch,volume}) {
  const point = {id:'sensor',kind:reading.kind};
  if (reading.kind === 'HTTP') {
    const levels = {latency:1-clamp(reading.latency/100), bandwidth:clamp(reading.mbps/100), rx:clamp(reading.mbps/100)};
    return {...point, x:levels[pitch ?? 'latency'],y:levels[volume ?? 'bandwidth'],sample:levels.latency,
      label:`HTTP ${reading.latency.toFixed(1)} ms · ↓ ${reading.mbps.toFixed(1)} Mbit/s`};
  }
  if (reading.axes) {
    const magnitude = reading.unit === 'µT' || reading.unit === 'm/s²';
    const defaultAxis = axis ?? (magnitude ? 'mag' : 'roll');
    const p = pitch ?? defaultAxis, v = volume ?? defaultAxis;
    if (![reading.axes[p],reading.axes[v]].every(finite)) return null;
    function level(key) {
      const value = reading.axes[key];
      if (magnitude) {
        const max = reading.unit === 'µT' ? 100 : 2*9.80665;
        return key === 'mag' ? clamp(value/max) : clamp(.5+.5*value/max);
      }
      return reading.unit === '°' ? ((value%360+360)%360)/360 : clamp(Math.abs(value)/180);
    }
    const value = reading.axes[p];
    const label = reading.unit === 'µT' ? ['x','y','z'].map(k => k.toUpperCase()+' '+reading.axes[k].toFixed(1)).join(' · ')+' µT' :
      [...new Set([p,v])].map(k => k+' '+reading.axes[k].toFixed(1)+' '+reading.unit).join(' · ');
    return {...point, x:level(p),y:level(v),sample:reading.unit === 'm/s²' ? clamp(value/9.80665,-1,1) : level(p),label};
  }
  if (!finite(reading.value)) return null;
  const level = reading.unit === 'lx' ? clamp(Math.log1p(reading.value)/Math.log1p(20000)) : clamp(reading.value/100);
  return {...point, x:level,y:level,sample:level,label:reading.value.toFixed(reading.kind === 'Camera motion' ? 2 : 0)+' '+reading.unit};
}

function generic(Constructor, read, frequency = 30) {
  return (signal, emit, fail) => {
    const sensor = new Constructor({ frequency });
    sensor.addEventListener('reading', () => emit(read(sensor)), { signal });
    sensor.addEventListener('error', event => fail(event.error), { signal });
    signal.addEventListener('abort', () => sensor.stop(), { once: true });
    sensor.start();
  };
}

function eventSource(name, read) {
  return (signal, emit) => window.addEventListener(name, event => emit(read(event)), { signal });
}

function candidates(source) {
  const result = [];
  if (source === 'magnetometer' && has('Magnetometer')) {
    result.push(generic(window.Magnetometer, ({x,y,z}) => [x,y,z].every(finite) &&
      {kind:'Magnetic field', axes:{x,y,z,mag:Math.hypot(x,y,z)}, unit:'µT'}, 10));
  } else if (source === 'ambient-light' && has('AmbientLightSensor')) {
    result.push(generic(window.AmbientLightSensor, s => finite(s.illuminance) && { kind: 'Light', value: s.illuminance, unit: 'lx' }));
  } else if (source === 'accelerometer') {
    if (has('Accelerometer')) result.push(generic(window.Accelerometer, acceleration));
    if (has('DeviceMotionEvent')) result.push(eventSource('devicemotion', e => acceleration(e.accelerationIncludingGravity) ?? acceleration(e.acceleration)));
    if (has('LinearAccelerationSensor')) result.push(generic(window.LinearAccelerationSensor, acceleration));
  } else if (source === 'gyroscope') {
    // Absolute orientation is in degrees; hardware angular velocity is in
    // radians/second. Keep a rate reading a rate when fused angles are missing.
    if (has('DeviceOrientationEvent')) result.push(eventSource('deviceorientation', e => orientation(e.gamma, e.beta, e.alpha)));
    if (has('Gyroscope')) result.push(generic(window.Gyroscope, s => {
      if (![s.x, s.y, s.z].every(finite)) return;
      const degrees = 180 / Math.PI;
      return angularVelocity(s.y * degrees, s.x * degrees, s.z * degrees);
    }));
    if (has('DeviceMotionEvent')) result.push(eventSource('devicemotion', e =>
      angularVelocity(e.rotationRate?.gamma, e.rotationRate?.beta, e.rotationRate?.alpha)));
  }
  return result;
}

async function cameraReadings(motion, signal, emit, fail) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 160 }, height: { ideal: 120 } }, audio: false });
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  video.srcObject = stream;
  let timer;
  const stop = () => {
    clearInterval(timer); video.pause(); video.srcObject = null;
    stream.getTracks().forEach(t => t.stop());
  };
  // Permission may resolve after navigation or a patch change.
  if (signal.aborted) { stop(); signal.throwIfAborted(); }
  signal.addEventListener('abort', stop, { once: true });
  stream.getVideoTracks()[0]?.addEventListener('ended', () => fail(new Error('Camera stopped.')), { signal });
  await video.play();
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = motion ? 64 : 16;
  canvas.height = motion ? 48 : 16;
  const pixels = canvas.width * canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const deadline = performance.now() + 3500;
    let previous = null, lastFrame = -1;
    const sample = () => {
      if (video.readyState < 2 || video.currentTime === lastFrame) {
        if (performance.now() >= deadline) reject(new Error('No camera frames received.'));
        return;
      }
      try {
        lastFrame = video.currentTime;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let sum = 0;
        const luma = motion ? new Float32Array(pixels) : null;
        for (let j=0; j<pixels; j++) {
          const i = 4*j, gray = .2126*data[i] + .7152*data[i+1] + .0722*data[i+2];
          if (motion) {
            luma[j] = gray;
            if (previous) sum += Math.abs(gray - previous[j]);
          } else sum += gray;
        }
        // Keep one small luminance frame in memory. Skip the first difference:
        // a stationary scene must not emit a burst when the camera opens.
        if (motion && !previous) { previous = luma; return; }
        previous = luma;
        emit({kind:motion ? 'Camera motion' : 'Camera light', unit:'%', value:100*sum/(255*pixels)});
        signal.removeEventListener('abort', abort);
        resolve();
      } catch (error) { reject(error); fail(error); }
    };
    timer = setInterval(sample, 120); sample();
  });
}

const denied = e => ['NotAllowedError', 'SecurityError'].includes(e?.name);
export function sensorErrorMessage(error, source, camera) {
  const name = camera || source === 'camera-motion' ? 'Camera' : source === 'magnetometer' ? 'Magnetometer' : source === 'ambient-light' ? 'Light sensor' : 'Motion sensor';
  if (denied(error)) return name + ' access was denied. Check the site permissions.';
  if (source === 'latency-bandwidth') return 'Connection measurement unavailable.';
  if (error?.name === 'NotReadableError' && (camera || source === 'camera-motion')) return 'Camera is busy or unavailable.';
  if (error?.message === 'Camera stopped.') return error.message;
  return 'No ' + name.toLowerCase() + ' readings available on this device.';
}

export async function connectSensor(source, camera, signal, emit, failed) {
  if (source === 'latency-bandwidth') return networkReadings(signal,emit,failed);
  if (camera || source === 'camera-motion') return cameraReadings(source === 'camera-motion', signal, emit, failed);

  // On iOS this must run on the original click, before yielding to any other
  // async work. A user denial terminates the request across all backends.
  const api = source === 'accelerometer' ? window.DeviceMotionEvent :
              source === 'gyroscope' ? window.DeviceOrientationEvent ?? window.DeviceMotionEvent : null;
  if (typeof api?.requestPermission === 'function' && await api.requestPermission() !== 'granted')
    throw new DOMException('Permission denied', 'NotAllowedError');
  signal.throwIfAborted();

  for (const start of candidates(source)) {
    const session = new AbortController();
    const stop = () => session.abort();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await new Promise((resolve, reject) => {
        let opened = false;
        // Browsers can expose the constructor even on machines without the sensor.
        const timeout = setTimeout(() => reject(new Error('No readings')), 1800);
        session.signal.addEventListener('abort', () => { clearTimeout(timeout); reject(session.signal.reason); }, { once: true });
        start(session.signal, reading => {
          if (!reading || session.signal.aborted) return;
          if (!emit(reading)) return;
          clearTimeout(timeout); opened = true; resolve();
        }, error => { if (opened) failed(error); else reject(error); });
      });
      return;
    } catch (error) {
      stop(); signal.removeEventListener('abort', stop);
      if (signal.aborted || denied(error)) throw error;
    }
  }
  throw new Error('No readings');
}

// Measure a small existing same-origin resource. Validate its font signature
// so a captive portal cannot turn a login page into a bandwidth measurement.
async function networkReadings(signal, emit, failed) {
  async function sample() {
    const url = new URL('./fonts/BarlowCondensed-Bold.ttf', document.baseURI);
    url.searchParams.set('measure', Date.now());
    const start = performance.now();
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch(url, {cache:'no-store', redirect:'error', signal:AbortSignal.any([signal,timeout])});
    const headers = performance.now();
    const length = Number(response.headers.get('content-length'));
    if (!response.ok || length > 262144 || !response.body) throw new Error('Unexpected response');
    const reader = response.body.getReader();
    let bytes = 0, signature = [];
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 262144) { await reader.cancel(); throw new Error('Unexpected response size'); }
      if (signature.length < 4) signature.push(...value.subarray(0,4-signature.length));
    }
    if (signature.join(',') !== '0,1,0,0') throw new Error('Unexpected response format');
    // encodedBodySize counts transmitted bytes after HTTP compression. Content
    // length describes that same payload when resource timing is unavailable.
    const entry = performance.getEntriesByName(url.href).at(-1);
    const wireBytes = entry?.encodedBodySize || length;
    if (!wireBytes) throw new Error('Transfer size unavailable');
    const latency = entry?.requestStart ? entry.responseStart-entry.requestStart : headers-start;
    const duration = entry?.responseEnd > entry?.requestStart ? entry.responseEnd-entry.requestStart : performance.now()-start;
    emit({kind:'HTTP', latency, mbps:wireBytes*8/Math.max(.01,duration)/1000});
  }
  // The first click takes a reading; keep the data fresh only while the patch
  // is connected and visible. Serialize probes, especially on slow connections.
  let timer;
  const poll = async () => {
    try { if (!document.hidden) await sample(); }
    catch (error) { if (!signal.aborted) failed(error); return; }
    if (!signal.aborted) timer = setTimeout(poll,30000);
  };
  signal.addEventListener('abort', () => clearTimeout(timer), {once:true});
  await sample();
  if (!signal.aborted) timer = setTimeout(poll,30000);
}
