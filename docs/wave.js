// A projected grid makes the same waveform readable along its length and across its depth.
const views = new WeakMap();
const tau = 2 * Math.PI;
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
const number = (value, fallback) => Number.isFinite(value) ? value : fallback;

function viewport(canvas) {
    let view = views.get(canvas);
    if (!view) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        view = { ctx, width: 0, height: 0, dpr: 0, x: 0.5, y: 0.5, energy: 0, phase: 0, last: null };
        views.set(canvas, view);
    }
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (view.width !== width || view.height !== height || view.dpr !== dpr) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        Object.assign(view, { width, height, dpr });
    }
    return view;
}

function stroke(ctx, points, ink, width = 1) {
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.stroke();
}

// Pose coordinates describe joints relative to the grounded foot. Separate limbs give
// the silhouettes depth; the black edge keeps them legible over intersecting mesh lines.
const poses = [
    { head: [1,-27], neck: [0,-23], hip: [-2,-12], backKnee: [-9,-10], backFoot: [-13,-3],
      knee: [2,-7], elbow: [5,-21], hand: [11,-26], backElbow: [-7,-19], backHand: [-13,-21] },
    { head: [6,-26], neck: [4,-22], hip: [-2,-14], backKnee: [-10,-18], backFoot: [-15,-13],
      knee: [4,-9], elbow: [12,-23], hand: [16,-29], backElbow: [-4,-18], backHand: [-12,-20] },
    { head: [-3,-24], neck: [-3,-20], hip: [1,-11], backKnee: [9,-7], backFoot: [10,-1],
      knee: [-5,-7], elbow: [3,-19], hand: [8,-23], backElbow: [-9,-21], backHand: [-13,-28] }
];

function figure(ctx, origin, scale, index, motion, energy) {
    const p = poses[index % poses.length];
    const swing = Math.sin(motion);
    const jump = index === 1 ? Math.pow((1 + swing) / 2, 2) * (5 + energy * 7) : 0;
    ctx.save();
    ctx.translate(origin[0], origin[1] - jump * scale);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const joint = (point, turn = 0) => [point[0] + swing * turn, point[1] + swing * turn * 0.36];
    const limbs = [
        [joint(p.hip), joint(p.backKnee, 1.5), joint(p.backFoot, 2.8)],
        [joint(p.neck), joint(p.backElbow, 1.5), joint(p.backHand, 3.8)],
        [[0,0], joint(p.knee, 0.75), joint(p.hip)],
        [joint(p.hip), joint(p.neck), joint(p.head)],
        [joint(p.neck), joint(p.elbow, 1.1), joint(p.hand, 3.2)]
    ];
    for (const line of limbs) stroke(ctx, line, '#090909', 3.2);
    for (let i = 0; i < limbs.length; i++) stroke(ctx, limbs[i], i < 2 ? '#b3b3b3' : '#f7f7f7', 1.7);
    ctx.beginPath();
    ctx.arc(...p.head, 2.8, 0, tau);
    ctx.fillStyle = '#090909';
    ctx.fill();
    ctx.lineWidth = 1.45;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.restore();
}

export function drawWave(canvas, state = {}, timeSeconds = 0) {
    const view = viewport(canvas);
    if (!view || !view.width || !view.height) return;
    const { ctx, width: w, height: h, dpr } = view;
    const t = number(timeSeconds, 0);
    const dt = clamp(t - (view.last ?? t), 0, 0.08);
    view.last = t;
    const ease = state.reducedMotion ? 1 : 1 - Math.exp(-12 * dt);
    const level = clamp(number(state.level, 0), 0, 1);
    const touches = Array.isArray(state.points) ? state.points : [];
    view.x += (clamp(number(state.x, 0.5), 0, 1) - view.x) * ease;
    view.y += (clamp(number(state.y, 0.5), 0, 1) - view.y) * ease;
    view.energy += (clamp(level + (state.active ? 0.22 : 0), 0, 1) - view.energy) * ease;
    if (!state.reducedMotion) view.phase += dt * (0.37 + view.energy * 1.15);
    const phase = view.phase;
    const patch = number(state.patch, 0);
    const compact = w < 580;
    const cols = compact ? 36 : Math.min(96, Math.max(55, Math.round(w / 11)));
    const rows = compact ? 9 : 12;
    const depthX = Math.min(w * 0.105, 88);
    const depthY = h * (compact ? 0.105 : 0.16);
    const margin = Math.min(24, w * 0.025);
    const length = w - 2 * margin - depthX;
    const waveCount = (compact ? 1.18 : 1.65) + 0.12 * ((patch % 4 + 4) % 4) + 0.13 * view.x;
    const amplitude = h * (0.16 + 0.035 * view.y + 0.042 * view.energy);
    const frequency = clamp(number(state.frequency, 440), 20, 16000);
    const overtone = 2.1 + 0.23 * Math.log2(frequency / 440);
    // Lock the oscilloscope to a rising zero crossing so a sustained note
    // holds still. Keep a fixed time span so an octave actually doubles the
    // number of crests, while motion data uses its slower sensor time scale.
    const samples = state.played ? state.transformedWave : null;
    const rate = state.sampleRate || 24000;
    const span = samples ? Math.min(samples.length - 2, rate * (rate <= 200 ? 3 : .005)) : 0;
    let start = 0;
    if (samples) {
        const limit = Math.max(0, samples.length - Math.ceil(span) - 2);
        for (let i = limit; i > 0; i--) {
            if (samples[i] <= 0 && samples[i+1] > 0) { start = i; break; }
        }
    }
    const sampleAt = u => {
        const position = start + u * span;
        const i = Math.floor(position);
        return samples[i] + (samples[i+1] - samples[i]) * (position-i);
    };
    const project = (u, z) => {
        const angle = u * waveCount * tau - phase + 0.35 + z * 0.75;
        const twist = Math.sin(u * tau * 0.64 - phase * 0.22 + z * 0.55);
        let elevation = amplitude * (0.84 * Math.sin(angle) + 0.23 * Math.sin(1.85 * angle + twist));
        elevation += amplitude * 0.15 * Math.cos(u * tau * overtone - phase * 1.5 + z * 1.2);
        if (samples) elevation = sampleAt(u) * h * .34;
        // Each contact locally deforms the surface like a finger on an elastic sheet.
        for (const point of touches) {
            const dx = (u - number(point.x, 0.5)) * (compact ? 5 : 7);
            if (!samples && Math.abs(dx) < 2.7) elevation += (number(point.y, 0.5) - 0.22) * h * 0.14 * Math.exp(-dx * dx);
        }
        return [margin + u * length + z * depthX,
            h * (0.66 - 0.09 * u) - elevation - z * depthY + (samples ? 0 : (z - 0.5) * 13 * twist)];
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    // A fixed datum makes the mesh's deformation visible even with a stationary pointer.
    const baseline = h * 0.88;
    ctx.setLineDash([1, 6]);
    stroke(ctx, [[margin, baseline], [w - margin, baseline]], '#454545', 0.85);
    ctx.setLineDash([]);
    for (let n = 0; n <= 4; n++) {
        const mark = margin + (w - 2 * margin) * n / 4;
        stroke(ctx, [[mark, baseline - 3], [mark, baseline + 3]], '#737373', 0.8);
    }

    const front = Array.from({length: cols + 1}, (_, i) => project(i / cols, 0));
    const slab = Math.max(6, Math.min(14, h * 0.05));
    const riders = compact ? [0.22, 0.73] : [0.15, 0.50, 0.80];

    // Render the mesh back-to-front with opaque cells so folded crests hide far grid lines.
    let far = Array.from({length: cols + 1}, (_, i) => project(i / cols, 1));
    stroke(ctx, far, '#ccc', 1.2);
    for (let r = rows - 1; r >= 0; r--) {
        const near = r === 0 ? front : Array.from({length: cols + 1}, (_, i) => project(i / cols, r / rows));
        ctx.beginPath();
        ctx.moveTo(...far[0]);
        for (let i = 1; i <= cols; i++) ctx.lineTo(...far[i]);
        for (let i = cols; i >= 0; i--) ctx.lineTo(...near[i]);
        ctx.closePath();
        ctx.fillStyle = '#070707';
        ctx.fill();
        ctx.beginPath();
        for (let i = 0; i <= cols; i++) {
            ctx.moveTo(...far[i]);
            ctx.lineTo(...near[i]);
        }
        ctx.strokeStyle = r % 3 === 0 ? '#ccc' : '#a0a0a0';
        ctx.lineWidth = compact ? 0.68 : 0.8;
        ctx.stroke();
        stroke(ctx, near, r === 0 ? '#fff' : r % 3 === 0 ? '#fafafa' : '#b4b4b4', r === 0 ? 1.5 : 1);
        far = near;
    }

    const lip = front.map(([x,y]) => [x, y + slab]);
    ctx.beginPath();
    ctx.moveTo(...front[0]);
    for (const p of front) ctx.lineTo(...p);
    for (let i = cols; i >= 0; i--) ctx.lineTo(...lip[i]);
    ctx.closePath();
    ctx.fillStyle = '#080808';
    ctx.fill();
    stroke(ctx, lip, '#9c9c9c', 0.9);
    stroke(ctx, front, '#fff', 1.55);
    ctx.beginPath();
    for (let i = 0; i <= cols; i++) {
        ctx.moveTo(...front[i]);
        ctx.lineTo(...lip[i]);
    }
    ctx.strokeStyle = '#969696';
    ctx.lineWidth = 0.78;
    ctx.stroke();

    for (const touch of touches) {
        const u = clamp(number(touch.x, 0.5), 0, 1);
        const slice = Array.from({length: rows + 1}, (_, i) => project(u, i / rows));
        stroke(ctx, slice, '#fff', 2.1);
        const [x,y] = slice[Math.round(clamp(number(touch.y, 0.5), 0, 1) * rows)];
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, tau);
        ctx.fillStyle = '#090909';
        ctx.fill();
        ctx.lineWidth = 1.7;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
    }

    // Anchor each figure to the moving surface. A stationary screen position would
    // make the feet slide when the phase, patch, or width changes.
    for (let i = 0; i < riders.length; i++) {
        const rider = project(riders[i], 0.5 + i % 2 * 0.22);
        const scale = Math.min(compact ? 1.22 : 1.68, h / (compact ? 155 : 150));
        figure(ctx, rider, scale, i, phase * 1.9 + 2.1 * i, view.energy);
    }
}
