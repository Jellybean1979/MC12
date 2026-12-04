/* ISR Simulator — by Gary Langley — part 5 of 5 (isr-engine-3.js). Loaded in order by index.html; all parts share one global scope. */
/* ==========================================================================
   E12 — GROUND COMMUNICATIONS
   --------------------------------------------------------------------------
   A radio net with friendly ground units. During the mission they call with
   ad-hoc requests that compete with the primary tasking for the sensor:
     locate    find a described vehicle and send its grid
     route     watch a stretch of road for three minutes, report if anything is stopped
     overwatch keep eyes on a halted patrol, report if any vehicle came within 500 m
     lost      search for a friendly vehicle that has lost comms, send its grid
     signal    look at a site a ground DF team located, report what is there
     urgent    time-critical: is the road at a grid passable?
   Each request: call -> acknowledge (WILCO / UNABLE) -> answer -> unit feedback.
   Everything is observe-and-report; units are fictional.
   ========================================================================== */
const Comms = (() => {
  let reqs = [], log = [], later = [], schedule = [], rng = Math.random, m = null, voice = false, roads = [], nextId = 1;
  let audio = null, renderTimer = 0;
  const UNIT_PITCH = { MERCY: 1.15, ANVIL: 0.8, TALLY: 0.95, SIGNET: 1.3, BLUE: 1.0 };
  const MAX = { locate: 5, lost: 5, route: 7, overwatch: 7, signal: 5, urgent: 5 };
  const TITLES = { locate: 'Locate vehicle', route: 'Route watch', overwatch: 'Overwatch', lost: 'Lost vehicle search', signal: 'Signal site check', urgent: 'URGENT road check' };

  /* ---------- Radio audio: squelch beep and optional speech ---------- */
  function beep(cls) {
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'square'; o.frequency.value = cls === 'ground' ? 1150 : cls === 'sys' ? 700 : 900;
      g.gain.setValueAtTime(0.04, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.12);
      o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.13);
    } catch (e) { /* audio is optional */ }
  }
  function speak(from, text) {
    if (!voice || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(text.replace(/(\d)(?=\d)/g, '$1 '));
    u.rate = 1.15; u.pitch = UNIT_PITCH[from.split(' ')[0]] || (from === m.callsign ? 0.9 : 1);
    window.speechSynthesis.speak(u);
  }

  /* ---------- Log ---------- */
  function say(from, text, cls = 'ground') {
    log.push({ t: Game.missionTime, clock: m.departClock + Game.missionTime, from, text, cls });
    beep(cls);
    if (cls !== 'sys') speak(from, text);
    renderLog();
  }
  function sayLater(delay, from, text) { later.push({ t: Game.missionTime + delay, from, text }); later.sort((a, b) => a.t - b.t); }
  function renderLog() {
    const last = log.slice(-6);
    $('radio-lines').innerHTML = last.map((l, i) =>
      `<div class="ln ${l.cls}${i < last.length - 3 ? ' old' : ''}">${fmtHM(l.clock)} ${esc(l.from)}: ${esc(l.text)}</div>`).join('');
    const pending = reqs.filter(r => r.state === 'new' || (r.state === 'ack' && r.askAnswer));
    $('radio-call').innerHTML = pending.length ? `<span class="blink">▶</span> RADIO: ${pending.length} CALL${pending.length > 1 ? 'S' : ''} WAITING — PRESS T` : '';
  }

  /* ---------- Geometry helpers ---------- */
  const g = (x, z) => gridRef(m, x, z);
  const townNear = (x, z) => nearestTownU(Game.F, x, z);
  function areaRoads() {
    const ref = { x: m.nai.x, z: m.nai.z }, out = [];
    Game.F.roads.forEach(r => {
      const pts = appendPath([], r.pts);
      const sx = CFG.WORLD * Math.round((pts[0] - ref.x) / CFG.WORLD), sz = CFG.WORLD * Math.round((pts[1] - ref.z) / CFG.WORLD);
      for (let k = 0; k < pts.length; k += 2) { pts[k] -= sx; pts[k + 1] -= sz; }
      let inside = false;
      for (let k = 0; k < pts.length; k += 8) if (Math.hypot(pts[k] - ref.x, pts[k + 1] - ref.z) < 11000) inside = true;
      if (inside) out.push({ P: Entities.mkPath(pts), a: Game.F.towns[r.a], b: Game.F.towns[r.b] });
    });
    return out;
  }
  const tmp = { x: 0, z: 0, dx: 1, dz: 0 };
  const roadPoint = (rd, s) => { Entities.along(rd.P, s, tmp); return { x: tmp.x, z: tmp.z, dx: tmp.dx, dz: tmp.dz }; };
  /** Open ground a few hundred metres off a road, away from towns and water. */
  function offRoadSpot(minOff, maxOff) {
    for (let i = 0; i < 60; i++) {
      const rd = roads[Math.floor(rng() * roads.length)], p = roadPoint(rd, rng() * rd.P.len);
      const side = rng() < 0.5 ? 1 : -1, off = minOff + rng() * (maxOff - minOff);
      const x = p.x - p.dz * off * side, z = p.z + p.dx * off * side;
      if (Math.hypot(x - m.nai.x, z - m.nai.z) > 11000) continue;
      sampleT(x, z);
      if (terr.h < 3 || terr.channel > 0.3) continue;
      const t = townNear(x, z), tu = U(t, { x, z });
      if (Math.hypot(tu.x - x, tu.z - z) < t.r + 250) continue;
      return { x, z, rd, p };
    }
    return null;
  }
  function sensorPoint() {
    if (cam.mode !== 1) return sensor.stare || (sensor.track ? { x: sensor.track.x, y: sensor.track.y, z: sensor.track.z } : null);
    if (sensor.track) return { x: sensor.track.x, y: sensor.track.y, z: sensor.track.z };
    return sensor.stare || sensor.ground;
  }
  /** Is the sensor actually watching (x,z) — or a polyline — right now? */
  function watching(x, z, rad, pts) {
    if (cam.mode !== 1 || UI.isChartOpen() || Game.briefInFlight || sensor.obscured || sensor.fov > 15) return false;
    const p = sensorPoint(); if (!p) return false;
    if (!pts) return Math.hypot(p.x - x, p.z - z) < rad;
    for (let k = 0; k + 3 < pts.length; k += 2) {
      const ax = pts[k], az = pts[k + 1], bx = pts[k + 2], bz = pts[k + 3], L2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const t = clamp(((p.x - ax) * (bx - ax) + (p.z - az) * (bz - az)) / L2, 0, 1);
      if (Math.hypot(ax + (bx - ax) * t - p.x, az + (bz - az) * t - p.z) < rad) return true;
    }
    return false;
  }

  /* ---------- Request builders ---------- */
  function mkReq(type, unit, o) {
    return Object.assign({ id: nextId++, type, unit, created: Game.missionTime, state: 'new', ackAt: null, repeated: false,
      cov: { need: 0, got: 0 }, answer: null, correct: false, err: null, askAnswer: false, title: TITLES[type] }, o);
  }
  const BUILD = {
    locate() {
      const towns = Game.F.towns.filter(t => Math.hypot(wdW(t.x - m.nai.x), wdW(t.z - m.nai.z)) < 9000);
      const opts = roads.filter(r => towns.includes(r.a) || towns.includes(r.b));
      if (!opts.length) return null;
      const rd = opts[Math.floor(rng() * opts.length)], fromA = towns.includes(rd.a);
      const from = fromA ? rd.a : rd.b, to = fromA ? rd.b : rd.a, dir = fromA ? 1 : -1;
      const s0 = fromA ? 150 : rd.P.len - 150;
      const bus = Entities.add({ kind: 'bus', color: 0xe0b020, upperColor: 0xe8c040, path: rd.P, s: clamp(s0 + dir * 13 * 120, 0, rd.P.len), dir, speed: 11, state: 'drive' });
      const tu = U(from, { x: m.nai.x, z: m.nai.z });
      return mkReq('locate', 'ANVIL 2', { target: bus, deadline: Game.missionTime + 360, mark: { kind: 'circle', x: tu.x, z: tu.z, r: 3000, label: 'BUS LAST SEEN' },
        call: `${m.callsign}, ANVIL 2. Looking for a yellow bus that left ${from.name} about two minutes ago on the road towards ${to.name}. Request its current grid. Over.` });
    },
    route() {
      const opts = roads.filter(r => r.P.len > 4500);
      if (!opts.length) return null;
      const rd = opts[Math.floor(rng() * opts.length)], s0 = 500 + rng() * (rd.P.len - 4000), s1 = s0 + 3000;
      const pts = []; for (let s = s0; s <= s1 + 1; s += 150) { const p = roadPoint(rd, s); pts.push(p.x, p.z); }
      const stopped = rng() < 0.5;
      if (stopped) {
        const p = roadPoint(rd, s0 + 400 + rng() * 2200);
        Entities.add({ kind: rng() < 0.5 ? 'truck' : 'car', color: 0x6a6a5a, x: p.x - p.dz * 3.5, z: p.z + p.dx * 3.5, dx: p.dx, dz: p.dz, routeStop: true });
        Entities.add({ type: 'per', x: p.x - p.dz * 7, z: p.z + p.dx * 7, anchor: { x: p.x - p.dz * 7, z: p.z + p.dx * 7, r: 6 }, wait: 5 });
      }
      const a = { x: pts[0], z: pts[1] }, b = { x: pts[pts.length - 2], z: pts[pts.length - 1] };
      return mkReq('route', m.patrol.name, { pts, truth: stopped, deadline: Infinity, window: 180, mark: { kind: 'route', pts, label: 'ROUTE WATCH' },
        call: `${m.callsign}, ${m.patrol.name}. We move down the ${rd.a.name}–${rd.b.name} road shortly. Request you watch the stretch from grid ${g(a.x, a.z)} to grid ${g(b.x, b.z)} for three minutes and report anything stopped on it. Over.`,
        question: `${m.callsign}, ${m.patrol.name}. Send route status, over.`, answers: [['ROUTE CLEAR', false], ['VEHICLE STOPPED ON ROUTE', true]] });
    },
    overwatch() {
      const pat = Entities.list.filter(e => e.patrol);
      if (!pat.length || pat.some(e => e.state !== 'drive')) return null;
      const lead = pat.reduce((a, b) => (b.s * b.dir > a.s * a.dir ? b : a)), dir = lead.dir;
      const haltS = clamp(lead.s + dir * 1100, 300, lead.path.len - 300);
      const order = pat.slice().sort((a, b) => b.s * dir - a.s * dir);
      const until = Game.missionTime + 100 + 240;
      order.forEach((e, i) => { e.haltAt = clamp(haltS - dir * 45 * i, 0, e.path.len); e.haltUntil = until; });
      const hp = roadPoint({ P: lead.path }, haltS);
      return mkReq('overwatch', m.patrol.name, { x: hp.x, z: hp.z, truth: false, deadline: Infinity, windowStart: Game.missionTime + 100, window: 240,
        mark: { kind: 'point', x: hp.x, z: hp.z, label: `${m.patrol.name} HALT` },
        call: `${m.callsign}, ${m.patrol.name}. Halting at grid ${g(hp.x, hp.z)} in about a minute to inspect a culvert, four minutes on the ground. Request overwatch: tell us if any vehicle comes within 500 metres. Over.`,
        question: `${m.callsign}, ${m.patrol.name}. Mounting up. Did any vehicle come within 500 metres of us? Over.`, answers: [['YES — VEHICLE CAME CLOSE', true], ['NO — NOTHING CAME CLOSE', false]] });
    },
    lost() {
      const s = offRoadSpot(300, 900); if (!s) return null;
      const veh = Entities.add({ cls: 'friendly', kind: 'patrol', color: 0xb8a274, cover: 0xff7a00, x: s.x, z: s.z, dx: Math.cos(rng() * 6.28), dz: Math.sin(rng() * 6.28), lost: true });
      Entities.add({ type: 'per', cls: 'friendly', x: s.x + 6, z: s.z + 3, anchor: { x: s.x + 6, z: s.z + 3, r: 5 }, wait: 3, color: 0x6a6a4a });
      const a = rng() * 6.28, d = 600 + rng() * 600, lx = s.x + Math.cos(a) * d, lz = s.z + Math.sin(a) * d;
      return mkReq('lost', 'TALLY 3', { target: veh, deadline: Game.missionTime + 540, mark: { kind: 'circle', x: lx, z: lz, r: 1600, label: 'TALLY SEARCH AREA' },
        call: `${m.callsign}, TALLY 3. We have lost comms with our recovery truck. Last reported near grid ${g(lx, lz)} about twenty minutes ago, probably off the road. Tan utility vehicle with an orange marker panel on the roof. Request you search and send its grid. Over.` });
    },
    signal() {
      const s = offRoadSpot(150, 450); if (!s) return null;
      const r = rng(), truth = r < 0.34 ? 'veh' : r < 0.67 ? 'per' : 'none';
      if (truth === 'veh') for (let i = 0; i < 2; i++) Entities.add({ kind: i ? 'pickup' : 'car', color: [0x30343a, 0xb8bcc0][i], x: s.x + i * 7, z: s.z + i * 3, dx: 1, dz: 0.3 });
      if (truth === 'per') for (let i = 0; i < 5; i++) Entities.add({ type: 'per', x: s.x + (rng() - 0.5) * 10, z: s.z + (rng() - 0.5) * 10, anchor: { x: s.x, z: s.z, r: 8 }, wait: rng() * 10 });
      const a = rng() * 6.28, d = rng() * 200, cx = s.x + Math.cos(a) * d, cz = s.z + Math.sin(a) * d;
      return mkReq('signal', 'SIGNET', { x: s.x, z: s.z, truth, deadline: Game.missionTime + 420, mark: { kind: 'circle', x: cx, z: cz, r: 300, label: 'SIGNET DF AREA' },
        call: `${m.callsign}, SIGNET. A short transmission was direction-found to the area of grid ${g(cx, cz)}, plus or minus 300 metres, in open ground. Request eyes on: what is there? Over.`,
        answers: [['VEHICLES PRESENT', 'veh'], ['PEOPLE ON FOOT ONLY', 'per'], ['NOTHING THERE', 'none']] });
    },
    urgent() {
      const opts = roads.filter(r => r.P.len > 3000);
      if (!opts.length) return null;
      const rd = opts[Math.floor(rng() * opts.length)], p = roadPoint(rd, 1200 + rng() * (rd.P.len - 2400));
      const blocked = rng() < 0.5;
      if (blocked) {
        Entities.add({ kind: 'truck', color: 0x7a3a24, x: p.x, z: p.z, dx: -p.dz, dz: p.dx, blocker: true });
        for (let i = 0; i < 2; i++) Entities.add({ type: 'per', x: p.x + p.dx * (6 + i * 3), z: p.z + p.dz * (6 + i * 3), anchor: { x: p.x + p.dx * 7, z: p.z + p.dz * 7, r: 5 }, wait: 4 });
      }
      const dest = rd.b;
      return mkReq('urgent', 'MERCY 6', { x: p.x, z: p.z, truth: blocked, deadline: Game.missionTime + 180, mark: { kind: 'point', x: p.x, z: p.z, label: 'MERCY ROAD CHECK' },
        call: `${m.callsign}, MERCY 6, PRIORITY. Medical evacuation en route to ${dest.name}; we need the road at grid ${g(p.x, p.z)}. Is it passable? Need your answer within three minutes. Over.`,
        answers: [['ROAD PASSABLE', false], ['ROAD BLOCKED', true]] });
    },
  };

  /* ---------- Lifecycle ---------- */
  function reset(mission) {
    m = mission; reqs = []; log = []; later = []; nextId = 1;
    rng = mulberry32(m.id * 131 + 7);
    roads = areaRoads();
    const types = ['locate', 'route', 'overwatch', 'lost', 'signal', 'urgent'];
    for (let i = types.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [types[i], types[j]] = [types[j], types[i]]; }
    schedule = [];
    let t = 110 + rng() * 60;
    for (const ty of types) { if (t > m.onStation - 240) break; schedule.push({ t, type: ty }); t += 170 + rng() * 140; }
    $('radio-log').classList.remove('hidden');
    renderLog();
    say('NET', `${m.callsign} checking in on station. Ground units on this net: ${m.patrol.name}, MERCY 6, ANVIL 2, TALLY 3, SIGNET.`, 'sys');
  }
  function hide() { $('radio-log').classList.add('hidden'); $('comms').classList.add('hidden'); if (window.speechSynthesis) window.speechSynthesis.cancel(); }

  function update(dt) {
    if (!m) return;
    const t = Game.missionTime;
    while (schedule.length && t >= schedule[0].t) {
      const s = schedule.shift();
      let r = BUILD[s.type]();
      if (!r) { const alt = Object.keys(BUILD).find(k => k !== s.type && !reqs.some(q => q.type === k)); if (alt) r = BUILD[alt](); }
      if (r) { reqs.push(r); say(r.unit, r.call); toast(`RADIO — ${r.unit} CALLING. PRESS T`, 3500); }
    }
    while (later.length && t >= later[0].t) { const l = later.shift(); say(l.from, l.text); }
    for (const r of reqs) {
      if (r.state === 'new') {
        if (!r.repeated && t - r.created > 45) { r.repeated = true; say(r.unit, `${m.callsign}, ${r.unit}, radio check, how copy? Over.`); }
        if (t - r.created > 90) { r.state = 'ignored'; say(r.unit, `Nothing heard from ${m.callsign}. ${r.unit} out.`); }
        continue;
      }
      if (r.state !== 'ack') continue;
      // Watch windows.
      if (r.type === 'route' || r.type === 'overwatch') {
        const ws = r.windowStart, we = ws + r.window;
        if (t >= ws && t < we) {
          r.cov.need += dt;
          if (r.type === 'route' ? watching(0, 0, 450, r.pts) : watching(r.x, r.z, 500)) r.cov.got += dt;
          if (r.type === 'overwatch' && !r.truth) {
            for (const e of Entities.list) if (e.type === 'veh' && !e.patrol && e.cls !== 'friendly' && Math.hypot(e.x - r.x, e.z - r.z) < 500) { r.truth = true; break; }
          }
        }
        if (t >= we && !r.askAnswer) { r.askAnswer = true; r.deadline = t + 120; say(r.unit, r.question); }
      }
      if (t > r.deadline) {
        r.state = 'failed';
        say(r.unit, `${m.callsign}, ${r.unit}. No longer required. Out.`);
      }
    }
    renderLog();
  }

  /** Player reply. */
  function reply(r, act) {
    const t = Game.missionTime, me = m.callsign;
    if (act === 'wilco') {
      r.state = 'ack'; r.ackAt = t;
      if (r.type === 'route') r.windowStart = t + 20;
      say(me, `${r.unit}, ${me}. Wilco${r.type === 'route' ? ', eyes on the route in twenty seconds' : r.type === 'overwatch' ? ', will cover your halt' : ''}. Out.`, 'self');
    } else if (act === 'unable') {
      r.state = 'declined'; if (r.ackAt == null) r.ackAt = t;
      say(me, `${r.unit}, ${me}. Unable at this time, tasked elsewhere. Out.`, 'self');
      sayLater(4, r.unit, `Copy unable. ${r.unit} out.`);
      if (r.type === 'overwatch') Entities.list.filter(e => e.patrol).forEach(e => { e.haltUntil = 0; });
    } else if (act === 'grid') {
      const p = sensorPoint();
      if (!p) { toast('PUT THE SENSOR CROSS ON IT FIRST (V), OR TRACK IT (K)'); return; }
      r.state = 'done'; r.answerAt = t;
      r.err = Math.hypot(p.x - r.target.x, p.z - r.target.z);
      r.correct = r.err < 400;
      say(me, `${r.unit}, ${me}. ${r.type === 'lost' ? 'Your vehicle' : 'Yellow bus'} at grid ${g(p.x, p.z)}. Over.`, 'self');
      sayLater(18 + rng() * 10, r.unit, r.err < 150 ? `${me}, ${r.unit}. Good grid, we have it. Thanks. Out.`
        : r.err < 400 ? `${me}, ${r.unit}. Found it, a little off your grid. Thanks. Out.`
          : `${me}, ${r.unit}. Nothing at that grid. We'll keep looking. Out.`);
    } else {
      // Question answers: act is the answer value.
      r.state = 'done'; r.answerAt = t; r.answer = act;
      r.correct = act === r.truth;
      const label = r.answers.find(a => a[1] === act)[0];
      say(me, `${r.unit}, ${me}. ${label.charAt(0) + label.slice(1).toLowerCase()}. Over.`, 'self');
      const good = r.correct;
      const fb = {
        route: good ? 'Copy, matches what we found. Out.' : 'That is not what we found on the ground. Out.',
        overwatch: good ? 'Copy, thanks for the cover. Out.' : 'Copy... our sentries saw it differently. Out.',
        signal: good ? 'Copy, that fits our picture. Out.' : 'Copy. Our follow-up found something different. Out.',
        urgent: good ? (r.truth ? 'Copy blocked, taking the long way round. Out.' : 'Copy passable, moving now. Out.') : (r.truth ? 'We hit a blocked road. Turning back. Out.' : 'We took the long way for nothing. Out.'),
      }[r.type];
      sayLater(15 + rng() * 10, r.unit, `${me}, ${r.unit}. ${fb}`);
      if (r.type === 'overwatch') Entities.list.filter(e => e.patrol).forEach(e => { e.haltUntil = 0; });
    }
    renderPanel(); renderLog();
  }

  /* ---------- Comms panel ---------- */
  const isOpen = () => !$('comms').classList.contains('hidden');
  function toggle() {
    if (isOpen()) { $('comms').classList.add('hidden'); $('radio-log').classList.remove('hidden'); }
    else { $('comms').classList.remove('hidden'); $('radio-log').classList.add('hidden'); renderPanel(); }
  }
  function options(r) {
    if (r.state === 'new') return [['WILCO', 'wilco'], ['UNABLE', 'unable']];
    if (r.state !== 'ack') return [];
    if (r.type === 'locate' || r.type === 'lost') return [['SEND SENSOR GRID', 'grid'], ['UNABLE', 'unable']];
    if (r.type === 'route' || r.type === 'overwatch') return r.askAnswer ? r.answers.map(a => [a[0], a[1]]) : [['UNABLE', 'unable']];
    return r.answers.map(a => [a[0], a[1]]).concat([['UNABLE', 'unable']]);
  }
  function status(r) {
    const t = Game.missionTime;
    if (r.state === 'new') return `Acknowledge within ${fmtMS(Math.max(0, 90 - (t - r.created)))}`;
    if (r.type === 'route' || r.type === 'overwatch') {
      const ws = r.windowStart, we = ws + r.window, pct = r.cov.need ? Math.round(r.cov.got / r.cov.need * 100) : 0;
      if (t < ws) return `Watch starts in ${fmtMS(ws - t)}`;
      if (t < we) return `WATCH NOW: ${fmtMS(we - t)} left · coverage ${pct}% ${watching(r.x || 0, r.z || 0, r.type === 'route' ? 450 : 500, r.type === 'route' ? r.pts : null) ? '(ON)' : '(OFF)'}`;
      return `Answer by ${fmtHM(m.departClock + r.deadline)} · coverage ${pct}%`;
    }
    return `Answer by ${fmtHM(m.departClock + r.deadline)} (${fmtMS(Math.max(0, r.deadline - t))})`;
  }
  /** The request that F1–F4 apply to: the oldest one waiting for input. */
  function topActionable() { return reqs.find(r => r.state === 'new') || reqs.find(r => r.state === 'ack' && options(r).length > 1); }
  function renderPanel() {
    if (!isOpen()) return;
    const active = reqs.filter(r => r.state === 'new' || r.state === 'ack'), closed = reqs.filter(r => r.state !== 'new' && r.state !== 'ack');
    const top = topActionable();
    $('comms').innerHTML = `<h2>COMMS — ${esc(m.callsign)}</h2>
      <div class="note">Voice ${voice ? 'ON' : 'OFF'} (N). F1–F4 answer the top request. Grid replies use the point under the sensor cross or the tracked object.</div>
      ${active.length ? active.map(r => `<div class="req ${r.state}"><div class="rh">${esc(r.unit)} — ${esc(r.title)}${r === top ? ' ◀' : ''}</div>
        <div>${esc(r.askAnswer ? r.question : r.call)}</div><div class="note">${esc(status(r))}</div>
        <div>${options(r).map((o, i) => `<button class="btn" data-r="${r.id}" data-i="${i}">${r === top ? `F${i + 1} ` : ''}${esc(o[0])}</button>`).join('')}
        ${r.mark ? `<button class="btn" data-go="${r.id}">GO DIRECT</button>` : ''}</div></div>`).join('')
        : '<div class="note" style="margin:8px 0">No open requests.</div>'}
      ${closed.length ? `<div class="note">CLOSED: ${closed.map(r => `${esc(r.unit)} ${esc(r.title)} (${r.state})`).join(' · ')}</div>` : ''}
      <div class="log">${log.slice().reverse().map(l => `<div><b>${fmtHM(l.clock)} ${esc(l.from)}:</b> ${esc(l.text)}</div>`).join('')}</div>
      <div><button class="btn primary" id="comms-close">CLOSE [T]</button></div>`;
    $('comms').querySelectorAll('button[data-r]').forEach(b => {
      b.onclick = () => { const r = reqs.find(q => q.id === +b.dataset.r); const o = options(r)[+b.dataset.i]; if (o) reply(r, o[1]); };
    });
    $('comms').querySelectorAll('button[data-go]').forEach(b => {
      b.onclick = () => {
        const r = reqs.find(q => q.id === +b.dataset.go), mk = r.mark;
        const p = mk.kind === 'route' ? { x: mk.pts[Math.floor(mk.pts.length / 4) * 2], z: mk.pts[Math.floor(mk.pts.length / 4) * 2 + 1] } : { x: mk.x, z: mk.z };
        host.directTo(p.x, p.z, mk.label);
      };
    });
    $('comms-close').onclick = toggle;
  }
  function quick(i) { const r = topActionable(); if (!r) { toast('NO RADIO CALL WAITING'); return; } const o = options(r)[i]; if (o) reply(r, o[1]); }
  function tick(dt) { renderTimer += dt; if (renderTimer > 1) { renderTimer = 0; renderPanel(); } }

  /* ---------- Map overlay & scoring ---------- */
  function marks() { return reqs.filter(r => r.mark).map(r => ({ ...r.mark, done: r.state !== 'new' && r.state !== 'ack' })); }
  function results() {
    const items = reqs.map(r => {
      const ackDelay = r.ackAt != null ? r.ackAt - r.created : null;
      let resp = ackDelay == null ? 0 : ackDelay <= 20 ? 3 : ackDelay <= 45 ? 2 : ackDelay <= 90 ? 1 : 0;
      let task = 0, outcome;
      const covF = r.cov.need ? r.cov.got / r.cov.need : 0;
      if (r.state === 'ignored') { resp = 0; outcome = 'Never acknowledged'; }
      else if (r.state === 'declined') { task = 1; outcome = 'Declined (UNABLE)'; }
      else if (r.state === 'failed' || r.state === 'ack' || r.state === 'new') {
        outcome = r.state === 'failed' ? 'Acknowledged, but no answer in time' : 'Still open at end of mission';
        if (r.type === 'route' || r.type === 'overwatch') { task = Math.round(covF * 40) / 10; outcome += `; watched ${Math.round(covF * 100)}%`; }
      } else if (r.type === 'locate' || r.type === 'lost') {
        task = r.err < (r.type === 'lost' ? 200 : 150) ? 5 : r.err < 400 ? 3 : r.err < 1000 ? 1 : 0;
        outcome = `Grid sent ${r.err < 1000 ? Math.round(r.err) + ' m' : fmtKm(r.err) + ' km'} off`;
      } else if (r.type === 'route' || r.type === 'overwatch') {
        task = Math.round(covF * 40) / 10 + (r.correct ? 3 : 0);
        outcome = `${r.correct ? 'Correct' : 'Wrong'} answer; watched ${Math.round(covF * 100)}%`;
      } else if (r.type === 'signal') { task = r.correct ? 5 : 0; outcome = r.correct ? 'Correct' : `Wrong — there were ${{ veh: 'vehicles', per: 'people on foot', none: 'nobody' }[r.truth]}`; }
      else if (r.type === 'urgent') { task = (r.correct ? 4 : 0) + (r.answerAt - r.created <= 120 ? 1 : 0); outcome = `${r.correct ? 'Correct' : 'Wrong'}, answered in ${fmtMS(r.answerAt - r.created)}`; }
      const score = Math.round((resp + task) * 10) / 10, max = 3 + MAX[r.type];
      return { clock: m.departClock + r.created, unit: r.unit, title: r.title, outcome, score, max, correct: r.correct,
        cls: score >= max * 0.7 ? 'good' : score >= max * 0.4 ? 'mid' : 'bad', ackDelay };
    });
    const acks = items.filter(i => i.ackDelay != null).map(i => i.ackDelay);
    const watch = reqs.filter(r => (r.type === 'route' || r.type === 'overwatch') && r.cov.need > 0);
    return {
      items,
      avgAck: acks.length ? acks.reduce((a, b) => a + b, 0) / acks.length : null,
      coverage: watch.length ? watch.reduce((a, r) => a + r.cov.got, 0) / watch.reduce((a, r) => a + r.cov.need, 0) : null,
      ignored: reqs.filter(r => r.state === 'ignored').length,
    };
  }
  return {
    reset, hide, update, tick, toggle, isOpen, quick, marks, results,
    toggleVoice() { voice = !voice; if (!voice && window.speechSynthesis) window.speechSynthesis.cancel(); toast(`RADIO VOICE ${voice ? 'ON' : 'OFF'}`); renderPanel(); },
    get reqs() { return reqs; },
  };
})();

/* ==========================================================================
   E13 — MISSION FLOW & MAIN LOOP
   --------------------------------------------------------------------------
   loading -> package -> flying -> debrief -> (re-fly | new mission)
   ========================================================================== */
const Game = {
  state: 'loading', F: null, mission: null, chart: null, photos: [], missionCount: parseInt(URLP.get('mission'), 10) || 0,
  marks: [], bearings: [], fix: null, report: {}, ownTrack: [], missionTime: 0, simTime: 0, timeScale: 1,
  route: { pts: [], active: 0, endOrbit: true },
  briefInFlight: false, ending: false, voi: null, voiMoving: 0, voiSeen: 0, voiSamples: [], reveal: null,
};
const host = {
  state: () => Game.state,
  clock: () => Game.mission.departClock + Game.missionTime,
  missionTime: () => Game.missionTime,
  own: () => (Game.state === 'flying' ? { x: flight.pos.x, z: flight.pos.z, hdg: flight.heading / D2R } : null),
  orbit: () => (flight.ap.on && flight.ap.mode === 'orbit' ? { x: flight.ap.ox, z: flight.ap.oz, r: flight.ap.r } : null),
  setFix: (p) => { Game.fix = p; toast(`EMITTER FIX PLACED — GRID ${gridRef(Game.mission, p.x, p.z)}`); },
  endMission: () => endMission('rtb'),
  commsMarks: () => Comms.marks(),
  get route() { return Game.route; },
  navActive: () => flight.ap.on && flight.ap.mode === 'nav',
  addWaypoint(x, z) {
    const R = Game.route;
    if (R.pts.length >= 12) { toast('ROUTE FULL (12 WAYPOINTS)'); return; }
    if (this.navActive() || R.active >= R.pts.length) { /* keep sequencing state */ }
    R.pts.push({ x, z });
    toast(`WP${R.pts.length} ADDED — GRID ${gridRef(Game.mission, x, z)}`);
  },
  removeWaypoint(i) {
    const R = Game.route;
    R.pts.splice(i, 1);
    if (i < R.active) R.active--;
    if (this.navActive() && R.active >= R.pts.length) { flight.ap.mode = 'hdg'; flight.ap.hdg = flight.heading; toast('NAV OFF — NO WAYPOINTS AHEAD'); }
  },
  clearRoute() {
    Game.route.pts = []; Game.route.active = 0;
    if (this.navActive()) { flight.ap.mode = 'hdg'; flight.ap.hdg = flight.heading; }
    toast('ROUTE CLEARED');
  },
  flyRoute() {
    const R = Game.route;
    if (!R.pts.length) { toast('NO ROUTE — ADD WAYPOINTS ON THE MAP (M)'); return; }
    if (R.active >= R.pts.length) R.active = 0;
    Object.assign(flight.ap, { on: true, mode: 'nav' });
    if (!flight.ap.alt || Math.abs(flight.ap.alt - flight.pos.y) > 3000) flight.ap.alt = flight.pos.y;
    toast(`NAV ENGAGED — WP${R.active + 1}, GRID ${gridRef(Game.mission, R.pts[R.active].x, R.pts[R.active].z)}`);
  },
  /** Replace the route with a single point and fly to it (used by radio requests). */
  directTo(x, z, label) {
    Game.route = { pts: [{ x, z }], active: 0, endOrbit: true };
    this.flyRoute();
    if (label) toast(`DIRECT TO ${label} — WILL ORBIT ON ARRIVAL`);
  },
  routeLayer() {
    const R = Game.route;
    return { pts: R.pts, active: this.navActive() ? R.active : 0, engaged: this.navActive(), from: R.pts.length ? { x: flight.pos.x, z: flight.pos.z } : null };
  },
  friends: () => {
    const pat = Entities.list.filter(e => e.patrol);
    return pat.length ? [{ x: pat[0].x, z: pat[0].z, label: Game.mission.patrol.name }] : [];
  },
  get marks() { return Game.marks; },
  get bearings() { return Game.bearings; },
  get fix() { return Game.fix; },
  get report() { return Game.report; },
  get ownTrack() { return Game.ownTrack; },
  get reveal() { return Game.reveal; },
  tasksStatus() {
    const v = Game.voi, tagged = Entities.list.filter(e => e.tag);
    return {
      track: !v ? '-' : v.state === 'waitDepart' ? 'Vehicle not yet seen moving.' : `Eyes on ${fmtMS(Game.voiSeen)} of ${fmtMS(Game.voiMoving)} moving${v.tag === 'voi' ? ' · tagged VOI' : ''}.`,
      classify: `${tagged.length} tag(s): ${tagged.filter(e => e.tag === 'friendly').length} friendly, ${tagged.filter(e => e.tag === 'civilian').length} civilian, ${tagged.filter(e => e.tag === 'unknown').length} unknown, ${tagged.filter(e => e.tag === 'voi').length} VOI.`,
      emitter: `${emitterActive() ? 'ACTIVE now.' : 'Silent now.'} ${Game.bearings.length} line(s) of bearing.`,
    };
  },
};

const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
function setLoading(main, sub = '') {
  $('loading').classList.remove('hidden');
  $('loading-main').innerHTML = `${esc(main)}<span class="blink">_</span>`;
  $('loading-sub').textContent = sub;
}
async function waitChunks(keys, label) {
  while (!Chunks.allReady(keys)) { $('loading-sub').textContent = `${label} ${Chunks.progress(keys)}/${keys.length}`; await new Promise(r => setTimeout(r, 60)); }
}

/** Switch region if needed, plan a mission, build its map and imagery, show the package. */
async function prepareMission(isNew) {
  Game.state = 'loading';
  UI.hideBriefing(); UI.hideDebrief(); UI.closeChart(); UI.hideReport(); Comms.hide();
  setLoading('PREPARING MISSION PACKAGE');
  await nextFrame();
  if (isNew || !Game.mission) {
    Game.missionCount++;
    const mr = mulberry32(SEED * 1009 + Game.missionCount * 7919);
    const forced = BIOMES.findIndex(b => b.key === URLP.get('region'));
    const region = forced >= 0 ? forced : Math.floor(mr() * BIOMES.length);
    if (!Game.F || region !== BIOME) {
      setLoading(`SURVEYING ${BIOMES[region].name}`, BIOMES[region].blurb.toUpperCase());
      await nextFrame();
      Pool.clearQueue(); Chunks.reset();
      setRegion(region);
      Game.F = buildFeatures();
      Pool.setup(makeWK(), workerFeatures(Game.F));
    }
    let m = null;
    for (let tries = 0; !m && tries < 5; tries++) { try { m = generateMission(Game.F, mulberry32(SEED * 1013 + Game.missionCount * 7907 + tries)); } catch (e) { console.warn(e.message); } }
    if (!m) { setLoading('NO SUITABLE TASKING IN THIS REGION', 'Reload with a different ?seed='); return; }
    Game.mission = m; Game.chart = null; UI.viewSet = false;
  }
  const m = Game.mission;
  if (!Game.chart) {
    const k1 = Chunks.request(m.nai.x, m.nai.z, 9500, -1e6);
    const k2 = Chunks.request(m.poi.start.x, m.poi.start.z, 1500, -1e6);
    const k3 = m.count ? Chunks.request(m.count.x, m.count.z, 1500, -1e6) : [];
    const chartP = requestChartStrips(m, -9e5);
    Chunks.request(m.start.x, m.start.z, 12000, -5e5);
    $('loading-main').innerHTML = 'DRAWING THE AREA MAP<span class="blink">_</span>';
    const G = await chartP;
    await nextFrame();
    Game.chart = buildChart(m, Game.F, G);
    describeMission(m, Game.F, Game.chart.lakes);
    $('loading-main').innerHTML = 'PULLING ARCHIVE IMAGERY<span class="blink">_</span>';
    await waitChunks([...k1, ...k2, ...k3], 'TERRAIN');
    Game.photos = makeImagery(m);
  }
  Clouds.configure(m.weather, WSEED * 31 + m.id);
  scene.fog.far = Math.min(m.weather.visMi * 1609, 22000);
  scene.fog.near = Math.min(1500, scene.fog.far * 0.2);
  Game.fogBase = { near: scene.fog.near, far: scene.fog.far };
  Game.state = 'briefing';
  $('loading').classList.add('hidden');
  UI.showBriefing(m, Game.chart, Game.photos, false);
}

async function beginMission() {
  const m = Game.mission;
  UI.hideBriefing(); UI.hideDebrief(); UI.closeChart(); UI.hideReport();
  Game.state = 'loading'; Game.briefInFlight = false; Game.ending = false;
  const keys = Chunks.request(m.start.x, m.start.z, 9000, -5e5);
  if (!Chunks.allReady(keys)) { setLoading('LAUNCHING — EN ROUTE TO THE START POINT'); await waitChunks(keys, 'TERRAIN'); }
  $('loading').classList.add('hidden');
  const f = flight, alt = m.altFt / M2FT, v = m.tasKt * KT2MS;
  f.pos.set(m.start.x, alt, m.start.z);
  f.heading = m.start.hdg * D2R; f.pitch = 0; f.bank = 0; f.pitchRate = 0;
  f.speed = v; f.throttle = f.power = powerFor(v, alt);
  f.stickPitch = f.stickRoll = 0; f.vs = 0; f.stall = 0; f.crashed = false;
  Object.assign(f.ap, { on: true, mode: 'hdg', hdg: f.heading, alt, r: 7000 });
  Entities.spawn(m, Game.F);
  Comms.reset(m);
  Game.route = { pts: [], active: 0, endOrbit: true };
  Game.voi = Entities.list.find(e => e.cls === 'voi');
  Object.assign(Game, { marks: [], bearings: [], fix: null, report: {}, ownTrack: [{ x: f.pos.x, z: f.pos.z }], missionTime: 0, timeScale: 1,
    voiMoving: 0, voiSeen: 0, voiSamples: [], reveal: null });
  Object.assign(sensor, { az: f.heading, el: -30 * D2R, fov: 20, stare: null, track: null, obscuredTime: 0 });
  setView(0);
  resetCamera();
  Clouds.update(0, f.pos);
  paused = false;
  Game.state = 'flying';
  $('mission-line').textContent = `TASKING ${m.id} // ${m.nai.name} // ${BIOMES[m.biome].name}`;
  toast(`AT THE SP — HEADING ${fmtHdg(m.start.hdg)}° TO ${m.nai.name}. V SENSOR · O ORBIT · M MAP · E REPORT · H HELP`, 7000);
}
function closeFlightBriefing() { Game.briefInFlight = false; UI.hideBriefing(); }

function endMission(reason) {
  if (Game.state !== 'flying' || Game.ending) return;
  Game.ending = true;
  const m = Game.mission, L = Entities.list;
  const patrol = L.filter(e => e.patrol), civ = L.filter(e => e.cls === 'civilian');
  const decoy = L.find(e => e.decoy);
  const R = {
    end: reason, time: Game.missionTime,
    poi: { moving: Game.voiMoving, seen: Game.voiSeen, tagged: Game.voi.tag === 'voi', decoyTagged: decoy && decoy.tag === 'voi' },
    cls: {
      friendlyTotal: patrol.length, friendlyCorrect: patrol.filter(e => e.tag === 'friendly').length,
      friendlyWrong: patrol.filter(e => e.tag && e.tag !== 'friendly').length,
      civCorrect: civ.filter(e => e.tag === 'civilian').length,
      civWrong: civ.filter(e => (e.tag === 'friendly' || e.tag === 'voi' || (e.tag === 'unknown' && !e.decoy))).length,
    },
    count: { reported: Game.report.count ?? null, truth: m.count ? m.count.n : 0 },
    emitter: { fix: Game.fix, truth: m.emitter, bearings: Game.bearings.length },
    extentPts: Game.ownTrack,
    comms: Comms.results(),
  };
  Comms.hide();
  Game.reveal = { poiSamples: Game.voiSamples, decoyPath: m.decoy.path, emitter: m.emitter };
  const res = evaluateMission(m, R);
  Game.state = 'debrief';
  setView(0);
  UI.closeChart(); UI.hideBriefing(); UI.hideReport();
  UI.showDebrief(m, res);
}

$('bf-begin').onclick = () => { if (Game.briefInFlight) closeFlightBriefing(); else beginMission(); };
$('bf-newmission').onclick = () => prepareMission(true);
$('db-refly').onclick = () => beginMission();
$('db-new').onclick = () => prepareMission(true);
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
let fpsFrames = 0, fpsTime = 0, streamTimer = 0, trackTimer = 0, crashTimer = 0, reportTimer = 0;

function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05);
  Chunks.processReady(Game.state === 'flying' ? 1 : 3);
  if (Game.state !== 'flying') return;
  const f = flight, m = Game.mission;
  const input = readInput();
  const flyInput = cam.mode === 1 ? { pitch: 0, roll: 0, throttle: input.throttle } : input;
  if (!paused) {
    const simDt = dt * Game.timeScale, steps = Math.ceil(simDt / 0.034), h = simDt / steps;
    for (let s = 0; s < steps; s++) {
      updateFlight(h, flyInput);
      Game.missionTime += h; Game.simTime += h;
      Entities.update(h, Game.missionTime);
      trackTimer += h;
      if (trackTimer >= 2) {
        trackTimer = 0;
        Game.ownTrack.push({ x: f.pos.x, z: f.pos.z });
        const v = Game.voi;
        if (v.state === 'drive') Game.voiSamples.push({ x: v.x, z: v.z, seen: Game.lastSeen });
      }
    }
    updateAircraftVisual(simDt, Game.simTime);
    Clouds.update(simDt, f.pos);
    Comms.update(simDt);
    if (f.crashed) { crashTimer += dt; if (crashTimer > 2) { crashTimer = 0; endMission('crash'); } }
    if (Game.missionTime >= m.onStation) { toast('OFF STATION — RETURNING TO BASE', 3000); endMission('time'); }
  }
  // Sensor fog: the sensor sees further through haze than the eye.
  const fb = Game.fogBase;
  if (cam.mode === 1) { scene.fog.near = Math.max(fb.far * 0.55, 9000); scene.fog.far = Math.min(fb.far * 1.5, 30000); }
  else { scene.fog.near = fb.near; scene.fog.far = fb.far; }

  streamTimer += dt;
  if (streamTimer > 0.3) {
    streamTimer = 0;
    Chunks.nextTick();
    Chunks.request(f.pos.x, f.pos.z, CFG.LOAD_RADIUS, 0);
    if (cam.mode === 1 && sensor.ground) Chunks.request(sensor.ground.x, sensor.ground.z, 4000, -1000);
    Chunks.evict();
  }
  updateCamera(paused ? 0 : dt, cam.mode === 1 ? input : null);
  // Has the vehicle of interest been under observation this frame?
  const v = Game.voi;
  Game.lastSeen = voiObserved(v);
  if (!paused && v.state === 'drive') { const sdt = dt * Game.timeScale; Game.voiMoving += sdt; if (Game.lastSeen) Game.voiSeen += sdt; }

  Chunks.place(f.pos.x, f.pos.z, scene.fog.far + 2500);
  Entities.render();
  sky.position.copy(camera.position);
  water.position.set(camera.position.x, CFG.WATER_LEVEL, camera.position.z);
  sun.target.position.copy(f.pos);
  sun.position.copy(f.pos).addScaledVector(SUN_DIR, 1500);
  updateHUD();
  if (cam.mode === 1) drawSensorHUD();
  UI.tick(dt);
  Comms.tick(dt);
  reportTimer += dt;
  if (reportTimer > 1 && UI.isReportOpen() && !document.activeElement.matches('input')) { reportTimer = 0; UI.renderReport(); }
  if (!UI.isChartOpen() && !Game.briefInFlight) renderer.render(scene, camera);
  fpsFrames++; fpsTime += dt;
  if (fpsTime > 0.5) { H.fps.textContent = Math.round(fpsFrames / fpsTime); fpsFrames = 0; fpsTime = 0; }
}

// Debug hook for automated testing only ("?debug=1").
if (URLP.get('debug') === '1') window.__isr = { Game, flight, sensor, Entities, UI, handleKey, cam, Comms };

/* ---------- Build tag (latest GitHub commit) ---------- */
const GH_USER = 'jellybean1979';
// On GitHub Pages the repo name comes from the URL; otherwise use this default.
const GH_REPO = (location.hostname === `${GH_USER}.github.io` && location.pathname.split('/')[1]) || 'isr-simulator';
async function updateCommitHash() {
  const el = document.getElementById('versionTag');
  const base = 'ISR SIMULATOR · by Gary Langley · build';
  try {
    const r = await fetch(`https://api.github.com/repos/${GH_USER}/${GH_REPO}/commits?per_page=1`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const [c] = await r.json();
    el.textContent = `${base} ${c.sha.slice(0, 7)}`;
    el.title = `${GH_USER}/${GH_REPO} — ${c.commit.message.split('\n')[0]} (${c.commit.author.date.slice(0, 10)})`;
  } catch (err) {
    el.textContent = `${base} local`;
    el.title = `Could not reach GitHub (${err.message})`;
  }
}

async function boot() {
  window.__started = true;   // tell the startup watchdog we are running
  updateCommitHash();
  UI.init(host);
  frame();
  await prepareMission(true);
}
boot().catch(err => { console.error(err); setLoading('ERROR', String(err.message || err)); });

/* end of isr-engine-3.js */
