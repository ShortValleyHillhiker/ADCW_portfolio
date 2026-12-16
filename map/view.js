/* Drawing: one shader for the globe, the flat map and every exported image,
 * plus a 2D overlay for marks that keep a fixed size on screen.
 *
 * A motion change only re-uploads the small zone table (one texel per boundary
 * cell), never the map, which is what keeps dragging smooth.
 */
function PlateView(C, canvas, over) {
  'use strict';
  const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D;
uniform usampler2D tCell;   // plate | (nearest boundary cell + 1) << 8
uniform sampler2D tDist;    // distance to own plate's boundary, 1000 km
uniform sampler2D tCrust;   // r continent, g shelf, b relief (land) or depth (sea), a suture
uniform sampler2D tPal, tZone;
uniform sampler2D tAge;     // age of the sea floor, 510 Myr; 0 on continent
uniform sampler2D tMant;    // r young slabs sinking now, g old slab graveyards (128 by 64)
uniform sampler2D tGeo;     // r rock type (core ROCK index), g age of continental crust (20 Myr steps)
uniform int uFlat, uOut, uExact, uMask, uShow, uSel, uRock;
uniform sampler2D tClim;     // climate map colours (Köppen, temperature or rain); alpha: how much it covers
uniform vec2 uC, uGeo, uY; uniform float uR, uCell, uLine;
uniform mat3 uF; uniform vec3 uCol[12];
out vec4 o;
const float PI = 3.14159265;
const vec3 SEA = vec3(.105,.235,.29), SHELF = vec3(.30,.50,.53), SHELF_RUN = vec3(.47,.72,.69), SHELF_DEEP = vec3(.21,.47,.47), BREAK = vec3(.13,.30,.36), LAND = vec3(.80,.76,.66), MOUNT = vec3(.50,.41,.33), SUTURE = vec3(.66,.14,.10);
const vec3 LOW = vec3(.62,.66,.50), UP = vec3(.74,.66,.50), PEAK = vec3(.90,.89,.86);
// Sea floor age as on age maps: red where newborn, through yellow, green and
// blue, to purple for floor 200 Myr and older.
vec3 ageCol(float a) {
  float t = clamp(a * 510. / 200., 0., 1.) * 4.; vec3 c[5] = vec3[5](vec3(.86,.22,.18), vec3(.95,.78,.25), vec3(.45,.74,.38), vec3(.25,.52,.80), vec3(.42,.27,.62));
  int i = min(3, int(t)); return mix(c[i], c[i + 1], t - float(i));
}
// Rock types, as on a geological map: shields pink, granite tan, arc
// volcanics orange, flood basalt dark violet, sediment yellow, metamorphic blue.
const vec3 RCOL[7] = vec3[7](vec3(.80,.86,.90), vec3(.80,.45,.50), vec3(.87,.70,.52), vec3(.88,.50,.30), vec3(.44,.36,.52), vec3(.94,.87,.56), vec3(.52,.58,.80));
// r: surface rock in the low three bits, the basement under a cover above.
vec3 rockCol(vec2 uv) { return RCOL[clamp(int(texture(tGeo, uv).r * 255. + .5) & 7, 0, 6)]; }
// Age of continental crust: young pale, through orange and red, to dark
// brown for crust 3000 Myr and older. Shields are darker still.
vec3 crustAgeCol(vec2 uv) {
  vec2 g = texture(tGeo, uv).rg; float t = clamp(g.g * 255. * 20. / 3000., 0., 1.) * 3.;
  vec3 c[4] = vec3[4](vec3(.96,.92,.78), vec3(.93,.67,.38), vec3(.72,.33,.25), vec3(.38,.20,.18)); int i = min(2, int(t));
  vec3 a = mix(c[i], c[i + 1], t - float(i)); int k = int(g.r * 255. + .5); return (k & 7) == 1 ? a * .78 : (k >> 3) == 1 ? a * .86 : a;
}
float hash(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// Ridged detail for high ground: sharp crests, so belts read as ranges.
// Octaves finer than the screen can show are left out, or they shimmer.
float ridges(vec3 p, float n) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { float f = clamp(n - float(i), 0., 1.); s += a * mix(.5, 1. - abs(2. * vnoise(p) - 1.), f); p = p * 2.03 + 7.1; a *= .5; } return s; }

uint cell(ivec2 c, ivec2 s) {
  if (c.y < 0) { c.y = -1 - c.y; c.x += s.x / 2; } else if (c.y >= s.y) { c.y = 2 * s.y - 1 - c.y; c.x += s.x / 2; }
  c.x = (c.x + s.x) % s.x;
  return texelFetch(tCell, c, 0).r;
}
vec4 soft(vec2 uv) {        // smooth B-spline sample of the crust in four taps
  vec2 s = vec2(textureSize(tCrust, 0)), g = uv * s - .5, f = fract(g), b = floor(g) + .5, q = 1. - f;
  vec2 w0 = q * q * q / 6., w1 = 2. / 3. - .5 * f * f * (2. - f), w2 = 2. / 3. - .5 * q * q * (2. - q), w3 = f * f * f / 6.;
  vec2 a = w0 + w1, c = w2 + w3, u = (b - 1. + w1 / a) / s, v = (b + 1. + w3 / c) / s;
  return a.y * (a.x * texture(tCrust, u) + c.x * texture(tCrust, vec2(v.x, u.y))) + c.y * (a.x * texture(tCrust, vec2(u.x, v.y)) + c.x * texture(tCrust, v));
}
void main() {
  o = vec4(0);
  vec2 q = (vec2(gl_FragCoord.x, uY.x + uY.y * gl_FragCoord.y) - uC) / uR;
  float lat, lon, z = 1., edge = 1.;
  if (uFlat == 1) {
    lon = uGeo.x + q.x; lat = uGeo.y - q.y;
    // Pixels just outside still run, or the coast line's derivatives break.
    vec2 m = vec2(PI - abs(q.x), PI / 2. - abs(lat)); if (min(m.x, m.y) < -3. / uR) return;
    if (min(m.x, m.y) < 0.) edge = 0.; lat = clamp(lat, -PI / 2. + 1e-5, PI / 2. - 1e-5);
  } else {
    float r = length(q); edge = clamp((1. - r) * uR + .5, 0., 1.); if (r > 1. + 3. / uR) return;
    z = sqrt(max(0., 1. - r * r)); vec3 p = uF * vec3(q.x, -q.y, z);
    lat = atan(p.z, length(p.xy)); lon = atan(p.y, p.x);
  }
  vec2 uv = vec2(lon / (2. * PI) + .5, .5 - lat / PI); ivec2 S = textureSize(tCell, 0);
  vec2 g = uv * vec2(S) - .5; float cl = max(cos(lat), .02), pxkm = uR / 6371.;
  ivec2 at = ivec2(floor(g + .5));
  uint here = cell(at, S), A = here & 255u, k = here >> 8;
  float dist = texture(tDist, uv).r * 1000., dpx = 1e5;
  if (uExact == 0 && dist < 2.2 * uCell) {
    // Smooth plate edges: cubic B-spline weights per plate over 4 x 4 cells.
    vec2 b = floor(g), f = g - b, r = 1. - f; ivec2 ib = ivec2(b);
    vec2 w[4] = vec2[4](r * r * r / 6., 2. / 3. - .5 * f * f * (2. - f), 2. / 3. - .5 * r * r * (2. - r), f * f * f / 6.);
    vec2 d[4] = vec2[4](-.5 * r * r, f * (1.5 * f - 2.), -r * (1.5 * r - 2.), .5 * f * f);
    uint L[6]; vec3 W[6]; uint Kb[6]; float Kw[6]; int n = 0;
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
      uint c = cell(ib + ivec2(x - 1, y - 1), S), l = c & 255u; int s = 0;
      for (; s < n; s++) if (L[s] == l) break;
      if (s == n) { if (n == 6) continue; L[n] = l; W[n] = vec3(0); Kw[n] = -1.; n++; }
      float ww = w[x].x * w[y].y; W[s] += vec3(ww, d[x].x * w[y].y, w[x].x * d[y].y);
      if (ww > Kw[s]) { Kw[s] = ww; Kb[s] = c >> 8; }
    }
    int a = 0, e = -1; for (int s = 1; s < n; s++) if (W[s].x > W[a].x) a = s;
    for (int s = 0; s < n; s++) if (s != a && (e < 0 || W[s].x > W[e].x)) e = s;
    A = L[a]; k = Kb[a];
    if (e >= 0) {
      vec3 t = W[a] - W[e]; float km = t.x / max(1e-4, length(t.yz / vec2(cl, 1.))) * uCell;
      dpx = (uFlat == 1 ? t.x / max(1e-4, length(t.yz)) * uCell : km) * pxkm;
      dist = mix(km, dist, smoothstep(.6, 1.4, dist / uCell));
    }
  }
  vec3 pal = texelFetch(tPal, ivec2(int(A), 0), 0).rgb;
  if (uOut == 1) { o = vec4(pal, 1); return; }
  vec4 cr = uExact == 1 ? texelFetch(tCrust, at, 0) : soft(uv);
  if (uOut == 4) { o = vec4(cr.r >= .5 ? vec3(216, 196, 143) / 255. : vec3(31, 78, 121) / 255., 1); return; }
  // Height: crust thickness on land, plus ridged detail where it is high; the
  // depth of the sea floor follows its age, shelves stay shallow.
  vec3 sp = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  float hi = smoothstep(.08, .5, cr.b), oct = clamp(log2(uR / 70.), 0., 4.), eh = clamp(cr.b + (hi * .5 + .015) * (ridges(sp * 46., oct) - .45) * .5, 0., 1.);
  // Sea depth (8 km = 1) from the floor's age; a trench runs along the edge
  // of the plate that dives, up to 4 km deeper than the floor around it.
  float tr = 0.;
  if (k > 0u && uRock == 1) {
    int i = int(k) - 1; vec4 t = texelFetch(tZone, ivec2(i & 1023, i >> 10), 0); int cd = int(t.x + .5);
    if ((cd == 3 || cd == 4) && t.w <= 0.) tr = t.y * exp(-pow(dist / max(60., t.z * 1.2), 2.));
  }
  float depth = cr.b + .5 * tr;
  if (uOut == 5) { o = vec4(vec3(cr.r >= .5 ? .5 + .5 * eh : .45 * (1. - clamp(depth / 1.25, 0., 1.))), 1); return; }
  if (uOut == 7) { o = vec4(cr.r >= .5 || cr.g > .5 ? vec3(.86, .85, .82) : ageCol(texture(tAge, uv).r), 1); return; }
  if (uOut == 6) { o = vec4(SUTURE, cr.r >= .5 ? smoothstep(.3, .55, cr.a) : 0.); return; }
  if (uOut == 8) { o = vec4(cr.r >= .5 || cr.g > .5 ? rockCol(uv) : RCOL[0], 1); return; }
  if (uOut == 10) { vec2 m = texture(tMant, uv).rg; o = vec4(mix(mix(vec3(.93), vec3(.55, .32, .72), smoothstep(.15, .9, m.g)), vec3(.85, .18, .12), smoothstep(.1, .9, m.r)), 1); return; }
  if (uOut == 11) { vec4 k = texture(tClim, uv); o = vec4(mix(vec3(.10, .16, .24), k.rgb, k.a), 1); return; }
  if (uOut == 9) { o = vec4(cr.r >= .5 || cr.g > .5 ? crustAgeCol(uv) : RCOL[0], 1); return; }

  float za = 0., la = 0.; vec3 tc = vec3(0);
  if (k > 0u) {
    int i = int(k) - 1; vec4 t = texelFetch(tZone, ivec2(i & 1023, i >> 10), 0); int code = int(t.x + .5);
    if (((uMask >> code) & 1) == 1) {
      tc = uCol[code]; float w = t.z;
      za = t.w > 0. ? t.y * min(1., .35 * (1. - smoothstep(w * .8, w, dist)) + .65 * exp(-pow((dist - t.w) / (t.w * .3), 2.)))
                    : t.y * (1. - smoothstep(w * .55, w, dist));
      la = clamp(uLine * .5 + .5 - dpx, 0., 1.) * (code > 8 ? .75 : 1.);
    }
  }
  if (uOut == 2) { o = vec4(tc, la); return; }
  if (uOut == 3) { o = vec4(tc, za); return; }

  bool plates = (uShow & 1) != 0;
  vec3 col = SEA;
  if ((uShow & 2) != 0) {
    float fw = max(fwidth(cr.r), .02), l = smoothstep(.5 - fw * .7, .5 + fw * .7, cr.r);
    bool rock = uRock == 1 && (uShow & 32) != 0;
    vec3 deep = mix(mix(SEA * 1.7, SEA * .95, smoothstep(.32, .7, depth)), SEA * .3, smoothstep(.74, 1.05, depth));
    if (uRock == 1 && (uShow & 128) != 0) deep = ageCol(texture(tAge, uv).r) * .85;
    vec3 sea = mix(rock || (uRock == 1 && (uShow & 128) != 0) ? deep : SEA, SHELF, smoothstep(.0, .25, cr.g) * .55 + cr.g * .2);
    // After a run, drowned continent (shelf) is its own pale turquoise, never
    // a shade of the ocean floor's blues, with a dark line at the shelf break
    // where continental crust gives way to ocean floor.
    if (uRock == 1) {
      float gw = max(fwidth(cr.g), .02);
      // Shelf depth shows too: pale on the shallow shelf, deeper teal where a
      // margin was stretched thin, down the continental slope.
      vec3 sh = mix(SHELF_RUN, SHELF_DEEP, smoothstep(.0, .3, cr.b));
      sea = mix(rock || (uShow & 128) != 0 ? deep : SEA, sh, smoothstep(.5 - gw, .5 + gw, cr.g));
      sea = mix(sea, BREAK, .7 * (1. - smoothstep(.4, 1.1, abs(cr.g - .5) / gw)));
    }
    vec3 land = LAND; float shade = 1.;
    if (rock) {
      land = eh < .2 ? mix(LOW, LAND, smoothstep(.08, .2, eh)) : eh < .45 ? mix(LAND, UP, (eh - .2) / .25) : eh < .75 ? mix(UP, MOUNT, (eh - .45) / .3) : mix(MOUNT, PEAK, smoothstep(.86, .98, eh));
      // Light from the north-west, from how fast height changes across the screen.
      float k = cr.r >= .5 ? eh : 0.; vec2 gr = vec2(dFdx(k), dFdy(k)) * uR * .1;
      shade = clamp(1. + dot(normalize(vec3(-gr, 1.)), normalize(vec3(-1., 1., .7))) * .55 - .4, .55, 1.25); land *= shade;
    }
    if (uRock == 1 && (uShow & 256) != 0) land = rockCol(uv) * shade;
    else if (uRock == 1 && (uShow & 512) != 0) land = crustAgeCol(uv) * shade;
    col = plates ? mix(mix(sea, pal, .42), mix(land, pal, .5) * 1.08, l) : mix(sea, land, l);
    if (uRock == 1 && (uShow & 64) != 0) { float sw = max(fwidth(cr.a), .01); col = mix(col, SUTURE, smoothstep(.8 - sw, .8 + sw, cr.a) * l * .75); }
    col = mix(col, vec3(.06, .1, .1), .6 * (1. - smoothstep(.5, 1.2, abs(cr.r - .5) / fw)));
    if ((uShow & 2048) != 0) { vec4 k = texture(tClim, uv); col = mix(col, k.rgb * mix(1., shade, .6), k.a * (cr.r >= .5 ? 1. : .8)); }
    if ((uShow & 1024) != 0) { vec2 m = texture(tMant, uv).rg; col = mix(col, vec3(.55, .32, .72), smoothstep(.15, .9, m.g) * .45); col = mix(col, vec3(.85, .18, .12), smoothstep(.1, .9, m.r) * .55); }
  } else if (plates) col = mix(SEA, pal, .8);
  if (uSel >= 0 && int(A) != uSel) col = mix(col, vec3(dot(col, vec3(.3, .55, .15))) * .7, .6);
  if ((uShow & 16) != 0) {
    vec2 t = vec2(lon, lat) / (PI / 6.), e = abs(fract(t + .5) - .5) * (PI / 6.) * uR * vec2(uFlat == 1 ? 1. : cl, 1.);
    if (abs(lat) > 1.4) e.x = 9.; float eq = abs(lat) * uR;
    col = mix(col, vec3(1), .16 * (1. - smoothstep(.3, 1.2, min(e.x, e.y))) + .2 * (1. - smoothstep(.3, 1.4, eq)));
  }
  if ((uShow & 8) != 0) col = mix(col, tc, za * .85);
  float shade = uFlat == 1 ? 1. : .52 + .48 * pow(z, .6);
  col *= shade;
  if ((uShow & 4) != 0) col = mix(col, tc * mix(1., shade, .4), la);
  o = vec4(col * edge, edge);
}`;
  const COLORS = [   // motion sets the hue, crust the depth
    [47, 211, 194], [30, 178, 172], [20, 140, 150],
    [255, 84, 92], [240, 48, 104], [190, 40, 76],
    [250, 208, 60], [240, 178, 40], [214, 146, 30],
    [150, 163, 168], [150, 163, 168], [150, 163, 168]];
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true }), cx = over.getContext('2d');
  if (!gl) return null;
  let U, T, pr, geo, cls, plates, hasLand, crust, shelf, rock, rgba, zoneRows = 0, teeth = new Map();

  function init() {
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error(gl.getShaderInfoLog(x)); return x; };
    pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);}'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
    U = new Proxy({}, { get: (o, k) => o[k] ??= gl.getUniformLocation(pr, k) });
    T = {}; zoneRows = 0; gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    ['tCell', 'tDist', 'tCrust', 'tPal', 'tZone', 'tAge', 'tGeo', 'tMant', 'tClim'].forEach((n, i) => { T[n] = { i, t: gl.createTexture() }; gl.uniform1i(U[n], i); });
    gl.uniform3fv(U['uCol[0]'], COLORS.flat().map(v => v / 255));
  }
  function tex(name, w, h, inner, fmt, type, data, filter = gl.NEAREST) {
    const t = T[name]; gl.activeTexture(gl.TEXTURE0 + t.i); gl.bindTexture(gl.TEXTURE_2D, t.t);
    if (t.w === w && t.h === h) return gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, fmt, type, data);
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, fmt, type, data); t.w = w; t.h = h;
    for (const [p, v] of [['MIN_FILTER', filter], ['MAG_FILTER', filter], ['WRAP_S', gl.REPEAT], ['WRAP_T', gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + p], v);
  }
  function setShape(g) {
    geo = g; const W = g.W, N = g.lab.length, a = new Uint32Array(N), d = new Float32Array(N);
    for (let i = 0; i < N; i++) { a[i] = g.lab[i] | (g.K[i] + 1) << 8; d[i] = g.dist[i] / 1000; }
    tex('tCell', W, W / 2, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, a);
    tex('tDist', W, W / 2, gl.R16F, gl.RED, gl.FLOAT, d, gl.LINEAR);
    gl.uniform1f(U.uCell, C.grid(W).cell);
  }
  /** rock, from a world that has run: relief on land from crust thickness,
   *  depth at sea from the age of the floor, and sutures where blocks meet. */
  // Land height from crust thickness: even steps up to high ground, then
  // ever smaller ones, so plateaus and the highest ranges still differ.
  const lift = t => { const h = (t - C.SEA) / 45; return h <= .75 ? C.clamp(h, 0, 1) : .75 + .25 * (1 - Math.exp(-(t - C.SEA - 33.75) / 25)); };
  // Sea floor depth in km from its age in Myr: young floor is hot and rides
  // high, sinking as it cools, fast at first, then levelling off near 5.6 km
  // (Stein and Stein's curve). Thickened floor (arcs, plateaus) rides higher.
  const floorDepth = (a, th) => (a < 20 ? 2.6 + .365 * Math.sqrt(a) : 5.65 - 2.47 * Math.exp(-a / 36)) - Math.max(0, th - 8) * .3;
  /** The mantle map from core.mantleMap, or null for none. */
  let mant = null;
  /** A climate map (RGBA, w × h), or null for none. */
  let clim = null, climW = 0, climH = 0;
  function setClimate(px, w, h) { clim = px; climW = w; climH = h; if (px) tex('tClim', w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, px, gl.LINEAR); }
  function setMantle(m) { mant = m; if (m) tex('tMant', 128, 64, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, m, gl.LINEAR); }
  function setCrust(c, s, r) {
    crust = c; hasLand = c.includes(1); shelf = s || shelf; rock = r && r.terr.length === c.length ? r : null; const N = c.length, W = Math.sqrt(N * 2), M = W - 1;
    if (!shelf || shelf.length !== N) shelf = new Uint8Array(N);
    if (!rgba || rgba.length !== N * 4) rgba = new Uint8Array(N * 4);
    for (let i = 0; i < N; i++) {
      rgba[i * 4] = c[i] ? 255 : 0; rgba[i * 4 + 1] = rock ? (c[i] ? 255 : 0) : shelf[i]; rgba[i * 4 + 2] = rgba[i * 4 + 3] = 0;
      if (!rock) continue; const t = rock.terr[i];
      // b: height above sea on land, depth below it at sea; drowned continent is shelf,
      // about 0.18 km deeper for each km thinner than 28 km (it floats lower), so
      // a stretched margin slopes down to 2-3 km.
      if (!c[i] && t) rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255 * (c[i] ? lift(rock.thick[i]) : t ? C.clamp((C.SEA - rock.thick[i]) * .18 / 8, 0, .5) : C.clamp(floorDepth(rock.age[i], rock.thick[i]) / 8, .12, 1));
      if (c[i] && t) for (const j of [(i & ~M) | ((i + 1) & M), (i & ~M) | ((i - 1) & M), i - W, i + W]) if (j >= 0 && j < N && c[j] && rock.terr[j] && rock.terr[j] !== t) { rgba[i * 4 + 3] = 255; break; }
    }
    // Near the poles a row is a tiny ring: even out shelf and height along it,
    // or cell-to-cell steps show as rays fanning out from the pole.
    if (rock) for (let y = 0; y < W / 2; y++) {
      const cl = Math.cos((y + .5) / (W / 2) * Math.PI - Math.PI / 2), k = Math.min(W / 8, Math.round(.5 / Math.max(cl, 1e-3))); if (k < 2) continue;
      for (const ch of [1, 2]) { const o = y * W, row = new Float32Array(W); for (let x = 0; x < W; x++) row[x] = rgba[(o + x) * 4 + ch]; let s = 0; for (let x = -k; x <= k; x++) s += row[(x + W) % W];
        for (let x = 0; x < W; x++) { rgba[(o + x) * 4 + ch] = s / (2 * k + 1); s += row[(x + k + 1) % W] - row[(x - k + W) % W]; } }
    }
    tex('tCrust', W, W / 2, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, rgba, gl.LINEAR); gl.uniform1i(U.uRock, rock ? 1 : 0);
    const ag = new Uint8Array(N), geo = new Uint8Array(N * 2); if (rock) for (let i = 0; i < N; i++) { ag[i] = rock.terr[i] ? 0 : Math.min(254, rock.age[i] >> 1); if (rock.terr[i]) { geo[i * 2] = (rock.kind ? rock.kind[i] : 2) | (rock.base ? rock.base[i] << 3 : 0); geo[i * 2 + 1] = Math.min(255, Math.round(rock.age[i] / 20)); } }
    tex('tAge', W, W / 2, gl.R8, gl.RED, gl.UNSIGNED_BYTE, ag, gl.LINEAR);
    tex('tGeo', W, W / 2, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, geo);
  }
  function setMotion(c, p) {
    cls = c; plates = p; teeth.clear();
    const h = Math.max(1, Math.ceil(c.zone.length / 4096)), z = new Float32Array(Math.max(h, zoneRows) * 4096); z.set(c.zone); zoneRows = z.length / 4096;
    tex('tZone', 1024, zoneRows, gl.RGBA32F, gl.RGBA, gl.FLOAT, z);
    const pal = new Uint8Array(1024); p.forEach((q, i) => pal.set([...C.rgb(q.colour), 255], i * 4));
    tex('tPal', 256, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pal);
  }
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => { init(); if (geo) { const s = shelf; setShape(geo); setCrust(crust, s, rock); setMantle(mant); if (clim) setClimate(clim, climW, climH); setMotion(cls, plates); api.onrestore(); } });

  // ---- projection: shared by the shader, the marks and the pointer ----------
  // cam: { flat, lat, lon, x, y, r } with x, y, r in the target's own pixels.
  function frame(cam) { const c = C.vec(cam.lat, cam.lon), a = cam.lon * C.D, e = [-Math.sin(a), Math.cos(a), 0]; return { c, e, n: C.cross(c, e) }; }
  function projector(cam) {
    if (cam.flat) return p => { const { lat, lon } = C.latlon(p), d = ((lon - cam.lon) % 360 + 540) % 360 - 180; return [cam.x + d * C.D * cam.r, cam.y - (lat - cam.lat) * C.D * cam.r, 1]; };
    const { c, e, n } = frame(cam); return p => [cam.x + C.dot(p, e) * cam.r, cam.y - C.dot(p, n) * cam.r, C.dot(p, c)];
  }
  function unproject(cam, x, y, snap) {
    let u = (x - cam.x) / cam.r, v = (cam.y - y) / cam.r;
    if (cam.flat) { const lat = cam.lat + v / C.D; return Math.abs(lat) > 90 || Math.abs(u) > Math.PI ? null : C.vec(lat, cam.lon + u / C.D); }
    let q = 1 - u * u - v * v; if (q < 0) { if (!snap) return null; const m = Math.hypot(u, v); u /= m; v /= m; q = 0; }
    const { c, e, n } = frame(cam), z = Math.sqrt(q); return C.norm([0, 1, 2].map(i => u * e[i] + v * n[i] + z * c[i]));
  }

  function pass(cam, o, yy) {
    const f = frame(cam);
    gl.uniform1i(U.uFlat, cam.flat ? 1 : 0); gl.uniform2f(U.uC, cam.x, cam.y); gl.uniform1f(U.uR, cam.r); gl.uniform2f(U.uGeo, cam.lon * C.D, cam.lat * C.D);
    gl.uniformMatrix3fv(U.uF, false, [...f.e, ...f.n, ...f.c]); gl.uniform2f(U.uY, yy[0], yy[1]);
    gl.uniform1i(U.uOut, o.out || 0); gl.uniform1i(U.uExact, o.exact ? 1 : 0); gl.uniform1i(U.uMask, o.mask); gl.uniform1i(U.uSel, o.sel ?? -1); gl.uniform1f(U.uLine, o.line);
    const s = o.show || {}; gl.uniform1i(U.uShow, (s.plates ? 1 : 0) | (s.crust && (hasLand || rock) ? 2 : 0) | (s.lines ? 4 : 0) | (s.zones ? 8 : 0) | (s.grid ? 16 : 0) | (s.relief ? 32 : 0) | (s.sutures ? 64 : 0) | (s.age ? 128 : 0) | (s.rock ? 256 : 0) | (s.cratons ? 512 : 0) | (s.mantle && mant ? 1024 : 0) | (clim ? 2048 : 0));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- marks ----------------------------------------------------------------
  /** Evenly spaced teeth along the overriding side of every trench. */
  function teethAt(gap) {
    const key = Math.round(Math.log(gap) / Math.log(1.35)), hit = teeth.get(key); if (hit) return hit;
    const d2 = (2 * Math.sin(1.35 ** key / 2)) ** 2, { B } = geo, out = []; let left = [];
    for (let k = 0; k < B.n; k++) if (cls.role[k] === 2) left.push(k);
    let last = left[0];
    while (last !== undefined) {      // walk on from the last tooth to the nearest free spot
      out.push(last); const o = last * 3, keep = []; let best = 9, next;
      for (const k of left) { const j = k * 3, x = B.p[j] - B.p[o], y = B.p[j + 1] - B.p[o + 1], z = B.p[j + 2] - B.p[o + 2], d = x * x + y * y + z * z; if (d >= d2) { keep.push(k); if (d < best) { best = d; next = k; } } }
      left = keep; last = next;
    }
    teeth.set(key, out); return out;
  }
  const PX0 = 16, PX1 = 11;       // the motion handle: 16 px, then 11 px per cm/yr
  function handle(cam, i, u) {    // where the selected plate's arrow tip sits
    const p = plates[i], c = geo.centre[i], h = C.toHeading(p.pole, p.rate, c), a = h.heading * C.D, v = C.add(C.scale(C.north(c), Math.cos(a)), C.east(c), Math.sin(a)), t = (PX0 + PX1 * h.speed) * u / cam.r;
    return C.add(C.scale(c, Math.cos(t)), v, Math.sin(t));
  }
  const fromHandle = (cam, i, q, u) => { const c = geo.centre[i]; return { heading: C.bearing(C.sub(q, c), c), speed: Math.max(0, (C.angle(c, q) * cam.r / u - PX0) / PX1) }; };

  /** u = size of one screen pixel in target pixels. */
  function marks(g, cam, o, u, w, h) {
    const P = projector(cam), s = o.show, DK = 'rgba(8,20,22,.85)'; g.lineCap = g.lineJoin = 'round';
    const inView = a => a[2] > .04 && a[0] > -30 * u && a[1] > -30 * u && a[0] < w + 30 * u && a[1] < h + 30 * u;
    const twice = (path, width, color) => { path(); g.strokeStyle = DK; g.lineWidth = width + 2 * u; g.stroke(); path(); g.strokeStyle = color; g.lineWidth = width; g.stroke(); };
    const arrow = (a, b, size, width, color) => { const t = Math.atan2(b[1] - a[1], b[0] - a[0]); twice(() => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.moveTo(b[0] - size * Math.cos(t - .5), b[1] - size * Math.sin(t - .5)); g.lineTo(b[0], b[1]); g.lineTo(b[0] - size * Math.cos(t + .5), b[1] - size * Math.sin(t + .5)); }, width, color); };
    if (s.teeth) {
      const { B } = geo, z = 7 * u;
      for (const k of teethAt(21 * u / cam.r)) {
        const code = cls.code[k]; if (!(o.mask >> code & 1)) continue;
        const p = C.at3(B.p, k), a = P(p); if (!inView(a)) continue;
        const b = P(C.norm(C.add(p, C.at3(B.nrm, k), -.004))), l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!l || l > w / 4) continue;
        const x = (b[0] - a[0]) / l, y = (b[1] - a[1]) / l, f = cam.flat ? 1 : .4 + .6 * a[2];
        g.beginPath(); g.moveTo(a[0] - y * z * .62, a[1] + x * z * .62); g.lineTo(a[0] + x * z * f * 1.15, a[1] + y * z * f * 1.15); g.lineTo(a[0] + y * z * .62, a[1] - x * z * .62); g.closePath();
        g.fillStyle = `rgb(${COLORS[code]})`; g.fill(); if (!o.clean) { g.strokeStyle = DK; g.lineWidth = .8 * u; g.stroke(); }
      }
    }
    if (s.arrows) {
      const zoom = cam.r / u / 320, M = Math.min(5000, Math.round(300 * 4 ** Math.max(0, Math.floor(Math.log2(zoom) + .3)))), ga = Math.PI * (3 - Math.sqrt(5)), G = C.grid(geo.W);
      for (let i = 0; i < M; i++) {
        const y = 1 - 2 * (i + .5) / M, r = Math.sqrt(1 - y * y), t = i * ga, p = [r * Math.cos(t), r * Math.sin(t), y], a = P(p); if (a[2] < .12 || !inView(a)) continue;
        const l = geo.lab[G.index(p)]; if (o.sel >= 0 && l !== o.sel) continue;
        const v = C.velocity(cls.omega[l], p), sp = C.len(v); if (sp < .2) continue;
        const b = P(C.norm(C.add(p, v, (2 + 2.4 * sp) * u / cam.r / sp))); if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 80 * u) arrow(a, b, 4 * u, 1.4 * u, '#fff');
      }
    }
    if (s.junctions) for (const j of geo.junctions) {
      const a = P(j.p); if (!inView(a)) continue;
      twice(() => { g.beginPath(); g.arc(a[0], a[1], 2.6 * u, 0, 7); }, 2.4 * u, '#fff');
      if (j.plates.length > 3) twice(() => { g.beginPath(); g.arc(a[0], a[1], 9 * u, 0, 7); }, 2 * u, '#ff7a45');
    }
    if (s.poles) plates.forEach((p, i) => {
      if (p.reference || !p.isPlate || !p.rate || (o.sel >= 0 && o.sel !== i)) return;
      const v = C.vec(p.pole.lat, p.pole.lon), a = P(v), on = o.sel === i; if (!inView(a)) return;
      const z = (on ? 13 : 9) * u;
      twice(() => { g.beginPath(); g.moveTo(a[0] - z, a[1]); g.lineTo(a[0] + z, a[1]); g.moveTo(a[0], a[1] - z); g.lineTo(a[0], a[1] + z); }, 1.6 * u, '#fff');
      g.beginPath(); g.arc(a[0], a[1], (on ? 7 : 4.5) * u, 0, 7); g.fillStyle = p.colour; g.fill(); g.lineWidth = 1.6 * u; g.strokeStyle = '#fff'; g.stroke();
      if (on) { g.font = `600 ${13 * u}px Archivo, system-ui, sans-serif`; g.lineWidth = 3.5 * u; g.strokeStyle = DK; g.strokeText('Euler pole', a[0] + 15 * u, a[1] - 9 * u); g.fillStyle = '#fff'; g.fillText('Euler pole', a[0] + 15 * u, a[1] - 9 * u); }
    });
    if (o.edit && o.sel >= 0 && !plates[o.sel].reference && plates[o.sel].isPlate) {
      const a = P(geo.centre[o.sel]), b = P(handle(cam, o.sel, u));
      if (a[2] > 0 && b[2] > 0 && Math.hypot(b[0] - a[0], b[1] - a[1]) < w / 2) { arrow(a, b, 9 * u, 3 * u, '#ffb38a'); g.beginPath(); g.arc(b[0], b[1], 9 * u, 0, 7); g.fillStyle = 'rgba(255,122,69,.35)'; g.fill(); g.lineWidth = 1.5 * u; g.strokeStyle = '#ffb38a'; g.stroke(); }
    }
  }

  function draw(cam, o, u) {
    const w = canvas.width, h = canvas.height; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (cls) pass(cam, { ...o, line: 2.2 * u * (o.width || 1) }, [h, -1]);
    cx.clearRect(0, 0, w, h); if (cls) marks(cx, cam, o, u, w, h);
  }

  /** Render one 2:1 image at any size, in strips, through the same shader.
   *  kind: plates | lines | zones | crust | arrows. */
  async function png(kind, w, mask, width = 1) {
    const h = w / 2, R = 256, cam = { flat: true, lat: 0, lon: 0, x: w / 2, y: h / 2, r: w / (2 * Math.PI) }, u = w / 1600, t = gl.createTexture(), fb = gl.createFramebuffer();
    // A unit no layer uses: drawing into a texture the shader also reads fails.
    gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, R);
    const show = kind === 'lines' ? { teeth: true } : kind === 'arrows' ? { arrows: true } : null, c = document.createElement('canvas'); let g;
    if (show) { c.width = w; c.height = R; g = c.getContext('2d', { willReadFrequently: true }); }
    const out = { plates: 1, lines: 2, zones: 3, crust: 4, relief: 5, sutures: 6, age: 7, rock: 8, cratons: 9, mantle: 10, climate: 11 }[kind];
    try {
      return await C.encodePNG(w, h, (y, n) => {
        const px = new Uint8Array(w * n * 4);
        if (out) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.viewport(0, 0, w, n);
          pass(cam, { out, exact: w === geo.W && (out === 1 || out === 4), mask, line: 2.2 * u * width, sel: -1 }, [y, 1]); gl.readPixels(0, 0, w, n, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        if (show) {
          g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, w, R); g.translate(0, -y); marks(g, cam, { show, mask, sel: -1, clean: kind === 'lines' }, u, w, h);
          const m = g.getImageData(0, 0, w, n).data;
          for (let i = 0; i < px.length; i += 4) { const a = m[i + 3] / 255; if (!a) continue; const b = px[i + 3] / 255 * (1 - a), s = a + b; for (let j = 0; j < 3; j++) px[i + j] = (m[i + j] * a + px[i + j] * b) / s; px[i + 3] = s * 255; }
        }
        return px;
      }, R);
    } finally { gl.deleteTexture(t); gl.deleteFramebuffer(fb); }
  }

  init();
  const api = { setShape, setCrust, setMantle, setClimate, setMotion, draw, png, projector, unproject, handle, fromHandle, COLORS, maxSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), onrestore() {} };
  return api;
}
