/* ISR Simulator — by Gary Langley — part 4 of 5 (isr-engine-2.js). Loaded in order by index.html; all parts share one global scope. */
/* ==========================================================================
   E8 — CAMERAS: CHASE VIEW AND SENSOR BALL
   --------------------------------------------------------------------------
   The sensor is stabilised in world axes: az = true bearing it points,
   el = depression angle. It can stare at a ground point (Space) or follow an
   entity (K); slewing breaks either lock. Line of sight can be blocked by
   cloud, which also breaks a track after a few seconds.
   ========================================================================== */
const VIEWS = ['CHASE', 'SENSOR'];
const CAM_PRESETS = [{ dist: 30, height: 6 }, { dist: 60, height: 12 }, { dist: 18, height: 3.5 }];
const cam = { mode: 0, preset: 0, dist: 30, targetDist: 30, height: 6, heading: 0, pitch: 0, offset: new THREE.Vector3() };
const sensor = {
  az: 0, el: -35 * D2R, fov: 20, ir: false, stare: null, track: null, ground: null, slant: 0,
  obscured: false, obscuredTime: 0,
};
const SENSOR_FOV_MIN = 0.5, SENSOR_FOV_MAX = 40;

function resetCamera() {
  cam.heading = flight.heading; cam.pitch = 0;
  cam.offset.set(-Math.sin(cam.heading) * cam.dist, cam.height, Math.cos(cam.heading) * cam.dist);
}
const _desired = new THREE.Vector3(), _look = new THREE.Vector3(), _dir = new THREE.Vector3();

/** Where the sensor's line of sight meets the ground (or null). */
function sensorGround(ox, oy, oz, dx, dy, dz) {
  if (dy > -0.005) return null;
  let t0 = 0, step = 60, t = 0;
  for (; t < 45000; t += step) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
    if (y <= surfaceHeight(x, z)) break;
    t0 = t; step = Math.min(400, 60 + t * 0.02);
  }
  if (t >= 45000) return null;
  let lo = t0, hi = t;
  for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (oy + dy * mid <= surfaceHeight(ox + dx * mid, oz + dz * mid)) hi = mid; else lo = mid; }
  return { x: ox + dx * hi, y: oy + dy * hi, z: oz + dz * hi, t: hi };
}

function updateCamera(dt, input) {
  const f = flight;
  if (cam.mode === 0) {
    if (camera.fov !== 55) { camera.fov = 55; camera.updateProjectionMatrix(); }
    b17.visible = true;
    let dh = f.heading - cam.heading; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    cam.heading += dh * (1 - Math.exp(-dt * 1.5));
    cam.pitch += (f.pitch * 0.6 - cam.pitch) * (1 - Math.exp(-dt * 1.8));
    cam.dist += (cam.targetDist - cam.dist) * (1 - Math.exp(-dt * 3));
    const presetH = CAM_PRESETS[cam.preset].height * (cam.dist / CAM_PRESETS[cam.preset].dist);
    cam.height += (presetH - cam.height) * (1 - Math.exp(-dt * 3));
    const cp = Math.cos(cam.pitch);
    _desired.set(-Math.sin(cam.heading) * cp * cam.dist, -Math.sin(cam.pitch) * cam.dist + cam.height, Math.cos(cam.heading) * cp * cam.dist);
    cam.offset.lerp(_desired, 1 - Math.exp(-dt * 5));
    camera.position.copy(f.pos).add(cam.offset);
    const floor = surfaceHeight(camera.position.x, camera.position.z) + 4;
    if (camera.position.y < floor) camera.position.y = floor;
    camera.up.set(0, 1, 0);
    _look.copy(f.pos); _look.y += 1.5;
    camera.lookAt(_look);
    camera.rotateZ(-f.bank * 0.15);
  } else {
    b17.visible = false;
    // Slew (rate scales with zoom so fine pointing is possible when zoomed in).
    const rate = sensor.fov * D2R * 0.55;
    if (input && (input.roll || input.pitch)) {
      sensor.stare = null;
      if (sensor.track) { sensor.track = null; toast('TRACK DROPPED'); }
      sensor.az += input.roll * rate * dt;
      sensor.el = clamp(sensor.el + input.pitch * rate * dt, -89.5 * D2R, -1 * D2R);
    }
    const ox = f.pos.x, oy = f.pos.y - 1.3, oz = f.pos.z;
    const aim = sensor.track ? { x: sensor.track.x, y: sensor.track.y + 1, z: sensor.track.z } : sensor.stare;
    if (aim) {
      const dx = aim.x - ox, dy = aim.y - oy, dz = aim.z - oz, h = Math.hypot(dx, dz);
      sensor.az = Math.atan2(dx, -dz);
      sensor.el = clamp(Math.atan2(dy, h), -89.5 * D2R, -1 * D2R);
      if (Math.atan2(dy, h) > -1 * D2R) { sensor.stare = null; sensor.track = null; toast('GIMBAL LIMIT — LOCK LOST'); }
    }
    const ce = Math.cos(sensor.el);
    _dir.set(Math.sin(sensor.az) * ce, Math.sin(sensor.el), -Math.cos(sensor.az) * ce);
    camera.position.set(ox, oy, oz);
    camera.up.set(0, 1, 0);
    _look.copy(camera.position).add(_dir);
    camera.lookAt(_look);
    if (camera.fov !== sensor.fov) { camera.fov = sensor.fov; camera.updateProjectionMatrix(); }
    sensor.ground = sensorGround(ox, oy, oz, _dir.x, _dir.y, _dir.z);
    const tgt = aim || sensor.ground;
    sensor.slant = tgt ? Math.hypot(tgt.x - ox, tgt.y - oy, tgt.z - oz) : 0;
    sensor.obscured = !!tgt && Clouds.blocked(ox, oy, oz, tgt.x, tgt.y, tgt.z);
    sensor.obscuredTime = sensor.obscured ? sensor.obscuredTime + dt : 0;
    if (sensor.track && sensor.obscuredTime > 4) { sensor.track = null; toast('TRACK LOST — OBSCURED BY CLOUD'); }
  }
}

/** Is the vehicle of interest being watched right now? */
function voiObserved(voi) {
  if (cam.mode !== 1 || UI.isChartOpen() || Game.briefInFlight) return false;
  const ox = flight.pos.x, oy = flight.pos.y - 1.3, oz = flight.pos.z;
  if (Clouds.blocked(ox, oy, oz, voi.x, voi.y + 1, voi.z)) return false;
  if (sensor.track === voi) return true;
  if (sensor.fov > 10) return false;
  const p = Entities.project(camera, voi);
  const w = window.innerWidth, h = window.innerHeight;
  return p.ok && Math.abs(p.x - w / 2) < w * 0.3 && Math.abs(p.y - h / 2) < h * 0.3;
}

/* ==========================================================================
   E9 — IMAGERY CAMERA
   --------------------------------------------------------------------------
   Renders archive imagery from the live world (clear sky, no traffic) and a
   reference image of the vehicle of interest in a small studio scene.
   ========================================================================== */
function makeImagery(m) {
  const PW = 760, PH = 560;
  const rt = new THREE.WebGLRenderTarget(PW, PH);
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const pc = new THREE.PerspectiveCamera(30, PW / PH, 2, 60000);
  const buf = new Uint8Array(PW * PH * 4);
  const fogNear = scene.fog.near, fogFar = scene.fog.far;
  scene.fog.near = 25000; scene.fog.far = 90000;
  Clouds.setVisible(false); aircraft.visible = false; Entities.setVisible(false);
  const day = 3 + (m.id % 20);
  const project = (x, y, z) => { const v = new THREE.Vector3(x, y, z).project(pc); return { x: (v.x + 1) / 2 * PW, y: (1 - v.y) / 2 * PH }; };
  const shoot = (fx, fz, setup) => {
    Chunks.place(fx, fz, 1e9); setup();
    pc.updateMatrixWorld(); pc.updateProjectionMatrix();
    sky.position.copy(pc.position); water.position.set(pc.position.x, CFG.WATER_LEVEL, pc.position.z);
    renderer.setRenderTarget(rt); renderer.render(scene, pc);
    renderer.readRenderTargetPixels(rt, 0, 0, PW, PH, buf);
    renderer.setRenderTarget(null);
    return buf;
  };
  const vertical = (p, agl, fov, label, title, seed) => {
    const gy = Chunks.heightAt(p.x, p.z);
    pc.fov = fov;
    const px = shoot(p.x, p.z, () => { pc.up.set(0, 0, -1); pc.position.set(p.x, gy + agl, p.z); pc.lookAt(p.x, gy, p.z); });
    const c = project(p.x, gy, p.z), mPerPx = (2 * agl * Math.tan(fov / 2 * D2R)) / PH;
    const r = (p.cp ? p.cp.size : 60) / mPerPx * 0.75 + 8;
    return processImagery(px, PW, PH, {
      seed, north: 0, header: `ARCHIVE EO // ${String(day).padStart(2, '0')} DAYS OLD // ${title}`,
      footer: `GRID ${gridRef(m, p.x, p.z)} // NORTH UP // ${Math.round(agl * M2FT / 100) * 100} FT AGL`,
      marks: [{ kind: 'box', x: c.x, y: c.y, r, label }], scaleM: { px: 100 / mPerPx, label: '100 M' },
    });
  };
  const out = [];
  out.push({ canvas: vertical(m.poi.start, 900, 28, m.poi.start.name, 'VOI START', m.id * 3 + 1),
    caption: `${m.poi.start.name} — where the vehicle of interest is parked. Note the wall outline, gate side and the track leading out.` });
  if (m.count) out.push({ canvas: vertical(m.count, 800, 28, m.count.name, 'COUNT TASK', m.id * 3 + 2),
    caption: `${m.count.name} — count the vehicles inside these walls on the day (archive image; vehicles not shown).` });
  // Oblique of the area centre from the start-point side.
  {
    const t = m.nai, dx = t.x - m.start.x, dz = t.z - m.start.z, L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
    const ex = t.x - ux * 9000, ez = t.z - uz * 9000, gy = Chunks.heightAt(t.x, t.z);
    pc.fov = 30;
    const px = shoot(ex, ez, () => { pc.up.set(0, 1, 0); pc.position.set(ex, m.altFt / M2FT, ez); pc.lookAt(t.x, gy, t.z); });
    const c = project(t.x, gy, t.z);
    out.push({ canvas: processImagery(px, PW, PH, { seed: m.id * 3 + 3, header: `ARCHIVE EO // OBLIQUE // ${m.nai.name}`,
      footer: `LOOKING ${fmtHdg(bearingDeg(ux, uz))}° FROM 9 KM // ${m.altFt.toLocaleString()} FT`,
      marks: [{ kind: 'arrow', x: c.x, y: c.y, ang: Math.PI / 2 + 0.5, label: m.nai.town.name.toUpperCase() }] }),
      caption: `Oblique of ${m.nai.town.name} from the direction you will arrive, at working altitude.` });
  }
  scene.fog.near = fogNear; scene.fog.far = fogFar;
  Clouds.setVisible(true); aircraft.visible = true; Entities.setVisible(true);
  rt.dispose();
  out.push(makeReferenceImage(m));
  return out;
}

/** Studio render of the vehicle of interest. */
function makeReferenceImage(m) {
  const PW = 560, PH = 400;
  const rt = new THREE.WebGLRenderTarget(PW, PH); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const st = new THREE.Scene(); st.background = new THREE.Color(0x8a8f88);
  st.add(new THREE.HemisphereLight(0xdde6f0, 0x5a5a4a, 1.6));
  const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(6, 10, 4); st.add(dl);
  const g = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xa89a80, roughness: 1 })); st.add(g);
  const S = Entities.specs.pickup, [lf, off, hf] = S.up, box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const mk = (col, sx, sy, sz, x, y) => { const me = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, metalness: 0.35 })); me.scale.set(sx, sy, sz); me.position.set(x, y, 0); st.add(me); };
  mk(0xeeeeea, S.L, S.H * 0.5, S.W, 0, 0);
  mk(0xeeeeea, S.L * lf, S.H * hf, S.W * 0.92, off * S.L, S.H * 0.5);
  mk(0x2050c8, S.L * 0.45, S.H * 0.28, S.W * 0.95, 0.25 * S.L, S.H * 0.5);
  for (const wx of [-1.7, 1.7]) for (const wz of [-0.95, 0.95]) {
    const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.25, 14), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    wh.rotation.x = Math.PI / 2; wh.position.set(wx, 0.38, wz); st.add(wh);
  }
  const pc = new THREE.PerspectiveCamera(30, PW / PH, 0.1, 200);
  pc.position.set(-9, 6, 9); pc.lookAt(0.3, 1, 0);
  const buf = new Uint8Array(PW * PH * 4);
  renderer.setRenderTarget(rt); renderer.render(st, pc); renderer.readRenderTargetPixels(rt, 0, 0, PW, PH, buf); renderer.setRenderTarget(null);
  rt.dispose();
  return { canvas: processImagery(buf, PW, PH, { seed: m.id, header: 'REFERENCE // VEHICLE OF INTEREST', footer: 'WHITE SINGLE-CAB PICKUP // BLUE CARGO COVER OVER THE BED' }),
    caption: 'Reference: white single-cab pickup with a blue cover over the cargo bed. Other white pickups use this area — check for the blue cover before you tag.' };
}

/* ==========================================================================
   E10 — INPUT
   ========================================================================== */
const keys = Object.create(null);
let paused = false;
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'F1', 'F2', 'F3', 'F4'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  if (!e.repeat) handleKey(e.code);
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
window.addEventListener('wheel', (e) => {
  if (Game.state !== 'flying' || UI.isChartOpen() || Game.briefInFlight) return;
  const k = 1 + Math.sign(e.deltaY) * 0.15;
  if (cam.mode === 0) cam.targetDist = clamp(cam.targetDist * k, 12, 140);
  else sensor.fov = clamp(sensor.fov * k, SENSOR_FOV_MIN, SENSOR_FOV_MAX);
}, { passive: true });
// Drag to slew the sensor.
{
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { if (cam.mode === 1 && Game.state === 'flying') drag = { x: e.clientX, y: e.clientY }; });
  window.addEventListener('pointerup', () => { drag = null; });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = sensor.fov * D2R / window.innerHeight;
    sensor.az -= (e.clientX - drag.x) * k; sensor.el = clamp(sensor.el + (e.clientY - drag.y) * k, -89.5 * D2R, -1 * D2R);
    if (sensor.stare || sensor.track) { sensor.stare = null; sensor.track = null; }
    drag = { x: e.clientX, y: e.clientY };
  });
}

function setView(mode) {
  cam.mode = mode;
  document.body.classList.toggle('sensor', mode === 1);
  $('sensor-hud').classList.toggle('hidden', mode !== 1);
  canvas.classList.toggle('ir', mode === 1 && sensor.ir);
  Entities.setIR(mode === 1 && sensor.ir);
  if (mode === 1 && !flight.ap.on) { flight.ap.on = true; flight.ap.mode = 'hdg'; flight.ap.hdg = flight.heading; flight.ap.alt = flight.pos.y; toast('AUTOPILOT ENGAGED FOR SENSOR WORK'); }
}
const TAGS = { Digit1: 'friendly', Digit2: 'civilian', Digit3: 'unknown', Digit4: 'voi', Digit0: null, Numpad1: 'friendly', Numpad2: 'civilian', Numpad3: 'unknown', Numpad4: 'voi', Numpad0: null };
const TAG_NAMES = { friendly: 'FRIENDLY', civilian: 'CIVILIAN', unknown: 'UNKNOWN', voi: 'VEHICLE OF INTEREST' };

function handleKey(code) {
  if (code === 'Escape') { UI.closeChart(); UI.hideReport(); if (Comms.isOpen()) Comms.toggle(); if (Game.briefInFlight) closeFlightBriefing(); $('help').classList.add('hidden'); return; }
  if (code === 'KeyH') { $('help').classList.toggle('hidden'); return; }
  if (code === 'KeyM' && (Game.state === 'flying' || Game.state === 'debrief')) { UI.toggleChart(); return; }
  if (Game.state !== 'flying') return;
  const f = flight;
  switch (code) {
    case 'KeyB': if (Game.briefInFlight) closeFlightBriefing(); else { Game.briefInFlight = true; UI.closeChart(); UI.showBriefing(Game.mission, Game.chart, Game.photos, true); } break;
    case 'KeyE': UI.toggleReport(); break;
    case 'KeyF':
      if (f.ap.on && f.ap.mode === 'nav') { f.ap.mode = 'hdg'; f.ap.hdg = f.heading; toast('NAV OFF — HEADING HOLD'); }
      else host.flyRoute();
      break;
    case 'KeyT': Comms.toggle(); break;
    case 'KeyN': Comms.toggleVoice(); break;
    case 'F1': case 'F2': case 'F3': case 'F4': Comms.quick(+code.slice(1) - 1); break;
    case 'KeyP': paused = !paused; break;
    case 'KeyR': beginMission(); break;
    case 'KeyV': case 'Tab': setView(cam.mode === 0 ? 1 : 0); break;
    case 'KeyC': cam.preset = (cam.preset + 1) % CAM_PRESETS.length; cam.targetDist = CAM_PRESETS[cam.preset].dist; break;
    case 'BracketRight': Game.timeScale = Math.min(4, Game.timeScale * 2); break;
    case 'BracketLeft': Game.timeScale = Math.max(1, Game.timeScale / 2); break;
    case 'KeyA':
      f.ap.on = !f.ap.on; f.ap.mode = 'hdg';
      if (f.ap.on) { f.ap.hdg = f.heading; f.ap.alt = f.pos.y; }
      toast(f.ap.on ? 'AUTOPILOT: HEADING & ALTITUDE HOLD' : 'AUTOPILOT OFF — HAND FLYING');
      break;
    case 'KeyO': {
      if (f.ap.on && f.ap.mode === 'orbit') { f.ap.mode = 'hdg'; f.ap.hdg = f.heading; toast('ORBIT CANCELLED — HEADING HOLD'); break; }
      let c = null;
      if (cam.mode === 1) c = sensor.track || sensor.stare || sensor.ground;
      if (!c) c = { x: f.pos.x + Math.sin(f.heading) * 7000, z: f.pos.z - Math.cos(f.heading) * 7000 };
      Object.assign(f.ap, { on: true, mode: 'orbit', ox: c.x, oz: c.z });
      if (!f.ap.alt || Math.abs(f.ap.alt - f.pos.y) > 3000) f.ap.alt = f.pos.y;
      toast(`ORBIT ${fmtKm(f.ap.r)} KM ABOUT GRID ${gridRef(Game.mission, c.x, c.z)}`);
      break;
    }
    case 'Comma': f.ap.r = Math.max(3000, f.ap.r - 1000); toast(`ORBIT RADIUS ${fmtKm(f.ap.r)} KM`); break;
    case 'Period': f.ap.r = Math.min(15000, f.ap.r + 1000); toast(`ORBIT RADIUS ${fmtKm(f.ap.r)} KM`); break;
    case 'KeyG': takeBearing(); break;
    case 'KeyI':
      sensor.ir = !sensor.ir;
      canvas.classList.toggle('ir', cam.mode === 1 && sensor.ir);
      Entities.setIR(cam.mode === 1 && sensor.ir);
      break;
    case 'Equal': case 'NumpadAdd': sensor.fov = clamp(sensor.fov / 1.4, SENSOR_FOV_MIN, SENSOR_FOV_MAX); break;
    case 'Minus': case 'NumpadSubtract': sensor.fov = clamp(sensor.fov * 1.4, SENSOR_FOV_MIN, SENSOR_FOV_MAX); break;
    case 'Space':
      if (cam.mode !== 1) break;
      if (sensor.stare) { sensor.stare = null; toast('STARE OFF'); }
      else if (sensor.ground) { sensor.track = null; sensor.stare = { ...sensor.ground }; toast(`STARE GRID ${gridRef(Game.mission, sensor.stare.x, sensor.stare.z)}`); }
      break;
    case 'KeyK': {
      if (cam.mode !== 1) break;
      if (sensor.track) { sensor.track = null; toast('TRACK OFF'); break; }
      const e = Entities.pick(camera, window.innerWidth / 2, window.innerHeight / 2, 40);
      if (e) { sensor.track = e; sensor.stare = null; toast(e.type === 'per' ? 'TRACKING PERSON' : 'TRACKING VEHICLE'); }
      else toast('NOTHING TO TRACK UNDER THE CROSS — ZOOM IN');
      break;
    }
    default:
      if (code in TAGS && cam.mode === 1) {
        const e = sensor.track || Entities.pick(camera, window.innerWidth / 2, window.innerHeight / 2, 40);
        if (!e) { toast('NOTHING UNDER THE CROSS TO TAG — ZOOM IN'); break; }
        e.tag = TAGS[code]; e.tagTime = Game.missionTime;
        toast(e.tag ? `TAGGED ${TAG_NAMES[e.tag]}` : 'TAG CLEARED');
      }
  }
}

function takeBearing() {
  const m = Game.mission;
  if (!m.emitter) { toast('NO EMITTER TASKED'); return; }
  if (!emitterActive()) { toast(`${m.emitter.callsign}: NO EMISSIONS DETECTED`); return; }
  const f = flight, true_ = bearingDeg(m.emitter.x - f.pos.x, m.emitter.z - f.pos.z);
  const err = ((Math.random() + Math.random() + Math.random()) / 3 - 0.5) * 7;   // ~±3.5°
  const brg = (true_ + err + 360) % 360;
  Game.bearings.push({ x: f.pos.x, z: f.pos.z, brg, t: Game.missionTime });
  toast(`LINE OF BEARING ${fmtHdg(brg)}° — ${m.emitter.callsign} (${Game.bearings.length})`);
}
function emitterActive() {
  const e = Game.mission.emitter; if (!e) return false;
  return e.sched.some(([a, b]) => Game.missionTime >= a && Game.missionTime < b);
}

if (IS_TOUCH) {
  const pad = $('touch'); pad.classList.add('on');
  pad.querySelectorAll('.tbtn').forEach(btn => {
    if (btn.dataset.tap) { btn.addEventListener('pointerdown', (e) => { e.preventDefault(); handleKey(btn.dataset.tap); }); return; }
    const code = btn.dataset.key;
    const on = (e) => { e.preventDefault(); keys[code] = true; btn.classList.add('active'); };
    const off = (e) => { e.preventDefault(); keys[code] = false; btn.classList.remove('active'); };
    btn.addEventListener('pointerdown', on); btn.addEventListener('pointerup', off);
    btn.addEventListener('pointercancel', off); btn.addEventListener('pointerleave', off);
  });
}
$('help').addEventListener('click', () => $('help').classList.add('hidden'));
function readInput() {
  return {
    pitch: (keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0),
    roll: (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0),
    throttle: (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0),
  };
}
let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ==========================================================================
   E11 — HUD & SENSOR OVERLAY
   ========================================================================== */
const H = {
  ias: $('ias'), iasBar: $('ias-bar'), iasStall: $('ias-stall'), thr: $('thr'), thrBar: $('thr-bar'), pwr: $('pwr'),
  alt: $('alt'), vsi: $('vsi'), pitch: $('pitch'), bank: $('bank'), warn: $('warn'),
  clock: $('clock'), onst: $('onstation'), ap: $('ap-line'), sig: $('sig-line'),
  pos: $('gps-pos'), gs: $('gps-gs'), trk: $('gps-trk'), wind: $('gps-wind'),
  view: $('view-name'), tscale: $('tscale'), fps: $('fps'),
};
$('seed').textContent = SEED;
const IAS_SCALE_MAX = 300;
H.iasStall.style.left = `${(FM.STALL_SPEED * MS2KT / IAS_SCALE_MAX) * 100}%`;
const compassCanvas = $('compass-canvas'), cctx = compassCanvas.getContext('2d');
const HUD_GREEN = '#46ff7a', HUD_DIM = '#1f9c47';

function drawCompass(headingDeg, apDeg) {
  const w = compassCanvas.width, h = compassCanvas.height, cx = w / 2, PPD = 3.2;
  cctx.clearRect(0, 0, w, h);
  cctx.fillStyle = 'rgba(0,18,6,0.42)'; cctx.fillRect(0, 0, w, h);
  cctx.strokeStyle = HUD_DIM; cctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  cctx.font = 'bold 13px "Courier New", monospace'; cctx.textAlign = 'center';
  const start = Math.floor((headingDeg - 66) / 5) * 5;
  for (let d = start; d <= headingDeg + 66; d += 5) {
    const x = cx + (d - headingDeg) * PPD, dn = ((d % 360) + 360) % 360, major = dn % 30 === 0;
    cctx.strokeStyle = major ? HUD_GREEN : HUD_DIM;
    cctx.beginPath(); cctx.moveTo(x, h - 4); cctx.lineTo(x, h - (major ? 16 : 9)); cctx.stroke();
    if (major) { cctx.fillStyle = dn % 90 === 0 ? '#fff' : HUD_GREEN; cctx.fillText({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[dn] ?? String(dn / 10).padStart(2, '0'), x, h - 22); }
  }
  if (apDeg !== null) { const x = cx + angDiff(apDeg, headingDeg) * PPD; if (x > 8 && x < w - 8) { cctx.fillStyle = '#ffcf3a'; cctx.fillRect(x - 6, h - 6, 12, 5); } }
  cctx.fillStyle = 'rgba(0,0,0,0.75)'; cctx.fillRect(cx - 28, 2, 56, 18);
  cctx.strokeStyle = HUD_GREEN; cctx.strokeRect(cx - 28.5, 2.5, 56, 18);
  cctx.fillStyle = HUD_GREEN; cctx.font = 'bold 14px "Courier New", monospace'; cctx.fillText(fmtHdg(headingDeg), cx, 16);
  cctx.strokeStyle = '#fff'; cctx.beginPath(); cctx.moveTo(cx, 21); cctx.lineTo(cx, h - 2); cctx.stroke();
}

let warnState = '';
function setWarn(text, cls) {
  if (text + cls === warnState) return;
  warnState = text + cls; H.warn.textContent = text; H.warn.className = text ? `${cls} blink` : '';
}

function updateHUD() {
  const f = flight, m = Game.mission;
  const kt = f.speed * MS2KT, altFt = f.pos.y * M2FT, hdg = f.heading / D2R;
  H.ias.textContent = String(Math.round(kt)).padStart(3, '0');
  H.iasBar.style.width = `${clamp(kt / IAS_SCALE_MAX, 0, 1) * 100}%`;
  H.thr.textContent = String(Math.round(f.throttle * 100)).padStart(2, '0');
  H.thrBar.style.width = `${f.throttle * 100}%`;
  H.pwr.textContent = String(Math.round(f.power * 100)).padStart(2, '0');
  H.alt.textContent = String(Math.round(altFt / 10) * 10).padStart(5, '0');
  const fpm = Math.round(f.vs * M2FT * 60 / 10) * 10;
  H.vsi.textContent = (fpm >= 0 ? '+' : '-') + String(Math.abs(fpm)).padStart(4, '0');
  H.pitch.textContent = (f.pitch >= 0 ? '+' : '') + Math.round(f.pitch / D2R);
  const bd = Math.round(f.bank / D2R);
  H.bank.textContent = bd === 0 ? '0' : `${Math.abs(bd)}${bd > 0 ? 'R' : 'L'}`;
  H.pos.textContent = gridRef(m, f.pos.x, f.pos.z);
  H.gs.textContent = String(Math.round(Math.hypot(f.gvx, f.gvz) * MS2KT)).padStart(3, '0');
  H.trk.textContent = fmtHdg(bearingDeg(f.gvx, f.gvz));
  H.wind.textContent = `${fmtHdg(m.weather.actual.windFrom)}/${Math.round(m.weather.actual.windKt)}`;
  H.clock.textContent = fmtClock(m.departClock + Game.missionTime);
  H.onst.textContent = `${fmtMS(Game.missionTime)} / ${Math.round(m.onStation / 60)}:00`;
  const navTxt = () => {
    const R = Game.route, wp = R.pts[R.active]; if (!wp) return 'A/P NAV';
    const d = Math.hypot(wp.x - f.pos.x, wp.z - f.pos.z), gs = Math.max(20, Math.hypot(f.gvx, f.gvz));
    return `A/P NAV WP${R.active + 1} ${fmtHdg(bearingDeg(wp.x - f.pos.x, wp.z - f.pos.z))}° ${fmtKm(d)} KM ${fmtMS(d / gs)}  ALT ${(Math.round(f.ap.alt * M2FT / 100) * 100).toLocaleString()}`;
  };
  H.ap.textContent = !f.ap.on ? 'A/P OFF' : f.ap.mode === 'nav' ? navTxt() : f.ap.mode === 'orbit'
    ? `A/P ORBIT ${fmtKm(f.ap.r)} KM  ALT ${(Math.round(f.ap.alt * M2FT / 100) * 100).toLocaleString()}`
    : `A/P HDG ${fmtHdg(f.ap.hdg / D2R)}  ALT ${(Math.round(f.ap.alt * M2FT / 100) * 100).toLocaleString()}`;
  H.ap.className = f.ap.on ? 'on' : '';
  if (m.emitter) {
    const act = emitterActive(), d = Math.hypot(m.emitter.x - f.pos.x, m.emitter.z - f.pos.z);
    const bars = act ? Math.max(1, Math.round(clamp(1 - d / 30000, 0, 1) * 5)) : 0;
    H.sig.textContent = `SIGINT ${m.emitter.callsign}: ${act ? 'ACTIVE ' + '▮'.repeat(bars) + '▯'.repeat(5 - bars) : 'SILENT'}  LOB ${Game.bearings.length}`;
    H.sig.className = act ? 'active' : '';
  } else H.sig.textContent = 'SIGINT: NOT TASKED';
  H.view.textContent = VIEWS[cam.mode] + (cam.mode === 1 ? (sensor.ir ? ' IR' : ' EO') : '');
  H.tscale.textContent = Game.timeScale;
  if (cam.mode === 0) drawCompass(hdg, f.ap.on ? f.ap.hdg / D2R : null);
  const aglFt = (f.pos.y - surfaceHeight(f.pos.x, f.pos.z)) * M2FT;
  if (f.crashed) setWarn('AIRCRAFT LOST', 'alert');
  else if (paused) setWarn('PAUSED', 'caution');
  else if (f.stall > 0) setWarn('STALL', 'alert');
  else if (aglFt < 1000 && f.vs < -2) setWarn('TERRAIN — PULL UP', 'alert');
  else if (m.onStation - Game.missionTime < 120) setWarn('2 MIN TO OFF STATION', 'caution');
  else setWarn('', '');
}

/** Sensor operator display: reticle, readouts, tag brackets. */
const shud = $('sensor-hud'), sctx = shud.getContext('2d');
function drawSensorHUD() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = window.innerWidth, Hh = window.innerHeight;
  if (shud.width !== Math.round(W * dpr)) { shud.width = Math.round(W * dpr); shud.height = Math.round(Hh * dpr); }
  const c = sctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, Hh);
  const G = '#e8ffe8', cx = W / 2, cy = Hh / 2, m = Game.mission, f = flight;
  c.strokeStyle = G; c.fillStyle = G; c.lineWidth = 1.5; c.font = 'bold 14px "Courier New", monospace';
  c.shadowColor = 'rgba(0,0,0,0.9)'; c.shadowBlur = 3;
  // Reticle.
  c.beginPath();
  for (const [a, b] of [[[-60, 0], [-12, 0]], [[12, 0], [60, 0]], [[0, -60], [0, -12]], [[0, 12], [0, 60]]]) { c.moveTo(cx + a[0], cy + a[1]); c.lineTo(cx + b[0], cy + b[1]); }
  c.stroke();
  const bx = W * 0.3, by = Hh * 0.3;
  c.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { c.moveTo(cx + sx * bx, cy + sy * (by - 20)); c.lineTo(cx + sx * bx, cy + sy * by); c.lineTo(cx + sx * (bx - 20), cy + sy * by); }
  c.stroke();
  // Readouts.
  const tgt = sensor.track || sensor.stare || sensor.ground;
  const mode = sensor.track ? 'TRACK' : sensor.stare ? 'STARE' : 'SLEW';
  const lines = (arr, x, y, align = 'left') => { c.textAlign = align; arr.forEach((t, i) => c.fillText(t, x, y + i * 18)); };
  lines([`${sensor.ir ? 'IR WHT' : 'EO'}  ${sensor.fov < 3 ? 'NFOV' : sensor.fov < 12 ? 'MFOV' : 'WFOV'}`, `FOV ${sensor.fov.toFixed(sensor.fov < 10 ? 1 : 0)}°`, `MODE ${mode}`,
    `AZ ${fmtHdg(sensor.az / D2R)}  EL ${(sensor.el / D2R).toFixed(0)}°`], 20, 32);
  lines([fmtClock(m.departClock + Game.missionTime), tgt ? `TGT GRID ${gridRef(m, tgt.x, tgt.z)}` : 'TGT GRID --- ---',
    tgt ? `TGT ELEV ${Math.round(tgt.y * M2FT)} FT` : 'TGT ELEV ---', `SLANT ${(sensor.slant * M2NM).toFixed(1)} NM`], W - 20, 32, 'right');
  lines([`A/C GRID ${gridRef(m, f.pos.x, f.pos.z)}  ALT ${Math.round(f.pos.y * M2FT / 100) * 100}`, `HDG ${fmtHdg(f.heading / D2R)}  GS ${Math.round(Math.hypot(f.gvx, f.gvz) * MS2KT)} KT`,
    f.ap.on ? (f.ap.mode === 'orbit' ? `ORBIT ${fmtKm(f.ap.r)} KM` : f.ap.mode === 'nav' ? `NAV WP${Game.route.active + 1} OF ${Game.route.pts.length}` : `A/P HDG ${fmtHdg(f.ap.hdg / D2R)}`) : 'A/P OFF'], 20, 120);
  lines(['1 FRD  2 CIV  3 UNK  4 VOI  0 CLR', 'K TRACK  SPACE STARE  I EO/IR', 'O ORBIT HERE  G BEARING  E REPORT'], W - 20, Hh - 150, 'right');
  // North pointer.
  c.save(); c.translate(W - 60, 140); c.rotate(-sensor.az);
  c.beginPath(); c.moveTo(0, -20); c.lineTo(6, 4); c.lineTo(-6, 4); c.closePath(); c.fill(); c.textAlign = 'center'; c.fillText('N', 0, -24); c.restore();
  if (sensor.obscured) { c.textAlign = 'center'; c.fillStyle = '#ffcf3a'; c.font = 'bold 20px "Courier New", monospace'; c.fillText('LINE OF SIGHT OBSCURED — CLOUD', cx, cy - 90); }
  // Tag brackets.
  const COLS = { friendly: '#4aa3ff', civilian: '#46ff7a', unknown: '#ffcf3a', voi: '#ff4a3a' };
  c.font = 'bold 12px "Courier New", monospace'; c.textAlign = 'left';
  for (const e of Entities.list) {
    if (!e.tag && e !== sensor.track) continue;
    const p = Entities.project(camera, e); if (!p.ok || p.x < 0 || p.y < 0 || p.x > W || p.y > Hh) continue;
    const s = clamp(14 / sensor.fov * 6, 8, 40);
    c.strokeStyle = e === sensor.track ? '#ffffff' : COLS[e.tag]; c.lineWidth = 2;
    c.strokeRect(p.x - s, p.y - s, s * 2, s * 2);
    c.fillStyle = c.strokeStyle;
    c.fillText(e === sensor.track ? `TRK${e.tag ? ' ' + e.tag.toUpperCase() : ''}` : e.tag.toUpperCase(), p.x + s + 4, p.y - s + 10);
  }
}


/* end of isr-engine-2.js */
