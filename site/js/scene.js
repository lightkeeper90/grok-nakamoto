// Grok Nakamoto live scene. The head is a real 3D model (models/grok-nakamoto.glb); the six tiles are the six agents.
// Nothing here invents activity: a tile shows its agent's real status and schedule, and a light only travels
// when the page hands this file a real log entry (GNScene.play).
(() => {
  'use strict';
  const VER = '0.3.1';
  const LOOK = {
    research: ['book-open', '#a594f9'], quantum: ['atom', '#4ad8ec'], core: ['cpu', '#f5c04e'],
    privacy: ['eye-off', '#f58fc0'], security: ['shield', '#5fd6a2'], verify: ['check-check', '#7fb2ff'],
  };
  const D = 14, FOV = 10;                        // a long lens from far away, so near and far tiles stay close in size (the tiles use the same maths)
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let host = null, onPick = null;
  let tiles = new Map(), ids = [];
  let W = 0, H = 0, f = 1, ringR = 1.8, sinT = 0.42, cosT = 0.9, headScale = 1, ringY = 0;
  let half = 30, angle = 0.35, raf = 0, last = 0, visible = true, clock = 0;
  let lookId = null, lookUntil = 0, workingId = null, pointer = null, drag = null;
  let g = null;                                  // everything WebGL: { T, renderer, scene, camera, rig, head, glow, packets, ... }
  let libPromise = null, pulse = 0;
  const canvas = document.createElement('canvas');
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ring.setAttribute('class', 'stage-ring');
  ring.innerHTML = '<path/>';
  const poster = new Image();
  poster.className = 'stage-poster'; poster.alt = ''; poster.decoding = 'async'; poster.src = 'img/grok-nakamoto.webp?v=' + VER;

  // ---- where a tile sits: a tilted ring round the head ----
  function tilePos(i, out) {
    const th = angle + (i / ids.length) * Math.PI * 2;
    out.x = ringR * Math.cos(th);
    out.y = ringY + ringR * Math.sin(th) * sinT;
    out.z = -ringR * Math.sin(th) * cosT;
    return out;
  }
  const toScreen = (p) => { const k = f / (D - p.z); return [W / 2 + p.x * k, H / 2 - p.y * k, D / (D - p.z)]; };

  function layout() {
    if (!host) return;
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    W = r.width; H = r.height;
    f = (H / 2) / Math.tan((FOV / 2) * Math.PI / 180);
    const ppu = f / D;
    const wide = W >= 720;
    const a = Math.min(W / 2 - (wide ? 70 : 46), 470);
    const b = wide ? Math.min(a * 0.42, (H / 2 - 70) / 1.12) : (H / 2 - 62) / 1.04;
    ringR = a / ppu;
    sinT = Math.min(0.95, b / a); cosT = Math.sqrt(1 - sinT * sinT);
    ringY = (wide ? 30 : 14) / ppu;                // the near side of the ring swings lower on screen, so lift the ring a little
    headScale = Math.min(H * (wide ? 0.43 : 0.4), W * 0.4) / ppu;
    poster.style.height = (headScale * ppu * 1.57).toFixed(0) + 'px';
    const tb = host.querySelector('.tile-box'); if (tb && tb.offsetHeight) half = tb.offsetHeight / 2;
    // the ring line
    const p = { x: 0, y: 0, z: 0 }; let dstr = '';
    for (let i = 0; i <= 96; i++) {
      const th = (i / 96) * Math.PI * 2;
      p.x = ringR * Math.cos(th); p.y = ringY + ringR * Math.sin(th) * sinT; p.z = -ringR * Math.sin(th) * cosT;
      const [x, y] = toScreen(p);
      dstr += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    ring.setAttribute('viewBox', `0 0 ${W} ${H}`);
    ring.firstChild.setAttribute('d', dstr + 'Z');
    if (g) {
      g.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
      g.renderer.setSize(W, H, false);
      g.camera.aspect = W / H; g.camera.updateProjectionMatrix();
    }
    placeTiles();
  }
  function placeTiles() {
    for (const t of tiles.values()) {
      tilePos(t.i, t.pos);
      const [x, y, s] = toScreen(t.pos);
      t.el.style.transform = `translate3d(${x.toFixed(1)}px,${(y - half).toFixed(1)}px,0) scale(${Math.min(1.14, Math.max(0.84, s)).toFixed(3)})`;
      t.el.style.zIndex = t.pos.z < -0.08 ? 2 : 6;
    }
  }

  // ---- tiles ----
  function buildTiles(agents) {
    host.querySelectorAll('.tile').forEach((n) => n.remove());
    tiles = new Map(); ids = agents.map((a) => a.id);
    agents.forEach((a, i) => {
      const [ic, col] = LOOK[a.id] || ['radio', '#9aa0a8'];
      const el = document.createElement('button');
      el.className = 'tile'; el.type = 'button'; el.dataset.a = a.id; el.style.setProperty('--c', col);
      el.setAttribute('aria-label', a.name);
      el.innerHTML = `<span class="tile-box"><svg class="tile-ring" viewBox="0 0 64 64" aria-hidden="true"><rect x="1.5" y="1.5" width="61" height="61" rx="17" pathLength="100"/><rect class="p" x="1.5" y="1.5" width="61" height="61" rx="17" pathLength="100"/></svg>` +
        `<svg class="tile-icon" aria-hidden="true"><use href="icons.svg#i-${ic}"/></svg><i class="tile-flag"><svg aria-hidden="true"><use href="icons.svg#i-circle-check"/></svg></i></span>` +
        `<b>${esc(a.name.replace(/ Agent$/, ''))}</b><small></small>`;
      host.appendChild(el);
      tiles.set(a.id, { el, i, color: col, sub: el.querySelector('small'), pos: { x: 0, y: 0, z: 0 }, agent: a });
    });
  }
  function until(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    if (!(s > 3)) return 'starting';
    return s < 90 ? `next in ${Math.round(s)} s` : `next in ${Math.round(s / 60)} min`;
  }
  let offline = false;
  function paintStatus() {
    workingId = null;
    for (const t of tiles.values()) {
      const a = t.agent, working = a.status === 'working' && !offline;
      if (working && !workingId) workingId = a.id;
      t.el.classList.toggle('working', working);
      t.sub.textContent = working ? 'Working' : offline ? '' : a.nextRunAt ? until(a.nextRunAt) : '';
      t.el.title = working ? (a.current || 'Working') : (a.last?.title || a.role || '');
      let p = 0;
      if (!working && !offline && a.lastRunAt && a.nextRunAt) {
        const t0 = Date.parse(a.lastRunAt), t1 = Date.parse(a.nextRunAt);
        p = t1 > t0 ? Math.max(0, Math.min(1, (Date.now() - t0) / (t1 - t0))) : 0;
      }
      t.el.style.setProperty('--p', (p * 100).toFixed(1));
    }
  }
  setInterval(() => { if (host?.isConnected && !document.hidden) paintStatus(); }, 1000);

  function flash(id, kind) {
    const t = tiles.get(id);
    if (!t) return;
    t.el.classList.remove('hit', 'ok', 'bad');
    void t.el.offsetWidth;
    t.el.classList.add('hit');
    if (kind) t.el.classList.add(kind);
    clearTimeout(t.timer);
    t.timer = setTimeout(() => t.el.classList.remove('hit', 'ok', 'bad'), 1900);
  }

  // ---- WebGL: the head, its light and the travelling lights ----
  function loadLib() {
    return libPromise || (libPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'vendor/three.bundle.js?v=' + VER;
      s.onload = () => (window.GN3 ? res(window.GN3) : rej(new Error('3D library did not load')));
      s.onerror = () => rej(new Error('3D library did not load'));
      document.head.appendChild(s);
    }));
  }
  function buildGL(lib) {
    const T = lib.THREE;
    const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = T.SRGBColorSpace;
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(FOV, 1, 1, 60);
    camera.position.set(0, 0, D); camera.lookAt(0, 0, 0);

    // studio the ball reflects: a soft key box, a cool fill and a blue glow from underneath
    const env = new T.Scene();
    env.add(new T.Mesh(new T.SphereGeometry(20, 16, 8), new T.MeshBasicMaterial({ color: 0x070a18, side: T.BackSide })));
    const panel = (w, h, hex, power, x, y, z) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(hex).multiplyScalar(power), side: T.DoubleSide }));
      m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m);
    };
    panel(9, 6, 0xffffff, 5, 4, 8, 7);
    panel(8, 9, 0xc4d2ff, 1.8, -9, 2, 4);
    panel(14, 5, 0x3350ff, 1.0, 0, -7, 1);
    panel(6, 6, 0x8ea2ff, 2.5, 6, 2, -8);
    const pm = new T.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(env, 0.03).texture;
    pm.dispose();

    const key = new T.DirectionalLight(0xffffff, 1.15); key.position.set(2.4, 3.4, 4); scene.add(key);
    const rim = new T.PointLight(0x4a66ff, 3.2, 10); rim.position.set(0, -1.5, -1.5); scene.add(rim);
    const glow = new T.PointLight(0xffffff, 0, 8); glow.position.set(0, 0.1, 2.0); scene.add(glow);

    const rig = new T.Group(); scene.add(rig);

    // travelling lights: a soft dot with a short tail
    const dot = document.createElement('canvas'); dot.width = dot.height = 64;
    const cx = dot.getContext('2d'), gr = cx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    cx.fillStyle = gr; cx.fillRect(0, 0, 64, 64);
    const dotTex = new T.CanvasTexture(dot); dotTex.colorSpace = T.SRGBColorSpace;
    const packets = [];
    for (let i = 0; i < 10; i++) {
      const tail = [];
      for (let k = 0; k < 9; k++) {
        const s = new T.Sprite(new T.SpriteMaterial({ map: dotTex, blending: T.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
        s.visible = false; scene.add(s); tail.push(s);
      }
      packets.push({ tail, busy: false });
    }
    g = { T, renderer, scene, camera, rig, head: null, glow, packets, a: new T.Vector3(), b: new T.Vector3(), c: new T.Vector3(), yaw: 0, pitch: 0, glowCol: new T.Color(0xffffff) };

    new lib.GLTFLoader().load('models/grok-nakamoto.glb?v=' + VER, (file) => {
      const head = file.scene;
      head.traverse((o) => {
        if (!o.isMesh) return;
        o.material.envMapIntensity = 1.05;
        if (o.material.map) o.material.map.anisotropy = renderer.capabilities.getMaxAnisotropy();
      });
      rig.add(head); g.head = head;
      host?.classList.add('ready');
      kick();
    }, undefined, () => { /* the still picture stays */ });
    layout();
  }

  function send(fromId, toId, color, size, done) {
    const from = tiles.get(fromId);
    if (!from) return;
    if (!g || calm) { setTimeout(() => done && done(), 350); return; }
    const p = g.packets.find((x) => !x.busy) || g.packets[0];
    Object.assign(p, { busy: true, t: 0, dur: toId ? 1.5 : 1.25, from: fromId, to: toId, size, done });
    for (const s of p.tail) s.material.color.set(color);
  }
  function endPoint(id, out) {
    if (id) { const t = tiles.get(id); if (t) out.set(t.pos.x, t.pos.y, t.pos.z); return out; }
    return out.set(0, g.rig.position.y, 0.42 * headScale);
  }
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function stepPackets(dt) {
    for (const p of g.packets) {
      if (!p.busy) continue;
      p.t += dt / p.dur;
      endPoint(p.from, g.a); endPoint(p.to, g.b);
      g.c.addVectors(g.a, g.b).multiplyScalar(0.5);
      g.c.z += 1.1; g.c.y += p.to ? 0.5 : 0.18;      // arc towards the viewer so it never cuts through the head
      for (let k = 0; k < p.tail.length; k++) {
        const s = p.tail[k], tt = p.t - k * 0.028;
        if (tt <= 0 || tt >= 1) { s.visible = false; continue; }
        const u = ease(tt), v = 1 - u;
        s.position.set(v * v * g.a.x + 2 * v * u * g.c.x + u * u * g.b.x, v * v * g.a.y + 2 * v * u * g.c.y + u * u * g.b.y, v * v * g.a.z + 2 * v * u * g.c.z + u * u * g.b.z);
        const sc = p.size * (1 - k / 11);
        s.scale.set(sc, sc, 1);
        s.material.opacity = (1 - k / 9) * Math.min(1, tt * 8, (1 - tt) * 6);
        s.visible = true;
      }
      if (p.t >= 1 + p.tail.length * 0.028) {
        p.busy = false;
        for (const s of p.tail) s.visible = false;
      } else if (p.t >= 1 && p.done) { const d = p.done; p.done = null; d(); }
    }
  }

  function frame(now) {
    raf = 0;
    if (!host || !host.isConnected || !visible || document.hidden) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; clock += dt;
    if (!calm && !drag) angle += dt * (Math.PI * 2 / 150);
    placeTiles();
    if (g) {
      // where the head looks: the agent that is working, else whoever just reported, else it idles
      let ty = 0.16 * Math.sin(clock * 0.45), tp = 0.05 * Math.sin(clock * 0.33);
      const id = workingId || (clock < lookUntil ? lookId : null);
      const t = id && tiles.get(id);
      if (t) { ty = Math.max(-0.55, Math.min(0.55, (t.pos.x / ringR) * 0.55)); tp = Math.max(-0.3, Math.min(0.3, -((t.pos.y - ringY) / (ringR * sinT)) * 0.26)); }
      else if (pointer) { ty = pointer[0] * 0.4; tp = pointer[1] * 0.22; }
      const k = 1 - Math.exp(-dt * 4);
      g.yaw += (ty - g.yaw) * k; g.pitch += (tp - g.pitch) * k;
      pulse = Math.max(0, pulse - dt * 1.8);
      const s = headScale * (1 + 0.04 * pulse * pulse);
      g.rig.scale.setScalar(s);
      g.rig.position.y = 0.03 + (calm ? 0 : 0.035 * Math.sin(clock * 1.1));
      g.rig.rotation.set(g.pitch, g.yaw, calm ? 0 : 0.02 * Math.sin(clock * 0.7));
      g.glow.intensity = 26 * pulse * pulse; g.glow.color.copy(g.glowCol);
      stepPackets(dt);
      g.renderer.render(g.scene, g.camera);
    }
    raf = requestAnimationFrame(frame);
  }
  function kick() { if (!raf && host) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; if (visible) kick(); }, { rootMargin: '120px' }) : null;
  const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { layout(); kick(); }) : null;
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });

  // ---- what the page calls ----
  window.GNScene = {
    attach(el, agents, pick) {
      if (host && host !== el) { io?.unobserve(host); ro?.unobserve(host); }
      host = el; onPick = pick;
      el.innerHTML = '<div class="stage-glow"></div>';
      el.append(ring, poster, canvas);
      canvas.className = 'stage-canvas';
      if (g?.head) el.classList.add('ready');
      buildTiles(agents);
      el.addEventListener('click', (ev) => { const b = ev.target.closest('.tile'); if (b && onPick && !(drag && drag.moved)) onPick(b.dataset.a); });
      el.addEventListener('pointermove', (ev) => {
        const r = el.getBoundingClientRect();
        if (ev.pointerType === 'mouse') pointer = [((ev.clientX - r.left) / r.width) * 2 - 1, ((ev.clientY - r.top) / r.height) * 2 - 1];
        if (drag) { const dx = ev.clientX - drag.x; if (Math.abs(dx) > 4) drag.moved = true; angle = drag.angle - dx * 0.006; }
      });
      el.addEventListener('pointerdown', (ev) => { if (!ev.target.closest('.tile')) drag = { x: ev.clientX, angle, moved: false }; });
      const up = () => { setTimeout(() => { drag = null; }, 0); };
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', () => { pointer = null; up(); });
      io?.observe(el); ro?.observe(el);
      layout(); paintStatus(); kick();
      if (!g) loadLib().then((lib) => { if (!g) buildGL(lib); }).catch(() => { /* no WebGL: the still picture and the tiles keep working */ });
    },
    // real agent status from the server (or the saved copy)
    status(agents, isOffline) {
      offline = !!isOffline;
      for (const a of agents) { const t = tiles.get(a.id); if (t) t.agent = a; }
      paintStatus();
    },
    // one real log entry: light it up
    play(e) {
      const from = tiles.get(e.agent);
      if (!from || !host?.isConnected) return;
      lookId = e.agent; lookUntil = clock + 3.5;
      flash(e.agent);
      if (e.type === 'log') return;
      if (e.type === 'task' && tiles.has(e.data?.to)) return send(e.agent, e.data.to, from.color, 0.34, () => flash(e.data.to));
      if (e.type === 'verification' && tiles.has(e.data?.targetAgent)) {
        const ok = e.data.pass !== false;
        return send(e.agent, e.data.targetAgent, ok ? '#3fce97' : '#ff6b6b', 0.34, () => flash(e.data.targetAgent, ok ? 'ok' : 'bad'));
      }
      const small = e.type === 'commit';
      send(e.agent, null, small ? '#c9d2e6' : from.color, small ? 0.22 : 0.36, () => { pulse = small ? 0.5 : 1; if (g) g.glowCol.set(small ? '#c9d2e6' : from.color); });
    },
  };
})();
