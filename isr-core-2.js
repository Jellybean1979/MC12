/* ISR Simulator — by Gary Langley — part 2 of 5 (isr-core-2.js). Loaded in order by index.html; all parts share one global scope. */
/* ==========================================================================
   C5 — MAP RENDERER
   ========================================================================== */
function requestChartStrips(m, priority) {
  const M = CFG.MAP_SAMPLES, rows = 64, jobs = [];
  for (let j0 = 0; j0 < M; j0 += rows) jobs.push(Pool.run({ type: 'map', x0: m.map.x0, z0: m.map.z0, size: m.map.size, M, j0, j1: Math.min(M, j0 + rows) }, priority).promise);
  return Promise.all(jobs).then(strips => {
    const n = M * M, G = { M, h: new Float32Array(n), ch: new Float32Array(n), fo: new Float32Array(n), va: new Float32Array(n) };
    strips.forEach(s => { G.h.set(s.h, s.j0 * M); G.ch.set(s.ch, s.j0 * M); G.fo.set(s.fo, s.j0 * M); G.va.set(s.va, s.j0 * M); });
    return G;
  });
}

function buildChart(m, F, G) {
  const R = CFG.MAP_RES, M = G.M, S = m.map.size, X0 = m.map.x0, Z0 = m.map.z0, mpp = S / R, cell = S / M, NG = Math.round(S / 10000);
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = R;
  const ctx = cvs.getContext('2d');
  const img = ctx.createImageData(R, R), d = img.data;
  const CI = BIOME === 2 ? 200 : 100;   // contour interval (m)
  const shade = new Float32Array(M * M);
  const Lx = -0.55, Ly = 0.65, Lz = -0.52;
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const hx = G.h[j * M + Math.min(i + 1, M - 1)] - G.h[j * M + Math.max(i - 1, 0)];
    const hz = G.h[Math.min(j + 1, M - 1) * M + i] - G.h[Math.max(j - 1, 0) * M + i];
    const nx = -hx, ny = 2 * cell, nz = -hz, l = Math.hypot(nx, ny, nz);
    shade[j * M + i] = (nx * Lx + ny * Ly + nz * Lz) / l;
  }
  const bil = (A, gx, gz) => {
    gx = clamp(gx, 0, M - 1.001); gz = clamp(gz, 0, M - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, k = j * M + i;
    return (A[k] * (1 - fx) + A[k + 1] * fx) * (1 - fz) + (A[k + M] * (1 - fx) + A[k + M + 1] * fx) * fz;
  };
  const HH = new Float32Array(R * R), WET = new Uint8Array(R * R);
  for (let j = 0; j < R; j++) {
    const gz = (j + 0.5) * M / R - 0.5;
    for (let i = 0; i < R; i++) {
      const gx = (i + 0.5) * M / R - 0.5, k = j * R + i, h = bil(G.h, gx, gz), ch = bil(G.ch, gx, gz);
      HH[k] = h;
      WET[k] = (h < 0 || (BIOME !== 1 && ch > 0.5)) ? 1 : 0;
      let r, g, b;
      if (WET[k]) { r = 166; g = 198; b = 214; }
      else {
        const fo = bil(G.fo, gx, gz), va = bil(G.va, gx, gz);
        if (BIOME === 1) {
          if (ch > 0.5) { r = 226; g = 214; b = 180; }
          else if (va > 0.3 && h < 230) { r = fo > 0.16 ? 186 : 208; g = fo > 0.16 ? 204 : 218; b = fo > 0.16 ? 150 : 170; }
          else { r = 244; g = 230; b = 198; }
        } else if (BIOME === 2) {
          if (h > 1650) { r = 250; g = 250; b = 252; }
          else if (fo > 0.04 && h < 1350) { r = 198; g = 214; b = 172; }
          else { r = 238; g = 232; b = 210; }
        } else {
          if (fo > 0.08 && h < 560) { r = 200; g = 214; b = 166; } else { r = 238; g = 229; b = 202; }
        }
        const hi = clamp((h - (BIOME === 2 ? 600 : 250)) / (BIOME === 2 ? 1200 : 500), 0, 1);
        r = lerp(r, 214, hi * 0.45); g = lerp(g, 196, hi * 0.45); b = lerp(b, 162, hi * 0.45);
        const s = clamp(1 + (bil(shade, gx, gz) - Ly) * 0.55, 0.76, 1.08);
        r *= s; g *= s; b *= s;
      }
      d[k * 4] = r; d[k * 4 + 1] = g; d[k * 4 + 2] = b; d[k * 4 + 3] = 255;
    }
  }
  for (let j = 0; j < R - 1; j++) for (let i = 0; i < R - 1; i++) {
    const k = j * R + i;
    if (WET[k]) {
      if (!WET[k + 1] || !WET[k + R] || (i > 0 && !WET[k - 1]) || (j > 0 && !WET[k - R])) { d[k * 4] = 70; d[k * 4 + 1] = 112; d[k * 4 + 2] = 148; }
      continue;
    }
    const c0 = Math.floor(HH[k] / CI), c1 = Math.floor(HH[k + 1] / CI), c2 = Math.floor(HH[k + R] / CI);
    if ((c0 !== c1 && !WET[k + 1]) || (c0 !== c2 && !WET[k + R])) {
      const a = Math.max(c0, c1, c2) % 5 === 0 ? 0.75 : 0.45;
      d[k * 4] = lerp(d[k * 4], 140, a); d[k * 4 + 1] = lerp(d[k * 4 + 1], 98, a); d[k * 4 + 2] = lerp(d[k * 4 + 2], 62, a);
    }
  }
  ctx.putImageData(img, 0, 0);

  // ---- Lakes ----
  const lakes = [];
  {
    const wetL = new Uint8Array(M * M);
    for (let k = 0; k < M * M; k++) wetL[k] = G.h[k] < 0 && G.ch[k] < 0.5 ? 1 : 0;
    const lab = new Int32Array(M * M).fill(-1), stack = [];
    let nl = 0;
    for (let s0 = 0; s0 < M * M; s0++) {
      if (!wetL[s0] || lab[s0] >= 0) continue;
      let cnt = 0, sx = 0, sz = 0;
      const cells = [];
      stack.push(s0); lab[s0] = nl;
      while (stack.length) {
        const k = stack.pop(), i = k % M, j = (k - i) / M;
        cnt++; sx += i; sz += j; cells.push(k);
        for (const nk of [i > 0 ? k - 1 : -1, i < M - 1 ? k + 1 : -1, j > 0 ? k - M : -1, j < M - 1 ? k + M : -1])
          if (nk >= 0 && wetL[nk] && lab[nk] < 0) { lab[nk] = nl; stack.push(nk); }
      }
      nl++;
      if (cnt * cell * cell < 1.5e6) continue;
      const ci = sx / cnt, cj = sz / cnt;
      let bk = cells[0], bd = Infinity;
      for (const k of cells) { const i = k % M, j = (k - i) / M, dd = (i - ci) ** 2 + (j - cj) ** 2; if (dd < bd) { bd = dd; bk = k; } }
      const bi = bk % M, bj = (bk - bi) / M;
      lakes.push({ name: F.names.lake(X0 + (ci + 0.5) * cell, Z0 + (cj + 0.5) * cell), x: X0 + (bi + 0.5) * cell, z: Z0 + (bj + 0.5) * cell });
    }
  }

  // ---- Vector layer ----
  const mcx = X0 + S / 2, mcz = Z0 + S / 2;
  const P = (x, z) => [(x - X0) / mpp, (z - Z0) / mpp];
  const UW = (x, z) => P(mcx + wdW(x - mcx), mcz + wdW(z - mcz));
  const inMap = ([x, y], pad = 0) => x > -pad && y > -pad && x < R + pad && y < R + pad;
  const eachSeg = (pts, fn) => {
    for (let k = 0; k + 3 < pts.length; k += 2) {
      const sx = CFG.WORLD * Math.round(((pts[k] + pts[k + 2]) / 2 - mcx) / CFG.WORLD);
      const sz = CFG.WORLD * Math.round(((pts[k + 1] + pts[k + 3]) / 2 - mcz) / CFG.WORLD);
      fn(P(pts[k] - sx, pts[k + 1] - sz), P(pts[k + 2] - sx, pts[k + 3] - sz));
    }
  };
  const stroke = (pts) => eachSeg(pts, (a, b) => { if (!inMap(a, 50) && !inMap(b, 50)) return; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); });
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(60,90,120,0.45)'; ctx.lineWidth = 1.2;
  for (let g = 0; g <= NG; g++) { const p = g * 10000 / mpp; ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, R); ctx.moveTo(0, p); ctx.lineTo(R, p); ctx.stroke(); }
  // Dirt tracks (dashed), roads, railways.
  ctx.setLineDash([5, 4]); ctx.strokeStyle = '#8a6a44'; ctx.lineWidth = 1.4;
  F.tracks.forEach(t => stroke(t.pts));
  ctx.setLineDash([]); ctx.strokeStyle = '#b8452e'; ctx.lineWidth = 2.6;
  F.roads.forEach(r => stroke(r.pts));
  F.rails.forEach(r => eachSeg(r.pts, (a, b) => {
    if (!inMap(a, 50) && !inMap(b, 50)) return;
    ctx.strokeStyle = '#151515'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    ctx.lineWidth = 1.4; ctx.beginPath();
    for (let s = 4; s < L; s += 9) { const x = a[0] + ux * s, y = a[1] + uy * s; ctx.moveTo(x - uy * 4, y + ux * 4); ctx.lineTo(x + uy * 4, y - ux * 4); }
    ctx.stroke();
  }));
  F.bridges.forEach(b => {
    const c = UW(b.x, b.z); if (!inMap(c)) return;
    const L = Math.max(b.len / mpp, 6) / 2 + 2, ux = b.dirX, uy = b.dirZ, w = 4;
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1.6; ctx.beginPath();
    for (const s of [-1, 1]) { ctx.moveTo(c[0] - ux * L - uy * w * s, c[1] - uy * L + ux * w * s); ctx.lineTo(c[0] + ux * L - uy * w * s, c[1] + uy * L + ux * w * s); }
    ctx.stroke();
  });
  // Towns.
  F.towns.forEach(t => {
    const c = UW(t.x, t.z); if (!inMap(c, 40)) return;
    const r = Math.max(t.r / mpp, 4);
    ctx.fillStyle = 'rgba(150,70,55,0.5)'; ctx.strokeStyle = 'rgba(90,35,25,0.9)'; ctx.lineWidth = 1;
    ctx.beginPath();
    const rr = mulberry32(t.id * 31 + 7);
    for (let a = 0; a < 12; a++) { const ang = a / 12 * Math.PI * 2 + t.angle, rad = r * (0.75 + rr() * 0.35); ctx.lineTo(c[0] + Math.cos(ang) * rad, c[1] + Math.sin(ang) * rad); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
  });
  // Compounds: small walled square symbol with a number.
  ctx.font = '11px "Courier New", monospace';
  F.compounds.forEach(cp => {
    const c = UW(cp.x, cp.z); if (!inMap(c)) return;
    const s = Math.max(cp.size / mpp, 5);
    ctx.save(); ctx.translate(c[0], c[1]); ctx.rotate(cp.angle);
    ctx.fillStyle = 'rgba(80,60,40,0.25)'; ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeStyle = '#2a2018'; ctx.lineWidth = 1.4; ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.restore();
    ctx.fillStyle = '#3a2a1a'; ctx.fillText(String(cp.id + 1).padStart(3, '0'), c[0] + s / 2 + 2, c[1] + 3);
  });
  // Landmark symbol at each town centre.
  F.towns.forEach(t => {
    const c = UW(t.x, t.z); if (!inMap(c)) return;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(c[0], c[1], 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(c[0], c[1] - 3); ctx.lineTo(c[0], c[1] - 11); ctx.stroke();
  });
  // Labels.
  const placed = [];
  const tryLabel = (text, x, y, font, color, always = false) => {
    ctx.font = font;
    const w = ctx.measureText(text).width, h = parseInt(font.match(/(\d+)px/)[1], 10);
    for (const [ox, oy] of [[8, -4], [8, h + 2], [-w - 8, -4], [-w / 2, -14], [-w / 2, h + 10]]) {
      const rx = x + ox, ry = y + oy - h;
      if (rx < 4 || ry < 4 || rx + w > R - 4 || ry + h > R - 4) continue;
      if (!always && placed.some(p => rx < p[0] + p[2] && rx + w > p[0] && ry < p[1] + p[3] && ry + h > p[1])) continue;
      placed.push([rx - 2, ry - 2, w + 4, h + 4]);
      ctx.fillStyle = 'rgba(238,229,202,0.7)'; ctx.fillRect(rx - 1, ry, w + 2, h + 2);
      ctx.fillStyle = color; ctx.fillText(text, rx, ry + h - 1);
      return;
    }
  };
  F.towns.filter(t => t.major).forEach(t => { const c = UW(t.x, t.z); if (inMap(c)) tryLabel(t.name.toUpperCase(), c[0], c[1], 'bold 18px Georgia, serif', '#2a1a12', true); });
  F.towns.filter(t => !t.major).forEach(t => { const c = UW(t.x, t.z); if (inMap(c)) tryLabel(t.name, c[0], c[1], 'italic 14px Georgia, serif', '#3a2418'); });
  lakes.forEach(l => { const c = P(l.x, l.z); if (inMap(c)) tryLabel(l.name, c[0] - 10, c[1] + 4, 'italic 14px Georgia, serif', '#1d4a78'); });

  // Margins: grid labels, title block, scale, north arrow.
  ctx.font = 'bold 16px Georgia, serif'; ctx.fillStyle = '#1d3a5a';
  for (let g = 0; g < NG; g++) {
    const p = (g + 0.5) * 10000 / mpp;
    ctx.fillText('ABCDEFGHI'[g], p - 5, 20); ctx.fillText('ABCDEFGHI'[g], p - 5, R - 8);
    ctx.fillText(String(g + 1), 6, p + 6); ctx.fillText(String(g + 1), R - 18, p + 6);
  }
  ctx.fillStyle = 'rgba(238,233,214,0.92)'; ctx.strokeStyle = '#22241f'; ctx.lineWidth = 2;
  ctx.fillRect(R - 470, R - 176, 440, 146); ctx.strokeRect(R - 470, R - 176, 440, 146);
  ctx.fillStyle = '#22241f';
  ctx.font = 'bold 18px Georgia, serif'; ctx.fillText(`OPERATIONS MAP — ${F.region.toUpperCase()}`, R - 458, R - 150);
  ctx.font = '13px Georgia, serif';
  ctx.fillText(`Sheet ${m.sheet} · Grid 10 km · Contours ${CI} m · Fictional`, R - 458, R - 130);
  ctx.fillText(`Road ───   Track - - -   Compound □${BIOME === 0 ? '   Railway ┼┼┼' : ''}`, R - 458, R - 112);
  const sx = R - 458, sy = R - 80, km5 = 5000 / mpp;
  for (let i = 0; i < 5; i++) { ctx.fillStyle = i % 2 ? '#fff' : '#22241f'; ctx.fillRect(sx + i * km5 / 5, sy, km5 / 5, 7); }
  ctx.strokeRect(sx, sy, km5, 7);
  ctx.fillStyle = '#22241f'; ctx.font = '12px Georgia, serif';
  ctx.fillText('0', sx - 3, sy - 4); ctx.fillText('5 km', sx + km5 + 8, sy + 7);
  const nm2 = 3704 / mpp; ctx.strokeRect(sx, sy + 18, nm2, 5); ctx.fillText('2 NM', sx + nm2 + 8, sy + 24);
  ctx.save(); ctx.translate(R - 70, 110);
  ctx.beginPath(); ctx.moveTo(0, -46); ctx.lineTo(12, 10); ctx.lineTo(0, 0); ctx.lineTo(-12, 10); ctx.closePath(); ctx.fill();
  ctx.font = 'bold 22px Georgia, serif'; ctx.fillText('N', -8, 36); ctx.restore();
  ctx.strokeStyle = '#22241f'; ctx.lineWidth = 4; ctx.strokeRect(2, 2, R - 4, R - 4);
  return { canvas: cvs, lakes, mpp };
}

/**
 * Draw the map and overlays. view: { scale, ox, oy }.
 * layers: { area, own, ownTrack, marks, bearings, fix, reveal }
 */
function drawChart(ctx, chart, m, view, layers = {}) {
  const { scale, ox, oy } = view, mpp = chart.mpp;
  const P = (x, z) => [(x - m.map.x0) / mpp, (z - m.map.z0) / mpp];
  const poly = (pts) => { ctx.beginPath(); for (let i = 0; i < pts.length; i += 2) { const c = P(pts[i], pts[i + 1]); if (i) ctx.lineTo(c[0], c[1]); else ctx.moveTo(c[0], c[1]); } ctx.stroke(); };
  ctx.save();
  ctx.fillStyle = '#34362c'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(scale, 0, 0, scale, ox, oy);
  ctx.drawImage(chart.canvas, 0, 0);
  const px = 1 / scale;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const label = (txt, c, color, dx = 14, dy = -12, size = 13) => {
    ctx.font = `bold ${size * px}px "Courier New", monospace`;
    const w = ctx.measureText(txt).width;
    ctx.fillStyle = 'rgba(238,233,214,0.85)'; ctx.fillRect(c[0] + dx * px - 2 * px, c[1] + dy * px - size * px, w + 4 * px, (size + 4) * px);
    ctx.fillStyle = color; ctx.fillText(txt, c[0] + dx * px, c[1] + dy * px);
  };
  if (layers.area) {
    const c = P(m.nai.x, m.nai.z);
    ctx.setLineDash([12 * px, 8 * px]); ctx.strokeStyle = 'rgba(163,42,31,0.85)'; ctx.lineWidth = 2.5 * px;
    ctx.beginPath(); ctx.arc(c[0], c[1], m.nai.r / mpp, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    label(m.nai.name, [c[0], c[1] - m.nai.r / mpp], '#a32a1f', -40, -6, 15);
    // Friendly patrol route.
    ctx.strokeStyle = 'rgba(30,80,200,0.55)'; ctx.lineWidth = 6 * px; poly(m.patrol.path);
    const pm = P(m.patrol.path[0], m.patrol.path[1]); label(`${m.patrol.name} ROUTE`, pm, '#1e50c8');
    const box = (p, txt, color) => {
      const c2 = P(p.x, p.z), s = 16 * px;
      ctx.strokeStyle = color; ctx.lineWidth = 2.5 * px; ctx.strokeRect(c2[0] - s, c2[1] - s, 2 * s, 2 * s);
      label(txt, c2, color, 20, -10);
    };
    box(m.poi.start, `${m.poi.start.name} (VOI)`, '#a32a1f');
    if (m.count) box(m.count, `${m.count.name} (COUNT)`, '#a32a1f');
    const sp = P(m.start.x, m.start.z);
    ctx.strokeStyle = '#a32a1f'; ctx.lineWidth = 2 * px; ctx.beginPath(); ctx.arc(sp[0], sp[1], 10 * px, 0, Math.PI * 2); ctx.stroke();
    label('SP', sp, '#a32a1f');
  }
  if (layers.reveal) {
    const rv = layers.reveal;
    if (rv.decoyPath) { ctx.strokeStyle = 'rgba(120,120,120,0.6)'; ctx.lineWidth = 2 * px; ctx.setLineDash([6 * px, 6 * px]); poly(rv.decoyPath); ctx.setLineDash([]); }
    if (rv.poiSamples && rv.poiSamples.length > 1) {
      for (let i = 1; i < rv.poiSamples.length; i++) {
        const a = rv.poiSamples[i - 1], b = rv.poiSamples[i], ca = P(a.x, a.z), cb = P(b.x, b.z);
        ctx.strokeStyle = b.seen ? 'rgba(170,20,20,0.95)' : 'rgba(170,20,20,0.4)';
        ctx.lineWidth = (b.seen ? 4 : 2) * px;
        ctx.setLineDash(b.seen ? [] : [5 * px, 5 * px]);
        ctx.beginPath(); ctx.moveTo(ca[0], ca[1]); ctx.lineTo(cb[0], cb[1]); ctx.stroke();
      }
      ctx.setLineDash([]);
      const e = rv.poiSamples[rv.poiSamples.length - 1]; label('VOI', P(e.x, e.z), '#aa1414');
    }
    if (rv.emitter) {
      const c = P(rv.emitter.x, rv.emitter.z), r = 11 * px;
      ctx.fillStyle = '#e07a10'; ctx.beginPath();
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; ctx.lineTo(c[0] + Math.cos(a) * rr, c[1] + Math.sin(a) * rr); }
      ctx.closePath(); ctx.fill();
    }
  }
  if (layers.comms) {
    layers.comms.forEach(c => {
      const col = c.done ? 'rgba(0,110,125,0.35)' : 'rgba(0,135,155,0.9)';
      if (c.kind === 'route') {
        ctx.strokeStyle = c.done ? 'rgba(0,150,170,0.2)' : 'rgba(0,150,170,0.5)'; ctx.lineWidth = 8 * px; poly(c.pts);
        label(c.label, P(c.pts[0], c.pts[1]), '#006a7a');
      } else if (c.kind === 'circle') {
        const cc = P(c.x, c.z);
        ctx.setLineDash([8 * px, 6 * px]); ctx.strokeStyle = col; ctx.lineWidth = 2.5 * px;
        ctx.beginPath(); ctx.arc(cc[0], cc[1], c.r / mpp, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        label(c.label, cc, '#006a7a', 10, -c.r / mpp / px - 4);
      } else {
        const cc = P(c.x, c.z), s2 = 9 * px;
        ctx.strokeStyle = col; ctx.lineWidth = 2.5 * px;
        ctx.beginPath(); ctx.moveTo(cc[0], cc[1] - s2); ctx.lineTo(cc[0] + s2, cc[1]); ctx.lineTo(cc[0], cc[1] + s2); ctx.lineTo(cc[0] - s2, cc[1]); ctx.closePath(); ctx.stroke();
        label(c.label, cc, '#006a7a');
      }
    });
  }
  if (layers.friends) {
    layers.friends.forEach(fr => {
      const c = P(fr.x, fr.z), w = 9 * px, h2 = 6 * px;
      ctx.fillStyle = 'rgba(128,190,255,0.9)'; ctx.strokeStyle = '#0a2a6a'; ctx.lineWidth = 1.6 * px;
      ctx.fillRect(c[0] - w, c[1] - h2, w * 2, h2 * 2); ctx.strokeRect(c[0] - w, c[1] - h2, w * 2, h2 * 2);
      ctx.beginPath(); ctx.moveTo(c[0] - w, c[1] - h2); ctx.lineTo(c[0] + w, c[1] + h2); ctx.moveTo(c[0] + w, c[1] - h2); ctx.lineTo(c[0] - w, c[1] + h2); ctx.stroke();
      label(fr.label, c, '#0a2a6a', 12, -8, 12);
    });
  }
  if (layers.route && layers.route.pts.length) {
    const L = layers.route, MAG = '#c0168c';
    ctx.strokeStyle = MAG; ctx.lineWidth = 3 * px;
    ctx.beginPath();
    let first = true;
    if (L.from) { const c0 = P(L.from.x, L.from.z); ctx.moveTo(c0[0], c0[1]); first = false; }
    L.pts.forEach((p, i) => { if (i < L.active) return; const c1 = P(p.x, p.z); if (first) { ctx.moveTo(c1[0], c1[1]); first = false; } else ctx.lineTo(c1[0], c1[1]); });
    ctx.setLineDash(L.engaged ? [] : [10 * px, 7 * px]); ctx.stroke(); ctx.setLineDash([]);
    L.pts.forEach((p, i) => {
      const c1 = P(p.x, p.z), done = i < L.active && L.engaged;
      ctx.strokeStyle = done ? 'rgba(192,22,140,0.35)' : MAG; ctx.lineWidth = (i === L.active && L.engaged ? 4 : 2.5) * px;
      ctx.beginPath(); ctx.arc(c1[0], c1[1], 11 * px, 0, Math.PI * 2); ctx.stroke();
      label(`WP${i + 1}`, c1, done ? '#a07090' : MAG, 13, -10);
    });
  }
  if (layers.ownTrack && layers.ownTrack.length > 1) {
    ctx.strokeStyle = 'rgba(29,79,160,0.85)'; ctx.lineWidth = 2 * px; ctx.beginPath();
    layers.ownTrack.forEach((p, i) => { const c = P(p.x, p.z); if (i) ctx.lineTo(c[0], c[1]); else ctx.moveTo(c[0], c[1]); });
    ctx.stroke();
  }
  if (layers.bearings) {
    ctx.strokeStyle = 'rgba(60,60,60,0.8)'; ctx.lineWidth = 1.6 * px;
    layers.bearings.forEach(b => {
      const c = P(b.x, b.z), L = 40000 / mpp, a = b.brg * D2R;
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(c[0] + Math.sin(a) * L, c[1] - Math.cos(a) * L); ctx.stroke();
      ctx.fillStyle = '#333'; ctx.beginPath(); ctx.arc(c[0], c[1], 3 * px, 0, Math.PI * 2); ctx.fill();
    });
  }
  if (layers.marks) {
    layers.marks.forEach(mk => {
      const c = P(mk.x, mk.z);
      ctx.strokeStyle = '#333'; ctx.lineWidth = 1.8 * px;
      ctx.beginPath(); ctx.arc(c[0], c[1], 7 * px, 0, Math.PI * 2); ctx.stroke();
      label(fmtHM(mk.clock), c, '#333', 10, 4, 12);
    });
  }
  if (layers.fix) {
    const c = P(layers.fix.x, layers.fix.z), s = 10 * px;
    ctx.strokeStyle = '#111'; ctx.lineWidth = 3 * px;
    ctx.beginPath(); ctx.moveTo(c[0] - s, c[1] - s); ctx.lineTo(c[0] + s, c[1] + s); ctx.moveTo(c[0] + s, c[1] - s); ctx.lineTo(c[0] - s, c[1] + s); ctx.stroke();
    label('EMITTER FIX', c, '#111');
  }
  if (layers.own) {
    const c = P(layers.own.x, layers.own.z), a = layers.own.hdg * D2R;
    ctx.save(); ctx.translate(c[0], c[1]); ctx.rotate(a); ctx.scale(px, px);
    ctx.fillStyle = '#1d4fa0'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(3, -3); ctx.lineTo(13, 2); ctx.lineTo(3, 2); ctx.lineTo(2, 9); ctx.lineTo(6, 12);
    ctx.lineTo(-6, 12); ctx.lineTo(-2, 9); ctx.lineTo(-3, 2); ctx.lineTo(-13, 2); ctx.lineTo(-3, -3); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
    if (layers.orbit) { const o = P(layers.orbit.x, layers.orbit.z); ctx.setLineDash([6 * px, 6 * px]); ctx.strokeStyle = 'rgba(29,79,160,0.7)'; ctx.lineWidth = 1.5 * px; ctx.beginPath(); ctx.arc(o[0], o[1], layers.orbit.r / mpp, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
  }
  ctx.restore();
}

function fitView(chart, m, w, h, x0, z0, x1, z1, pad = 40) {
  const a = [(x0 - m.map.x0) / chart.mpp, (z0 - m.map.z0) / chart.mpp], b = [(x1 - m.map.x0) / chart.mpp, (z1 - m.map.z0) / chart.mpp];
  const scale = Math.min((w - 2 * pad) / Math.max(b[0] - a[0], 1), (h - 2 * pad) / Math.max(b[1] - a[1], 1));
  return { scale, ox: w / 2 - (a[0] + b[0]) / 2 * scale, oy: h / 2 - (a[1] + b[1]) / 2 * scale };
}
function areaBounds(m, extra = []) {
  const pts = [{ x: m.nai.x - m.nai.r, z: m.nai.z - m.nai.r }, { x: m.nai.x + m.nai.r, z: m.nai.z + m.nai.r }, m.start, ...extra];
  const xs = pts.map(p => p.x), zs = pts.map(p => p.z);
  return [Math.min(...xs) - 1500, Math.min(...zs) - 1500, Math.max(...xs) + 1500, Math.max(...zs) + 1500];
}

/* ==========================================================================
   C6 — IMAGERY POST-PROCESSING
   --------------------------------------------------------------------------
   Turns a raw render into an archive image: modern colour imagery with a
   data block and yellow annotation boxes.
   ========================================================================== */
function processImagery(rgba, w, h, opts) {
  const B = 30;
  const cvs = document.createElement('canvas'); cvs.width = w + B * 2; cvs.height = h + B * 2;
  const ctx = cvs.getContext('2d');
  const img = ctx.createImageData(w, h), d = img.data;
  const rr = mulberry32(opts.seed || 1);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const src = ((h - 1 - j) * w + i) * 4, k = (j * w + i) * 4;   // GL rows are bottom-up
    let r = rgba[src] / 255, g = rgba[src + 1] / 255, b = rgba[src + 2] / 255;
    const y = 0.3 * r + 0.59 * g + 0.11 * b, n = (rr() - 0.5) * 0.05;
    r = clamp(lerp(y, r, 0.75) * 1.08 - 0.03 + n, 0, 1); g = clamp(lerp(y, g, 0.75) * 1.08 - 0.03 + n, 0, 1); b = clamp(lerp(y, b, 0.75) * 1.05 - 0.02 + n, 0, 1);
    d[k] = r * 255; d[k + 1] = g * 255; d[k + 2] = b * 255; d[k + 3] = 255;
  }
  ctx.fillStyle = '#101210'; ctx.fillRect(0, 0, cvs.width, cvs.height);
  ctx.putImageData(img, B, B);
  ctx.fillStyle = '#e8e8e0'; ctx.font = 'bold 13px "Courier New", monospace';
  ctx.fillText(opts.header || '', B, 20);
  ctx.font = '12px "Courier New", monospace';
  ctx.fillText(opts.footer || '', B, cvs.height - 10);
  ctx.save(); ctx.translate(B, B);
  ctx.strokeStyle = '#ffd23a'; ctx.fillStyle = '#ffd23a'; ctx.lineWidth = 2;
  ctx.font = 'bold 15px "Courier New", monospace';
  (opts.marks || []).forEach(mk => {
    if (mk.x < -50 || mk.y < -50 || mk.x > w + 50 || mk.y > h + 50) return;
    if (mk.kind === 'box') { ctx.strokeRect(mk.x - mk.r, mk.y - mk.r, mk.r * 2, mk.r * 2); ctx.fillText(mk.label, mk.x - mk.r, mk.y - mk.r - 6); }
    else if (mk.kind === 'arrow') {
      const ex = mk.x - Math.cos(mk.ang) * 70, ey = mk.y - Math.sin(mk.ang) * 70;
      ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(mk.x, mk.y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(mk.x, mk.y);
      ctx.lineTo(mk.x - Math.cos(mk.ang - 0.4) * 14, mk.y - Math.sin(mk.ang - 0.4) * 14);
      ctx.lineTo(mk.x - Math.cos(mk.ang + 0.4) * 14, mk.y - Math.sin(mk.ang + 0.4) * 14); ctx.closePath(); ctx.fill();
      ctx.fillText(mk.label, ex - 20, ey - 8);
    }
  });
  if (opts.north !== undefined) {
    ctx.save(); ctx.translate(w - 34, 44); ctx.rotate(opts.north);
    ctx.beginPath(); ctx.moveTo(0, -22); ctx.lineTo(7, 7); ctx.lineTo(0, 2); ctx.lineTo(-7, 7); ctx.closePath(); ctx.fill();
    ctx.fillText('N', -5, 26); ctx.restore();
  }
  if (opts.scaleM) { ctx.fillRect(18, h - 26, opts.scaleM.px, 4); ctx.fillText(opts.scaleM.label, 18, h - 34); }
  ctx.restore();
  return cvs;
}

/* ==========================================================================
   C7 — UI: MISSION PACKAGE, MAP VIEWER, REPORT PANEL, DEBRIEF
   --------------------------------------------------------------------------
   Plain DOM + 2D canvas. The engine supplies a `host` object:
     state(), clock(), missionTime(), marks, bearings, fix, own(), ownTrack,
     orbit(), report (count answer), tasksStatus(), endMission()
   ========================================================================== */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const TASK_TITLES = { track: 'TRACK THE VEHICLE OF INTEREST', classify: 'IDENTIFY FRIENDLIES & CIVILIANS', count: 'COUNT VEHICLES', emitter: 'LOCATE THE EMITTER' };

const UI = {
  host: null, chart: null, mission: null, photos: [], view: { scale: 1, ox: 0, oy: 0 }, viewSet: false,
  chartLayers: {}, tool: 'mark', chartTimer: 0,

  init(host) {
    this.host = host;
    $('bf-tabs').addEventListener('click', (e) => {
      const t = e.target.closest('.tab'); if (!t) return;
      document.querySelectorAll('#bf-tabs .tab').forEach(x => x.classList.toggle('active', x === t));
      document.querySelectorAll('#briefing .pane').forEach(p => p.classList.toggle('hidden', p.id !== t.dataset.pane));
    });
    $('bf-chart').onclick = () => this.openChart();
    $('db-chart').onclick = () => this.openChart();
    $('chart-close').onclick = () => this.closeChart();
    $('chart-zin').onclick = () => this.zoomAt(1.4);
    $('chart-zout').onclick = () => this.zoomAt(1 / 1.4);
    $('chart-fit').onclick = () => { this.fitArea(); this.redraw(); };
    $('chart-me').onclick = () => { this.centreOn(this.host.own()); this.redraw(); };
    $('chart-clear').onclick = () => { this.host.marks.length = 0; this.redraw(); };
    $('tool-mark').onclick = () => this.setTool('mark');
    $('tool-emitter').onclick = () => this.setTool('emitter');
    $('tool-wp').onclick = () => this.setTool('wp');
    this.initChartInteraction();
    window.addEventListener('resize', () => { if (this.isChartOpen()) this.redraw(); });
  },
  setTool(t) {
    this.tool = t;
    $('tool-mark').classList.toggle('on', t === 'mark'); $('tool-emitter').classList.toggle('on', t === 'emitter'); $('tool-wp').classList.toggle('on', t === 'wp');
  },

  /* ---------------- Mission package ---------------- */
  showBriefing(m, chart, photos, inFlight) {
    this.mission = m; this.chart = chart; this.photos = photos;
    const w = m.weather;
    $('bf-title').textContent = `MISSION PACKAGE — ${m.nai.name}`;
    $('bf-sub').textContent = `TASKING ${m.id} · ${BIOMES[m.biome].name} · ${m.region.toUpperCase()} · MAP SHEET ${m.sheet}`;
    const tasks = m.tasks.map((t, i) => {
      let body = '';
      if (t === 'track') body = `A <b>white single-cab pickup with a blue cargo cover</b> is expected to leave <b>${esc(m.poi.start.desc)}</b>
        Expected departure ${fmtHM(m.departClock + m.poi.depart - 120)}–${fmtHM(m.departClock + m.poi.depart + 120)}. Find it, identify it,
        tag it as the vehicle of interest (4) and keep eyes on it for as long as it moves. Report its final location.`;
      if (t === 'classify') body = `Friendly patrol <b>${esc(m.patrol.desc)}</b> Tag the three patrol vehicles as FRIENDLY (1).
        The area is busy with civilian traffic and people going about their day: anything you tag must be tagged correctly.
        When in doubt, tag CIVILIAN (2) rather than UNKNOWN (3).`;
      if (t === 'count') body = `Report how many vehicles are inside the walls of <b>${esc(m.count.desc)}</b> Use the report panel (E).`;
      if (t === 'emitter') body = `Callsign <b>${esc(m.emitter.callsign)}</b>. ${esc(m.emitter.desc)} When it is keying, take lines of bearing (G)
        from well-separated positions, then place your fix on the map with the EMITTER FIX tool.`;
      return `<div class="task"><div class="tt">TASK ${i + 1} — ${TASK_TITLES[t]}</div><div>${body}</div></div>`;
    }).join('');
    $('bf-task').innerHTML = `
      <div class="cols">
        <div class="col">
          <h2>TASKING</h2>
          <div class="note">Area of interest: <b>${esc(m.nai.name)}</b> — ${esc(m.nai.desc)} Time on station ${Math.round(m.onStation / 60)} min,
          from ${fmtHM(m.departClock)}. Recommended altitude ${m.altFt.toLocaleString()} ft, ${m.tasKt} kt.</div>
          ${tasks}
          <div class="task"><div class="tt">RADIO NET — SUPPORT TO GROUND UNITS</div><div>Your callsign is <b>${esc(m.callsign)}</b>.
          Friendly units in the area (${esc(m.patrol.name)}, MERCY 6 medical, ANVIL logistics, TALLY recovery and the ground signals team SIGNET)
          will call with requests during the mission. Acknowledge quickly (T opens the comms panel), answer accurately, and keep
          eyes where they ask — without losing your primary tasking. Saying UNABLE is better than ignoring a call.</div></div>
          <div class="typed-box"><b>Observe and report only.</b> You start ${fmtKm(Math.hypot(m.start.x - m.nai.x, m.start.z - m.nai.z))} km out
          at the start point (SP) heading ${fmtHdg(m.start.hdg)}° towards the area. Press <b>O</b> with the sensor on the area to set up an orbit,
          then press <b>V</b> to work the sensor. Your GPS position is on the map (M).</div>
        </div>
        <div class="col" id="bf-task-photo"></div>
      </div>`;
    if (photos[0]) $('bf-task-photo').appendChild(this.photoCard(photos[0]));
    $('bf-imagery').innerHTML = `<h2>IMAGERY</h2><p class="note">Archive imagery of the area, taken on earlier days — vehicles and
      people shown in it are not current. Use the shapes of buildings, walls, tracks and roads to recognise places.</p><div id="bf-photos"></div>`;
    photos.forEach(p => $('bf-photos').appendChild(this.photoCard(p)));
    $('bf-map').innerHTML = `
      <div class="cols">
        <div class="col">
          <h2>AREA</h2>
          <ul>
            <li><b>${esc(m.nai.name)}</b>: ${esc(m.nai.desc)}</li>
            <li><b>Vehicle of interest</b> starts at ${esc(m.poi.start.name)}, grid ${gridRef(m, m.poi.start.x, m.poi.start.z)}.</li>
            ${m.count ? `<li><b>Count</b> at ${esc(m.count.name)}, grid ${gridRef(m, m.count.x, m.count.z)}.</li>` : ''}
            <li><b>${esc(m.patrol.name)}</b> route shown in blue.</li>
            <li><b>SP</b> (start point) grid ${gridRef(m, m.start.x, m.start.z)}.</li>
          </ul>
          <p class="note">Grid references are 6-figure (100 m): first three figures east, last three north, from the map's south-west corner.
          The sensor display reads out the grid of whatever is under the cross.</p>
        </div>
        <div class="col"><canvas id="brief-map-preview" width="620" height="620"></canvas><div class="note">Click to open the full map.</div></div>
      </div>`;
    const pc = $('brief-map-preview');
    const [bx0, bz0, bx1, bz1] = areaBounds(m);
    drawChart(pc.getContext('2d'), chart, m, fitView(chart, m, pc.width, pc.height, bx0, bz0, bx1, bz1, 12), { area: true });
    pc.onclick = () => this.openChart();
    const tenths = Math.max(1, Math.round(w.cover * 10));
    const between = w.baseFt < m.altFt;
    $('bf-weather').innerHTML = `
      <h2>WEATHER</h2>
      <table class="log">
        <tr><th>ITEM</th><th>FORECAST</th></tr>
        <tr><td class="l">Wind at ${m.altFt.toLocaleString()} ft</td><td>${fmtHdg(w.forecast.windFrom)}° / ${w.forecast.windKt} kt</td></tr>
        <tr><td class="l">Cloud</td><td>${tenths}/10 cumulus, base ${w.baseFt.toLocaleString()} ft, tops ${w.topsFt.toLocaleString()} ft</td></tr>
        <tr><td class="l">High cloud</td><td>${w.cirrus ? 'Thin cirrus' : 'Nil'}</td></tr>
        <tr><td class="l">Visibility</td><td>${w.visMi} statute miles</td></tr>
      </table>
      <div class="typed-box">${between
        ? `The cloud deck lies between you and the ground. Expect the sensor view to be blocked at times — move the orbit or change altitude to look through the gaps.`
        : `Cloud base is above your altitude; the ground should be clear of cloud from ${m.altFt.toLocaleString()} ft.`}
        Wind will stretch your orbit downwind; the orbit autopilot corrects for it.</div>`;
    $('bf-notes').innerHTML = `
      <h2>SENSOR OPERATOR NOTES</h2>
      <ol>
        <li><b>Set up the orbit.</b> Fly towards the area, press V, put the cross on the area and press O. The autopilot flies a circle around that point (, and . change the radius).</li>
        <li><b>Search wide, then zoom.</b> Use a wide field of view to find features you recognise from the imagery and map, then zoom in (wheel or + -).</li>
        <li><b>Stare and track.</b> Space locks the sensor onto a ground point. K locks onto the vehicle or person under the cross and follows it. Moving the sensor breaks the lock.</li>
        <li><b>EO and IR.</b> I switches to infrared (white-hot): engines and people stand out against cooler ground.</li>
        <li><b>Identify before you tag.</b> 1 friendly · 2 civilian · 3 unknown · 4 vehicle of interest · 0 clear. Wrong tags count against you.</li>
        <li><b>Lines of bearing.</b> While the emitter is keying, press G. Take bearings from different sides of the orbit; where they cross is your fix.</li>
        <li><b>Report.</b> E opens the report panel (count answer, emitter fix, end mission).</li>
        <li><b>Radio.</b> T opens the comms panel. Acknowledge (WILCO) or decline (UNABLE) each call, then answer it. Grid replies send the
        position under the sensor cross — or of whatever the sensor is tracking — so put the cross on the thing first.</li>
      </ol>`;
    $('bf-begin').textContent = inFlight ? 'RETURN TO FLIGHT' : 'BEGIN MISSION';
    $('bf-newmission').classList.toggle('hidden', inFlight);
    $('briefing').classList.remove('hidden');
  },
  hideBriefing() { $('briefing').classList.add('hidden'); },
  photoCard(p) {
    const div = document.createElement('div'); div.className = 'photo-card';
    const c = document.createElement('canvas'); c.width = p.canvas.width; c.height = p.canvas.height;
    c.getContext('2d').drawImage(p.canvas, 0, 0);
    c.style.width = Math.min(p.canvas.width, 560) + 'px';
    const cap = document.createElement('div'); cap.className = 'cap'; cap.textContent = p.caption;
    div.append(c, cap);
    return div;
  },

  /* ---------------- Map viewer ---------------- */
  isChartOpen() { return !$('chart').classList.contains('hidden'); },
  layersFor(st) {
    const h = this.host;
    if (st === 'debrief') return { area: true, ownTrack: h.ownTrack, bearings: h.bearings, fix: h.fix, marks: h.marks, reveal: h.reveal, comms: h.commsMarks() };
    if (st === 'flying') return { area: true, route: h.routeLayer(), comms: h.commsMarks(), friends: h.friends(), own: h.own(), orbit: h.orbit(), ownTrack: h.ownTrack, bearings: h.bearings, fix: h.fix, marks: h.marks };
    return { area: true };
  },
  openChart() {
    if (!this.chart) return;
    const st = this.host.state();
    $('chart-mode-note').textContent = st === 'flying' ? 'In flight — your GPS position is shown. Pick a click tool: note mark, emitter fix, or waypoint (tap a waypoint again to remove it).'
      : st === 'debrief' ? 'Debrief — true paths revealed.' : 'Mission planning.';
    $('chart-tools').classList.toggle('hidden', st !== 'flying');
    $('chart-route').classList.toggle('hidden', st !== 'flying');
    if (st === 'flying') this.renderRoute();
    $('chart-me').classList.toggle('hidden', st !== 'flying');
    $('chart-clock-box').classList.toggle('hidden', st !== 'flying');
    $('chart-legend').innerHTML = `Red dashed circle: ${esc(this.mission.nai.name)}. Red boxes: tasked compounds. Blue: ${esc(this.mission.patrol.name)} route.
      Blue boxes: friendly unit positions (blue-force tracking). Teal: areas from radio requests.
      Grey lines: your lines of bearing. Black cross: your emitter fix.`;
    $('chart').classList.remove('hidden');
    this.resizeCanvas();
    if (!this.viewSet) { this.fitArea(); this.viewSet = true; }
    this.redraw();
  },
  closeChart() { $('chart').classList.add('hidden'); },
  toggleChart() { if (this.isChartOpen()) this.closeChart(); else this.openChart(); },
  resizeCanvas() {
    const c = $('chart-canvas'), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      const oldW = c.width || w * dpr;
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      if (this.viewSet) { const k = c.width / oldW; this.view.scale *= k; this.view.ox *= k; this.view.oy *= k; }
    }
  },
  fitArea() {
    const c = $('chart-canvas'), m = this.mission;
    const extra = this.host.state() === 'debrief' ? (this.host.ownTrack || []) : [];
    const [x0, z0, x1, z1] = areaBounds(m, extra);
    this.view = fitView(this.chart, m, c.width, c.height, x0, z0, x1, z1, 30);
  },
  centreOn(p) {
    if (!p) return;
    const c = $('chart-canvas'), m = this.mission;
    this.view.ox = c.width / 2 - (p.x - m.map.x0) / this.chart.mpp * this.view.scale;
    this.view.oy = c.height / 2 - (p.z - m.map.z0) / this.chart.mpp * this.view.scale;
  },
  zoomAt(k, sx, sy) {
    const c = $('chart-canvas');
    if (sx === undefined) { sx = c.width / 2; sy = c.height / 2; }
    const v = this.view, ns = clamp(v.scale * k, 0.15, 10);
    k = ns / v.scale; v.ox = sx - (sx - v.ox) * k; v.oy = sy - (sy - v.oy) * k; v.scale = ns;
    this.redraw();
  },
  redraw() {
    if (!this.chart) return;
    this.resizeCanvas();
    drawChart($('chart-canvas').getContext('2d'), this.chart, this.mission, this.view, this.layersFor(this.host.state()));
  },
  /** Called every frame in flight: clock, position text, periodic redraw. */
  tick(dt) {
    if (!this.isChartOpen()) return;
    $('chart-clock').textContent = fmtClock(this.host.clock());
    const p = this.host.own(); $('chart-pos').textContent = p ? `GPS ${gridRef(this.mission, p.x, p.z)}` : '';
    this.chartTimer += dt;
    if (this.chartTimer > 0.5) { this.chartTimer = 0; this.redraw(); }
  },
  initChartInteraction() {
    const c = $('chart-canvas');
    let drag = null;
    const dpr = () => c.width / c.clientWidth;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, ox: this.view.ox, oy: this.view.oy, moved: 0 }; });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = dpr(), dx = (e.clientX - drag.x) * k, dy = (e.clientY - drag.y) * k;
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
      if (drag.moved > 5) { this.view.ox = drag.ox + dx; this.view.oy = drag.oy + dy; this.redraw(); }
    });
    c.addEventListener('pointerup', (e) => {
      const wasClick = drag && drag.moved <= 5; drag = null;
      if (!wasClick || this.host.state() !== 'flying') return;
      const r = c.getBoundingClientRect(), k = dpr();
      const mx = ((e.clientX - r.left) * k - this.view.ox) / this.view.scale, mz = ((e.clientY - r.top) * k - this.view.oy) / this.view.scale;
      const m = this.mission, wx = m.map.x0 + mx * this.chart.mpp, wz = m.map.z0 + mz * this.chart.mpp;
      if (this.tool === 'emitter') { this.host.setFix({ x: wx, z: wz }); this.setTool('mark'); this.renderReport(); }
      else if (this.tool === 'wp') {
        const R = this.host.route.pts;
        const hit = R.findIndex(p => Math.hypot(p.x - wx, p.z - wz) / this.chart.mpp * this.view.scale < 14 * k);
        if (hit >= 0) this.host.removeWaypoint(hit); else this.host.addWaypoint(wx, wz);
        this.renderRoute();
      }
      else {
        const marks = this.host.marks;
        const hit = marks.findIndex(mk => Math.hypot(mk.x - wx, mk.z - wz) / this.chart.mpp * this.view.scale < 12 * k);
        if (hit >= 0) marks.splice(hit, 1); else marks.push({ x: wx, z: wz, clock: this.host.clock() });
      }
      this.redraw();
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect(), k = dpr();
      this.zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, (e.clientX - r.left) * k, (e.clientY - r.top) * k);
    }, { passive: false });
  },

  /* ---------------- Waypoint route panel ---------------- */
  renderRoute() {
    const h = this.host, m = this.mission, R = h.route, own = h.own();
    if (!own) return;
    let px = own.x, pz = own.z, cum = 0;
    const tas = m.tasKt * KT2MS, w = m.weather.actual;
    const rows = R.pts.map((p, i) => {
      const brg = bearingDeg(p.x - px, p.z - pz), d = Math.hypot(p.x - px, p.z - pz);
      const gs = Math.max(30, windTriangle(brg, tas * MS2KT, w.windFrom, w.windKt).gs * KT2MS);
      cum += d / gs; px = p.x; pz = p.z;
      const act = h.navActive() && i === R.active;
      return `<tr${i < R.active && h.navActive() ? ' style="opacity:.45"' : ''}><td>${act ? '▶' : ''}WP${i + 1}</td><td>${gridRef(m, p.x, p.z)}</td><td>${fmtHdg(brg)}°</td>
        <td>${fmtKm(d)}</td><td>${fmtMS(cum)}</td><td class="x" data-del="${i}">✕</td></tr>`;
    }).join('');
    $('chart-route').innerHTML = `
      <div class="note">ROUTE — ${R.pts.length ? R.pts.length + ' waypoint(s)' : 'no waypoints yet'}. Use the WAYPOINT tool on the map, or type a grid:</div>
      <div><input id="wp-grid" placeholder="e.g. 372 418" inputmode="numeric"> <button class="btn" id="wp-add">ADD</button></div>
      <div class="note" id="wp-msg"></div>
      ${R.pts.length ? `<table class="log"><tr><th>WP</th><th>GRID</th><th>BRG</th><th>KM</th><th>ETE</th><th></th></tr>${rows}</table>` : ''}
      <div>
        <button class="btn ${h.navActive() ? 'on' : ''}" id="wp-fly">${h.navActive() ? 'NAV ENGAGED (F)' : 'FLY ROUTE (F)'}</button>
        <button class="btn" id="wp-end">AT END: ${R.endOrbit ? 'ORBIT' : 'HOLD HDG'}</button>
        <button class="btn" id="wp-clear">CLEAR ROUTE</button>
      </div>`;
    const inp = $('wp-grid');
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') $('wp-add').click(); });
    $('wp-add').onclick = () => {
      const p = parseGrid(m, inp.value);
      if (!p) { $('wp-msg').textContent = 'Enter 6 figures: 3 east, 3 north (e.g. 372 418).'; return; }
      h.addWaypoint(p.x, p.z); this.renderRoute(); this.redraw();
    };
    $('wp-fly').onclick = () => { h.flyRoute(); this.renderRoute(); this.redraw(); };
    $('wp-end').onclick = () => { R.endOrbit = !R.endOrbit; this.renderRoute(); };
    $('wp-clear').onclick = () => { h.clearRoute(); this.renderRoute(); this.redraw(); };
    $('chart-route').querySelectorAll('[data-del]').forEach(el => { el.onclick = () => { h.removeWaypoint(+el.dataset.del); this.renderRoute(); this.redraw(); }; });
  },

  /* ---------------- Report panel ---------------- */
  isReportOpen() { return !$('report').classList.contains('hidden'); },
  toggleReport() { if (this.isReportOpen()) $('report').classList.add('hidden'); else { this.renderReport(); $('report').classList.remove('hidden'); } },
  hideReport() { $('report').classList.add('hidden'); },
  renderReport() {
    const m = this.mission, h = this.host, st = h.tasksStatus();
    const rows = m.tasks.map(t => {
      if (t === 'track') return `<div class="task"><div class="tt">TRACK</div>${esc(st.track)}</div>`;
      if (t === 'classify') return `<div class="task"><div class="tt">IDENTIFY</div>${esc(st.classify)}</div>`;
      if (t === 'count') return `<div class="task"><div class="tt">COUNT — ${esc(m.count.name)}</div>
        Vehicles inside the walls: <input id="rp-count" type="number" min="0" max="30" value="${h.report.count ?? ''}">
        <button class="btn" id="rp-count-send">REPORT</button> <span class="note">${h.report.count != null ? 'Reported: ' + h.report.count : ''}</span></div>`;
      if (t === 'emitter') return `<div class="task"><div class="tt">EMITTER — ${esc(m.emitter.callsign)}</div>
        ${st.emitter}<br><button class="btn" id="rp-fix">PLACE FIX ON MAP</button>
        <span class="note">${h.fix ? 'Fix at grid ' + gridRef(m, h.fix.x, h.fix.z) : 'No fix yet'}</span></div>`;
      return '';
    }).join('');
    $('report').innerHTML = `<h2>REPORT — ${esc(m.nai.name)}</h2>
      <div class="note">Clock ${fmtClock(h.clock())} · on station ${fmtMS(h.missionTime())} of ${Math.round(m.onStation / 60)}:00</div>
      ${rows}
      <div style="margin-top:8px"><button class="btn primary" id="rp-end">END MISSION — RTB</button> <button class="btn" id="rp-close">CLOSE [E]</button></div>`;
    const cs = $('rp-count-send');
    if (cs) cs.onclick = () => { const v = parseInt($('rp-count').value, 10); if (!isNaN(v)) { h.report.count = v; this.renderReport(); } };
    const rf = $('rp-fix'); if (rf) rf.onclick = () => { this.setTool('emitter'); this.openChart(); };
    $('rp-end').onclick = () => h.endMission();
    $('rp-close').onclick = () => this.hideReport();
    $('report').querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => e.stopPropagation()));
  },

  /* ---------------- Debrief ---------------- */
  showDebrief(m, res) {
    $('db-sub').textContent = `TASKING ${m.id} — ${m.nai.name} — ${BIOMES[m.biome].name}`;
    const rows = res.lines.map(l => `<tr><td class="l"><b>${esc(l.task)}</b></td><td class="l ${l.cls}">${esc(l.result)}</td><td>${l.score}</td></tr>`).join('');
    $('db-stats').innerHTML = `
      <h2>RESULT</h2>
      <div class="result-big ${res.cls}">${esc(res.title)}</div>
      <p>${esc(res.text)}</p>
      <table class="log"><tr><th>TASK</th><th>ASSESSMENT</th><th>SCORE</th></tr>${rows}</table>
      <h3>IDENTIFICATION DETAIL</h3>
      <table class="log">
        <tr><th></th><th>TAGGED CORRECTLY</th><th>MIS-TAGGED</th></tr>
        <tr><td class="l">Friendly patrol</td><td>${res.cls2.friendlyCorrect} / ${res.cls2.friendlyTotal}</td><td>${res.cls2.friendlyWrong}</td></tr>
        <tr><td class="l">Civilians</td><td>${res.cls2.civCorrect}</td><td>${res.cls2.civWrong}</td></tr>
        <tr><td class="l">Vehicle of interest</td><td>${res.cls2.poiTagged ? 'yes' : 'no'}</td><td>${res.cls2.decoyTagged ? 'look-alike tagged as VOI' : '—'}</td></tr>
      </table>
      ${res.comms && res.comms.items.length ? `<h3>SUPPORT TO GROUND UNITS</h3>
      <table class="log"><tr><th>TIME</th><th>UNIT</th><th>REQUEST</th><th>OUTCOME</th><th>SCORE</th></tr>
      ${res.comms.items.map(c => `<tr><td>${fmtHM(c.clock)}</td><td>${esc(c.unit)}</td><td class="l">${esc(c.title)}</td><td class="l ${c.cls}">${esc(c.outcome)}</td><td>${c.score} / ${c.max}</td></tr>`).join('')}
      </table>` : ''}
      <div class="note">Time on station ${fmtMS(res.time)}. Wind actual ${fmtHdg(m.weather.actual.windFrom)}° / ${Math.round(m.weather.actual.windKt)} kt.</div>`;
    const c = $('db-canvas');
    const inMap = (p) => p.x > m.map.x0 && p.x < m.map.x0 + m.map.size && p.z > m.map.z0 && p.z < m.map.z0 + m.map.size;
    const [x0, z0, x1, z1] = areaBounds(m, res.extentPts.filter(inMap));
    drawChart(c.getContext('2d'), this.chart, m, fitView(this.chart, m, c.width, c.height, x0, z0, x1, z1, 16), this.layersFor('debrief'));
    $('debrief').classList.remove('hidden');
  },
  hideDebrief() { $('debrief').classList.add('hidden'); },
};

/**
 * Score the mission. R holds what the engine measured:
 *   end, time, poi {moving, seen, tagged, decoyTagged}, cls {...}, count {reported, truth},
 *   emitter {fix, truth, bearings}
 */
function evaluateMission(m, R) {
  const lines = [];
  let total = 0, max = 0;
  const add = (task, result, score, of) => {
    const cls = score >= of * 0.7 ? 'good' : score >= of * 0.4 ? 'mid' : 'bad';
    lines.push({ task, result, score: `${Math.round(score)} / ${of}`, cls }); total += score; max += of;
  };
  // TRACK
  {
    const p = R.poi, frac = p.moving > 1 ? p.seen / p.moving : 0;
    let s = 30 * frac + (p.tagged ? 10 : 0) - (p.decoyTagged ? 10 : 0);
    let txt = p.moving < 1 ? 'The vehicle never left the compound while you were on station.'
      : `Eyes on for ${Math.round(frac * 100)}% of its movement (${fmtMS(p.seen)} of ${fmtMS(p.moving)}).`;
    txt += p.tagged ? ' Correctly identified.' : ' Never tagged as the vehicle of interest.';
    if (p.decoyTagged) txt += ' The look-alike (no blue cover) was tagged as the VOI.';
    add('TRACK', txt, clamp(s, 0, 40), 40);
  }
  // CLASSIFY
  {
    const c = R.cls;
    const s = 25 * (c.friendlyCorrect / c.friendlyTotal) - 8 * c.friendlyWrong - 3 * c.civWrong + Math.min(5, c.civCorrect);
    let txt = `${c.friendlyCorrect} of ${c.friendlyTotal} patrol vehicles tagged friendly.`;
    if (c.friendlyWrong) txt += ` ${c.friendlyWrong} friendly vehicle(s) tagged as something else.`;
    if (c.civWrong) txt += ` ${c.civWrong} civilian(s) tagged unknown or as the VOI.`;
    if (c.civCorrect) txt += ` ${c.civCorrect} civilian(s) correctly identified.`;
    add('IDENTIFY', txt, clamp(s, 0, 30), 30);
  }
  if (m.count) {
    const r = R.count;
    let s, txt;
    if (r.reported == null) { s = 0; txt = 'No count was reported.'; }
    else { const err = Math.abs(r.reported - r.truth); s = err === 0 ? 15 : err === 1 ? 8 : 0; txt = `Reported ${r.reported}; actual ${r.truth}.`; }
    add('COUNT', txt, s, 15);
  }
  if (m.emitter) {
    const e = R.emitter;
    let s, txt;
    if (!e.fix) { s = 0; txt = `No fix placed (${e.bearings} line(s) of bearing taken).`; }
    else {
      const err = Math.hypot(e.fix.x - e.truth.x, e.fix.z - e.truth.z);
      s = err < 300 ? 20 : err < 800 ? 15 : err < 2000 ? 8 : 2;
      txt = `Fix ${err < 1000 ? Math.round(err) + ' m' : fmtKm(err) + ' km'} from the true location, from ${e.bearings} line(s) of bearing.`;
    }
    add('EMITTER', txt, s, 20);
  }
  if (R.comms && R.comms.items.length) {
    const C = R.comms, got = C.items.reduce((a, c) => a + c.score, 0), of = C.items.reduce((a, c) => a + c.max, 0);
    const answered = C.items.filter(c => c.correct).length;
    let txt = `${answered} of ${C.items.length} requests answered correctly. Average time to acknowledge ${C.avgAck == null ? '—' : fmtMS(C.avgAck)}.`;
    if (C.coverage != null) txt += ` Watch coverage when asked: ${Math.round(C.coverage * 100)}%.`;
    if (C.ignored) txt += ` ${C.ignored} call(s) went unanswered.`;
    const scaled = of ? got / of * 50 : 0;
    add('GROUND SUPPORT', txt, scaled, 50);
  }
  const pct = max ? total / max : 0;
  let title, cls, text;
  if (R.end === 'crash') { title = 'AIRCRAFT LOST'; cls = 'bad'; text = 'The aircraft struck the ground. Keep the autopilot engaged while you work the sensor.'; }
  else if (pct >= 0.85) { title = 'OUTSTANDING'; cls = 'good'; text = 'Tasking fully met. The ground picture you passed was accurate and complete.'; }
  else if (pct >= 0.7) { title = 'TASKING MET'; cls = 'good'; text = 'The main questions were answered. A few gaps in coverage or identification.'; }
  else if (pct >= 0.45) { title = 'PARTIALLY MET'; cls = 'mid'; text = 'Useful information, but significant gaps. Review where you lost the picture.'; }
  else { title = 'TASKING NOT MET'; cls = 'bad'; text = 'Little of the tasking was answered. Re-fly and set up an orbit early.'; }
  return { comms: R.comms, title, cls, text: `${text} Score ${Math.round(total)} / ${max}.`, lines, cls2: { ...R.cls, poiTagged: R.poi.tagged, decoyTagged: R.poi.decoyTagged }, time: R.time, extentPts: R.extentPts || [] };
}

/* end of isr-core-2.js */
