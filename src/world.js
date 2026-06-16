// world.js — состояние мира и пошаговая физика симуляции (один тик).
window.G = window.G || {};
(function (G) {
  'use strict';
  const { util } = G;
  const GOLDEN = 2.399963; // золотой угол для раскладки станций по кольцу

  const STOCK_CAP = 6000;            // потолок склада на ресурс в секторе
  const MAX_STATIONS_PER_SECTOR = 6;

  function World(config) {
    this.config = config;
    this.rng = G.makeRNG(config.seed);
    const gal = G.generateGalaxy(config, this.rng);
    this.sectors = gal.sectors;
    this.links = gal.links;
    this.adjacency = gal.adjacency;
    this.factions = gal.factions;
    this.homeIdx = gal.homeIdx;

    this.ships = [];
    this.stations = [];
    this.shipMap = new Map();    // id -> ship (поиск O(1))
    this.stationMap = new Map(); // id -> station
    this.tick = 0;
    this.nextId = 1;
    this.log = [];
    this.events = [];        // визуальные эффекты выстрелов и т.п.
    this.gameOver = false;
    this.winner = null;

    this._spawnInitial();
  }

  World.prototype.uid = function () { return this.nextId++; };

  World.prototype.getSector = function (id) { return this.sectors[id]; };
  World.prototype.getFaction = function (id) { return this.factions[id]; };

  World.prototype.logEvent = function (msg, factionId) {
    this.log.push({ tick: this.tick, msg, factionId: factionId == null ? null : factionId });
    if (this.log.length > 200) this.log.shift();
  };

  // --- Создание сущностей ---

  World.prototype.createStation = function (factionId, sectorId, type, x, y, complete) {
    const cfg = this.config;
    const st = {
      id: this.uid(),
      kind: 'station',
      factionId,
      type,
      sectorId,
      x, y,
      maxHp: cfg.stationHp[type] || 600,
      hp: cfg.stationHp[type] || 600,
      complete: !!complete,
      buildProgress: complete ? (cfg.buildCost[type] || 0) : 0,
      buildCost: cfg.buildCost[type] || 0,
      dead: false,
    };
    if (!complete) st.hp = Math.max(60, st.maxHp * 0.25); // каркас уязвим
    this.stations.push(st);
    this.stationMap.set(st.id, st);
    this.sectors[sectorId].stations.push(st.id);
    return st;
  };

  World.prototype.createShip = function (factionId, sectorId, type, x, y) {
    const cfg = this.config;
    const base = {
      miner:     { speed: cfg.minerSpeed, hp: cfg.minerHp, cargo: cfg.minerCargo },
      freighter: { speed: cfg.freighterSpeed, hp: cfg.freighterHp, cargo: cfg.freighterCargo },
      builder:   { speed: cfg.builderSpeed, hp: cfg.builderHp, cargo: cfg.builderCargo },
      warship:   { speed: cfg.warshipSpeed, hp: cfg.warshipHp, cargo: 0, dmg: cfg.warshipDmg, range: cfg.warshipRange },
      cruiser:   { speed: cfg.cruiserSpeed, hp: cfg.cruiserHp, cargo: 0, dmg: cfg.cruiserDmg, range: cfg.cruiserRange },
    }[type];
    const ship = {
      id: this.uid(),
      kind: 'ship',
      factionId,
      type,
      sectorId,
      x, y,
      px: x, py: y,           // позиция на прошлом тике (для интерполяции рендера)
      maxHp: base.hp,
      hp: base.hp,
      speed: base.speed,
      cargoMax: base.cargo,
      cargo: {},
      dmg: base.dmg || 0,
      range: base.range || 0,
      fuel: cfg.fuelTank,
      fuelMax: cfg.fuelTank,
      order: { kind: 'idle' },
      phase: null,
      route: null,
      routeGoal: null,
      transit: null,
      astId: null,
      buildStationId: null,
      buildSource: null,
      dead: false,
    };
    this.ships.push(ship);
    this.shipMap.set(ship.id, ship);
    if (sectorId != null) this.sectors[sectorId].ships.push(ship.id);
    return ship;
  };

  World.prototype._spawnInitial = function () {
    const cfg = this.config;
    for (const fac of this.factions) {
      const sec = this.sectors[fac.homeSector];
      sec.owner = fac.id;
      const hq = this.createStation(fac.id, sec.id, 'hq', 0, 0, true);
      // Стартовый ресурс, чтобы хватило на НПЗ + фабрику блоков без дедлока.
      sec.stock.parts = 520;
      sec.stock.fuel = 260;
      sec.stock.iron = 260;
      sec.stock.copper = 200;
      for (let i = 0; i < cfg.startMiners; i++) {
        const p = this.rng.inCircle(180);
        this.createShip(fac.id, sec.id, 'miner', hq.x + p.x, hq.y + p.y);
      }
      // Стартовый строитель и грузовик — для первой экспансии и логистики.
      this.createShip(fac.id, sec.id, 'builder', hq.x + 60, hq.y + 60);
      this.createShip(fac.id, sec.id, 'freighter', hq.x - 60, hq.y + 70);
      this.logEvent(`${fac.name}: основана столица в секторе «${sec.name}»`, fac.id);
    }
  };

  // --- Вспомогательные ---

  function cargoUsed(ship) { return util.invTotal(ship.cargo); }
  World.prototype.cargoUsed = cargoUsed;

  World.prototype.linkBetween = function (a, b) {
    for (const e of this.adjacency.get(a)) if (e.to === b) return e.link;
    return null;
  };

  World.prototype.stationsOf = function (sec, factionId, type) {
    const out = [];
    for (const id of sec.stations) {
      const st = this.stationById(id);
      if (!st || st.dead) continue;
      if (factionId != null && st.factionId !== factionId) continue;
      if (type && st.type !== type) continue;
      out.push(st);
    }
    return out;
  };

  World.prototype.stationById = function (id) { return this.stationMap.get(id); };

  World.prototype.bestPartsSectorId = function (factionId) {
    let best = null, bestP = -1;
    for (const s of this.sectors) if (s.owner === factionId && s.stock.parts > bestP) { bestP = s.stock.parts; best = s.id; }
    return best != null ? best : this.factions[factionId].homeSector;
  };

  World.prototype.nearestFriendlyStation = function (sec, factionId, x, y) {
    let best = null, bestD = Infinity;
    for (const id of sec.stations) {
      const st = this.stationById(id);
      if (!st || st.dead || st.factionId !== factionId || !st.complete) continue;
      const d = util.dist2(x, y, st.x, st.y);
      if (d < bestD) { bestD = d; best = st; }
    }
    return best;
  };

  World.prototype.hasStationFunction = function (sec, factionId, fn) {
    // fn: 'refine'|'fab'|'solar'|'shipyard'
    const map = {
      refine: ['hq', 'refinery'],
      fab: ['hq', 'fabricator'],
      solar: ['hq', 'solar'],
      shipyard: ['hq', 'shipyard'],
    }[fn];
    for (const id of sec.stations) {
      const st = this.stationById(id);
      if (st && !st.dead && st.complete && st.factionId === factionId && map.includes(st.type)) return true;
    }
    return false;
  };

  World.prototype.placeStationPos = function (sec) {
    const n = sec.stations.length;
    const r = this.config.sectorRadius * 0.34;
    const a = n * GOLDEN;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  };

  World.prototype.enemiesInSector = function (sec, factionId, kind) {
    const out = [];
    if (kind !== 'station') {
      for (const id of sec.ships) {
        const sh = this.shipById(id);
        if (sh && !sh.dead && sh.factionId !== factionId) out.push(sh);
      }
    }
    if (kind !== 'ship') {
      for (const id of sec.stations) {
        const st = this.stationById(id);
        if (st && !st.dead && st.factionId !== factionId) out.push(st);
      }
    }
    return out;
  };

  World.prototype.shipById = function (id) { return this.shipMap.get(id); };

  // --- Движение между секторами ---

  // Можно ли дозаправиться в секторе: владеем им или есть наша станция (в т.ч. строящаяся).
  World.prototype.canRefuel = function (sec, factionId) {
    if (sec.owner === factionId) return true;
    for (const id of sec.stations) { const st = this.stationById(id); if (st && !st.dead && st.factionId === factionId) return true; }
    return false;
  };

  // Пытается отправить корабль в соседний сектор по ребру link. Учитывает топливо.
  World.prototype.depart = function (ship, toSector, link) {
    const cfg = this.config;
    const dscaled = link.gate ? link.dist * cfg.gateDiscount : link.dist;
    const need = dscaled * cfg.fuelPerDist;
    // дозаправка в текущем секторе при наличии своей инфраструктуры
    if (ship.fuel < ship.fuelMax) {
      const sec = this.sectors[ship.sectorId];
      if (this.canRefuel(sec, ship.factionId)) {
        const take = Math.min(ship.fuelMax - ship.fuel, sec.stock.fuel);
        ship.fuel += take; sec.stock.fuel -= take;
      }
    }
    if (ship.fuel < need) return false; // не хватает топлива — ждём
    ship.fuel -= need;
    const from = ship.sectorId;
    const dur = Math.max(2, Math.round(dscaled / ship.speed));
    ship.transit = { a: from, b: toSector, t: 0, dur };
    // убрать из сектора отправления
    const arr = this.sectors[from].ships;
    const idx = arr.indexOf(ship.id);
    if (idx >= 0) arr.splice(idx, 1);
    ship.sectorId = null;
    return true;
  };

  World.prototype.progressTransit = function (ship) {
    const tr = ship.transit;
    tr.t++;
    if (tr.t < tr.dur) return;
    // прибытие
    const sec = this.sectors[tr.b];
    ship.sectorId = tr.b;
    sec.ships.push(ship.id);
    // точка входа — со стороны сектора отправления
    const from = this.sectors[tr.a];
    const ang = util.angle(sec.x, sec.y, from.x, from.y);
    const r = this.config.sectorRadius * 0.7;
    ship.x = Math.cos(ang) * r;
    ship.y = Math.sin(ang) * r;
    ship.px = ship.x; ship.py = ship.y; // без интерполяционного «прыжка» после прибытия
    ship.transit = null;
    if (ship.route && ship.route[0] === tr.b) ship.route.shift();
  };

  // Ведёт корабль к сектору dest. Возвращает 'arrived' | 'traveling' | 'blocked'.
  World.prototype.travelTo = function (ship, dest) {
    if (ship.sectorId === dest) { ship.route = null; ship.routeGoal = null; return 'arrived'; }
    if (ship.routeGoal !== dest || !ship.route) {
      const p = G.findPath(this, ship.sectorId, dest);
      if (!p || p.route.length < 2) return 'blocked';
      ship.route = p.route.slice(1);
      ship.routeGoal = dest;
    }
    const next = ship.route[0];
    const link = this.linkBetween(ship.sectorId, next);
    if (!link) { ship.route = null; ship.routeGoal = null; return 'blocked'; }
    if (!this.depart(ship, next, link)) return 'blocked';
    return 'traveling';
  };

  // --- Поведение по приказу ---

  World.prototype.runOrder = function (ship) {
    switch (ship.order.kind) {
      case 'idle': this._idle(ship); break;
      case 'mine': this._mine(ship); break;
      case 'goto':
        if (this.travelTo(ship, ship.order.dest) === 'arrived') ship.order = { kind: 'idle' };
        break;
      case 'build': this._build(ship); break;
      case 'haul': this._haul(ship); break;
      case 'attack': this._attack(ship); break;
      case 'patrol': this._patrol(ship); break;
    }
  };

  World.prototype._idle = function (ship) {
    // лёгкий ремонт у дружественной станции
    if (ship.hp < ship.maxHp) {
      const sec = this.sectors[ship.sectorId];
      if (sec && sec.owner === ship.factionId && this.nearestFriendlyStation(sec, ship.factionId, ship.x, ship.y)) {
        ship.hp = Math.min(ship.maxHp, ship.hp + this.config.repairRate);
      }
    }
  };

  World.prototype._pickAsteroid = function (sec, ship) {
    let best = null, bestD = Infinity;
    for (const a of sec.asteroids) {
      if (a.amount <= 0) continue;
      const d = util.dist2(ship.x, ship.y, a.x, a.y);
      if (d < bestD) { bestD = d; best = a; }
    }
    return best;
  };

  World.prototype._mine = function (ship) {
    const cfg = this.config;
    const sec = this.sectors[ship.sectorId];
    if (!sec || sec.owner !== ship.factionId) { ship.order = { kind: 'idle' }; ship.phase = null; return; }
    if (!ship.phase) ship.phase = 'toAsteroid';

    if (ship.phase === 'toAsteroid') {
      let ast = sec.asteroids.find(a => a.id === ship.astId && a.amount > 0);
      if (!ast) { ast = this._pickAsteroid(sec, ship); if (!ast) { ship.order = { kind: 'idle' }; return; } ship.astId = ast.id; }
      if (util.moveToward(ship, ast.x, ast.y, ship.speed)) ship.phase = 'mining';
    } else if (ship.phase === 'mining') {
      const ast = sec.asteroids.find(a => a.id === ship.astId);
      if (!ast || ast.amount <= 0) { ship.phase = 'toAsteroid'; ship.astId = null; return; }
      const space = ship.cargoMax - cargoUsed(ship);
      const amt = Math.min(cfg.mineRate, ast.amount, space);
      ast.amount -= amt;
      const res = ast.type === 'iron' ? 'ironOre' : ast.type === 'copper' ? 'copperOre' : 'siliconOre';
      ship.cargo[res] = (ship.cargo[res] || 0) + amt;
      if (cargoUsed(ship) >= ship.cargoMax - 0.5 || ast.amount <= 0) ship.phase = 'toStation';
    } else if (ship.phase === 'toStation') {
      const st = this.nearestFriendlyStation(sec, ship.factionId, ship.x, ship.y);
      if (!st) { ship.order = { kind: 'idle' }; return; }
      if (util.moveToward(ship, st.x, st.y, ship.speed)) {
        for (const r in ship.cargo) {
          sec.stock[r] = Math.min(STOCK_CAP, (sec.stock[r] || 0) + ship.cargo[r]);
        }
        ship.cargo = {};
        ship.phase = 'toAsteroid';
      }
    }
  };

  // Строитель летит к стройплощадке и собирает станцию из блоков ЛОКАЛЬНОГО склада сектора.
  // Блоки и топливо завозятся на площадку при создании проекта (см. AI.createProject).
  World.prototype._build = function (ship) {
    const cfg = this.config;
    const st = this.stationById(ship.buildStationId);
    if (!st || st.dead || st.complete) { ship.order = { kind: 'idle' }; ship.phase = null; ship.buildStationId = null; return; }
    if (ship.sectorId !== st.sectorId) { this.travelTo(ship, st.sectorId); return; }
    if (util.moveToward(ship, st.x, st.y, ship.speed)) {
      const sec = this.sectors[st.sectorId];
      const remaining = st.buildCost - st.buildProgress;
      const dep = Math.min(cfg.buildRate, sec.stock.parts, remaining);
      if (dep > 0) {
        sec.stock.parts -= dep; st.buildProgress += dep;
        st.hp = Math.min(st.maxHp, st.maxHp * 0.25 + (st.maxHp * 0.75) * (st.buildProgress / st.buildCost));
        if (st.buildProgress >= st.buildCost) this._completeStation(st);
      }
    }
  };

  World.prototype._completeStation = function (st) {
    st.complete = true;
    st.hp = st.maxHp;
    const sec = this.sectors[st.sectorId];
    if (sec.owner == null) {
      // склад НЕ обнуляем — завезённые на стройку блоки/топливо переходят фракции
      sec.owner = st.factionId;
      this.logEvent(`${this.factions[st.factionId].name}: захвачен сектор «${sec.name}»`, st.factionId);
    }
    // врата делают все прыжки через этот сектор-хаб дешевле и быстрее
    if (st.type === 'gate') {
      for (const e of this.adjacency.get(st.sectorId)) e.link.gate = true;
      this.logEvent(`${this.factions[st.factionId].name}: открыты врата в «${sec.name}»`, st.factionId);
    }
  };

  World.prototype._haul = function (ship) {
    const o = ship.order;
    if (!ship.phase) ship.phase = 'load';
    if (ship.phase === 'load') {
      if ((ship.cargo[o.res] || 0) > 0.5) { ship.phase = 'deliver'; return; }
      if (this.travelTo(ship, o.from) === 'arrived') {
        const sec = this.sectors[o.from];
        const load = Math.min(ship.cargoMax, sec.stock[o.res] || 0, o.amount);
        if (load <= 0.5) { ship.order = { kind: 'idle' }; ship.phase = null; return; }
        sec.stock[o.res] -= load; ship.cargo[o.res] = (ship.cargo[o.res] || 0) + load;
        ship.phase = 'deliver';
      }
    } else {
      if (this.travelTo(ship, o.to) === 'arrived') {
        const sec = this.sectors[o.to];
        sec.stock[o.res] = Math.min(STOCK_CAP, (sec.stock[o.res] || 0) + (ship.cargo[o.res] || 0));
        ship.cargo[o.res] = 0;
        ship.order = { kind: 'idle' }; ship.phase = null;
      }
    }
  };

  World.prototype._attack = function (ship) {
    const o = ship.order;
    if (this.travelTo(ship, o.sector) !== 'arrived') return;
    const sec = this.sectors[ship.sectorId];
    const target = this._pickCombatTarget(sec, ship);
    if (!target) {
      // сектор зачищен — удерживаем
      ship.order = { kind: 'patrol', sector: o.sector };
      return;
    }
    this._engage(ship, target);
  };

  World.prototype._patrol = function (ship) {
    const o = ship.order;
    if (ship.sectorId !== o.sector) { this.travelTo(ship, o.sector); return; }
    const sec = this.sectors[ship.sectorId];
    const target = this._pickCombatTarget(sec, ship);
    if (target) { this._engage(ship, target); return; }
    // дрейф у центра
    this._idle(ship);
  };

  World.prototype._pickCombatTarget = function (sec, ship) {
    let best = null, bestD = Infinity, bestRank = 99;
    const consider = (e, rank) => {
      const d = util.dist2(ship.x, ship.y, e.x, e.y);
      if (rank < bestRank || (rank === bestRank && d < bestD)) { bestRank = rank; bestD = d; best = e; }
    };
    for (const id of sec.ships) {
      const e = this.shipById(id);
      if (e && !e.dead && e.factionId !== ship.factionId) consider(e, (e.type === 'warship' || e.type === 'cruiser') ? 0 : 1);
    }
    for (const id of sec.stations) {
      const e = this.stationById(id);
      if (e && !e.dead && e.factionId !== ship.factionId) consider(e, 2);
    }
    return best;
  };

  World.prototype._engage = function (ship, target) {
    const d = util.dist(ship.x, ship.y, target.x, target.y);
    if (d > ship.range * 0.85) {
      util.moveToward(ship, target.x, target.y, ship.speed);
      return;
    }
    target.hp -= ship.dmg;
    this.events.push({ type: 'shot', sector: ship.sectorId, x1: ship.x, y1: ship.y, x2: target.x, y2: target.y, fac: ship.factionId });
    if (target.hp <= 0) { target.dead = true; this._explode(target); }
  };

  // запрос визуального взрыва (рендер заберёт из очереди и анимирует)
  World.prototype._explode = function (e) {
    if (e.sectorId == null) return;
    this.events.push({ type: 'boom', sector: e.sectorId, x: e.x, y: e.y, big: e.kind === 'station', fac: e.factionId });
  };

  // --- Производство станций ---

  World.prototype._production = function () {
    const cfg = this.config;
    for (const st of this.stations) {
      if (st.dead || !st.complete) continue;
      const sec = this.sectors[st.sectorId];
      const s = sec.stock;
      const cap = (r, v) => { s[r] = Math.min(STOCK_CAP, v); };
      switch (st.type) {
        case 'refinery': {
          const fe = Math.min(cfg.refineRate, s.ironOre); s.ironOre -= fe; cap('iron', s.iron + fe);
          const cu = Math.min(cfg.refineRate, s.copperOre); s.copperOre -= cu; cap('copper', s.copper + cu);
          const si = Math.min(cfg.refineRate, s.siliconOre); s.siliconOre -= si; cap('silicon', s.silicon + si);
          break;
        }
        case 'fabricator': {
          const p = Math.min(cfg.fabParts, s.iron / cfg.fabIron, s.copper / cfg.fabCopper);
          if (p > 0) { s.iron -= p * cfg.fabIron; s.copper -= p * cfg.fabCopper; cap('parts', s.parts + p); }
          break;
        }
        case 'advfab': {
          const m = Math.min(cfg.modRate, s.parts / cfg.modParts, s.silicon / cfg.modSilicon);
          if (m > 0) { s.parts -= m * cfg.modParts; s.silicon -= m * cfg.modSilicon; cap('modules', s.modules + m); }
          break;
        }
        case 'solar': cap('fuel', s.fuel + cfg.solarRate); break;
        case 'hq': {
          const fe = Math.min(cfg.hqRefine, s.ironOre); s.ironOre -= fe; cap('iron', s.iron + fe);
          const cu = Math.min(cfg.hqRefine, s.copperOre); s.copperOre -= cu; cap('copper', s.copper + cu);
          const si = Math.min(cfg.hqRefine, s.siliconOre); s.siliconOre -= si; cap('silicon', s.silicon + si);
          const p = Math.min(cfg.hqFab, s.iron / cfg.fabIron, s.copper / cfg.fabCopper);
          if (p > 0) { s.iron -= p * cfg.fabIron; s.copper -= p * cfg.fabCopper; cap('parts', s.parts + p); }
          cap('parts', s.parts + cfg.hqPartsTrickle); // базовый трикл — не даёт экономике умереть навсегда
          cap('fuel', s.fuel + cfg.hqSolar);
          break;
        }
      }
    }
  };

  // --- Постройка кораблей на верфях/штабах ---

  World.prototype._shipBuilding = function () {
    const cfg = this.config;
    for (const fac of this.factions) {
      if (!fac.alive) continue;
      if (!fac.shipBuilding) {
        if (fac.buildQueue && fac.buildQueue.length) {
          fac.shipBuilding = fac.buildQueue.shift();
          fac.shipProgress = 0;
          fac.shipPaidModules = false;
        } else continue;
      }
      const type = fac.shipBuilding;
      const cost = cfg.shipCost[type];
      const needMods = cost.modules || 0;
      // модули (для крейсера) берём из ЛЮБОГО своего сектора, где их хватает (не привязаны к верфи)
      let modSec = null;
      if (needMods > 0 && !fac.shipPaidModules) {
        for (const s of this.sectors)
          if (s.owner === fac.id && s.stock.modules >= needMods && (!modSec || s.stock.modules > modSec.stock.modules)) modSec = s;
        if (!modSec) { fac.shipBuilding = null; continue; } // модулей нигде нет — откладываем заказ
      }
      // верфь/штаб с наибольшим запасом блоков
      let best = null, bestParts = -1;
      for (const st of this.stations) {
        if (st.dead || !st.complete || st.factionId !== fac.id) continue;
        if (st.type !== 'hq' && st.type !== 'shipyard') continue;
        const p = this.sectors[st.sectorId].stock.parts;
        if (p > bestParts) { bestParts = p; best = st; }
      }
      if (!best) { fac.shipBuilding = null; continue; }
      const sec = this.sectors[best.sectorId];
      if (needMods > 0 && !fac.shipPaidModules) { modSec.stock.modules -= needMods; fac.shipPaidModules = true; }
      const dep = Math.min(cfg.shipBuildRate, sec.stock.parts, cost.parts - fac.shipProgress);
      if (dep <= 0) continue; // ждём блоки
      sec.stock.parts -= dep; fac.shipProgress += dep;
      if (fac.shipProgress >= cost.parts) {
        const p = this.rng.inCircle(140);
        this.createShip(fac.id, best.sectorId, type, best.x + p.x, best.y + p.y);
        if (type === 'warship' && fac.queuedByPlayer > 0) fac.queuedByPlayer--;
        if (type === 'cruiser' && fac.queuedCruisers > 0) fac.queuedCruisers--;
        fac.shipBuilding = null; fac.shipPaidModules = false;
      }
    }
  };

  // --- Оборона станций ---

  World.prototype._stationFire = function () {
    const cfg = this.config;
    for (const st of this.stations) {
      if (st.dead || !st.complete) continue;
      let dmg = 0, range = 0;
      if (st.type === 'defense') { dmg = cfg.defenseDmg; range = cfg.defenseRange; }
      else if (st.type === 'hq') { dmg = cfg.hqDmg; range = cfg.hqRange; }
      else continue;
      const sec = this.sectors[st.sectorId];
      let target = null, bestD = range * range;
      for (const id of sec.ships) {
        const sh = this.shipById(id);
        if (!sh || sh.dead || sh.factionId === st.factionId) continue;
        const d = util.dist2(st.x, st.y, sh.x, sh.y);
        if (d < bestD) { bestD = d; target = sh; }
      }
      if (target) {
        target.hp -= dmg;
        this.events.push({ type: 'shot', sector: sec.id, x1: st.x, y1: st.y, x2: target.x, y2: target.y, fac: st.factionId });
        if (target.hp <= 0) { target.dead = true; this._explode(target); }
      }
    }
  };

  // --- Очистка и захват ---

  World.prototype._cleanup = function () {
    // мёртвые корабли
    if (this.ships.some(s => s.dead)) {
      for (const s of this.ships) if (s.dead) this.shipMap.delete(s.id);
      this.ships = this.ships.filter(s => !s.dead);
      for (const sec of this.sectors) sec.ships = sec.ships.filter(id => this.shipMap.has(id));
    }
    // мёртвые станции
    if (this.stations.some(s => s.dead)) {
      const affected = new Set();
      for (const st of this.stations) if (st.dead) affected.add(st.sectorId);
      for (const s of this.stations) if (s.dead) this.stationMap.delete(s.id);
      this.stations = this.stations.filter(s => !s.dead);
      for (const sec of this.sectors) sec.stations = sec.stations.filter(id => this.stationMap.has(id));
      // сектор без станций владельца -> нейтрализуется
      for (const sid of affected) {
        const sec = this.sectors[sid];
        if (sec.owner == null) continue;
        const ownerStations = this.stationsOf(sec, sec.owner);
        if (ownerStations.length === 0) {
          this.logEvent(`Сектор «${sec.name}» потерян фракцией ${this.factions[sec.owner].name}`, sec.owner);
          sec.owner = null;
          for (const r in sec.stock) sec.stock[r] = 0;
        }
      }
    }
  };

  World.prototype._checkWin = function () {
    let aliveCount = 0, last = null;
    for (const fac of this.factions) {
      if (!fac.alive) continue;
      // фракция жива, пока владеет хотя бы одним сектором
      const has = this.sectors.some(s => s.owner === fac.id);
      if (!has) {
        fac.alive = false;
        this.logEvent(`Фракция ${fac.name} уничтожена`, fac.id);
        for (const sh of this.ships) if (sh.factionId === fac.id) { sh.dead = true; this._explode(sh); }
        for (const st of this.stations) if (st.factionId === fac.id) { st.dead = true; this._explode(st); }
        continue;
      }
      aliveCount++; last = fac;
    }
    if (aliveCount <= 1 && !this.gameOver) {
      this.gameOver = true;
      this.winner = last;
      if (last) this.logEvent(`🏆 ПОБЕДА: ${last.name} — последняя выжившая фракция`, last.id);
      else this.logEvent('Все фракции уничтожены — ничья', null);
    }
  };

  // --- Главный тик ---

  World.prototype.step = function () {
    if (this.gameOver) return;
    this.tick++;

    // снимок позиций для плавной интерполяции рендера между тиками
    for (const sh of this.ships) { sh.px = sh.x; sh.py = sh.y; }

    // ИИ назначает приказы и директивы
    G.AI.update(this);

    // 1) транзит
    for (const sh of this.ships) if (sh.transit) this.progressTransit(sh);
    // 2) приказы кораблей в секторах
    for (const sh of this.ships) if (!sh.dead && sh.sectorId != null) this.runOrder(sh);
    // 2.5) медленное восстановление астероидов (анти-дедлок в долгих партиях)
    const rg = this.config.astRegen;
    if (rg > 0) for (const sec of this.sectors) for (const a of sec.asteroids) if (a.amount < a.max) a.amount = Math.min(a.max, a.amount + rg);
    // 3) производство станций
    this._production();
    // 4) постройка кораблей
    this._shipBuilding();
    // 5) огонь станций
    this._stationFire();
    // 6) очистка мёртвых + захваты
    this._cleanup();
    // 7) условие победы
    this._checkWin();

    // Эффекты держим в очереди; рендер забирает их и гасит по реальному времени
    // (чтобы взрывы/выстрелы были видны и на 20×). В headless очередь не растёт бесконечно:
    if (this.events.length > 600) this.events.splice(0, this.events.length - 600);
  };

  G.World = World;
})(window.G);
