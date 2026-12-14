/* Plate boundary lab: all the maths, none of the page.
 *
 * Everything lives in one factory so the same code can run on the page, in a
 * worker (built from PlateCore.toString(), so it also works from file://) and
 * in Node tests. Nothing in here may touch the DOM.
 *
 * Grid: flat 2:1, W a power of two, row 0 at the north pole. Neighbours wrap in
 * longitude and cross the poles. Unit vectors: x = 0N 0E, z = north.
 */
function PlateCore() {
  'use strict';
  const KM = 6371, CM = 6.371e8, D = Math.PI / 180, NONE = 255, PI = Math.PI;

  // ---- vectors -------------------------------------------------------------
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const norm = a => scale(a, 1 / (len(a) || 1));
  /** norm() without Math.hypot's overflow care, for hot loops. */
  const unit = a => { const m = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]); return scale(a, 1 / (m || 1)); };
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const vec = (lat, lon) => {
    lat *= D; lon *= D;
    return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  };
  const latlon = v => ({ lat: Math.asin(clamp(v[2], -1, 1)) / D, lon: Math.atan2(v[1], v[0]) / D });
  const east = p => norm(Math.abs(p[2]) > 1 - 1e-12 ? [0, 1, 0] : [-p[1], p[0], 0]);
  const north = p => cross(p, east(p));
  const at3 = (a, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
  /** Angle between unit vectors; accurate for tiny angles, unlike acos. */
  const angle = (a, b) => 2 * Math.asin(clamp(len(sub(a, b)) / 2, 0, 1));
  /** Rotate v about unit axis k by t radians. */
  const rotate = (v, k, t) => {
    const c = Math.cos(t), s = Math.sin(t), x = cross(k, v), d = dot(k, v) * (1 - c);
    return [v[0] * c + x[0] * s + k[0] * d, v[1] * c + x[1] * s + k[1] * d, v[2] * c + x[2] * s + k[2] * d];
  };

  // ---- motion --------------------------------------------------------------
  // Stored as Euler pole + rate (deg/Myr). omega is rad/yr, velocity cm/yr.
  const poleOmega = (pole, rate) => scale(vec(pole.lat, pole.lon), rate * D / 1e6);
  const omega = p => p.reference || !p.isPlate ? [0, 0, 0] : poleOmega(p.pole, p.rate);
  const velocity = (w, p) => scale(cross(w, p), CM);
  const toPole = w => {
    const m = len(w);
    return m ? { pole: latlon(norm(w)), rate: m / D * 1e6 } : { pole: { lat: 90, lon: 0 }, rate: 0 };
  };
  const bearing = (v, p) => (Math.atan2(dot(v, east(p)), dot(v, north(p))) / D + 360) % 360;
  /** Editing view of a motion at centre c. Spin is the turn about c itself, so
   *  heading + speed + spin holds exactly what pole + rate holds. */
  function toHeading(pole, rate, c) {
    const w = poleOmega(pole, rate || 1e-9), v = velocity(w, c);
    return { heading: bearing(v, c), speed: rate ? len(v) : 0, spin: rate ? dot(w, c) / D * 1e6 : 0 };
  }
  function fromHeading({ heading, speed, spin = 0 }, c) {
    const a = heading * D, v = add(scale(north(c), Math.cos(a)), east(c), Math.sin(a)), u = cross(c, v);
    const w = add(scale(u, speed / CM), c, spin * D / 1e6);
    return len(w) ? toPole(w) : { pole: latlon(u), rate: 0 };   // keep the heading at speed 0
  }
  /** Make plate i the still one. Every other motion is re-expressed relative to
   *  it, so no boundary changes. */
  function setReference(plates, i) {
    const w0 = omega(plates[i]);
    return plates.map((p, j) => {
      if (j === i) return { ...p, reference: true, pole: { lat: 90, lon: 0 }, rate: 0 };
      if (!len(w0)) return { ...p, reference: false, ...(p.reference ? { rate: 0 } : {}) };
      return { ...p, reference: false, ...toPole(sub(omega(p), w0)) };
    });
  }
  /** 0 pulls apart, 1 pushes together, 2 slides past, 3 too slow. */
  function motionType(open, slide, slow, band) {
    if (Math.hypot(open, slide) < slow) return 3;
    const a = Math.atan2(Math.abs(slide), open) / D;
    return a < 90 - band ? 0 : a > 90 + band ? 1 : 2;
  }

  // ---- grid ----------------------------------------------------------------
  const grids = new Map();
  function grid(W) {
    if (grids.has(W)) return grids.get(W);
    const H = W / 2, N = W * H, M = W - 1, half = W / 2, last = N - W;
    const cLat = new Float64Array(H), sLat = new Float64Array(H), cLon = new Float64Array(W), sLon = new Float64Array(W);
    for (let y = 0; y < H; y++) { const a = (90 - (y + .5) / H * 180) * D; cLat[y] = Math.cos(a); sLat[y] = Math.sin(a); }
    for (let x = 0; x < W; x++) { const a = ((x + .5) / W * 360 - 180) * D; cLon[x] = Math.cos(a); sLon[x] = Math.sin(a); }
    const g = {
      W, H, N, cLat, sLat, cLon, sLon, cell: PI * KM / H,
      right: i => (i & ~M) | ((i + 1) & M),
      left: i => (i & ~M) | ((i - 1) & M),
      up: i => i >= W ? i - W : (i + half) & M,
      down: i => i < last ? i + W : last | ((i + half) & M),
      pos: i => { const y = (i / W) | 0, x = i & M, c = cLat[y]; return [c * cLon[x], c * sLon[x], sLat[y]]; },
      index: p => {
        const x = ((Math.atan2(p[1], p[0]) / PI + 1) * half) | 0, y = ((.5 - Math.asin(clamp(p[2], -1, 1)) / PI) * H) | 0;
        return Math.min(H - 1, y) * W + (x & M);
      }
    };
    grids.set(W, g);
    return g;
  }

  /** Spread labels into every NONE cell from its neighbours. Returns the share filled. */
  function fill(lab, g) {
    if (!lab.includes(NONE)) return 0;
    const q = new Int32Array(g.N); let h = 0, t = 0;
    for (let i = 0; i < g.N; i++) if (lab[i] !== NONE) q[t++] = i;
    const known = t;
    if (!t) return 1;
    while (h < t) {
      const i = q[h++], l = lab[i];
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? g.right(i) : k === 1 ? g.left(i) : k === 2 ? g.up(i) : g.down(i);
        if (lab[j] === NONE) { lab[j] = l; q[t++] = j; }
      }
    }
    return 1 - known / g.N;
  }

  /** Connected pieces of equal label: id per cell, and label + true area (share of sphere) per piece. */
  function pieces(lab, g) {
    const id = new Int32Array(g.N).fill(-1), q = new Int32Array(g.N), label = [], area = [], M = g.W - 1;
    let tot = 0; for (let y = 0; y < g.H; y++) tot += g.cLat[y] * g.W;
    for (let s = 0; s < g.N; s++) {
      if (id[s] >= 0) continue;
      const l = lab[s], n = label.length; let h = 0, t = 0, a = 0;
      q[t++] = s; id[s] = n;
      while (h < t) {
        const i = q[h++], o = i & ~M; a += g.cLat[(i / g.W) | 0]; let j = o | ((i + 1) & M);
        if (id[j] < 0 && lab[j] === l) { id[j] = n; q[t++] = j; }
        j = o | ((i - 1) & M); if (id[j] < 0 && lab[j] === l) { id[j] = n; q[t++] = j; }
        j = i >= g.W ? i - g.W : g.up(i); if (id[j] < 0 && lab[j] === l) { id[j] = n; q[t++] = j; }
        j = i + g.W < g.N ? i + g.W : g.down(i); if (id[j] < 0 && lab[j] === l) { id[j] = n; q[t++] = j; }
      }
      label.push(l); area.push(a / tot);
    }
    return { id, label, area };
  }

  // ---- boundaries ----------------------------------------------------------
  // One record per cell that touches another plate, so each line is seen from
  // both sides. The normal points from the cell's own plate (a) toward b.
  const DISC = [];
  for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) if (x * x + y * y <= 17) DISC.push([x, y]);

  function boundaries(lab, g) {
    const { W, H, N, cLat, sLat, cLon, sLon, cell } = g, M = W - 1;
    const I = [], A = [], B = [], P = [], Q = [], L = [], nD = DISC.length, dx = new Int32Array(nD), dy = Int32Array.from(DISC, d => d[1]); let dRow = -1;
    const disc = y => {        // disc offsets for row y, at equal ground distance in x and y
      if (y === dRow) return; dRow = y; const st = Math.min(1 / cLat[y], W / 12);
      for (let m = 0; m < nD; m++) dx[m] = Math.round(DISC[m][0] * st);
    };
    const cnt = new Int32Array(256), sx = new Float64Array(256), sy = new Float64Array(256), sz = new Float64Array(256), seen = [];
    for (let i = 0; i < N; i++) {
      const a = lab[i], r = lab[(i & ~M) | ((i + 1) & M)], l = lab[(i & ~M) | ((i - 1) & M)], u = lab[g.up(i)], d = lab[g.down(i)];
      if (r === a && l === a && u === a && d === a) continue;
      const y = (i / W) | 0, x = i & M, p = [cLat[y] * cLon[x], cLat[y] * sLon[x], sLat[y]];
      disc(y); seen.length = 0;
      for (let m = 0; m < nD; m++) {
        let yy = y + dy[m], xx = x + dx[m];
        if (yy < 0) { yy = -1 - yy; xx += W / 2; } else if (yy >= H) { yy = 2 * H - 1 - yy; xx += W / 2; }
        xx &= M;
        const v = lab[yy * W + xx]; if (v === a) continue;
        if (!cnt[v]) seen.push(v);
        cnt[v]++; sx[v] += cLat[yy] * cLon[xx] - p[0]; sy[v] += cLat[yy] * sLon[xx] - p[1]; sz[v] += sLat[yy] - p[2];
      }
      let b = -1, bc = 0;
      for (const v of seen) if (cnt[v] > bc) { bc = cnt[v]; b = v; }
      if (b < 0) b = r !== a ? r : l !== a ? l : u !== a ? u : d;
      let n = [sx[b], sy[b], sz[b]];
      for (const v of seen) cnt[v] = sx[v] = sy[v] = sz[v] = 0;
      n = unit(add(n, p, -dot(n, p)));
      if (!(n[0] || n[1] || n[2])) n = east(p);
      // How far the smoothed line lies from this cell's centre: same cubic
      // B-spline edge as the shader draws, so zones and lines agree.
      const E = east(p), No = cross(p, E);
      let f = 0, gx = 0, gy = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const ro = oy < 0 ? g.up(i) : oy > 0 ? g.down(i) : i, wy = oy ? 1 / 6 : 2 / 3, hy = oy * -.5;
        for (let ox = -1; ox <= 1; ox++) {
          const v = lab[ox < 0 ? g.left(ro) : ox > 0 ? g.right(ro) : ro], s = v === a ? 1 : v === b ? -1 : 0;
          const wx = ox ? 1 / 6 : 2 / 3; f += s * wx * wy; gx += s * ox * .5 * wy; gy += s * wx * hy;
        }
      }
      const gr = Math.hypot(gx / (cell * Math.max(cLat[y], .02)), gy / cell);
      const off = clamp(gr ? f / gr : 0, 0, cell) / KM;
      const e = Math.abs(dot(n, E)), nn = Math.abs(dot(n, No));
      I.push(i); A.push(a); B.push(b); Q.push(n[0], n[1], n[2]);
      const c = unit(add(p, n, off)); P.push(c[0], c[1], c[2]);
      // True length from the stair-step faces projected on the normal; halved,
      // because the other side counts the same line again.
      L.push((((r !== a) + (l !== a)) * cell * e + ((u !== a) + (d !== a)) * cell * cLat[y] * nn) / 2);
    }
    // Cells next to each other on one line should agree on its direction, or the
    // type flickers wherever the motion is close to a limit. Average along it.
    const at = new Int32Array(N).fill(-1); I.forEach((i, k) => at[i] = k);
    let nrm = Float32Array.from(Q);
    for (let pass = 0; pass < 2; pass++) {
      const out = new Float32Array(nrm.length);
      for (let k = 0; k < I.length; k++) {
        const y = (I[k] / W) | 0, x = I[k] & M, ak = A[k], bk = B[k]; let s0 = 0, s1 = 0, s2 = 0; disc(y);
        for (let m = 0; m < nD; m++) {
          let yy = y + dy[m], xx = x + dx[m];
          if (yy < 0) { yy = -1 - yy; xx += W / 2; } else if (yy >= H) { yy = 2 * H - 1 - yy; xx += W / 2; }
          const j = at[yy * W + (xx & M)], o = j * 3; if (j < 0) continue;
          if (A[j] === ak && B[j] === bk) { s0 += nrm[o]; s1 += nrm[o + 1]; s2 += nrm[o + 2]; } else if (A[j] === bk && B[j] === ak) { s0 -= nrm[o]; s1 -= nrm[o + 1]; s2 -= nrm[o + 2]; }
        }
        const p = at3(P, k); let s = [s0, s1, s2]; s = unit(add(s, p, -dot(s, p))); if (!(s[0] || s[1] || s[2])) s = at3(nrm, k); out[k * 3] = s[0]; out[k * 3 + 1] = s[1]; out[k * 3 + 2] = s[2];
      }
      nrm = out;
    }
    return { n: I.length, i: Int32Array.from(I), a: Uint8Array.from(A), b: Uint8Array.from(B), p: Float32Array.from(P), nrm, len: Float32Array.from(L) };
  }

  /** Nearest source for every cell: index and distance in km. With labels, a
   *  cell only sees sources on its own plate. Sweeps, so near-linear time.
   *  Cells further than `most` km from a source may be left out (K = -1). */
  function nearest(src, pos, g, lab, most = 4 * KM) {
    const { W, H, N, cLat, sLat, cLon, sLon } = g, K = new Int32Array(N).fill(-1), M = W - 1, L = lab || new Uint8Array(N);
    const far = Math.fround(most >= PI * KM ? 9 : (2 * Math.sin(Math.min(PI, most / KM) / 2)) ** 2), best = new Float32Array(N).fill(far);
    for (let k = 0; k < src.length; k++) { const p = g.pos(src[k]), e = sub(p, at3(pos, k)); K[src[k]] = k; best[src[k]] = dot(e, e); }
    // Offer a cell the source its neighbour holds, if that one is nearer. Most
    // offers are the source it already has, so callers test for that first.
    const offer = (i, k, c, x, z) => {
      const o = k * 3, a = c * cLon[x] - pos[o], b = c * sLon[x] - pos[o + 1], e = z - pos[o + 2], d = a * a + b * b + e * e;
      if (d < best[i]) { best[i] = d; K[i] = k; }
    };
    const row = (y, from) => {        // from: start of the row just done, shifted half a turn across a pole
      const o = y * W, across = from < 0 || from >= N, f = across ? o : from, h = across ? W / 2 : 0, turn = W + W / 8, c = cLat[y], z = sLat[y];
      for (let x = 0; x < W; x++) {
        const i = o + x, l = L[i], u = x + h, j = f + (u & M), j1 = f + ((u - 1) & M), j2 = f + ((u + 1) & M); let k = K[j];
        if (k >= 0 && k !== K[i] && L[j] === l) offer(i, k, c, x, z);
        k = K[j1]; if (k >= 0 && k !== K[i] && L[j1] === l) offer(i, k, c, x, z);
        k = K[j2]; if (k >= 0 && k !== K[i] && L[j2] === l) offer(i, k, c, x, z);
      }
      for (let s = 1, k = K[o], l = L[o]; s < turn; s++) { const x = s & M, i = o + x, m = L[i]; if (k >= 0 && k !== K[i] && l === m) offer(i, k, c, x, z); k = K[i]; l = m; }
      for (let s = turn, p = o + ((turn + 1) & M), k = K[p], l = L[p]; s > 0; s--) { const x = s & M, i = o + x, m = L[i]; if (k >= 0 && k !== K[i] && l === m) offer(i, k, c, x, z); k = K[i]; l = m; }
    };
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < H; y++) row(y, (y - 1) * W);
      for (let y = H - 1; y >= 0; y--) row(y, (y + 1) * W);
    }
    for (let c = 0; c < N; c++) best[c] = K[c] < 0 ? 2e4 : 2 * KM * Math.asin(Math.min(1, Math.sqrt(best[c]) / 2));
    return { K, dist: best };
  }

  /** Points where three or more plates meet. */
  function junctions(lab, B, g) {
    const { W, H } = g, M = W - 1, raw = [];
    for (let k = 0; k < B.n; k++) {
      const i = B.i[k], y = (i / W) | 0, x = i & M, st = Math.min(1 / g.cLat[y], W / 12), s = [];
      for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) {
        let yy = y + oy, xx = x + Math.round(ox * st);
        if (yy < 0) { yy = -1 - yy; xx += W / 2; } else if (yy >= H) { yy = 2 * H - 1 - yy; xx += W / 2; }
        const l = lab[yy * W + (xx & M)]; if (!s.includes(l)) s.push(l);
      }
      if (s.length > 2) raw.push({ p: g.pos(i), plates: s });
    }
    raw.sort((a, b) => b.plates.length - a.plates.length);
    const out = [], near = 4 * D;
    for (const r of raw) {
      const j = out.find(o => angle(o.p, r.p) < near);
      if (!j) out.push({ p: r.p, sum: r.p.slice(), plates: r.plates });
      else if (r.plates.length === j.plates.length && angle(j.p, r.p) < near / 2) j.sum = add(j.sum, r.p);
    }
    return out.map(o => ({ p: norm(o.sum), plates: o.plates }));
  }

  /** Everything that depends on plate shapes only. `on[c]` false = not a plate. */
  function geometry(cand, on, W, most) {
    const g = grid(W), { cLon, sLon } = g, lab = new Uint8Array(g.N), n = on.length;
    for (let i = 0; i < g.N; i++) { const c = cand[i]; lab[i] = c < n && on[c] ? c : NONE; }
    const gap = fill(lab, g); if (gap === 1) return null;
    const s = new Float64Array(n * 3), area = new Float64Array(n); let tot = 0;
    for (let y = 0, i = 0; y < g.H; y++) {
      const c = g.cLat[y], z = c * g.sLat[y];
      for (let x = 0; x < W; x++, i++) { const l = lab[i], t = l * 3; s[t] += c * c * cLon[x]; s[t + 1] += c * c * sLon[x]; s[t + 2] += z; area[l] += c; tot += c; }
    }
    const B = boundaries(lab, g), { K, dist } = nearest(B.i, B.p, g, lab, most);
    return { W, lab, gap, B, K, dist, area: area.map(a => a / tot), centre: Array.from({ length: n }, (_, l) => { const v = at3(s, l); return len(v) > 1e-9 ? norm(v) : [1, 0, 0]; }), junctions: junctions(lab, B, g) };
  }

  // ---- crust ---------------------------------------------------------------
  /** Crust beside each boundary cell, read 80-240 km in on either side rather
   *  than on the line. Bit 0: own side is continent; bit 1: the other side is. */
  function crustSides(B, lab, crust, g) {
    const out = new Uint8Array(B.n);
    for (let k = 0; k < B.n; k++) {
      const p = at3(B.p, k), n = at3(B.nrm, k);
      for (let s = 0; s < 2; s++) {
        let v = 0, c = 0; const want = s ? B.b[k] : B.a[k];
        for (const d of [80, 160, 240]) { const i = g.index(norm(add(p, n, (s ? d : -d) / KM))); if (lab[i] === want) { v += crust[i] ? 1 : -1; c++; } }
        if (!c) v = crust[g.index(norm(add(p, n, (s ? 30 : -30) / KM)))] ? 1 : -1;
        if (v > 0) out[k] |= 1 << s;
      }
    }
    return out;
  }
  /** Shelf depth map, 0-255: full at the coast, zero at the shelf edge. Coasts
   *  on a plate boundary get a narrow shelf, quiet coasts a wide one. */
  function shelf(crust, dist, g, quiet = 260, active = 70) {
    const src = [], pos = [], out = new Uint8Array(g.N);
    for (let i = 0; i < g.N; i++) if (crust[i] && !(crust[g.right(i)] && crust[g.left(i)] && crust[g.up(i)] && crust[g.down(i)])) { src.push(i); const p = g.pos(i); pos.push(p[0], p[1], p[2]); }
    if (!src.length) return out;      // only the shelf's own width matters
    const { K, dist: d } = nearest(src, Float32Array.from(pos), g, null, quiet * 1.5);
    for (let i = 0; i < g.N; i++) {
      if (crust[i]) { out[i] = 255; continue; }
      if (K[i] < 0) continue;
      const t = clamp((dist[src[K[i]]] - 150) / 300, 0, 1), w = active + (quiet - active) * t;
      out[i] = 255 * clamp(1 - (d[i] - g.cell / 2) / w, 0, 1);
    }
    return out;
  }

  // ---- classification and zones -------------------------------------------
  const DEFAULTS = { slow: 1, band: 30, ridge: 50, trench: 50, arc: 200, rift: 200, collision: 600, faint: 2 };
  const pairKey = (a, b) => a < b ? a * 256 + b : b * 256 + a;

  /** Type, strength and zone shape for every boundary cell. Fast enough to run
   *  on every frame of a drag. Type code = motion * 3 + crust pair (0 ocean-
   *  ocean, 1 ocean-continent, 2 continent-continent).
   *  zone holds 4 floats per cell: code, strength 0-1, width km, arc km. */
  function classify(geo, plates, sides, set, flips = []) {
    const { B } = geo, n = B.n, s = { ...DEFAULTS, ...set }, W = plates.map(omega);
    const code = new Uint8Array(n), open = new Float32Array(n), slide = new Float32Array(n), speed = new Float32Array(n), role = new Uint8Array(n), zone = new Float32Array(n * 4);
    const pairs = new Map(), ridges = new Map();
    for (let k = 0; k < n; k++) {
      const a = B.a[k], b = B.b[k], o = k * 3, wa = W[a], wb = W[b];
      const w0 = (wb[0] - wa[0]) * CM, w1 = (wb[1] - wa[1]) * CM, w2 = (wb[2] - wa[2]) * CM;
      const p0 = B.p[o], p1 = B.p[o + 1], p2 = B.p[o + 2], n0 = B.nrm[o], n1 = B.nrm[o + 1], n2 = B.nrm[o + 2];
      const v0 = w1 * p2 - w2 * p1, v1 = w2 * p0 - w0 * p2, v2 = w0 * p1 - w1 * p0;
      const vn = v0 * n0 + v1 * n1 + v2 * n2;
      const vt = v0 * (p1 * n2 - p2 * n1) + v1 * (p2 * n0 - p0 * n2) + v2 * (p0 * n1 - p1 * n0);
      const m = motionType(vn, vt, s.slow, s.band), cp = (sides[k] & 1) + (sides[k] >> 1), sp = Math.hypot(vn, vt);
      open[k] = vn; slide[k] = vt; speed[k] = sp; code[k] = m * 3 + cp;
      const key = pairKey(a, b); let q = pairs.get(key);
      if (!q) pairs.set(key, q = { a: Math.min(a, b), b: Math.max(a, b), km: new Float64Array(12), total: 0, max: 0, age: [0, 0], oo: 0, dives: -1, flipped: false, k });
      q.km[code[k]] += B.len[k]; q.total += B.len[k]; if (sp > q.max) { q.max = sp; q.k = k; }
      if (code[k] === 3) q.oo++;
      if (m === 0 && !(k & 3)) { let r = ridges.get(a); if (!r) ridges.set(a, r = []); r.push(o); }
    }
    // Ocean under ocean: the older floor dives. Age is estimated as distance to
    // the nearest ridge on the same plate; a plate with no ridge is oldest.
    const age = (k, plate) => {
      const r = ridges.get(plate); if (!r) return 1e4;
      const o = k * 3; let d = 9;
      for (const j of r) { const x = B.p[o] - B.p[j], y = B.p[o + 1] - B.p[j + 1], z = B.p[o + 2] - B.p[j + 2], e = x * x + y * y + z * z; if (e < d) d = e; }
      return Math.sqrt(d) * KM;
    };
    for (let k = 0; k < n; k++) if (code[k] === 3) {
      const q = pairs.get(pairKey(B.a[k], B.b[k])); if (q.oo > 12 && (k & 3)) continue;
      q.age[0] += age(k, q.a); q.age[1] += age(k, q.b);
    }
    pairs.forEach((q, key) => {
      if (!q.oo) return;
      const d = q.age[0] - q.age[1];
      q.flipped = flips.includes(key);
      const first = Math.abs(d) > 1 ? d > 0 : geo.area[q.a] >= geo.area[q.b];
      q.dives = first !== q.flipped ? q.a : q.b;
    });
    for (let k = 0; k < n; k++) {
      const m = (code[k] / 3) | 0, land = sides[k] & 1, o = k * 4, sp = speed[k], normal = land ? s.rift : s.ridge;
      let st = .25 + .75 * Math.min(1, sp / 8), w = normal / 2, arc = 0;
      if (m === 1) {
        if (code[k] === 5) w = s.collision * (.5 + Math.min(1.2, sp / 6)) / 2;
        else {
          const dives = code[k] === 4 ? !land : pairs.get(pairKey(B.a[k], B.b[k])).dives === B.a[k];
          role[k] = dives ? 1 : 2;
          if (dives) w = s.trench; else { arc = s.arc; w = arc * 1.5; }
        }
      } else if (m === 3) { w = normal * s.faint / 2; st = .18; }
      zone[o] = code[k]; zone[o + 1] = st; zone[o + 2] = w; zone[o + 3] = arc;
    }
    return { code, open, slide, speed, role, zone, pairs, omega: W };
  }

  /** Things a worldbuilder should know about. Each has a point to look at. */
  function warnings(geo, plates, cls, crust) {
    const g = grid(geo.W), out = [], { B } = geo, nb = new Map(), name = i => plates[i].name;
    cls.pairs.forEach(q => { if (q.total < 400) return; for (const [a, b] of [[q.a, q.b], [q.b, q.a]]) nb.set(a, (nb.get(a) || []).concat(b)); });
    nb.forEach((l, a) => { if (l.length === 1 && geo.area[a] < geo.area[l[0]]) out.push({ kind: 'lone', p: geo.centre[a], text: `${name(a)} touches only ${name(l[0])}. A plate needs two neighbours to last.` }); });
    for (const j of geo.junctions) if (j.plates.length > 3) out.push({ kind: 'junction', p: j.p, text: `${j.plates.length} plates meet at one point: ${j.plates.map(name).join(', ')}. Real ones split into triple junctions.` });
    // Walk back along the diving plate's own path from each trench until land.
    const hit = new Map();
    for (let k = 0; k < B.n; k++) {
      if (cls.role[k] !== 1 || k % 4) continue;
      const a = B.a[k], b = B.b[k], rel = sub(cls.omega[a], cls.omega[b]), m = len(rel), axis = scale(rel, 1 / m), p = at3(B.p, k);
      const v = cls.speed[k]; if (-cls.open[k] < .3) continue;
      const step = 60 / KM / Math.max(.05, v / CM / m);
      for (let s = 1; s <= 33; s++) {
        const q = rotate(p, axis, -step * s), i = g.index(q); if (geo.lab[i] !== a) break;
        if (crust[i]) { const myr = s * 6 / v, key = a * 256 + b, h = hit.get(key); if (!h || myr < h.myr) hit.set(key, { a, b, myr, p: q }); break; }
      }
    }
    [...hit.values()].sort((x, y) => x.myr - y.myr).forEach(h => out.push({ kind: 'collision', p: h.p, text: `Continent on ${name(h.a)} reaches the trench with ${name(h.b)} in about ${h.myr < 10 ? Math.max(1, Math.round(h.myr)) : Math.round(h.myr / 5) * 5} million years: a collision is coming.` }));
    return out;
  }

  // ---- generator -----------------------------------------------------------
  function rng(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const gap2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  function hsl(h, s, l) {
    const a = s * Math.min(l, 1 - l), f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return [f(0), f(8), f(4)];
  }
  /** n flat colours, every two at least 30 apart so an image can tell them apart. */
  function palette(n) {
    const out = [], L = [.56, .68, .44, .62], S = [.42, .5, .36, .3];
    for (let i = 0; out.length < n; i++) { const c = hsl((i * 137.5 + 12) % 360, S[i % 4], L[i % 4]), min = i < 900 ? 900 : 200; if (out.every(o => gap2(o, c) >= min)) out.push(c); }
    return out.map(hex);
  }
  const plateName = i => 'Plate ' + (i < 26 ? String.fromCharCode(65 + i) : i + 1);
  const randomPoint = r => { const z = r() * 2 - 1, t = r() * 2 * PI, q = Math.sqrt(1 - z * z); return [q * Math.cos(t), q * Math.sin(t), z]; };
  function spread(r, n, tries) {
    const S = [];
    for (let i = 0; i < n; i++) {
      let bp, bd = -1;
      for (let k = 0; k < tries; k++) { const c = randomPoint(r); let m = 9; for (const s of S) m = Math.min(m, angle(c, s)); if (m > bd) { bd = m; bp = c; } }
      S.push(bp);
    }
    return S;
  }

  /** Smooth value noise on the sphere, -1 to 1, at f waves per radian. */
  function noise(p, f, off, seed) {
    let x = p[0] * f + off, y = p[1] * f + off, z = p[2] * f + off; const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z); x -= X; y -= Y; z -= Z;
    const a0 = Math.imul(X, 73856093) ^ seed, a1 = Math.imul(X + 1, 73856093) ^ seed, b0 = Math.imul(Y, 19349663), b1 = Math.imul(Y + 1, 19349663), c0 = Math.imul(Z, 83492791), c1 = Math.imul(Z + 1, 83492791);
    const u = x * x * (3 - 2 * x), v = y * y * (3 - 2 * y), w = z * z * (3 - 2 * z);
    const p00 = corner(a0 ^ b0 ^ c0), p10 = corner(a0 ^ b1 ^ c0), p01 = corner(a0 ^ b0 ^ c1), p11 = corner(a0 ^ b1 ^ c1);
    const q00 = p00 + (corner(a1 ^ b0 ^ c0) - p00) * u, q10 = p10 + (corner(a1 ^ b1 ^ c0) - p10) * u, q01 = p01 + (corner(a1 ^ b0 ^ c1) - p01) * u, q11 = p11 + (corner(a1 ^ b1 ^ c1) - p11) * u;
    const r0 = q00 + (q10 - q00) * v, r1 = q01 + (q11 - q01) * v; return r0 + (r1 - r0) * w;
  }
  function corner(h) { h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d); h = Math.imul(h ^ h >>> 12, 0x297a2d39); return ((h ^ h >>> 15) >>> 0) / 2147483648 - 1; }
  /** Outline of a small plate as a width above (and below) the old boundary:
   *  straight runs between a few uneven corners. Each end is either pointed or
   *  cut off by a slanting fault. Returns a test: is (x along, h across) inside? */
  function microShape(q, half, wide, atTrench) {
    const edge = (w, e0, e1) => {
      const n = 2 + Math.floor(q() * 2), pts = [[-1, e0 * w]];
      for (let i = 0; i < n; i++) pts.push([-1 + 2 * (i + .75 + .5 * q()) / (n + 1), w * (.72 + .56 * q())]);
      pts.push([1, e1 * w]); return pts;
    };
    const at = (pts, x) => { for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [a, b] = [pts[i - 1], pts[i]]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); } return 0; };
    const end = () => q() < (atTrench ? .55 : .25) ? 0 : .45 + .4 * q(), share = .35 + .3 * q(), slant = (q() - .5) * 1.1;
    const one = edge(wide, end(), end()), up = edge(wide * share, end(), end()), down = edge(wide * (1 - share), end(), end());
    return (x, h, both) => { const s = (x + slant * h) / half; if (s < -1 || s > 1) return false; return both ? h < at(up, s) && -h < at(down, s) : h < at(one, s); };
  }

  /** Largest piece of each plate only; merge one-neighbour and tiny plates.
   *  Relabels lab in place, returns the kept original labels in order. */
  function cleanup(lab, n, g) {
    const pc = pieces(lab, g), top = new Int32Array(n).fill(-1);
    pc.label.forEach((l, c) => { if (top[l] < 0 || pc.area[c] > pc.area[top[l]]) top[l] = c; });
    for (let i = 0; i < g.N; i++) if (pc.id[i] !== top[lab[i]]) lab[i] = NONE;
    fill(lab, g);
    const T = new Float64Array(n * n), area = new Float64Array(n), to = Array.from({ length: n }, (_, i) => i); let tot = 0;
    for (let i = 0, M = g.W - 1; i < g.N; i++) {
      const c = g.cLat[(i / g.W) | 0], a = lab[i], b = lab[(i & ~M) | ((i + 1) & M)], d = lab[i + g.W < g.N ? i + g.W : g.down(i)]; area[a] += c; tot += c;
      if (a !== b) { T[a * n + b] += g.cell; T[b * n + a] += g.cell; }
      if (a !== d) { T[a * n + d] += g.cell * c; T[d * n + a] += g.cell * c; }
    }
    for (;;) {
      let l = -1, host = -1, alive = 0; for (let a = 0; a < n; a++) if (area[a]) alive++;
      if (alive <= 2) break;
      for (let a = 0; a < n && l < 0; a++) {
        if (!area[a]) continue;
        let real = 0, big = -1; for (let b = 0; b < n; b++) { const t = T[a * n + b]; if (t > 450) real++; if (t > 0 && (big < 0 || t > T[a * n + big])) big = b; }
        if (big >= 0 && ((real <= 1 && area[a] <= area[big]) || area[a] / tot < 1.5e-4)) { l = a; host = big; }
      }
      if (l < 0) break;
      for (let b = 0; b < n; b++) { const t = T[l * n + b]; T[l * n + b] = T[b * n + l] = 0; if (b !== host) { T[host * n + b] += t; T[b * n + host] += t; } }
      area[host] += area[l]; area[l] = 0; for (let a = 0; a < n; a++) if (to[a] === l) to[a] = host;
    }
    const keep = [], map = new Uint8Array(n); for (let a = 0; a < n; a++) if (area[a]) { map[a] = keep.length; keep.push(a); }
    for (let i = 0; i < g.N; i++) lab[i] = map[to[lab[i]]];
    return keep;
  }

  const GEN = { seed: 20261213, large: 8, small: 6, variety: 85, rough: 50, shaping: 90, steps: false };

  /** Plates and motions only. Crust never comes from here, and does not change
   *  the shapes, so a seed always gives the same plates. */
  function generate(opt, W, set) {
    const o = { ...GEN, ...opt }, g = grid(W), { N, H } = g, r = rng(o.seed), n = o.large, va = o.variety / 100, ro = o.rough / 100, shp = o.shaping / 100;
    const S = spread(r, n, 12), Z = S.map(() => r()).sort((x, y) => y - x).map(x => va * .45 * x ** 3);
    // Bend the space the plates are drawn in, with a few long waves.
    const ph = Array.from({ length: 6 }, () => r() * 6.28), A1 = .18 * ro, A2 = .035 * ro;
    const warp = p => unit([
      p[0] + A1 * Math.sin(2.3 * p[1] + 1.7 * p[2] + ph[0]) + A2 * Math.sin(7 * p[2] + ph[3]),
      p[1] + A1 * Math.sin(2.1 * p[2] + 1.3 * p[0] + ph[1]) + A2 * Math.sin(7.5 * p[0] + ph[4]),
      p[2] + A1 * Math.sin(2.5 * p[0] + 1.9 * p[1] + ph[2]) + A2 * Math.sin(6.5 * p[1] + ph[5])]);
    // Plate 0 is the still reference, and is kept the largest below.
    const motion = S.map((_, i) => { if (!i) return { pole: { lat: 90, lon: 0 }, rate: 0 }; const p = randomPoint(r), rate = .15 + .85 * r(); return { pole: latlon(p), rate }; });
    const om = motion.map(m => poleOmega(m.pole, m.rate));
    // Motion shaping: longer across the motion, shorter along it.
    const ax = S.map((s, i) => { const v = velocity(om[i], s), sp = len(v), m = sp < .05 ? east(s) : norm(v); return { s, m, k: cross(s, m), a: sp < .05 ? 1 : 1 + shp * 1.6 * Math.min(1, sp / 6) }; });
    const dist = (x, y, z, j) => {
      const { s, m, k, a } = ax[j], d = x * s[0] + y * s[1] + z * s[2]; if (d <= .02) return 50 - Z[j];
      const u = (x * m[0] + y * m[1] + z * m[2]) / d * a, v = (x * k[0] + y * k[1] + z * k[2]) / d / a; return .5 * (u * u + v * v) - Z[j];
    };
    // The plate nearest to a point. Starts from the last answer, which is nearly
    // always right, and drops most others on a cheap lower bound.
    const X9 = Float64Array.from(ax.flatMap(({ s, m, k }) => [...s, ...m, ...k])), AA = Float64Array.from(ax, v => v.a), low = AA.map(a => .5 * Math.min(a * a, 1 / (a * a))); let last = 0;
    const own = (x, y, z) => {
      let b = last, bd = dist(x, y, z, b);
      for (let j = 0, o = 0; j < n; j++, o += 9) {
        if (j === last) continue;
        const d = x * X9[o] + y * X9[o + 1] + z * X9[o + 2]; let e;
        if (d <= .02) { if (bd < 40) continue; e = 50 - Z[j]; } else {
          if (low[j] * (1 - d * d) > (bd + Z[j]) * d * d + 1e-6) continue;
          const a = AA[j], u = (x * X9[o + 3] + y * X9[o + 4] + z * X9[o + 5]) / d * a, v = (x * X9[o + 6] + y * X9[o + 7] + z * X9[o + 8]) / d / a; e = .5 * (u * u + v * v) - Z[j];
        }
        if (e < bd || (e === bd && j < b)) { bd = e; b = j; }
      }
      return last = bd < 99 ? b : 0;        // out of reach of every plate: goes to the first
    };
    // Bent positions, worked out only for the cells that turn out to need one.
    const Q = new Float32Array(N * 3), has = new Uint8Array(N);
    const bend = i => { if (has[i]) return; has[i] = 1; const q = warp(g.pos(i)), o = i * 3; Q[o] = q[0]; Q[o + 1] = q[1]; Q[o + 2] = q[2]; };
    const owner = i => { bend(i); return own(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]); };
    for (let t = 0; t < 40; t++) {      // coarse check that the reference is the largest
      const a = new Float64Array(n);
      for (let y = 4; y < H; y += 8) for (let x = 4; x < W; x += 8) a[owner(y * W + x)] += g.cLat[y];
      if (a[0] > Math.max(...a.slice(1)) * 1.08) break;
      Z[0] += .02;
    }
    // Draw every 8th row and column, then fill each square whose whole rim is
    // one plate. Only squares with an edge in them are worked out cell by cell.
    const raw = new Uint8Array(N).fill(NONE), M = W - 1;
    for (let y = 0; y < H; y++) { const every = y < 4 || y >= H - 4 || y % 8 === 4, o = y * W; for (let x = every ? 0 : 4; x < W; x += every ? 1 : 8) raw[o + x] = owner(o + x); }
    for (let y = 4; y < H - 4; y += 8) for (let x = 4; x < W; x += 8) {
      const o = y * W, l = raw[o + x]; let same = true;
      for (let t = 0; t <= 8 && same; t++) same = raw[o + (x + t & M)] === l && raw[o + 8 * W + (x + t & M)] === l && raw[o + t * W + x] === l && raw[o + t * W + (x + 8 & M)] === l;
      for (let v = 1; v < 8; v++) for (let u = 1; u < 8; u++) { const i = o + v * W + (x + u & M); raw[i] = same ? l : owner(i); }
    }

    // Classify once, to know where trenches and ridges are and what dives.
    const reach = 6.5 * D * KM, geo = geometry(raw, S.map(() => true), W, reach * 1.3), { B, K } = geo;
    const c0 = classify(geo, motion.map((m, i) => ({ ...m, reference: !i, isPlate: true })), new Uint8Array(B.n), set);
    const band = ((set && set.band) ?? DEFAULTS.band) * D, info = new Map(), lab = Uint8Array.from(raw), table = [];
    const pairInfo = (a, b) => {
      const key = pairKey(a, b); if (info.has(key)) return info.get(key);
      const P = norm(sub(om[Math.max(a, b)], om[Math.min(a, b)])), e1 = norm(cross(P, Math.abs(P[2]) < .9 ? [0, 0, 1] : [1, 0, 0])), q = rng(o.seed * 31 + key);
      const v = { P, e1, e2: cross(P, e1), arc: (9 + 9 * q()) * D, off: q(), amp: (1.2 + 1.8 * q()) * D * .7, step: (1.6 + 1.2 * q()) * D, got: new Map(), rnd(n) { let t = this.got.get(n); if (t === undefined) this.got.set(n, t = rng(Math.imul(o.seed + key, 2654435) + n * 7919 | 0)()); return t; } };
      info.set(key, v); return v;
    };
    // Distances in the plate diagram are not true distances, so measure how
    // fast each pair's field changes and size the roughness in real degrees.
    const side = (i, a, b) => { bend(i); const x = Q[i * 3], y = Q[i * 3 + 1], z = Q[i * 3 + 2]; return dist(x, y, z, a) - dist(x, y, z, b); }, steep = new Map();
    for (let i = 0; i < N; i += 7) {
      const k = K[i], d = geo.dist[i] / KM; if (k < 0 || d < .015 || d > .06) continue;
      const key = pairKey(B.a[k], B.b[k]); let q = steep.get(key); if (!q) steep.set(key, q = [0, 0]); q[0] += Math.abs(side(i, B.a[k], B.b[k])); q[1] += d;
    }
    const ragged = p => .03 * noise(p, 7, 5, o.seed) + .019 * noise(p, 16, 9, o.seed) + .012 * noise(p, 36, 13, o.seed) + .006 * noise(p, 80, 21, o.seed);
    for (let i = 0; i < N; i++) {
      const k = K[i]; if (k < 0 || geo.dist[i] > reach) continue;
      const a = B.a[k], b = B.b[k], t = a * n + b, polar = Math.abs(g.sLat[(i / W) | 0]) > .978; let push = 0, v = table[t];
      if (!v) { const q = steep.get(pairKey(a, b)); v = table[t] = { ...pairInfo(a, b), rag: ro * 2 * (q ? q[0] / q[1] : 1) }; }
      const step = o.steps && c0.code[k] === 0 && !polar, gap = step ? 0 : side(i, a, b);
      // Most cells are too far in for any push to reach. ragged() stays under .067.
      if (!step && gap + .068 * v.rag + (c0.role[k] && !polar ? v.amp : 0) <= 0) continue;
      const p = g.pos(i);
      if (step) {   // ridge steps, ocean floor only
        // Short ridge pieces of uneven length, each facing the motion squarely,
        // joined by faults that run along it. Every piece also sits a little
        // off the line, so straight ridges step too.
        const th = angle(p, v.P), fi = Math.atan2(dot(p, v.e2), dot(p, v.e1)), edge = n => (n + .5 * v.rnd(n)) * v.step; let n = Math.floor(th / v.step); if (th < edge(n)) n--; else if (th >= edge(n + 1)) n++;
        const t = (edge(n) + edge(n + 1)) / 2, f = fi + (v.rnd(n + 500) - .5) * .9 * v.step / Math.max(.2, Math.sin(t));
        const q = warp(add(add(scale(v.P, Math.cos(t)), v.e1, Math.sin(t) * Math.cos(f)), v.e2, Math.sin(t) * Math.sin(f)));
        if (dist(q[0], q[1], q[2], a) > dist(q[0], q[1], q[2], b)) lab[i] = b;
        continue;
      }
      if (c0.role[k] && !polar) {       // trench: the side on top bulges into the side that dives
        const th = angle(p, v.P), u = ((th / v.arc + v.off) % 1) * 2 - 1, taper = clamp((-c0.open[k] / c0.speed[k] - Math.sin(band)) / .25, 0, 1);
        push = v.amp * (1 - u * u) * taper * (c0.role[k] === 1 ? 1 : -1);
      }
      if (ro) push += ragged(p) * v.rag * (a < b ? 1 : -1);
      if (push > 0 && gap + push > 0) lab[i] = b;
    }

    // Microplates on fast trenches (about 3 in 4) and fast ridges, off the poles.
    const conv = [], ridge = [], micro = [];
    for (let k = 0; k < B.n; k++) {
      if (Math.abs(B.p[k * 3 + 2]) > .94) continue;
      const m = (c0.code[k] / 3) | 0; if (m === 1 && c0.speed[k] > 1.5) conv.push(k); else if (m === 0 && c0.speed[k] > 2.5) ridge.push(k);
    }
    const near = Array.from({ length: B.n }, (_, k) => at3(B.p, k)), placed = [];
    for (let j = 0; j < o.small; j++) {
      const q = rng(o.seed * 977 + j + 1), atTrench = (q() < .75 && conv.length > 0) || !ridge.length, pool = atTrench ? conv : ridge; if (!pool.length) break;
      // True size: many small ones, a few as large as Cocos or the Caribbean.
      const km2 = 7e5 * Math.exp(va * (3.6 * q() ** 1.4 - 1.35)), aspect = atTrench ? 1.7 + 1.8 * q() : 1.2 + q();
      const wide = Math.sqrt(km2 / (.72 * aspect)) / KM, half = wide * aspect / 2;      // radians: across, and half of along
      let k = -1; for (let t = 0; t < 24 && k < 0; t++) { const c = pool[Math.floor(q() * pool.length)]; if (placed.every(m => angle(m.c, near[c]) > (m.half + half) * .9)) k = c; }
      if (k < 0) continue;
      const c = near[k], nr = at3(B.nrm, k), tg = cross(c, nr), A = B.a[k], Z2 = B.b[k], id = n + micro.length;
      const flatten = p => { const t = angle(p, c), f = t / Math.max(1e-9, Math.sin(t)); return [dot(p, tg) * f, dot(p, nr) * f]; };
      const shape = microShape(q, half, wide, atTrench);
      // Behind a trench the plate breaks off one side, mostly the side on top.
      // At a ridge it usually takes a piece of both.
      const top = c0.role[k] === 1 ? 1 : c0.role[k] === 2 ? -1 : q() < .5 ? 1 : -1, side = atTrench ? (q() < .7 ? top : -top) : q() < .6 ? 0 : top;

      // The old boundary as a curve y(x) beside this spot, so edges run along it.
      const bins = 24, reachX = half * 1.5, sum = new Float64Array(bins), cnt = new Float64Array(bins);
      for (let m = 0; m < B.n; m++) {
        if (!((B.a[m] === A && B.b[m] === Z2) || (B.a[m] === Z2 && B.b[m] === A)) || dot(near[m], c) < .6) continue;
        const [x, y] = flatten(near[m]), i = Math.floor((x / reachX + 1) / 2 * bins); if (i >= 0 && i < bins && Math.abs(y) < half) { sum[i] += y; cnt[i]++; }
      }
      const line = Array.from(sum, (v, i) => cnt[i] ? v / cnt[i] : null), mid = bins / 2;
      for (let i = mid; i < bins; i++) line[i] ??= i > mid ? line[i - 1] : 0;
      for (let i = mid - 1; i >= 0; i--) line[i] ??= line[i + 1];
      const curve = x => { const t = clamp((x / reachX + 1) / 2 * bins - .5, 0, bins - 1.001), i = Math.floor(t); return line[i] + (line[i + 1] - line[i]) * (t - i); };

      const reach = Math.hypot(half * 1.3, wide * 1.6), cut = Math.cos(Math.min(1.2, reach)), la = Math.asin(c[2]);
      // Edge detail sized to this plate: three octaves, down to a few cells.
      const f1 = 1 / (wide * .95), rag = wide * (.03 + .16 * ro), off = j * 17.3, seed = o.seed + j * 101 | 0;
      const wob = (p, s) => noise(p, f1, off + s, seed) + .5 * noise(p, f1 * 2.3, off + s, seed) + .28 * noise(p, f1 * 5.1, off + s, seed);
      const only = side ? (side > 0 ? Z2 : A) : -1;        // at a trench, the trench itself stays the edge
      for (let y = 0; y < H; y++) {
        if (Math.abs(Math.asin(g.sLat[y]) - la) > reach) continue;
        for (let x = 0; x < W; x++) {
          const i = y * W + x, l = lab[i]; if (only >= 0 ? l !== only : l !== A && l !== Z2) continue;
          const e = g.cLat[y], p0 = e * g.cLon[x], p1 = e * g.sLon[x], p2 = g.sLat[y]; if (p0 * c[0] + p1 * c[1] + p2 * c[2] < cut) continue;
          const p = [p0, p1, p2], [u, v] = flatten(p); if (Math.abs(v - curve(u)) > wide * 1.8) continue;
          const X = u + rag * wob(p, 0), h = v - curve(u) + rag * wob(p, 40);
          if (shape(X, side ? h * side : h, !side)) lab[i] = id;
        }
      }
      placed.push({ c, half });
      const centre = norm(add(c, nr, side * wide * .5)), spin = q() < .6, rate = spin ? .8 + 1.7 * q() : .4 + 1.6 * q(), at = spin ? scale(centre, q() < .5 ? -1 : 1) : randomPoint(q);
      micro.push({ pole: latlon(at), rate });
    }
    const all = motion.concat(micro), col = palette(all.length), keep = cleanup(lab, all.length, g); let mi = 0;
    let plates = keep.map(l => ({ key: col[l], name: l < n ? plateName(l) : 'Microplate ' + (++mi), colour: col[l], ...all[l], reference: l === 0, isPlate: true }));
    const area = new Float64Array(plates.length); for (let i = 0; i < N; i++) area[lab[i]] += g.cLat[(i / W) | 0];
    const big = area.indexOf(Math.max(...area)); if (!plates[big].reference) plates = setReference(plates, big);
    return { cand: lab, plates };
  }

  // ---- images --------------------------------------------------------------
  /** Split an RGBA grid into flat colours. Exact colours stay exact; soft edges
   *  and compression noise are folded into the nearest flat colour. */
  function flatColours(px, g) {
    const N = g.N, cnt = new Map(), un = c => [c >> 16, c >> 8 & 255, c & 255], at = i => px[i * 4] << 16 | px[i * 4 + 1] << 8 | px[i * 4 + 2];
    for (let i = 0; i < N; i++) if (px[i * 4 + 3] >= 128) { const c = at(i); cnt.set(c, (cnt.get(c) || 0) + 1); }
    const list = [...cnt].sort((a, b) => b[1] - a[1]), clean = list.length <= 80, cols = [];
    for (const [c, k] of list) { if (k < Math.max(6, N * (clean ? 4e-5 : 5e-4)) || cols.length >= 80) break; const v = un(c); if (cols.every(o => gap2(o, v) >= (clean ? 1 : 700))) cols.push(v); }
    const cand = new Uint8Array(N).fill(NONE), memo = new Map();
    for (let i = 0; i < N; i++) {
      if (px[i * 4 + 3] < 128) continue; const c = at(i); let b = memo.get(c);
      if (b === undefined) { b = NONE; let bd = 3600; const v = un(c); cols.forEach((o, j) => { const d = gap2(o, v); if (d < bd) { bd = d; b = j; } }); memo.set(c, b); }
      cand[i] = b;
    }
    // Outlines: long but nowhere deep. Area against (greatest depth)^2 tells
    // them from small round plates, which a plain edge count does not.
    const depth = new Uint16Array(N), q = new Int32Array(N), area = new Float64Array(cols.length), deep = new Float64Array(cols.length); let h = 0, t = 0;
    for (let i = 0; i < N; i++) { const c = cand[i]; if (c === NONE) continue; area[c]++; if (cand[g.right(i)] !== c || cand[g.left(i)] !== c || cand[g.up(i)] !== c || cand[g.down(i)] !== c) { depth[i] = 1; q[t++] = i; } }
    while (h < t) {
      const i = q[h++], c = cand[i], d = depth[i]; if (d > deep[c]) deep[c] = d;
      for (let k = 0; k < 4; k++) { const j = k === 0 ? g.right(i) : k === 1 ? g.left(i) : k === 2 ? g.up(i) : g.down(i); if (!depth[j] && cand[j] === c) { depth[j] = d + 1; q[t++] = j; } }
    }
    return { cand, colours: cols.map(hex), outline: cols.map((_, i) => cols.length > 2 && deep[i] > 0 && deep[i] < 8 && area[i] / deep[i] ** 2 > 60), share: cols.map((_, i) => area[i] / N) };
  }
  /** Plates for uploaded colours, with made-up but steady starting motions. */
  function platesFrom(colours, outline, centre) {
    return colours.map((c, i) => ({ key: c, name: plateName(i), colour: c, ...fromHeading({ heading: i * 67 % 360, speed: 2 + i % 5 }, centre[i]), reference: false, isPlate: !outline[i] }));
  }
  /** Copy saved settings onto plates by colour key: exact first, then the
   *  nearest colour if an app shifted it slightly. Reports what did not match. */
  function matchPlates(plates, saved, centre) {
    const num = (v, d) => v !== null && Number.isFinite(+v) ? +v : d;
    const read = s => {
      const key = String((s && (s.key || s.colour)) || '').toLowerCase(); if (!/^#[0-9a-f]{6}$/.test(key)) return null;
      const v = { key, name: s.name === undefined ? '' : String(s.name).slice(0, 60), reference: !!(s.reference ?? s.fixed), isPlate: (s.isPlate ?? s.on) !== false };
      if (s.mode === 'dir') v.dir = { heading: num(s.az, 0), speed: num(s.speed, 0) };     // v1 file
      else { v.pole = { lat: clamp(num(s.pole ? s.pole.lat : s.plat, 90), -90, 90), lon: num(s.pole ? s.pole.lon : s.plon, 0) }; v.rate = num(s.rate, 0); }
      return v;
    };
    const left = saved.map(read).filter(Boolean), out = plates.slice(), used = new Set(), close = [];
    const put = (i, s) => {
      const m = s.reference ? { pole: { lat: 90, lon: 0 }, rate: 0 } : s.dir ? fromHeading(s.dir, centre[i]) : { pole: s.pole, rate: s.rate };
      out[i] = { ...out[i], key: s.key, colour: s.key, name: s.name || out[i].name, isPlate: s.isPlate, reference: s.reference, ...m };
      used.add(i); left.splice(left.indexOf(s), 1);
    };
    for (const s of left.slice()) { const i = plates.findIndex(p => p.key === s.key); if (i >= 0 && !used.has(i)) put(i, s); }
    const maybe = [];
    for (const s of left) plates.forEach((p, i) => { const d = gap2(rgb(s.key), rgb(p.key)); if (!used.has(i) && d < 500) maybe.push([d, i, s]); });
    maybe.sort((a, b) => a[0] - b[0]).forEach(([, i, s]) => { if (!used.has(i) && left.includes(s)) { close.push(s.name || s.key); put(i, s); } });
    return { plates: out, matched: used.size, close, noSettings: plates.filter((p, i) => !used.has(i) && p.isPlate).map(p => p.key), noShape: left.map(s => s.name || s.key) };
  }
  /** Exactly one reference, and it is a plate. */
  function oneReference(plates, area) {
    let b = plates.findIndex(p => p.reference && p.isPlate);
    if (b >= 0) return plates.map((p, i) => p.reference && i !== b ? { ...p, reference: false, rate: 0 } : p);
    plates.forEach((p, i) => { if (p.isPlate && (b < 0 || area[i] > area[b])) b = i; });
    return b < 0 ? plates : setReference(plates, b);
  }

  // ---- files ---------------------------------------------------------------
  // Own PNG writer: exact bytes (a canvas may add noise or lose colour under low
  // alpha) and no canvas size limit, since rows arrive in strips.
  let crcT;
  function crc(b) {
    if (!crcT) { crcT = new Uint32Array(256); for (let n = 0; n < 256; n++) { let v = n; for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb88320 ^ v >>> 1 : v >>> 1; crcT[n] = v; } }
    let c = ~0; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ c >>> 8; return ~c >>> 0;
  }
  function join(a) { const o = new Uint8Array(a.reduce((s, b) => s + b.length, 0)); let p = 0; for (const b of a) { o.set(b, p); p += b.length; } return o; }
  async function encodePNG(w, h, strip, rows = 256) {
    const z = new CompressionStream('deflate'), wr = z.writable.getWriter(), got = new Response(z.readable).arrayBuffer(), L = w * 4; let prev = new Uint8Array(L);
    for (let y = 0; y < h; y += rows) {
      const n = Math.min(rows, h - y), s = await strip(y, n), out = new Uint8Array(n * (L + 1));
      for (let r = 0; r < n; r++) {      // "up" filter: flat maps become mostly zeros
        const o = r * (L + 1) + 1, q = r * L; out[o - 1] = 2;
        if (r) for (let i = 0; i < L; i++) out[o + i] = s[q + i] - s[q + i - L]; else for (let i = 0; i < L; i++) out[o + i] = s[i] - prev[i];
      }
      prev = s.slice((n - 1) * L, n * L); await wr.write(out);
    }
    wr.close();
    const chunk = (t, d) => { const b = new Uint8Array(d.length + 12), v = new DataView(b.buffer); v.setUint32(0, d.length); for (let i = 0; i < 4; i++) b[4 + i] = t.charCodeAt(i); b.set(d, 8); v.setUint32(d.length + 8, crc(b.subarray(4, d.length + 8))); return b; };
    const ih = new Uint8Array(13), v = new DataView(ih.buffer); v.setUint32(0, w); v.setUint32(4, h); ih[8] = 8; ih[9] = 6;
    return join([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', ih), chunk('sRGB', Uint8Array.of(0)), chunk('IDAT', new Uint8Array(await got)), chunk('IEND', new Uint8Array(0))]);
  }
  /** Store-only zip; PNGs are already compressed. */
  function zip(files) {
    const body = [], dir = []; let at = 0;
    for (const { name, data } of files) {
      const nm = new TextEncoder().encode(name), h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46)), sum = crc(data);
      h.setUint32(0, 0x04034b50, true); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true);
      for (const [v, o] of [[h, 4], [c, 6]]) { v.setUint16(o, 20, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, sum, true); v.setUint32(o + 14, data.length, true); v.setUint32(o + 18, data.length, true); v.setUint16(o + 22, nm.length, true); }
      c.setUint32(42, at, true); body.push(new Uint8Array(h.buffer), nm, data); dir.push(new Uint8Array(c.buffer), nm); at += 30 + nm.length + data.length;
    }
    const size = dir.reduce((s, b) => s + b.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
    return join([...body, ...dir, new Uint8Array(e.buffer)]);
  }
  /** Compact text for a label grid, to remember a world in the browser. */
  function pack(a) { let s = ''; for (let i = 0; i < a.length;) { let j = i; while (j < a.length && a[j] === a[i]) j++; s += a[i].toString(36) + '.' + (j - i).toString(36) + ' '; i = j; } return s; }
  function unpack(s, n) { const a = new Uint8Array(n); let i = 0; for (const r of s.split(' ')) { if (!r) continue; const [v, l] = r.split('.').map(x => parseInt(x, 36)); a.fill(v, i, i += l); } return i === n ? a : null; }

  return { KM, D, NONE, DEFAULTS, GEN, fill, vec, latlon, cross, dot, add, sub, scale, len, norm, angle, rotate, clamp, east, north, at3, omega, velocity, bearing, toHeading, fromHeading, setReference, oneReference, motionType, grid, pieces, geometry, crustSides, shelf, classify, warnings, pairKey, generate, rgb, flatColours, platesFrom, matchPlates, encodePNG, zip, pack, unpack };
}
globalThis.PlateCore = PlateCore;
