// A posture (folded/continuous) is not a hinge angle. Only advertise sources
// for which the browser can supply a physical reading with meaningful units.
const clamp = (number, min = 0, max = 1) => Math.max(min, Math.min(max, number));
const finite = Number.isFinite;
const has = name => typeof window[name] === 'function';
const cameraWorks = () => Boolean(navigator.mediaDevices?.getUserMedia);

export function sensorAvailable(source) {
  if (!window.isSecureContext) return false;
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

export function sensorPoint(reading, axis) {
  let value, sample, level;
  if (reading.unit === 'm/s²') {
    value = reading.axes[axis ?? 'mag'];
    sample = clamp(value / 9.80665, -1, 1);
    level = Math.abs(sample);
  } else if (reading.axes) {
    value = reading.axes[axis ?? 'roll'];
    if (!finite(value)) return null;
    sample = clamp(value / 180, -1, 1);
    level = reading.unit === '°' ? ((value % 360 + 360) % 360) / 360 : Math.abs(sample);
  } else {
    value = reading.value;
    // Map decades of measured illuminance into a usable control range. Camera
    // luminance is exposure-dependent, so its display stays in relative percent.
    level = reading.unit === 'lx' ? clamp(Math.log1p(value) / Math.log1p(10000)) : clamp(value / 100);
    sample = level;
  }
  if (!finite(value)) return null;
  const digits = reading.unit === 'm/s²' ? 2 : 0;
  return { id: 'sensor', kind: reading.kind, x: level, y: level, sample,
           label: value.toFixed(digits) + (reading.unit.startsWith('°') ? '' : ' ') + reading.unit };
}

function generic(Constructor, read) {
  return (signal, emit, fail) => {
    const sensor = new Constructor({ frequency: 30 });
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
  if (source === 'ambient-light' && has('AmbientLightSensor')) {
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

async function cameraBrightness(signal, emit, fail) {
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
  canvas.width = canvas.height = 16;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const deadline = performance.now() + 3500;
    const sample = () => {
      if (video.readyState < 2) {
        if (performance.now() >= deadline) reject(new Error('No camera frames received.'));
        return;
      }
      try {
        ctx.drawImage(video, 0, 0, 16, 16);
        const { data } = ctx.getImageData(0, 0, 16, 16);
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        emit({ kind: 'Camera light', unit: '%', value: 100 * sum / (255 * 256) });
        signal.removeEventListener('abort', abort);
        resolve();
      } catch (error) { reject(error); fail(error); }
    };
    timer = setInterval(sample, 120); sample();
  });
}

const denied = e => ['NotAllowedError', 'SecurityError'].includes(e?.name);
export function sensorErrorMessage(error, source, camera) {
  const name = camera ? 'Camera' : source === 'ambient-light' ? 'Light sensor' : 'Motion sensor';
  if (denied(error)) return name + ' access was denied. Check the site permissions.';
  if (error?.name === 'NotReadableError' && camera) return 'Camera is busy or unavailable.';
  if (error?.message === 'Camera stopped.') return error.message;
  return 'No ' + name.toLowerCase() + ' readings available on this device.';
}

export async function connectSensor(source, camera, signal, emit, failed) {
  if (camera) return cameraBrightness(signal, emit, failed);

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
