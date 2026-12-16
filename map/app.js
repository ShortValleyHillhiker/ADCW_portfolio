/* State, interface and files. Maths is in core.js, drawing in view.js.
 *
 * A world is never changed in place: every edit makes a new object that shares
 * the arrays it did not touch. Undo is then just a list of old worlds, and
 * comparing arrays by identity tells which step of the pipeline must rerun.
 */
{
  const C = PlateCore(), D = C.D, $ = id => document.getElementById(id), esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const canvas = $('gl'), over = $('over'), view = PlateView(C, canvas, over), STORE = 'plate-lab-2';

  const MOTION = ['Pulls apart', 'Pushes together', 'Slides past', 'Too slow'];
  const TYPES = ['Mid-ocean ridge', 'Young ocean, just rifted', 'Rift valley', 'Trench and island arc', 'Trench and coastal volcanoes', 'Collision belt', 'Fracture zone', 'Coastal fault', 'Long fault on land', 'Weak, wide zone', 'Weak, wide zone', 'Weak, wide zone'];
  const CRUST = ['ocean and ocean', 'ocean and continent', 'continent and continent'];
  const LAYERS = [['plates', 'Plate colours'], ['crust', 'Continents, coasts and shelves'], ['zones', 'Zones'], ['lines', 'Boundary lines'], ['teeth', 'Teeth on the side that stays on top'], ['arrows', 'Motion arrows'], ['poles', 'Euler poles'], ['junctions', 'Points where three or more plates meet'], ['grid', 'Latitude and longitude lines'], ['relief', 'Elevation: land height, shelves and sea depth, after a run'], ['sutures', 'Sutures, where old blocks of continent meet'], ['age', 'Ocean floor age, after a run: red is newborn, purple 200 Myr and older'], ['rock', 'Surface rock: pink shield, tan granite, orange arc volcanics, violet flood basalt, yellow sediment, blue metamorphic'], ['cratons', 'Continental crust age: pale young to dark brown over 3000 Myr; shields darker, buried ones a little'], ['mantle', 'Mantle, after a run: red where slabs are sinking now, violet old slab graveyards']];
  const SLIDERS = {
    genSliders: ['gen', [['large', 'Large plates', 2, 24, 1], ['small', 'Small plates', 0, 30, 1], ['variety', 'Size variety', 0, 100, 1, '%'], ['rough', 'Rough edges', 0, 100, 1, '%'], ['shaping', 'Motion shaping', 0, 100, 1, '%']]],
    growSliders: ['gen', [['crust', 'Continental crust (land and shelf)', 10, 70, 1, '%'], ['history', 'History before today', 100, 800, 50, ' Myr']]],
    brushBox: ['ui', [['brush', 'Brush radius', 60, 1500, 20, ' km']]],
    ruleSliders: ['set', [['slow', 'Too slow below', 0, 4, .25, ' cm/yr'], ['band', 'Counts as sliding within', 5, 60, 5, '° of sideways']]],
    simSliders: ['sim', [['dt', 'Each step', 1, 10, 1, ' Myr'], ['forces', 'Motions follow trenches and ridges', 0, 100, 5, '%'], ['breakups', 'Breakups', 0, 4, .5, ' per 100 Myr'], ['arcs', 'Island arcs grow', 0, 100, 5, '%'], ['wear', 'Mountains wear down over', 10, 400, 10, ' Myr'], ['dock', 'Blocks dock below', 0, 3, .1, '% of the planet'], ['heal', 'Old sutures stay weak for (rifts follow them)', 0, 1000, 50, ' Myr']]],
    climSliders: ['sim', [['tilt', 'Axial tilt (Earth 23.4°)', 0, 60, .5, '°'], ['warm', 'Warmer or colder than Earth', -15, 15, 1, ' °C'], ['wet', 'Rain', 25, 200, 5, '%']]],
    axisSliders: ['sim', [['poleLat', 'North pole at latitude', -90, 90, 1, '°'], ['poleLon', 'and longitude', -180, 180, 1, '°']]],
    zoneSliders: ['set', [['ridge', 'Ocean ridge or fault', 20, 400, 10, ' km'], ['trench', 'Trench, diving side', 20, 300, 10, ' km'], ['arc', 'Trench to volcanoes', 80, 500, 10, ' km'], ['rift', 'Continental rift or fault', 50, 800, 10, ' km'], ['collision', 'Collision belt', 150, 2000, 50, ' km'], ['faint', 'Slow zones are wider by', 1, 5, .25, '×']]],
  };
  const FILES = [['plates', 'Plate map', 'Flat colours with hard edges. Paint over it and upload it again.'], ['lines', 'Boundary lines', 'Clear background, with teeth.'], ['zones', 'Zones', 'Clear background, stronger where faster.'], ['crust', 'Crust map', 'Two flat colours, land and ocean.'], ['arrows', 'Motion arrows', 'Clear background.'], ['relief', 'Heightmap', 'Grey: sea level is mid-grey, white is the highest land, black the deepest sea. After a run.'], ['sutures', 'Sutures', 'Clear background, red where blocks meet. After a run.'], ['age', 'Ocean floor age', 'Red where newborn, through yellow, green and blue, to purple for floor 200 Myr and older; continents pale grey. After a run.'], ['rock', 'Rock types', 'Continental crust by rock: pink shield, tan granite, orange arc volcanics, violet flood basalt, yellow sediment, blue metamorphic; ocean pale. After a run.'], ['cratons', 'Continental crust age', 'Pale where young, through orange and red, to dark brown for crust 3000 Myr and older; shields darker. After a run.'], ['mantle', 'Mantle', 'Red where slabs are sinking now, violet over old slab graveyards. After a run.'], ['koppen', 'Köppen climate', 'Climate classes on land in the usual colours; sea dark. After a run.'], ['temp', 'Temperature', 'Year average, violet −30 °C to dark red 36 °C. After a run.'], ['rain', 'Rainfall', 'Year total, brown dry to deep blue 3500 mm. After a run.']];
  const ICONS = { world: ['World', 'M12 3v18M3 12h18M5 5l14 14M19 5 5 19'], draw: ['Draw', 'M4 20l1-5L16 4l4 4L9 19zM13 7l4 4'], time: ['Time', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2'], plates: ['Plates', 'M3 8l7-5 5 4 6 1v9l-6 4-5-3-7 1zM10 3v7l5 4v7M10 10l-7 3'], lines: ['Boundaries', 'M3 17l4-6 4 3 4-8 6 3M7 11l1-5M15 6l3-3'], climate: ['Climate', 'M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'], layers: ['Layers', 'm12 3 9 5-9 5-9-5zM3 13l9 5 9-5'], save: ['Save', 'M12 4v11M7 11l5 5 5-5M4 20h16'] };

  let world = null, geo = null, cls = null, sides = null, shelf = null;
  // Climate settings ride with the sim's, so they save and reset with them.
  const SIM0 = { ...C.SIM, ...C.CLIM };
  let gen = { ...C.GEN }, set = { ...C.DEFAULTS }, sim = { ...SIM0 };
  const UI0 = { tab: innerWidth > 860 ? 'world' : '', flat: false, mask: 4095, detail: 1024, cmap: 'koppen', brush: 300, tool: 'land', edit: 'heading', size: 4096, show: { plates: true, crust: true, zones: true, lines: true, teeth: true, arrows: true, poles: false, junctions: true, grid: false, relief: true, sutures: true } };
  let ui = { ...UI0, show: { ...UI0.show } };
  let cam = { lat: 18, lon: 0, z: 1 }, sel = -1, hist = [], at = -1, paint = null, landPick = null, spot = null;
  const isPhone = () => innerWidth <= 860;

  // ---- worker: heavy steps run off the page ----------------------------------
  const Jobs = C => {
    let S = null;
    // A world that has run draws its shelves from its rock: it needs no shelf map.
    const build = ({ cand, on, crust, W, rock }) => { const geo = C.geometry(cand, on, W); if (!geo) return null; const g = C.grid(W); return { geo, sides: C.crustSides(geo.B, geo.lab, crust, g), shelf: rock ? null : C.shelf(crust, geo.dist, g) }; };
    return {
      build,
      make: ({ gen, W, set, crust }) => { const w = C.generate(gen, W, set), gr = gen.grow ? C.growContinents({ seed: gen.seed, crust: gen.crust, history: gen.history }, W, w.cand, w.plates) : null; if (gr) crust = gr.crust; return { ...w, crust, rock: gr ? gr.rock : null, ...build({ cand: w.cand, on: w.plates.map(() => true), crust, W }) }; },
      shelf: ({ crust, dist, W }) => C.shelf(crust, dist, C.grid(W)),
      flat: ({ px, W }) => C.flatColours(px, C.grid(W)),
      climate: ({ W, crust, rock, o }) => { const cl = C.climate(W, crust, rock, o); return { CW: cl.CW, CH: cl.CH, koppen: C.climateRGBA(cl, 'koppen'), temp: C.climateRGBA(cl, 'temp'), rain: C.climateRGBA(cl, 'rain') }; },
      // The running world lives here, between steps.
      simStart: a => { S = C.simStart(a); return true; },
      simStep: ({ dt, opt, plates, start, bare }) => { if (!S || start) { if (!start) throw Error('restart'); S = C.simStart(start); } C.simMotions(S, plates); const r = C.simStep(S, dt, opt); return bare ? r : { ...r, ...build({ cand: r.cand, on: r.plates.map(() => true), crust: r.crust, W: S.W, rock: true }) }; }
    };
  };
  // Two workers: one runs the sim, the other builds each result's plate
  // shapes for drawing, so a run's next step and this step's drawing overlap.
  const local = Jobs(C), src = URL.createObjectURL(new Blob([`const J=(${Jobs})((${PlateCore})());onmessage=e=>{const[i,n,a]=e.data;try{const r=J[n](a),t=new Set,f=o=>{if(ArrayBuffer.isView(o))t.add(o.buffer);else if(o&&o.constructor===Object)Object.values(o).forEach(f)};f(r);postMessage([i,r],[...t])}catch(x){postMessage([i,null,x.message])}}`], { type: 'text/javascript' }));
  const hire = () => {
    const h = { w: null, calls: new Map(), id: 0 };
    try {
      h.w = new Worker(src);
      h.w.onmessage = e => { const [i, r, x] = e.data, c = h.calls.get(i); h.calls.delete(i); x ? c[1](Error(x)) : c[0](r); };
      h.w.onerror = () => { h.w = null; h.calls.forEach(c => c[2]()); h.calls.clear(); };     // blocked by the host: run here instead
    } catch { h.w = null; }
    return h;
  };
  const W1 = hire(), W2 = hire();
  const ask = (h, name, args) => new Promise((ok, no) => {
    const here = () => setTimeout(() => { try { ok(local[name](args)); } catch (e) { no(e); } }, 20);
    if (!h.w) return here(); h.calls.set(++h.id, [ok, no, here]); h.w.postMessage([h.id, name, args]);
  });
  const job = (name, args) => ask(W1, name, args), job2 = (name, args) => ask(W2.w ? W2 : W1, name, args);

  // ---- pipeline -------------------------------------------------------------
  let turn = 0, busyT, waiting = false;
  const say = (t, ms) => { clearTimeout(busyT); $('busy').textContent = t; $('busy').hidden = !t; if (ms) busyT = setTimeout(() => $('busy').hidden = true, ms); };
  /** Run an async step; only the latest one may land, so fast slider drags and
   *  undo never finish out of order. */
  async function step(label, fn) {
    stopSim(); const t = ++turn; waiting = true; say(label);
    try { const r = await fn(() => t === turn); if (t === turn && r !== false) say(typeof r === 'string' ? r : '', typeof r === 'string' ? 6000 : 0); }
    catch (e) { console.error(e); if (t === turn) say(e.message || 'Something went wrong.', 6000); }
    if (t === turn) waiting = false;
  }
  /** A direct edit beats a rebuild that is still on its way. */
  const now = () => { if (waiting) { turn++; waiting = false; say(''); } };
  const flips = () => world.flips.map(f => { const [a, b] = f.split('|').map(k => world.plates.findIndex(p => p.key === k)); return a < 0 || b < 0 ? -1 : C.pairKey(a, b); });
  /** Who dives at each trench, as a run left it. */
  const forced = () => { if (!world.dives) return null; const m = new Map(), ix = new Map(world.plates.map((p, i) => [p.key, i])); for (const [a, b, d] of world.dives) if (ix.has(a) && ix.has(b) && ix.has(d)) m.set(C.pairKey(ix.get(a), ix.get(b)), ix.get(d)); return m; };
  function classify() { cls = C.classify(geo, world.plates, sides, set, flips(), forced()); view.setMotion(cls, world.plates); draw(); live(); }
  /** Put a world on screen, rerunning only what its changed parts need. */
  function land(w, built) {
    const world0 = world || {}, shape = !world || w.cand !== world.cand || built, crust = !world || w.crust !== world.crust || built; world = w;
    if (built) { ({ geo, sides, shelf } = built); view.setShape(geo); }
    if (w.slabs !== world0.slabs) view.setMantle(w.slabs && w.slabs.length ? C.mantleMap(w.slabs, w.time) : null);
    if (shape || crust || w.rock !== world0.rock) { if (!built) sides = C.crustSides(geo.B, geo.lab, w.crust, C.grid(w.W)); view.setCrust(w.crust, shelf, w.rock); climate(); }
    if (sel >= w.plates.length || (sel >= 0 && !w.plates[sel].isPlate && shape)) sel = -1;
    classify();
  }
  const onFlags = w => w.plates.map(p => p.isPlate);
  async function show(w, fresh) {       // like land(), but rebuilds shapes when they changed
    const same = world && w.cand === world.cand && onFlags(w).join() === onFlags(world).join() && w.W === world.W;
    if (same && w.crust === world.crust) { land(w); return true; }
    if (same) { const s = await job('shelf', { crust: w.crust, dist: geo.dist, W: w.W }); if (!fresh()) return false; shelf = s; land(w); return true; }
    const b = await job('build', { cand: w.cand, on: onFlags(w), crust: w.crust, W: w.W }); if (!fresh()) return false;
    if (!b) throw Error('No plates left. Turn at least one back on.');
    land({ ...w, plates: C.oneReference(w.plates, b.geo.area) }, b); return true;
  }
  function commit() { hist = hist.slice(0, at + 1); hist.push({ world, set, gen }); if (hist.length > 60) hist.shift(); at = hist.length - 1; panel(); save(); }
  function travel(d) {
    if (stroke) return; stopSim(); const h = hist[at + d]; if (!h) return; at += d; ({ set, gen } = h); landPick = null;
    step('', async fresh => { if (await show(h.world, fresh)) { classify(); panel(); save(); } });
  }

  const make = () => step(gen.grow ? 'Making plates and growing continents…' : 'Making plates…', async fresh => {
    const W = +ui.detail, r = await job('make', { gen, W, set, crust: world ? resample(world.crust, W) : new Uint8Array(W * W / 2) }); if (!fresh()) return false;
    sel = -1; landPick = null; log = []; land({ cand: r.cand, crust: r.crust, plates: r.plates, flips: [], W, made: true, ...r.rock ? { rock: r.rock, time: 0 } : {} }, r); commit();
  });
  function resample(a, W) { const W0 = Math.sqrt(a.length * 2), N = W * W / 2; if (W0 === W) return a; const o = new Uint8Array(N); for (let y = 0; y < W / 2; y++) for (let x = 0; x < W; x++) o[y * W + x] = a[(y * W0 / W | 0) * W0 + (x * W0 / W | 0)]; return o; }
  async function setCrust(crust, fresh) { if (await show({ ...world, crust }, fresh)) commit(); else return false; }

  // ---- motion edits ----------------------------------------------------------
  const edit = (i, change) => { now(); world = { ...world, plates: world.plates.map((p, j) => j === i ? { ...p, ...change } : p) }; classify(); };
  const heading = i => { const p = world.plates[i]; return C.toHeading(p.pole, p.rate, geo.centre[i]); };
  const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;
  const deg = (a, p, n) => Math.round(a) ? Math.abs(Math.round(a)) + '°' + (a > 0 ? p : n) : '0°';
  const place = v => { const { lat, lon } = C.latlon(v); return deg(lat, 'N', 'S') + ' ' + deg(lon, 'E', 'W'); };
  const WIND = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], wind = h => `${WIND[Math.round(h / 45) % 8]} (${Math.round(h) % 360}°)`;
  const motion = (p, i) => { if (!p.isPlate) return 'not a plate'; if (p.reference) return 'still'; const h = heading(i); return `${h.speed.toFixed(1)} cm/yr ${WIND[Math.round(h.heading / 45) % 8]}`; };

  // ---- view -----------------------------------------------------------------
  let raf = 0, dpr = 1; const draw = () => { raf ||= requestAnimationFrame(paintFrame); };
  function camera(u = dpr) {       // the free part of the window, panel open or not
    const w = innerWidth, h = innerHeight, phone = isPhone(), wide = phone ? w : w - 396, top = phone ? 60 : 72;
    const r = ui.flat ? Math.min(wide - 24, (h - top - 90) * 2) / (2 * Math.PI) : phone ? (w < h ? Math.min(w / 2 - 12, (h * .54 - top) / 2) : (h - 130) / 2) : Math.min(wide / 2 - 24, (h - top - 24) / 2);
    const tall = ui.flat ? r * Math.PI / 2 : r, y = phone && w < h ? top + Math.max(tall, (h * .54 - 60 - top) / 2) : top + (h - top - (phone ? 62 : 20)) / 2;
    return { flat: ui.flat, lat: cam.lat, lon: cam.lon, x: wide / 2 * u, y: y * u, r: r * cam.z * u };
  }
  const options = () => ({ show: ui.show, mask: ui.mask, sel, edit: !paint });
  function paintFrame() {
    raf = 0; dpr = Math.min(devicePixelRatio || 1, 2); const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = over.width = w; canvas.height = over.height = h; }
    view.draw(camera(), options(), dpr);
  }
  let fly = 0;
  function goTo(p) {
    const { lat, lon } = C.latlon(p), a = { ...cam }, dl = ((lon - a.lon) % 360 + 540) % 360 - 180, t0 = performance.now(), ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 450; cancelAnimationFrame(fly);
    const f = t => { const k = Math.min(1, (t - t0) / ms), e = Math.max(0, k) * (2 - k); cam = { ...cam, lat: a.lat + (lat - a.lat) * e, lon: a.lon + dl * e }; draw(); if (k < 1) fly = requestAnimationFrame(f); }; fly = requestAnimationFrame(f);
  }
  const zoom = k => { cam.z = C.clamp(cam.z * k, .6, 14); draw(); };
  const turnBy = (dx, dy) => { const r = camera(1).r; cam.lon = ((cam.lon - dx / r / D) % 360 + 540) % 360 - 180; cam.lat = C.clamp(cam.lat + dy / r / D, -89, 89); draw(); };

  // ---- pointer: turn, pinch, tap, drag arrow or pole, paint -----------------
  const pts = new Map(); let drag = null, stroke = null, pinch = 0;
  const where = (e, snap) => view.unproject(camera(1), e.clientX, e.clientY, snap);
  function grabAt(x, y, reach) {
    const p = world && world.plates[sel]; if (!p || p.reference || !p.isPlate || paint) return null;
    const c = camera(1), P = view.projector(c), hit = v => { const a = P(v); return a[2] > 0 && Math.hypot(a[0] - x, a[1] - y) < reach; };
    return hit(view.handle(c, sel, 1)) ? 'arrow' : ui.show.poles && p.rate && hit(C.vec(p.pole.lat, p.pole.lon)) ? 'pole' : null;
  }
  function brush(p) {
    const g = C.grid(world.W), r = ui.brush / C.KM, cut = Math.cos(r), v = paint === 'land' ? 1 : 0, from = stroke.p || p, n = Math.max(1, Math.ceil(C.angle(from, p) / (r / 2)));
    for (let s = 1; s <= n; s++) {
      const q = C.norm(C.add(C.scale(from, 1 - s / n), p, s / n)), la = C.latlon(q).lat, a = Math.max(0, Math.floor((90 - la - r / D) / 180 * g.H)), b = Math.min(g.H - 1, Math.ceil((90 - la + r / D) / 180 * g.H));
      for (let y = a; y <= b; y++) for (let x = 0, i = y * g.W; x < g.W; x++, i++) if (g.cLat[y] * (g.cLon[x] * q[0] + g.sLon[x] * q[1]) + g.sLat[y] * q[2] > cut) stroke.crust[i] = v;
    }
    stroke.p = p; stroke.raf ||= requestAnimationFrame(() => { if (!stroke) return; stroke.raf = 0; sides = C.crustSides(geo.B, geo.lab, stroke.crust, g); view.setCrust(stroke.crust, null, world.rock); classify(); });
  }
  const dropStroke = () => { if (!stroke) return; stroke = null; sides = C.crustSides(geo.B, geo.lab, world.crust, C.grid(world.W)); view.setCrust(world.crust, shelf, world.rock); classify(); };
  over.addEventListener('pointerdown', e => {
    if (!world || e.button) return; e.preventDefault(); if (e.pointerType === 'mouse') over.focus({ preventScroll: true });     // a focused canvas gets a frame on phones cancelAnimationFrame(fly);
    try { over.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    pts.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0;
    if (pts.size > 1) { dropStroke(); if (drag && drag.kind !== 'turn') commit(); drag = null; return; }
    const p = where(e);
    if (paint && p) { stopSim(); now(); stroke = { crust: world.crust.slice() }; brush(p); return; }
    drag = { kind: grabAt(e.clientX, e.clientY, e.pointerType === 'mouse' ? 16 : 28) || 'turn', t: performance.now(), far: 0 }; over.classList.add('grab');
  });
  over.addEventListener('pointermove', e => {
    if (!world) return; const last = pts.get(e.pointerId);
    if (!last) { if (e.pointerType === 'mouse') { spot = where(e); readout(); over.classList.toggle('point', !!grabAt(e.clientX, e.clientY, 16)); } return; }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size > 1) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(d / pinch); pinch = d; turnBy((e.clientX - last[0]) / 2, (e.clientY - last[1]) / 2); return;
    }
    if (stroke) { const p = where(e); if (p) brush(p); return; }
    if (!drag) return; drag.far += Math.abs(e.clientX - last[0]) + Math.abs(e.clientY - last[1]);
    if (drag.kind === 'turn') turnBy(e.clientX - last[0], e.clientY - last[1]);
    else {
      const q = where(e, true); if (!q) return;
      if (drag.kind === 'arrow') { const h = view.fromHandle(camera(1), sel, q, 1); edit(sel, C.fromHeading({ heading: Math.round(h.heading), speed: Math.min(25, round(h.speed, 1)), spin: heading(sel).spin }, geo.centre[sel])); }
      else { const l = C.latlon(q); edit(sel, { pole: { lat: round(l.lat, 1), lon: round(l.lon, 1) } }); }
    }
  });
  const lift = e => {
    if (!pts.delete(e.pointerId)) return; pinch = 0; over.classList.remove('grab');
    if (stroke && !pts.size) {
      if (e.type === 'pointercancel') return dropStroke();
      const crust = stroke.crust; stroke = null; world = { ...world, crust }; sides = C.crustSides(geo.B, geo.lab, crust, C.grid(world.W)); view.setCrust(crust, shelf, world.rock); classify(); commit();
      const w = world; job('shelf', { crust, dist: geo.dist, W: w.W }).then(s => { if (world.crust === crust && s.length === crust.length) { shelf = s; if (!stroke) { view.setCrust(crust, s, world.rock); draw(); } } }); return;
    }
    if (!drag) return; const d = drag; drag = null;
    if (d.kind !== 'turn') { if (d.far) commit(); return; }
    if (e.type === 'pointerup' && d.far < 8 && performance.now() - d.t < 500) { const p = where(e); spot = p; select(p ? geo.lab[C.grid(geo.W).index(p)] : -1); readout(); }
  };
  over.addEventListener('pointerup', lift); over.addEventListener('pointercancel', lift);
  over.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !pts.size) { spot = null; readout(); } });
  over.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(-C.clamp(e.deltaY, -200, 200) * .0016)); }, { passive: false });
  over.addEventListener('keydown', e => {
    const k = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
    if (k) turnBy(...k); else if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(.8); else if (e.key === 'Escape') select(-1); else return; e.preventDefault();
  });
  function select(i) { sel = i; draw(); if (ui.tab === 'plates') { platesPane(); const el = document.querySelector('.plate.on'); if (el) el.scrollIntoView({ block: 'nearest' }); } readout(); }

  function readout() {
    let h = '';
    if (world && cls && spot) {
      const g = C.grid(geo.W), i = g.index(spot), l = geo.lab[i], p = world.plates[l], v = C.velocity(cls.omega[l], spot), k = geo.K[i];
      h = `<b>${esc(p.name)}</b> at ${place(spot)}, ${world.crust[i] ? 'continent' : 'ocean'}<p>${p.reference ? 'The still plate. Everything moves relative to it.' : `Moves ${C.len(v).toFixed(1)} cm/yr toward ${wind(C.bearing(v, spot))}.`}</p>`;
      if (k >= 0) {
        const c = cls.code[k], b = world.plates[geo.B.b[k]], o = cls.open[k], s = Math.abs(cls.slide[k]), r = cls.role[k], d = geo.dist[i];
        h += `<p>${d < 60 ? 'On the boundary' : `${Math.round(d / 10) * 10} km from the boundary`} with ${esc(b.name)}: <strong>${TYPES[c].toLowerCase()}</strong>, ${CRUST[c % 3]}. ${o < 0 ? 'Closing' : 'Opening'} ${Math.abs(o).toFixed(1)}, sliding ${s.toFixed(1)} cm/yr.${r ? ` ${esc(r === 1 ? p.name : b.name)} dives.` : ''}</p>`;
      }
      if (isPhone() && ui.tab !== 'plates') h += '<button type="button" data-do="edit">Edit this plate</button>';
    } else if (isPhone() && world && !ui.tab) h = 'Drag to turn, pinch to zoom, tap a plate to read it.';
    $('read').innerHTML = h && `<div>${h}</div>`; $('read').hidden = isPhone() && !!ui.tab;
  }
  $('read').addEventListener('click', e => { if (e.target.dataset.do) tab('plates'); });

  // ---- panels ---------------------------------------------------------------
  const num = (f, label, min, max, st, v) => `<div class="num"><label for="e-${f}">${label}</label><input type="range" id="e-${f}" data-f="${f}" min="${min}" max="${max}" step="${st}" value="${v}"><input type="number" data-f="${f}" min="${min}" max="${max}" step="${st}" value="${v}" inputmode="decimal" aria-label="${label}"></div>`;
  function fields(i) {
    const p = world.plates[i], h = heading(i);
    return ui.edit === 'heading' ? { heading: Math.round(h.heading) % 360, speed: round(h.speed, 1), spin: round(h.spin, 2) } : { lat: round(p.pole.lat, 1), lon: round(p.pole.lon, 1), rate: round(p.rate, 3) };
  }
  // By area, in million km² on an Earth-sized planet: major over 20 (Earth has
  // seven), normal 5 to 20, minor 1 to 5, micro under 1.
  const sizeClass = a => { const m = a * 510; return m >= 20 ? 'Major' : m >= 5 ? 'Normal' : m >= 1 ? 'Minor' : 'Micro'; };
  function platesPane() {
    $('plates').innerHTML = world.plates.map((p, i) => {
      const on = i === sel, v = on && p.isPlate && !p.reference && fields(i);
      return `<div class="plate${on ? ' on' : ''}${p.isPlate ? '' : ' off'}" data-i="${i}"><button type="button" data-do="pick" aria-expanded="${on}"><span class="sw" style="background:${p.colour}"></span><span>${esc(p.name)}</span><small>${p.isPlate ? sizeClass(geo.area[i]) + ' · ' : ''}${motion(p, i)}</small></button>${on ? `<div class="edit">
<input type="text" data-f="name" value="${esc(p.name)}" maxlength="60" aria-label="Plate name">
${!v ? `<p class="note" style="margin-top:10px">${p.isPlate ? 'This plate is held still, so it has no motion of its own. Every other motion is measured from it.' : 'Not a plate: the plates around it fill its area.'}</p>` : `<div class="seg"><button type="button" data-do="heading" aria-pressed="${ui.edit === 'heading'}">Heading and speed</button><button type="button" data-do="pole" aria-pressed="${ui.edit === 'pole'}">Euler pole</button></div>
${ui.edit === 'heading' ? num('heading', 'Heading, ° from north', 0, 359, 1, v.heading) + num('speed', 'Speed at its centre, cm/yr', 0, 25, .1, v.speed) + num('spin', 'Spin about its centre, °/Myr', -3, 3, .05, v.spin) : num('lat', 'Pole latitude', -90, 90, .5, v.lat) + num('lon', 'Pole longitude', -180, 180, .5, v.lon) + num('rate', 'Rate, °/Myr (+ is anticlockwise)', -3, 3, .01, v.rate)}`}
<div class="row"><button type="button" data-do="see">See plate</button>${v ? '<button type="button" data-do="seepole">See pole</button><button type="button" data-do="hold">Hold this one still</button>' : ''}<label class="check"><input type="checkbox" data-f="isPlate"${p.isPlate ? ' checked' : ''}> Is a plate</label></div>
<p class="note">${sizeClass(geo.area[i])} plate: ${(geo.area[i] * 510).toFixed(1)} million km², ${(geo.area[i] * 100).toFixed(1)}% of the planet. Colour key ${p.key}.</p></div>` : ''}</div>`;
    }).join('');
  }
  $('plates').addEventListener('click', e => {
    const b = e.target.closest('[data-do]'); if (!b) return; const i = +b.closest('.plate').dataset.i, p = world.plates[i], d = b.dataset.do;
    if (d === 'pick') { const was = sel === i; select(was ? -1 : i); if (!was) goTo(geo.centre[i]); }
    else if (d === 'heading' || d === 'pole') { ui.edit = d; if (d === 'pole') { ui.show.poles = true; $('L-poles').checked = true; } platesPane(); draw(); save(); }
    else if (d === 'see') goTo(geo.centre[i]);
    else if (d === 'seepole') { ui.show.poles = true; $('L-poles').checked = true; goTo(C.vec(p.pole.lat, p.pole.lon)); }
    else if (d === 'hold') { now(); world = { ...world, plates: C.setReference(world.plates, i) }; classify(); commit(); say('Boundaries are unchanged: only the point of view moved.', 5000); }
  });
  $('plates').addEventListener('input', e => {
    const f = e.target.dataset.f; if (!f || f === 'isPlate') return; const i = +e.target.closest('.plate').dataset.i;
    if (f === 'name') { now(); world = { ...world, plates: world.plates.map((p, j) => j === i ? { ...p, name: e.target.value } : p) }; e.target.closest('.plate').querySelector('button span:nth-child(2)').textContent = e.target.value; return; }
    const v = parseFloat(e.target.value), p = world.plates[i]; if (!Number.isFinite(v)) return;
    const lim = C.clamp(v, f === 'heading' ? -360 : +e.target.min, f === 'heading' ? 720 : +e.target.max);
    if (f === 'rate') edit(i, { rate: lim }); else if (f === 'lat' || f === 'lon') edit(i, { pole: { ...p.pole, [f]: lim } }); else edit(i, C.fromHeading({ ...heading(i), [f]: lim }, geo.centre[i]));
  });
  $('plates').addEventListener('change', e => {
    const f = e.target.dataset.f; if (!f) return; if (f !== 'isPlate') return commit();
    const i = +e.target.closest('.plate').dataset.i, w = { ...world, plates: world.plates.map((p, j) => j === i ? { ...p, isPlate: e.target.checked } : p) };
    if (!w.plates.some(p => p.isPlate)) { e.target.checked = true; return say('At least one plate has to stay.', 4000); }
    step('Filling the gap…', async fresh => { const keep = i; if (!await show(w, fresh)) return false; sel = keep; commit(); });
  });

  const typeRows = MOTION.map((m, i) => `<div class="type"><label class="check"><input type="checkbox" id="M${i}" data-m="${i}"><i style="background:rgb(${view ? view.COLORS[i * 3] : 0})"></i><span>${m}</span><output id="Mo${i}"></output></label>${i < 3 ? `<div>${[0, 1, 2].map(c => `<label class="check"><input type="checkbox" id="T${i * 3 + c}" data-t="${i * 3 + c}"><i style="background:rgb(${view ? view.COLORS[i * 3 + c] : 0})"></i><span>${TYPES[i * 3 + c]}</span><output id="To${i * 3 + c}"></output></label>`).join('')}</div>` : ''}</div>`).join('');
  $('types').innerHTML = typeRows;
  $('types').addEventListener('change', e => { const { m, t } = e.target.dataset, bits = m ? 7 << m * 3 : 1 << t; ui.mask = e.target.checked ? ui.mask | bits : ui.mask & ~bits; ticks(); draw(); save(); });
  function ticks() { for (let m = 0; m < 4; m++) { const b = ui.mask >> m * 3 & 7; $('M' + m).checked = b === 7; $('M' + m).indeterminate = b > 0 && b < 7; if (m < 3) for (let c = 0; c < 3; c++) $('T' + (m * 3 + c)).checked = !!(b >> c & 1); } }
  function linesPane() {
    const km = new Float64Array(12); cls.pairs.forEach(q => q.km.forEach((v, i) => km[i] += v)); const f = v => v < 50 ? '0' : (v / 1000).toFixed(1);
    for (let m = 0; m < 4; m++) { $('Mo' + m).textContent = f(km[m * 3] + km[m * 3 + 1] + km[m * 3 + 2]); if (m < 3) for (let c = 0; c < 3; c++) $('To' + (m * 3 + c)).textContent = f(km[m * 3 + c]); }
    const w = C.warnings(geo, world.plates, cls, world.crust); $('warnBox').hidden = !w.length; warnsAt = w.map(x => x.p); $('warns').innerHTML = w.slice(0, 12).map((x, i) => `<button type="button" class="warn" data-w="${i}">${esc(x.text)}</button>`).join('');
    const rows = [...cls.pairs.values()].filter(q => q.total > 60).sort((a, b) => b.total - a.total).slice(0, 80);
    $('pairs').innerHTML = rows.map(q => {
      const A = world.plates[q.a], B = world.plates[q.b], oo = q.km[3] > 60, top = q.km.indexOf(Math.max(...q.km));
      return `<div class="pair" data-a="${q.a}" data-b="${q.b}" data-k="${q.k}"><button type="button" data-do="go"><span class="sw" style="background:${A.colour}"></span><span>${esc(A.name)}</span><span class="sw" style="background:${B.colour}"></span><span>${esc(B.name)}</span><small>to ${q.max.toFixed(1)} cm/yr</small></button><div class="bar" role="img" aria-label="Mostly ${TYPES[top].toLowerCase()}">${[...q.km].map((v, i) => v ? `<i style="width:${(v / q.total * 100).toFixed(1)}%;background:rgb(${view.COLORS[i]})" title="${TYPES[i]}, ${Math.round(v / q.total * 100)}%"></i>` : '').join('')}</div>${oo ? `<div class="dive"><span>${esc(world.plates[q.dives].name)} dives in the ocean${q.flipped ? ' (your choice)' : ', older floor'}</span><button type="button" data-do="flip">Flip</button></div>` : ''}</div>`;
    }).join('') || '<p class="note">One plate, so no boundaries.</p>';
  }
  let warnsAt = [];
  $('warns').addEventListener('click', e => { const b = e.target.closest('[data-w]'); if (b) goTo(warnsAt[b.dataset.w]); });
  $('pairs').addEventListener('click', e => {
    const b = e.target.closest('[data-do]'); if (!b) return; const { a, b: c, k } = b.closest('.pair').dataset;
    if (b.dataset.do === 'go') { spot = C.at3(geo.B.p, +k); goTo(spot); return readout(); }
    const f = [world.plates[a].key, world.plates[c].key].join('|'); now(); world = { ...world, flips: world.flips.includes(f) ? world.flips.filter(x => x !== f) : [...world.flips, f] }; classify(); commit();
  });

  for (const [id, [group, list]] of Object.entries(SLIDERS)) {
    $(id).innerHTML = list.map(([k, label, min, max, st, unit = '']) => `<label for="S-${k}">${label}<b id="V-${k}" data-u="${unit}"></b><input type="range" id="S-${k}" data-k="${k}" min="${min}" max="${max}" step="${st}"></label>`).join('');
    $(id).addEventListener('input', e => {
      const k = e.target.dataset.k, v = +e.target.value; $('V-' + k).textContent = v + $('V-' + k).dataset.u;
      if (group === 'set') { now(); set = { ...set, [k]: v }; classify(); } else if (group === 'gen') gen = { ...gen, [k]: v }; else if (group === 'sim') sim = { ...sim, [k]: v }; else ui[k] = v;
    });
    $(id).addEventListener('change', () => { if (id === 'genSliders' || id === 'growSliders') make(); else if (group === 'set') commit(); else { save(); if (id === 'climSliders' || id === 'axisSliders') climate(); } });
  }
  const groups = () => ({ gen, set, ui, sim });

  $('layers').innerHTML = LAYERS.map(([k, t]) => `<label class="check"><input type="checkbox" id="L-${k}" data-k="${k}"> ${t}</label>`).join('');
  $('layers').addEventListener('change', e => { ui.show[e.target.dataset.k] = e.target.checked; draw(); save(); });
  $('kKey').innerHTML = C.KOPPEN.map((k, i) => `<span><i style="background:rgb(${C.KCOL[i]})"></i>${k}</span>`).join('');
  // The climate of the world on screen. It is worked out only while the
  // Climate tab is open (or for an image of it), in the second worker, and
  // again when the world or a climate setting changes. All three maps come
  // back together.
  let clim = { key: null, maps: null, busy: null };
  const climMode = () => ui.tab === 'climate' ? ui.cmap : null, CO = () => ({ tilt: sim.tilt, warm: sim.warm, wet: sim.wet, poleLat: sim.poleLat, poleLon: sim.poleLon, retro: !!sim.retro });
  async function climate(need) {
    climPane();
    if (!world || !world.rock || !(need || climMode())) { view.setClimate(null); draw(); return null; }
    const o = CO(), key = [world.rock.thick, ...Object.values(o)];
    if (!clim.key || clim.key.some((v, i) => v !== key[i])) {
      $('climNote').textContent = 'Working out the climate…';
      const p = clim.busy = job2('climate', { W: world.W, crust: world.crust, rock: { thick: world.rock.thick, terr: world.rock.terr }, o });
      const r = await p; if (clim.busy !== p) return clim.busy.then(() => clim.maps); clim = { key, maps: r, busy: null };
    }
    climPane(); const m = climMode(); view.setClimate(m ? clim.maps[m] : null, clim.maps.CW, clim.maps.CH); draw(); return clim.maps;
  }
  function climPane() {
    for (const b of document.querySelectorAll('[data-cmap]')) b.setAttribute('aria-pressed', b.dataset.cmap === ui.cmap);
    $('kKey').hidden = ui.cmap !== 'koppen'; $('cTemp').hidden = ui.cmap !== 'temp'; $('cRain').hidden = ui.cmap !== 'rain'; $('retro').checked = !!sim.retro;
    $('climNote').textContent = !world || !world.rock ? 'Run the world first (Time tab): climate needs a world that has run.' : clim.busy ? 'Working out the climate…' : '';
  }
  $('cmaps').addEventListener('click', e => { const k = e.target.dataset.cmap; if (k) { ui.cmap = k; climate(); save(); } });
  $('retro').onchange = e => { sim = { ...sim, retro: e.target.checked }; climate(); save(); };
  $('climReset').onclick = () => { sim = { ...sim, ...C.CLIM }; sliderValues(); climate(); save(); };
  // Every setting back to its default; the world itself, the seed, the view
  // and the open panel stay. One undo step.
  $('resetAll').onclick = () => {
    now(); set = { ...C.DEFAULTS }; gen = { ...C.GEN, seed: gen.seed }; sim = { ...SIM0 };
    ui = { ...ui, brush: UI0.brush, mask: UI0.mask, size: UI0.size, show: { ...UI0.show } }; $('size').value = ui.size;
    if (world) { classify(); commit(); } panel(); draw(); save(); $('saved').textContent = 'Settings are back to their defaults.';
  };
  $('zoneReset').onclick = () => { const { slow, band } = set; now(); set = { ...C.DEFAULTS, slow, band }; classify(); commit(); };

  function worldPane() {
    $('seed').value = gen.seed; $('steps').checked = gen.steps; $('grow').checked = gen.grow; $('growSliders').hidden = !gen.grow; $('detail').value = ui.detail;
    for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === ui.tool); over.classList.toggle('paint', !!paint);
    $('drawHint').textContent = ui.tool === 'move' ? 'Drag to turn the globe, pinch or scroll to zoom.' : matchMedia('(pointer: coarse)').matches ? 'One finger paints. Two fingers turn and zoom.' : 'Drag to paint. Scroll to zoom, or pick Move to turn the globe.';
    const l = landPick; $('landPick').hidden = !l;
    if (l) $('landPick').innerHTML = `<p><strong>Which colours are land?</strong>${l.sure ? '' : ' The map does not make it clear, so please check.'}</p>${l.colours.map((c, i) => `<label class="check"><input type="checkbox" data-c="${i}"${l.land[i] ? ' checked' : ''}><span class="sw" style="background:${c}"></span>${c}</label>`).join('')}`;
  }
  function sliderValues() { for (const [, [group, list]] of Object.entries(SLIDERS)) for (const [k] of list) { const v = groups()[group][k]; $('S-' + k).value = v; $('V-' + k).textContent = v + $('V-' + k).dataset.u; } }
  function panel() {
    paint = ui.tab === 'draw' && ui.tool !== 'move' ? ui.tool : null;
    $('undo').disabled = at < 1; $('redo').disabled = at >= hist.length - 1; $('vGlobe').setAttribute('aria-pressed', !ui.flat); $('vFlat').setAttribute('aria-pressed', ui.flat);
    climate();
    for (const k in ICONS) { $('p-' + k).classList.toggle('on', ui.tab === k); $('tab-' + k).setAttribute('aria-pressed', ui.tab === k); } $('panel').classList.toggle('shut', !ui.tab); $('panel').classList.toggle('short', ui.tab === 'draw');
    sliderValues(); ticks(); timePane(); for (const [k] of LAYERS) $('L-' + k).checked = ui.show[k]; worldPane(); if (world && ui.tab === 'plates') platesPane(); if (world && ui.tab === 'lines') linesPane(); readout();
  }
  /** Keep the open panel's numbers true while something is being dragged. */
  let liveRaf = 0;
  function live() {
    liveRaf ||= requestAnimationFrame(() => {
      liveRaf = 0; readout(); if (ui.tab === 'lines') return linesPane(); if (ui.tab !== 'plates') return;
      const rows = [...document.querySelectorAll('.plate')]; if (rows.length !== world.plates.length) return platesPane();
      rows.forEach((r, i) => { r.querySelector('small').textContent = motion(world.plates[i], i); });
      const ed = document.querySelector('.plate.on .num') && rows[sel]; if (ed) { const v = fields(sel); ed.querySelectorAll('.num input').forEach(x => { if (x !== document.activeElement) x.value = v[x.dataset.f]; }); }
    });
  }
  $('tabs').innerHTML = Object.entries(ICONS).map(([k, [t, d]]) => `<button type="button" id="tab-${k}" data-tab="${k}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>${t}</button>`).join('');
  const tab = k => { ui.tab = ui.tab === k ? '' : k; $('panel').scrollTop = 0; panel(); draw(); save(); if (ui.tab === 'plates' && sel >= 0) document.querySelector('.plate.on').scrollIntoView({ block: 'start' }); };
  $('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) tab(b.dataset.tab); });

  $('vGlobe').onclick = () => { ui.flat = false; cam.z = 1; panel(); draw(); save(); };
  $('vFlat').onclick = () => { ui.flat = true; cam = { lat: 0, lon: cam.lon, z: 1 }; panel(); draw(); save(); };
  $('home').onclick = () => { cancelAnimationFrame(fly); cam = { lat: ui.flat ? 0 : 18, lon: 0, z: 1 }; draw(); };
  $('undo').onclick = () => travel(-1); $('redo').onclick = () => travel(1);
  addEventListener('keydown', e => { if (!(e.ctrlKey || e.metaKey) || /^(text|number)$/.test(e.target.type)) return; const k = e.key.toLowerCase(); if (k === 'z' || k === 'y') { e.preventDefault(); travel(k === 'y' || e.shiftKey ? 1 : -1); } });
  $('random').onclick = () => { gen = { ...gen, seed: Math.floor(Math.random() * 1e9) }; make(); };
  $('seed').onchange = e => { gen = { ...gen, seed: Math.abs(Math.floor(+e.target.value)) % 2 ** 31 || 0 }; make(); };
  $('steps').onchange = e => { gen = { ...gen, steps: e.target.checked }; make(); };
  $('grow').onchange = e => { gen = { ...gen, grow: e.target.checked }; make(); };
  $('detail').onchange = e => { ui.detail = +e.target.value; save(); };
  $('noCrust').onclick = () => { landPick = null; step('Flooding…', fresh => setCrust(new Uint8Array(world.crust.length), fresh)); };
  $('p-draw').querySelector('.tools').onclick = e => { const b = e.target.closest('[data-tool]'); if (b) { ui.tool = b.dataset.tool; panel(); draw(); save(); } };
  over.addEventListener('contextmenu', e => e.preventDefault());       // long press on a phone

  // ---- deep time ---------------------------------------------------------------
  // The worker keeps the moving world between steps. It starts again from the
  // world on screen whenever that world's shapes or crust are not the ones its
  // last step made: after an undo, an upload or some painting. A whole run is one
  // undo step.
  let simFrom = null, running = false, ran = 0, simTok = 0, log = [];
  const simMeta = w => w.plates.map(({ key, name, colour, pole, rate, reference }) => ({ key, name, colour, pole, rate, reference }));
  // A step asked for ahead, while the page draws the last one.
  let ahead = null, more = () => false;
  function stopSim() {
    if (!running && !ran) return; running = false; simTok++;
    // The sim may already be a step past what is shown: start afresh from it.
    if (ahead) { ahead.catch(() => {}); ahead = null; simFrom = null; }
    if (ran) { ran = 0; commit(); } else timePane();
  }
  async function simOnce() {
    const tok = simTok, w = world, same = simFrom && w.cand === simFrom.cand && w.crust === simFrom.crust && w.rock === simFrom.rock && w.plates.every(p => p.isPlate);
    const begin = () => {
      const rock = w.rock ? C.fitRock(w.crust, w.rock, w.W) : C.initRock(w.crust, geo, cls);
      const dives = [...cls.pairs.values()].filter(q => q.oo && q.dives >= 0).map(q => [q.a, q.b, q.dives]);
      // The sim's targets for crust and dry land hold while the crust is as the sim left it.
      const goal = w.goal && w.goal.of === w.crust ? { cc: w.goal.cc, dry: w.goal.dry } : null;
      return { lab: geo.lab, crust: w.crust, rock, plates: w.plates, W: w.W, time: w.time || 0, seed: (gen.seed + (w.time | 0) * 31) | 0, dives, goal, slabs: w.time ? w.slabs : null };
    };
    const sent = world.plates, step = (start, meta) => job('simStep', { dt: sim.dt, opt: sim, plates: meta, start, bare: true });
    let r; const pre = same && ahead; ahead = null;
    try { r = await (pre || step(same ? null : begin(), simMeta(world))); } catch (e) { if (e.message !== 'restart') throw e; r = await step(begin(), simMeta(world)); }     // the worker was lost and the page took over
    if (tok !== simTok) { simFrom = null; return false; }
    // Motions changed while the step ran win over the ones it used.
    const mine = new Map(world.plates.filter((p, i) => p !== sent[i]).map(p => [p.key, p]));
    const plates = r.plates.map(p => { const q = mine.get(p.key); return q ? { ...p, name: q.name, pole: q.pole, rate: q.rate, reference: q.reference } : p; });
    // Start the next step now; the other worker builds this one's shapes.
    if (more()) ahead = step(null, simMeta({ plates }));
    const b = await job2('build', { cand: r.cand, on: r.plates.map(() => true), crust: r.crust, W: w.W, rock: true });
    if (tok !== simTok) { simFrom = null; if (ahead) { ahead.catch(() => {}); ahead = null; } return false; }
    r = { ...r, ...b };
    sel = sel >= 0 && world.plates[sel] ? plates.findIndex(p => p.key === world.plates[sel].key) : -1;
    land({ cand: r.cand, crust: r.crust, rock: r.rock, time: r.time, dives: r.dives, slabs: r.slabs, goal: r.goal && { ...r.goal, of: r.crust }, plates: C.oneReference(plates, r.geo.area), flips: [], W: w.W, made: false }, r);
    simFrom = world; ran++;
    for (const e of r.events) log.unshift(e); log = log.slice(0, 60);
    save(); return true;
  }
  async function run(steps) {
    if (running) return stopSim(); if (!world) return;
    if (waiting) { say('Finishing the last change…'); for (let k = 0; waiting && k < 300; k++) await new Promise(r => setTimeout(r, 50)); if (waiting) return say('Still busy. Try again in a moment.', 4000); say(''); }
    running = true; const tok = ++simTok; timePane(); let k = 0; more = () => running && tok === simTok && k + 1 < steps;
    try { for (; running && tok === simTok && k < steps; k++) { if (!await simOnce()) break; timePane(); } }
    catch (e) { console.error(e); say(e.message || 'Something went wrong.', 6000); simFrom = null; }
    if (tok === simTok) { running = false; if (ran) { ran = 0; commit(); } else timePane(); }
  }
  function timePane() {
    $('clock').textContent = Math.round(world && world.time || 0); $('run').textContent = running ? 'Pause' : 'Run'; $('run').setAttribute('aria-pressed', running); $('once').disabled = running;
    $('logBox').hidden = !log.length;
    if (ui.tab === 'time') $('log').innerHTML = log.map((e, i) => `<button type="button" class="ev" data-i="${i}"${e.p ? '' : ' disabled'}><b>${Math.round(e.time)}</b> ${esc(e.text)}</button>`).join('');
  }
  $('run').onclick = () => run(Infinity); $('once').onclick = () => run(1);
  $('log').addEventListener('click', e => { const b = e.target.closest('.ev'); if (!b) return; const ev = log[b.dataset.i]; if (ev && ev.p) { spot = ev.p; goTo(ev.p); readout(); } });

  // ---- files in --------------------------------------------------------------
  /** Read an image as W x W/2 pixels, taking single pixels, never blends. */
  async function pixels(file, W) {
    let blob = file; const svg = /svg/.test(file.type) || /\.svg$/i.test(file.name);
    if (svg) {
      const s = new DOMParser().parseFromString(await file.text(), 'image/svg+xml').documentElement; if (s.nodeName.toLowerCase() !== 'svg') throw Error('That SVG could not be read.');
      if (!s.getAttribute('viewBox')) s.setAttribute('viewBox', `0 0 ${parseFloat(s.getAttribute('width')) || 2048} ${parseFloat(s.getAttribute('height')) || 1024}`);
      for (const [k, v] of [['width', 4096], ['height', 2048], ['preserveAspectRatio', 'none'], ['shape-rendering', 'crispEdges']]) s.setAttribute(k, v);
      blob = new Blob([new XMLSerializer().serializeToString(s)], { type: 'image/svg+xml' });
    }
    const img = new Image(), url = URL.createObjectURL(blob);
    try { await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(Error(`${file.name} could not be opened as an image.`)); img.src = url; }); } finally { setTimeout(() => URL.revokeObjectURL(url), 1e4); }
    const c = document.createElement('canvas'); c.width = W; c.height = W / 2; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, W, W / 2);
    return { px: g.getImageData(0, 0, W, W / 2).data, ratio: img.naturalWidth / img.naturalHeight };
  }
  function readSettings(text) { let o; try { o = JSON.parse(text); } catch { throw Error('That settings file is not valid JSON.'); } const plates = Array.isArray(o) ? o : o.plates; if (!Array.isArray(plates)) throw Error('That file has no plate settings in it.'); return { o, plates }; }
  function takeSettings(o) {       // sliders, read defensively: the file may be hand-edited
    const pick = (from, base, names) => { const r = { ...base }; if (from) for (const n of names) { const s = Object.values(SLIDERS).flatMap(x => x[1]).find(x => x[0] === n); if (Number.isFinite(from[n])) r[n] = s ? C.clamp(from[n], s[2], s[3]) : Math.abs(Math.floor(from[n])); } return r; };
    set = pick(o.settings || o, set, Object.keys(C.DEFAULTS)); gen = pick(o.generator && Number.isFinite(o.generator.land) && !Number.isFinite(o.generator.crust) ? { ...o.generator, crust: Math.round(o.generator.land / .7) } : o.generator, gen, ['seed', 'large', 'small', 'variety', 'rough', 'shaping', 'crust', 'history']); if (o.generator) { gen.steps = !!o.generator.steps; gen.grow = !!o.generator.grow; }
    return Array.isArray(o.flips) ? o.flips.filter(f => /^#[0-9a-f]{6}\|#[0-9a-f]{6}$/.test(f)) : [];
  }
  const some = l => l.slice(0, 6).join(', ') + (l.length > 6 ? ` and ${l.length - 6} more` : '');
  function report(m, total, extra = '') {
    return `${extra}Motions matched for ${m.matched} of ${total} plates.${m.close.length ? ` ${m.close.length} matched by nearest colour.` : ''}${m.noSettings.length ? ` No settings for ${some(m.noSettings)}.` : ''}${m.noShape.length ? ` In the file but not on the map: ${some(m.noShape)}.` : ''}`;
  }
  $('upPlates').onchange = e => {
    const files = [...e.target.files]; e.target.value = ''; const js = files.find(f => /json/.test(f.type) || /\.json$/i.test(f.name)), im = files.find(f => f !== js); if (!im) return js && loadJson(js);
    step(`Reading ${im.name}…`, async fresh => {
      const W = +ui.detail, s = js && readSettings(await js.text()), { px, ratio } = await pixels(im, W), f = await job('flat', { px, W }); if (!f.colours.length) throw Error('No flat colours found in that image.');
      const crust = resample(world.crust, W), on = f.outline.map(o => !o); if (!on.some(Boolean)) on.fill(true);
      let b = await job('build', { cand: f.cand, on, crust, W }); if (!fresh()) return false;
      const m = C.matchPlates(C.platesFrom(f.colours, on.map(o => !o), b.geo.centre), s ? s.plates : world.plates, b.geo.centre), fl = s ? takeSettings(s.o) : world.flips;
      const flags = m.plates.map(p => p.isPlate); if (flags.join() !== on.join()) { if (!flags.some(Boolean)) throw Error('The settings file says none of these colours is a plate.'); b = await job('build', { cand: f.cand, on: flags, crust, W }); if (!fresh()) return false; }
      sel = -1; land({ cand: f.cand, crust, plates: C.oneReference(m.plates, b.geo.area), flips: fl, W, made: false }, b); commit();
      const lead = `${flags.filter(Boolean).length} plates read. ${Math.abs(ratio - 2) > .03 ? `The image is ${ratio.toFixed(2)}:1 and was stretched to 2:1. ` : ''}`;
      return s || m.matched ? report(m, f.colours.length, lead) : lead + 'They have starting motions: tap one to change it.';
    });
  };
  const loadJson = file => step('Reading settings…', async fresh => {
    const { o, plates } = readSettings(await file.text()), flips = takeSettings(o); let w = world, r = null;
    if (o.made && o.generator && world.made) { const W = o.grid === 2048 ? 2048 : 1024; r = await job('make', { gen, W, set, crust: resample(world.crust, W) }); if (!fresh()) return false; w = { cand: r.cand, crust: r.crust, plates: r.plates, W, made: true }; }
    const centre = (r ? r.geo : geo).centre, m = C.matchPlates(w.plates, plates, centre); if (!m.matched) throw Error('None of the colours in that file is on this map.');
    sel = -1; if (!await show({ ...w, plates: C.oneReference(m.plates, (r ? r.geo : geo).area), flips }, fresh)) return false; classify(); commit(); return report(m, w.plates.length, r && !(o.version >= 4) ? 'This file is from before plate edges were redrawn, so shapes differ. ' : gen.grow && !(o.version >= 5) ? 'This file is from before continents were grown by crust share, so the continents differ; plate shapes are the same. ' : '');
  });
  $('upJson').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadJson(f); };
  $('upCrust').onchange = e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    step(`Reading ${file.name}…`, async fresh => {
      const W = world.W, { px } = await pixels(file, W), f = await job('flat', { px, W }); if (!fresh()) return false; if (!f.colours.length) throw Error('No flat colours found in that image.');
      // Clear pixels are ocean. Outlines take the colour beside them.
      const cells = Uint8Array.from(f.cand, (c, i) => px[i * 4 + 3] < 128 ? 254 : c === C.NONE || f.outline[c] ? C.NONE : c); C.fill(cells, C.grid(W));
      const real = f.colours.map((_, i) => i).filter(i => !f.outline[i]).slice(0, 12), blue = real.map(i => { const [r, g, b] = C.rgb(f.colours[i]); return b > r + 12 && b >= g - 10; }), clear = cells.includes(254), n = blue.filter(Boolean).length;
      const sure = clear || (n > 0 && n < real.length), small = real.reduce((a, i) => f.share[i] < f.share[a] ? i : a, real[0]);
      landPick = { cells, ids: real, colours: real.map(i => f.colours[i]), sure, land: real.map((i, j) => clear && !n ? true : sure ? !blue[j] : i === small) }; return useLand(fresh);
    });
  };
  const useLand = fresh => { const on = new Uint8Array(256); landPick.ids.forEach((i, j) => on[i] = landPick.land[j] ? 1 : 0); return setCrust(landPick.cells.map(c => on[c]), fresh); };
  $('landPick').addEventListener('change', e => { landPick.land[e.target.dataset.c] = e.target.checked; step('', useLand); });

  // ---- files out -------------------------------------------------------------
  let store = null; try { if (window.claude && window.claude.use) store = window.claude.use('downloads').catch(() => null); } catch { /* not published */ }
  async function give(name, data, type) {
    const d = store && await store; if (d) return d.save({ filename: name, data: new Blob([data], { type }) });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
  }
  const settingsFile = () => JSON.stringify({ app: 'plate-lab', version: 5, made: world.made, grid: world.W, generator: gen, settings: set, flips: world.flips, plates: world.plates.map(({ key, name, pole, rate, reference, isPlate }) => ({ key, name, pole, rate, reference, isPlate })) }, null, 1);
  const slug = c => TYPES[c].toLowerCase().replace(/[^a-z]+/g, '-');
  let saving = false;
  async function saveFile(fn) {
    if (saving || !world) return; saving = true; $('saved').textContent = 'Drawing…'; await new Promise(r => setTimeout(r, 30));
    try { const n = await fn(); $('saved').textContent = `Saved ${n}.`; } catch (e) { console.error(e); $('saved').textContent = 'Not saved. ' + (e && e.message || ''); } saving = false; draw();
  }
  $('size').innerHTML = [['grid', 'Same as the grid, exact cells'], [2048, '2048 × 1024'], [4096, '4096 × 2048'], [8192, '8192 × 4096']].filter(s => s[0] === 'grid' || (view && s[0] <= view.maxSize)).map(s => `<option value="${s[0]}">${s[1]}</option>`).join('');
  $('size').onchange = e => { ui.size = e.target.value; save(); }; const size = () => ui.size === 'grid' ? world.W : +ui.size;
  $('exports').innerHTML = FILES.map(([k, t, d]) => `<div class="exp"><div><strong>${t}</strong><p>${d}</p></div><button type="button" data-k="${k}" aria-label="Save ${t}">Save</button></div>`).join('');
  const CLIMS = ['koppen', 'temp', 'rain'], climPng = async (k, w) => { const m = await climate(true); if (!m) throw Error('Run the world first: climate needs a world that has run.'); view.setClimate(m[k], m.CW, m.CH); try { return await view.png('climate', w, ui.mask); } finally { climate(); } };
  $('exports').addEventListener('click', e => { const k = e.target.dataset.k; if (k) saveFile(async () => { await give(k + '.png', CLIMS.includes(k) ? await climPng(k, size()) : await view.png(k, size(), ui.mask), 'image/png'); return k + '.png'; }); });
  $('saveJson').onclick = () => saveFile(async () => { await give('plate-settings.json', settingsFile(), 'application/json'); return 'plate-settings.json'; });
  $('expAll').onclick = () => saveFile(async () => {
    const files = [], w = size(), has = new Float64Array(12); cls.pairs.forEach(q => q.km.forEach((v, i) => has[i] += v));
    for (const k of [...world.crust.includes(1) ? ['plates', 'crust', 'arrows'] : ['plates', 'arrows'], ...world.rock ? ['relief', 'sutures', 'age', 'rock', 'cratons'] : [], ...world.slabs && world.slabs.length ? ['mantle'] : [], ...world.rock ? CLIMS : []]) files.push({ name: k + '.png', data: CLIMS.includes(k) ? await climPng(k, w) : await view.png(k, w, ui.mask) });
    for (let c = 0; c < 10; c++) { const bits = c === 9 ? 7 << 9 : 1 << c, km = c === 9 ? has[9] + has[10] + has[11] : has[c]; if (!(ui.mask & bits) || !km) continue; $('saved').textContent = `Drawing ${TYPES[c].toLowerCase()}…`; for (const k of ['lines', 'zones']) files.push({ name: `${k}-${slug(c)}.png`, data: await view.png(k, w, ui.mask & bits) }); }
    files.push({ name: 'plate-settings.json', data: new TextEncoder().encode(settingsFile()) }); await give('plate-lab.zip', C.zip(files), 'application/zip'); return `plate-lab.zip with ${files.length} files`;
  });

  // ---- remembering ------------------------------------------------------------
  let saveT;
  function save() { clearTimeout(saveT); saveT = setTimeout(store2, 600); }
  // The world is kept in the browser's database (IndexedDB): binary, and
  // room for fine detail and every rock layer. Browser storage (the old
  // place, a few MB) is only a fallback where the database is not allowed.
  const DB = (() => {
    let open;
    const db = () => open ||= new Promise((ok, no) => { const r = indexedDB.open('plate-lab', 1); r.onupgradeneeded = () => r.result.createObjectStore('state'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const req = (mode, f) => db().then(d => new Promise((ok, no) => { const tx = d.transaction('state', mode), r = f(tx.objectStore('state')); tx.oncomplete = () => ok(r.result); tx.onerror = tx.onabort = () => no(tx.error); }));
    return { get: k => req('readonly', s => s.get(k)), put: (k, v) => req('readwrite', s => s.put(v, k)) };
  })();
  const saved = () => ({ v: 4, gen, set, ui: { ...ui, tab: undefined }, sim, world: { W: world.W, made: world.made, plates: world.plates, flips: world.flips, cand: world.cand, crust: world.crust, time: world.time, dives: world.dives, slabs: world.slabs, goal: world.goal && world.goal.of === world.crust ? { cc: world.goal.cc, dry: world.goal.dry } : undefined, rock: world.rock } });
  function store2() {
    if (!world) return; const s = saved();
    DB.put('world', s).then(() => { if (localStorage.getItem(STORE)) localStorage.removeItem(STORE); }).catch(() => {
      try { const w = s.world; localStorage.setItem(STORE, JSON.stringify({ ...s, world: { ...w, cand: C.pack(w.cand), crust: C.pack(w.crust), rock: w.rock && Object.fromEntries(Object.entries(w.rock).map(([k, a]) => [k, C.pack(a)])) } })); } catch { /* private mode or full: carry on */ }
    });
  }
  addEventListener('pagehide', store2);
  async function recall() {
    try { const s = await DB.get('world'); if (s && s.v >= 4 && s.world && s.world.cand) return { ...s, world: { ...s.world, goal: s.world.rock && s.world.goal ? { ...s.world.goal, of: s.world.crust } : undefined } }; } catch { /* no database: try browser storage */ }
    try { const s = JSON.parse(localStorage.getItem(STORE)), w = s.world, N = w.W * w.W / 2, cand = C.unpack(w.cand, N), crust = C.unpack(w.crust, N); if (!cand || !crust) return null;
      let rock = null; try { if (w.rock) {
        if (s.v >= 4) { const T = { thick: Uint8Array, age: Uint16Array, terr: Uint16Array, oro: Uint16Array, kind: Uint8Array, base: Uint8Array, cover: Uint8Array }; rock = Object.fromEntries(Object.entries(T).filter(([k]) => w.rock[k]).map(([k, A]) => [k, C.unpack(w.rock[k], N, A)])); }
        else {
          // Saved before full-length ages: ages were in 2 Myr steps up to 508
          // Myr, continents had none and there were no rock types.
          const old = { thick: C.unpack(w.rock.thick, N), age: C.unpack(w.rock.age, N), oro: C.unpack(w.rock.oro, N), terr: C.unpack(w.rock.terr, N, Uint16Array) };
          if (!Object.values(old).some(a => !a)) { rock = C.newRock(N); rock.thick.set(old.thick); rock.terr.set(old.terr); for (let i = 0; i < N; i++) { rock.age[i] = old.age[i] * 2; rock.oro[i] = old.oro[i] === 255 ? C.NEV : old.oro[i] * 2; } C.guessAges(rock, C.grid(w.W)); }
        }
        if (rock && Object.values(rock).some(a => !a)) rock = null; } } catch { rock = null; }
      if (rock && !w.sea) for (let i = 0; i < N; i++) crust[i] = rock.terr[i] && rock.thick[i] >= C.SEA ? 1 : 0;     // saved before thin crust lay under the sea
      return { ...s, world: { ...w, cand, crust, rock: rock || undefined, time: rock ? w.time : undefined, dives: rock ? w.dives : undefined, goal: rock && w.goal ? { ...w.goal, of: crust } : undefined } }; } catch { return null; } }

  if (!view) say('This browser cannot draw the globe: it needs WebGL 2.');
  else {
    view.onrestore = draw; addEventListener('resize', () => { draw(); readout(); });
    globalThis.lab = { get world() { return world; }, get geo() { return geo; }, get cls() { return cls; }, view, core: C, goTo, zoom, recall, store2 };     // for tests and the console
    (async () => {
    const s = await recall();
    if (s && s.ui.keepCrust === false) s.world.crust.fill(0);     // saved when continents were still made up
    if (s) { delete s.ui.keepCrust; if (s.gen.land !== undefined && s.gen.crust === undefined) s.gen.crust = Math.round(s.gen.land / .7); for (const k in gen) if (s.v >= 3 || !['variety', 'shaping'].includes(k) || s.gen[k] !== 60) gen[k] = s.gen[k] ?? gen[k]; set = { ...set, ...s.set }; sim = { ...sim, ...s.sim }; if (sim.sutureRift === false) sim.heal = 0; delete sim.sutureRift; ui = { ...ui, ...s.ui, tab: ui.tab, show: { ...ui.show, ...s.ui.show } }; }
    if (ui.flat) cam.lat = 0; $('size').value = ui.size; if (!$('size').value) $('size').value = ui.size = 'grid'; panel();
    if (s) step('Opening your world…', async fresh => { if (!await show(s.world, fresh)) return false; commit(); }); else make();
    })();
  }
}
