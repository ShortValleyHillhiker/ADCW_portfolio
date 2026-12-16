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
  /** An even mesh on the sphere, for deep time: Fibonacci points, every one
   *  covering the same area, so nothing is special about the poles. As many
   *  points as a grid of width W has cells at the equator. Each point keeps its
   *  six nearest; `lut` gives, for every cell of that grid, its nearest point. */
  const meshes = new Map();
  // Quick angles, good to a few thousandths of a radian: enough to pick where
  // a walk to the nearest point starts.
  const fastAtan = t => t * (PI / 4 + .273 * (1 - Math.abs(t)));
  const fastAtan2 = (y, x) => { const ax = Math.abs(x), ay = Math.abs(y); if (ax === 0 && ay === 0) return 0; let a = ax >= ay ? fastAtan(ay / ax) : PI / 2 - fastAtan(ax / ay); if (x < 0) a = PI - a; return y < 0 ? -a : a; };
  const fastAsin = z => fastAtan2(z, Math.sqrt(Math.max(0, 1 - z * z)));
  // Great-circle angle from a dot product of unit vectors, through the
  // chord: cheaper than acos and as exact for the short spans used here.
  const arcOf = d => { const c2 = Math.max(0, 2 - 2 * d), c = Math.sqrt(c2); return c < .5 ? c * (1 + c2 / 24 + 3 * c2 * c2 / 640) : 2 * Math.asin(Math.min(1, c / 2)); };
  function mesh(W) {
    if (meshes.has(W)) return meshes.get(W);
    const g = grid(W), N = Math.round(4 * g.H * g.H / PI), px = new Float64Array(N), py = new Float64Array(N), pz = new Float64Array(N), GA = PI * (3 - Math.sqrt(5));
    for (let i = 0; i < N; i++) { const z = 1 - (2 * i + 1) / N, r = Math.sqrt(1 - z * z), a = i * GA; px[i] = r * Math.cos(a); py[i] = r * Math.sin(a); pz[i] = z; }
    // A point's nearest neighbours are found a Fibonacci number of places away.
    const off = []; for (let k = 1; k <= 8; k++) off.push(k); for (let a = 8, b = 13; b < N; [a, b] = [b, a + b]) off.push(b);
    const adj = new Int32Array(N * 6), bd = new Float64Array(6);
    for (let i = 0; i < N; i++) {
      bd.fill(-9); const o = i * 6;
      for (const f of off) for (const j of [i - f, i + f]) {
        if (j < 0 || j >= N) continue; const d = px[i] * px[j] + py[i] * py[j] + pz[i] * pz[j]; if (d <= bd[5]) continue;
        let k = 5; while (k > 0 && bd[k - 1] < d) { bd[k] = bd[k - 1]; adj[o + k] = adj[o + k - 1]; k--; } bd[k] = d; adj[o + k] = j;
      }
    }
    // Then the points are renumbered along a space-filling (Morton) curve in
    // 3D, so points near each other on the sphere sit near each other in
    // memory: every loop over neighbours then reads from cache.
    {
      const spread = v => { v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249; };
      const q = v => Math.min(1023, (v + 1) * 512 | 0), key = new Float64Array(N);
      for (let i = 0; i < N; i++) key[i] = spread(q(px[i])) | spread(q(py[i])) << 1 | spread(q(pz[i])) << 2;
      const order = new Int32Array(N); for (let i = 0; i < N; i++) order[i] = i; order.sort((a, b) => key[a] - key[b] || a - b);
      const inv = new Int32Array(N); for (let r = 0; r < N; r++) inv[order[r]] = r;
      const X = px.slice(), Y = py.slice(), Z = pz.slice(), A = adj.slice();
      for (let r = 0; r < N; r++) { const i = order[r]; px[r] = X[i]; py[r] = Y[i]; pz[r] = Z[i]; for (let k = 0; k < 6; k++) adj[r * 6 + k] = inv[A[i * 6 + k]]; }
    }
    const walk = (x, y, z, c) => {
      let b = px[c] * x + py[c] * y + pz[c] * z;
      for (;;) { let n = -1; for (let k = c * 6, e = k + 6; k < e; k++) { const d = adj[k], v = px[d] * x + py[d] * y + pz[d] * z; if (v > b) { b = v; n = d; } } if (n < 0) return c; c = n; }
    };
    const lut = new Int32Array(g.N); let c = 0;
    for (let y = 0; y < g.H; y++) { c = y ? lut[(y - 1) * W] : 0; for (let x = 0; x < W; x++) { const i = y * W + x, cl = g.cLat[y]; c = walk(cl * g.cLon[x], cl * g.sLon[x], g.sLat[y], c); lut[i] = c; } }
    const half = W / 2, Mx = W - 1, H = g.H;
    const m = {
      N, W, px, py, pz, adj, lut, cell: Math.sqrt(4 * PI / N) * KM, walk,
      pos: c => [px[c], py[c], pz[c]],
      /** Nearest point to a unit vector. */
      locate: (x, y, z) => { const cx = ((fastAtan2(y, x) / PI + 1) * half | 0) & Mx, cy = Math.max(0, Math.min(H - 1, (.5 - fastAsin(z < -1 ? -1 : z > 1 ? 1 : z) / PI) * H | 0)); return walk(x, y, z, lut[cy * W + cx]); },
      /** Grid cell each point samples, to read a world's grids. */
      gridOf: c => g.index([px[c], py[c], pz[c]])
    };
    meshes.set(W, m);
    return m;
  }
  /** Connected pieces of equal labels on the mesh; areas as parts of the sphere.
   *  With `only`, just the pieces of that label (others keep id -1). */
  function piecesM(lab, m, only) {
    const { N, adj } = m, id = new Int32Array(N).fill(-1), q = new Int32Array(N), label = [], area = [];
    for (let s = 0; s < N; s++) {
      if (id[s] >= 0 || (only !== undefined && lab[s] !== only)) continue; const l = lab[s], n = label.length; let h = 0, t = 0; q[t++] = s; id[s] = n;
      while (h < t) { const i = q[h++]; for (let k = i * 6, e = k + 6; k < e; k++) { const j = adj[k]; if (id[j] < 0 && lab[j] === l) { id[j] = n; q[t++] = j; } } }
      label.push(l); area.push(t / N);
    }
    return { id, label, area };
  }
  /** For every point, the nearest source (index into src) reachable without
   *  leaving its label, and how far it is in km, out to `most` km. */
  /** A min-heap of (key, point) on typed arrays, grown as needed. */
  function heap() {
    let hk = new Float64Array(1024), hv = new Int32Array(1024), n = 0;
    return {
      get size() { return n; }, top: () => hk[0],
      push(k, v) {
        if (n === hk.length) { const a = new Float64Array(n * 2), b = new Int32Array(n * 2); a.set(hk); b.set(hv); hk = a; hv = b; }
        let i = n++; while (i > 0) { const j = (i - 1) >> 1; if (hk[j] <= k) break; hk[i] = hk[j]; hv[i] = hv[j]; i = j; } hk[i] = k; hv[i] = v;
      },
      pop() {
        const v = hv[0]; n--; const lk = hk[n], lv = hv[n];
        if (n) { let i = 0; for (;;) { let j = 2 * i + 1; if (j >= n) break; if (j + 1 < n && hk[j + 1] < hk[j]) j++; if (hk[j] >= lk) break; hk[i] = hk[j]; hv[i] = hv[j]; i = j; } hk[i] = lk; hv[i] = lv; }
        return v;
      }
    };
  }
  function nearestM(src, pos, m, lab, most) {
    const { N, adj, px, py, pz } = m, K = new Int32Array(N).fill(-1), dist = new Float64Array(N).fill(Infinity), done = new Uint8Array(N), H = heap(), push = (k, v) => H.push(k, v), pop = () => H.pop();
    for (let k = 0; k < src.length; k++) { const c = src[k], d = arcOf(px[c] * pos[k * 3] + py[c] * pos[k * 3 + 1] + pz[c] * pos[k * 3 + 2]) * KM; if (d < dist[c]) { dist[c] = d; K[c] = k; push(d, c); } }
    const list = [];
    while (H.size) {
      const d0 = H.top(), c = pop(); if (d0 > dist[c]) continue; if (d0 === dist[c] && !done[c]) { done[c] = 1; list.push(c); } const k = K[c], l = lab[c], x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
      for (let a = c * 6, e = a + 6; a < e; a++) {
        const j = adj[a]; if (lab[j] !== l) continue; const d = arcOf(px[j] * x + py[j] * y + pz[j] * z) * KM;
        if (d < dist[j] && d <= most) { dist[j] = d; K[j] = k; push(d, j); }
      }
    }
    // list: every point reached, nearest first.
    return { K, dist, list };
  }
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
  function classify(geo, plates, sides, set, flips = [], forced = null) {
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
      const f = forced ? forced.get(key) : undefined, first = f !== undefined ? f === q.a : Math.abs(d) > 1 ? d > 0 : geo.area[q.a] >= geo.area[q.b];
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

  const GEN = { seed: 20261213, large: 8, small: 6, variety: 85, rough: 50, shaping: 90, steps: false, grow: true, crust: 40, history: 400 };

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

  // ---- deep time -------------------------------------------------------------
  // Crust rides on particles, about one per grid cell, that each plate turns
  // rigidly about its pole. A coast, a suture or an old mountain root therefore
  // moves with its plate and is never redrawn: the grid is only rebuilt from the
  // particles to see what is where. Per particle: th crust thickness in km,
  // born when its crust formed (Myr: ocean floor at a ridge, continental crust
  // when it first became continental), te terrane (0 is ocean floor, else
  // one block of continent), oro when it last took part in mountain building,
  // kind its rock (ROCK below). A suture is wherever two terranes touch.
  const sub3 = sub;
  const SIM = { dt: 5, breakups: 1.5, arcs: 75, wear: 150, dock: .5, forces: 60, heal: 500 };
  const DEAD = 255, CONT = 35, OCEAN = 7, ARC_LAND = 20, SEA = 28, NEVER = -1e9, NEV = 65535;     // continental crust thinner than SEA km lies under shallow sea
  const PARTS = [['x', Float32Array], ['y', Float32Array], ['z', Float32Array], ['pl', Uint8Array], ['th', Float32Array], ['born', Float32Array], ['te', Uint16Array], ['oro', Float32Array], ['dy', Float32Array], ['kind', Uint8Array], ['kb', Uint8Array], ['cv', Float32Array], ['zb', Float32Array], ['zp', Int16Array], ['ze', Float32Array]];
  // Mantle swells: broad bulges of hot mantle, fixed to the deep Earth rather
  // than the plates. Each grows and fades over a few hundred Myr and drifts
  // slowly. A continent over a swell rides up to about 4 km of crust higher
  // (as southern Africa stands high). Sags come from sunken slabs (below).
  const SWELLS = (() => { const r = rng(90210), a = []; for (let k = 0; k < 14; k++) a.push({ c: randomPoint(r), ax: randomPoint(r), w: (12 + 14 * r()) * D, amp: Math.abs((r() < .5 ? -1 : 1) * (2 + 2 * r())), T: 250 + 300 * r(), ph: r() * 2 * PI, drift: (.04 + .08 * r()) * D }); return a; })();
  const swellField = t => { const F = new Float64Array(SWELLS.length * 5); SWELLS.forEach((s, j) => { const c = rotate(s.c, s.ax, s.drift * t); F.set([c[0], c[1], c[2], 2 / (s.w * s.w), s.amp * Math.sin(s.ph + 2 * PI * t / s.T)], j * 5); }); return F; };
  const swellAt = (F, x, y, z) => { let h = 0; for (let j = 0; j < F.length; j += 5) { const e = F[j + 3] * (1 - (F[j] * x + F[j + 1] * y + F[j + 2] * z)); if (e < 4) h += F[j + 4] * (Math.exp(-e) - .018); } return h; };
  // Mantle memory. Ocean floor that dives at a trench does not vanish: the
  // cold slab sinks through the mantle, fast at first, then slowly piles up
  // near its floor as a slab graveyard, warming over several hundred Myr.
  // Slabs are kept as blobs fixed in the mantle (which turns with the plates'
  // average motion, as plumes do). A blob spreads as it sinks and fades as it
  // warms. They act three ways: crust over sinking slabs is drawn down (as the
  // Farallon slab drew the North American interior under a seaway); plates
  // are pulled towards downwellings, which gathers continents into
  // supercontinents; and new plumes rise at the edges of old graveyards, as
  // Earth's big plumes rise at the edges of the hot piles that slabs push aside.
  const MC = mesh(64), MC_N = MC.N, coarseOf = new Map(), SLAB = { sag: 6, ref: 2, refY: .3, oldRef: 1.5, pull: 2.5 };
  const slabFade = a => 1.6 * Math.exp(-a / 60) + Math.exp(-a / 700), slabOld = a => Math.exp(-a / 700) * Math.min(1, a / 150), slabW = a => 450 + .7 * a;
  function slabField(S, now) {
    // v: all slabs, which drive the flow; vy: young slabs still sinking
    // through the upper mantle, narrow, which draw the crust down; vo: old
    // graveyards, at whose edges plumes rise.
    const v = new Float32Array(MC_N), vo = new Float32Array(MC_N), vy = new Float32Array(MC_N);
    for (const b of S.slabs) {
      const a = now - b.born, w = slabW(a), f = b.m * slabFade(a), fo = b.m * slabOld(a), fy = b.m * Math.exp(-a / 50), lim = Math.cos(Math.min(PI, 2.5 * w / KM)), [x, y, z] = b.p;
      for (let k = 0; k < MC_N; k++) { const d = MC.px[k] * x + MC.py[k] * y + MC.pz[k] * z; if (d < lim) continue; const a_ = arcOf(d) * KM / w, e = Math.exp(-a_ * a_); v[k] += f * e; vo[k] += fo * e; vy[k] += fy * e; }
    }
    return { v, vo, vy };
  }
  // The field at a point, smoothly, from its coarse cell and that cell's neighbours.
  function slabAt(v, x, y, z) {
    const k0 = MC.locate(x, y, z); let s = 0, t = 0;
    for (let j = -1; j < 6; j++) { const k = j < 0 ? k0 : MC.adj[k0 * 6 + j]; if (k < 0) continue; const d = MC.px[k] * x + MC.py[k] * y + MC.pz[k] * z, a_ = arcOf(d) * KM / 450, e = Math.exp(-a_ * a_); s += v[k] * e; t += e; }
    return t ? s / t : 0;
  }
  /** A small map of the mantle for the page: 128 by 64, r young slabs
   *  sinking now, g old graveyards, 0 to 255. */
  function mantleMap(slabs, time) {
    const S = { slabs: slabs || [] }, F = slabField(S, time || 0), out = new Uint8Array(128 * 64 * 2);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
      const [px, py, pz] = vec((.5 - (y + .5) / 64) * 180, ((x + .5) / 128 * 2 - 1) * 180), i = (y * 128 + x) * 2;
      out[i] = clamp(Math.round(slabAt(F.vy, px, py, pz) / SLAB.refY * 170), 0, 255); out[i + 1] = clamp(Math.round(slabAt(F.vo, px, py, pz) / SLAB.oldRef * 170), 0, 255);
    }
    return out;
  }
  function room(S, cap) { for (const [k, T] of PARTS) { const a = new T(cap); if (S[k]) a.set(S[k].subarray(0, S.n)); S[k] = a; } S.cap = cap; }
  /** Rotation matrix for turning about w (rad/Myr) for t Myr; null if still. */
  function turnBy(w, t) {
    const m = len(w), a = m * t; if (a < 1e-12) return null;
    const [x, y, z] = scale(w, 1 / m), c = Math.cos(a), s = Math.sin(a), v = 1 - c;
    return [c + x * x * v, x * y * v - z * s, x * z * v + y * s, y * x * v + z * s, c + y * y * v, y * z * v - x * s, z * x * v - y * s, z * y * v + x * s, c + z * z * v];
  }

  /** One terrane id per connected piece of land, counting up from `first`.
   *  Given plates, land on two plates is two blocks, so a belt shows its suture. */
  function blocks(crust, g, first = 1, lab = null) {
    const pc = pieces(lab ? Uint8Array.from(crust, (c, i) => c ? lab[i] : NONE) : crust, g), id = new Uint16Array(g.N), map = new Map(); let next = first;
    for (let i = 0; i < g.N; i++) if (crust[i]) { let v = map.get(pc.id[i]); if (v === undefined) map.set(pc.id[i], v = next++); id[i] = v; }
    return id;
  }
  /** Crust detail for a world that has never run: continents 35 km thick, ocean
   *  floor older the further it is from a ridge, and the mountain belts and arcs
   *  its boundaries already show. Ages and times are stored in 2 Myr units. */
  /** Rock types. Each piece of crust carries one, set by how it formed and
   *  changed. `wear` scales erosion, `strength` how hard a rift finds it to
   *  cross (sutures and worn belts are weak whatever their rock), `stiff` how
   *  much it resists being thickened in a collision. */
  const ROCK = [
    { key: 'ocean', name: 'Ocean floor basalt', wear: 1, strength: 1, stiff: 0 },
    { key: 'shield', name: 'Ancient shield (granite and gneiss)', wear: .55, strength: 1.8, stiff: .45 },
    { key: 'cont', name: 'Continental crust (granite)', wear: 1, strength: 1, stiff: 0 },
    { key: 'arc', name: 'Arc volcanics', wear: 1.2, strength: .9, stiff: 0 },
    { key: 'basalt', name: 'Flood basalt (plume)', wear: .9, strength: 1.1, stiff: .1 },
    { key: 'sed', name: 'Sedimentary rock', wear: 1.6, strength: .7, stiff: -.15 },
    { key: 'meta', name: 'Metamorphic rock (collision belts)', wear: .8, strength: 1.1, stiff: .1 },
  ];
  const RK = Object.fromEntries(ROCK.map((r, i) => [r.key, i]));
  /** Rock grids: thick (km), terr (terrane), age (Myr since the crust formed),
   *  oro (Myr since its last mountain building, NEV never) and kind (ROCK). */
  // A meeting of two plates. Every field from the start, so all pairs share
  // one shape and the code reading them stays fast.
  const newPair = (over, seen) => ({ over, coll: 0, seen, byCont: false, locked: false, buckled: -1e9, told: -1e9, esc: -1e9, sw: 0 });
  // The sim's mesh values onto the page's grids. Kept out of simStep: the
  // engine optimizes a small function's loop far better than one inside a
  // very long function.
  function outGrids(GN, lut, map, plate, cth, cborn, cte, coro, ckind, ckb, ccv, now, cand, crust, rock) {
    const { thick, age, terr, oro, kind, base, cover } = rock;
    for (let gi = 0; gi < GN; gi++) {
      const c = lut[gi], tc = cte[c], t = cth[c], th = t <= 0 ? 0 : t >= 255 ? 255 : Math.round(t); cand[gi] = map[plate[c]]; thick[gi] = th; crust[gi] = tc && th >= SEA ? 1 : 0; terr[gi] = tc;
      const a = Math.round(now - cborn[c]); age[gi] = a <= 0 ? 0 : a >= NEV - 1 ? NEV - 1 : a;
      if (coro[c] < NEVER / 2) oro[gi] = NEV; else { const v = Math.round(now - coro[c]); oro[gi] = v <= 0 ? 0 : v >= NEV - 1 ? NEV - 1 : v; }
      const k = tc ? ckind[c] || RK.cont : RK.ocean; kind[gi] = k;
      if (tc && ckb[c] && ckb[c] !== k) { base[gi] = ckb[c]; cover[gi] = clamp(Math.round(ccv[c]), 1, 255); }
    }
  }
  /** How a turn moves a collision's contact: the mean of (I − p pᵀ) over its
   *  points. A turn w moves the contact at mean square speed wᵀ M w. */
  function contactM(cells, m) {
    let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, n = 0;
    for (const k of cells) { const x = m.px[k], y = m.py[k], z = m.pz[k]; a += 1 - x * x; b -= x * y; c -= x * z; d += 1 - y * y; e -= y * z; f += 1 - z * z; n++; }
    n ||= 1; return [a / n, b / n, c / n, d / n, e / n, f / n];
  }
  /** Eigenvalues and unit eigenvectors of a symmetric 3×3 [xx, xy, xz, yy, yz, zz], by Jacobi turns. */
  function eig3(s) {
    const A = [[s[0], s[1], s[2]], [s[1], s[3], s[4]], [s[2], s[4], s[5]]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let it = 0; it < 12; it++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-12) continue; const th = .5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), c = Math.cos(th), sn = Math.sin(th);
      for (let k = 0; k < 3; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - sn * y; A[k][q] = sn * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - sn * y; A[q][k] = sn * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - sn * y; V[k][q] = sn * x + c * y; }
    }
    return { l: [A[0][0], A[1][1], A[2][2]], v: [0, 1, 2].map(j => [V[0][j], V[1][j], V[2][j]]) };
  }
  function newRock(N) { return { thick: new Uint8Array(N), age: new Uint16Array(N), terr: new Uint16Array(N), oro: new Uint16Array(N).fill(NEV), kind: new Uint8Array(N), base: new Uint8Array(N), cover: new Uint8Array(N) }; }
  // Two layers. kind is the rock at the surface; under a cover `cv` km
  // thick lies the basement `kb` (0: the same rock all the way down).
  // Sediment, lava and arc volcanoes cover the basement; erosion strips the
  // cover and exposes it; a continent pushed under another becomes its
  // basement, and deep in a thick mountain belt the basement turns
  // metamorphic, to show once the belt wears down.
  function coverRock(S, i, k, amt) { const b = S.kb[i] || S.kind[i]; if (S.kb[i] && S.kind[i] === k) { S.cv[i] += amt; return; } if (b === k) return; S.kb[i] = b; S.kind[i] = k; S.cv[i] = amt; }
  function wearRock(S, i, e) { if (!S.kb[i]) return; S.cv[i] -= e; if (S.cv[i] <= 0) { S.kind[i] = S.kb[i]; S.kb[i] = 0; S.cv[i] = 0; } }
  function freshRock(S, i, k) { S.kind[i] = k; S.kb[i] = 0; S.cv[i] = 0; }
  function setBase(S, i, k, cover) { if (S.kb[i]) { S.kb[i] = k; return; } if (S.kind[i] === k) return; S.kb[i] = k; S.cv[i] = Math.max(1, cover); }
  const myr = v => clamp(Math.round(v), 0, NEV - 1);
  /** Continental crust of unknown age (a drawn or uploaded world): old in the
   *  middle of a continent, younger towards its coasts. */
  function guessAges(R, g) {
    const N = g.N, d = new Int32Array(N).fill(-1), q = new Int32Array(N); let h = 0, t = 0;
    for (let c = 0; c < N; c++) if (!R.terr[c]) { d[c] = 0; q[t++] = c; }
    while (h < t) { const c = q[h++]; for (const e of [g.right(c), g.left(c), g.up(c), g.down(c)]) if (d[e] < 0) { d[e] = d[c] + 1; q[t++] = e; } }
    for (let c = 0; c < N; c++) if (R.terr[c]) { const km = d[c] * g.cell, p = g.pos(c); R.age[c] = myr(400 + 2600 * clamp(km / 1400, 0, 1) * (.75 + .25 * noise(p, 4, 5.5, 7))); R.kind[c] = RK.cont; }
  }
  function initRock(crust, geo, cls) {
    const g = grid(geo.W), N = g.N, R = newRock(N), { thick, age, oro } = R, terr = R.terr; terr.set(blocks(crust, g, 1, geo.lab));
    for (let i = 0; i < N; i++) {
      const k = geo.K[i], d = geo.dist[i], c = k >= 0 ? cls.code[k] : -1, st = k >= 0 ? cls.zone[k * 4 + 1] : 0, w = k >= 0 ? cls.zone[k * 4 + 2] : 0;
      let t = crust[i] ? CONT : OCEAN;
      if (c === 5 && d < w) { t += 30 * st * (1 - d / w); oro[i] = 0; }
      else if (k >= 0 && cls.role[k] === 2 && d < cls.zone[k * 4 + 3] * 1.5) t += (crust[i] ? 12 : 9) * st;
      thick[i] = Math.round(t);
      if (!crust[i]) age[i] = clamp(Math.round(c >= 0 && c < 3 ? d / Math.max(1, cls.speed[k] * 5) : 60 + d / 40), 0, 508);
    }
    guessAges(R, g); for (let i = 0; i < N; i++) if (terr[i] && oro[i] === 0) R.kind[i] = RK.meta;
    return R;
  }
  /** Bring crust detail in line with land painted or flooded since. New land
   *  joins the block it touches, so painting never makes a suture; land on its
   *  own becomes a block of its own. Land painted over a drowned shelf raises
   *  it; flooded land sinks to ocean floor. */
  const dry = (rock, i) => rock.terr[i] > 0 && rock.thick[i] >= SEA;
  function fitRock(crust, rock, W) {
    const g = grid(W), N = g.N; let i = 0; while (i < N && !crust[i] === !dry(rock, i)) i++;
    if (i === N) return rock;
    const thick = rock.thick.slice(), age = rock.age.slice(), terr = rock.terr.slice(), oro = rock.oro.slice(), kind = rock.kind.slice(), base = rock.base ? rock.base.slice() : new Uint8Array(N), cover = rock.cover ? rock.cover.slice() : new Uint8Array(N), q = new Int32Array(N); let h = 0, t = 0, top = 0;
    for (let c = 0; c < N; c++) {
      if (terr[c] > top) top = terr[c];
      if (!crust[c] && terr[c] && thick[c] >= SEA) { terr[c] = 0; thick[c] = OCEAN; age[c] = 8; oro[c] = NEV; kind[c] = RK.ocean; base[c] = cover[c] = 0; }
      else if (crust[c] && terr[c] && thick[c] < SEA) thick[c] = CONT;
    }
    for (let c = 0; c < N; c++) if (terr[c]) q[t++] = c;
    while (h < t) { const c = q[h++]; for (const d of [g.right(c), g.left(c), g.up(c), g.down(c)]) if (crust[d] && !terr[d]) { terr[d] = terr[c]; thick[d] = CONT; age[d] = age[c]; oro[d] = NEV; kind[d] = kind[c] === RK.shield ? RK.shield : RK.cont; q[t++] = d; } }
    const rest = new Uint8Array(N); for (let c = 0; c < N; c++) if (crust[c] && !terr[c]) rest[c] = 1;
    const nb = blocks(rest, g, top + 1); for (let c = 0; c < N; c++) if (rest[c]) { terr[c] = nb[c]; thick[c] = CONT; age[c] = 0; oro[c] = NEV; kind[c] = RK.cont; }
    return { thick, age, terr, oro, kind, base, cover };
  }

  /** Particles from a world's grids. `dives` keeps who dives where as shown now. */
  function simStart({ lab, crust, rock, plates, W, time = 0, seed = 1, dives = [], goal = null, slabs = null }) {
    // One particle per point of an even mesh, reading the world's grids there.
    const m = mesh(W), N = m.N, S = { W, time, n: 0, seed: seed | 0, steps: 0, pairs: new Map(), arcs: new Map(), area: new Float64Array(256), cc0: goal ? goal.cc : undefined, dry0: goal ? goal.dry : undefined,
      // Every field the sim adds later, set now: an object that keeps its shape
      // keeps the code that reads it fast.
      cap: 0, ccOver: 0, cur: [], microTarget: 3, plates: null, plumes: [], rifts: [], ripple: null, start: time, target: 5, stress: new Float32Array(256),
      slabs: [], boxed: 0, slabF: null, slabFT: -1e9, slabG: null, sinkT: null, slabT: -1e9, swellT: -1e9, shieldT: -1e9, touchF: null, zoneW: null, every: {}, nextTe: 0 };
    room(S, Math.ceil(N * 1.2)); let top = 0; const F0 = swellField(time);
    S.slabs = Array.isArray(slabs) ? slabs.map(b => ({ p: b.p.slice(), m: b.m, born: b.born })) : []; S.slabF = slabField(S, time);
    for (let c = 0; c < N; c++) {
      const i = m.gridOf(c), l = lab[i]; if (l === NONE) continue; const j = S.n++;
      S.x[j] = m.px[c]; S.y[j] = m.py[c]; S.z[j] = m.pz[c]; S.pl[j] = l; S.th[j] = rock.thick[i]; S.te[j] = rock.terr[i] || (crust[i] ? 1 : 0);
      S.born[j] = time - rock.age[i]; S.oro[j] = rock.oro[i] === NEV ? NEVER : time - rock.oro[i]; S.kind[j] = S.te[j] ? rock.kind[i] || RK.cont : RK.ocean; if (S.te[j] > top) top = S.te[j];
      const b_ = S.te[j] && rock.base ? rock.base[i] : 0; S.kb[j] = b_ && b_ !== S.kind[j] ? b_ : 0; S.cv[j] = S.kb[j] ? Math.max(1, rock.cover[i]) : 0;
      // The world as given already stands where the mantle holds it now.
      S.dy[j] = S.te[j] ? swellAt(F0, S.x[j], S.y[j], S.z[j]) - (S.slabF ? SLAB.sag * Math.min(1.5, slabAt(S.slabF.vy, S.x[j], S.y[j], S.z[j]) / SLAB.refY) : 0) : 0;
      S.area[l]++;
    }
    S.nextTe = top + 1;
    S.plates = plates.map(p => ({ key: p.key, name: p.name, colour: p.colour, w: [0, 0, 0], reference: false, dead: false, split: undefined, gone: undefined }));
    S.plates.forEach((p, i) => { if (!S.area[i]) p.dead = true; });
    // About as many large plates and microplates as the world starts with:
    // when either runs short, breakups come sooner.
    let big = 0, small = 0; S.plates.forEach((p, i) => { if (!p.dead) { if (S.area[i] >= .01 * N) big++; else small++; } });
    S.target = Math.max(5, big); S.microTarget = clamp(small, 3, 10); S.start = time;
    // Mantle plumes, fixed in the mantle while plates slide over them.
    const pr = rng((seed | 0) * 31 + 7); S.plumes = [];
    for (let k = 0, n = 6 + (pr() * 4 | 0); k < n; k++) S.plumes.push({ p: randomPoint(pr), born: time - 30 - pr() * 150, life: 120 + pr() * 200, tear: -1, te: 0 });
    simMotions(S, plates);
    for (const [a, b, d] of dives) S.pairs.set(pairKey(a, b), newPair(d === a ? b : a, time));
    return S;
  }
  /** Motions, names and the still plate from the page, matched by colour key. */
  function simMotions(S, plates) {
    for (const p of plates) {
      const q = S.plates.find(x => x.key === p.key && !x.dead); if (!q) continue;
      q.w = scale(poleOmega(p.pole, p.reference ? 0 : p.rate), 1e6); q.name = p.name; q.reference = !!p.reference;
    }
  }
  function newPlate(S) {
    // The colour farthest from every living plate's, from a bounded list: a
    // palette of a set size can be impossible, and asking for one never ends.
    const used = S.plates.filter(p => !p.dead).map(p => rgb(p.colour)), keys = new Set(S.plates.map(p => p.key)), names = new Set(S.plates.map(p => p.name)), L = [.56, .68, .44, .62], Sa = [.42, .5, .36, .3];
    let colour = null, far = -1;
    for (let i = 0; i < 360 && far < 900; i++) {
      const c = hsl((i * 137.5 + 12 + S.plates.length * 7) % 360, Sa[i % 4], L[i % 4]), h = hex(c); if (keys.has(h)) continue;
      const d = Math.min(1e9, ...used.map(u => gap2(u, c))); if (d > far) { far = d; colour = h; }
    }
    let i = S.plates.length, name; do name = plateName(i++); while (names.has(name));
    return { key: colour, name, colour, w: [0, 0, 0], reference: false, dead: false, split: undefined, gone: undefined };
  }

  // Hot loops of simStep, kept apart so the engine optimises each on its own.
  function simMove(S, n, R, msh, head, nxt, cell, dt) {
    const { x, y, z, pl, zb, zp, plates } = S, ZW = S.zoneW || [];
    for (let i = 0; i < n; i++) {
      // Crust in a collision's deforming zone moves partway to the pair's
      // shared motion (see the deforming zone at the end of a step).
      let m = R[pl[i]]; const bz = zb[i]; if (bz > 0 && ZW[zp[i]] && plates[pl[i]] && !plates[pl[i]].dead) { const wp = plates[pl[i]].w, W2 = ZW[zp[i]]; m = turnBy([wp[0] + bz * (W2[0] - wp[0]), wp[1] + bz * (W2[1] - wp[1]), wp[2] + bz * (W2[2] - wp[2])], dt); }
      let a = x[i], b = y[i], c = z[i];
      if (m) { const u = m[0] * a + m[1] * b + m[2] * c, v = m[3] * a + m[4] * b + m[5] * c, w = m[6] * a + m[7] * b + m[8] * c, l = 1 / Math.sqrt(u * u + v * v + w * w); x[i] = a = u * l; y[i] = b = v * l; z[i] = c = w * l; }
      const k = msh.locate(a, b, c); cell[i] = k; nxt[i] = head[k]; head[k] = i;
    }
  }
  /** Each cell shows its thickest continental particle, else its thickest one.
   *  A crowded cell keeps two particles. */
  function simCells(S, head, nxt, N, plate, cth, cborn, cte, coro, src, ckind, ckb, ccv) {
    const { pl, th, born, te, oro, kind, kb, cv } = S;
    for (let c = 0; c < N; c++) {
      let best = -1, k = 0;
      for (let i = head[c]; i >= 0; i = nxt[i]) { if (pl[i] === DEAD) continue; k++; if (best < 0 || (te[i] && !te[best]) || (!te[i] === !te[best] && th[i] > th[best])) best = i; }
      if (best < 0) continue;
      if (k > 2) { let kept = 0; for (let i = head[c]; i >= 0; i = nxt[i]) if (pl[i] !== DEAD && i !== best && kept++ >= 1) pl[i] = DEAD; }
      plate[c] = pl[best]; cth[c] = th[best]; cborn[c] = born[best]; cte[c] = te[best]; coro[c] = oro[best]; ckind[c] = kind[best]; ckb[c] = kb[best]; ccv[c] = cv[best]; src[c] = 1;
    }
  }
  /** Fills points no particle landed in from a neighbour that has one: a gap
   *  in the sampling. Points with none around are new sea floor. */
  function simHoles(m, plate, src, cth, cborn, cte, coro, fresh, ckind, ckb, ccv) {
    const { N, adj } = m;
    for (let c = 0; c < N; c++) {
      if (plate[c] !== NONE) continue; let best = -1;
      for (let k = c * 6, e = k + 6; k < e; k++) { const d = adj[k]; if (src[d] && (best < 0 || cte[d] > cte[best])) best = d; }
      if (best >= 0) { plate[c] = plate[best]; cth[c] = cth[best]; cborn[c] = cborn[best]; cte[c] = cte[best]; coro[c] = coro[best]; ckind[c] = ckind[best]; ckb[c] = ckb[best]; ccv[c] = ccv[best]; } else fresh.push(c);
    }
  }
  /** Erosion and sediment. Land standing above a lowland (crust over BASE km)
   *  wears down; a third of what wears off settles on lower ground nearby and
   *  the rest is carried by rivers to the nearest sea, where it builds a shelf
   *  wedge. Shelves thick enough become continental crust, and in time land:
   *  coasts grow out, narrow seas fill, and arcs weld into larger landmasses.
   *  Volume is kept, except what spills off a full shelf into the deep. */
  function simErode(S, g, plate, cte, cth, coro, cellOf, dt, wear, trench, ckind) {
    const { N } = g, BASE = 32, SHELF = 16, dT = new Float32Array(N), newTe = new Uint16Array(N), k = 1 - Math.exp(-dt / wear), ADJ = g.adj;
    const land = c => cte[c] && cth[c] >= SEA;
    // Where each piece of land drains: the nearest sea cell, by a search inland from every coast.
    const out = new Int32Array(N).fill(-1), q = new Int32Array(N); let h = 0, t = 0;
    for (let c = 0; c < N; c++) if (!land(c)) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (land(d) && out[d] < 0) { out[d] = c; q[t++] = d; }
    while (h < t) { const c = q[h++]; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (land(d) && out[d] < 0) { out[d] = out[c]; q[t++] = d; } }
    const sed = new Float32Array(N);
    // Crust flows a little sideways inside a continent, smoothing it. Young
    // arc crust matures towards normal thickness as magma adds to it from
    // below, and rises out of the sea; stretched margins and sediment do not.
    const kd = Math.min(.2, .03 * dt), grow = 1 - Math.exp(-dt / 220);
    for (let c = 0; c < N; c++) {
      if (!cte[c]) continue; let s = 0, m = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d]) { s += cth[d]; m++; }
      dT[c] += kd * (s - m * cth[c]) / 6; if (cth[c] < 33 && cth[c] >= SHELF && S.time - coro[c] < 100) dT[c] += (33 - cth[c]) * grow;
    }
    // Crust much thicker than normal cannot hold itself up: it flows out
    // sideways under its own weight into thinner continental crust nearby, so
    // a long collision builds a wide high plateau rather than a needle.
    // Each pair moves at most a seventh of the gap per step, so a low point
    // between high ones fills up without overshooting them.
    const kf = 1 - Math.exp(-dt / 8);
    for (let c = 0; c < N; c++) {
      if (!cte[c] || cth[c] <= 60) continue; const x = cth[c] - 60, kc = Math.min(1, kf * (.6 + x / 30));
      for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && cth[d] < cth[c]) { const f = kc * Math.min(x, cth[c] - cth[d]) / 7; dT[c] -= f; dT[d] += f; }
    }
    for (let c = 0; c < N; c++) {
      if (!cte[c] || cth[c] <= BASE) continue;
      let lower = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cth[d] < cth[c]) lower += cth[c] - cth[d];
      // High and steep ground wears fastest. As a range wears low the rivers
      // lose their bite, so an old belt lingers for hundreds of Myr as low
      // hills (as the Appalachians and Urals do), not flattened outright.
      // Soft rock (sediment, arc volcanics) wears faster than a shield's gneiss.
      const e = Math.min(cth[c] - BASE, k * ROCK[ckind[c]].wear * (cth[c] - BASE) * (clamp((cth[c] - BASE) / 8, .3, 1.6) + Math.min(1, lower / 6))); dT[c] -= e;
      const near = lower ? e / 3 : 0; if (near) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cth[d] < cth[c]) dT[d] += near * (cth[c] - cth[d]) / lower;
      const o = out[c]; if (o >= 0) sed[o] += e - near; else dT[c] += e - near;
    }
    // Sediment fills the sea cell first, then its sea neighbours, to just above
    // sea level. Next to a trench it pours into the trench instead: coasts over
    // a diving plate keep almost no shelf.
    // It builds a drowned wedge a little under sea level, spreading outwards
    // ring by ring: a wide shelf on a quiet coast.
    // On ocean floor the wedge builds only next to the continent, and slowly:
    // the shelf grows out a cell at a time, and the rest spills into the deep.
    const touch = c => { for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d]) return true; return false; };
    const room = c => cte[c] ? Math.max(0, SEA - 4 - cth[c] - dT[c]) : touch(c) ? Math.max(0, Math.min(.15 * dt - dT[c], SEA - 4 - cth[c] - dT[c])) : 0, ring = [], seen2 = new Int32Array(N).fill(-1);
    for (let c = 0; c < N; c++) {
      let m = sed[c]; if (!m || trench[c]) continue; ring.length = 0; ring.push(c); seen2[c] = c;
      for (let h = 0; h < ring.length && m > 1e-4 && h < 12; h++) {
        const e = ring[h], a = Math.min(m, room(e)); dT[e] += a; m -= a;
        for (let k_ = e * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (seen2[d] !== c && !land(d) && !trench[d]) { seen2[d] = c; ring.push(d); }
      }
    }
    for (let c = 0; c < N; c++) {
      if (!dT[c]) continue; cth[c] += dT[c];
      if (!cte[c] && cth[c] >= SEA - 6) { let t = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && plate[d] === plate[c]) t = cte[d]; if (t) cte[c] = newTe[c] = t; }
    }
    const { pl, th, te, kind, born } = S, now = S.time, hr = i => (Math.imul(i ^ (S.steps * 7919), 2654435761) >>> 0) / 4294967296;
    // Particles take their point's new thickness: a point shows its thickest
    // particle, so adding changes to each would let the hidden ones drift apart.
    // Rock: a shelf wedge that becomes crust is sediment; lowland where
    // sediment settles is covered in it, the crust staying underneath; erosion
    // strips the cover and shows the basement again.
    for (let i = 0; i < S.n; i++) {
      if (pl[i] === DEAD) continue; const c = cellOf[i]; if (pl[i] !== plate[c]) continue;
      if (newTe[c] && !te[i]) { te[i] = newTe[c]; freshRock(S, i, RK.sed); born[i] = now; }
      if (!te[i] === !cte[c]) th[i] = cth[c]; else th[i] += dT[c];
      if (!te[i]) continue;
      if (dT[c] > .02 && cth[c] < 34) coverRock(S, i, RK.sed, dT[c]);
      else if (dT[c] < 0) { if (S.kb[i]) wearRock(S, i, -dT[c]); else if (kind[i] === RK.sed && cth[c] > 36 && hr(i) < -dT[c] / 2) kind[i] = RK.cont; }
    }
  }

  /** Move the world on by dt million years. Returns its grids and what happened. */
  function simStep(S, dt, opt) {
    // All the work is on the even mesh; grids for the page are read off it at the end.
    // Most stages are wrapped as (() => { ... })(): JavaScript engines optimize
    // a loop inside a very long function poorly, so each stage is its own
    // small function. That makes a step about a third faster.
    const o = { ...SIM, ...opt }, g = mesh(S.W), W = S.W, N = g.N, P = S.plates, r = rng(S.seed * 7919 + S.steps++ * 104729 + 17), ev = [];
    // Slow housekeeping runs every so often, not every step, with the time
    // that passed: it changes over tens of Myr. Returns that time, or 0.
    const every = (key, period) => { const ev = S.every ||= {}; ev[key] = (ev[key] || 0) + dt; if (ev[key] < period - 1e-6) return 0; const t = ev[key]; ev[key] = 0; return t; };
    const inside = (c, p) => { for (let k = c * 6, e = k + 6; k < e; k++) if (plate[ADJ[k]] !== p) return false; return true; };
    const ADJ = g.adj, rowW = () => 1, name = p => P[p].name, tot = N;
    let { x, y, z, pl, th, born, te, oro, kind } = S; const n0 = S.n;

    // Every plate turns about its pole.
    const R = P.map(p => p.dead ? null : turnBy(p.w, dt)), now = S.time += dt;
    const head = new Int32Array(N).fill(-1), nxt = new Int32Array(n0), cell = new Int32Array(n0);
    simMove(S, n0, R, g, head, nxt, cell, dt);
    // Crust in a deforming zone shortens, so it thickens: as much as the
    // zone's motion squeezes it, most where the crust is weakest.
    for (let i = 0; i < n0; i++) { const e = S.ze[i]; if (!(e > 0) || pl[i] === DEAD || !te[i]) continue; const f = Math.min(1.4, Math.exp(e * dt)); th[i] = Math.min(85, th[i] * f); if (f > 1.01) oro[i] = now; }

    // Where plates overlap, and what meets there.
    const multi = [];
    for (let c = 0; c < N; c++) { const h = head[c]; if (h < 0) continue; for (let i = nxt[h]; i >= 0; i = nxt[i]) if (pl[i] !== pl[h]) { multi.push(c); break; } }
    const ps = [], hasC = [], ageS = [], cnt = [];
    const gather = c => {
      ps.length = 0;
      for (let i = head[c]; i >= 0; i = nxt[i]) {
        if (pl[i] === DEAD) continue; let s = ps.indexOf(pl[i]);
        if (s < 0) { s = ps.length; ps.push(pl[i]); hasC[s] = 0; ageS[s] = 0; cnt[s] = 0; }
        if (te[i]) hasC[s] = 1; else { ageS[s] += now - born[i]; cnt[s]++; }
      }
    };
    const stats = new Map();
    (() => { for (const c of multi) {
      gather(c);
      for (let s = 0; s < ps.length; s++) for (let t = s + 1; t < ps.length; t++) {
        const A = ps[s] < ps[t] ? s : t, B = A === s ? t : s, key = ps[A] * 256 + ps[B];
        let q = stats.get(key); if (!q) stats.set(key, q = { a: ps[A], b: ps[B], cA: 0, cB: 0, both: 0, ageA: 0, nA: 0, ageB: 0, nB: 0, cells: [] });
        if (hasC[A] && hasC[B]) { q.both++; q.cells.push(c); } else if (hasC[A]) q.cA++; else if (hasC[B]) q.cB++;
        q.ageA += ageS[A]; q.nA += cnt[A]; q.ageB += ageS[B]; q.nB += cnt[B];
      }
    } })();
    // Who stays on top: continent over ocean, else the younger floor (the older
    // is denser and dives). Kept once chosen, so a trench does not flicker.
    (() => { for (const [key, s] of stats) {
      let q = S.pairs.get(key); if (!q) S.pairs.set(key, q = newPair(-1, now));
      q.seen = now;
      if (s.cA > s.cB) { q.over = s.a; q.byCont = true; } else if (s.cB > s.cA) { q.over = s.b; q.byCont = true; }
      else if (q.over < 0 || (q.byCont && !s.both)) { q.over = s.ageA / (s.nA || 1) >= s.ageB / (s.nB || 1) ? s.b : s.a; q.byCont = false; }
    } })();

    // Continent meets continent. A small block docks: it changes plate and
    // keeps its own terrane, so a suture marks the join. Larger ones collide.
    const mark = new Int32Array(N), queue = new Int32Array(N), stack = new Float32Array(N), stackFrom = new Uint8Array(N).fill(NONE); let stamp = 0;
    // How high a collision can pile crust depends on how much continent the
    // lower plate brings: a small terrane raises a modest upland, only a large
    // continent (India's size or more) builds the highest ranges. 0.3 to 1.
    const bySize = a => clamp(Math.sqrt(a / (.008 * tot)), .3, 1), scaleAt = new Float32Array(N), pairScale = new Map(), docks = [];
    const contAt = (c, p) => { for (let i = head[c]; i >= 0; i = nxt[i]) if (pl[i] === p && te[i]) return true; return false; };
    const block = (cells, p, limit) => {
      stamp++; let h = 0, t = 0, area = 0;
      for (const c of cells) if (mark[c] !== stamp && contAt(c, p)) { mark[c] = stamp; queue[t++] = c; }
      while (h < t) { const c = queue[h++]; area += rowW(c); if (area > limit) return null; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (mark[d] !== stamp && contAt(d, p)) { mark[d] = stamp; queue[t++] = d; } }
      return queue.slice(0, t);
    };
    const joins = [];
    (() => { for (const [key, s] of stats) {
      if (!s.both) continue; const q = S.pairs.get(key), lim = o.dock / 100 * tot;
      const A = block(s.cells, s.a, lim), B = block(s.cells, s.b, lim);
      const from = A && (!B || A.length <= B.length) ? s.a : B ? s.b : -1;
      if (from >= 0) {
        const to = from === s.a ? s.b : s.a, cells = from === s.a ? A : B;
        // The block joins whole and keeps its terrane. Where it rides over its
        // new plate's land, that land is pushed under it and thickens it.
        for (const c of cells) {
          let top = -1; for (let i = head[c]; i >= 0; i = nxt[i]) if (pl[i] === from && te[i] && (top < 0 || th[i] > th[top])) top = i;
          for (let i = head[c]; i >= 0; i = nxt[i]) {
            if (pl[i] === from && te[i]) { pl[i] = to; oro[i] = now; }
            else if (pl[i] === to && te[i] && top >= 0) { stack[c] += th[i] * .7; setBase(S, top, S.kb[i] || kind[i], th[top]); pl[i] = DEAD; }
          }
        }
        let a = 0; for (const c of cells) a += rowW(c);
        const sc = bySize(a); for (const c of cells) if (stack[c]) scaleAt[c] = Math.max(scaleAt[c], sc);
        // One buckle per join: a block often docks piece by piece over several steps.
        if (a > 1e-4 * tot && !(now - q.buckled < 40)) { q.buckled = now; docks.push({ cells, a }); }
        if (a > 3e-4 * tot && !(now - q.told < 50)) { q.told = now; ev.push({ text: `A block of ${name(from)} docked onto ${name(to)}, leaving a suture.`, p: g.pos(cells[0]) }); }
        continue;
      }
      if (!q.coll) ev.push({ text: `${name(s.a)} and ${name(s.b)} collided. Their continents are building mountains.`, p: g.pos(s.cells[0]) });
      q.coll += dt; s.collide = true;
      if (q.over < 0) q.over = S.area[s.a] >= S.area[s.b] ? s.a : s.b;
      { const lo = q.over === s.a ? s.b : s.a, L = block(s.cells, lo, .012 * tot); let a = .012 * tot; if (L) { a = 0; for (const c of L) a += rowW(c); } pairScale.set(key, bySize(a)); }
    } })();

    // Settle every overlap. Ocean floor that loses dives and is gone; continent
    // that loses stacks onto the winner's crust: that is how mountains grow.
    const overOf = (a, b) => { const q = S.pairs.get(pairKey(a, b)); return q && q.over >= 0 ? q.over : Math.min(a, b); };
    const sub = [], subKey = [];
    (() => { for (const c of multi) {
      gather(c); if (ps.length < 2) continue;
      let w = 0; for (let s = 1; s < ps.length; s++) if (hasC[s] !== hasC[w] ? hasC[s] : overOf(ps[s], ps[w]) === ps[s]) w = s;
      const wp = ps[w]; let top = -1, dove = -1;
      if (hasC[w]) for (let i = head[c]; i >= 0; i = nxt[i]) if (pl[i] === wp && te[i] && (top < 0 || th[i] > th[top])) top = i;
      for (let i = head[c]; i >= 0; i = nxt[i]) {
        if (pl[i] === wp || pl[i] === DEAD) continue;
        if (te[i] && top >= 0) { const q_ = S.pairs.get(pairKey(wp, pl[i])); if (q_) q_.sw = (q_.sw || 0) + g.cell * g.cell; stack[c] += th[i] * .7; setBase(S, top, S.kb[i] || kind[i], th[top]); stackFrom[c] = pl[i]; oro[top] = now; scaleAt[c] = Math.max(scaleAt[c], pairScale.get(pairKey(wp, pl[i])) ?? .6); } else if (!te[i]) dove = pl[i];
        pl[i] = DEAD;
      }
      if (dove >= 0) { sub.push(c); subKey.push(wp * 256 + dove); }
    } })();

    // Colliding plates slow each other, keeping their shared momentum, and join
    // once they move together.
    // The longer the contact, the harder: a front of 2000 km matches the two
    // plates' speeds over about 40 Myr, a short one far more slowly, a whole
    // continent's edge within 10 to 20 Myr. And continental crust is too
    // buoyant to go deep: the more of it a collision has pushed under, the
    // harder it resists, so after about 3 million km² (India has pushed
    // roughly that much under Tibet) it stalls within a few Myr.
    // Only motion at the contact is resisted. The plates may still turn about
    // the contact, so the ocean left between two ragged coasts keeps closing,
    // scissor-like, as Iberia swung shut the Bay of Biscay: the resistance to
    // each way of turning grows with how much it moves the contact (a short
    // front barely resists turning about itself, a long one does).
    const brake = () => { for (const [, s] of stats) if (s.collide) {
      const A = P[s.a], B = P[s.b], aa = S.area[s.a] || 1e-9, ab = S.area[s.b] || 1e-9, tau = clamp(40 * 2000 / Math.max(1, s.cells.length * g.cell), 10, 120) / (1 + ((S.pairs.get(pairKey(s.a, s.b)) || {}).sw || 0) / 1.5e6) ** 2, d = sub3(B.w, A.w);
      const M = contactM(s.cells, g), E = eig3(M); let cut = [0, 0, 0];
      for (let k = 0; k < 3; k++) { const e = E.v[k], dk = dot(d, e), f = 1 - Math.exp(-dt * Math.max(E.l[k], .1) / tau); cut = add(cut, e, dk * f); }
      A.w = add(A.w, cut, ab / (aa + ab)); B.w = add(B.w, cut, -aa / (aa + ab));
    } };
    brake();
    // They join once they move as one; while ocean still dives between them
    // the gap is still closing, so they wait longer.
    const diving = new Set(); for (const k of subKey) diving.add(pairKey(k >> 8, k & 255));
    for (const [key, s] of stats) if (s.collide) { const c = S.pairs.get(key).coll; if (len(sub3(P[s.b].w, P[s.a].w)) < .06 * D || c > (diving.has(key) ? 80 : 50)) joins.push(S.area[s.a] >= S.area[s.b] ? [s.a, s.b] : [s.b, s.a]); }

    // Mantle memory (see slabField): slabs move with the mantle, new ones go
    // down where ocean floor dove this step, and close old ones merge.
    S.slabs ||= [];
    if (o.mantle === false) S.slabs.length = 0;
    (() => { {
      let mw = [0, 0, 0], all = 0; P.forEach((p, i) => { if (!p.dead && S.area && S.area[i]) { mw = add(mw, p.w, S.area[i]); all += S.area[i]; } });
      const m = all ? turnBy(scale(mw, 1 / all), dt) : null;
      if (m) for (const b of S.slabs) { const [a, b2, c] = b.p, u = m[0] * a + m[1] * b2 + m[2] * c, v = m[3] * a + m[4] * b2 + m[5] * c, w = m[6] * a + m[7] * b2 + m[8] * c, l = 1 / Math.hypot(u, v, w); b.p = [u * l, v * l, w * l]; }
      const dep = new Map(), cellA = g.cell * g.cell / 1e6;
      // A slab dips under the plate that stays on top: it goes down about
      // 600 km in from the trench (flat slabs reach further).
      sub.forEach((c, j) => {
        const wp = subKey[j] >> 8, q = g.pos(c); let d = [0, 0, 0]; for (let k_ = c * 6, e_ = k_ + 6, e = ADJ[k_]; k_ < e_; e = ADJ[++k_]) for (let i = head[e]; i >= 0; i = nxt[i]) if (pl[i] === wp) { d = add(d, sub3(g.pos(e), q)); break; }
        const t = sub3(d, scale(q, dot(d, q))), l = len(t), p = l > 1e-9 ? rotate(q, norm(cross(q, scale(t, 1 / l))), 600 / KM) : q, k = MC.locate(p[0], p[1], p[2]);
        dep.set(k, (dep.get(k) || 0) + cellA);
      });
      for (const [k, mm] of dep) S.slabs.push({ p: [MC.px[k], MC.py[k], MC.pz[k]], m: mm, born: now });
      if (!(now - S.slabT < 50)) {
        S.slabT = now; const groups = new Map();
        for (const b of S.slabs) { const a = now - b.born; if (b.m * slabFade(a) < .005 || a > 3000) continue; const key = MC.locate(b.p[0], b.p[1], b.p[2]) * 64 + Math.min(63, Math.floor(a / 100)); const q = groups.get(key); if (!q) groups.set(key, { p: b.p.slice(), m: b.m, born: b.born }); else { const t = q.m + b.m; q.p = norm(add(scale(q.p, q.m / t), b.p, b.m / t)); q.born = (q.born * q.m + b.born * b.m) / t; q.m = t; } }
        S.slabs = [...groups.values()];
      }
      if (!(now - S.slabFT < 20) || !S.slabF) { S.slabFT = now; S.slabF = slabField(S, now); S.sinkT = null; }
    } })();

    // Mantle swells and slabs: each piece of continent rises or sinks by
    // however much the mantle under it has changed, since it moved or the
    // mantle did. They change slowly, so every 20 Myr is enough.
    if (!(now - S.swellT < 20)) { S.swellT = now; const F = swellField(now), dy = S.dy, sv = S.slabF.vy; for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD) continue; if (!te[i]) { dy[i] = 0; continue; } const h = swellAt(F, x[i], y[i], z[i]) - SLAB.sag * Math.min(1.5, slabAt(sv, x[i], y[i], z[i]) / SLAB.refY); th[i] += h - dy[i]; dy[i] = h; } }

    // The grid, from the particles. A crowded cell keeps two.
    const plate = new Uint8Array(N).fill(NONE), cth = new Float32Array(N), cborn = new Float32Array(N), cte = new Uint16Array(N), coro = new Float32Array(N), src = new Uint8Array(N), ckind = new Uint8Array(N), ckb = new Uint8Array(N), ccv = new Float32Array(N);
    // What the crust's strength comes from: the basement, unless the cover is
    // thick enough to count.
    const mk = c => ckb[c] && ccv[c] < 8 ? ckb[c] : ckind[c] || RK.cont;
    simCells(S, head, nxt, N, plate, cth, cborn, cte, coro, src, ckind, ckb, ccv);
    // Cells no particle reached are either a gap in the sampling, filled from
    // a neighbour, or real new ocean floor where plates pulled apart.
    const newAt = new Int32Array(N).fill(-1), fresh = [];
    simHoles(g, plate, src, cth, cborn, cte, coro, fresh, ckind, ckb, ccv);
    // New floor takes the plate of whichever side reaches it first, so the
    // ridge forms halfway across the gap.
    (() => { if (fresh.length) {
      const q = new Int32Array(N); let h = 0, t = 0;
      for (const c of fresh) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] !== NONE && mark[d] !== -2) { mark[d] = -2; q[t++] = d; }
      while (h < t) { const c = q[h++]; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] === NONE) { plate[d] = plate[c]; q[t++] = d; } }
      if (S.n + fresh.length > S.cap) { room(S, Math.ceil((S.n + fresh.length) * 1.3)); ({ x, y, z, pl, th, born, te, oro, kind } = S); }
      for (const c of fresh) {
        const j = S.n++; newAt[c] = j;
        x[j] = g.px[c]; y[j] = g.py[c]; z[j] = g.pz[c]; pl[j] = plate[c]; th[j] = OCEAN; born[j] = now; te[j] = 0; oro[j] = NEVER; S.dy[j] = 0; kind[j] = RK.ocean; S.kb[j] = 0; S.cv[j] = 0; S.zb[j] = 0; S.ze[j] = 0;
        cth[c] = OCEAN; cborn[c] = now; cte[c] = 0; coro[c] = NEVER; ckind[c] = RK.ocean; ckb[c] = 0; ccv[c] = 0;
      }
    } })();
    const cellOf = new Int32Array(S.n); cellOf.set(cell); for (const c of fresh) cellOf[newAt[c]] = c;
    // Crust pushed under a continent thickens a belt, not just the front:
    //  - half near the front on the upper plate, filling where there is room
    //    (under about 72 km) nearest first;
    //  - a quarter far into the upper plate, up to 1,500 km, along its old
    //    sutures and worn belts, which buckle into ranges of their own;
    //  - a quarter into the lower plate's edge, a folded belt in front.
    // What finds no room builds up to 85 km near the front; past that the
    // root breaks off into the mantle, as under Tibet.
    (() => { {
      const src = []; for (let c = 0; c < N; c++) if (stack[c] > 0 && cte[c]) src.push(c);
      if (src.length) {
        const add = new Float32Array(N);
        // Distances from a set of front points; pours from the same points to
        // the same range share one search.
        const reach = (from, most) => { const sp = new Float32Array(from.length * 3); from.forEach((c, k) => sp.set(g.pos(c), k * 3)); return nearestM(from, sp, g, plate, most); };
        // A shield resists thickening, so the belt piles up beside it; soft
        // sediment folds up readily.
        const give = c => 1 - ROCK[mk(c)].stiff;
        const pour = (A, from, amt, sig, cap, ok) => {
          // Only the points the search reached, in a fixed order (by point), so
          // results do not depend on the search's order.
          const s1 = new Float64Array(from.length), used = new Float64Array(from.length), { K, dist } = A, L = A.sorted ||= Int32Array.from(A.list).sort(), wt = new Float64Array(L.length);
          for (let j = 0; j < L.length; j++) { const c = L[j], k = K[c]; if (!ok(c)) continue; const w = wt[j] = Math.exp(-((dist[c] / sig) ** 2)); s1[k] += w * Math.max(0, cap[k] - cth[c] - add[c]) * give(c); }
          for (let j = 0; j < L.length; j++) { if (!wt[j]) continue; const c = L[j], k = K[c]; if (!s1[k]) continue; const room = Math.max(0, cap[k] - cth[c] - add[c]) * give(c), a = Math.min(room, amt[k] * wt[j] * room / s1[k]); add[c] += a; used[k] += a; }
          return amt.map((v, k) => Math.max(0, v - used[k]));
        };
        const weak = c => { if (!cte[c]) return false; if (coro[c] > NEVER / 2 && now - coro[c] > 30) return true; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && cte[d] !== cte[c]) return true; return false; };
        const sc = src.map(c => scaleAt[c] || .6), capF = m => Float32Array.from(sc, v => 35 + (m - 35) * v);
        const far = pour(reach(src, 1500), src, src.map(c => stack[c] * .25), 900, capF(60), weak);
        // The lower plate's edge: start from its continent beside the front.
        const low = [], lowAmt = [], lowOf = [];
        src.forEach((c, k) => { const p = stackFrom[c]; if (p === NONE) return; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] === p && cte[d]) { low.push(d); lowAmt.push(stack[c] * .25); lowOf.push(k); return; } });
        const back = new Float64Array(src.length); if (low.length) pour(reach(low, 400), low, lowAmt, 150, Float32Array.from(lowOf, k => 35 + 30 * sc[k]), c => cte[c]).forEach((v, j) => back[lowOf[j]] += v);
        const hasLow = new Uint8Array(src.length); for (const k of lowOf) hasLow[k] = 1;
        const near = src.map((c, k) => stack[c] * (hasLow[k] ? .5 : .75) + far[k] + back[k]);
        const A7 = reach(src, 700), pile = pour(A7, src, near, 260, capF(72), c => cte[c]);
        pour(A7, src, pile, 300, capF(85), c => cte[c]);
        for (let c = 0; c < N; c++) if (add[c]) { cth[c] += add[c]; if (add[c] > .3) coro[c] = now; }
        for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i]) continue; const c = cellOf[i], a = add[c]; if (a && pl[i] === plate[c]) { th[i] += a; if (a > .3) oro[i] = now; } }
      }
    } })();
    // A docked block buckles its new suture: a ridge along the join, uneven
    // along its length, and beside it, on the side it docked onto, a basin
    // where the crust is bent down under the load. Bigger blocks, bigger both.
    (() => { if (docks.length) {
      const inB = new Int32Array(N), con = [], amp = [], own = [];
      docks.forEach((d, k) => { for (const c of d.cells) inB[c] = k + 1; });
      docks.forEach((d, k) => { const A = clamp(2 + 5 * Math.sqrt(d.a / (.004 * tot)), 2, 7); for (const c of d.cells) { if (!cte[c]) continue; for (let k_ = c * 6, e_ = k_ + 6, e = ADJ[k_]; k_ < e_; e = ADJ[++k_]) if (cte[e] && !inB[e]) { con.push(c); amp.push(A); own.push(k + 1); break; } } });
      if (con.length) {
        const sp = new Float32Array(con.length * 3); con.forEach((c, k) => sp.set(g.pos(c), k * 3)); const { K, dist } = nearestM(con, sp, g, plate, 450), dz = new Float32Array(N);
        for (let c = 0; c < N; c++) {
          const k = K[c]; if (k < 0 || !cte[c] || dist[c] > 450) continue; const d = dist[c], A = amp[k];
          dz[c] = A * Math.exp(-((d / 130) ** 2)) * (.55 + .9 * (noise(g.pos(c), 12, 1.7, S.seed) + .5)) - (inB[c] === own[k] ? 0 : .4 * A * Math.exp(-(((d - 280) / 90) ** 2)));
        }
        for (let c = 0; c < N; c++) if (dz[c]) { cth[c] += dz[c]; if (dz[c] > 1) coro[c] = now; }
        for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i]) continue; const c = cellOf[i], v = dz[c]; if (v && pl[i] === plate[c]) { th[i] += v; if (v > 1) oro[i] = now; } }
      }
    } })();
    // Stray scraps of a plate inside another, left by the sampling or cut off,
    // go to what surrounds them, crust and all.
    (() => { { const dt = every('scraps', 10); if (dt) {
      const pc = piecesM(plate, g), big = new Float64Array(256), to = new Int32Array(pc.label.length).fill(-1);
      pc.label.forEach((l, k) => { if (pc.area[k] > big[l]) big[l] = pc.area[k]; });
      const small = pc.label.map((l, k) => pc.area[k] < big[l] && pc.area[k] < 3e-3);
      if (small.some(Boolean)) {
        const touch = new Map();
        for (let c = 0; c < N; c++) { const k = pc.id[c]; if (!small[k]) continue; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) { const l = plate[d]; if (pc.id[d] === k) continue; let m = touch.get(k); if (!m) touch.set(k, m = new Map()); m.set(l, (m.get(l) || 0) + 1); } }
        touch.forEach((m, k) => { let b = -1, bc = 0; m.forEach((v, l) => { if (v > bc) { bc = v; b = l; } }); to[k] = b; });
        for (let i = 0; i < S.n; i++) { const k = pc.id[cellOf[i]]; if (to[k] >= 0 && pl[i] === pc.label[k]) pl[i] = to[k]; }
        for (let c = 0; c < N; c++) { const k = pc.id[c]; if (to[k] >= 0) plate[c] = to[k]; }
      }
    } } })();

    // Plate sizes; plates that joined; plates too small to last.
    const area = new Float64Array(256), join = (a, b, text) => {
      if (P[a].dead || P[b].dead || a === b) return;
      for (let i = 0; i < S.n; i++) if (pl[i] === b) pl[i] = a;
      for (let c = 0; c < N; c++) if (plate[c] === b) plate[c] = a;
      if (P[b].reference) P[a].reference = true; P[b].dead = true; area[a] += area[b]; area[b] = 0;
      for (const k of [...S.pairs.keys()]) if (k >> 8 === b || (k & 255) === b) S.pairs.delete(k);
      if (text) ev.push({ text, p: null });
    };
    for (let c = 0; c < N; c++) area[plate[c]] += rowW(c);
    const alive = () => P.reduce((n, q) => n + !q.dead, 0), target = S.target || 8;
    // Large plates (over about 5 million km²) and microplates are counted apart.
    const large = () => { let n = 0; for (let p = 0; p < P.length; p++) if (!P[p].dead && area[p] >= .01 * tot) n++; return n; };
    const micro = () => { let n = 0; for (let p = 0; p < P.length; p++) if (!P[p].dead && area[p] > 0 && area[p] < .01 * tot) n++; return n; };
    // Every collision ends. Plates that jam weld into one, unless that leaves
    // too few large plates or one too large: then they lock, moving as one
    // but staying two plates, so the squeeze stops and no more crust piles
    // up. A young suture joins them, weak until it heals: a rift may reopen it.
    (() => { for (const [a, b] of joins) {
      if (P[a].dead || P[b].dead) continue;
      if (large() > Math.max(4, Math.round(target * .8)) && area[a] + area[b] < .3 * tot) { join(a, b, `${name(b)} and ${name(a)} have stopped moving apart: they are one plate now, joined along a suture.`); continue; }
      const q = S.pairs.get(pairKey(a, b)); if (!q) continue;
      if (!q.locked) ev.push({ text: `${name(a)} and ${name(b)} have locked together: their collision is over, but they stay two plates.`, p: null });
      q.locked = true;
    } })();
    // Locked pairs keep moving as one while they touch; once apart, unlocked.
    (() => { if ([...S.pairs.values()].some(q => q.locked)) {
      const fresh = every('touch', 10) || !S.touchF; if (fresh) { const tf = S.touchF = new Uint8Array(65536), inL = new Uint8Array(256); for (const [key, q] of S.pairs) if (q.locked) { inL[key >> 8] = 1; inL[key & 255] = 1; } for (let c = 0; c < N; c++) { const a = plate[c]; if (a === NONE || !inL[a]) continue; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) { const b = plate[d]; if (b !== a && b !== NONE) tf[a < b ? a * 256 + b : b * 256 + a] = 1; } } }
      const tf = S.touchF, touch = { has: k => tf[k] === 1 };
      for (const [key, q] of S.pairs) {
        if (!q.locked) continue; const a = key >> 8, b = key & 255;
        if (P[a].dead || P[b].dead || (fresh && !touch.has(key))) { q.locked = false; q.coll = 0; continue; }
        const aa = area[a] || 1e-9, ab = area[b] || 1e-9, m = scale(add(scale(P[a].w, aa), P[b].w, ab), 1 / (aa + ab)); P[a].w = m; P[b].w = m.slice();
        const st = stats.get(key); if (st) st.collide = false;
      }
    } })();
    (() => { for (let p = 0; p < P.length; p++) {
      if (P[p].dead || !area[p] || area[p] > 2e-5 * tot) continue;
      const touch = new Float64Array(256); for (let c = 0; c < N; c++) if (plate[c] === p) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] !== p) touch[plate[d]]++;
      const to = touch.indexOf(Math.max(...touch)); if (touch[to]) join(to, p, `${name(p)} was too small to last and joined ${name(to)}.`);
    } })();

    // Island arcs: crust thickens 100 to 300 km behind a trench, on the side
    // that stays on top. Ocean floor that gets thick enough becomes land.
    const trench = new Uint8Array(N);
    (() => { if (sub.length && o.arcs > 0) {
      stamp++; const us = [], uk = []; sub.forEach((c, k) => { if (mark[c] !== stamp && plate[c] === subKey[k] >> 8) { mark[c] = stamp; us.push(c); uk.push(subKey[k]); } });
      const up = new Float32Array(us.length * 3); us.forEach((c, k) => up.set(g.pos(c), k * 3));
      const A = nearestM(us, up, g, plate, 420), rate = o.arcs / 100 * .8 * dt, gain = (d, k) => rate * lump[k] * Math.exp(-(((d - 170) / 90) ** 2));
      // The diving plate also scrapes continent off the edge above it and
      // drags it down with its sediment, as along the Andes: what arcs add,
      // trenches partly take back, so continents do not swell for ever.
      const sk = .6 * clamp(1 + (S.ccOver || 0) * 15, .3, 2.5), scrape = (d, t) => t > 12 ? Math.min(t - 12, rate * sk * Math.exp(-((d / 90) ** 2))) : 0;
      // Volcanoes cluster: some stretches of a trench build big arcs, others
      // almost none, so arcs rise as chains of islands, not one long ribbon.
      const lump = new Float32Array(us.length); us.forEach((c, k) => { const q = g.pos(c), n = noise(q, 7, 2.1, S.seed) + .5 * noise(q, 17, 5.3, S.seed); lump[k] = clamp(1.1 * n + .5, 0, 1.7); });
      const arcId = k => { const key = uk[k]; let id = S.arcs.get(key); if (!id) S.arcs.set(key, id = S.nextTe++); return id; };
      // An arc that rises against land of its own plate becomes part of it; one
      // out at sea is a terrane of its own until it docks.
      for (let c = 0; c < N; c++) {
        const k = A.K[c]; if (k < 0 || A.dist[c] > 420) continue; if (A.dist[c] < 160) trench[c] = 1; if (cte[c]) cth[c] -= scrape(A.dist[c], cth[c]); cth[c] = Math.min(75, cth[c] + gain(A.dist[c], k));
        if (!cte[c] && cth[c] >= ARC_LAND) { let t = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && plate[d] === plate[c]) t = cte[d]; cte[c] = t || arcId(k); coro[c] = now; }
      }
      for (let i = 0; i < S.n; i++) {
        if (pl[i] === DEAD) continue; const c = cellOf[i], k = A.K[c]; if (k < 0 || pl[i] !== plate[c] || A.dist[c] > 420) continue;
        if (te[i]) th[i] -= scrape(A.dist[c], th[i]); const gn = gain(A.dist[c], k); th[i] = Math.min(75, th[i] + gn); if (!te[i] && th[i] >= ARC_LAND) { te[i] = cte[c] || arcId(k); oro[i] = now; freshRock(S, i, RK.arc); born[i] = now; } else if (te[i] && gn > .5 * rate * lump[k]) coverRock(S, i, RK.arc, gn);   // the volcanic front only
      }
    } })();

    // Continent on each plate, in points.
    const land = new Float64Array(256); for (let c = 0; c < N; c++) if (cte[c]) land[plate[c]] += 1;
    // Mantle plumes. Over one, a plate gets volcanoes: a trail of seamounts
    // and islands as it slides by, like Hawaii. A new plume's head lays down
    // an oceanic plateau at sea, or floods a continent with basalt and starts
    // a rift through it. Plumes sit still in the mantle, which turns with the
    // plates' average motion.
    (() => { {
      S.plumes ||= [];
      // Where a new plume rises: anywhere, but most likely at the edge of an
      // old slab graveyard.
      const plumeSpot = () => { const vo = S.slabF.vo; let best = null, bw = -1; for (let k = 0; k < 24; k++) { const p = randomPoint(r), o_ = slabAt(vo, p[0], p[1], p[2]) / SLAB.oldRef, w = (.15 + 4 * Math.max(0, Math.min(1, o_)) * Math.max(0, 1 - Math.min(1, o_))) * r(); if (w > bw) { bw = w; best = p; } } return best; };
      let mw = [0, 0, 0], all = 0; P.forEach((p, i) => { if (!p.dead && area[i]) { mw = add(mw, p.w, area[i]); all += area[i]; } });
      const R0 = all ? turnBy(scale(mw, 1 / all), dt) : null;
      S.plumes = S.plumes.filter(q => now - q.born < q.life);
      if (S.plumes.length < 9 && r() < dt / 25) { S.plumes.push({ p: plumeSpot(), born: now, life: 120 + r() * 200, tear: -1, te: 0, fresh: true }); ev.push({ text: 'A new mantle plume is rising.', p: S.plumes[S.plumes.length - 1].p }); }
      const dth = new Float32Array(N), nte = new Uint16Array(N), seen = new Int32Array(N).fill(-1);
      S.plumes.forEach((q, qi) => {
        if (R0) { const m = R0, [a, b, c] = q.p; q.p = norm([m[0] * a + m[1] * b + m[2] * c, m[3] * a + m[4] * b + m[5] * c, m[6] * a + m[7] * b + m[8] * c]); }
        const head = q.fresh, rad = head ? 650 : 140, c0 = g.locate(q.p[0], q.p[1], q.p[2]), list = [c0]; seen[c0] = qi;
        for (let h = 0; h < list.length; h++) for (let k_ = (list[h]) * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (seen[d] !== qi && Math.acos(clamp(dot(g.pos(d), q.p), -1, 1)) * KM < rad) { seen[d] = qi; list.push(d); }
        for (const c of list) {
          const dist = Math.acos(clamp(dot(g.pos(c), q.p), -1, 1)) * KM;
          if (head) {
            const w = Math.exp(-((dist / 380) ** 2));
            if (!cte[c]) dth[c] += Math.max(0, 9 + 9 * w - cth[c]); else dth[c] += 4 * w;
          } else if (!cte[c]) {
            dth[c] += dt * 1.6 * Math.exp(-((dist / 70) ** 2));
            if (cth[c] + dth[c] >= SEA) { q.te ||= S.nextTe++; nte[c] = q.te; }
          } else dth[c] += dt * .15 * Math.exp(-((dist / 120) ** 2));
        }
        if (head) { if (cte[c0] && land[plate[c0]] > .015 * tot) { q.tear = c0; ev.push({ text: `A mantle plume head is flooding ${name(plate[c0])} with basalt.`, p: q.p }); } else if (!cte[c0]) ev.push({ text: 'A mantle plume head built an ocean plateau.', p: q.p }); }
        q.fresh = false;
      });
      for (let c = 0; c < N; c++) if (dth[c]) { cth[c] += dth[c]; if (nte[c] && !cte[c]) { cte[c] = nte[c]; coro[c] = NEVER; } }
      for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD) continue; const c = cellOf[i]; if (!dth[c] || pl[i] !== plate[c]) continue; th[i] += dth[c]; if (nte[c] && !te[i]) { te[i] = nte[c]; oro[i] = NEVER; born[i] = now; freshRock(S, i, RK.basalt); } else if (te[i] && dth[c] > 2) coverRock(S, i, RK.basalt, dth[c]); }
    } })();

    // Forces. A plate is pulled towards the trenches where it dives and pushed
    // away from its ridges; the mantle drags on it, more under continents; slow
    // currents below nudge it. Motions drift towards what these add up to, so
    // they change as trenches open, close and get choked by continents.
    (() => { if (o.forces > 0) {
      S.cur ||= [];
      const pull = P.map(() => [0, 0, 0]), landA = new Float64Array(256), sr = 4 * PI / tot, cell = g.cell;
      for (let c = 0; c < N; c++) if (cte[c]) landA[plate[c]] += rowW(c);
      const push = (p, c, other, w) => { if (P[p].dead) return; const q = g.pos(c); let f = [0, 0, 0]; for (let k_ = c * 6, e_ = k_ + 6, e = ADJ[k_]; k_ < e_; e = ADJ[++k_]) if (plate[e] === other || (other < 0 && plate[e] !== p)) f = add(f, sub3(q, g.pos(e))); const m = len(f); if (m) pull[p] = add(pull[p], cross(q, f), w * cell / m); };
      stamp++; sub.forEach((c, k) => { if (mark[c] === stamp) return; mark[c] = stamp; const d = subKey[k] & 255; let edge = false; for (let k_ = c * 6, e_ = k_ + 6, e = ADJ[k_]; k_ < e_; e = ADJ[++k_]) if (plate[e] === d) edge = true; if (edge) push(d, c, d, -1); });
      for (const c of fresh) push(plate[c], c, -1, .35);
      let mean = [0, 0, 0], all = 0; P.forEach((p, i) => { if (!p.dead && area[i]) { mean = add(mean, p.w, area[i]); all += area[i]; } }); mean = scale(mean, 1 / all);
      // Downwellings: each plate turns towards where slabs are sinking under
      // it, the field's slope averaged over the plate.
      const sink = P.map(() => [0, 0, 0]), nS = new Float64Array(256), sv = S.slabF.v, gr = S.slabG && S.sinkT === S.slabFT ? S.slabG : (S.slabG = new Float32Array(MC_N * 3));
      if (S.sinkT !== S.slabFT) for (let k = 0; k < MC_N; k++) { let gx = 0, gy = 0, gz = 0; for (let j = 0; j < 6; j++) { const e = MC.adj[k * 6 + j]; if (e < 0) continue; const dx = MC.px[e] - MC.px[k], dy_ = MC.py[e] - MC.py[k], dz = MC.pz[e] - MC.pz[k], d2 = dx * dx + dy_ * dy_ + dz * dz, dv = (sv[e] - sv[k]) / SLAB.ref / d2 / 3; gx += dv * dx; gy += dv * dy_; gz += dv * dz; } gr[k * 3] = gx; gr[k * 3 + 1] = gy; gr[k * 3 + 2] = gz; }
      S.sinkT = S.slabFT;
      const co = coarseOf.get(S.W) || (coarseOf.set(S.W, Int16Array.from({ length: N }, (_, c) => MC.locate(g.px[c], g.py[c], g.pz[c]))), coarseOf.get(S.W));
      for (let c = 0; c < N; c += 5) { const p = plate[c], k = co[c]; if (p === NONE || P[p].dead) continue; const s_ = sink[p], qx = g.px[c], qy = g.py[c], qz = g.pz[c], gx = gr[k * 3], gy = gr[k * 3 + 1], gz = gr[k * 3 + 2], l_ = Math.sqrt(gx * gx + gy * gy + gz * gz), m_ = l_ ? Math.min(1, l_ * .1) / l_ : 0; s_[0] += (qy * gz - qz * gy) * m_; s_[1] += (qz * gx - qx * gz) * m_; s_[2] += (qx * gy - qy * gx) * m_; nS[p]++; }
      sink.forEach((s_, p) => { if (nS[p]) { s_[0] /= nS[p]; s_[1] /= nS[p]; s_[2] /= nS[p]; } });
      const f = (1 - Math.exp(-dt / 45)) * o.forces / 100, decay = Math.exp(-dt / 60), kick = .12 * D * Math.sqrt(1 - decay * decay);
      P.forEach((p, i) => {
        if (p.dead || !area[i]) return; const n = S.cur[i] || [0, 0, 0];
        S.cur[i] = add(scale(n, decay), [r() - .5, r() - .5, r() - .5], kick * 3.4);
        let t = add(add(scale(pull[i], .008 / ((area[i] + 2 * landA[i]) * sr)), S.cur[i]), sink[i], SLAB.pull * D); const m = len(t); if (m > 1.1 * D) t = scale(t, 1.1 * D / m);
        const a = sub3(p.w, mean); p.w = add(p.w, sub3(t, a), f);
      });
      // A jammed collision resists what pushes it: brake again after the forces.
      brake();
    } })();

    // Rock changes. Crust piled thick in a collision is cooked into
    // metamorphic rock. Continental crust that stays quiet long enough, deep
    // inside a continent, hardens into a shield: crust over 1500 Myr old, no
    // mountain building for 800 Myr. Shields are what cratons are made of.
    // The basement hardens; any sediment or lava over it stays on top.
    (() => { {
      for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i] || th[i] <= 55) continue; const b = S.kb[i] || kind[i]; if (b !== RK.shield && b !== RK.meta) setBase(S, i, RK.meta, th[i] - 50); }
      if (!(now - S.shieldT < 25)) {
        S.shieldT = now; const inner = new Uint8Array(N);
        for (let c = 0; c < N; c++) { if (!cte[c] || cth[c] < SEA) continue; let all = true; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (!cte[d] || cth[d] < SEA) { all = false; break; } inner[c] = all ? 1 : 0; }
        for (let i = 0; i < S.n; i++) {
          if (pl[i] === DEAD || !te[i]) continue; const k2 = S.kb[i] || kind[i];
          if ((k2 === RK.cont || k2 === RK.meta || k2 === RK.sed) && now - born[i] > 1500 && now - oro[i] > 800 && inner[cellOf[i]] && pl[i] === plate[cellOf[i]]) { if (S.kb[i]) S.kb[i] = RK.shield; else kind[i] = RK.shield; }
        }
      }
    } })();

    // Mountains wear down; thick crust spreads.
    simErode(S, g, plate, cte, cth, coro, cellOf, dt, o.wear, trench, ckind);

    // Seas trapped inside continents fill in. When two continents meet, the
    // ocean between them closes first where their edges touch, leaving pockets;
    // sediment from all sides fills them and the squeeze closes them, so they
    // end as lowland in the new belt. Small pockets go fast, large ones slowly;
    // seas larger than about 5 million km² stay seas.
    (() => { { const dt = every('seas', 10); if (dt) {
      const low = new Uint8Array(N); for (let c = 0; c < N; c++) low[c] = cte[c] && cth[c] >= SEA ? 1 : 0; const pc = piecesM(low, g, 0), fillTe = new Uint16Array(N), fillTh = new Float32Array(N), big = .01;
      for (let c = 0; c < N; c++) {
        const k = pc.id[c]; if (low[c] || pc.area[k] >= big) continue;
        // Inner cells wait for the rim: the pocket closes from its shores in.
        let t = 0, edge = false; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (low[d]) { edge = true; t = cte[d]; } if (!edge) continue;
        if (r() > Math.min(1, dt / 5 * Math.sqrt(4e-5 / Math.max(pc.area[k], 4e-5)))) continue;
        fillTe[c] = cte[c] || t; fillTh[c] = Math.max(cth[c], SEA + 1);
      }
      // Shallow seas on drowned continent that land mostly surrounds (behind
      // a narrow strait, say) silt up too, more slowly: rivers from all sides
      // fill the basin into a lowland plain. Seas open to the ocean stay.
      const shelf = new Uint8Array(N); for (let c = 0; c < N; c++) shelf[c] = cte[c] && cth[c] < SEA ? 1 : 0; const sp = piecesM(shelf, g, 1), rimL = new Float64Array(sp.area.length), rimO = new Float64Array(sp.area.length);
      for (let c = 0; c < N; c++) if (shelf[c]) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) { if (low[d]) rimL[sp.id[c]]++; else if (!cte[d]) rimO[sp.id[c]]++; }
      for (let c = 0; c < N; c++) {
        if (!shelf[c] || fillTe[c]) continue; const k = sp.id[c]; if (sp.area[k] > .01 || rimL[k] < 3 * rimO[k]) continue;
        let edge = false; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (low[d]) edge = true; if (!edge) continue;
        if (r() > Math.min(1, dt / 8 * Math.sqrt(4e-5 / Math.max(sp.area[k], 4e-5)))) continue;
        fillTe[c] = cte[c]; fillTh[c] = Math.max(cth[c], SEA + 1);
      }
      // Ocean boxed in by continent closes. Where old ocean floor reaches the
      // open ocean only through gaps narrower than about 1000 km (the inlets
      // between long arms of land, or a basin behind a strait), the continents
      // around it are squeezing it shut: it closes from its shores in, as shelf
      // that silts up later, over a few hundred Myr for a large basin. Young
      // floor (a new rift ocean, say) is left open, and so are basins over
      // about 10 million km².
      // Checked every other time (every 20 Myr), at twice the pace.
      if ((S.every.boxedK = ((S.every.boxedK | 0) + 1) % 2) === 0) {
        const R = Math.max(1, Math.round(500 / g.cell)), far = new Int16Array(N).fill(-1), q = new Int32Array(N); let h = 0, t = 0;
        for (let c = 0; c < N; c++) if (cte[c]) { far[c] = 0; q[t++] = c; }
        while (h < t) { const c = q[h++]; if (far[c] >= R) continue; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (far[d] < 0) { far[d] = far[c] + 1; q[t++] = d; } }
        // Water more than R from any coast, in pieces: straits narrower than 2R part them.
        const deep = new Uint8Array(N); for (let c = 0; c < N; c++) deep[c] = far[c] < 0 ? 1 : 0;
        const dp = piecesM(deep, g, 1); let main = -1; for (let k = 0; k < dp.area.length; k++) if (dp.label[k] === 1 && (main < 0 || dp.area[k] > dp.area[main])) main = k;
        // Every ocean point takes the piece of the deep water nearest it; points no deep water reaches lie in narrow inlets.
        const own = new Int32Array(N).fill(-1); h = t = 0; for (let c = 0; c < N; c++) if (deep[c]) { own[c] = dp.id[c]; q[t++] = c; }
        while (h < t) { const c = q[h++]; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (own[d] < 0 && !cte[d]) { own[d] = own[c]; q[t++] = d; } }
        // Shores move in about 2 km per Myr, whatever the mesh's detail.
        const p = Math.min(1, 2 * dt / 20 * 39 / g.cell);
        for (let c = 0; c < N; c++) {
          if (cte[c] || fillTe[c] || now - cborn[c] < 80) continue; const k = own[c];
          if (k === main || (k >= 0 && dp.area[k] > .02)) continue;
          let te_ = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d]) te_ = cte[d]; if (!te_ || r() > p) continue;
          fillTe[c] = te_; fillTh[c] = Math.max(cth[c], SEA - 3); S.boxed = (S.boxed || 0) + 1;
        }
      }
      for (let c = 0; c < N; c++) if (fillTe[c]) { cte[c] = fillTe[c]; cth[c] = fillTh[c]; }
      for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD) continue; const c = cellOf[i]; if (!fillTe[c] || pl[i] !== plate[c]) continue; if (!te[i]) { te[i] = fillTe[c]; born[i] = now; freshRock(S, i, RK.sed); } else coverRock(S, i, RK.sed, 2); th[i] = Math.max(th[i], fillTh[c]); }
    } } })();

    // Sea level. The ocean follows the land: when more of the continents is
    // dry than when the world began, the sea creeps over low coastal plains;
    // when less, shallow shelves come up. So the share of dry land holds near
    // where it started instead of drifting with every collision and rift.
    (() => { {
      // It holds dry land as a share of the continental crust, not of the
      // globe: when collisions shorten the continents, the sea must not fall
      // and lift every continent to make up the lost area.
      let dry = 0, cc = 0; for (let c = 0; c < N; c++) if (cte[c]) { cc++; if (cth[c] >= SEA) dry++; }
      S.dry0 ??= clamp(dry / N, .15, .45); const off = dry / N - S.dry0 * (S.cc0 ? cc / N / S.cc0 : 1), dTh = new Float32Array(N);
      // A world still being grown has its sea level set once it is done.
      if (Math.abs(off) > .005 && o.level !== false) {
        // The sea itself rises or falls: every continent sinks or lifts alike
        // (thickness here stands for height above the sea floor).
        const k = Math.min(1, Math.abs(off) * 30) * dt * .06 * Math.sign(off);
        for (let c = 0; c < N; c++) if (cte[c]) dTh[c] = -k;
        for (let c = 0; c < N; c++) if (dTh[c]) cth[c] += dTh[c];
        for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i]) continue; const c = cellOf[i]; if (dTh[c] && pl[i] === plate[c]) th[i] += dTh[c]; }
      }
    } })();

    // Breakups. A plate splits along its weakest line: old sutures (if
    // allowed) and worn belts first; uneven strength makes the line wander.
    // Three things start one: a mantle plume rising under a continent; the
    // stress of a long collision, cracking the upper plate across the front;
    // and heat building under a big continent that has not split for long.
    // A suture is weakest when young and heals over `heal` Myr. A shield (see
    // rock changes) is a craton: a rift goes round it if it can.
    const heal = o.sutureRift === false ? 0 : o.heal ?? 500;
    const weakCost = c => {
      if (!cte[c]) return .7;
      // A suture of unknown age (a drawn world) counts as part healed.
      if (heal > 0) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && cte[d] !== cte[c]) { const age = coro[c] <= NEVER / 2 ? heal * .4 : now - coro[c]; if (age < heal) return .12 + .88 * age / heal; break; }
      // Rock: a shield is hard to cross, a sedimentary basin easy.
      return (now - coro[c] > 40 && cth[c] > 42 ? .45 : 1) * ROCK[mk(c)].strength;
    };
    // Uneven strength along a rift's way: fixed for a world, so work it out
    // once per point, when first needed.
    if (!S.ripple || S.ripple.length !== N) S.ripple = new Float64Array(N).fill(NaN);
    const ripple = c => { let v = S.ripple[c]; if (v !== v) { const q = g.pos(c); v = S.ripple[c] = (noise(q, 5, 3.7, S.seed) + .55 * noise(q, 13, 8.1, S.seed) + .3 * noise(q, 31, 1.3, S.seed)) / 1.85; } return v; };
    // A rift crosses its plate: running along the plate's own edge would cut
    // nothing off, so the edge costs far more than any crust.
    const path = (p, a, b) => {
      const cost = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), H = heap();
      cost[a] = 0; H.push(0, a);
      while (H.size) {
        const k = H.top(), c = H.pop(); if (k > cost[c]) continue; if (c === b) break;
        for (let e = c * 6; e < c * 6 + 6; e++) { const d = ADJ[e]; if (plate[d] !== p) continue; const n = ripple(d), k2 = k + g.cell * weakCost(d) * (.2 + 1.6 * clamp(.5 + .9 * n, 0, 1)) * (d !== b && !inside(d, p) ? 15 : 1); if (k2 < cost[d]) { cost[d] = k2; prev[d] = c; H.push(k2, d); } }
      }
      if (prev[b] < 0 && a !== b) return null; const line = []; for (let c = b; c >= 0 && c !== a; c = prev[c]) line.push(c); line.push(a); return line;
    };
    /** How a line would cut plate p: the pieces either side, and whether that
     *  is a real breakup (two large pieces, land on both sides if it has land). */
    const parts = (p, line) => {
      const cut = new Uint8Array(N); let onLand = 0, onSuture = 0; for (const c of line) { cut[c] = 1; if (cte[c]) { onLand++; if (weakCost(c) < .5) onSuture++; } }
      // A line one point wide can leak between points; three wide cannot.
      for (const c of line) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] === p) cut[d] = 1;
      const comp = new Int32Array(N).fill(-1), size = [];
      for (let c = 0; c < N; c++) {
        if (plate[c] !== p || cut[c] || comp[c] >= 0) continue; const id = size.length; let h = 0, t = 0; queue[t++] = c; comp[c] = id;
        while (h < t) { const e = queue[h++]; for (let k_ = e * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (plate[d] === p && !cut[d] && comp[d] < 0) { comp[d] = id; queue[t++] = d; } }
        size.push(t);
      }
      const order = size.map((_, i) => i).sort((a, b) => size[b] - size[a]);
      const landOn = [0, 0]; for (let c = 0; c < N; c++) if (cte[c] && plate[c] === p && (comp[c] === order[0] || comp[c] === order[1])) landOn[comp[c] === order[0] ? 0 : 1]++;
      const ok = order.length > 1 && size[order[1]] > .01 * tot && (land[p] < .015 * tot || Math.min(...landOn) > .2 * Math.max(...landOn));
      return { comp, size, order, ok, along: onLand && onSuture > onLand * .3 ? ' along an old suture' : '' };
    };
    /** Start a rift across plate p. `via` (a point it must cross) and `ends`
     *  are optional; without ends it runs across the plate along `u`. The
     *  plate does not break yet: see the rifts below. */
    const split = (p, { via = -1, u = null, ends = null, why = '' }) => {
      if (S.rifts.some(f => f.p === p)) return false;
      let c0; if (via >= 0) c0 = g.pos(via); else { let mx = 0, my = 0, mz = 0; for (let c = 0; c < N; c++) if (plate[c] === p && cte[c]) { const q = g.pos(c); mx += q[0]; my += q[1]; mz += q[2]; } c0 = norm([mx, my, mz]); }
      // A rift through a plate with a continent runs through the continent,
      // not round it through the ocean: it passes the continent's middle.
      if (via < 0 && !ends && land[p] > .015 * tot) { let bd = -2; for (let c = 0; c < N; c++) if (plate[c] === p && cte[c]) { const d = dot(g.pos(c), c0); if (d > bd) { bd = d; via = c; } } }
      let s0 = -1, s1 = -1;
      if (ends) [s0, s1] = ends;
      else { u = u || rotate(east(c0), c0, r() * 2 * PI); let b0 = -9, b1 = 9; for (let c = 0; c < N; c++) { if (plate[c] !== p || inside(c, p)) continue; const d = dot(g.pos(c), u); if (d > b0) { b0 = d; s0 = c; } if (d < b1) { b1 = d; s1 = c; } } }
      if (s0 < 0 || s1 < 0 || s0 === s1) return false;
      let line; if (via >= 0 && plate[via] === p) { const a = path(p, s0, via), b = a && path(p, via, s1); line = a && b ? a.concat(b) : null; } else line = path(p, s0, s1);
      if (!line) return false;
      const t = parts(p, line); if (!t.ok || !(P.length < 250 || P.some(q => q.dead && q.gone < now))) return false;
      const pts = new Float32Array(line.length * 3); line.forEach((c, k) => pts.set(g.pos(c), k * 3));
      S.rifts.push({ p, pts, start: now, dur: 15 + 15 * r(), why });
      ev.push({ text: `${why ? why + ' ' : ''}${name(p)} is rifting${t.along}: a rift valley is opening.`, p: c0 });
      return true;
    };
    /** The plate breaks along a rift that has run its course. */
    const separate = (p, t, why) => {
      const { comp, size, order } = t, stay = order[0], go = order[1], free = P.findIndex(q => q.dead && q.gone < now), id = free >= 0 ? free : P.length, np = newPlate(S), ren = new Map(), cA = [0, 0, 0], cB = [0, 0, 0];
      const rename = v => { let x = ren.get(v); if (x === undefined) ren.set(v, x = S.nextTe++); return x; };
      for (let c = 0; c < N; c++) { if (comp[c] === stay) { const q = g.pos(c); cA[0] += q[0]; cA[1] += q[1]; cA[2] += q[2]; } else if (comp[c] === go) { const q = g.pos(c); cB[0] += q[0]; cB[1] += q[1]; cB[2] += q[2]; plate[c] = id; if (cte[c]) cte[c] = rename(cte[c]); } }
      for (let i = 0; i < S.n; i++) if (pl[i] === p && comp[cellOf[i]] === go) { pl[i] = id; if (te[i]) te[i] = rename(te[i]); }
      // The two halves turn away from each other about the rift; together
      // they keep the motion the plate had.
      const k = norm(cross(norm(cA), norm(cB))), v = (.35 + .35 * r()) * D, w = P[p].w, a = size[stay], b = size[go];
      P[p].w = add(w, k, -v * b / (a + b)); np.w = add(w, k, v * a / (a + b)); np.split = P[p].split = now; P[id] = np; area[id] = b; area[p] -= b; if (S.cur) S.cur[id] = null;
      S.stress[id] = 0; S.stress[p] = 0;
      for (const key of [...S.pairs.keys()]) if (key >> 8 === id || (key & 255) === id) S.pairs.delete(key);
      for (const key of [...S.arcs.keys()]) if (key >> 8 === id || (key & 255) === id) S.arcs.delete(key);
      ev.push({ text: `${why ? why + ' ' : ''}${name(p)} split${t.along}. ${np.name} is moving away; a new ocean opens.`, p: norm(add(cA, cB)) });
    };
    /** Cut a microplate out of plate p: the connected part within about `rad`
     *  km of point c0, with a ragged edge. It keeps p's motion plus a spin
     *  about its centre and a drift (an angular velocity). Its plate, or -1. */
    const carve = (p, c0, rad, spin, drift) => {
      const free = P.findIndex(q => q.dead && q.gone < now);
      if (P[p].dead || plate[c0] !== p || !(P.length < 250 || free >= 0)) return -1;
      const q0 = g.pos(c0), inn = new Uint8Array(N), list = [c0]; inn[c0] = 1;
      for (let h = 0; h < list.length; h++) for (let k_ = list[h] * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) {
        if (inn[d] || plate[d] !== p) continue; const q = g.pos(d);
        if (Math.acos(clamp(dot(q, q0), -1, 1)) * KM < rad * (1 + .35 * noise(q, 6, 9.9, S.seed))) { inn[d] = 1; list.push(d); }
      }
      if (list.length < .0004 * tot || list.length > .006 * tot || list.length > area[p] * .4) return -1;
      const id = free >= 0 ? free : P.length, np = newPlate(S);
      np.name = np.name.replace(/^Plate/, 'Microplate');
      for (const c of list) plate[c] = id;
      for (let i = 0; i < S.n; i++) if (pl[i] === p && inn[cellOf[i]]) pl[i] = id;
      np.w = add(add(P[p].w, q0, spin), drift); np.split = now; P[id] = np; area[id] = list.length; area[p] -= list.length; if (S.cur) S.cur[id] = null; S.stress[id] = 0;
      for (const key of [...S.pairs.keys()]) if (key >> 8 === id || (key & 255) === id) S.pairs.delete(key);
      for (const key of [...S.arcs.keys()]) if (key >> 8 === id || (key & 255) === id) S.arcs.delete(key);
      return id;
    };
    const tangent = (c, v) => { const q = g.pos(c), t = sub3(v, scale(q, dot(v, q))); return len(t) > 1e-9 ? norm(t) : east(q); };
    // Rifts take time. The plate stays whole while the crust along the line
    // stretches, a little each step: a rift valley, then a narrow sea. Only
    // then does it break. A rift whose line a collision or join has broken up
    // fails, leaving a sunken basin.
    S.rifts ||= [];
    S.rifts = S.rifts.filter(f => {
      const p = f.p; if (P[p].dead) return false;
      const m = R[p]; if (m) for (let k = 0; k < f.pts.length; k += 3) { const a = f.pts[k], b = f.pts[k + 1], c = f.pts[k + 2]; f.pts[k] = m[0] * a + m[1] * b + m[2] * c; f.pts[k + 1] = m[3] * a + m[4] * b + m[5] * c; f.pts[k + 2] = m[6] * a + m[7] * b + m[8] * c; }
      const seen = new Set(), line = []; let all = 0;
      for (let k = 0; k < f.pts.length; k += 3) { all++; const c = g.locate(f.pts[k], f.pts[k + 1], f.pts[k + 2]); if (plate[c] === p && !seen.has(c)) { seen.add(c); line.push(c); } }
      if (line.length < all * .6) { ev.push({ text: `The rift in ${name(p)} failed, leaving a sunken basin.`, p: g.pos(line[0] ?? 0) }); return false; }
      const lp = new Float32Array(line.length * 3); line.forEach((c, k) => lp.set(g.pos(c), k * 3));
      const near = nearestM(line, lp, g, plate, 220), step = Math.min(1, dt / f.dur), thin = new Float32Array(N);
      for (let c = 0; c < N; c++) if (near.K[c] >= 0 && cte[c]) { const q = g.pos(c), v = clamp(.9 + .25 * noise(q, 3, 4.4, S.seed), .7, 1.1), T = clamp(.55 * Math.exp(-near.dist[c] / 75) * v, 0, .6); thin[c] = 1 - (1 - T) ** step; cth[c] *= 1 - thin[c]; }
      for (let i = 0; i < S.n; i++) { if (pl[i] !== p || !te[i]) continue; const x = thin[cellOf[i]]; if (x) th[i] = Math.max(14, th[i] * (1 - x)); }
      if (now - f.start < f.dur) return true;
      const t = parts(p, line);
      if (t.ok && (P.length < 250 || P.some(q => q.dead && q.gone < now))) {
        separate(p, t, '');
        // Now and then a sliver at one end of the rift breaks away on its own.
        if (r() < .3 && micro() < S.microTarget + 2) {
          const c = line[Math.floor(line.length * (r() < .5 ? .12 : .88))], q = g.pos(c), id = carve(plate[c], c, 250 + 150 * r(), (r() - .5) * .8 * D, scale(cross(q, rotate(east(q), q, r() * 2 * PI)), .25 * D));
          if (id >= 0) ev.push({ text: `A sliver at the end of the rift broke away as ${P[id].name}.`, p: q });
        }
      } else ev.push({ text: `The rift in ${name(p)} stalled, leaving a sunken basin.`, p: g.pos(line[0]) });
      return false;
    });
    S.stress ||= new Float32Array(256);
    const canSplit = () => o.breakups > 0 && alive() < 200;
    // A plume head under a continent tears it apart.
    for (const q of S.plumes) if (q.tear >= 0 && canSplit()) { const c = q.tear, p = plate[c]; q.tear = -1; if (cte[c] && land[p] > .015 * tot) split(p, { via: c, why: 'A mantle plume rose under it.' }); }
    // A long collision cracks the upper plate, across the front.
    for (let p = 0; p < P.length; p++) S.stress[p] *= Math.exp(-dt / 60);
    for (const [, s] of stats) if (s.collide) { const q = S.pairs.get(pairKey(s.a, s.b)), up = q && q.over >= 0 ? q.over : s.a; S.stress[up] += dt; }
    (() => { for (let p = 0; p < P.length; p++) {
      if (P[p].dead || !canSplit() || S.stress[p] < 30 || land[p] < .02 * tot || r() > dt / 50 * o.breakups / 1.5) continue;
      // Front: this plate's points where crust was pushed under it.
      let fx = 0, fy = 0, fz = 0, nf = 0; for (let c = 0; c < N; c++) if (stack[c] > 0 && plate[c] === p) { const q = g.pos(c); fx += q[0]; fy += q[1]; fz += q[2]; nf++; }
      if (!nf) continue; const f = norm([fx, fy, fz]); let s0 = -1, s1 = -1, b0 = 9, b1 = -9;
      for (let c = 0; c < N; c++) { if (plate[c] !== p || inside(c, p)) continue; const d = dot(g.pos(c), f); if (d > b1) { b1 = d; s0 = c; } if (d < b0) { b0 = d; s1 = c; } }
      if (split(p, { ends: [s0, s1], why: 'Squeezed by a long collision.' })) S.stress[p] = 0;
    } })();
    // A long collision squeezes a block out sideways at the end of its front,
    // as Anatolia slides west away from the Arabia–Eurasia collision.
    (() => { for (const [key, s] of stats) {
      if (!s.collide || !canSplit()) continue; const q = S.pairs.get(key);
      if (!q || q.coll < 20 || now - (q.esc ?? -1e9) < 80 || micro() >= S.microTarget + 2 || r() > dt / 40) continue;
      const up = q.over >= 0 ? q.over : s.a; let fx = 0, fy = 0, fz = 0;
      for (const c of s.cells) { const v = g.pos(c); fx += v[0]; fy += v[1]; fz += v[2]; }
      const f = norm([fx, fy, fz]); let e = -1, bd = 2; for (const c of s.cells) { const d = dot(g.pos(c), f); if (d < bd) { bd = d; e = c; } }
      if (e < 0) continue;
      // The block's centre: continent of the upper plate a little behind the end.
      const pe = g.pos(e), list = [e], seenC = new Set([e]); let c0 = -1, bestD = 1e9;
      for (let h = 0; h < list.length && h < 4000; h++) for (let k_ = list[h] * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) {
        if (seenC.has(d)) continue; seenC.add(d); const km = Math.acos(clamp(dot(g.pos(d), pe), -1, 1)) * KM; if (km > 600) continue; list.push(d);
        if (plate[d] === up && cte[d] && Math.abs(km - 250) < bestD) { bestD = Math.abs(km - 250); c0 = d; }
      }
      if (c0 < 0) continue; const qc = g.pos(c0), away = tangent(c0, sub3(pe, scale(f, 1)));
      const id = carve(up, c0, 300 + 250 * r(), (r() - .5) * .6 * D, scale(cross(qc, away), (.4 + .5 * r()) * D));
      if (id >= 0) { q.esc = now; ev.push({ text: `The collision of ${name(s.a)} and ${name(s.b)} squeezed ${P[id].name} out sideways.`, p: qc }); }
    } })();
    // Heat under a big continent, and the odd large ocean plate.
    // Too few large plates, or one too large (over about 18% of the planet;
    // the Pacific is 20%), and breakups come much sooner, the huge plate first.
    let huge = 0; for (let p = 0; p < P.length; p++) if (!P[p].dead) huge += Math.max(0, area[p] / tot - .18);
    const boost = 1 + 8 * Math.max(0, target - large()) / target + 40 * huge;
    // Continents break at the set rate, the long-joined and large first. When
    // there are too few large plates, the extra breakups split ocean plates
    // (as the Farallon plate broke into Nazca and Cocos), not continents:
    // splitting continents to keep the count up shattered them.
    const topUp = r() < o.breakups * dt / 100 * (boost - 1);
    (() => { if (canSplit() && (topUp || r() < o.breakups * dt / 100)) for (let tries = 0; tries < 6; tries++) {
      const wt = topUp ? (q => Math.max(0, area[q] - 3 * land[q]) ** 2 + (area[q] > .18 * tot ? (4 * (area[q] - .15 * tot)) ** 2 : 0)) : (q => land[q] ** 2 * (1 + Math.min(2, (now - (P[q].split ?? S.start ?? 0)) / 200)) + (area[q] > .18 * tot ? (4 * (area[q] - .15 * tot)) ** 2 : 0));
      const can = []; let sum = 0; for (let p = 0; p < P.length; p++) if (!P[p].dead && wt(p) > (.015 * tot) ** 2) { can.push(p); sum += wt(p); }
      let p = -1, pick = r() * sum; for (const q of can) { pick -= wt(q); if (pick <= 0) { p = q; break; } }
      if (p >= 0 && split(p, {})) break;
    } })();

    // A pinhole of sea in a plate's land fills in: crust grows unevenly.
    (() => { { const dt = every('pinholes', 10); if (dt) {
      const fill = new Uint16Array(N);
      for (let c = 0; c < N; c++) {
        if (cte[c]) continue; let n = 0, t = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && plate[d] === plate[c]) { n++; t = cte[d]; }
        if (n >= 5) fill[c] = t;
      }
      for (let c = 0; c < N; c++) if (fill[c]) { cte[c] = fill[c]; cth[c] = Math.max(cth[c], ARC_LAND); }
      for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || te[i]) continue; const t = fill[cellOf[i]]; if (t) { te[i] = t; th[i] = Math.max(th[i], ARC_LAND); born[i] = now; freshRock(S, i, RK.sed); } }
    } } })();
    // Specks of one terrane inside another's land are noise from the sampling
    // and from arcs docking piece by piece: they join the land around them.
    (() => { { const dt = every('specks', 10); if (dt) {
      const seen = new Uint8Array(N), list = [], nt = new Uint16Array(N), most = 120 * (W / 1024) ** 2, tally = new Map(); let any = false;
      for (let c0 = 0; c0 < N; c0++) {
        const t = cte[c0]; if (!t || seen[c0]) continue; list.length = 0; list.push(c0); seen[c0] = 1;
        for (let h = 0; h < list.length && list.length <= most; h++) for (let k_ = (list[h]) * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (!seen[d] && cte[d] === t) { seen[d] = 1; list.push(d); }
        if (list.length > most) { for (let h = 0; h < list.length; h++) for (let k_ = (list[h]) * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (!seen[d] && cte[d] === t) { seen[d] = 1; list.push(d); } continue; }
        tally.clear(); for (const c of list) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && cte[d] !== t) tally.set(cte[d], (tally.get(cte[d]) || 0) + 1);
        let b = 0, bc = 0; tally.forEach((v, k) => { if (v > bc) { bc = v; b = k; } }); if (!b) continue;
        for (const c of list) { cte[c] = b; nt[c] = b; } any = true;
      }
      if (any) for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i]) continue; const v = nt[cellOf[i]]; if (v) te[i] = v; }
    } } })();

    // Crust budget. Arcs, sediment and filled seas add continental crust and
    // trenches scrape some off; the rest of the balance is kept at the outer
    // edge of the shelves. Thin margin crust facing the deep ocean settles as
    // it cools and stretches, and once thin enough it is ocean floor. It
    // settles faster while the continents hold more crust than the world
    // began with, and if they still hold too much the thinnest margins go
    // first, so the share of continental crust holds near where it started.
    (() => { {
      let cc = 0; for (let c = 0; c < N; c++) if (cte[c]) cc++;
      S.cc0 ??= cc / N; const over = cc / N - S.cc0; S.ccOver = over;
      // Margins stretch. Collisions shorten continents, trading area for
      // height. To make it back, when the continents hold less crust than the
      // world began with, the plate's quiet thick crust thins (spreading and
      // collapsing, as the Basin and Range did) and its margins stretch out:
      // old ocean floor beside the continent becomes thinned continental
      // shelf. Volume is kept: what the shelf gains, thick crust loses.
      if (over < -.002) {
        const quota = Math.floor(Math.min((-over - .002) * .5, .002 * dt) * N), cand = [];
        const hiN = c => { let m = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && plate[d] === plate[c] && cth[d] > m) m = cth[d]; return m; };
        // The quota best (beside the thickest crust, with some noise), kept in
        // a small heap rather than sorting every candidate.
        const Hq = heap();
        for (let c = 0; c < N; c++) { if (cte[c] || now - cborn[c] < 30) continue; const m = hiN(c); if (!m) continue; const k = m + 4 * r(); if (Hq.size < quota) Hq.push(k, c); else if (quota && k > Hq.top()) { Hq.pop(); Hq.push(k, c); } }
        const pick = [], need = new Float64Array(256), have = new Float64Array(256), SH = SEA - 5;
        while (Hq.size) pick.push(Hq.pop()); pick.reverse(); for (const c of pick) need[plate[c]] += SH - cth[c];
        for (let c = 0; c < N; c++) if (cte[c] && cth[c] > 34 && now - coro[c] > 20) have[plate[c]] += cth[c] - 34;
        const take = Float64Array.from(have, (h, p) => h > 0 ? Math.min(1, need[p] / h) : 0), nt = new Uint16Array(N), dE = new Float32Array(N);
        for (const c of pick) { if (!take[plate[c]]) continue; let t = 0; for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && plate[d] === plate[c]) t = cte[d]; if (!t) continue; const g0 = Math.max(0, SH - cth[c]) * Math.min(1, have[plate[c]] / Math.max(1e-9, need[plate[c]])); cte[c] = nt[c] = t; dE[c] = g0; cth[c] += g0; ckind[c] = RK.cont; }
        for (let c = 0; c < N; c++) if (cte[c] && !nt[c] && cth[c] > 34 && now - coro[c] > 20 && take[plate[c]]) { const d = (cth[c] - 34) * take[plate[c]]; dE[c] = -d; cth[c] -= d; }
        for (let i = 0; i < S.n; i++) {
          if (pl[i] === DEAD) continue; const c = cellOf[i]; if (!dE[c] || pl[i] !== plate[c]) continue;
          if (nt[c] && !te[i]) { te[i] = nt[c]; freshRock(S, i, RK.cont); born[i] = now; th[i] = cth[c]; } else if (!te[i] === !cte[c]) th[i] = cth[c];
        }
      }
      const settle = dt * .012 * clamp(1 + over * 60, .3, 4), cut = new Uint8Array(N), sank = new Float32Array(N), cand = []; let ncut = 0;
      for (let c = 0; c < N; c++) {
        if (!cte[c] || cth[c] >= SEA - 1) continue; let deep = 0, same = 0;
        for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) { if (!cte[d]) deep++; else if (plate[d] === plate[c]) same++; }
        if (!deep) continue; sank[c] = Math.min(settle, cth[c] - OCEAN); cth[c] -= sank[c];
        if (same > 4) continue; if (cth[c] < 15) { cut[c] = 1; ncut++; } else cand.push(c);
      }
      if (over > .004) {
        let quota = Math.min((over - .004) * .5, .0015 * dt) * N - ncut; const key = new Float32Array(N); for (const c of cand) key[c] = cth[c] + 4 * r(); cand.sort((a, b) => key[a] - key[b]);
        for (let h = 0; h < cand.length && quota > 0; h++, quota--) cut[cand[h]] = 1;
      }
      for (let c = 0; c < N; c++) if (cut[c]) { cte[c] = 0; cth[c] = OCEAN; }
      for (let i = 0; i < S.n; i++) { if (pl[i] === DEAD || !te[i]) continue; const c = cellOf[i]; if (pl[i] !== plate[c]) continue; if (cut[c]) { te[i] = 0; th[i] = OCEAN; freshRock(S, i, RK.ocean); } else if (sank[c] && th[i] < SEA - 1) th[i] = Math.max(OCEAN, th[i] - sank[c]); }
    } })();

    // Tidy: retire plates with nothing left, drop dead particles.
    // The deforming zone. Continental crust is buoyant and, over millions of
    // years, viscous: where two continents collide, only part of the
    // convergence carries the lower one under (more for a small block, less
    // for a large continent); the rest is taken up by both continents
    // shortening and thickening across a broad zone. Crust in the zone moves
    // partway to the pair's shared motion, fully at the contact and less with
    // distance. Distance is counted through crust, longer through weak crust
    // (young sutures, sediment, hot thick crust), so the strain gathers there,
    // and shorter through a shield, which moves almost rigidly and pushes into
    // the softer crust around it like an indenter. Used by the next step.
    (() => { {
      const zb = S.zb, zp = S.zp, ze = S.ze, ZW = []; zb.fill(0, 0, S.n); ze.fill(0, 0, S.n);
      const wkM = new Float64Array(N).fill(-1), wk = c => { const m_ = wkM[c]; return m_ >= 0 ? m_ : (wkM[c] = wk0(c)); }, wk0 = c => {
        let k = Math.pow(ROCK[mk(c)].strength, -1.6);
        if (heal > 0) for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) if (cte[d] && cte[d] !== cte[c]) { const age = coro[c] <= NEVER / 2 ? heal * .4 : now - coro[c]; if (age < heal) k *= 1 + 2 * (1 - age / heal); break; }
        return cth[c] > 45 ? k * 1.4 : k;
      };
      const best = new Float32Array(N).fill(Infinity), slot = new Int16Array(N).fill(-1), bmax = [], Ls = [], zd = new Float64Array(N), zst = new Int32Array(N); let zs = 0;
      for (const [key, s] of stats) {
        if (!s.collide || !s.cells.length) continue; const q = S.pairs.get(key); if (!q || q.locked || P[s.a].dead || P[s.b].dead) continue;
        // Wide: on Earth India's push folds Asia 2,000-3,000 km inland.
        const sc = pairScale.get(key) ?? .6, L = 350 + 450 * sc, most = Math.min(2500, 3 * L), k = ZW.length, aa = S.area[s.a] || 1e-9, ab = S.area[s.b] || 1e-9;
        bmax.push(.55 + .25 * sc); Ls.push(L);
        // How weak each side is near the front: mean weakness, weighted by
        // closeness to the contact (filled in by the search below).
        let wa = 0, na = 0, wb = 0, nb = 0;
        const H = heap(); zs++; const dget = c => zst[c] === zs ? zd[c] : Infinity, dset = (c, v) => { zst[c] = zs; zd[c] = v; };
        for (const c of s.cells) if (cte[c]) { dset(c, 0); H.push(0, c); }
        while (H.size) {
          const d0 = H.top(), c = H.pop(); if (d0 > dget(c)) continue;
          if (d0 < best[c]) { best[c] = d0; slot[c] = k; }
          { const f = Math.exp(-d0 / L), v = wk(c) * f; if (plate[c] === s.a) { wa += v; na += f; } else { wb += v; nb += f; } }
          for (let k_ = c * 6, e_ = k_ + 6, d = ADJ[k_]; k_ < e_; d = ADJ[++k_]) {
            if (!cte[d] || (plate[d] !== s.a && plate[d] !== s.b)) continue; const nd = d0 + g.cell * wk(d);
            if (nd <= most && nd < dget(d)) { dset(d, nd); H.push(nd, d); }
          }
        }
        // The shared motion leans to the stiffer side, so the weaker one
        // yields and folds, whatever its size: a soft, sutured, hot continent
        // crumples against a shield even when it is the larger. Size counts
        // a little (a large plate carries more push).
        const ka = Math.sqrt(aa) / Math.pow(na ? wa / na : 1, 1.5), kb = Math.sqrt(ab) / Math.pow(nb ? wb / nb : 1, 1.5);
        ZW.push(scale(add(scale(P[s.a].w, ka), P[s.b].w, kb), 1 / (ka + kb)));
      }
      for (let i = 0; i < S.n; i++) {
        if (pl[i] === DEAD || !te[i]) continue; const c = cellOf[i], k = slot[c]; if (k < 0 || pl[i] !== plate[c]) continue;
        const b = bmax[k] * Math.exp(-best[c] / Ls[k]); if (b < .02) continue;
        const wp = P[pl[i]].w, W2 = ZW[k], dv = [W2[0] - wp[0], W2[1] - wp[1], W2[2] - wp[2]], v = Math.hypot(dv[1] * z[i] - dv[2] * y[i], dv[2] * x[i] - dv[0] * z[i], dv[0] * y[i] - dv[1] * x[i]) * KM;
        zb[i] = b; zp[i] = k; ze[i] = Math.min(.02, .7 * b * wk(c) / Ls[k] * v);   // all of it: the crowding that follows only removes the area it came from
      }
      S.zoneW = ZW;
    } })();

    for (let p = 0; p < P.length; p++) if (!P[p].dead && !area[p]) { P[p].dead = true; ev.push({ text: `${name(p)} has dived under its neighbours and is gone.`, p: null }); }
    for (let i = 0; i < S.n; i++) if (pl[i] !== DEAD && P[pl[i]].dead) pl[i] = DEAD;
    P.forEach(p => { if (p.dead && p.gone === undefined) p.gone = now; });
    // Drop dead particles, once there are enough of them to be worth it.
    let dead = 0; for (let i = 0; i < S.n; i++) if (pl[i] === DEAD) dead++;
    // The living ones are put in the order of their mesh points, so work done
    // particle by particle reads the mesh in order rather than all over.
    if (dead > S.n * .04) {
      const n0 = S.n, cnt = new Int32Array(N + 2), at = c => c >= 0 && c < N ? c + 1 : N + 1;
      for (let i = 0; i < n0; i++) if (pl[i] !== DEAD) cnt[at(i < cellOf.length ? cellOf[i] : -1)]++;
      for (let c = 1; c < N + 2; c++) cnt[c] += cnt[c - 1];
      const ord = new Int32Array(cnt[N + 1]); for (let i = 0; i < n0; i++) if (pl[i] !== DEAD) ord[cnt[at(i < cellOf.length ? cellOf[i] : -1) - 1]++] = i;
      for (const [key, T] of PARTS) { const a = S[key], b = new T(ord.length); for (let k = 0; k < ord.length; k++) b[k] = a[ord[k]]; a.set(b); }
      S.n = ord.length;
    }
    S.area = area;
    // Terrane numbers run out after very long runs: number them afresh.
    if (S.nextTe > 6e4) { const m = new Map(); for (let i = 0; i < S.n; i++) if (te[i]) { let v = m.get(te[i]); if (!v) m.set(te[i], v = m.size + 1); te[i] = v; } for (let c = 0; c < N; c++) if (cte[c]) { let v = m.get(cte[c]); if (!v) m.set(cte[c], v = m.size + 1); cte[c] = v; } S.nextTe = m.size + 2; S.arcs.clear(); }
    // One plate stays still; every motion is measured from it.
    let ref = P.findIndex(p => p.reference && !p.dead); if (ref < 0) { ref = area.indexOf(Math.max(...area)); P[ref].reference = true; }
    const w0 = P[ref].w; P.forEach((p, i) => { p.reference = i === ref; if (!p.dead) p.w = sub3(p.w, w0); });
    for (const [key, q] of S.pairs) if (now - q.seen > 40) S.pairs.delete(key);

    // Out: dense plate numbers, and grids for the page.
    const live = [], map = new Uint8Array(256).fill(NONE); P.forEach((p, i) => { if (!p.dead) { map[i] = live.length; live.push(i); } });
    const gg = grid(W), GN = gg.N, lut = g.lut, cand = new Uint8Array(GN), crust = new Uint8Array(GN), rock = newRock(GN);
    outGrids(GN, lut, map, plate, cth, cborn, cte, coro, ckind, ckb, ccv, now, cand, crust, rock);
    const plates = live.map(i => { const p = P[i], m = toPole(scale(p.w, 1e-6)); return { key: p.key, name: p.name, colour: p.colour, pole: m.pole, rate: p.reference ? 0 : m.rate, reference: p.reference, isPlate: true }; });
    const dives = []; for (const [key, q] of S.pairs) { const a = key >> 8, b = key & 255; if (q.over >= 0 && !q.byCont && now - q.seen <= 2 * dt && map[a] !== NONE && map[b] !== NONE) dives.push([P[a].key, P[b].key, P[q.over === a ? b : a].key]); }
    const slabs = S.slabs.map(b => ({ p: b.p.map(v => +v.toFixed(5)), m: +b.m.toFixed(4), born: Math.round(b.born) }));
    return { cand, crust, rock, plates, time: now, dives, goal: { cc: S.cc0, dry: S.dry0 }, slabs, events: ev.map(e => ({ ...e, time: now })) };
  }

  // ---- continents from a short history ---------------------------------------
  // Drawn or random continents look made up. Real ones are welded from many
  // blocks that collided, rifted and wore down. So: scatter small blocks of
  // proto-continent on a coarse globe with plates of its own, let deep time
  // run for a while, then lay what grew onto the world's own plates at full
  // detail. The continents are set by the seed and these options only, not by
  // the plate sliders, so changing plates keeps the same continents.
  const GROW = { on: true, crust: 40, history: 400 };
  const growCache = new Map();
  function growContinents(opt, W, lab, plates) {
    const o = { ...GROW, ...opt }, key = [o.seed, o.crust, o.history].join();
    let src = growCache.get(key);
    if (!src) { src = growHistory(o); growCache.clear(); growCache.set(key, src); }
    return upsampleRock(lab && plates ? settle(src, lab, W, plates, o) : src, W, o.seed);
  }
  /** Continental crust as asked, about 70% of it dry, as on
   *  Earth (29% of the globe is land, 40% continental crust). Too much crust:
   *  the thinnest margins sink into ocean floor. Too little: the margins grow
   *  out as drowned shelf, wider in some places than others. */
  function levelCrust(R, crust, w0, pct, seed) {
    const g = grid(w0), { N } = g, rowW = c => g.cLat[(c / w0) | 0], nb4 = c => [g.right(c), g.left(c), g.up(c), g.down(c)], H = heap(), inq = new Uint8Array(N);
    for (let c = 0; c < N; c++) crust[c] = R.terr[c] && R.thick[c] >= SEA ? 1 : 0;
    let tot = 0, have = 0; for (let j = 0; j < g.H; j++) tot += g.cLat[j] * w0; for (let c = 0; c < N; c++) if (R.terr[c]) have += rowW(c);
    const goal = pct / 100 * tot, wob = c => 3 * (noise(g.pos(c), 9, 4.7, seed) + .5);
    if (have > goal) {
      for (let c = 0; c < N; c++) if (R.terr[c] && nb4(c).some(d => !R.terr[d])) { inq[c] = 1; H.push(R.thick[c] + wob(c), c); }
      while (have > goal && H.size) { const c = H.pop(); R.terr[c] = 0; R.thick[c] = OCEAN; R.oro[c] = NEV; R.kind[c] = RK.ocean; crust[c] = 0; have -= rowW(c); for (const d of nb4(c)) if (R.terr[d] && !inq[d]) { inq[d] = 1; H.push(R.thick[d] + wob(d), d); } }
    } else {
      const ring = new Float32Array(N);
      for (let c = 0; c < N; c++) if (!R.terr[c] && nb4(c).some(d => R.terr[d])) { inq[c] = 1; ring[c] = 1; H.push(1 + wob(c), c); }
      while (have < goal && H.size) {
        const c = H.pop(); let t = 0; for (const d of nb4(c)) if (R.terr[d]) t = R.terr[d]; if (!t) continue;
        R.terr[c] = t; R.thick[c] = Math.max(R.thick[c], SEA - 4 - Math.min(5, ring[c] / 3) | 0); crust[c] = 0; have += rowW(c);
        for (const d of nb4(c)) if (!R.terr[d] && !inq[d]) { inq[d] = 1; ring[d] = ring[c] + 1; H.push(ring[d] + wob(d), d); }
      }
    }
    levelLand(R, crust, w0, pct * .7);
  }
  /** Land as asked. Too much: the sea rises, drowning the lowest coastal
   *  ground first and working inland, so interiors stay dry. Too little: the
   *  sea falls, baring the shallowest shelf beside the coast first. */
  function levelLand(R, crust, w0, land) {
    const g = grid(w0), { N } = g, rowW = c => g.cLat[(c / w0) | 0]; let tot = 0, have = 0; for (let j = 0; j < g.H; j++) tot += g.cLat[j] * w0;
    const goal = land / 100 * tot, nb4 = c => [g.right(c), g.left(c), g.up(c), g.down(c)];
    for (let c = 0; c < N; c++) if (crust[c]) have += rowW(c);
    if (have < goal) {
      // The sea falls: the shallowest shelf beside the coast comes up first,
      // as low coastal plain, and the land behind it stays as it was.
      const H = heap(), inq = new Uint8Array(N);
      for (let c = 0; c < N; c++) if (R.terr[c] && !crust[c] && nb4(c).some(d => crust[d])) { inq[c] = 1; H.push(-R.thick[c], c); }
      while (have < goal && H.size) { const c = H.pop(); R.thick[c] = Math.max(R.thick[c], SEA + 1); crust[c] = 1; have += rowW(c); for (const d of nb4(c)) if (R.terr[d] && !crust[d] && !inq[d]) { inq[d] = 1; H.push(-R.thick[d], d); } }
      return;
    }
    const hk = [], hv = [], inq = new Uint8Array(N);
    const push = (k, v) => { let i = hk.length; hk.push(k); hv.push(v); while (i > 0) { const j = (i - 1) >> 1; if (hk[j] <= k) break; hk[i] = hk[j]; hv[i] = hv[j]; i = j; } hk[i] = k; hv[i] = v; };
    const pop = () => { const v = hv[0], lk = hk.pop(), lv = hv.pop(); if (hk.length) { let i = 0; for (;;) { let j = 2 * i + 1; if (j >= hk.length) break; if (j + 1 < hk.length && hk[j + 1] < hk[j]) j++; if (hk[j] >= lk) break; hk[i] = hk[j]; hv[i] = hv[j]; i = j; } hk[i] = lk; hv[i] = lv; } return v; };
    for (let c = 0; c < N; c++) if (crust[c] && nb4(c).some(d => !crust[d])) { inq[c] = 1; push(R.thick[c], c); }
    while (have > goal && hk.length) {
      const c = pop(); crust[c] = 0; R.thick[c] = Math.min(R.thick[c], SEA - 4); have -= rowW(c);
      for (const d of nb4(c)) if (crust[d] && !inq[d]) { inq[d] = 1; push(R.thick[d], d); }
    }
  }
  /** Fit grown continents to the world's own plates. Run the plates backwards
   *  to where they were some tens of millions of years ago, lay the continents
   *  on that, and run forwards to now with the real motions. Continents then
   *  split where plates pull apart, crumple where they meet, and grow arcs
   *  over trenches, so they fit the plates they ride on. */
  function settle(src, lab, W, plates, o) {
    const w0 = src.W, g0 = grid(w0), gW = grid(W), N = g0.N, lab0 = new Uint8Array(N);
    for (let i = 0; i < N; i++) lab0[i] = lab[gW.index(g0.pos(i))];
    const moving = plates.filter(p => !p.reference && p.rate > 0), mean = moving.reduce((s, p) => s + p.rate, 0) / (moving.length || 1);
    const T = clamp(Math.round(16 / Math.max(mean, .1) / 5) * 5, 20, 60), seed = o.seed | 0;
    const sea = newRock(N); sea.thick.fill(OCEAN);
    const back = simStart({ lab: lab0, crust: new Uint8Array(N), rock: sea, plates: plates.map(p => ({ ...p, rate: -p.rate })), W: w0, seed });
    let r = null; for (let t = 0; t < T; t += 5) r = simStep(back, 5, { breakups: 0, arcs: 0, forces: 0, wear: 1e9, level: false });
    const idx = new Map(plates.map((p, i) => [p.key, i])), to = r.plates.map(p => idx.get(p.key)), past = Uint8Array.from(r.cand, l => to[l] ?? NONE);
    const fwd = simStart({ lab: past, crust: src.crust, rock: src.rock, plates, W: w0, seed });
    for (let t = 0; t < T; t += 5) r = simStep(fwd, 5, { breakups: 0, arcs: 75, forces: 0, dock: 1.5, wear: 140, level: false });
    levelCrust(r.rock, r.crust, w0, o.crust, o.seed);
    return { W: w0, rock: r.rock, crust: r.crust };
  }
  function growHistory(o) {
    const w0 = 512, g = grid(w0), { N, W: GW } = g, r = rng((o.seed ^ 0x5bd1e995) + 17), rowW = c => g.cLat[(c / GW) | 0];
    let tot = 0; for (let j = 0; j < g.H; j++) tot += g.cLat[j] * GW;
    const pw = generate({ seed: (o.seed * 7 + 3) % 2147483647, large: 9, small: 10, variety: 80, shaping: 70 }, w0);
    // Blocks: many small, a few large, with ragged edges. A little less than
    // the land asked for: arcs and sediment add the rest.
    const R0 = newRock(N), { terr, thick, age, oro, kind } = R0, crust = new Uint8Array(N); thick.fill(OCEAN);
    for (let i = 0; i < N; i++) age[i] = 10 + (r() * 30 | 0);
    let have = 0, id = 1; const want = o.crust / 100 * .65 * tot;
    for (let tries = 0; have < want && tries < 400; tries++) {
      // Stretched, bent slivers, like arcs and rifted fragments, not discs.
      const c = randomPoint(r), rad = (1.6 + 7 * r() ** 2.2) * D, sd = (o.seed + id * 101) | 0, bAge = 500 + 2700 * Math.sqrt(r() * rad / (8.6 * D)), st = 1 + 1.6 * r(), u = rotate(east(c), c, r() * 2 * PI), v = cross(c, u), cos = Math.cos(rad * st * 1.7);
      for (let i = 0; i < N; i++) {
        if (terr[i]) continue; const p0 = g.pos(i); if (dot(p0, c) < cos) continue;
        const p = norm(add(p0, [noise(p0, 4, 2.2, sd), noise(p0, 4, 7.5, sd), noise(p0, 4, 4.4, sd)], rad * .9)), a = dot(p, u) / st, b = dot(p, v) * st, d = Math.sqrt(a * a + b * b);
        const wob = 1 + .45 * noise(p0, 9, 3.1, sd) + .25 * noise(p0, 23, 5.9, sd);
        if (d < rad * wob) { terr[i] = id; thick[i] = Math.round(30.5 + 2.5 * Math.max(0, 1 - d / (rad * wob)) + 1.5 * noise(p0, 5, 8.3, sd)); crust[i] = thick[i] >= SEA ? 1 : 0; age[i] = myr(bAge * (.85 + .3 * Math.max(0, 1 - d / (rad * wob)))); kind[i] = RK.cont; have += rowW(i); }
      }
      id++;
    }
    const S = simStart({ lab: pw.cand, crust, rock: R0, plates: pw.plates, W: w0, seed: o.seed | 0 });
    let out = null; const steps = Math.max(1, Math.round(o.history / 10));
    // Gather, then break up: the last third rifts hard, so continents end
    // apart, with fresh margins, as on Earth now.
    for (let k = 0; k < steps; k++) out = simStep(S, 10, { breakups: k < steps * .65 ? 2 : 8, arcs: 60, dock: 1.5, forces: 55, wear: 140, sutureRift: true, level: false, mantle: false });
    // Seas narrower than a few cells between blocks close up: closing the
    // mask of continental crust (grow, then shrink) fills them as lowland.
    const R = out.rock, m = Uint8Array.from(R.terr, t => t ? 1 : 0), nb4 = c => [g.right(c), g.left(c), g.up(c), g.down(c)];
    let a = m; for (let k = 0; k < 2; k++) { const b = a.slice(); for (let c = 0; c < N; c++) if (!a[c] && nb4(c).some(d => a[d])) b[c] = 1; a = b; }
    for (let k = 0; k < 2; k++) { const b = a.slice(); for (let c = 0; c < N; c++) if (a[c] && nb4(c).some(d => !a[d])) b[c] = 0; a = b; }
    for (let c = 0; c < N; c++) if (a[c] && !m[c]) { let t = 0; for (const d of nb4(c)) if (R.terr[d]) t = R.terr[d]; if (!t) continue; R.terr[c] = t; R.thick[c] = 30; R.kind[c] = RK.sed; R.age[c] = 0; out.crust[c] = 1; }
    // Seas that land closes off on all sides, up to about 5 million km², were
    // squeezed shut or silted up long ago: they are lowland basins now.
    {
      const sea = Uint8Array.from(out.crust, v => v ? 0 : 1), pc = pieces(sea, g);
      let main = -1; pc.area.forEach((v, k) => { if (pc.label[k] && (main < 0 || v > pc.area[main])) main = k; });
      const fill = new Uint8Array(N); for (let c = 0; c < N; c++) { const k = pc.id[c]; if (sea[c] && k !== main && pc.area[k] < .01) fill[c] = 1; }
      for (let left = 1, pass = 0; left && pass < 400; pass++) {
        left = 0; const put = [];
        for (let c = 0; c < N; c++) if (fill[c] && !(R.terr[c] && out.crust[c])) { let t = 0; for (const d of nb4(c)) if (out.crust[d] && R.terr[d]) t = R.terr[d]; if (t) put.push(c, t); else left++; }
        for (let k = 0; k < put.length; k += 2) { const c = put[k]; R.terr[c] = put[k + 1]; R.thick[c] = Math.max(R.thick[c], SEA + 1 + (r() * 3 | 0)); R.kind[c] = RK.sed; R.age[c] = 0; out.crust[c] = 1; }
        if (!put.length) break;
      }
    }
    // Blocks under about 2 million km² join a neighbour: the sutures left are
    // the ones between major blocks, as on a geological map of a continent.
    for (let pass = 0; pass < 3; pass++) {
      const size = new Map(); for (let c = 0; c < N; c++) if (R.terr[c]) size.set(R.terr[c], (size.get(R.terr[c]) || 0) + rowW(c));
      const touch = new Map(); for (let c = 0; c < N; c++) { const t = R.terr[c]; if (!t || size.get(t) > .0005 * tot) continue; for (const d of nb4(c)) { const u = R.terr[d]; if (u && u !== t) { let m2 = touch.get(t); if (!m2) touch.set(t, m2 = new Map()); m2.set(u, (m2.get(u) || 0) + size.get(u)); } } }
      const to = new Map(); touch.forEach((m2, t) => { let b = 0, bv = 0; m2.forEach((v, u) => { if (v > bv) { bv = v; b = u; } }); if (b) to.set(t, b); });
      if (!to.size) break; for (let c = 0; c < N; c++) { const t = to.get(R.terr[c]); if (t) R.terr[c] = t; }
    }
    // Most of a continent is old and quiet: away from the last few tens of
    // Myr of mountain building, the history's relief has long worn to lowland,
    // with gentle broad swells and basins. Young belts keep their height,
    // the older the lower.
    for (let c = 0; c < N; c++) {
      if (!R.terr[c] || R.thick[c] < SEA) continue; const age = R.oro[c] === NEV ? 1e9 : R.oro[c], p = g.pos(c);
      const low = 31.6 + 1.3 * noise(p, 3, 6.1, o.seed) + .6 * noise(p, 9, 2.4, o.seed), f = Math.exp(-Math.max(0, age - 30) / 70);
      if (R.thick[c] > low) R.thick[c] = Math.round(low + (R.thick[c] - low) * f);
    }
    levelCrust(R, out.crust, w0, o.crust, o.seed);
    // Continents grow outward: old cores inside, younger belts accreted
    // round them. Each block keeps part of its own age; the rest follows how
    // far inland it lies, so ages no longer jump at random from block to
    // block across a continent.
    { const A = R.age.slice(), K = R.kind.slice(); guessAges(R, g); for (let c = 0; c < N; c++) if (R.terr[c]) { R.age[c] = Math.round(.5 * A[c] + .5 * R.age[c]); R.kind[c] = K[c]; } }
    return { W: w0, rock: R, crust: out.crust };
  }
  /** A coarse history at full detail: thickness is blended and given fine,
   *  fractal relief, so coasts get detail the coarse grid cannot hold. */
  function upsampleRock(src, W, seed) {
    const g = grid(W), { N } = g, sw = src.W, sh = sw / 2, k = sw / W, R = src.rock, R2 = newRock(N), { thick, age, terr, oro, kind } = R2, crust = new Uint8Array(N);
    const cont = i => R.terr[i] ? 1 : 0;
    for (let i = 0; i < N; i++) {
      const y = (i / W) | 0, x = i % W, fx = (x + .5) * k - .5, fy = Math.min(sh - 1.001, Math.max(0, (y + .5) * k - .5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const at = (xx, yy) => yy * sw + ((xx % sw) + sw) % sw, a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
      const mix = f => (f(a) * (1 - tx) + f(b) * tx) * (1 - ty) + (f(c) * (1 - tx) + f(d) * tx) * ty;
      const p0 = g.pos(i), p = add(p0, [noise(p0, 25, 9.1, seed), noise(p0, 25, 3.3, seed), noise(p0, 25, 6.2, seed)], .006), n = noise(p, 40, 1.1, seed) + .55 * noise(p, 95, 2.3, seed) + .3 * noise(p, 210, 4.7, seed);
      const near = tx < .5 ? ty < .5 ? a : c : ty < .5 ? b : d;
      if (mix(cont) + .42 * n > .5) {
        let t = near; if (!R.terr[t]) for (const q of [a, b, c, d]) if (R.terr[q]) { t = q; break; }
        terr[i] = R.terr[t]; oro[i] = R.oro[t]; age[i] = R.age[t]; kind[i] = R.kind[t] || RK.cont; if (R.base) { R2.base[i] = R.base[t]; R2.cover[i] = R.cover[t]; }
        const cw = mix(cont), th = (cw > .01 ? mix(q => R.terr[q] ? R.thick[q] : 0) / cw : R.thick[t]) + 2.5 * n;
        // The coast follows where the coarse grid is dry, not blended
        // thickness: that would lift a narrow shelf beside high land above sea.
        crust[i] = mix(q => R.terr[q] && R.thick[q] >= SEA ? 1 : 0) + .42 * n > .5 ? 1 : 0; thick[i] = clamp(Math.round(crust[i] ? Math.max(th, SEA + 1) : Math.min(th, SEA - 2)), 16, 255);
      } else { thick[i] = OCEAN; age[i] = myr(mix(q => R.terr[q] ? R.age[near] : R.age[q])); }
    }
    // The coast noise roughens shores but also punches small holes into land
    // and shelf near them: fill holes under about 100,000 km².
    for (const [isIn, setTo] of [[c => crust[c], c => { crust[c] = 1; thick[c] = Math.max(thick[c], SEA + 1); }], [c => terr[c], c => { thick[c] = Math.max(thick[c], 22); }]]) {
      const pc = pieces(Uint8Array.from(crust, (_, c) => isIn(c) ? 1 : 0), g), q = new Int32Array(N); let h = 0, t = 0;
      const hole = c => !isIn(c) && pc.area[pc.id[c]] < 2e-4;
      for (let c = 0; c < N; c++) if (hole(c)) for (const d of [g.right(c), g.left(c), g.up(c), g.down(c)]) if (isIn(d)) { q[t++] = c; break; }
      const done = new Uint8Array(N);
      while (h < t) {
        const c = q[h++]; if (done[c]) continue; done[c] = 1; let tt = 0, oo = NEV, aa = 0, kk = RK.cont;
        for (const d of [g.right(c), g.left(c), g.up(c), g.down(c)]) if (terr[d] && (isIn(d) || done[d])) { tt = terr[d]; oo = oro[d]; aa = age[d]; kk = kind[d] || RK.cont; }
        if (!terr[c]) { terr[c] = tt; oro[c] = oo; age[c] = aa; kind[c] = kk; thick[c] = Math.max(thick[c], 22); } setTo(c);
        for (const d of [g.right(c), g.left(c), g.up(c), g.down(c)]) if (!done[d] && hole(d)) q[t++] = d;
      }
    }
    for (let c = 0; c < N; c++) if (crust[c] && !terr[c]) { crust[c] = 0; thick[c] = OCEAN; }
    for (let c = 0; c < N; c++) if (!terr[c]) { kind[c] = RK.ocean; oro[c] = NEV; }
    return { crust, rock: R2 };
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
  function unpack(s, n, T = Uint8Array) { const a = new T(n); let i = 0; for (const r of s.split(' ')) { if (!r) continue; const [v, l] = r.split('.').map(x => parseInt(x, 36)); a.fill(v, i, i += l); } return i === n ? a : null; }

  // ---- Climate ----------------------------------------------------------
  // A rough climate from the world as it stands: sunlight by latitude and
  // month, set by the axial tilt; land heats and cools far more than sea, and
  // more so far inland, downwind of the ocean; warm and cold ocean currents
  // on the sides of each ocean basin; air cools with height; and rain from
  // moisture the winds carry off the sea, dropped where air rises (the
  // equatorial rain belt, which swings towards the summer side and far over
  // large continents as monsoons; the westerlies; up mountains) and held back
  // under the subtropical highs and behind ranges. Twelve months of
  // temperature and rain, then Köppen's classes from them, as in Peel et al.
  // (2007). Earth-like orbit and air; worked on a grid of at most 512 × 256.
  const CLIM = { tilt: 23.4, warm: 0, wet: 100, poleLat: 90, poleLon: 0, retro: false };
  const KOPPEN = ['Af', 'Am', 'Aw', 'BWh', 'BWk', 'BSh', 'BSk', 'Csa', 'Csb', 'Csc', 'Cwa', 'Cwb', 'Cwc', 'Cfa', 'Cfb', 'Cfc', 'Dsa', 'Dsb', 'Dsc', 'Dsd', 'Dwa', 'Dwb', 'Dwc', 'Dwd', 'Dfa', 'Dfb', 'Dfc', 'Dfd', 'ET', 'EF'];
  // The usual colours (Beck et al. 2018).
  const KCOL = [[0, 0, 255], [0, 120, 255], [70, 170, 250], [255, 0, 0], [255, 150, 150], [245, 165, 0], [255, 220, 100], [255, 255, 0], [200, 200, 0], [150, 150, 0], [150, 255, 150], [100, 200, 100], [50, 150, 50], [200, 255, 80], [100, 255, 80], [50, 200, 0], [255, 0, 255], [200, 0, 200], [150, 50, 150], [150, 100, 150], [170, 175, 255], [90, 120, 220], [75, 80, 180], [50, 0, 135], [0, 255, 255], [55, 200, 255], [0, 125, 125], [0, 70, 95], [178, 178, 178], [102, 102, 102]];
  /** Mean sunlight in W/m² over a day at latitude f for declination d (radians). */
  function sun(f, d) { const h = Math.acos(clamp(-Math.tan(f) * Math.tan(d), -1, 1)); return 1361 / PI * (h * Math.sin(f) * Math.sin(d) + Math.cos(f) * Math.cos(d) * Math.sin(h)); }
  const decl = (m, tilt) => -tilt * D * Math.cos(2 * PI * (30.4 * m + 25) / 365);
  // Earth's annual mean surface temperature by latitude (northern half, sea
  // level), read against its annual sunlight: other tilts move the sunlight
  // and so the temperatures.
  const T_EARTH = [[0, 26.5], [10, 26], [20, 24], [30, 19], [40, 12.5], [50, 5.5], [60, -1.5], [70, -10], [80, -17], [90, -21]];
  let tOfQ = null;
  function tempOfSun(q) {
    if (!tOfQ) tOfQ = T_EARTH.map(([l, t]) => { let s = 0; for (let m = 0; m < 12; m++) s += sun(l * D, decl(m, 23.44)); return [s / 12, t]; }).sort((a, b) => a[0] - b[0]);
    const T = tOfQ; if (q <= T[0][0]) return T[0][1] + (q - T[0][0]) * .2; if (q >= T[T.length - 1][0]) return T[T.length - 1][1] + (q - T[T.length - 1][0]) * .2;
    for (let k = 1; k < T.length; k++) if (q <= T[k][0]) { const [q0, t0] = T[k - 1], [q1, t1] = T[k]; return t0 + (t1 - t0) * (q - q0) / (q1 - q0); }
  }
  /** The frame the planet spins in: its north pole at poleLat, poleLon on
   *  the map, and the meridian through the map's pole as longitude 0. A
   *  planet spinning the other way (retrograde) has its longitudes mirrored,
   *  which reverses every wind and current. Returns { toMap(lat, lon) →
   *  [lat, lon], toSpin(lat, lon) → [lat, lon] }, in radians. */
  function spinFrame(o) {
    const P = vec(o.poleLat, o.poleLon), e = vec(o.poleLat - 90, o.poleLon), X = norm(sub(e, scale(P, dot(e, P)))), Y = cross(P, X), sg = o.retro ? -1 : 1;
    return {
      toMap: (la, lo) => { lo *= sg; const c = Math.cos(la), v = add(add(scale(X, c * Math.cos(lo)), Y, c * Math.sin(lo)), P, Math.sin(la)); return [Math.asin(clamp(v[2], -1, 1)), Math.atan2(v[1], v[0])]; },
      toSpin: (la, lo) => { const c = Math.cos(la), v = [c * Math.cos(lo), c * Math.sin(lo), Math.sin(la)]; return [Math.asin(clamp(dot(v, P), -1, 1)), sg * Math.atan2(dot(v, Y), dot(v, X))]; },
    };
  }
  /** The climate of a world: W, its dry land (crust: 1 dry), and rock
   *  (thick km, terr) after a run, or null for flat land at 0.5 km. Worked
   *  in the planet's spin frame (see spinFrame), on a grid of at most
   *  512 × 256. Returns { CW, CH, land, h (km), T and P (12 months each,
   *  °C and mm), k (Köppen class index, 255 at sea), map (for each map-frame
   *  cell of the same size, its spin-frame cell) }. */
  function climate(W, crust, rock, o = {}) {
    o = { ...CLIM, ...o }; const f = Math.max(1, Math.round(W / 512)), CW = W / f, CH = W / 2 / f, n = CW * CH, fr = spinFrame(o), H0 = W / 2;
    const land = new Uint8Array(n), h = new Float32Array(n), mapIdx = (la, lo) => { const y = clamp(Math.floor((.5 - la / PI) * H0), 0, H0 - 1), x = ((Math.floor((lo / (2 * PI) + .5) * W) % W) + W) % W; return y * W + x; };
    // Each spin-frame cell samples the map at f × f points (at least 2 × 2).
    const sN = Math.max(2, f);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      let l = 0, hs = 0;
      for (let v = 0; v < sN; v++) for (let u = 0; u < sN; u++) { const [la, lo] = fr.toMap((.5 - (y + (v + .5) / sN) / CH) * PI, ((x + (u + .5) / sN) / CW - .5) * 2 * PI), i = mapIdx(la, lo); if (crust[i]) { l++; hs += rock ? Math.max(0, (rock.thick[i] - 30) * .15) : .2; } }
      const j = y * CW + x; if (l * 2 >= sN * sN) { land[j] = 1; h[j] = hs / l; }
    }
    // Back to the map: each map-frame cell's spin-frame cell. A map cell on
    // land whose spin cell is sea takes a land neighbour, so coasts stay coloured.
    const map = new Int32Array(n);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const la = (.5 - (y + .5) / CH) * PI, lo = ((x + .5) / CW - .5) * 2 * PI, [sl, so] = fr.toSpin(la, lo);
      const sy = clamp(Math.floor((.5 - sl / PI) * CH), 0, CH - 1), sx = ((Math.floor((so / (2 * PI) + .5) * CW) % CW) + CW) % CW; let j = sy * CW + sx;
      if (!land[j] && crust[mapIdx(la, lo)]) for (const [dy, dx] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) { const yy = sy + dy; if (yy < 0 || yy >= CH) continue; const jj = yy * CW + (sx + dx + CW) % CW; if (land[jj]) { j = jj; break; } }
      map[y * CW + x] = j;
    }
    // Heights the winds feel: smoothed over about 150 km, so rain follows
    // ranges, not every small hill.
    const hs = new Float32Array(n);
    { let a = h; for (let it = 0; it < 2; it++) { const b = new Float32Array(n); for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) { let s = 0, c = 0; for (let v = -1; v <= 1; v++) { const yy = y + v; if (yy < 0 || yy >= CH) continue; for (let u = -1; u <= 1; u++) { s += a[yy * CW + (x + u + CW) % CW]; c++; } } b[y * CW + x] = s / c; } a = b; } hs.set(a); }
    const lat = y => (.5 - (y + .5) / CH) * PI, dxKm = y => 2 * PI * KM * Math.cos(lat(y)) / CW, dyKm = PI * KM / CH;
    // Distance to the sea, km.
    const dsea = new Float32Array(n).fill(1e9);
    for (let j = 0; j < n; j++) if (!land[j]) dsea[j] = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < CH; y++) { const dx = dxKm(y), dd = Math.hypot(dx, dyKm); for (let x = 0; x < CW * 2; x++) { const j = y * CW + x % CW, l = y * CW + (x - 1 + CW) % CW; let v = Math.min(dsea[j], dsea[l] + dx); if (y > 0) { const u = j - CW, ul = l - CW, ur = (y - 1) * CW + (x + 1) % CW; v = Math.min(v, dsea[u] + dyKm, dsea[ul] + dd, dsea[ur] + dd); } dsea[j] = v; } }
      for (let y = CH - 1; y >= 0; y--) { const dx = dxKm(y), dd = Math.hypot(dx, dyKm); for (let x = CW * 2 - 1; x >= 0; x--) { const j = y * CW + x % CW, r = y * CW + (x + 1) % CW; let v = Math.min(dsea[j], dsea[r] + dx); if (y < CH - 1) { const u = j + CW, ul = (y + 1) * CW + (x - 1 + CW) % CW, ur = (y + 1) * CW + (x + 1) % CW; v = Math.min(v, dsea[u] + dyKm, dsea[ul] + dd, dsea[ur] + dd); } dsea[j] = v; } }
    }
    // Zonal wind by latitude band: easterly trades, westerlies, polar easterlies.
    const uOf = la => { const a = Math.abs(la) / D; return a < 30 ? -1 : a < 62 ? 1 : -1; };
    // Ocean currents: along each row, how far the nearest coast lies to the
    // west and to the east. Subtropical gyres warm the west of a basin and
    // cool its east (upwelling off west coasts); in the higher middle
    // latitudes the drift warms the east of a basin and the west is chilled.
    const sst = new Float32Array(n);
    for (let y = 0; y < CH; y++) {
      const la = Math.abs(lat(y)) / D, dx = dxKm(y), gyre = Math.exp(-(((la - 27) / 13) ** 2)), drift = Math.exp(-(((la - 55) / 10) ** 2)), dw = new Float32Array(CW).fill(1e9), de = new Float32Array(CW).fill(1e9);
      for (let x = 0; x < CW * 2; x++) { const j = x % CW, l = (x - 1 + CW) % CW; dw[j] = land[y * CW + j] ? 0 : Math.min(dw[j], dw[l] + dx); }
      for (let x = CW * 2 - 1; x >= 0; x--) { const j = x % CW, r = (x + 1) % CW; de[j] = land[y * CW + j] ? 0 : Math.min(de[j], de[r] + dx); }
      for (let x = 0; x < CW; x++) { const j = y * CW + x; if (land[j]) continue; const W_ = Math.exp(-dw[x] / 900), E_ = Math.exp(-de[x] / 700); sst[j] = gyre * (4 * W_ - 5 * E_) + drift * (6 * E_ - 5 * W_); }
    }
    // March each row downwind: continentality (km of land crossed, fading
    // over sea) and the sea's warmth or chill carried ashore.
    const cont = new Float32Array(n), mar = new Float32Array(n);
    for (let y = 0; y < CH; y++) {
      const u = uOf(lat(y)), dx = dxKm(y); let up = 0, a = 0;
      for (let s = 0; s < CW * 2; s++) { const x = u > 0 ? s % CW : (CW * 2 - 1 - s) % CW, j = y * CW + x;
        if (land[j]) { up += dx; a *= Math.exp(-dx / 700); } else { up *= Math.exp(-dx / 300); a = sst[j]; }
        if (s >= CW) { cont[j] = land[j] ? 1 - Math.exp(-(.35 * dsea[j] + .65 * up) / 1100) : 0; mar[j] = land[j] ? a : sst[j]; } }
    }
    // Temperature, twelve months.
    const T = new Float32Array(12 * n), dQ = new Float32Array(12 * CH), Tann = new Float32Array(CH);
    for (let y = 0; y < CH; y++) { let s = 0; const q = []; for (let m = 0; m < 12; m++) { q.push(sun(lat(y), decl(m, o.tilt))); s += q[m]; } s /= 12; Tann[y] = tempOfSun(s) + o.warm; for (let m = 0; m < 12; m++) dQ[m * CH + y] = q[m] - s; }
    const dqAt = (y, m) => { const a = Math.floor(m), t = m - a, m0 = ((a % 12) + 12) % 12, m1 = (m0 + 1) % 12; return dQ[m0 * CH + y] * (1 - t) + dQ[m1 * CH + y] * t; };
    for (let y = 0; y < CH; y++) { const la = Math.abs(lat(y)) / D, cold = Math.exp(-(((la - 60) / 15) ** 2));
      for (let x = 0; x < CW; x++) { const j = y * CW + x, c = cont[j], g = land[j] ? .03 + .085 * c : .022, lag = land[j] ? .6 + .6 * (1 - c) : 1.8, base = Tann[y] + mar[j] * (land[j] ? 1 - .5 * c : 1) - (land[j] ? 4 * c * cold + 6.5 * h[j] : 0);
        for (let m = 0; m < 12; m++) T[m * n + j] = base + g * dqAt(y, m - lag); } }
    // Rain. The equatorial rain belt sits a few degrees into the summer
    // side over sea, and swings far over a broad continent (a monsoon).
    const landBand = new Float32Array(CW * 2);   // tropical land in each column, north and south
    for (let x = 0; x < CW; x++) for (let y = 0; y < CH; y++) { const la = lat(y) / D; if (Math.abs(la) < 35 && Math.abs(la) > 5 && land[y * CW + x]) landBand[x * 2 + (la > 0 ? 0 : 1)] += 1 / (CH * 30 / 180); }
    const sm = new Float32Array(CW * 2), R = Math.round(CW / 18);
    for (let x = 0; x < CW; x++) for (let k = 0; k < 2; k++) { let s = 0; for (let d = -R; d <= R; d++) s += landBand[((x + d + CW) % CW) * 2 + k]; sm[x * 2 + k] = s / (2 * R + 1); }
    const P = new Float32Array(12 * n), qs = t => Math.exp(.06 * (t - 25)), wet = o.wet / 100;
    const lift = new Float32Array(n), q = new Float32Array(n);
    for (let m = 0; m < 12; m++) {
      const sgn = Math.sin(2 * PI * (m + .5 - 3.7) / 12) * (o.tilt / 23.44);   // + in northern summer
      // How readily air rises (rains) at each cell, by band relative to the belt.
      for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
        const j = y * CW + x, la = lat(y) / D, itcz = sgn * (4 + 12 * Math.min(1, sm[x * 2 + (sgn > 0 ? 0 : 1)] * 1.4)), lr = la - itcz * Math.max(0, 1 - Math.abs(la) / 70), a = Math.abs(lr);
        let U = .3 + 2.3 * Math.exp(-((lr / 9) ** 2)) - .32 * Math.exp(-(((a - 26) / 8) ** 2)) + .85 * Math.exp(-(((a - 52) / 13) ** 2)) - .15 * Math.max(0, (a - 65) / 25);
        if (!land[j] && sst[j] < 0) U *= Math.exp(sst[j] / 3);            // cold water under the air: stable, dry
        if (land[j] && mar[j] < 0) U *= Math.exp(mar[j] / 4);
        lift[j] = Math.max(.02, U);
      }
      const Pm = P.subarray(m * n, (m + 1) * n), Tm = T.subarray(m * n, (m + 1) * n);
      // Zonal march: moisture rises off the sea towards its limit, rains out
      // over land, more going uphill and less coming down; part of the rain
      // on land comes back as moisture from the ground and plants, most
      // where it rains hard (a rainforest makes much of its own rain).
      // Under the rain belt the winds are light and air comes in from both
      // sides, so a march the other way adds its rain there (as the Congo
      // gets Atlantic rain from the west).
      const alt = new Float32Array(CW);
      const march = (y, u, out, wt) => { const dx = dxKm(y); let w = 0;
        for (let s = 0; s < CW * 3; s++) { const x = u > 0 ? s % CW : (CW * 3 - 1 - s) % CW, j = y * CW + x, pj = y * CW + (u > 0 ? (x - 1 + CW) % CW : (x + 1) % CW);
          let r = lift[j] * dx / 1800; const up = hs[j] - hs[pj];
          if (land[j]) { if (up > 0) r += Math.min(.5, .35 * up); else r *= Math.exp(up / 1.5); }
          r = Math.min(.95, r); const rain = w * r; w -= rain;
          if (land[j]) w += (.45 + .35 * Math.min(1, lift[j] / 1.5)) * rain; else w += (qs(Tm[j]) - w) * (1 - Math.exp(-dx / 800));
          if (s >= CW * 2) { if (wt) out[j] = Math.max(out[j], wt[x] * rain / (dx / 1000)); else { q[j] = w; out[j] = rain / (dx / 1000); } } } };
      for (let y = 0; y < CH; y++) {
        const u = uOf(lat(y)), la = lat(y) / D; march(y, u, Pm, null);
        if (Math.abs(la) < 30) { let any = false; for (let x = 0; x < CW; x++) { const itcz = sgn * (4 + 12 * Math.min(1, sm[x * 2 + (sgn > 0 ? 0 : 1)] * 1.4)); alt[x] = .85 * Math.exp(-(((la - itcz) / 9) ** 2)); if (alt[x] > .05) any = true; } if (any) march(y, -u, Pm, alt); }
      }
      // Meridional march in the tropics and over the summer side: the trades
      // and monsoon winds blow from the subtropics into the rain belt.
      for (let x = 0; x < CW; x++) {
        const itcz = sgn * (4 + 12 * Math.min(1, sm[x * 2 + (sgn > 0 ? 0 : 1)] * 1.4)), yi = Math.round((.5 - itcz / 180) * CH - .5);
        for (const [y0, step] of [[0, 1], [CH - 1, -1]]) { let w = 0;
          for (let y = y0; step > 0 ? y <= yi : y >= yi; y += step) { const la = lat(y) / D; if (Math.abs(la) > 40) continue; const j = y * CW + x, pj = (y - step) * CW + x, wt = Math.exp(-(((la - itcz) / 22) ** 2));
            let r = lift[j] * dyKm / 1800; if (land[j] && y !== y0) { const up = hs[j] - hs[pj]; if (up > 0) r += Math.min(.5, .35 * up); else r *= Math.exp(up / 1.5); }
            r = Math.min(.95, r); const rain = w * r; w -= rain; if (land[j]) w += (.45 + .35 * Math.min(1, lift[j] / 1.5)) * rain; else w += (qs(Tm[j]) - w) * (1 - Math.exp(-dyKm / 800));
            Pm[j] = Math.max(Pm[j], wt * rain / (dyKm / 1000)); } }
      }
      for (let j = 0; j < n; j++) Pm[j] = Math.max(0, Pm[j] * 380 * wet);
    }
    // Smooth the rain a little across rows (the winds are not truly zonal).
    for (let m = 0; m < 12; m++) { const Pm = P.subarray(m * n, (m + 1) * n), t = Pm.slice(); for (let y = 1; y < CH - 1; y++) for (let x = 0; x < CW; x++) { const j = y * CW + x; Pm[j] = .5 * t[j] + .25 * (t[j - CW] + t[j + CW]); } }
    // Köppen.
    const k = new Uint8Array(n).fill(255), K = c => KOPPEN.indexOf(c);
    for (let y = 0; y < CH; y++) { const north = lat(y) > 0; for (let x = 0; x < CW; x++) { const j = y * CW + x; if (!land[j]) continue;
      let ta = 0, hot = -1e9, cold = 1e9, pa = 0, dry = 1e9, warm10 = 0, sd = 1e9, sw = 0, wd = 1e9, ww = 0, ps = 0;
      for (let m = 0; m < 12; m++) { const t = T[m * n + j], p = P[m * n + j], summer = north ? m >= 3 && m <= 8 : m <= 2 || m >= 9; ta += t / 12; hot = Math.max(hot, t); cold = Math.min(cold, t); pa += p; dry = Math.min(dry, p); if (t >= 10) warm10++;
        if (summer) { sd = Math.min(sd, p); sw = Math.max(sw, p); ps += p; } else { wd = Math.min(wd, p); ww = Math.max(ww, p); } }
      let c;
      if (hot < 10) c = hot > 0 ? 'ET' : 'EF';
      else { const th = 2 * ta + (ps >= .7 * pa ? 28 : ps <= .3 * pa ? 0 : 14);
        if (pa < 10 * th) c = (pa < 5 * th ? 'BW' : 'BS') + (ta >= 18 ? 'h' : 'k');
        else if (cold >= 18) c = dry >= 60 ? 'Af' : dry >= 100 - pa / 25 ? 'Am' : 'Aw';
        else { const s2 = sd < 40 && sd < ww / 3 ? 's' : wd < sw / 10 ? 'w' : 'f', s3 = hot >= 22 ? 'a' : warm10 >= 4 ? 'b' : cold < -38 ? 'd' : 'c';
          c = (cold > 0 ? 'C' : 'D') + s2 + (cold > 0 && s3 === 'd' ? 'c' : s3); } }
      k[j] = K(c); } }
    return { CW, CH, land, h, T, P, k, map };
  }
  /** Colours for a climate map, in the map's frame: 'koppen', 'temp'
   *  (annual mean) or 'rain' (annual total). RGBA, CW × CH; sea is clear
   *  for Köppen, faint for the others. */
  function climateRGBA(cl, mode) {
    const { CW, CH, land, T, P, k } = cl, n = CW * CH, px = new Uint8Array(n * 4), sp = new Uint8Array(n * 4);
    const ramp = (stops, v) => { if (v <= stops[0][0]) return stops[0][1]; for (let s = 1; s < stops.length; s++) if (v <= stops[s][0]) { const [a, ca] = stops[s - 1], [b, cb] = stops[s], t = (v - a) / (b - a); return ca.map((c, i) => c + (cb[i] - c) * t); } return stops[stops.length - 1][1]; };
    const TR = [[-30, [80, 40, 140]], [-15, [60, 90, 200]], [0, [150, 200, 240]], [10, [120, 200, 120]], [20, [240, 220, 90]], [28, [235, 120, 40]], [36, [170, 20, 30]]];
    const PR = [[0, [200, 150, 90]], [250, [235, 215, 150]], [600, [170, 210, 120]], [1200, [70, 160, 90]], [2200, [40, 110, 170]], [3500, [30, 50, 130]]];
    for (let j = 0; j < n; j++) {
      let c;
      if (mode === 'koppen') { if (!land[j]) continue; c = KCOL[k[j]]; }
      else if (mode === 'temp') { let t = 0; for (let m = 0; m < 12; m++) t += T[m * n + j] / 12; c = ramp(TR, t); }
      else { let p = 0; for (let m = 0; m < 12; m++) p += P[m * n + j]; c = ramp(PR, p); }
      sp[j * 4] = c[0]; sp[j * 4 + 1] = c[1]; sp[j * 4 + 2] = c[2]; sp[j * 4 + 3] = mode === 'koppen' || land[j] ? 255 : 150;
    }
    for (let j = 0; j < n; j++) { const s = cl.map[j] * 4; px[j * 4] = sp[s]; px[j * 4 + 1] = sp[s + 1]; px[j * 4 + 2] = sp[s + 2]; px[j * 4 + 3] = sp[s + 3]; }
    return px;
  }

  return { CLIM, KOPPEN, KCOL, climate, climateRGBA, spinFrame, ROCK, RK, NEV, newRock, guessAges, mantleMap, KM, D, NONE, DEFAULTS, GEN, fill, vec, latlon, cross, dot, add, sub, scale, len, norm, angle, rotate, clamp, east, north, at3, omega, velocity, bearing, toHeading, fromHeading, setReference, oneReference, motionType, grid, pieces, geometry, crustSides, shelf, classify, warnings, pairKey, generate, rgb, flatColours, platesFrom, matchPlates, encodePNG, zip, pack, unpack, mesh, SIM, SEA, GROW, growContinents, blocks, initRock, fitRock, simStart, simMotions, simStep };
}
globalThis.PlateCore = PlateCore;
