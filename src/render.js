// render.js — отрисовка на Canvas: галактический и секторный виды, камеры, пикинг.
window.G = window.G || {};
(function (G) {
  'use strict';
  const { util } = G;

  function Renderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = 0; this.H = 0;
    this.view = { mode: 'galaxy', sectorId: null };
    this.galaxyCam = { cx: 0, cy: 0, scale: 1 };
    this.sectorCam = { cx: 0, cy: 0, scale: 1 };
    this.selection = null;     // {type:'sector'|'ship'|'station', ref}
    this._ang = new Map();     // id -> угол для ориентации спрайтов
    this._prev = new Map();    // id -> {x,y}
    this._stars = null;
    this._fx = [];             // визуальные эффекты (выстрелы/взрывы), гаснут по реальному времени
    this._time = 0;            // накопленное реальное время (для пульсаций)
    this.world = null;
  }

  Renderer.prototype.attach = function (world) {
    this.world = world;
    this.resize();
    this.fitGalaxy();
  };

  Renderer.prototype.resize = function () {
    const dpr = window.devicePixelRatio || 1;
    this.W = this.canvas.clientWidth;
    this.H = this.canvas.clientHeight;
    this.canvas.width = Math.floor(this.W * dpr);
    this.canvas.height = Math.floor(this.H * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._makeStars();
  };

  Renderer.prototype._makeStars = function () {
    const rng = G.makeRNG(99);
    const n = Math.floor((this.W * this.H) / 5000);
    const s = [];
    for (let i = 0; i < n; i++) s.push({ x: rng.next() * this.W, y: rng.next() * this.H, a: rng.range(0.1, 0.6), r: rng.range(0.4, 1.3) });
    this._stars = s;
  };

  Renderer.prototype.fitGalaxy = function () {
    const cfg = this.world.config;
    this.galaxyCam.cx = cfg.galaxyW / 2;
    this.galaxyCam.cy = cfg.galaxyH / 2;
    this.galaxyCam.scale = Math.min(this.W / cfg.galaxyW, this.H / cfg.galaxyH) * 0.92;
  };

  Renderer.prototype.fitSector = function () {
    const R = this.world.config.sectorRadius;
    this.sectorCam.cx = 0; this.sectorCam.cy = 0;
    this.sectorCam.scale = Math.min(this.W, this.H) / (2 * R) * 0.88;
  };

  Renderer.prototype.cam = function () { return this.view.mode === 'galaxy' ? this.galaxyCam : this.sectorCam; };

  Renderer.prototype.toScreen = function (wx, wy) {
    const c = this.cam();
    return { x: (wx - c.cx) * c.scale + this.W / 2, y: (wy - c.cy) * c.scale + this.H / 2 };
  };
  Renderer.prototype.toWorld = function (sx, sy) {
    const c = this.cam();
    return { x: (sx - this.W / 2) / c.scale + c.cx, y: (sy - this.H / 2) / c.scale + c.cy };
  };

  Renderer.prototype.pan = function (dxScreen, dyScreen) {
    const c = this.cam();
    c.cx -= dxScreen / c.scale; c.cy -= dyScreen / c.scale;
  };
  Renderer.prototype.zoom = function (factor, sx, sy) {
    const c = this.cam();
    const before = this.toWorld(sx, sy);
    c.scale = util.clamp(c.scale * factor, 0.05, 6);
    const after = this.toWorld(sx, sy);
    c.cx += before.x - after.x; c.cy += before.y - after.y;
  };

  Renderer.prototype.enterSector = function (id) {
    this.view.mode = 'sector'; this.view.sectorId = id;
    this.fitSector();
  };
  Renderer.prototype.enterGalaxy = function () {
    this.view.mode = 'galaxy';
  };

  // ---- ориентация спрайта по движению ----
  Renderer.prototype._heading = function (id, x, y) {
    const p = this._prev.get(id);
    let a = this._ang.get(id) || 0;
    if (p) {
      const dx = x - p.x, dy = y - p.y;
      if (dx * dx + dy * dy > 0.5) { a = Math.atan2(dy, dx); this._ang.set(id, a); }
    }
    this._prev.set(id, { x, y });
    return a;
  };

  function facColor(world, id) { return id == null ? '#6b7280' : world.factions[id].color; }

  // ---------- галактический вид ----------
  Renderer.prototype.drawGalaxy = function () {
    const ctx = this.ctx, world = this.world;

    // связи
    ctx.lineWidth = 1;
    for (const l of world.links) {
      const a = world.sectors[l.a], b = world.sectors[l.b];
      const pa = this.toScreen(a.x, a.y), pb = this.toScreen(b.x, b.y);
      ctx.strokeStyle = l.gate ? 'rgba(120,200,255,0.55)' : 'rgba(120,140,170,0.22)';
      ctx.lineWidth = l.gate ? 2.5 : 1;
      if (l.gate) ctx.setLineDash([6, 5]); else ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
    }
    ctx.setLineDash([]);

    // флоты в перелёте
    for (const sh of world.ships) {
      if (!sh.transit) continue;
      const a = world.sectors[sh.transit.a], b = world.sectors[sh.transit.b];
      const t = util.clamp((sh.transit.t + this.alpha) / sh.transit.dur, 0, 1);
      const wx = util.lerp(a.x, b.x, t), wy = util.lerp(a.y, b.y, t);
      const p = this.toScreen(wx, wy);
      const ang = util.angle(a.x, a.y, b.x, b.y);
      this._sprite(p.x, p.y, ang, sh.type, facColor(world, sh.factionId), 0.8);
    }

    // сектора
    for (const s of world.sectors) {
      const p = this.toScreen(s.x, s.y);
      const col = facColor(world, s.owner);
      const liveAst = s.asteroids.reduce((n, a) => n + (a.amount > 0 ? 1 : 0), 0);
      const r = 13 + Math.min(10, s.stations.length * 1.6);

      // активность: точки кораблей вокруг узла
      let shown = 0;
      for (const id of s.ships) {
        if (shown >= 14) break;
        const sh = world.shipById(id); if (!sh) continue;
        const a = (shown / 14) * Math.PI * 2;
        const rr = r + 8;
        ctx.fillStyle = facColor(world, sh.factionId);
        ctx.globalAlpha = 0.8;
        ctx.beginPath(); ctx.arc(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr, sh.type === 'cruiser' ? 3.2 : sh.type === 'warship' ? 2.6 : 1.8, 0, 7); ctx.fill();
        shown++;
      }
      ctx.globalAlpha = 1;

      // диск сектора
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7);
      ctx.fillStyle = s.owner == null ? 'rgba(40,48,62,0.9)' : this._tint(col, 0.22);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = col;
      ctx.stroke();

      // индикатор астероидов
      if (liveAst > 0) {
        ctx.fillStyle = 'rgba(200,170,120,0.9)';
        for (let i = 0; i < Math.min(liveAst, 6); i++) {
          const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
          ctx.beginPath(); ctx.arc(p.x + Math.cos(a) * (r - 4), p.y + Math.sin(a) * (r - 4), 1.3, 0, 7); ctx.fill();
        }
      }

      // бой/взрывы в секторе — вспышка на узле
      let boomF = 0, hasShot = false;
      for (const fx of this._fx) {
        if (fx.sector !== s.id) continue;
        if (fx.type === 'boom') boomF = Math.max(boomF, fx.life / fx.maxLife); else hasShot = true;
      }
      if (hasShot || boomF > 0) {
        ctx.strokeStyle = 'rgba(255,100,70,' + (0.45 + 0.45 * boomF) + ')'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 6 + boomF * 12, 0, 7); ctx.stroke();
        if (boomF > 0) {
          ctx.fillStyle = 'rgba(255,200,120,' + (0.5 * boomF) + ')';
          ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.6, 0, 7); ctx.fill();
        }
      }

      // выделение
      if (this.selection && this.selection.type === 'sector' && this.selection.ref === s.id) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 4, 0, 7); ctx.stroke(); ctx.setLineDash([]);
      }

      // подпись
      ctx.fillStyle = 'rgba(220,230,245,0.85)';
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(s.name, p.x, p.y + r + 13);
      if (s.stations.length) {
        ctx.fillStyle = '#fff'; ctx.font = 'bold 11px system-ui';
        ctx.fillText(String(s.stations.length), p.x, p.y + 4);
      }
    }
  };

  // ---------- секторный вид ----------
  Renderer.prototype.drawSector = function () {
    const ctx = this.ctx, world = this.world;
    const sec = world.sectors[this.view.sectorId];
    const R = world.config.sectorRadius;

    // граница
    const c0 = this.toScreen(0, 0);
    ctx.strokeStyle = 'rgba(120,140,170,0.3)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(c0.x, c0.y, R * this.cam().scale, 0, 7); ctx.stroke();

    // астероиды
    for (const a of sec.asteroids) {
      const p = this.toScreen(a.x, a.y);
      const frac = a.amount / a.max;
      const rad = (6 + 16 * frac) * Math.min(1.4, this.cam().scale);
      ctx.fillStyle = a.type === 'iron' ? '#8a7a66' : a.type === 'copper' ? '#b9763e' : '#8fa0bd';
      ctx.globalAlpha = a.amount > 0 ? 0.9 : 0.25;
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(2, rad), 0, 7); ctx.fill();
      ctx.globalAlpha = 1;
      const sl = this.selection;
      if (sl && sl.type === 'asteroid' && sl.ref.sector === sec.id && sl.ref.ast === a.id) this._selRing(p.x, p.y, Math.max(2, rad) + 6);
    }

    // станции
    for (const id of sec.stations) {
      const st = world.stationById(id); if (!st) continue;
      this._station(st);
    }

    // выстрелы (лазеры)
    for (const fx of this._fx) {
      if (fx.type !== 'shot' || fx.sector !== sec.id) continue;
      const a = this.toScreen(fx.x1, fx.y1), b = this.toScreen(fx.x2, fx.y2);
      ctx.strokeStyle = this._tint(facColor(world, fx.fac), 0.95);
      ctx.globalAlpha = fx.life / fx.maxLife; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // корабли (с интерполяцией позиции между тиками — плавное движение)
    const al = this.alpha;
    for (const id of sec.ships) {
      const sh = world.shipById(id); if (!sh) continue;
      const wx = util.lerp(sh.px, sh.x, al), wy = util.lerp(sh.py, sh.y, al);
      const p = this.toScreen(wx, wy);
      const col = facColor(world, sh.factionId);
      const ang = this._heading(sh.id, p.x, p.y);

      // луч добычи
      if (sh.type === 'miner' && sh.phase === 'mining' && sh.astId != null) {
        const ast = sec.asteroids.find(a => a.id === sh.astId);
        if (ast) {
          const ap = this.toScreen(ast.x, ast.y);
          ctx.strokeStyle = 'rgba(120,230,180,0.55)'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(ap.x, ap.y); ctx.stroke();
        }
      }
      // двигательный след
      const dx = sh.x - sh.px, dy = sh.y - sh.py;
      if (dx * dx + dy * dy > 1) {
        const tp = this.toScreen(wx - dx * 1.6, wy - dy * 1.6);
        const g = ctx.createLinearGradient(tp.x, tp.y, p.x, p.y);
        g.addColorStop(0, 'rgba(120,170,255,0)'); g.addColorStop(1, this._tint(col, 0.5));
        ctx.strokeStyle = g; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(tp.x, tp.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      }

      this._sprite(p.x, p.y, ang, sh.type, col, 1);
      if (sh.hp < sh.maxHp) this._hpbar(p.x, p.y - 12, 16, sh.hp / sh.maxHp);
      if (this.selection && this.selection.type === 'ship' && this.selection.ref === sh.id) this._selRing(p.x, p.y, 12);
    }

    // взрывы (поверх всего)
    const bk = Math.min(1.4, this.cam().scale);
    for (const fx of this._fx) {
      if (fx.type !== 'boom' || fx.sector !== sec.id) continue;
      this._boom(this.toScreen(fx.x, fx.y), fx, bk);
    }
  };

  Renderer.prototype._station = function (st) {
    const ctx = this.ctx, world = this.world;
    const p = this.toScreen(st.x, st.y);
    const col = facColor(world, st.factionId);
    const sizes = { hq: 22, refinery: 15, fabricator: 15, solar: 13, shipyard: 18, defense: 14, gate: 20, advfab: 16 };
    const sz = (sizes[st.type] || 14) * Math.min(1.5, this.cam().scale);

    // мягкая пульсация работающей станции (индикация активности)
    if (st.complete) {
      const pulse = 0.5 + 0.5 * Math.sin(this._time * 2.1 + st.id * 0.7);
      ctx.globalAlpha = 0.10 + 0.16 * pulse;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(p.x, p.y, sz + 5 + pulse * 4, 0, 7); ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.globalAlpha = st.complete ? 1 : 0.5;
    ctx.fillStyle = this._tint(col, 0.35);
    ctx.strokeStyle = col; ctx.lineWidth = 2;
    if (!st.complete) ctx.setLineDash([4, 3]);

    if (st.type === 'hq') {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; const fn = i ? 'lineTo' : 'moveTo'; ctx[fn](p.x + Math.cos(a) * sz, p.y + Math.sin(a) * sz); }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (st.type === 'solar') {
      ctx.beginPath(); ctx.arc(p.x, p.y, sz, 0, 7); ctx.fill(); ctx.stroke();
    } else if (st.type === 'defense') {
      ctx.beginPath(); ctx.moveTo(p.x, p.y - sz); ctx.lineTo(p.x + sz, p.y); ctx.lineTo(p.x, p.y + sz); ctx.lineTo(p.x - sz, p.y); ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (st.type === 'gate') {
      ctx.beginPath(); ctx.arc(p.x, p.y, sz, 0, 7); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, sz * 0.55, 0, 7); ctx.stroke();
    } else if (st.type === 'advfab') {
      ctx.fillRect(p.x - sz, p.y - sz, sz * 2, sz * 2);
      ctx.strokeRect(p.x - sz, p.y - sz, sz * 2, sz * 2);
      ctx.fillStyle = '#b98cff'; ctx.beginPath(); ctx.arc(p.x, p.y, sz * 0.42, 0, 7); ctx.fill(); // индикатор модулей T2
    } else {
      ctx.fillRect(p.x - sz, p.y - sz, sz * 2, sz * 2);
      ctx.strokeRect(p.x - sz, p.y - sz, sz * 2, sz * 2);
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    // прогресс стройки
    if (!st.complete) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, sz + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (st.buildProgress / st.buildCost)); ctx.stroke();
    }
    if (st.hp < st.maxHp && st.complete) this._hpbar(p.x, p.y - sz - 6, sz * 2, st.hp / st.maxHp);

    const labels = { hq: 'ШТАБ', refinery: 'НПЗ', fabricator: 'ФАБ', solar: 'СОЛ', shipyard: 'ВЕРФЬ', defense: 'ОБОР', gate: 'ВРАТА', advfab: 'ПФАБ' };
    ctx.fillStyle = 'rgba(225,232,245,0.85)'; ctx.font = '9px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(labels[st.type] || st.type, p.x, p.y + sz + 12);

    if (this.selection && this.selection.type === 'station' && this.selection.ref === st.id) this._selRing(p.x, p.y, sz + 8);
  };

  // спрайт корабля (треугольник/форма по типу)
  Renderer.prototype._sprite = function (x, y, ang, type, color, scale) {
    const ctx = this.ctx;
    const s = (type === 'cruiser' ? 9 : type === 'warship' ? 7 : type === 'miner' ? 5 : 6) * scale;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang);
    ctx.fillStyle = color; ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 0.6;
    ctx.beginPath();
    if (type === 'cruiser') { ctx.moveTo(s * 1.5, 0); ctx.lineTo(0, s * 0.5); ctx.lineTo(-s, s * 0.95); ctx.lineTo(-s * 0.6, 0); ctx.lineTo(-s, -s * 0.95); ctx.lineTo(0, -s * 0.5); }
    else if (type === 'warship') { ctx.moveTo(s * 1.4, 0); ctx.lineTo(-s, s * 0.8); ctx.lineTo(-s * 0.5, 0); ctx.lineTo(-s, -s * 0.8); }
    else if (type === 'freighter') { ctx.moveTo(s, s * 0.7); ctx.lineTo(-s, s * 0.7); ctx.lineTo(-s, -s * 0.7); ctx.lineTo(s, -s * 0.7); }
    else if (type === 'builder') { ctx.moveTo(s, 0); ctx.lineTo(0, s); ctx.lineTo(-s, 0); ctx.lineTo(0, -s); }
    else { ctx.moveTo(s * 1.2, 0); ctx.lineTo(-s, s * 0.7); ctx.lineTo(-s, -s * 0.7); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  };

  Renderer.prototype._hpbar = function (x, y, w, frac) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(x - w / 2, y, w, 3);
    ctx.fillStyle = frac > 0.5 ? '#5ad17a' : frac > 0.25 ? '#f2c14e' : '#ff5a46';
    ctx.fillRect(x - w / 2, y, w * frac, 3);
  };

  Renderer.prototype._selRing = function (x, y, r) {
    const ctx = this.ctx;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
  };

  Renderer.prototype._tint = function (hex, alpha) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  };

  // Забирает эффекты из очереди мира, назначает им время жизни и гасит по реальному dt.
  Renderer.prototype._updateFx = function (dt) {
    this._time += dt;
    const ev = this.world.events;
    if (ev.length) {
      for (const e of ev) { e.life = e.maxLife = (e.type === 'boom' ? (e.big ? 0.8 : 0.5) : 0.16); this._fx.push(e); }
      ev.length = 0;
    }
    if (this._fx.length) {
      for (const fx of this._fx) fx.life -= dt;
      this._fx = this._fx.filter(fx => fx.life > 0);
      if (this._fx.length > 600) this._fx.splice(0, this._fx.length - 600);
    }
  };

  // Рисует взрыв в точке экрана p (k — масштабный коэффициент).
  Renderer.prototype._boom = function (p, fx, k) {
    const ctx = this.ctx;
    const f = fx.life / fx.maxLife;          // 1 -> 0
    const grow = 1 - f;
    const base = (fx.big ? 46 : 20) * k;
    const r = base * (0.28 + 0.72 * grow);
    // ударная волна
    ctx.globalAlpha = f;
    ctx.strokeStyle = fx.big ? 'rgba(255,205,110,1)' : 'rgba(255,150,90,1)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.stroke();
    // ядро
    ctx.globalAlpha = f * f;
    ctx.fillStyle = fx.big ? '#ffe49a' : '#ff9a5a';
    ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.5, 0, 7); ctx.fill();
    // искры
    const spokes = fx.big ? 9 : 6;
    ctx.strokeStyle = fx.big ? 'rgba(255,230,160,1)' : 'rgba(255,180,120,1)';
    ctx.globalAlpha = f;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2 + fx.x * 0.01;
      ctx.moveTo(p.x + Math.cos(a) * r * 0.6, p.y + Math.sin(a) * r * 0.6);
      ctx.lineTo(p.x + Math.cos(a) * r * 1.15, p.y + Math.sin(a) * r * 1.15);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  Renderer.prototype.render = function (alpha, dt) {
    this.alpha = alpha || 0;
    this._updateFx(dt || 0);
    const ctx = this.ctx;
    ctx.fillStyle = '#070a12';
    ctx.fillRect(0, 0, this.W, this.H);
    if (this._stars) {
      for (const st of this._stars) { ctx.globalAlpha = st.a; ctx.fillStyle = '#cdd6f4'; ctx.fillRect(st.x, st.y, st.r, st.r); }
      ctx.globalAlpha = 1;
    }
    ctx.textBaseline = 'middle';
    if (this.view.mode === 'galaxy') this.drawGalaxy(); else this.drawSector();
  };

  // ---- пикинг ----
  Renderer.prototype.pickAt = function (sx, sy) {
    const world = this.world;
    if (this.view.mode === 'galaxy') {
      let best = null, bestD = 22 * 22;
      for (const s of world.sectors) {
        const p = this.toScreen(s.x, s.y);
        const d = util.dist2(sx, sy, p.x, p.y);
        if (d < bestD) { bestD = d; best = s.id; }
      }
      return best == null ? null : { type: 'sector', ref: best };
    } else {
      const sec = world.sectors[this.view.sectorId];
      const scale = this.cam().scale, al = this.alpha;
      let best = null, bestD = Infinity;
      // каждый объект со своим радиусом клика; выигрывает ближайший к курсору
      const consider = (wx, wy, radius, sel) => {
        const p = this.toScreen(wx, wy);
        const d = Math.hypot(sx - p.x, sy - p.y);
        if (d <= radius && d < bestD) { bestD = d; best = sel; }
      };
      for (const id of sec.ships) {
        const sh = world.shipById(id); if (!sh) continue;
        consider(util.lerp(sh.px, sh.x, al), util.lerp(sh.py, sh.y, al), 15, { type: 'ship', ref: sh.id });
      }
      const sizes = { hq: 22, refinery: 15, fabricator: 15, solar: 13, shipyard: 18, defense: 14, gate: 20, advfab: 16 };
      for (const id of sec.stations) {
        const st = world.stationById(id); if (!st) continue;
        const sz = (sizes[st.type] || 14) * Math.min(1.5, scale);
        consider(st.x, st.y, sz + 8, { type: 'station', ref: st.id });
      }
      for (const a of sec.asteroids) {
        const rad = (6 + 16 * (a.amount / a.max)) * Math.min(1.4, scale);
        consider(a.x, a.y, Math.max(8, rad) + 6, { type: 'asteroid', ref: { sector: sec.id, ast: a.id } });
      }
      return best;
    }
  };

  G.Renderer = Renderer;
})(window.G);
