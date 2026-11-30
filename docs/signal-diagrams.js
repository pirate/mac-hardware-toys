// A small set of drafting marks keeps each illustration legible at rack scale.
const ink = '#f1f0ea';
const mid = '#aaa9a3';
const grid = '#6b6b66';
const black = '#101010';
const path = (d, stroke = ink, width = 1.65, fill = 'none', dash = '') =>
  `<path d="${d}" stroke="${stroke}" stroke-width="${width}" fill="${fill}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
const circle = (x, y, r, stroke = ink, width = 1.5, fill = 'none') =>
  `<circle cx="${x}" cy="${y}" r="${r}" stroke="${stroke}" stroke-width="${width}" fill="${fill}"/>`;
const dot = (x, y, r = 2) => circle(x, y, r, 'none', 0, ink);

function oscillator() {
  return [
    path('M7 42H140M36 11V71', grid, .9),
    circle(36,42,24,mid),
    path('M36 42 51 23.3V42', ink, 1.9),
    path('M51 23.3H74', mid, .9, 'none', '2 3'),
    path('M60 42C65 29 70 18 77 18S88 29 95 42 106 66 113 66 125 55 132 42L138 30', ink, 2.25),
    dot(36,42),dot(51,23.3,2.7),
    path('M61 38v8m34-8v8m37-8v8', grid, .9),
  ].join('');
}

function metronome() {
  return [
    path('M46 68 61 11 84 11 100 67 92 72 46 72Z', ink, 1.9, black),
    path('M84 11 92 68H46m54-1-8 1', mid, 1.15),
    path('m55 57 11-40h14l9 40Z',mid,1),
    path('M73 58 73 17',grid,1,'none','2 3'),
    path('M73 58 54 19M73 58 93 22',grid,1,'none','3 3'),
    path('M45 24Q69 0 98 17',mid,1.1),
    path('M46 20 44 25l5-1m45-10 5 3-5 1',mid,1.1),
    path('M73 58 89 15',ink,2.5),
    path('m76 35 6-15 7 3-6 15Z',ink,1.3,mid),
    circle(73,58,3,ink,1.6,black),
    path('M12 57h8l2-12 3 12h9m74 0h6l2-12 3 12h15',mid,1.4),
  ].join('');
}

function piano() {
  const keys = [25, 38, 51, 64, 77, 90, 103, 116];
  return [
    path('M15 50 123 50 134 69 25 69Z',ink,1.5,black),
    path('M25 69v4h109v-4',mid,1),
    ...keys.map(x => path(`M${x} 51l9 17`,mid,1)),
    ...[25,38,64,77,90].map(x => path(`M${x-3} 51h5l6 11h-5z`,ink,1,ink)),
    path('M15 36Q28 17 42 27T65 27T89 18T112 17L128 10',mid,1.1,'none','3 3'),
    path('M15 37h19V30h27v-6h25v-7h25v-6h18',ink,2.25),
    path('M34 36v10m27-14v14m25-21v21m25-27v27',grid,.9,'none','2 3'),
    ...[[34,30],[61,24],[86,17],[111,11]].map(([x,y])=>dot(x,y,1.8)),
  ].join('');
}

function filter() {
  return [
    path('M13 13V65H136',mid,1.25),
    path('M16 48H135M16 32H135M39 60V15M72 60V15M105 60V15',grid,.75,'none','2 3'),
    path('M15 61C28 61 34 57 42 45S54 19 66 18H83C95 18 99 34 106 45S118 60 133 61',ink,2.2),
    path('M47 38V65M100 36V65',mid,1),
    ...[53,60,67,74,81,88,95].map((x,i)=>path(`M${x} 60V${[41,31,26,25,25,30,41][i]}`,mid,1.4)),
    dot(47,37,2.5),dot(100,36,2.5),
  ].join('');
}

function harmonics() {
  return [
    path('M11 60H61m22 0h56', mid, 1.1),
    path('M17 59V28l2 31m9 0V38l2 21m9 0V46l2 13m9 0V50l2 9',ink,1.75),
    path('M89 59V28l2 31m17 0V38l2 21m17 0V46l2 13',ink,1.75),
    path('M16 21v-4h12v4m61 0v-4h19v4',mid,1.25),
    path('M52 39h25m-6-4 6 4-6 4',ink,1.55),
    ...[22,34,45,56,95,102,114,120,134].map(x=>path(`M${x} 62v3`,grid,1)),
  ].join('');
}

function fader() {
  return [
    path('M47 59 62 10h25L73 59Zm0 0v6h26l14-48v-7m-14 49v6',ink,1.5,black),
    path('M57 54 68 16m-8 38 11-38',mid,1),
    path('m53 34 19 0 4-9-20 0Zm0 0 3 4h18l2-13m-3 9 1 4',ink,1.65,black),
    path('m54.5 29.5h19',ink,1),
    path('M83 52h5m-3-8h5m-3-8h5m-3-8h5m-3-8h5',mid,1.25),
    path('M7 47h4q3 0 5-5 3-9 6 0t6 0 6 0 6 0',mid,1.65),
    path('M97 46q3 0 6-12t6 0 6 0 6 0 6 0 6 0h6',ink,1.8),
  ].join('');
}

function heartbeat() {
  return [
    // The wrist overlaps the deck so the contact point reads at icon size.
    path('M12 61 37 45l70 4 28 14-26 8-97-5Z',ink,1.5,black),
    path('m12 61 97 5 26-3m-26 3v5',mid,1.1),
    path('m24 60 16-10 23 1-14 11Zm34 2 7-4 23 1 9 5',grid,1),
    path('m16 28 31 12q4 2 11 0l12-3q4-1 8 2l11 9q3 3 0 5-2 2-6-1l-9-6 7 6q3 3 0 5-2 2-5-1l-10-8 5 6q2 3 0 4-3 2-6-1l-8-7 3 5q1 3-2 4-2 0-4-2l-8-8q-5-1-11-3L13 40',ink,1.85,black),
    path('M18 29l-4 10m9-8-4 10',mid,1.15),
    path('M63 32h13l5-5 6 7 6-22 6 26 5-9 4 3h22',ink,1.65),
    path('M82 58q6 3 11-1m-14 4q10 5 18-1',mid,1),
  ].join('');
}

function summing() {
  return [
    path('M9 19h9q3 0 6-5t6 0 6 0 6 0h5M9 59h10l3-9 4 13 3-7 4 3h14',ink,1.55),
    dot(48,19),dot(48,59),
    path('M48 19h7q5 0 5 5v6q0 5 5 5h5M48 59h7q5 0 5-5v-6q0-5 5-5h5',mid,1.35),
    path('M70 24 99 39 70 54Z',ink,1.75,black),
    path('M75 39h10m-5-5v10',ink,1.35),
    path('M99 39h5q3 0 5-8t5 2 5-4 5 1 5-3 5 1h5',ink,1.75),
    dot(99,39),
  ].join('');
}

function analyzer() {
  return [
    path('M25 55V15q0-4 4-4h83q4 0 4 4v40Zm0 0-11 9q-1 2 2 3h113q3-1 1-3l-14-9',ink,1.8,black),
    path('M30 17h81v33H30z',mid,1.1),
    path('M20 63h104M63 57h18l3 3H60z',mid,1),
    path('M34 43h73M34 32h73',grid,.85,'none','2 3'),
    ...[6,10,14,22,27,17,13,19,15,10,5,8,4,2].map((h,i)=>path(`M${36+i*5.2} 46v-${h}`,ink,2.5)),
    dot(71,13.7,1),
  ].join('');
}

const drawings = {
  sine: oscillator(),
  metronome: metronome(),
  autotune: piano(),
  bandpass: filter(),
  'frequency-shift': harmonics(),
  'volume-shift': fader(),
  heartbeat: heartbeat(),
  mix: summing(),
  visualizer: analyzer(),
  '': path('M21 40h106',ink,1.8) + circle(18,40,3) + circle(130,40,3),
};

export function signalDiagram(name) {
  if (!Object.hasOwn(drawings, name)) return '';
  return `<svg class="signal-diagram" viewBox="0 0 148 80" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">${drawings[name]}</svg>`;
}
