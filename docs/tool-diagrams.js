// Each diagram pairs the marked location on the laptop with its enlarged mechanism.
// Keep the SVG self-contained so the same artwork can appear in several patch cards.
const ink = '#f5f5f0', muted = '#a2a29d', ground = '#101010';
const path = (d, fill = 'none', stroke = ink, width = 1.6) =>
  `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`;
const circle = (x, y, r, fill = 'none', stroke = ink, width = 1.6) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`;
const solid = d => path(d, ink, 'none');
const fine = d => path(d, 'none', muted, 1);
const repeat = (n, draw) => Array.from({length: n}, (_, i) => draw(i)).join('');

function mac(mark) {
  const keys = 'M19 40.5h25M17 43h25M15 45.5h25';
  const pad = 'M22 48.5h14l-3 5h-14z';
  const leftGrille = 'M12 40l-4 7m6-7-4 7';
  const rightGrille = 'M49 40l-4 7m6-7-4 7';
  return path('M11 12.5q0-1.5 2-1.5h40q2 0 2.3 2l4.2 24H15.2z', ground)
    + path('M14.3 14h38.2l3.4 19.4H17.8z', mark === 'screen' ? ink : ground, muted, 1)
    + path('M30 14h7.6l-.2 2.2H31z', mark === 'notch' ? ink : ground, muted, 0.8)
    + path('M15 37h44.5L48.2 57H3.7L3 55z', ground)
    + path('M3.7 54.8h44.2l11.6-17.5M47.9 55v2', 'none', muted, 1)
    + path(keys, 'none', mark === 'keyboard' ? ink : muted, mark === 'keyboard' ? 2 : 0.85)
    + path(pad, mark === 'pad' ? ink : ground, mark === 'pad' ? ink : muted, 0.85)
    + path(leftGrille + rightGrille, 'none', mark === 'grilles' ? ink : muted, mark === 'grilles' ? 1.4 : 0.72)
    + (mark === 'caps' ? path('M16.7 42h5l-1.1 2.2h-5z', ink, 'none') : '');
}

function bottom(mark) {
  // An open bottom case exposes the board, trackpad carriage and cooling assemblies.
  const chip = mark === 'chip';
  return path('M10 19l42-6 7.8 37.5-43.3 8.8z', ground)
    + fine('M13.5 22l36-5.2 2.1 11.3-35.9 6.1zM20 39l12.5-2.2 2.4 12.7-12.3 2.3zM35.5 36.3l14.1-2.6 2.6 12.4-14.3 3.1z')
    + path('M30.5 22.3l6.4-1.1.9 5.7-6.3 1.2z', chip ? ink : ground, muted, 1)
    + circle(19, 26.3, 4, mark === 'fan' ? ink : ground, muted, 1)
    + circle(45, 22.1, 4, mark === 'fan' ? ink : ground, muted, 1)
    + path('M25 51l18.5-3.6.7 3.4-18.6 3.8z', mark === 'motor' ? ink : ground, muted, 1)
    + fine('M18 35l18-3m4-.8 11.4-2.1');
}

function link(x, y, endY) {
  return path(`M${x} ${y}l8 -7H62l7 -7h5V${endY}h6`, 'none', muted, 1)
    + circle(x, y, 2.3, ground, ink, 1.1) + circle(x, y, 0.8, ink, 'none');
}

const padDiagram = () =>
  path('M85 26l46-8 12 28-48 13z', ground, ink, 2)
  + path('M85 26v4l10 32 48-13v-3M95 59v3', 'none', muted, 1)
  + fine('M93 33l40-7M96 40l40-8M99 46l40-9M100 26l10 26M110 24l10 26M120 22l11 26')
  + path('M96 52l33-8m-5-1.5 5 1.5-3 3M96 52l-5.5-16m-.3 4.8.3-4.8 3.4 3.5', 'none', ink, 1.55)
  + circle(111, 37, 4.3, ground, ink, 1.8) + circle(111, 37, 1.3, ink, 'none')
  + circle(124, 32, 2.8, ink, ground, 1);

const motorDiagram = () =>
  path('M80 29l51-8 12 4-52 9z', ground, ink, 1.8)
  + path('M91 34v3l52-8v-4M80 29v3l11 5', 'none', muted, 1.2)
  + path('M91 45l35-6 8 6-36 6zM98 51v5l36-6v-5M91 45v5l7 6', ground)
  + path('M98 45l22-3 5 3-23 4z', ink, 'none')
  + fine('M94 36v5m35-10v6M91 59l-5-3 5-4m-4 8-5-4 5-5M135 38l4 3-2 5m2-11 4 5-2 7');

const micDiagram = () =>
  path('M82 40h9v15h39V40h10v20H82z', ground, ink, 1.7)
  + path('M85 36h22m7 0h23', 'none', ink, 2.5)
  + path('M91 43q18 9 39 0M93 50h9m4 0h3m4 0h3m4 0h8', 'none', ink, 1.4)
  + fine('M94 59l3-4m32 4 3-4')
  + path('M95 12q16 8 32 0M99 19q13 7 25 0M104 26q7 4 15 0', 'none', ink, 1.55)
  + path('M110.5 31v10m-2.7-3.3 2.7 3.3 2.7-3.3', 'none', muted, 1.45);

const accelerometerDiagram = () =>
  path('M86 23l47-4 3.4 33.5-47 5.2z', ground, ink, 2)
  + path('M89.5 57.5l3.2 3.2 47.3-5.6-3.6-2.6M140 55l-3.4-33-3.6-3', ground, muted, 1.2)
  + repeat(3, i => fine(`M${95+i*12} 22l-.3-4m2.6 40.5.5 4`))
  + path('M103 32l15-1.6 1.6 14.3-15 1.8z', ink, 'none')
  + path('M89 40l3-.4 1.3-4 2 7 2-7.6 2 6.9 1.3-3.8 2.5-.3M120 37l2-.3 1.4-4 2 7 2-7.5 1.8 7 1.4-3.9 3-.3', 'none', ink, 1.4)
  + path('M100 12l20-2m-4-2 4 2-3.5 2.5', 'none', muted, 1.2);

const gyroDiagram = () =>
  path('M87 49l28-8 22 8-28 9zM87 49v4l22 9 28-9v-4', ground, muted, 1.25)
  + '<g transform="rotate(-24 112 33)"><ellipse cx="112" cy="33" rx="22" ry="13" fill="none" stroke="#eee" stroke-width="1.7"/><ellipse cx="112" cy="33" rx="10" ry="18" fill="none" stroke="#aaa" stroke-width="1.3"/></g>'
  + path('M93 46l38-28m-5.5 1.1L131 18l-2.5 4.9M113 54l-3-41m-2 4 2-4 2.4 4', 'none', ink, 1.6)
  + circle(112,33,4.1,ink,ground,1)
  + path('M127 34q4 6-.8 13l-.4-4m.4 4 4-1.8', 'none', muted, 1.4);

const ambientDiagram = () =>
  path('M81 47h59v13H81z', ground, ink, 1.6)
  + path('M85 47h13l3 5h21l4-5h10', 'none', muted, 1)
  + path('M99 44l4-7h17l4 7z', ground)
  + path('M105 41h13', 'none', ink, 1.7)
  + path('M89 21l15 13m-4-.9 4 .9-1.6-4M110 13v18m-2.3-3 2.3 3 2.3-3M133 20l-14 13m4-.7-4 .7 1-4', 'none', ink, 1.65)
  + fine('M85 32l9 4m37-3 8-4M87 56h8m34 0h7');

const hingeDiagram = () =>
  path('M85 54l49-2.5 8 2-2 3-52 3z', ground, ink, 1.8)
  + path('M88 55L80 14l3-1.2 9.3 41z', ground, ink, 2)
  + circle(91,54,4.2,ground,ink,1.8) + circle(91,54,1.4,ink,'none')
  + path('M90 26a29 29 0 0 1 29.5 23m-3.6-2.8 3.6 2.8 1-4.3', 'none', ink, 1.6)
  + fine('M96 17l-1.2 5.5m10-1.7-2.2 4.2m9.5 1.4-3.2 3.7m9.1 4.8-4.5 2.1m8.7 6.8-4.2.9');

const speakerDiagram = () =>
  path('M87 30l7-3 6 1 14-12 4 1v37l-4 1-14-11-6 2-7-3z', ground, ink, 1.8)
  + path('M114 18q-8 14 0 35M89 32l6 1v8l-6-1z', 'none', muted, 1.3)
  + path('M123 29q6 7 0 13M128 23q12 13 0 26M134 17q17 18 0 38', 'none', ink, 1.65)
  + fine('M83 51l11 .8m-7 3 10 .5m-8 3h10');

const keyboardDiagram = () =>
  repeat(3, i => `<g transform="translate(${i*18} ${-i*1.8})">`
     + path('M81 28l11-2.6 5.5 6-12 3.3z', ground, ink, 1.3)
     + path('M81 28v4l4.5 6 12-3.3v-3.3M85.5 35v3', 'none', muted, 1)
     + path('M87 46l2.5-5L92 45M89.5 41l.6 8', 'none', ink, 1.3) + '</g>')
  + path('M81 53l49-5.5 9 3-48 6.8z', ink, 'none')
  + path('M82 59l9 3 48-7', 'none', muted, 1.3);

const capsDiagram = () =>
  path('M87 25l35-7 14 26-39 10z', ground, ink, 2)
  + path('M87 25l-2 9 11 27 40-10V44M97 54l-1 7', 'none', muted, 1.35)
  + path('M102 37l4-7 7 5-3 .7 1 3.8-4.5 1-1.3-3.9z', ink, 'none')
  + path('M107 43l6-1.5', 'none', ink, 1.5)
  + circle(117.5,26.2,2.5,ink,'none')
  + path('M120 18l2-5m1.5 9 6-3m-14.3-1.1-2.5-4.7', 'none', ink, 1.2);

const displayDiagram = () =>
  path('M82 29l34-12 20 18-36 13z', ground, ink, 1.8)
  + path('M87 29l27-9 15 14-28 10z', ink, 'none')
  + path('M82 38l19 16 37-14M82 46l20 15 37-14', 'none', ink, 1.5)
  + path('M89 46l11 9m5 3 25-9', 'none', muted, 1)
  + path('M98 17l-2-6m9 3 .4-6m18 8 4.6-4.8m-.6 11 6.5-2.5', 'none', ink, 1.35);

const fanDiagram = () =>
  path('M85 34q0-17 20-19 11-1 17 3l15-3 2 12-5 1q3 19-14 27-15 6-26-2-9-6-9-19z',ground,ink,1.8)
  + repeat(8, i => `<g transform="rotate(${i*45} 109 35)">` + solid('M113 29q8-2 10-6-7-5-13 4z') + '</g>')
  + circle(109,35,6,ground,ink,1.5) + circle(109,35,2.1,ink,'none')
  + path('M128 23l15-3m-14 7 15-2m-13 6 12-.8', 'none', muted, 1.3);

const fluxDiagram = () =>
  path('M87 52h17V24q0-11 10-11t10 11v28h14V25q0-24-24-24T87 25z',ground)
  + path('M87 44h17m20 0h14',ink,ink,2)
  + fine('M92 56q5 13 12 0m22 0q4 11 10 0M96 56q18 25 35 0');

const magneticAxes = () =>
  path('M88 52l25-12 22 9m-22-9V13M110 18l3-6 3 6m14 27 6 4-6 1m-36-1-6 3 6 1')
  + path('M88 33q19-20 43-11m-40 18q22-19 44-10m-40 18q20-17 41-10','none',muted,1)
  + circle(113,40,3,ink);

const forceDiagram = () =>
  path('M80 43l45-9 15 7-48 12zM80 49l12 10 48-12','none',ink,1.8)
  + path('M98 18q-2-5 2-7t7 3l5 12 4-1q4-1 6 4l2 6-14 3-9-9q-2-3 1-5l4 3z',ground)
  + path('M94 27v11m-3-4 3 4 3-4m33-13v12m-3-4 3 4 3-4','none',muted,1.3)
  + fine('M95 54l2 4m27-11 2 4');

const thermalDiagram = () =>
  path('M97 42V19a5 5 0 0 1 10 0v23a12 12 0 1 1-10 0z',ground)
  + path('M102 49V26','none',ink,3)+circle(102,52,6,ink)
  + fine('M110 21h6m-6 6h3m-3 6h6m-6 6h3')
  + path('M122 57q-5-7 0-15t0-15m9 26q-5-9 0-16t0-13','none',muted,1.4);

const powerDiagram = () =>
  path('M83 26l45-5 2 26-45 5zM130 28l5-.5.7 11-4.7 1',ground)
  + solid('M108 24l-12 16 9-2-4 12 15-19-9 3z')
  + fine('M88 58l12-1 4-8 6 11 3-6 18-2');

const wifiDiagram = () =>
  path('M84 30q25-27 51-4M91 38q19-20 38-3M99 46q11-11 22-2','none',ink,2.1)
  + circle(111,51,3,ink)
  + fine('M82 61h11m4 0h8m4 0h4m5 0h17');

const networkDiagram = () =>
  path('M81 27h14v16H81zM127 27h14v16h-14z',ground)
  + path('M95 30h7q4 0 4-4t5-4h13m-4-3 4 3-4 3M126 40h-7q-4 0-4 5t-5 5H97m4-3-4 3 4 3')
  + fine('M84 31h8m-8 5h8m38-5h8m-8 5h8M84 57v4h53v-4');

const cameraDiagram = () =>
  path('M82 24h23l5-6h11l5 6h12v29H82z',ground)
  + circle(114,38,11,ground)+circle(114,38,6,ground,muted,1)
  + path('M86 48l5-5 4 3 5-6','none',muted,1)
  + fine('M82 59h40m-6-3 6 3-6 3');

const airpods = () =>
  path('M11 21q3-10 13-8l9 5q3 4-2 7l-6 1 3 20q0 5-5 6t-6-5l-2-16q-8-2-4-10zM37 28q-3-10 7-13l8-2q7 2 7 8t-5 9l-6 19q-1 5-6 3t-4-7l5-15z',ground)
  + path('M14 21l6-3m26 2 6-2m-32 22 2 7m19-4-1 5','none',muted,1.4);

const magsafeDiagram = () =>
  path('M80 36l13-4 13 5v11l-13 4-13-4zM106 37l19-5 10 4v10l-29 5z',ground)
  + path('M135 41l8-2m-2 4-6 2','none',ink,2)
  + circle(117,38,2.5,ink)
  + fine('M113 24l2 6m5-9-1 7m9-4-4 5');

const colorDiagram = () =>
  path('M82 18h54v36H82zM100 59h19m-10-5v5',ground)
  + repeat(6,i=>path(`M${86+8*i} 22h8v27h-8z`,`hsl(${i*54} 80% 57%)`,'none'))
  + fine('M86 51h46');
// Target coordinates are in the location view; the leader ends beside the detail.
const diagrams = {
  'trackpad-force':[()=>mac('pad'),28,50,43,forceDiagram],
  'lid-magnetic-flux':[()=>mac(''),57,37,36,fluxDiagram],
  magnetometer:[()=>bottom('chip'),33,25,40,magneticAxes],
  'temp-sensor':[()=>bottom('chip'),33,25,40,thermalDiagram],
  'power-sensor':[()=>bottom(''),24,45,40,powerDiagram],
  'wifi-signal':[()=>mac(''),53,20,35,wifiDiagram],
  'latency-bandwidth':[()=>mac(''),49,48,38,networkDiagram],
  'camera-motion':[()=>mac('notch'),34,15,41,cameraDiagram],
  'airpods-accelerometer':[airpods,24,26,35,accelerometerDiagram],
  'airpods-gyroscope':[airpods,49,22,35,gyroDiagram],
  'magsafe-led':[()=>mac(''),10,49,36,magsafeDiagram],
  'screen-color':[()=>mac('screen'),33,24,32,colorDiagram],
  'trackpad-xy': [() => mac('pad'), 28,50,33, padDiagram],
  'trackpad-vibration': [() => bottom('motor'), 35,51,36, motorDiagram],
  microphone: [() => mac(''), 47,41,32, micDiagram],
  accelerometer: [() => bottom('chip'), 33,25,35, accelerometerDiagram],
  gyroscope: [() => bottom('chip'), 33,25,34, gyroDiagram],
  'ambient-light': [() => mac('notch'), 34,15,40, ambientDiagram],
  'lid-angle': [() => mac(''), 57,37,43, hingeDiagram],
  speaker: [() => mac('grilles'), 49,43,35, speakerDiagram],
  'keyboard-brightness': [() => mac('keyboard'), 29,43,36, keyboardDiagram],
  'capslock-light': [() => mac('caps'), 18,43,38, capsDiagram],
  'screen-brightness': [() => mac('screen'), 33,24,32, displayDiagram],
  'fan-speed': [() => bottom('fan'), 45,22,33, fanDiagram]
};

export function hardwareDiagram(name) {
  if (!Object.hasOwn(diagrams, name)) return '';
  const [location, x, y, endY, detail] = diagrams[name];
  return `<svg class="hardware-diagram" viewBox="0 0 148 74" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"><g stroke-linejoin="round" stroke-linecap="round">${location()}${link(x, y, endY)}${detail()}</g></svg>`;
}
