/* ISR Simulator — by Gary Langley — part 1 of 5 (isr-core-1.js). Loaded in order by index.html; all parts share one global scope. */
window.__stage = 'parsed';   // startup watchdog: the module was accepted
/* ##########################################################################
   ###                         CORE (no Three.js)                         ###
   ########################################################################## */

/* ==========================================================================
   C0 — CONFIGURATION & UNITS
   ========================================================================== */
const URLP = new URLSearchParams(location.search);
const IS_TOUCH = window.matchMedia('(pointer: coarse)').matches;
/** Quality preset. "?q=low" or "?q=high" overrides the automatic choice. */
const QUALITY = URLP.get('q') || (IS_TOUCH ? 'low' : 'high');
const LOW = QUALITY === 'low';
/** World seed. "?seed=1234" reproduces the worlds and mission sequence. */
const SEED = parseInt(URLP.get('seed'), 10) || Math.floor(Math.random() * 99999) + 1;

/** Fictional region types. "?region=arid" forces one. */
const BIOMES = [
  { key: 'temperate', name: 'TEMPERATE LOWLANDS', blurb: 'farmland, lakes, forests, rail lines and brick towns' },
  { key: 'arid', name: 'ARID BASIN', blurb: 'desert, dry riverbeds with irrigated green strips, walled villages and compounds' },
  { key: 'highland', name: 'HIGHLAND VALLEYS', blurb: 'steep ridges, snow-capped peaks, river valleys with stone villages' },
];

const CFG = {
  // ---- World: one 120 km periodic square per region, streamed as 8 x 8 chunks ----
  WORLD: 120000,
  CHUNK: 15000,
  NCH: 8,
  KMUL: 5,
  SEG: 120,
  TEX: LOW ? 512 : 1024,
  WATER_LEVEL: 0,
  TREES_PER_CHUNK: LOW ? 1500 : 3400,
  FARMS_PER_CHUNK: 110,
  MAJOR_TOWNS: 22,
  MINOR_TOWNS: 175,
  COMPOUNDS: 260,
  LOAD_RADIUS: 26000,
  MAX_CHUNKS: LOW ? 26 : 36,

  // ---- Map ----
  MAP_SIZE: 60000,              // 60 x 60 km, 6 x 6 grid squares of 10 km
  MAP_RES: 2048,
  MAP_SAMPLES: LOW ? 768 : 1024,

  // ---- Atmosphere ----
  CLOUD_MAX: LOW ? 150 : 260,
  CLOUD_FIELD: 46000,

  // ---- Mission ----
  TAS_KT: 210,                  // briefed true airspeed on station
  MISSION_ALT_FT: 15000,        // briefed altitude
  ON_STATION_S: 1800,           // 30 minutes on station
  ENTITY_RADIUS: 15000,         // ground activity is simulated within this of the area centre

  // ---- Rendering ----
  SHADOW_MAP: LOW ? 1024 : 2048,
  MAX_PIXEL_RATIO: LOW ? 1.5 : 2,
};

const M2FT = 3.28084, MS2MPH = 2.23694, MS2KT = 1.94384, M2MI = 1 / 1609.344, M2NM = 1 / 1852;
const MPH2MS = 0.44704, KT2MS = 0.514444, D2R = Math.PI / 180;

/* ==========================================================================
   C1 — SHARED PURE FUNCTIONS
   --------------------------------------------------------------------------
   IMPORTANT: every function in this section is copied *as source text* into
   the Web Workers. They must be self-contained: no references to anything
   outside this section (constants are passed in as arguments).
   ========================================================================== */

/** Small fast seeded PRNG (mulberry32). Returns a function giving [0,1). */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer lattice hash -> [0,1). */
function hash2(x, y, s) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(e0, e1, x) { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }

/** Shortest signed difference on a periodic axis of length W. */
function wd(d, W) { return d - W * Math.round(d / W); }

/** 2D value noise in [-1,1] whose lattice repeats every `p` cells. */
function vnoise(x, y, p, s) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % p) + p) % p, y0 = ((yi % p) + p) % p;
  const x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
  const a = hash2(x0, y0, s), b = hash2(x1, y0, s), c = hash2(x0, y1, s), d = hash2(x1, y1, s);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

/** Periodic fBm. nx, nz in world-normalised units (1.0 = whole world). */
function fbm(nx, nz, cells, octaves, s) {
  let sum = 0, amp = 1, norm = 0, c = cells;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(nx * c, nz * c, c, s + o * 1013);
    norm += amp; amp *= 0.5; c *= 2;
  }
  return sum / norm;
}


/**
 * THE terrain function: height and land use at world (x, z). Periodic over W.
 * B selects the region type: 0 temperate, 1 arid, 2 highland.
 *   out.h       height (m), water surface at 0
 *   out.channel 0..1 river channel (a dry wadi bed in arid regions)
 *   out.valley  0..1 river flood plain (irrigated strip in arid regions)
 *   out.mtn     0..1 mountainous region
 *   out.forest  vegetation noise
 */
function sampleTerrain(x, z, out, seed, W, KM, B) {
  const nx = x / W, nz = z / W;
  const cont = fbm(nx, nz, 3 * KM, 3, seed + 11);
  const hills = fbm(nx, nz, 12 * KM, 5, seed + 23);
  const ridged = 1 - Math.abs(fbm(nx, nz, 7 * KM, 4, seed + 37));
  let h, mtn;
  if (B === 2) {
    mtn = smoothstep(-0.08, 0.28, cont);
    h = 300 + cont * 260 + hills * 130 + mtn * ridged * ridged * 1500;
  } else if (B === 1) {
    mtn = smoothstep(0.08, 0.4, cont);
    h = 190 + cont * 170 + hills * 45 + mtn * ridged * ridged * 750;
  } else {
    mtn = smoothstep(0.12, 0.45, cont);
    h = 70 + cont * 150 + hills * 60 + mtn * ridged * ridged * 620;
  }
  const basin = fbm(nx, nz, 9 * KM, 3, seed + 41);
  if (B === 0) h -= smoothstep(0.26, 0.48, basin) * 150 * (1 - mtn);
  else if (B === 1) h -= smoothstep(0.5, 0.62, basin) * 260 * (1 - mtn);    // rare oasis lakes
  else h -= smoothstep(0.36, 0.5, basin) * 220 * (1 - mtn * 0.5);           // valley lakes
  const wx = fbm(nx, nz, 5 * KM, 3, seed + 53) * 0.06 / KM;
  const wz = fbm(nx, nz, 5 * KM, 3, seed + 67) * 0.06 / KM;
  const r = Math.abs(fbm(nx + wx, nz + wz, 4 * KM, 3, seed + 79));
  const valley = 1 - smoothstep(0.0, B === 1 ? 0.07 : 0.085, r);
  const channel = 1 - smoothstep(0.009, 0.017, r);
  h = h + (Math.min(h, 12 + r * 400) - h) * valley * 0.9;
  h = h + ((B === 1 ? 4 : -10) - h) * channel;   // arid: dry bed above water
  out.h = h; out.channel = channel; out.valley = valley; out.mtn = mtn;
  out.forest = fbm(nx, nz, 16 * KM, 4, seed + 97) - mtn * 0.15;
  return out;
}

/**
 * Generate everything for one 15 km chunk (runs in a worker): terrain grid,
 * ground texture, trees, and building boxes (towns, farms, compounds, bridges,
 * rail yards, factories). Region type comes from K.BIOME.
 */
function genChunk(job, K, F) {
  const C = K.CHUNK, S = K.SEG, N1 = S + 1, CELL = C / S, W = K.WORLD, SEED = K.SEED, KM = K.KMUL, B = K.BIOME;
  const cx = job.cx, cz = job.cz, x0 = cx * C, z0 = cz * C, xc = x0 + C / 2, zc = z0 + C / 2;
  const o = { h: 0, channel: 0, valley: 0, mtn: 0, forest: 0 };
  const samp = (x, z) => sampleTerrain(x, z, o, SEED, W, KM, B);

  // ---------- 1. Terrain grid ----------
  const NB = S + 3, hb = new Float32Array(NB * NB);
  for (let j = 0; j < NB; j++) for (let i = 0; i < NB; i++) hb[j * NB + i] = samp(x0 + (i - 1) * CELL, z0 + (j - 1) * CELL).h;
  const heights = new Float32Array(N1 * N1);
  const pos = new Float32Array(N1 * N1 * 3), nor = new Float32Array(N1 * N1 * 3), uv = new Float32Array(N1 * N1 * 2);
  for (let j = 0; j < N1; j++) {
    for (let i = 0; i < N1; i++) {
      const k = j * N1 + i, b = (j + 1) * NB + (i + 1), h = hb[b];
      heights[k] = h;
      pos[k * 3] = i * CELL; pos[k * 3 + 1] = h; pos[k * 3 + 2] = j * CELL;
      const nx = -(hb[b + 1] - hb[b - 1]), ny = 2 * CELL, nz = -(hb[b + NB] - hb[b - NB]);
      const l = Math.hypot(nx, ny, nz);
      nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
      uv[k * 2] = i / S; uv[k * 2 + 1] = j / S;
    }
  }
  const index = new Uint16Array(S * S * 6);
  let q = 0;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const a = j * N1 + i, b = (j + 1) * N1 + i, c = (j + 1) * N1 + i + 1, d = j * N1 + i + 1;
    index[q++] = a; index[q++] = b; index[q++] = d; index[q++] = b; index[q++] = c; index[q++] = d;
  }
  const ground = (lx, lz) => {
    const gx = clamp(lx / CELL, 0, S - 1e-4), gz = clamp(lz / CELL, 0, S - 1e-4);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
    const ha = heights[iz * N1 + ix], hb2 = heights[(iz + 1) * N1 + ix];
    const hc = heights[(iz + 1) * N1 + ix + 1], hd = heights[iz * N1 + ix + 1];
    if (fx + fz <= 1) return ha + (hd - ha) * fx + (hb2 - ha) * fz;
    return hc + (hb2 - hc) * (1 - fx) + (hd - hc) * (1 - fz);
  };
  const near = (fx, fz, rad) => {
    const dx = wd(fx - xc, W), dz = wd(fz - zc, W);
    if (Math.abs(dx) > C / 2 + rad || Math.abs(dz) > C / 2 + rad) return null;
    return [C / 2 + dx, C / 2 + dz];
  };

  // ---------- 2. Ground texture ----------
  const T = K.TEX, px = C / T, M = T / 2, mpx = C / M, M1 = M + 1;
  const cH = new Float32Array(M1 * M1), cCH = new Float32Array(M1 * M1), cFO = new Float32Array(M1 * M1);
  const cMT = new Float32Array(M1 * M1), cVA = new Float32Array(M1 * M1);
  for (let j = 0; j < M1; j++) for (let i = 0; i < M1; i++) {
    samp(x0 + i * mpx, z0 + j * mpx);
    const k = j * M1 + i;
    cH[k] = o.h; cCH[k] = o.channel; cFO[k] = o.forest; cMT[k] = o.mtn; cVA[k] = o.valley;
  }
  const H = new Float32Array(T * T), CH = new Float32Array(T * T), FO = new Float32Array(T * T);
  const MT = new Float32Array(T * T), VA = new Float32Array(T * T);
  for (let j = 0; j < T; j++) {
    const gz = (j + 0.5) * px / mpx, zi = Math.floor(gz), fz = gz - zi, r0 = zi * M1, r1 = (zi + 1) * M1;
    for (let i = 0; i < T; i++) {
      const gx = (i + 0.5) * px / mpx, xi = Math.floor(gx), fx = gx - xi;
      const w00 = (1 - fx) * (1 - fz), w10 = fx * (1 - fz), w01 = (1 - fx) * fz, w11 = fx * fz;
      const a = r0 + xi, b = r0 + xi + 1, c = r1 + xi, d = r1 + xi + 1, k = j * T + i;
      H[k] = cH[a] * w00 + cH[b] * w10 + cH[c] * w01 + cH[d] * w11;
      CH[k] = cCH[a] * w00 + cCH[b] * w10 + cCH[c] * w01 + cCH[d] * w11;
      FO[k] = cFO[a] * w00 + cFO[b] * w10 + cFO[c] * w01 + cFO[d] * w11;
      MT[k] = cMT[a] * w00 + cMT[b] * w10 + cMT[c] * w01 + cMT[d] * w11;
      VA[k] = cVA[a] * w00 + cVA[b] * w10 + cVA[c] * w01 + cVA[d] * w11;
    }
  }
  const tex = new Uint8ClampedArray(T * T * 4);
  const FIELDS = B === 1
    ? [[96, 122, 58], [118, 134, 66], [148, 140, 88], [132, 112, 74], [84, 108, 52], [160, 150, 100]]
    : B === 2
      ? [[104, 128, 64], [126, 138, 72], [150, 144, 92], [96, 118, 58], [138, 130, 80]]
      : [[98, 124, 60], [122, 136, 68], [152, 142, 86], [120, 100, 68], [86, 110, 54], [162, 152, 98], [106, 120, 64], [138, 128, 78]];
  const HEDGE = B === 1 ? [170, 152, 114] : [62, 80, 44];
  const NR = 7 * KM, REG = W / NR;
  /** Patchwork field colour at world (x, z) with field size scale fs. */
  const field = (x, z, fs) => {
    const ri = Math.floor(x / REG), rj = Math.floor(z / REG);
    const rim = ((ri % NR) + NR) % NR, rjm = ((rj % NR) + NR) % NR;
    const ang = hash2(rim, rjm, SEED + 5) * Math.PI * 0.5;
    const lx = x - ri * REG, lz = z - rj * REG, ca = Math.cos(ang), sa = Math.sin(ang);
    const fw = (260 + hash2(rim, rjm, SEED + 6) * 160) * fs, fh = (180 + hash2(rjm, rim, SEED + 7) * 120) * fs;
    const u = (lx * ca + lz * sa) / fw, v = (-lx * sa + lz * ca) / fh;
    const cu = Math.floor(u), cv = Math.floor(v);
    if (u - cu < px / fw * 1.1 || v - cv < px / fh * 1.1) return HEDGE;
    return FIELDS[Math.floor(hash2(cu + rim * 97, cv + rjm * 131, SEED + 8) * FIELDS.length)];
  };
  for (let j = 0; j < T; j++) {
    for (let i = 0; i < T; i++) {
      const k = j * T + i, h = H[k];
      const x = x0 + (i + 0.5) * px, z = z0 + (j + 0.5) * px;
      const hr = H[j * T + Math.min(i + 1, T - 1)], hd = H[Math.min(j + 1, T - 1) * T + i];
      const slope = Math.hypot(hr - h, hd - h) / px;
      const grain = (hash2(i + cx * 4099, j + cz * 4099, SEED) - 0.5) * 14;
      let r, g, b;
      if (h < -1 || (B !== 1 && CH[k] > 0.55)) {
        const deep = clamp(-h / 40, 0, 1);
        r = lerp(70, 30, deep); g = lerp(86, 52, deep); b = lerp(78, 64, deep);
      } else if (B === 1) {
        // ---- ARID ----
        if (CH[k] > 0.55) { r = 206; g = 194; b = 162; }                         // dry riverbed
        else if (VA[k] > 0.3 && h < 230 && MT[k] < 0.45 && slope < 0.3) {       // irrigated strip
          if (FO[k] > 0.16) { r = 56; g = 82; b = 42; }                          // groves
          else { const c = field(x, z, 0.45); r = c[0]; g = c[1]; b = c[2]; }
        } else if (slope > 0.45 || MT[k] > 0.55) {
          const t = clamp((h - 300) / 600, 0, 1);
          r = lerp(156, 122, t); g = lerp(126, 102, t); b = lerp(98, 84, t);
        } else {
          const v = clamp(FO[k] * 1.5 + 0.5, 0, 1);
          r = lerp(216, 188, v); g = lerp(194, 162, v); b = lerp(152, 120, v);
        }
      } else if (B === 2) {
        // ---- HIGHLAND ----
        if (h < 4) { r = 150; g = 146; b = 130; }
        else if (h > 1650 && slope < 0.7) { r = 232; g = 236; b = 240; }
        else if (slope > 0.55 || h > 1450) { const t = clamp((h - 900) / 900, 0, 1); r = lerp(112, 150, t); g = lerp(108, 148, t); b = lerp(102, 146, t); }
        else if (FO[k] > 0.04 && h < 1350) { const v = clamp((FO[k] - 0.04) * 3, 0, 1); r = lerp(46, 30, v); g = lerp(68, 50, v); b = lerp(46, 36, v); }
        else if (h < 520 && MT[k] < 0.6 && slope < 0.3) { const c = field(x, z, 0.6); r = c[0]; g = c[1]; b = c[2]; }
        else { const t = clamp((h - 500) / 900, 0, 1); r = lerp(104, 134, t); g = lerp(124, 126, t); b = lerp(66, 92, t); }
      } else {
        // ---- TEMPERATE ----
        if (h < 5) { r = 146; g = 138; b = 104; }
        else if (slope > 0.55 || h > 640) { const t = clamp((h - 500) / 300, 0, 1); r = lerp(112, 150, t); g = lerp(106, 146, t); b = lerp(92, 138, t); }
        else if (FO[k] > 0.08 && h < 560) { const v = clamp((FO[k] - 0.08) * 3, 0, 1); r = lerp(52, 34, v); g = lerp(74, 54, v); b = lerp(40, 30, v); }
        else if (MT[k] < 0.35 && h < 300) { const c = field(x, z, 1); r = c[0]; g = c[1]; b = c[2]; }
        else { r = 92; g = 106; b = 60; }
      }
      tex[k * 4] = r + grain; tex[k * 4 + 1] = g + grain; tex[k * 4 + 2] = b + grain; tex[k * 4 + 3] = 255;
    }
  }
  const blend = (i, j, r, g, b, a) => {
    if (i < 0 || j < 0 || i >= T || j >= T) return;
    const k = (j * T + i) * 4;
    tex[k] += (r - tex[k]) * a; tex[k + 1] += (g - tex[k + 1]) * a; tex[k + 2] += (b - tex[k + 2]) * a;
  };
  const paintRect = (lcx, lcz, ang, L, Wd, r, g, b) => {
    const R = Math.hypot(L, Wd) / 2, ca = Math.cos(ang), sa = Math.sin(ang);
    const i0 = Math.floor((lcx - R) / px), i1 = Math.ceil((lcx + R) / px);
    const j0 = Math.floor((lcz - R) / px), j1 = Math.ceil((lcz + R) / px);
    for (let j = Math.max(0, j0); j <= Math.min(T - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(T - 1, i1); i++) {
      const dx = (i + 0.5) * px - lcx, dz = (j + 0.5) * px - lcz;
      const u = dx * ca + dz * sa, v = -dx * sa + dz * ca;
      if (Math.abs(u) < L / 2 && Math.abs(v) < Wd / 2) blend(i, j, r, g, b, 1);
    }
  };
  const paintLine = (pts, rad, r, g, b) => {
    for (let s = 0; s + 3 < pts.length; s += 2) {
      let ax = pts[s], az = pts[s + 1], bx = pts[s + 2], bz = pts[s + 3];
      const sx = W * Math.round(((ax + bx) / 2 - xc) / W), sz = W * Math.round(((az + bz) / 2 - zc) / W);
      ax -= sx; bx -= sx; az -= sz; bz -= sz;
      if (Math.max(ax, bx) < x0 - 60 || Math.min(ax, bx) > x0 + C + 60) continue;
      if (Math.max(az, bz) < z0 - 60 || Math.min(az, bz) > z0 + C + 60) continue;
      const n = Math.ceil(Math.hypot(bx - ax, bz - az) / (px * 0.6));
      for (let t = 0; t <= n; t++) {
        const ci = Math.floor((ax + (bx - ax) * t / n - x0) / px), cj = Math.floor((az + (bz - az) * t / n - z0) / px);
        for (let oy = -rad; oy <= rad; oy++) for (let ox = -rad; ox <= rad; ox++) blend(ci + ox, cj + oy, r, g, b, 1);
      }
    }
  };
  const TOWNC = B === 1 ? [160, 138, 104] : B === 2 ? [138, 130, 120] : [132, 124, 110];
  for (const tw of F.towns) {
    const c = near(tw.x, tw.z, tw.r * 1.2); if (!c) continue;
    const R = tw.r * 1.15, rp = Math.ceil(R / px), ci = Math.floor(c[0] / px), cj = Math.floor(c[1] / px);
    for (let oy = -rp; oy <= rp; oy++) for (let ox = -rp; ox <= rp; ox++) {
      const dist = Math.hypot(ox, oy) * px; if (dist >= R) continue;
      const i = ci + ox, j = cj + oy; if (i < 0 || j < 0 || i >= T || j >= T) continue;
      if (H[j * T + i] < 1) continue;
      const g = (hash2(i + cx * 4099, j + cz * 4099, SEED + 9) - 0.5) * 18;
      blend(i, j, TOWNC[0] + g, TOWNC[1] + g, TOWNC[2] + g, 1 - smoothstep(tw.r * 0.6, R, dist));
    }
  }
  for (const y of F.yards) {
    const c = near(y.x, y.z, y.len); if (!c) continue;
    paintRect(c[0], c[1], y.angle, y.len, y.tracks * 11 + 16, 118, 110, 96);
    const ca = Math.cos(y.angle), sa = Math.sin(y.angle);
    for (let t = 0; t < y.tracks; t++) {
      const off = (t - (y.tracks - 1) / 2) * 11, ox = -sa * off, oz = ca * off;
      paintLine([x0 + c[0] - ca * y.len / 2 + ox, z0 + c[1] - sa * y.len / 2 + oz, x0 + c[0] + ca * y.len / 2 + ox, z0 + c[1] + sa * y.len / 2 + oz], 0, 70, 64, 56);
    }
  }
  for (const f of F.factories) { const c = near(f.x, f.z, 500); if (c) paintRect(c[0], c[1], f.angle, 470, 330, 146, 142, 134); }
  const YARD = B === 1 ? [190, 170, 132] : B === 2 ? [140, 132, 116] : [150, 138, 112];
  for (const cp of F.compounds) { const c = near(cp.x, cp.z, cp.size); if (c) paintRect(c[0], c[1], cp.angle, cp.size, cp.size, YARD[0], YARD[1], YARD[2]); }
  const TRACK = B === 1 ? [176, 156, 120] : [160, 146, 112];
  for (const tk of F.tracks) paintLine(tk.pts, 0, TRACK[0], TRACK[1], TRACK[2]);
  const ROAD = B === 1 ? [70, 66, 60] : [198, 186, 156];   // desert roads are dark tarmac
  for (const rd of F.roads) paintLine(rd.pts, 0, ROAD[0], ROAD[1], ROAD[2]);
  for (const rl of F.rails) paintLine(rl.pts, 0, 40, 36, 32);

  // ---------- 3. Trees ----------
  const rngC = mulberry32((SEED * 73856093) ^ (cx * 19349663) ^ (cz * 83492791));
  const clear = F.clear.map(c2 => { const c = near(c2.x, c2.z, c2.r); return c ? [c[0], c[1], c2.r * c2.r] : null; }).filter(Boolean);
  const inClear = (lx, lz) => clear.some(c => (c[0] - lx) ** 2 + (c[1] - lz) ** 2 < c[2]);
  const trees = [];
  const nTrees = B === 1 ? Math.floor(K.TREES * 0.6) : K.TREES;
  let placed = 0, tries = 0;
  while (placed < nTrees && tries++ < nTrees * 30) {
    const lx = rngC() * C, lz = rngC() * C;
    samp(x0 + lx, z0 + lz);
    let ok;
    if (B === 1) ok = o.valley > 0.3 && o.forest > 0.1 && o.h > 3 && o.h < 230 && o.channel < 0.4;
    else if (B === 2) ok = o.forest > 0.04 + rngC() * 0.12 && o.h > 6 && o.h < 1350 && o.valley < 0.75;
    else ok = o.forest > 0.1 + rngC() * 0.15 && o.h > 6 && o.h < 560 && o.valley < 0.7;
    if (!ok || inClear(lx, lz)) continue;
    const y = ground(lx, lz) - 1, rot = rngC() * Math.PI * 2;
    const conifer = B === 2 ? rngC() < 0.85 : B === 1 ? false : rngC() < 0.5 + o.mtn * 0.4;
    if (conifer) {
      const w = 4 + rngC() * 2.5;
      trees.push(lx, y, lz, w, 16 + rngC() * 12, rot, 0.10 + rngC() * 0.05, 0.20 + rngC() * 0.08, 0.10 + rngC() * 0.04, 0);
    } else {
      const w = B === 1 ? 4 + rngC() * 2.5 : 6 + rngC() * 5;
      trees.push(lx, y, lz, w, w * (0.9 + rngC() * 0.4), rot, 0.13 + rngC() * 0.08, 0.24 + rngC() * 0.10, 0.09 + rngC() * 0.05, 1);
    }
    placed++;
  }

  // ---------- 4. Buildings & structures ----------
  // Record: [lx, bottomY, lz, rotY, length, depth, height, roofHeight, wallHex, roofHex]
  const Bl = [];
  const WALLS = B === 1 ? [0xc9ad84, 0xb89a72, 0xd2bc96, 0xa88a66, 0xbfa47c]
    : B === 2 ? [0xa8a29a, 0x9a948c, 0xb9b2a6, 0x8c8680, 0xc4b8a2] : [0xd8d0bc, 0xc9b79a, 0xb08a6a, 0xe0dccf, 0x9c7b5e, 0xcfc3a8];
  const ROOFS = B === 2 ? [0x4a4a50, 0x5a4038, 0x3e3e44, 0x6a5a4a] : [0x8a3d2b, 0x6e3324, 0x5a5550, 0x7a4a30, 0x9a4a32];
  const FLAT = B === 1;   // arid buildings have flat roofs
  const addB = (lx, lz, y, rot, w, d, h, rh, wall, roof) => {
    if (lx < 0 || lx >= C || lz < 0 || lz >= C) return;
    if (y === null) { const gy = ground(lx, lz); if (gy < 1.5) return; y = gy - 1.5; h += 1.5; }
    Bl.push(lx, y, lz, rot, w, d, h, rh, wall, roof);
  };
  for (const t of F.towns) {
    const c = near(t.x, t.z, t.r + 80); if (!c) continue;
    const rr = mulberry32(SEED * 131 + t.id * 7919 + 1);
    const ca = Math.cos(t.angle), sa = Math.sin(t.angle);
    const count = Math.floor(t.r * (t.major ? 0.24 : 0.2) * (FLAT ? 1.4 : 1));
    for (let i = 0; i < count; i++) {
      const a = rr() * Math.PI * 2, rad = Math.sqrt(rr()) * t.r;
      let u = Math.cos(a) * rad, v = Math.sin(a) * rad;
      if (rr() < 0.5) u = Math.round(u / 55) * 55 + (rr() < 0.5 ? -11 : 11);
      else v = Math.round(v / 55) * 55 + (rr() < 0.5 ? -11 : 11);
      const big = t.major && rad < t.r * 0.45;
      const w = 9 + rr() * 9 + (big ? 8 : 0), d = 7 + rr() * 4 + (big ? 4 : 0);
      const h = FLAT ? 3 + rr() * 3 + (big ? 3 : 0) : 5 + rr() * 5 + (big ? 6 : 0);
      const rot = -t.angle + (rr() < 0.5 ? 0 : Math.PI / 2);
      const wall = WALLS[Math.floor(rr() * WALLS.length)], roof = ROOFS[Math.floor(rr() * ROOFS.length)];
      const rh = 3 + rr() * 2.5;
      if (u * u + v * v < 45 * 45) continue;
      addB(c[0] + u * ca - v * sa, c[1] + u * sa + v * ca, null, rot, w, d, h, FLAT ? 0 : rh, wall, roof);
    }
    // Town landmark: a church (temperate/highland) or a tower and market hall (arid).
    const sc = t.major ? 1.4 : 1;
    if (FLAT) {
      addB(c[0], c[1], null, -t.angle, 22 * sc, 22 * sc, 8, 0, 0xd8c8a6, 0);
      addB(c[0] + ca * 20 * sc, c[1] + sa * 20 * sc, null, -t.angle, 5, 5, 26 * sc, 0, 0xe2d6bc, 0);
    } else {
      addB(c[0], c[1], null, -t.angle, 26 * sc, 12 * sc, 11 * sc, 7 * sc, B === 2 ? 0xc8c0b0 : 0xd6cfbf, 0x5a5550);
      addB(c[0] + ca * 16 * sc, c[1] + sa * 16 * sc, null, -t.angle, 6.5, 6.5, 30 * sc, 15, 0xd6cfbf, 0x3e4a48);
      if (t.major) addB(c[0] - ca * 16 * sc, c[1] - sa * 16 * sc, null, -t.angle, 6.5, 6.5, 30 * sc, 15, 0xd6cfbf, 0x3e4a48);
    }
  }
  // Walled compounds: perimeter wall with a gate, 2–4 buildings inside.
  for (const cp of F.compounds) {
    const c = near(cp.x, cp.z, cp.size); if (!c) continue;
    const rr = mulberry32(SEED * 389 + cp.id * 53 + 7);
    const ca = Math.cos(cp.angle), sa = Math.sin(cp.angle), S2 = cp.size / 2, rot = -cp.angle;
    const at = (u, v) => [c[0] + u * ca - v * sa, c[1] + u * sa + v * ca];
    const wallH = FLAT ? 3.4 : 2.4, wallC = FLAT ? 0xb59a74 : B === 2 ? 0x8f8a80 : 0x9a8f7c;
    for (const v of [-S2, S2]) { const p = at(0, v); addB(p[0], p[1], null, rot, cp.size, 0.8, wallH, 0, wallC, 0); }
    { const p = at(-S2, 0); addB(p[0], p[1], null, rot + Math.PI / 2, cp.size, 0.8, wallH, 0, wallC, 0); }
    const half = (cp.size - 8) / 2;
    for (const s of [-1, 1]) { const p = at(S2, s * (4 + half / 2)); addB(p[0], p[1], null, rot + Math.PI / 2, half, 0.8, wallH, 0, wallC, 0); }
    const nb = 2 + Math.floor(rr() * 3);
    for (let i = 0; i < nb; i++) {
      const w = 9 + rr() * 8, d = 7 + rr() * 4;
      // Buildings sit along the walls, leaving the middle of the yard open for vehicles.
      const side = Math.floor(rr() * 3);
      const u = side === 0 ? -S2 + d / 2 + 2 : (rr() - 0.5) * (cp.size - w - 8);
      const v = side === 0 ? (rr() - 0.5) * (cp.size - w - 8) : (side === 1 ? -1 : 1) * (S2 - d / 2 - 2);
      const p = at(u, v), r2 = side === 0 ? rot + Math.PI / 2 : rot;
      const h = 3 + rr() * 3, rh = 2.5 + rr() * 1.5;
      addB(p[0], p[1], null, r2, w, d, h, FLAT ? 0 : rh, WALLS[Math.floor(rr() * WALLS.length)], ROOFS[Math.floor(rr() * ROOFS.length)]);
    }
  }
  for (const br of F.bridges) {
    const c = near(br.x, br.z, br.len); if (!c) continue;
    const rot = -Math.atan2(br.dirZ, br.dirX), pX = -br.dirZ, pZ = br.dirX, wdt = br.rail ? 7 : 9;
    addB(c[0], c[1], br.deckY - 2.2, rot, br.len, wdt, 2.2, 0, br.rail ? 0x3b3835 : 0x8a847a, 0);
    if (br.rail) for (const s of [-1, 1]) addB(c[0] + pX * s * wdt / 2, c[1] + pZ * s * wdt / 2, br.deckY, rot, br.len * 0.94, 0.8, 5.5, 0, 0x4a3b30, 0);
    const nP = Math.max(2, Math.round(br.len / 45));
    for (let i = 1; i < nP; i++) { const s = -br.len / 2 + i * br.len / nP; addB(c[0] + br.dirX * s, c[1] + br.dirZ * s, -14, rot, 4, wdt * 0.8, br.deckY - 2.2 + 14, 0, 0x6d6a64, 0); }
  }
  for (const y of F.yards) {
    const c = near(y.x, y.z, y.len); if (!c) continue;
    const rr = mulberry32(SEED * 977 + y.id * 131);
    const dX = Math.cos(y.angle), dZ = Math.sin(y.angle), pX = -dZ, pZ = dX, rot = -y.angle;
    const CARS = [0x5a3a28, 0x4a4844, 0x6b4a30, 0x2e2e2e, 0x5d4a3a];
    for (let t = 0; t < y.tracks; t++) {
      const off = (t - (y.tracks - 1) / 2) * 11;
      let s = -y.len / 2 + 20 + rr() * 60;
      while (s < y.len / 2 - 30) {
        const run = 3 + Math.floor(rr() * 14), col = CARS[Math.floor(rr() * CARS.length)];
        for (let k = 0; k < run && s < y.len / 2 - 20; k++, s += 13) {
          const lx = c[0] + dX * s + pX * off, lz = c[1] + dZ * s + pZ * off;
          addB(lx, lz, ground(lx, lz) + 0.4, rot, 12, 3, 3.6, 0, col, 0);
        }
        s += 30 + rr() * 110;
      }
    }
    const so = (y.tracks * 11) / 2 + 26;
    addB(c[0] + pX * so, c[1] + pZ * so, null, rot, 70, 15, 9, 5, 0xb59c7c, 0x5a4a42);
  }
  for (const f of F.factories) {
    const c = near(f.x, f.z, 500); if (!c) continue;
    const rr = mulberry32(SEED * 577 + f.id * 97);
    const dX = Math.cos(f.angle), dZ = Math.sin(f.angle), pX = -dZ, pZ = dX, rot = -f.angle;
    const n = 3 + Math.floor(rr() * 3);
    for (let i = 0; i < n; i++) { const s = (i - (n - 1) / 2) * 50; addB(c[0] + pX * s + dX * 30, c[1] + pZ * s + dZ * 30, null, rot, 230 - rr() * 60, 38, 12, 3.5, 0x8a8174, 0x45474a); }
    for (let k = 0; k < 3; k++) { const lx = c[0] - dX * 115 + pX * (k - 1) * 40, lz = c[1] - dZ * 115 + pZ * (k - 1) * 40; addB(lx, lz, null, rot, 6, 6, 46 + rr() * 10, 0, 0x6a3a2a, 0); }
  }
  // Farmsteads.
  let farms = 0; tries = 0;
  while (farms < K.FARMS && tries++ < K.FARMS * 25) {
    const lx = rngC() * C, lz = rngC() * C;
    samp(x0 + lx, z0 + lz);
    let ok;
    if (B === 1) ok = o.valley > 0.3 && o.h > 6 && o.h < 230 && o.channel < 0.4;
    else if (B === 2) ok = o.h > 8 && o.h < 1000 && o.forest < 0.04 && o.channel < 0.4;
    else ok = o.h > 8 && o.h < 280 && o.mtn < 0.3 && o.forest < 0.08 && o.valley < 0.5;
    if (!ok || inClear(lx, lz)) continue;
    const rot = rngC() * Math.PI;
    addB(lx, lz, null, rot, 11, 8, FLAT ? 4 : 6, FLAT ? 0 : 4, WALLS[Math.floor(rngC() * WALLS.length)], ROOFS[Math.floor(rngC() * ROOFS.length)]);
    if (rngC() < 0.7) addB(lx + Math.cos(rot) * 22, lz - Math.sin(rot) * 22, null, rot + Math.PI / 2, 20, 11, FLAT ? 4 : 7, FLAT ? 0 : 5, FLAT ? 0xb89a72 : 0x7a5a40, 0x55504a);
    farms++;
  }

  const texU8 = new Uint8Array(tex.buffer);
  const treesF = new Float32Array(trees), bF = new Float32Array(Bl);
  return {
    cx, cz, heights, pos, nor, uv, index, tex: texU8, trees: treesF, buildings: bF,
    transfer: [heights.buffer, pos.buffer, nor.buffer, uv.buffer, index.buffer, texU8.buffer, treesF.buffer, bF.buffer],
  };
}

/** Sample terrain rows for the map (runs in a worker). */
function genMapStrip(job, K) {
  const o = { h: 0, channel: 0, valley: 0, mtn: 0, forest: 0 };
  const n = (job.j1 - job.j0) * job.M;
  const h = new Float32Array(n), ch = new Float32Array(n), fo = new Float32Array(n), va = new Float32Array(n);
  const step = job.size / job.M;
  for (let j = job.j0; j < job.j1; j++) {
    for (let i = 0; i < job.M; i++) {
      sampleTerrain(job.x0 + (i + 0.5) * step, job.z0 + (j + 0.5) * step, o, K.SEED, K.WORLD, K.KMUL, K.BIOME);
      const k = (j - job.j0) * job.M + i;
      h[k] = o.h; ch[k] = o.channel; fo[k] = o.forest; va[k] = o.valley;
    }
  }
  return { j0: job.j0, j1: job.j1, h, ch, fo, va, transfer: [h.buffer, ch.buffer, fo.buffer, va.buffer] };
}

/* ==========================================================================
   C2 — WORKER POOL
   --------------------------------------------------------------------------
   Builds worker source text from the C1 functions, so chunk and chart
   generation run in parallel off the main thread. If workers cannot start
   (unusual browsers / policies), jobs run on the main thread instead.
   Jobs carry a priority (lower = sooner) that callers may lower later.
   ========================================================================== */
const Pool = (() => {
  const SHARED = [mulberry32, hash2, clamp, lerp, smoothstep, wd, vnoise, fbm, sampleTerrain, genChunk, genMapStrip];
  const src = SHARED.map(f => f.toString()).join('\n\n') + `
let K = null, F = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'setup') { K = m.K; F = m.F; return; }
  try {
    const res = m.type === 'chunk' ? genChunk(m, K, F) : genMapStrip(m, K);
    self.postMessage({ id: m.id, ok: true, res }, res.transfer);
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, err: String((err && err.stack) || err) });
  }
};`;
  const workers = [];
  const queue = [];
  let K = null, F = null, nextId = 1, syncScheduled = false;

  try {
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const n = clamp((navigator.hardwareConcurrency || 4) - 1, 1, 6);
    for (let i = 0; i < n; i++) {
      const w = new Worker(url);
      w.busy = null;
      w.onmessage = (ev) => {
        const e = w.busy; w.busy = null;
        const m = ev.data;
        if (e) { if (m.ok) e.resolve(m.res); else { console.error(m.err); e.reject(new Error(m.err)); } }
        pump();
      };
      w.onerror = (ev) => {
        // A worker that fails is retired; its job reruns on the main thread.
        if (ev.preventDefault) ev.preventDefault();
        console.info('Worker unavailable, continuing on the main thread.');
        const e = w.busy; w.busy = null;
        workers.splice(workers.indexOf(w), 1); w.terminate();
        if (e) runSync(e);
        pump();
      };
      workers.push(w);
    }
  } catch (e) {
    // Some embedded previews block worker threads; the main-thread fallback below works the same, just slower.
    console.info('Background workers not available here; generating terrain on the main thread.');
  }

  function setup(k, f) { K = k; F = f; workers.forEach(w => w.postMessage({ type: 'setup', K: k, F: f })); }

  function run(job, priority = 0) {
    job.id = nextId++;
    const entry = { job, priority };
    entry.promise = new Promise((res, rej) => { entry.resolve = res; entry.reject = rej; });
    queue.push(entry);
    pump();
    return entry;
  }
  function takeNext() {
    let bi = -1;
    for (let i = 0; i < queue.length; i++) if (bi < 0 || queue[i].priority < queue[bi].priority) bi = i;
    return bi < 0 ? null : queue.splice(bi, 1)[0];
  }
  function runSync(e) {
    try { e.resolve(e.job.type === 'chunk' ? genChunk(e.job, K, F) : genMapStrip(e.job, K)); }
    catch (err) { e.reject(err); }
  }
  function syncStep() {
    syncScheduled = false;
    const e = takeNext();
    if (e) runSync(e);
    if (queue.length && !workers.length) { syncScheduled = true; setTimeout(syncStep, 0); }
  }
  function pump() {
    if (!workers.length) {
      if (queue.length && !syncScheduled) { syncScheduled = true; setTimeout(syncStep, 0); }
      return;
    }
    for (const w of workers) {
      if (w.busy || !queue.length) continue;
      const e = takeNext();
      w.busy = e;
      w.postMessage(e.job);
    }
  }
  /** Drop every job that has not started (used when switching region). */
  function clearQueue() { queue.length = 0; }
  return {
    setup, run, clearQueue,
    pending: () => queue.length + workers.filter(w => w.busy).length,
    get size() { return workers.length; },
  };
})();

/* ==========================================================================
   C3 — WORLD FEATURES
   --------------------------------------------------------------------------
   Each region type is its own fictional world (its own seed). Features are
   computed on the main thread and shared with the workers:
     towns (named), roads, rail (temperate only), bridges, yards, factories,
     walled compounds with dirt tracks to the road network, and a road graph
     used to route vehicles.
   ========================================================================== */
let BIOME = 0;                 // current region type
let WSEED = SEED;              // seed of the current region's world
const setRegion = (b) => { BIOME = b; WSEED = SEED * 3 + b * 1013 + 7; };
setRegion(0);
const makeWK = () => ({
  SEED: WSEED, WORLD: CFG.WORLD, CHUNK: CFG.CHUNK, SEG: CFG.SEG, TEX: CFG.TEX, KMUL: CFG.KMUL, BIOME,
  TREES: CFG.TREES_PER_CHUNK, FARMS: CFG.FARMS_PER_CHUNK,
});

const terr = { h: 0, channel: 0, valley: 0, mtn: 0, forest: 0 };
const sampleT = (x, z) => sampleTerrain(x, z, terr, WSEED, CFG.WORLD, CFG.KMUL, BIOME);
const wrapW = (v) => ((v % CFG.WORLD) + CFG.WORLD) % CFG.WORLD;
const wdW = (d) => wd(d, CFG.WORLD);
const distW = (a, b) => Math.hypot(wdW(b.x - a.x), wdW(b.z - a.z));
const bearingDeg = (dx, dz) => ((Math.atan2(dx, -dz) / D2R) + 360) % 360;
const angDiff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
const COMPASS8 = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compassWord = (b) => COMPASS8[Math.round(b / 45) % 8];
const fmtHdg = (d) => { let r = Math.round(((d % 360) + 360) % 360); if (r === 0) r = 360; return String(r).padStart(3, '0'); };
const fmtKm = (m) => (m / 1000).toFixed(m < 10000 ? 1 : 0);
const fmtClock = (s) => {
  s = ((Math.floor(s) % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const fmtHM = (s) => fmtClock(s).slice(0, 5);
const fmtMS = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const polyLen = (p) => { let L = 0; for (let i = 0; i + 3 < p.length; i += 2) L += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); return L; };

/** Fictional place names, styled per region. */
function makeNameGen(rng, biome) {
  const SETS = [
    { pre: ['Alt', 'Bern', 'Brand', 'Dorn', 'Eich', 'Fels', 'Grun', 'Hoch', 'Kessel', 'Lauf', 'Linden', 'Mark', 'Neu', 'Ober',
        'Rot', 'Schon', 'Stein', 'Unter', 'Wald', 'Weis', 'Werd', 'Zell', 'Ham', 'Kirch', 'Muhl', 'Ross', 'Sand', 'Tann', 'Buch',
        'Ehren', 'Frei', 'Hagen', 'Hild', 'Kron', 'Lich', 'Mies', 'Nord', 'Oster', 'Ried', 'Sieg', 'Wester', 'Wolf', 'Adel'],
      suf: ['dorf', 'heim', 'berg', 'burg', 'hausen', 'feld', 'stadt', 'bach', 'au', 'ingen', 'thal', 'rode', 'furt', 'bruck', 'hof', 'born', 'weiler'] },
    { pre: ['Qal', 'Zar', 'Bahr', 'Kesh', 'Marr', 'Tal', 'Surr', 'Hazz', 'Dun', 'Rast', 'Ghel', 'Sarn', 'Nahr', 'Belq', 'Karn', 'Faz',
        'Jor', 'Mird', 'Tash', 'Wadd', 'Ozr', 'Yel', 'Imr', 'Akh', 'Ser', 'Hun', 'Dar', 'Ves', 'Lur', 'Gaz'],
      suf: ['ara', 'esh', 'unn', 'iqar', 'aq', 'ima', 'ush', 'ond', 'ul', 'iyo', 'ez', 'oth', 'ane', 'ivar', 'essa'] },
    { pre: ['Var', 'Dren', 'Kost', 'Bor', 'Vel', 'Strem', 'Gor', 'Lun', 'Tor', 'Mesh', 'Ruv', 'Ozel', 'Pral', 'Sken', 'Vod', 'Krin',
        'Zal', 'Hrad', 'Bel', 'Dub', 'Liv', 'Mor', 'Ost', 'Pol', 'Sel', 'Trav', 'Vys', 'Zor'],
      suf: ['ovo', 'ica', 'ar', 'en', 'ik', 'ja', 'ec', 'ok', 'ina', 'ograd', 'ane', 'ovac', 'iste', 'eni'] },
  ];
  const LAKE = ['Hecht', 'Silber', 'Schwan', 'Kranich', 'Schilf', 'Moor', 'Tief', 'Rohr', 'Eulen', 'Birken', 'Mond', 'Wenden',
    'Krebs', 'Reiher', 'Spiegel', 'Erlen', 'Otter', 'Weiden', 'Blau', 'Fuchs', 'Hirsch', 'Linden', 'Kloster', 'Stern'];
  const set = SETS[biome];
  const used = new Set();
  const pick = (a) => a[Math.floor(rng() * a.length)];
  const uniq = (f) => {
    for (let i = 0; i < 80; i++) { const n = f(); if (!used.has(n)) { used.add(n); return n; } }
    const n = f() + ' ' + used.size; used.add(n); return n;
  };
  return {
    town: () => uniq(() => pick(set.pre) + pick(set.suf)),
    /** Lake names come from the lake's position, so a lake keeps its name on every map. */
    lake: (x, z) => {
      const i = Math.round(wrapW(x) / 2500), j = Math.round(wrapW(z) / 2500);
      const h1 = hash2(i, j, WSEED + 71), h2 = hash2(j, i, WSEED + 73);
      if (biome === 0) return (h2 < 0.25 ? (h2 < 0.125 ? 'Grosser ' : 'Kleiner ') : '') + LAKE[Math.floor(h1 * LAKE.length)] + 'see';
      const s2 = SETS[biome], nm = s2.pre[Math.floor(h1 * s2.pre.length)] + s2.suf[Math.floor(h2 * s2.suf.length)];
      return biome === 1 ? `${nm} Reservoir` : `Lake ${nm}`;
    },
    region: () => {
      const n = pick(set.pre) + pick(set.suf);
      return biome === 1 ? `${n} Basin` : biome === 2 ? `${n} Highlands` : `${n} Lowlands`;
    },
  };
}

function curvedLine(ax, az, bx, bz, bend, wiggle, n) {
  const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz), pX = -dz / L, pZ = dx / L;
  const cX = (ax + bx) / 2 + pX * bend * L, cZ = (az + bz) / 2 + pZ * bend * L;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, it = 1 - t, w = Math.sin(t * Math.PI * 3) * Math.sin(t * Math.PI) * wiggle * L;
    pts.push(it * it * ax + 2 * it * t * cX + t * t * bx + pX * w, it * it * az + 2 * it * t * cZ + t * t * bz + pZ * w);
  }
  return pts;
}

/** Stretches of a polyline that are over water. */
function waterRuns(pts, step = 15) {
  const runs = [];
  let cur = null, lastLandH = 0, s = 0;
  for (let k = 0; k + 3 < pts.length; k += 2) {
    const ax = pts[k], az = pts[k + 1], bx = pts[k + 2], bz = pts[k + 3];
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / step));
    for (let i = 0; i < n; i++) {
      const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      sampleT(x, z);
      const wet = terr.h < 0.5;
      if (wet && !cur) cur = { s0: s, x0: x, z0: z, hA: lastLandH };
      if (!wet && cur) { Object.assign(cur, { s1: s, x1: x, z1: z, hB: terr.h, len: s - cur.s0 }); runs.push(cur); cur = null; }
      if (!wet) lastLandH = terr.h;
      s += L / n;
    }
  }
  if (cur) { Object.assign(cur, { s1: s, x1: pts[pts.length - 2], z1: pts[pts.length - 1], hB: 0, len: s - cur.s0 }); runs.push(cur); }
  return runs;
}

function buildFeatures() {
  const W = CFG.WORLD, rng = mulberry32(WSEED * 7919 + 13);
  const names = makeNameGen(mulberry32(WSEED * 17 + 3), BIOME);
  const towns = [];
  const P = [
    { majH: 220, majM: 0.2, minH: 300, minM: 0.35, slope: 16 },
    { majH: 400, majM: 0.35, minH: 450, minM: 0.45, slope: 16 },
    { majH: 1000, majM: 1.01, minH: 1150, minM: 1.01, slope: 30 },
  ][BIOME];
  const siteOK = (x, z, hMax, mtnMax, slopeMax = P.slope) => {
    sampleT(x, z);
    if (terr.h < 10 || terr.h > hMax || terr.mtn > mtnMax || terr.channel > 0.3) return false;
    if (BIOME === 1 && terr.valley < 0.25 && rng() > 0.2) return false;   // arid settlements cling to the wadis
    if (BIOME !== 1 && terr.valley > 0.6) return false;
    const h0 = terr.h;
    for (const [ox, oz] of [[200, 0], [-200, 0], [0, 200], [0, -200]]) if (Math.abs(sampleT(x + ox, z + oz).h - h0) > slopeMax) return false;
    return true;
  };

  let tries = 0;
  while (towns.length < CFG.MAJOR_TOWNS && tries++ < 40000) {
    const x = rng() * W, z = rng() * W;
    if (!siteOK(x, z, P.majH, P.majM)) continue;
    if (towns.some(t => distW(t, { x, z }) < 13000)) continue;
    towns.push({ id: towns.length, x, z, r: 600 + rng() * 300, angle: rng() * Math.PI, major: true, name: names.town() });
  }
  tries = 0;
  while (towns.length < CFG.MAJOR_TOWNS + CFG.MINOR_TOWNS && tries++ < 80000) {
    const x = rng() * W, z = rng() * W;
    if (!siteOK(x, z, P.minH, P.minM)) continue;
    if (towns.some(t => distW(t, { x, z }) < (t.major ? t.r + 3200 : 3600))) continue;
    towns.push({ id: towns.length, x, z, r: 170 + rng() * 260, angle: rng() * Math.PI, major: false, name: names.town() });
  }
  const majors = towns.filter(t => t.major);
  const lineBetween = (a, b, bend, wiggle, n) => curvedLine(a.x, a.z, a.x + wdW(b.x - a.x), a.z + wdW(b.z - a.z), bend, wiggle, n);
  const routeAround = (a, b, d, maxRun, wiggle, step) => {
    for (const bend of [0, 0.12, -0.12, 0.24, -0.24, 0.34, -0.34]) {
      const pts = lineBetween(a, b, bend + (rng() - 0.5) * 0.04, wiggle, Math.ceil(d / step));
      if (!waterRuns(pts, 25).some(r => r.len > maxRun)) return pts;
    }
    return null;
  };

  // ---- Railways (temperate only) ----
  const rails = [];
  if (BIOME === 0) {
    const cand = [];
    majors.forEach(a => {
      majors.map(b => ({ b, d: distW(a, b) })).filter(o => o.b !== a && o.d < 40000).sort((p, q) => p.d - q.d).slice(0, 6)
        .forEach(o => { if (a.id < o.b.id) cand.push({ a, b: o.b, d: o.d }); });
    });
    cand.sort((p, q) => p.d - q.d);
    const parent = new Map(majors.map(t => [t.id, t.id]));
    const find = (i) => (parent.get(i) === i ? i : (parent.set(i, find(parent.get(i))), parent.get(i)));
    const extras = [];
    for (const e of cand) {
      const pts = routeAround(e.a, e.b, e.d, 450, 0.004, 500);
      if (!pts) continue;
      const ra = find(e.a.id), rb = find(e.b.id), rail = { a: e.a.id, b: e.b.id, pts, name: `${e.a.name}–${e.b.name}` };
      if (ra !== rb) { parent.set(ra, rb); rails.push(rail); } else extras.push(rail);
    }
    extras.forEach(r => { if (rng() < 0.3) rails.push(r); });
  }

  // ---- Roads ----
  const roads = [], seen = new Set();
  towns.forEach(a => {
    const nn = towns.map(b => ({ b, d: distW(a, b) })).filter(o => o.b !== a && o.d < (a.major ? 15000 : 11000))
      .sort((p, q) => p.d - q.d).slice(0, a.major ? 4 : 2);
    nn.forEach(o => {
      const key = Math.min(a.id, o.b.id) + ':' + Math.max(a.id, o.b.id);
      if (seen.has(key)) return; seen.add(key);
      const pts = routeAround(a, o.b, o.d, 300, 0.015, 250);
      if (pts) roads.push({ a: a.id, b: o.b.id, pts });
    });
  });
  roads.forEach(r => { r.cum = [0]; for (let i = 2; i < r.pts.length; i += 2) r.cum.push(r.cum[r.cum.length - 1] + Math.hypot(r.pts[i] - r.pts[i - 2], r.pts[i + 1] - r.pts[i - 1])); r.len = r.cum[r.cum.length - 1]; });
  const adj = towns.map(() => []);
  roads.forEach((r, i) => { adj[r.a].push({ r: i, to: r.b, len: r.len }); adj[r.b].push({ r: i, to: r.a, len: r.len }); });

  // ---- Bridges ----
  const bridges = [];
  const addBridges = (line, rail) => {
    waterRuns(line.pts, 12).forEach(r => {
      if (r.len < 15) return;
      const dx = r.x1 - r.x0, dz = r.z1 - r.z0, L = Math.hypot(dx, dz) || 1;
      bridges.push({ id: bridges.length, x: wrapW((r.x0 + r.x1) / 2), z: wrapW((r.z0 + r.z1) / 2), dirX: dx / L, dirZ: dz / L,
        len: r.len + 36, deckY: Math.max(r.hA, r.hB, 2) + 4, rail });
    });
  };
  rails.forEach(l => addBridges(l, true));
  roads.forEach(l => addBridges(l, false));

  // ---- Rail yards and factories (temperate only) ----
  const yards = [], factories = [];
  if (BIOME === 0) {
    majors.forEach(t => {
      const rl = rails.find(r => r.a === t.id || r.b === t.id);
      if (!rl) return;
      const p = rl.pts, atStart = rl.a === t.id;
      const ax = atStart ? p[0] : p[p.length - 2], az = atStart ? p[1] : p[p.length - 1];
      const bx = atStart ? p[6] : p[p.length - 8], bz = atStart ? p[7] : p[p.length - 7];
      const L = Math.hypot(bx - ax, bz - az), dX = (bx - ax) / L, dZ = (bz - az) / L, angle = Math.atan2(dZ, dX);
      const yd = t.r * 0.8 + 560, yx = wrapW(t.x + dX * yd), yz = wrapW(t.z + dZ * yd);
      if (sampleT(yx, yz).h > 3 && sampleT(yx + dX * 500, yz + dZ * 500).h > 3 && sampleT(yx - dX * 500, yz - dZ * 500).h > 3)
        yards.push({ id: yards.length, x: yx, z: yz, angle, len: 1100, tracks: 7 + Math.floor(rng() * 4), town: t.id });
      if (rng() < 0.6) {
        const side = rng() < 0.5 ? 1 : -1, pd = t.r + 450;
        const fx = wrapW(t.x - dZ * pd * side + dX * 250), fz = wrapW(t.z + dX * pd * side + dZ * 250);
        if (siteOK(fx, fz, 300, 0.4) && !yards.some(y => distW(y, { x: fx, z: fz }) < 1000)) factories.push({ id: factories.length, x: fx, z: fz, angle, town: t.id });
      }
    });
  }

  // ---- Walled compounds around the towns, each linked to a road by a dirt track ----
  const compounds = [], tracks = [];
  tries = 0;
  while (compounds.length < CFG.COMPOUNDS && tries++ < 60000) {
    const t = towns[Math.floor(rng() * towns.length)];
    const a = rng() * Math.PI * 2, d = t.r + 300 + rng() * 3200;
    const x = wrapW(t.x + Math.cos(a) * d), z = wrapW(t.z + Math.sin(a) * d);
    if (!siteOK(x, z, P.minH, P.minM, 12)) continue;
    if (towns.some(o => distW(o, { x, z }) < o.r + 160)) continue;
    if (compounds.some(c => distW(c, { x, z }) < 300)) continue;
    if (yards.some(y => distW(y, { x, z }) < 900) || factories.some(f => distW(f, { x, z }) < 600)) continue;
    compounds.push({ id: compounds.length, x, z, angle: rng() * Math.PI, size: (BIOME === 1 ? 56 : 46) + rng() * 28, town: t.id, road: -1, rk: 0 });
  }
  compounds.forEach(cp => {
    let best = Infinity, br = -1, bk = 0, bx = 0, bz = 0;
    roads.forEach((r, ri) => {
      for (let k = 0; k < r.pts.length; k += 2) {
        const dx = wdW(r.pts[k] - cp.x), dz = wdW(r.pts[k + 1] - cp.z), dd = dx * dx + dz * dz;
        if (dd < best) { best = dd; br = ri; bk = k / 2; bx = cp.x + dx; bz = cp.z + dz; }
      }
    });
    if (br < 0 || best > 4500 * 4500) return;
    cp.road = br; cp.rk = bk;
    // Leave through the gate (the compound's +u side), then curve to the road.
    const gx = cp.x + Math.cos(cp.angle) * (cp.size / 2 + 4), gz = cp.z + Math.sin(cp.angle) * (cp.size / 2 + 4);
    cp.trackPts = [cp.x, cp.z, ...curvedLine(gx, gz, bx, bz, (rng() - 0.5) * 0.2, 0.01, Math.max(2, Math.ceil(Math.sqrt(best) / 120)))];
    tracks.push({ pts: cp.trackPts });
  });

  const clear = [
    ...towns.map(t => ({ x: t.x, z: t.z, r: t.r * 1.15 })),
    ...yards.map(y => ({ x: y.x, z: y.z, r: 700 })),
    ...factories.map(f => ({ x: f.x, z: f.z, r: 450 })),
    ...bridges.map(b => ({ x: b.x, z: b.z, r: b.len / 2 + 30 })),
    ...compounds.map(c => ({ x: c.x, z: c.z, r: c.size * 0.9 + 10 })),
  ];
  return { towns, rails, roads, adj, bridges, yards, factories, compounds, tracks, clear, names, region: names.region() };
}

function workerFeatures(F) {
  return {
    towns: F.towns.map(({ id, x, z, r, angle, major }) => ({ id, x, z, r, angle, major })),
    rails: F.rails.map(r => ({ pts: r.pts })), roads: F.roads.map(r => ({ pts: r.pts })),
    bridges: F.bridges, yards: F.yards, factories: F.factories,
    compounds: F.compounds.map(({ id, x, z, angle, size }) => ({ id, x, z, angle, size })),
    tracks: F.tracks, clear: F.clear,
  };
}

/* ---------- Vehicle routing over the road network ---------- */
function appendPath(out, pts) {
  if (!pts || pts.length < 2) return out;
  if (!out.length) { for (const v of pts) out.push(v); return out; }
  const lx = out[out.length - 2], lz = out[out.length - 1];
  const sx = CFG.WORLD * Math.round((lx - pts[0]) / CFG.WORLD), sz = CFG.WORLD * Math.round((lz - pts[1]) / CFG.WORLD);
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i] + sx, z = pts[i + 1] + sz;
    if (i === 0 && Math.hypot(x - lx, z - lz) < 1) continue;
    out.push(x, z);
  }
  return out;
}
const reversePts = (p) => { const o = []; for (let i = p.length - 2; i >= 0; i -= 2) o.push(p[i], p[i + 1]); return o; };
function roadSub(F, r, i0, i1) {
  const p = F.roads[r].pts, out = [];
  if (i0 <= i1) for (let i = i0; i <= i1; i++) out.push(p[i * 2], p[i * 2 + 1]);
  else for (let i = i0; i >= i1; i--) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}
function dijkstra(F, src) {
  const n = F.towns.length, dist = new Float64Array(n).fill(Infinity), prev = new Array(n).fill(null), done = new Uint8Array(n);
  dist[src] = 0;
  for (;;) {
    let u = -1, bd = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < bd) { bd = dist[i]; u = i; }
    if (u < 0) break;
    done[u] = 1;
    for (const e of F.adj[u]) if (dist[u] + e.len < dist[e.to]) { dist[e.to] = dist[u] + e.len; prev[e.to] = { from: u, r: e.r }; }
  }
  return { dist, prev };
}
/**
 * Road route between {compound:id} or {town:id} endpoints.
 * Returns a flat polyline unwrapped next to `anchor`, or null.
 */
function routePath(F, from, to, anchor) {
  const ends = (spec, outward) => {
    if (spec.town !== undefined) return [{ node: spec.town, cost: 0, pts: [] }];
    const cp = F.compounds[spec.compound], rd = F.roads[cp.road], n = rd.pts.length / 2;
    return [[rd.a, 0], [rd.b, n - 1]].map(([node, endIdx]) => {
      let pts = appendPath(appendPath([], cp.trackPts), roadSub(F, cp.road, cp.rk, endIdx));
      if (!outward) pts = reversePts(pts);
      return { node, cost: Math.abs(rd.cum[endIdx] - rd.cum[cp.rk]) + polyLen(cp.trackPts), pts };
    });
  };
  let best = null;
  if (from.compound !== undefined && to.compound !== undefined) {
    const ca = F.compounds[from.compound], cb = F.compounds[to.compound];
    if (ca.road === cb.road) {
      const pts = appendPath(appendPath(appendPath([], ca.trackPts), roadSub(F, ca.road, ca.rk, cb.rk)), reversePts(cb.trackPts));
      best = { cost: polyLen(pts), pts };
    }
  }
  const A = ends(from, true), Bz = ends(to, false);
  for (const a of A) {
    const { dist, prev } = dijkstra(F, a.node);
    for (const b of Bz) {
      const c = a.cost + dist[b.node] + b.cost;
      if (!isFinite(c) || (best && c >= best.cost)) continue;
      const edges = [];
      for (let v = b.node; v !== a.node; v = prev[v].from) edges.unshift({ from: prev[v].from, to: v, r: prev[v].r });
      const pts = appendPath([], a.pts);
      edges.forEach(e => { const rd = F.roads[e.r], n = rd.pts.length / 2; appendPath(pts, rd.a === e.from ? roadSub(F, e.r, 0, n - 1) : roadSub(F, e.r, n - 1, 0)); });
      appendPath(pts, b.pts);
      best = { cost: c, pts };
    }
  }
  if (!best || best.pts.length < 4) return null;
  const sx = CFG.WORLD * Math.round((best.pts[0] - anchor.x) / CFG.WORLD), sz = CFG.WORLD * Math.round((best.pts[1] - anchor.z) / CFG.WORLD);
  for (let i = 0; i < best.pts.length; i += 2) { best.pts[i] -= sx; best.pts[i + 1] -= sz; }
  return best.pts;
}

/* ==========================================================================
   C4 — ISR MISSION GENERATOR
   --------------------------------------------------------------------------
   An area of interest around a town, and a set of observe-and-report tasks:
     TRACK    find the vehicle of interest when it leaves a compound and keep
              eyes on it (a look-alike leaves another compound at the same time)
     CLASSIFY keep the friendly patrol and civilians correctly identified
     COUNT    report how many vehicles are inside a given compound
     EMITTER  locate an intermittent (fictional) emitter by lines of bearing
   All mission coordinates are unwrapped next to the area centre.
   ========================================================================== */
const U = (p, ref) => ({ x: ref.x + wdW(p.x - ref.x), z: ref.z + wdW(p.z - ref.z) });
const cmpdName = (cp) => `CMPD ${String(cp.id + 1).padStart(3, '0')}`;

function generateMission(F, mrng) {
  const pick = (a) => a[Math.floor(mrng() * a.length)];
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(mrng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  for (let attempt = 0; attempt < 400; attempt++) {
    const town = pick(F.towns);
    const anchor = { x: town.x, z: town.z };
    const near = shuffle(F.compounds.filter(cp => cp.road >= 0 && distW(cp, town) < 8000));
    if (near.length < 5) continue;
    const A = near[0];
    const Bs = F.compounds.filter(cp => cp !== A && cp.road >= 0 && distW(cp, A) > 4000 && distW(cp, A) < 12000 && distW(cp, town) < 11000);
    if (!Bs.length) continue;
    const Bc = pick(Bs);
    const poiPath = routePath(F, { compound: A.id }, { compound: Bc.id }, anchor);
    if (!poiPath) continue;
    const L = polyLen(poiPath);
    if (L < 5000 || L > 20000) continue;
    const D = near.find(cp => cp !== A && cp !== Bc && distW(cp, A) > 1500);
    if (!D) continue;
    const dTowns = F.towns.filter(t => t !== town && distW(t, town) < 11000 && distW(t, D) > 3000);
    if (!dTowns.length) continue;
    const decoyPath = routePath(F, { compound: D.id }, { town: pick(dTowns).id }, anchor);
    if (!decoyPath || polyLen(decoyPath) < 3000) continue;
    const Cc = near.find(cp => cp !== A && cp !== Bc && cp !== D);
    const Ec = near.find(cp => cp !== A && cp !== Bc && cp !== D && cp !== Cc);
    if (!Cc || !Ec) continue;
    const pRoads = F.roads.filter(r => distW(F.towns[r.a], town) < 13000 && distW(F.towns[r.b], town) < 13000 && r.len > 4000);
    if (!pRoads.length) continue;
    const pr = pick(pRoads);
    const patrolPath = appendPath([], pr.pts);
    { const sx = CFG.WORLD * Math.round((patrolPath[0] - anchor.x) / CFG.WORLD), sz = CFG.WORLD * Math.round((patrolPath[1] - anchor.z) / CFG.WORLD);
      for (let i = 0; i < patrolPath.length; i += 2) { patrolPath[i] -= sx; patrolPath[i + 1] -= sz; } }

    const r = mrng();
    const hasCount = r < 0.75, hasEmitter = r > 0.25 || !hasCount;
    const tasks = ['track', 'classify'];
    if (hasCount) tasks.push('count');
    if (hasEmitter) tasks.push('emitter');

    // Weather.
    const windFrom = mrng() * 360, windKt = 6 + mrng() * 34;
    const cover = 0.05 + mrng() * 0.55;
    const baseFt = 3000 + Math.round(mrng() * 22) * 500;
    const topsFt = baseFt + 1500 + Math.round(mrng() * 6) * 500;
    const visMi = 10 + Math.round(mrng() * 20);
    const weather = { actual: { windFrom, windKt }, forecast: { windFrom: Math.round(windFrom / 10) * 10 || 360, windKt: Math.round(windKt) },
      cover, baseFt, topsFt, visMi, cirrus: mrng() < 0.4 };

    // Emitter keying schedule (fictional "RAVEN" emitter): on/off intervals.
    const sched = [];
    for (let t = 50 + mrng() * 60; t < CFG.ON_STATION_S + 600;) { const on = 40 + mrng() * 45; sched.push([t, t + on]); t += on + 70 + mrng() * 120; }

    const start = (() => {
      const a = mrng() * Math.PI * 2, d = 16000;
      const x = anchor.x + Math.cos(a) * d, z = anchor.z + Math.sin(a) * d;
      return { x, z, hdg: bearingDeg(anchor.x - x, anchor.z - z) };
    })();
    const cU = (cp) => ({ ...U(cp, anchor), cp, name: cmpdName(cp) });
    const callsigns = ['RAVEN-3', 'MAGPIE-7', 'JACKDAW-2', 'KESTREL-5', 'ROOK-9'];
    const m = {
      id: 100 + Math.floor(mrng() * 900), biome: BIOME, region: F.region, tasks,
      nai: { x: anchor.x, z: anchor.z, r: 9000, name: `NAI ${['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO'][Math.floor(mrng() * 5)]}`, town },
      poi: { start: cU(A), end: cU(Bc), path: poiPath, depart: 200 + mrng() * 200, speed: 13 + mrng() * 4, len: L },
      decoy: { start: cU(D), path: decoyPath, speed: 13 + mrng() * 4 },
      patrol: { path: patrolPath, name: `BLUE ${1 + Math.floor(mrng() * 4)}`, n: 3, speed: 10 + mrng() * 3, a: F.towns[pr.a], b: F.towns[pr.b] },
      count: hasCount ? { ...cU(Cc), n: 2 + Math.floor(mrng() * 6) } : null,
      emitter: hasEmitter ? { ...cU(Ec), callsign: pick(callsigns), sched } : null,
      weather, start, departClock: 8 * 3600 + Math.floor(mrng() * 18) * 600,
      altFt: CFG.MISSION_ALT_FT, tasKt: CFG.TAS_KT, onStation: CFG.ON_STATION_S,
      map: { x0: anchor.x - CFG.MAP_SIZE / 2, z0: anchor.z - CFG.MAP_SIZE / 2, size: CFG.MAP_SIZE },
      sheet: 100 + Math.floor(mrng() * 800),
      callsign: `WATCHER ${21 + Math.floor(mrng() * 8)}`,
    };
    m.decoy.depart = m.poi.depart + 25 + mrng() * 70;
    m.decoy.idle = D;
    return m;
  }
  throw new Error('Could not plan a mission in this region');
}

/** Wind triangle: heading to steer and ground speed for a desired ground track (degrees true). */
function windTriangle(courseDeg, tas, windFromDeg, windSpd) {
  const rel = (windFromDeg - courseDeg) * D2R;
  const wca = Math.asin(clamp(windSpd * Math.sin(rel) / tas, -1, 1));
  return { hdg: (courseDeg + wca / D2R + 360) % 360, wca: wca / D2R, gs: tas * Math.cos(wca) - windSpd * Math.cos(rel) };
}

/** 6-digit grid reference within the mission map (100 m precision). */
function gridRef(m, x, z) {
  const e = clamp(Math.floor((x - m.map.x0) / 100), 0, 599), n = clamp(Math.floor((m.map.z0 + m.map.size - z) / 100), 0, 599);
  return `${String(e).padStart(3, '0')} ${String(n).padStart(3, '0')}`;
}
/** Parse a 6-figure grid ("372 418", "372418", "372-418") back to map coordinates (centre of the 100 m square). */
function parseGrid(m, text) {
  const d = String(text).replace(/[^0-9]/g, '');
  if (d.length !== 6) return null;
  const e = parseInt(d.slice(0, 3), 10), n = parseInt(d.slice(3), 10);
  if (e > 599 || n > 599) return null;
  return { x: m.map.x0 + (e + 0.5) * 100, z: m.map.z0 + m.map.size - (n + 0.5) * 100 };
}
function relText(px, pz, rx, rz) {
  const dx = px - rx, dz = pz - rz, d = Math.hypot(dx, dz);
  return { d, km: fmtKm(d), dir: compassWord(bearingDeg(dx, dz)) };
}
function nearestTownU(F, x, z, exclude) {
  let best = null, bd = Infinity;
  for (const t of F.towns) { if (t === exclude) continue; const d = Math.hypot(wdW(t.x - x), wdW(t.z - z)); if (d < bd) { bd = d; best = t; } }
  return best;
}

/** Tasking text (needs lake names from the map). */
function describeMission(m, F, lakes) {
  const near = (p) => {
    const t = nearestTownU(F, p.x, p.z), tu = U(t, p), r = relText(p.x, p.z, tu.x, tu.z);
    return `${r.km} km ${r.dir} of ${t.name}`;
  };
  const lakeNear = (p, maxD) => {
    let best = null, bd = maxD;
    for (const l of lakes) { const d = Math.hypot(l.x - p.x, l.z - p.z); if (d < bd) { bd = d; best = l; } }
    if (!best) return '';
    const r = relText(best.x, best.z, p.x, p.z);
    return ` ${best.name} lies ${r.km} km to the ${r.dir}.`;
  };
  m.poi.start.desc = `${m.poi.start.name} (grid ${gridRef(m, m.poi.start.x, m.poi.start.z)}), ${near(m.poi.start)}.${lakeNear(m.poi.start, 6000)}`;
  if (m.count) m.count.desc = `${m.count.name} (grid ${gridRef(m, m.count.x, m.count.z)}), ${near(m.count)}.`;
  if (m.emitter) {
    const e = m.emitter, a = (bearingDeg(e.x - m.nai.x, e.z - m.nai.z) + (Math.random() - 0.5) * 50 + 360) % 360;
    e.desc = `Believed within the area of interest, most likely ${compassWord(a)} of ${m.nai.town.name}. Keys intermittently for a minute or so at a time.`;
  }
  m.nai.desc = `${m.nai.town.major ? 'Large town' : 'Village'} of ${m.nai.town.name} and the surrounding ${fmtKm(m.nai.r)} km.`;
  m.patrol.desc = `${m.patrol.name}: three tan utility vehicles patrolling the road between ${m.patrol.a.name} and ${m.patrol.b.name}.`;
}


/* end of isr-core-1.js */
