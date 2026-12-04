/* ISR Simulator — by Gary Langley — part 3 of 5 (isr-engine-1.js). Loaded in order by index.html; all parts share one global scope. */
/* ##########################################################################
   ###                        ENGINE (Three.js)                           ###
   ########################################################################## */
/* THREE is loaded by the small loader in index.html and shared as a global. */

/* ==========================================================================
   E1 — RENDERER, SCENE, SKY, FOG, LIGHTS
   ========================================================================== */
// Radial fog (distance from camera, not view depth) so the screen edges fog
// the same as the centre and the edge of the loaded world never shows.
THREE.ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  vFogDepth = length( mvPosition.xyz );
#endif`;

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, CFG.MAX_PIXEL_RATIO));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 1.5, 60000);

const COL = {
  zenith: new THREE.Color(0x3b6aa3),
  horizon: new THREE.Color(0xbac8d4),   // also the fog colour -> seamless horizon
  sun: new THREE.Color(0xfff0d6),
};
scene.fog = new THREE.Fog(COL.horizon, 1500, 21000);
scene.background = COL.horizon;

// Direction TOWARD the sun (mid-morning, from the south-east).
const SUN_DIR = new THREE.Vector3(0.45, 0.72, 0.52).normalize();

function makeSkyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uZenith: { value: COL.zenith }, uHorizon: { value: COL.horizon }, uSun: { value: COL.sun }, uSunDir: { value: SUN_DIR } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uZenith, uHorizon, uSun, uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.5));
        float s = max(dot(d, uSunDir), 0.0);
        col += uSun * (pow(s, 900.0) * 6.0 + pow(s, 12.0) * 0.22);
        col = mix(col, uHorizon, smoothstep(0.0, -0.02, h));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
  });
}
const sky = new THREE.Mesh(new THREE.SphereGeometry(40000, 32, 16), makeSkyMaterial());
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), makeSkyMaterial()));
const ENV_MAP = pmrem.fromScene(envScene, 0.02, 0.1, 100).texture;

const hemi = new THREE.HemisphereLight(0xc4d8ee, 0x5d5a44, 1.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight(COL.sun, 3.0);
sun.castShadow = true;
sun.shadow.mapSize.set(CFG.SHADOW_MAP, CFG.SHADOW_MAP);
const SC = 30;
Object.assign(sun.shadow.camera, { left: -SC, right: SC, top: SC, bottom: -SC, near: 1, far: 3000 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

/* ==========================================================================
   E2 — CHUNK STREAMING
   --------------------------------------------------------------------------
   The world is 8 x 8 chunks of 15 km. Chunks near the aircraft (or near a
   point we want to photograph) are requested from the worker pool; finished
   worker results are turned into meshes a few per frame; far chunks are
   evicted when the cache is full. Each chunk is placed at the copy of itself
   nearest the focus point, so the periodic world wraps invisibly.
   ========================================================================== */
const Chunks = (() => {
  const C = CFG.CHUNK, W = CFG.WORLD, N = CFG.NCH, S = CFG.SEG, N1 = S + 1, CELL = C / S;
  const entries = new Map();
  const readyQueue = [];
  let tick = 0;

  // Shared geometry/materials for instanced scenery.
  const coneGeo = new THREE.ConeGeometry(1, 1, 5); coneGeo.translate(0, 0.5, 0);
  const blobGeo = new THREE.IcosahedronGeometry(1, 0); blobGeo.translate(0, 0.9, 0);
  const treeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
  const boxGeo = new THREE.BoxGeometry(1, 1, 1); boxGeo.translate(0, 0.5, 0);
  const roofGeo = (() => {   // gable roof prism: base 1x1 at y=0, ridge along X at y=1
    const v = [-0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0, -0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0,
      0.5, 0, -0.5, -0.5, 0, -0.5, -0.5, 1, 0, 0.5, 0, -0.5, -0.5, 1, 0, 0.5, 1, 0,
      0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 1, 0, -0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 1, 0];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.computeVertexNormals();
    return g;
  })();
  const bldMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true });
  const UP = new THREE.Vector3(0, 1, 0);
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Color();

  const keyOf = (cx, cz) => cz * N + cx;
  const mod = (a) => ((a % N) + N) % N;

  /** Ask for every chunk within `radius` of (x, z). Returns their keys. */
  function request(x, z, radius, prioBase = 0) {
    const keys = [];
    const i0 = Math.floor((x - radius) / C), i1 = Math.floor((x + radius) / C);
    const j0 = Math.floor((z - radius) / C), j1 = Math.floor((z + radius) / C);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = Math.max(i * C - x, 0, x - (i + 1) * C), dz = Math.max(j * C - z, 0, z - (j + 1) * C);
        const dist = Math.hypot(dx, dz);
        if (dist > radius) continue;
        const cx = mod(i), cz = mod(j), key = keyOf(cx, cz), prio = prioBase + dist;
        keys.push(key);
        let e = entries.get(key);
        if (!e) {
          e = { key, cx, cz, state: 'queued', wanted: tick };
          entries.set(key, e);
          e.job = Pool.run({ type: 'chunk', cx, cz }, prio);
          e.job.promise.then(res => {
            if (e.state === 'dead') return;
            e.res = res; e.state = 'loaded'; readyQueue.push(e);
          }).catch(err => console.error('chunk failed', err));
        } else {
          e.wanted = tick;
          if (e.state === 'queued') e.job.priority = Math.min(e.job.priority, prio);
        }
      }
    }
    return keys;
  }

  /** Turn worker output into meshes. */
  function build(e) {
    const r = e.res;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(r.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(r.nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    geo.computeBoundingSphere();
    const tex = new THREE.DataTexture(r.tex, CFG.TEX, CFG.TEX, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = MAX_ANISO;
    tex.needsUpdate = true;
    const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.96, metalness: 0 }));
    terrain.receiveShadow = true;
    const g = new THREE.Group();
    g.add(terrain);

    // Trees: record [x,y,z,w,h,rot,r,g,b,type]
    const tr = r.trees, nT = tr.length / 10;
    let nCone = 0; for (let i = 0; i < nT; i++) if (tr[i * 10 + 9] === 0) nCone++;
    const cones = new THREE.InstancedMesh(coneGeo, treeMat, Math.max(nCone, 1));
    const blobs = new THREE.InstancedMesh(blobGeo, treeMat, Math.max(nT - nCone, 1));
    let ic = 0, ib = 0;
    for (let i = 0; i < nT; i++) {
      const o = i * 10, w = tr[o + 3], h = tr[o + 4];
      _p.set(tr[o], tr[o + 1], tr[o + 2]);
      _q.setFromAxisAngle(UP, tr[o + 5]);
      _s.set(w, h, w);
      _m.compose(_p, _q, _s);
      _c.setRGB(tr[o + 6], tr[o + 7], tr[o + 8]);
      if (tr[o + 9] === 0) { cones.setMatrixAt(ic, _m); cones.setColorAt(ic, _c); ic++; }
      else { blobs.setMatrixAt(ib, _m); blobs.setColorAt(ib, _c); ib++; }
    }
    cones.count = ic; blobs.count = ib;

    // Buildings: record [x,y,z,rot,len,depth,height,roofH,wallHex,roofHex]
    const b = r.buildings, nB = b.length / 10;
    let nRoof = 0; for (let i = 0; i < nB; i++) if (b[i * 10 + 7] > 0) nRoof++;
    const walls = new THREE.InstancedMesh(boxGeo, bldMat, Math.max(nB, 1));
    const roofs = new THREE.InstancedMesh(roofGeo, bldMat, Math.max(nRoof, 1));
    let ir = 0;
    for (let i = 0; i < nB; i++) {
      const o = i * 10, x = b[o], y = b[o + 1], z = b[o + 2], w = b[o + 4], d = b[o + 5], h = b[o + 6], rh = b[o + 7];
      _q.setFromAxisAngle(UP, b[o + 3]);
      _p.set(x, y, z); _s.set(w, h, d);
      walls.setMatrixAt(i, _m.compose(_p, _q, _s));
      walls.setColorAt(i, _c.setHex(b[o + 8]));
      if (rh > 0) {
        _p.set(x, y + h, z); _s.set(w * 1.08, rh, d * 1.15);
        roofs.setMatrixAt(ir, _m.compose(_p, _q, _s));
        roofs.setColorAt(ir, _c.setHex(b[o + 9]));
        ir++;
      }
    }
    walls.count = nB; roofs.count = ir;
    [cones, blobs, walls, roofs].forEach(im => {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.receiveShadow = true;
      if (im.count > 0) g.add(im); else im.dispose();
    });

    scene.add(g);
    e.group = g; e.heights = r.heights; e.res = null; e.state = 'ready';
  }

  function processReady(max) {
    for (let n = 0; n < max && readyQueue.length; n++) {
      const e = readyQueue.shift();
      if (e.state === 'loaded') build(e);
    }
  }

  function dispose(e) {
    if (e.group) {
      scene.remove(e.group);
      e.group.traverse(o => {
        if (o.isInstancedMesh) o.dispose();
        else if (o.isMesh) { o.geometry.dispose(); o.material.map.dispose(); o.material.dispose(); }
      });
    }
    e.state = 'dead';
    entries.delete(e.key);
  }

  /** Drop the least-recently-wanted chunks when over budget. */
  function evict() {
    if (entries.size <= CFG.MAX_CHUNKS) return;
    const cand = [...entries.values()].filter(e => e.state === 'ready' && e.wanted < tick - 3).sort((a, b) => a.wanted - b.wanted);
    while (entries.size > CFG.MAX_CHUNKS && cand.length) dispose(cand.shift());
  }

  /** Position each chunk at its copy nearest (fx, fz); hide those beyond visR. */
  function place(fx, fz, visR) {
    for (const e of entries.values()) {
      if (e.state !== 'ready') continue;
      const ux = e.cx * C + W * Math.round((fx - (e.cx * C + C / 2)) / W);
      const uz = e.cz * C + W * Math.round((fz - (e.cz * C + C / 2)) / W);
      e.group.position.set(ux, 0, uz);
      const dx = Math.max(ux - fx, 0, fx - (ux + C)), dz = Math.max(uz - fz, 0, fz - (uz + C));
      e.group.visible = Math.hypot(dx, dz) < visR;
    }
  }

  /** Height of the rendered terrain (falls back to the analytic function). */
  function heightAt(x, z) {
    const wx = wrapW(x), wz = wrapW(z);
    const cx = Math.min(N - 1, Math.floor(wx / C)), cz = Math.min(N - 1, Math.floor(wz / C));
    const e = entries.get(keyOf(cx, cz));
    if (!e || e.state !== 'ready') return sampleT(x, z).h;
    const gx = clamp((wx - cx * C) / CELL, 0, S - 1e-4), gz = clamp((wz - cz * C) / CELL, 0, S - 1e-4);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz, H = e.heights;
    const ha = H[iz * N1 + ix], hb = H[(iz + 1) * N1 + ix], hc = H[(iz + 1) * N1 + ix + 1], hd = H[iz * N1 + ix + 1];
    if (fx + fz <= 1) return ha + (hd - ha) * fx + (hb - ha) * fz;
    return hc + (hb - hc) * (1 - fx) + (hd - hc) * (1 - fz);
  }

  /** Throw away every chunk (used when switching region). */
  function reset() {
    for (const e of [...entries.values()]) { if (e.state === 'ready') dispose(e); else { e.state = 'dead'; entries.delete(e.key); } }
    readyQueue.length = 0;
  }
  const allReady = (keys) => keys.every(k => entries.get(k) && entries.get(k).state === 'ready');
  const progress = (keys) => keys.filter(k => entries.get(k) && entries.get(k).state === 'ready').length;
  return { request, processReady, evict, place, heightAt, allReady, progress, reset, nextTick: () => ++tick };
})();

const surfaceHeight = (x, z) => Math.max(Chunks.heightAt(x, z), CFG.WATER_LEVEL);

/* ==========================================================================
   E3 — WATER
   ========================================================================== */
const water = new THREE.Mesh(
  new THREE.PlaneGeometry(90000, 90000).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x24404e, roughness: 0.12, metalness: 0, envMap: ENV_MAP, envMapIntensity: 0.9 })
);
water.position.y = CFG.WATER_LEVEL;
water.receiveShadow = true;
scene.add(water);

/* ==========================================================================
   E4 — CLOUDS (configured from the mission weather)
   --------------------------------------------------------------------------
   Low-poly cumulus clusters (flat bases, towering middles) between the
   forecast base and tops, plus optional thin high cirrus. They drift with
   the ACTUAL wind and wrap around the aircraft.
   ========================================================================== */
const Clouds = (() => {
  const puffGeo = new THREE.IcosahedronGeometry(1, 1);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 1, metalness: 0, flatShading: true, emissive: 0x8d9bb0, emissiveIntensity: 0.38,
  });
  let mesh = null, clusters = [], puffs = [];
  const wind = new THREE.Vector3(), drift = new THREE.Vector3();
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3();
  const F = CFG.CLOUD_FIELD, HALF = F / 2;
  const wrapC = (val, c) => c + ((((val - c + HALF) % F) + F) % F) - HALF;

  function configure(weather, seed) {
    if (mesh) { scene.remove(mesh); mesh.dispose(); }
    clusters = []; puffs = []; drift.set(0, 0, 0);
    const rng = mulberry32(seed);
    const base = weather.baseFt / M2FT, tops = weather.topsFt / M2FT, thick = tops - base;
    const n = Math.round(CFG.CLOUD_MAX * clamp(weather.cover / 0.65, 0.1, 1));
    for (let i = 0; i < n; i++) {
      const R = 220 + rng() * 380;
      clusters.push({ base: new THREE.Vector3((rng() - 0.5) * F, base, (rng() - 0.5) * F), pos: new THREE.Vector3(), R, thick, cum: true });
      // Flat-bottomed base layer.
      const nb = 4 + Math.floor(rng() * 4);
      for (let k = 0; k < nb; k++) {
        const r = R * (0.35 + rng() * 0.3), a = rng() * Math.PI * 2, dd = rng() * R * 0.7;
        puffs.push({ c: i, off: new THREE.Vector3(Math.cos(a) * dd, r * 0.28, Math.sin(a) * dd), scale: new THREE.Vector3(r * 1.2, r * 0.3, r) });
      }
      // Towering middle reaching toward the tops.
      const layers = Math.max(1, Math.round(thick / 320 * (0.5 + rng() * 0.6)));
      for (let k = 1; k <= layers; k++) {
        const t = k / (layers + 0.5), r = R * (0.55 - t * 0.3) * (0.8 + rng() * 0.4);
        puffs.push({ c: i, off: new THREE.Vector3((rng() - 0.5) * R * 0.4, thick * t, (rng() - 0.5) * R * 0.4), scale: new THREE.Vector3(r, Math.min(r * 0.8, thick / layers), r) });
      }
    }
    if (weather.cirrus) {
      for (let i = 0; i < 40; i++) {
        const ci = clusters.length;
        clusters.push({ base: new THREE.Vector3((rng() - 0.5) * F, 7400 + rng() * 300, (rng() - 0.5) * F), pos: new THREE.Vector3(), cum: false });
        for (let k = 0; k < 3; k++) puffs.push({ c: ci, off: new THREE.Vector3((rng() - 0.5) * 1500, 0, (rng() - 0.5) * 800), scale: new THREE.Vector3(700 + rng() * 600, 25, 300 + rng() * 300) });
      }
    }
    mesh = new THREE.InstancedMesh(puffGeo, mat, Math.max(puffs.length, 1));
    mesh.count = puffs.length;
    mesh.frustumCulled = false;
    const col = new THREE.Color();
    puffs.forEach((p, i) => mesh.setColorAt(i, col.setScalar(0.92 + rng() * 0.08)));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    scene.add(mesh);
    setWind(weather.actual);
  }
  function setWind(w) {
    const v = w.windKt * KT2MS, from = w.windFrom * D2R;
    wind.set(-Math.sin(from) * v, 0, Math.cos(from) * v);   // blows TOWARD from+180°
  }
  function update(dt, centre) {
    if (!mesh) return;
    drift.addScaledVector(wind, dt);
    for (const c of clusters) c.pos.set(wrapC(c.base.x + drift.x, centre.x), c.base.y, wrapC(c.base.z + drift.z, centre.z));
    puffs.forEach((p, i) => { _v.copy(clusters[p.c].pos).add(p.off); mesh.setMatrixAt(i, _m.compose(_v, _q, p.scale)); });
    mesh.instanceMatrix.needsUpdate = true;
  }
  /** Does any cumulus cluster block the line of sight from a to b? (each cluster ~ an ellipsoid) */
  function blocked(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, L2 = dx * dx + dy * dy + dz * dz;
    for (const c of clusters) {
      if (!c.cum) continue;
      const cy = c.pos.y + c.thick * 0.35, ry = Math.max(c.thick * 0.55, 150), rr = c.R * 0.75;
      // Scale y so the ellipsoid becomes a sphere of radius rr, then segment-sphere test.
      const k = rr / ry;
      const ox = c.pos.x - ax, oy = (cy - ay) * k, oz = c.pos.z - az, ddx = dx, ddy = dy * k, ddz = dz;
      const L2s = ddx * ddx + ddy * ddy + ddz * ddz;
      const t = clamp((ox * ddx + oy * ddy + oz * ddz) / L2s, 0, 1);
      const px = ddx * t - ox, py = ddy * t - oy, pz = ddz * t - oz;
      if (px * px + py * py + pz * pz < rr * rr) return true;
    }
    void L2;
    return false;
  }
  return { configure, update, wind, blocked, setVisible: (v) => { if (mesh) mesh.visible = v; } };
})();


/* ==========================================================================
   E5 — AIRCRAFT MODEL (King Air-style twin turboprop with a sensor ball)
   --------------------------------------------------------------------------
   Built from primitives at roughly real scale: length ~14 m, span ~17.6 m.
   Nose points to -Z, up is +Y. Generic grey, no markings (fictional).
   ========================================================================== */
function mirrorX(geo) {
  const g = geo.clone();
  g.scale(-1, 1, 1);
  if (g.index) {
    const a = g.index.array;
    for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
  } else {
    for (const name in g.attributes) {
      const attr = g.attributes[name], arr = attr.array, sz = attr.itemSize;
      for (let tri = 0; tri < attr.count; tri += 3) for (let c = 0; c < sz; c++) {
        const i1 = (tri + 1) * sz + c, i2 = (tri + 2) * sz + c, t = arr[i1]; arr[i1] = arr[i2]; arr[i2] = t;
      }
    }
  }
  g.computeVertexNormals();
  return g;
}
/** Tapered flying surface half: span along +X, chord along +Z (aft). */
function makeFlyingSurface(span, rootChord, tipChord, sweep, thick) {
  const sh = new THREE.Shape();
  sh.moveTo(0, 0); sh.lineTo(span, sweep);
  sh.quadraticCurveTo(span + tipChord * 0.25, sweep + tipChord * 0.5, span, sweep + tipChord);
  sh.lineTo(0, rootChord); sh.lineTo(0, 0);
  const g = new THREE.ExtrudeGeometry(sh, { depth: thick, bevelEnabled: true, bevelThickness: thick * 0.3, bevelSize: thick * 0.3, bevelSegments: 1, curveSegments: 5 });
  g.rotateX(Math.PI / 2); g.translate(0, thick / 2, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) * (1 - 0.45 * clamp(p.getX(i) / span, 0, 1)));
  g.computeVertexNormals();
  return g;
}
function latheZ(profile, segments) {
  const g = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments);
  g.rotateX(Math.PI / 2);
  return g;
}

function buildTwin() {
  const root = new THREE.Group();
  const PAINT = new THREE.MeshStandardMaterial({ color: 0x9aa0a4, roughness: 0.55, metalness: 0.25, envMap: ENV_MAP, envMapIntensity: 0.6 });
  const DARK = new THREE.MeshStandardMaterial({ color: 0x2b2d2f, roughness: 0.5, metalness: 0.4, envMap: ENV_MAP, envMapIntensity: 0.4 });
  const GLASS = new THREE.MeshStandardMaterial({ color: 0x1c2a33, roughness: 0.05, metalness: 0.8, envMap: ENV_MAP, envMapIntensity: 1.4 });
  const PROP = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.5, metalness: 0.3 });
  const DISC = new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = root) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m;
  };
  // Fuselage.
  const fus = add(latheZ([[0.02, -7.1], [0.34, -6.95], [0.58, -6.5], [0.78, -5.8], [0.88, -4.8], [0.9, -3.2], [0.9, 2.0],
    [0.82, 3.4], [0.64, 4.9], [0.42, 6.1], [0.2, 6.9], [0.02, 7.1]], 16), PAINT);
  fus.scale.set(0.95, 1.08, 1);
  // Windscreen and cabin windows.
  const ws = add(new THREE.SphereGeometry(0.7, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), GLASS, 0, 0.42, -5.0);
  ws.scale.set(1.05, 0.55, 1.2);
  for (const sx of [-1, 1]) for (let i = 0; i < 5; i++) add(new THREE.BoxGeometry(0.04, 0.32, 0.38), GLASS, sx * 0.86, 0.25, -3.4 + i * 1.0);
  // Wings with dihedral, nacelles and four-blade propellers.
  const wingR = makeFlyingSurface(8.4, 2.3, 1.0, 0.3, 0.34), wingL = mirrorX(wingR);
  const propellers = [];
  for (const side of [-1, 1]) {
    const wing = new THREE.Group();
    wing.position.set(side * 0.5, -0.45, -1.3);
    wing.rotation.z = side * 6 * D2R;
    root.add(wing);
    add(side > 0 ? wingR : wingL, PAINT, 0, 0, 0, wing);
    const ex = 2.6, zLE = 0.3 * ex / 8.4;
    const nac = new THREE.Group(); nac.position.set(side * ex, 0.05, zLE - 2.0); wing.add(nac);
    add(latheZ([[0.0, 0.0], [0.28, 0.05], [0.42, 0.4], [0.45, 1.2], [0.42, 2.6], [0.3, 3.8], [0.02, 4.4]], 14), PAINT, 0, 0, 0, nac);
    add(new THREE.BoxGeometry(0.12, 0.12, 0.5), DARK, side * 0.42, 0.1, 1.0, nac);   // exhaust stack
    const sp = add(new THREE.ConeGeometry(0.17, 0.45, 10), DARK, 0, 0, -0.2, nac); sp.rotation.x = -Math.PI / 2;
    const prop = new THREE.Group(); prop.position.z = -0.05; nac.add(prop);
    for (let b = 0; b < 4; b++) {
      const bl = new THREE.Group(); bl.rotation.z = b * Math.PI / 2; prop.add(bl);
      add(new THREE.BoxGeometry(0.16, 1.1, 0.04), PROP, 0, 0.68, 0, bl).rotation.y = 0.3;
    }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.25, 28), DISC); disc.position.z = -0.06; nac.add(disc);
    propellers.push({ prop });
  }
  // T-tail.
  const fin = new THREE.Shape();
  fin.moveTo(3.6, 0.7); fin.lineTo(5.6, 0.95); fin.quadraticCurveTo(6.5, 1.4, 6.9, 2.5); fin.lineTo(7.25, 2.95);
  fin.lineTo(7.9, 2.95); fin.lineTo(7.6, 0.6); fin.lineTo(3.6, 0.7);
  const finGeo = new THREE.ExtrudeGeometry(fin, { depth: 0.18, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 1, curveSegments: 6 });
  finGeo.rotateY(-Math.PI / 2); finGeo.translate(0.09, 0, 0);
  add(finGeo, PAINT);
  const stab = makeFlyingSurface(2.9, 1.3, 0.75, 0.45, 0.14);
  add(stab, PAINT, 0.08, 2.95, 6.5); add(mirrorX(stab), PAINT, -0.08, 2.95, 6.5);
  for (const sx of [-1, 1]) { const st = add(new THREE.BoxGeometry(0.05, 0.45, 1.2), PAINT, sx * 0.35, -0.55, 5.8); st.rotation.z = sx * 0.6; }
  // Mission equipment: belly sensor ball, SATCOM dome, blade antennas.
  add(new THREE.CylinderGeometry(0.16, 0.2, 0.25, 12), DARK, 0, -0.95, 1.2);
  const ball = add(new THREE.SphereGeometry(0.33, 16, 12), new THREE.MeshStandardMaterial({ color: 0x3c4044, roughness: 0.4, metalness: 0.5 }), 0, -1.25, 1.2);
  add(new THREE.CircleGeometry(0.13, 16), GLASS, 0, -1.3, 0.89).rotation.x = Math.PI * 0.85;
  const dome = add(new THREE.SphereGeometry(0.5, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), PAINT, 0, 0.88, 0.6);
  dome.scale.set(0.9, 0.42, 1.8);
  for (const [y, z, rx] of [[1.0, -2.2, 0.3], [1.0, 3.0, 0.3], [-1.0, -2.8, -0.3], [-0.95, 3.6, -0.3]])
    add(new THREE.BoxGeometry(0.04, 0.35, 0.22), DARK, 0, y, z).rotation.x = rx;
  root.userData.propellers = propellers;
  root.userData.discMaterial = DISC;
  root.userData.ball = ball;
  return root;
}
const aircraft = new THREE.Group();
aircraft.rotation.order = 'YXZ';
const b17 = buildTwin();   // (name kept from earlier phases; this is the twin)
aircraft.add(b17);
scene.add(aircraft);

/* ==========================================================================
   E6 — FLIGHT MODEL (+ wind, heading-hold and orbit autopilot)
   --------------------------------------------------------------------------
   Same point-mass model as before, retuned for a light twin turboprop.
   The orbit mode flies a circle around a ground point, correcting for wind
   so the ground track stays round (as a GPS-coupled autopilot would).
   ========================================================================== */
const FM = {
  G: 9.81, MAX_THRUST_ACC: 3.0, VMAX_LEVEL: 145, STALL_SPEED: 46,
  MAX_BANK: 35 * D2R, ROLL_RATE: 22 * D2R, MAX_PITCH_RATE: 6 * D2R,
  PITCH_UP_LIMIT: 18 * D2R, PITCH_DOWN_LIMIT: -25 * D2R,
  THROTTLE_RATE: 0.4, SPOOL_TIME: 1.2,
  AP_MAX_BANK: 25 * D2R, AP_HDG_RATE: 6 * D2R, AP_ALT_RATE: 60,
};
FM.DRAG_K = FM.MAX_THRUST_ACC / (FM.VMAX_LEVEL * FM.VMAX_LEVEL);
const altFactor = (y) => clamp(1 - 0.25 * (y / 10000), 0.5, 1);
const powerFor = (v, y) => clamp((v / FM.VMAX_LEVEL) ** 2 / altFactor(y), 0, 1);

const flight = {
  pos: new THREE.Vector3(), heading: 0, pitch: 0, bank: 0, pitchRate: 0,
  speed: 0, throttle: 0, power: 0, stickPitch: 0, stickRoll: 0, vs: 0, stall: 0, crashed: false,
  gvx: 0, gvz: 0,
  ap: { on: false, mode: 'hdg', hdg: 0, alt: 0, ox: 0, oz: 0, r: 7000 },
};
const _fwd = new THREE.Vector3();

/**
 * Waypoint sequencing for the NAV autopilot: a waypoint counts as passed when
 * within 900 m, or when it falls behind the aircraft within 2.5 km (so a wide
 * turn never circles back for it). After the last one: orbit it or hold heading.
 */
function navStep(f) {
  const R = Game.route, wp = R.pts[R.active];
  if (!wp) { f.ap.mode = 'hdg'; return; }
  const d = Math.hypot(wp.x - f.pos.x, wp.z - f.pos.z);
  const behind = Math.abs(angDiff(bearingDeg(wp.x - f.pos.x, wp.z - f.pos.z), bearingDeg(f.gvx, f.gvz))) > 100;
  if (d > 900 && !(d < 2500 && behind)) return;
  R.active++;
  if (R.active < R.pts.length) { toast(`WP${R.active} PASSED — NAV TO WP${R.active + 1}`); return; }
  if (R.endOrbit) { Object.assign(f.ap, { mode: 'orbit', ox: wp.x, oz: wp.z }); toast(`ROUTE COMPLETE — ORBITING WP${R.active} AT ${fmtKm(f.ap.r)} KM`); }
  else { f.ap.mode = 'hdg'; f.ap.hdg = f.heading; toast('ROUTE COMPLETE — HOLDING HEADING'); }
}

function updateFlight(dt, input) {
  const f = flight;
  if (f.crashed) return;
  f.throttle = clamp(f.throttle + input.throttle * FM.THROTTLE_RATE * dt, 0, 1);
  f.power += (f.throttle - f.power) * (1 - Math.exp(-dt / FM.SPOOL_TIME));
  let targetBank, targetRate;
  if (f.ap.on) {
    if (f.ap.mode === 'nav') navStep(f);
    if (f.ap.mode === 'nav') {
      // Fly direct to the active waypoint, crabbing into the wind so the ground track points at it.
      const wp = Game.route.pts[Game.route.active], w = Game.mission.weather.actual;
      f.ap.hdg = windTriangle(bearingDeg(wp.x - f.pos.x, wp.z - f.pos.z), f.speed * MS2KT, w.windFrom, w.windKt).hdg * D2R;
    } else if (f.ap.mode === 'orbit') {
      // Clockwise orbit: steer along the tangent, pulling in/out on radius error,
      // and crab into the wind so the ground track stays circular.
      const dx = f.pos.x - f.ap.ox, dz = f.pos.z - f.ap.oz, r = Math.hypot(dx, dz);
      const course = bearingDeg(dx, dz) + 90 + clamp((r - f.ap.r) / f.ap.r * 140, -70, 70);
      const w = Game.mission.weather.actual;
      f.ap.hdg = windTriangle(course, f.speed * MS2KT, w.windFrom, w.windKt).hdg * D2R;
    } else {
      f.ap.hdg = (f.ap.hdg + input.roll * FM.AP_HDG_RATE * dt + Math.PI * 2) % (Math.PI * 2);
    }
    f.ap.alt = Math.max(300, f.ap.alt + input.pitch * FM.AP_ALT_RATE * dt);
    const err = Math.atan2(Math.sin(f.ap.hdg - f.heading), Math.cos(f.ap.hdg - f.heading));
    targetBank = clamp(err * 3, -FM.AP_MAX_BANK, FM.AP_MAX_BANK);
    const desVs = clamp((f.ap.alt - f.pos.y) * 0.04, -6, 6);
    const desPitch = Math.asin(clamp(desVs / Math.max(f.speed, 30), -0.3, 0.3));
    targetRate = clamp((desPitch - f.pitch) * 0.9, -FM.MAX_PITCH_RATE, FM.MAX_PITCH_RATE);
    f.stickRoll = targetBank / FM.MAX_BANK; f.stickPitch = 0;
  } else {
    const k = 1 - Math.exp(-dt * 3.5);
    f.stickRoll += (input.roll - f.stickRoll) * k;
    f.stickPitch += (input.pitch - f.stickPitch) * k;
    targetBank = f.stickRoll * FM.MAX_BANK;
    targetRate = f.stickPitch * FM.MAX_PITCH_RATE;
    if (Math.abs(input.pitch) < 0.01) targetRate += -f.pitch * 0.08;
  }
  f.bank += clamp((targetBank - f.bank) * 1.6, -FM.ROLL_RATE, FM.ROLL_RATE) * dt;
  f.pitchRate += (targetRate - f.pitchRate) * (1 - Math.exp(-dt * 2));
  f.stall = clamp((FM.STALL_SPEED - f.speed) / 10, 0, 1);
  if (f.stall > 0) f.pitchRate = lerp(f.pitchRate, -9 * D2R, f.stall * (1 - Math.exp(-dt * 2.5)));
  f.pitch = clamp(f.pitch + f.pitchRate * dt, FM.PITCH_DOWN_LIMIT, FM.PITCH_UP_LIMIT);
  if (f.pitch === FM.PITCH_UP_LIMIT || f.pitch === FM.PITCH_DOWN_LIMIT) f.pitchRate = 0;
  const thrust = FM.MAX_THRUST_ACC * f.power * altFactor(f.pos.y);
  const drag = FM.DRAG_K * f.speed * f.speed * (1 + 0.6 * (1 / Math.cos(f.bank) - 1));
  f.speed = Math.max(22, f.speed + (thrust - drag - FM.G * Math.sin(f.pitch)) * dt);
  f.heading = (f.heading + (FM.G * Math.tan(f.bank) / Math.max(f.speed, 30)) * dt + Math.PI * 2) % (Math.PI * 2);
  const prevY = f.pos.y;
  _fwd.set(Math.sin(f.heading) * Math.cos(f.pitch), Math.sin(f.pitch), -Math.cos(f.heading) * Math.cos(f.pitch));
  f.gvx = _fwd.x * f.speed + Clouds.wind.x;
  f.gvz = _fwd.z * f.speed + Clouds.wind.z;
  f.pos.x += f.gvx * dt; f.pos.z += f.gvz * dt;
  f.pos.y += _fwd.y * f.speed * dt;
  f.pos.y -= (1 - Math.cos(f.bank)) * f.speed * 0.06 * dt;
  f.pos.y -= f.stall * 9 * dt;
  f.vs += ((f.pos.y - prevY) / Math.max(dt, 1e-4) - f.vs) * (1 - Math.exp(-dt * 3));
  const sh = surfaceHeight(f.pos.x, f.pos.z);
  if (f.pos.y - sh < 2.5) { f.pos.y = sh + 2.5; f.crashed = true; }
}

function updateAircraftVisual(dt, time) {
  const f = flight;
  aircraft.position.copy(f.pos);
  const tb = 0.4 + f.speed / 220;
  const turbR = (Math.sin(time * 1.3) * 0.6 + Math.sin(time * 2.9 + 1.7) * 0.4) * 0.007 * tb;
  const turbP = (Math.sin(time * 1.7 + 0.5) * 0.6 + Math.sin(time * 3.3) * 0.4) * 0.005 * tb;
  const aoa = clamp((80 - f.speed) / 35, 0, 1) * 4 * D2R;
  aircraft.rotation.set(f.pitch + aoa + turbP, -f.heading, -f.bank + turbR);
  const rpm = 10 + f.power * 50;
  b17.userData.propellers.forEach(p => { p.prop.rotation.z += rpm * dt; });
  b17.userData.discMaterial.opacity = f.crashed ? 0 : 0.1 + f.power * 0.14;
  b17.userData.ball.rotation.y = -sensor.az - aircraft.rotation.y;
}

/* ==========================================================================
   E7 — GROUND ACTIVITY (vehicles and people)
   --------------------------------------------------------------------------
   Everything is fictional and simulated only inside the mission area.
     civilians  traffic on the roads, parked vehicles, people walking
     friendly   the three-vehicle patrol shuttling along its road
     voi        the vehicle of interest (white pickup, blue cargo cover)
     decoy      a look-alike white pickup WITHOUT the cover
   Vehicles are two or three boxes (body, cab / box, cover); people are
   small cylinders. All drawn with a handful of instanced meshes.
   ========================================================================== */
const Entities = (() => {
  const SPECS = {
    car: { L: 4.4, W: 1.8, H: 1.45, up: [0.5, 0.0, 0.45] },      // [length frac, centre offset frac, height frac]
    pickup: { L: 5.3, W: 1.9, H: 1.85, up: [0.38, -0.22, 0.45] },
    truck: { L: 7.6, W: 2.5, H: 3.0, up: [0.7, 0.13, 0.62] },
    patrol: { L: 5.8, W: 2.3, H: 2.2, up: [0.62, 0.05, 0.42] },
    bus: { L: 11, W: 2.5, H: 3.1, up: [0.94, 0.0, 0.4] },
  };
  const MAXV = 220, MAXP = 280;
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const cyl = new THREE.CylinderGeometry(0.22, 0.25, 1, 6); cyl.translate(0, 0.5, 0);
  const vMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.35 });
  const pMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const lower = new THREE.InstancedMesh(box, vMat, MAXV), upper = new THREE.InstancedMesh(box, vMat, MAXV);
  const cover = new THREE.InstancedMesh(box, vMat, 40), people = new THREE.InstancedMesh(cyl, pMat, MAXP);
  [lower, upper, cover, people].forEach(im => { im.count = 0; im.frustumCulled = false; im.castShadow = false; scene.add(im); });
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Color();
  const UP = new THREE.Vector3(0, 1, 0);
  let list = [];
  const CIV = [0xe8e8e4, 0xe8e8e4, 0xb8bcc0, 0x30343a, 0x8a1e1e, 0x1e3e7a, 0x6a6a5a, 0xd8c070, 0x5a3a28, 0x2e5a3a];
  const CLOTH = [0x2a2a2a, 0x5a4a3a, 0x3a4a6a, 0x8a7a6a, 0x6a2a2a, 0xd8d0c0, 0x4a5a3a];

  const mkPath = (pts) => {
    const cum = [0];
    for (let i = 2; i < pts.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
    return { pts, cum, len: cum[cum.length - 1] };
  };
  /** Position and direction at distance s along a path. */
  const along = (P, s, out) => {
    s = clamp(s, 0, P.len);
    let lo = 0, hi = P.cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (P.cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = Math.max(P.cum[hi] - P.cum[lo], 1e-6), t = (s - P.cum[lo]) / seg;
    const ax = P.pts[lo * 2], az = P.pts[lo * 2 + 1], bx = P.pts[hi * 2], bz = P.pts[hi * 2 + 1];
    out.x = ax + (bx - ax) * t; out.z = az + (bz - az) * t;
    const L = Math.hypot(bx - ax, bz - az) || 1; out.dx = (bx - ax) / L; out.dz = (bz - az) / L;
    return out;
  };
  /** A parked spot inside a compound's walls (unwrapped next to `ref`). */
  const yardSpot = (cp, ref, rng, i) => {
    const c = U(cp, ref), ca = Math.cos(cp.angle), sa = Math.sin(cp.angle);
    const u = (rng() - 0.5) * cp.size * 0.35, v = (i - 1.5) * 6.5 + (rng() - 0.5) * 1.5;
    return { x: c.x + u * ca - v * sa, z: c.z + u * sa + v * ca, ang: cp.angle + (rng() < 0.5 ? 0 : Math.PI) };
  };

  function spawn(m, F) {
    list = [];
    const rng = mulberry32(m.id * 7919 + 17);
    const ref = { x: m.nai.x, z: m.nai.z }, R = CFG.ENTITY_RADIUS;
    const veh = (o) => list.push(Object.assign({ type: 'veh', tag: null, s: 0, dir: 1, speed: 0, wait: 0, x: 0, z: 0, dx: 1, dz: 0, cover: null, state: 'park' }, o));
    // Civilian traffic on roads in the area.
    const roads = F.roads.filter(r => { for (let k = 0; k < r.pts.length; k += 8) if (Math.hypot(wdW(r.pts[k] - ref.x), wdW(r.pts[k + 1] - ref.z)) < R) return true; return false; });
    for (let i = 0; i < 80 && roads.length; i++) {
      const r = roads[Math.floor(rng() * roads.length)];
      const pts = appendPath([], r.pts);
      const sx = CFG.WORLD * Math.round((pts[0] - ref.x) / CFG.WORLD), sz = CFG.WORLD * Math.round((pts[1] - ref.z) / CFG.WORLD);
      for (let k = 0; k < pts.length; k += 2) { pts[k] -= sx; pts[k + 1] -= sz; }
      const P = mkPath(pts), kr = rng(), kind = kr < 0.6 ? 'car' : kr < 0.85 ? 'pickup' : 'truck';
      const white = kind === 'pickup' && rng() < 0.35;
      veh({ cls: 'civilian', kind, color: white ? 0xe8e8e4 : CIV[Math.floor(rng() * CIV.length)],
        cover: kind === 'pickup' && rng() < 0.3 ? (rng() < 0.5 ? 0x6a5034 : 0x4a5a4a) : null,
        path: P, s: rng() * P.len, dir: rng() < 0.5 ? 1 : -1, speed: 9 + rng() * 13, state: 'drive' });
    }
    // Parked vehicles in compounds (the COUNT compound gets exactly its number).
    F.compounds.forEach(cp => {
      if (Math.hypot(wdW(cp.x - ref.x), wdW(cp.z - ref.z)) > R) return;
      const isCount = m.count && cp === m.count.cp;
      if (cp === m.poi.start.cp || cp === m.decoy.start.cp) return;
      const n = isCount ? m.count.n : Math.floor(rng() * 3);
      for (let i = 0; i < n; i++) {
        const p = yardSpot(cp, ref, rng, i), kr = rng(), kind = kr < 0.5 ? 'car' : kr < 0.85 ? 'pickup' : 'truck';
        veh({ cls: 'civilian', kind, color: CIV[Math.floor(rng() * CIV.length)], x: p.x, z: p.z, dx: Math.cos(p.ang), dz: Math.sin(p.ang), countCmpd: isCount });
      }
    });
    // Vehicle of interest and the look-alike, parked until they depart.
    const voiP = yardSpot(m.poi.start.cp, ref, rng, 1);
    veh({ cls: 'voi', kind: 'pickup', color: 0xeeeeea, cover: 0x2050c8, path: mkPath(m.poi.path), depart: m.poi.depart, speed: m.poi.speed,
      x: voiP.x, z: voiP.z, dx: Math.cos(voiP.ang), dz: Math.sin(voiP.ang), state: 'waitDepart' });
    veh({ cls: 'civilian', kind: 'pickup', color: 0xeeeeea, cover: null, path: mkPath(m.decoy.path), depart: m.decoy.depart, speed: m.decoy.speed,
      x: m.decoy.start.x, z: m.decoy.start.z, state: 'waitDepart', decoy: true });
    for (let i = 0; i < 2; i++) { const p = yardSpot(m.poi.start.cp, ref, rng, i === 0 ? 0 : 2); veh({ cls: 'civilian', kind: 'car', color: CIV[Math.floor(rng() * CIV.length)], x: p.x, z: p.z, dx: Math.cos(p.ang), dz: Math.sin(p.ang) }); }
    // Friendly patrol: three tan vehicles in convoy.
    const PP = mkPath(m.patrol.path);
    for (let i = 0; i < 3; i++) veh({ cls: 'friendly', patrol: true, kind: 'patrol', color: 0xb8a274, path: PP, s: 400 - i * 45, dir: 1, speed: m.patrol.speed, state: 'drive', convoy: i });
    // People around town centres and compounds.
    const anchors = [];
    F.towns.forEach(t => { if (Math.hypot(wdW(t.x - ref.x), wdW(t.z - ref.z)) < R) anchors.push({ ...U(t, ref), r: t.r * 0.6, w: t.major ? 5 : 2 }); });
    F.compounds.forEach(cp => { if (Math.hypot(wdW(cp.x - ref.x), wdW(cp.z - ref.z)) < R) anchors.push({ ...U(cp, ref), r: cp.size * 0.35, w: 0.6 }); });
    const wsum = anchors.reduce((a, b) => a + b.w, 0);
    for (let i = 0; i < MAXP && anchors.length; i++) {
      let pick = rng() * wsum, a = anchors[0];
      for (const an of anchors) { pick -= an.w; if (pick <= 0) { a = an; break; } }
      const ang = rng() * 6.283, rad = Math.sqrt(rng()) * a.r;
      list.push({ type: 'per', cls: 'civilian', tag: null, anchor: a, x: a.x + Math.cos(ang) * rad, z: a.z + Math.sin(ang) * rad,
        tx: 0, tz: 0, wait: rng() * 20, speed: 1.1 + rng() * 0.5, color: CLOTH[Math.floor(rng() * CLOTH.length)], dx: 1, dz: 0 });
    }
    list.forEach((e, i) => { e.id = i; e.y = Chunks.heightAt(e.x || m.nai.x, e.z || m.nai.z); });
  }

  const tmp = { x: 0, z: 0, dx: 1, dz: 0 };
  function update(dt, t, rng = Math.random) {
    for (const e of list) {
      if (e.type === 'per') {
        if (e.wait > 0) { e.wait -= dt; if (e.wait <= 0) { const a = rng() * 6.283, r = Math.sqrt(rng()) * e.anchor.r; e.tx = e.anchor.x + Math.cos(a) * r; e.tz = e.anchor.z + Math.sin(a) * r; } }
        else {
          const dx = e.tx - e.x, dz = e.tz - e.z, d = Math.hypot(dx, dz);
          if (d < 1) e.wait = 5 + rng() * 30;
          else { e.dx = dx / d; e.dz = dz / d; e.x += e.dx * e.speed * dt; e.z += e.dz * e.speed * dt; }
        }
      } else if (e.state === 'waitDepart') {
        if (t >= e.depart) { e.state = 'drive'; e.s = 0; e.dir = 1; }
      } else if (e.state === 'drive') {
        // A patrol can be told to halt at a point along its road (radio overwatch request).
        const halted = e.haltAt != null && t < e.haltUntil && ((e.dir > 0 && e.s >= e.haltAt) || (e.dir < 0 && e.s <= e.haltAt));
        if (!halted) e.s += e.dir * e.speed * dt;
        if (e.s >= e.path.len || e.s <= 0) {
          e.s = clamp(e.s, 0, e.path.len);
          if (e.cls === 'voi' || e.decoy) { e.state = 'arrived'; }
          else { e.state = 'wait'; e.wait = e.patrol ? 20 : 15 + rng() * 25; }
        }
        along(e.path, e.s, tmp);
        const sd = e.dir;
        e.dx = tmp.dx * sd; e.dz = tmp.dz * sd;
        e.x = tmp.x - e.dz * 2.6; e.z = tmp.z + e.dx * 2.6;   // keep right
      } else if (e.state === 'wait') {
        e.wait -= dt;
        if (e.wait <= 0) { e.dir = -e.dir; e.state = 'drive'; }
      }
      e.y = Chunks.heightAt(e.x, e.z);
    }
  }

  function render() {
    let nl = 0, nu = 0, nc = 0, np = 0;
    for (const e of list) {
      if (e.type === 'per') {
        if (np >= MAXP) continue;
        _p.set(e.x, e.y, e.z); _q.identity(); _s.set(1, 1.75, 1);
        people.setMatrixAt(np, _m.compose(_p, _q, _s)); people.setColorAt(np, _c.setHex(e.color)); np++;
        continue;
      }
      if (nl >= MAXV) continue;
      const S = SPECS[e.kind];
      _q.setFromAxisAngle(UP, -Math.atan2(e.dz, e.dx));
      _p.set(e.x, e.y, e.z); _s.set(S.L, S.H * 0.5, S.W);
      lower.setMatrixAt(nl, _m.compose(_p, _q, _s)); lower.setColorAt(nl, _c.setHex(e.color)); nl++;
      const [lf, off, hf] = S.up;
      _p.set(e.x + e.dx * off * S.L, e.y + S.H * 0.5, e.z + e.dz * off * S.L); _s.set(S.L * lf, S.H * hf, S.W * 0.92);
      upper.setMatrixAt(nu, _m.compose(_p, _q, _s)); upper.setColorAt(nu, _c.setHex(e.upperColor ?? (e.kind === 'truck' ? 0x8a8a82 : e.color))); nu++;
      if (e.cover && nc < 40) {
        _p.set(e.x + e.dx * 0.25 * S.L, e.y + S.H * 0.5, e.z + e.dz * 0.25 * S.L); _s.set(S.L * 0.45, S.H * 0.28, S.W * 0.95);
        cover.setMatrixAt(nc, _m.compose(_p, _q, _s)); cover.setColorAt(nc, _c.setHex(e.cover)); nc++;
      }
    }
    lower.count = nl; upper.count = nu; cover.count = nc; people.count = np;
    for (const im of [lower, upper, cover, people]) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
  }

  const _v = new THREE.Vector3();
  /** Entity nearest the screen point (sx, sy in CSS px) within maxPx. */
  function pick(cam, sx, sy, maxPx) {
    let best = null, bd = maxPx;
    const w = window.innerWidth, h = window.innerHeight;
    for (const e of list) {
      _v.set(e.x, e.y + 1, e.z).project(cam);
      if (_v.z > 1 || _v.z < -1) continue;
      const d = Math.hypot((_v.x + 1) / 2 * w - sx, (1 - _v.y) / 2 * h - sy);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }
  function project(cam, e) {
    _v.set(e.x, e.y + 1, e.z).project(cam);
    return { x: (_v.x + 1) / 2 * window.innerWidth, y: (1 - _v.y) / 2 * window.innerHeight, ok: _v.z > -1 && _v.z < 1 };
  }
  function setIR(on) {
    vMat.emissive.setHex(on ? 0xb0b0b0 : 0x000000);
    pMat.emissive.setHex(on ? 0xffffff : 0x000000);
  }
  function setVisible(v) { [lower, upper, cover, people].forEach(im => { im.visible = v; }); }
  /** Add an entity during the mission (radio-request scenarios). */
  function add(o) {
    const e = Object.assign({ type: 'veh', cls: 'civilian', tag: null, s: 0, dir: 1, speed: 0, wait: 0, x: 0, z: 0, dx: 1, dz: 0, cover: null, state: 'park' }, o);
    if (e.type === 'per') Object.assign(e, { tx: e.x, tz: e.z, dx: 1, dz: 0, speed: e.speed || 1.2, color: e.color || CLOTH[list.length % CLOTH.length] });
    if (e.path && e.state === 'drive') { along(e.path, e.s, tmp); e.dx = tmp.dx * e.dir; e.dz = tmp.dz * e.dir; e.x = tmp.x - e.dz * 2.6; e.z = tmp.z + e.dx * 2.6; }
    e.id = list.length; e.y = Chunks.heightAt(e.x, e.z);
    list.push(e);
    return e;
  }
  return { spawn, update, render, pick, project, setIR, setVisible, add, mkPath, along, get list() { return list; }, specs: SPECS };
})();


/* end of isr-engine-1.js */
