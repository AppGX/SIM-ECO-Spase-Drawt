// ai.js — стратегический и тактический ИИ фракций.
// Архитектура целей: ИИ генерирует директивы и приказы; наблюдатель сможет
// вбрасывать приоритетные директивы (source:'player') поверх — см. faction.directives.
window.G = window.G || {};
(function (G) {
  'use strict';
  const { util } = G;
  const MAX_PROJECTS = 2; // одновременных строек (экономика + экспансия)

  // ---- утилиты выборок ----
  function ownedSectors(world, fac) { return world.sectors.filter(s => s.owner === fac.id); }
  function shipsOf(world, fac, type) {
    let n = 0;
    for (const s of world.ships) if (!s.dead && s.factionId === fac.id && (!type || s.type === type)) n++;
    return n;
  }
  function incompleteStations(world, fac) {
    return world.stations.filter(st => !st.dead && st.factionId === fac.id && !st.complete);
  }
  function hasStationType(world, sec, facId, type) {
    for (const id of sec.stations) {
      const st = world.stationById(id);
      if (st && !st.dead && st.factionId === facId && st.type === type) return true;
    }
    return false;
  }
  function liveAsteroids(sec) { let n = 0; for (const a of sec.asteroids) if (a.amount > 0) n++; return n; }
  function liveSilicon(sec) { let n = 0; for (const a of sec.asteroids) if (a.amount > 0 && a.type === 'silicon') n++; return n; }
  function isWarType(t) { return t === 'warship' || t === 'cruiser'; }
  // боевая мощь фракции: крейсер вдвое сильнее боевого
  function warStrength(world, facId) { let s = 0; for (const sh of world.ships) if (!sh.dead && sh.factionId === facId) { if (sh.type === 'warship') s += 1; else if (sh.type === 'cruiser') s += 2; } return s; }
  function hasAdvFab(world, facId) { return world.stations.some(st => !st.dead && st.complete && st.factionId === facId && st.type === 'advfab'); }
  function bestPartsSector(world, fac) {
    let best = null, bestP = -1;
    for (const s of ownedSectors(world, fac)) if (s.stock.parts > bestP) { bestP = s.stock.parts; best = s; }
    return best || world.sectors[fac.homeSector];
  }
  function inQueue(fac, type) {
    let n = (fac.shipBuilding === type) ? 1 : 0;
    if (fac.buildQueue) for (const t of fac.buildQueue) if (t === type) n++;
    return n;
  }

  // ---- стройка проекта станции ----
  // Создаёт проект и СРАЗУ завозит на площадку блоки+топливо из резерва (снабжение).
  function createProject(world, fac, sec, type) {
    if (sec.stations.length >= 6) return null;
    if (incompleteStations(world, fac).length >= MAX_PROJECTS) return null;
    const cost = world.config.buildCost[type] || 0;
    const src = bestPartsSector(world, fac);
    if (src.stock.parts < cost) return null; // нет резерва блоков — ждём накопления
    const pos = world.placeStationPos(sec);
    const st = world.createStation(fac.id, sec.id, type, pos.x, pos.y, false);
    // снабжение стройплощадки
    if (src.id !== sec.id) { src.stock.parts -= cost; sec.stock.parts = Math.min(6000, sec.stock.parts + cost); }
    if (sec.stock.fuel < 220) sec.stock.fuel = 220;
    return st;
  }

  // ---- экономические постройки в своих секторах ----
  function ensureEconomy(world, fac, owned) {
    for (const sec of owned) {
      if (incompleteStations(world, fac).length >= MAX_PROJECTS) return;
      if (liveAsteroids(sec) === 0 && sec.id !== fac.homeSector) continue;
      // приоритет: НПЗ -> ФАБРИКА БЛОКОВ (двигатель экономики) -> солнечная
      if (!hasStationType(world, sec, fac.id, 'refinery')) { createProject(world, fac, sec, 'refinery'); continue; }
      if (!hasStationType(world, sec, fac.id, 'fabricator')) { createProject(world, fac, sec, 'fabricator'); continue; }
      if (!hasStationType(world, sec, fac.id, 'solar')) { createProject(world, fac, sec, 'solar'); continue; }
      // T2: продвинутая фабрика в кремниевом секторе (модули для крейсеров)
      if (liveSilicon(sec) > 0 && !hasStationType(world, sec, fac.id, 'advfab')) { createProject(world, fac, sec, 'advfab'); continue; }
    }
  }

  // ---- экспансия в нейтральный сектор ----
  function maybeExpand(world, fac, owned) {
    const cfg = world.config;
    // расширяемся, пока есть свободный слот стройки И базовая экономика (дом достроен).
    // Это позволяет занимать нейтральную землю параллельно с застройкой и войной —
    // иначе на больших картах бесконечная застройка десятков секторов вечно блокирует экспансию.
    if (incompleteStations(world, fac).length >= MAX_PROJECTS) return;
    const built = world.stations.filter(st => !st.dead && st.complete && st.factionId === fac.id).length;
    if (built < 4) return; // ждём базовую экономику дома (штаб+НПЗ+фабрика+солнечная)
    if (shipsOf(world, fac, 'builder') < 1) return;
    if (bestPartsSector(world, fac).stock.parts < cfg.buildCost.refinery * 1.2) return;

    // Цель — только нейтральный сектор, СМЕЖНЫЙ с нашей территорией: строитель
    // стартует со своей заправки и гарантированно долетает за один прыжок (без застреваний).
    // Рост получается связным, карта полностью делится → границы смыкаются → войны доходят до конца.
    const ownedSet = new Set(owned.map(s => s.id));
    let best = null, bestScore = -Infinity;
    for (const sec of world.sectors) {
      if (sec.owner != null || sec.stations.length > 0) continue;
      let adjCost = Infinity;
      for (const e of world.adjacency.get(sec.id)) if (ownedSet.has(e.to)) adjCost = Math.min(adjCost, e.dist);
      if (adjCost === Infinity) continue; // не смежный с нашей территорией
      let amt = 0; for (const a of sec.asteroids) amt += a.amount;
      const score = amt - adjCost * 3; // богатые астероидами в приоритете, пустые занимаем под буфер
      if (score > bestScore) { bestScore = score; best = sec; }
    }
    if (best) createProject(world, fac, best, 'refinery'); // первая станция захватит сектор
  }

  // ---- военное планирование ----
  function militaryPlan(world, fac, owned) {
    const cfg = world.config;
    const ownedSet = new Set(owned.map(s => s.id));
    const myWar = warStrength(world, fac.id);
    const economyReady = world.stations.filter(st => st.factionId === fac.id && st.complete).length >= 3;

    // сила врагов
    const enemyWar = {};
    for (const f of world.factions) if (f.id !== fac.id && f.alive) enemyWar[f.id] = warStrength(world, f.id);
    let maxEnemyWar = 0;
    for (const k in enemyWar) maxEnemyWar = Math.max(maxEnemyWar, enemyWar[k]);

    // пограничные вражеские сектора (соседние с нашими)
    const borderEnemy = [];
    for (const sec of world.sectors) {
      if (sec.owner == null || sec.owner === fac.id) continue;
      let adj = false;
      for (const e of world.adjacency.get(sec.id)) if (ownedSet.has(e.to)) { adj = true; break; }
      if (!adj) continue;
      let def = 0;
      for (const id of sec.stations) { const st = world.stationById(id); if (st && !st.dead) def += st.maxHp / 120; }
      let warHere = 0;
      for (const id of sec.ships) { const sh = world.shipById(id); if (sh && !sh.dead && sh.factionId === sec.owner && isWarType(sh.type)) warHere += (sh.type === 'cruiser' ? 2 : 1); }
      borderEnemy.push({ sec, strength: def + warHere * 3, owner: sec.owner });
    }

    // угроза: вражеские боевые корабли в наших секторах
    let threatSector = null, threatN = 0;
    for (const s of owned) {
      let en = 0;
      for (const id of s.ships) { const sh = world.shipById(id); if (sh && !sh.dead && sh.factionId !== fac.id && isWarType(sh.type)) en += (sh.type === 'cruiser' ? 2 : 1); }
      if (en > threatN) { threatN = en; threatSector = s.id; }
    }

    // есть ли ещё смежная нейтральная земля под экспансию?
    let canExpand = false;
    for (const sec of world.sectors) {
      if (sec.owner != null || sec.stations.length > 0) continue;
      for (const e of world.adjacency.get(sec.id)) if (ownedSet.has(e.to)) { canExpand = true; break; }
      if (canExpand) break;
    }
    const enemiesExist = world.factions.some(f => f.alive && f.id !== fac.id);
    const hasAdjEnemy = borderEnemy.length > 0;
    // милитаризуемся, только когда уперлись во врага или землю занимать больше негде;
    // пока есть куда мирно расти и враг не смежный — расширяемся, держа малый флот.
    const militaryRamp = hasAdjEnemy || threatN > 0 || (!canExpand && enemiesExist);

    if (!economyReady) fac.desiredWar = 0;
    // флот растёт с экономикой (число секторов) — иначе крупная империя не может
    // дожать мелкого соперника из-за фиксированного потолка. Реальный лимит даёт экономика (блоки).
    else if (militaryRamp) fac.desiredWar = util.clamp(Math.max(maxEnemyWar + 2, Math.floor(owned.length * 0.7)), 5, 80);
    else fac.desiredWar = util.clamp(2 + Math.floor(owned.length / 2), 2, 6);
    if (threatN > 0) fac.desiredWar = Math.max(fac.desiredWar, util.clamp(threatN + 2, 3, 24));

    let mode = 'patrol', target = owned.length ? frontSector(world, fac, owned) : fac.homeSector;

    if (threatSector != null && threatN >= myWar) {
      mode = 'defend'; target = threatSector;            // давят сильнее — обороняемся
    } else if (myWar >= 3) {
      if (hasAdjEnemy) {
        // атакуем слабейший смежный вражеский сектор при перевесе
        borderEnemy.sort((a, b) => a.strength - b.strength);
        const weakest = borderEnemy[0];
        const enemyTotal = enemyWar[weakest.owner] || 0;
        if (myWar > enemyTotal * 0.7) { mode = 'attack'; target = weakest.sec.id; }
      } else if (!canExpand && enemiesExist) {
        // земли нет, смежных врагов нет — идём добивать ближайшего через всю карту
        let near = null, nearCost = Infinity;
        for (const sec of world.sectors) {
          if (sec.owner == null || sec.owner === fac.id) continue;
          let c = Infinity;
          for (const o of owned) { const p = G.findPath(world, o.id, sec.id); if (p && p.cost < c) c = p.cost; }
          if (c < nearCost) { nearCost = c; near = sec.id; }
        }
        if (near != null) { mode = 'attack'; target = near; }
      }
      // иначе (можно расширяться, врага рядом нет) — патруль, продолжаем экспансию
    }

    // ЛИПКИЙ приказ наблюдателя имеет приоритет над решением ИИ
    if (fac.order) {
      const o = fac.order, t = world.sectors[o.sector];
      if (o.type === 'attack') {
        const enemyHere = (t.owner != null && t.owner !== fac.id) ||
          t.stations.some(id => { const st = world.stationById(id); return st && !st.dead && st.factionId !== fac.id; });
        if (enemyHere) { mode = 'attack'; target = o.sector; fac.desiredWar = Math.max(fac.desiredWar, util.clamp(maxEnemyWar + 3, 5, 22)); }
        else { world.logEvent(`✔ ${fac.name}: приказ на «${t.name}» выполнен`, fac.id); fac.order = null; }
      } else if (o.type === 'defend') {
        if (t.owner === fac.id) { mode = 'defend'; target = o.sector; }
        else fac.order = null;
      }
    }

    fac.warMode = mode; fac.warTarget = target;

    // переназначаем весь боевой флот под текущий план (ралли)
    for (const sh of world.ships) {
      if (sh.dead || sh.factionId !== fac.id || !isWarType(sh.type)) continue;
      if (mode === 'attack') sh.order = { kind: 'attack', sector: target };
      else if (mode === 'defend') sh.order = { kind: 'patrol', sector: target };
      else sh.order = { kind: 'patrol', sector: target };
    }
  }

  // пограничный свой сектор (для патруля), иначе столица
  function frontSector(world, fac, owned) {
    for (const s of owned) {
      for (const e of world.adjacency.get(s.id)) {
        const o = world.sectors[e.to].owner;
        if (o !== fac.id) return s.id;
      }
    }
    return fac.homeSector;
  }

  // ---- очередь постройки кораблей ----
  function planShipQueue(world, fac, owned) {
    const cfg = world.config;
    fac.buildQueue = [];
    if (shipsOf(world, fac) >= cfg.maxShipsPerFaction) return;

    let astTotal = 0; for (const s of owned) astTotal += liveAsteroids(s);
    const advfab = hasAdvFab(world, fac.id);
    const desired = {
      miner: util.clamp(astTotal, 2, 14),
      builder: util.clamp(Math.ceil(owned.length / 2), 1, 3),
      warship: (fac.desiredWar || 0) + (fac.queuedByPlayer || 0), // + заказ наблюдателя
      cruiser: (advfab ? util.clamp(Math.floor((fac.desiredWar || 0) / 4), 0, 4) : 0) + (fac.queuedCruisers || 0),
      freighter: util.clamp(owned.length, 1, 5),
    };
    // порядок приоритета постройки
    const order = ['miner', 'builder', 'warship', 'cruiser', 'freighter'];
    // если идёт война/оборона — боевые вперёд
    if (fac.warMode === 'attack' || fac.warMode === 'defend') { order.splice(0, 0, 'cruiser'); order.splice(0, 0, 'warship'); }

    const pushed = new Set();
    for (const type of order) {
      if (pushed.has(type)) continue; pushed.add(type);
      let have = shipsOf(world, fac, type) + inQueue(fac, type);
      while (have < desired[type] && shipsOf(world, fac) + fac.buildQueue.length < cfg.maxShipsPerFaction) {
        fac.buildQueue.push(type); have++;
      }
    }
  }

  // ---- врата: зрелая фракция строит хаб в самом связном своём секторе ----
  function maybeBuildGate(world, fac, owned) {
    const cfg = world.config;
    if (owned.length < 5) return;
    if (incompleteStations(world, fac).length !== 0) return;
    if (bestPartsSector(world, fac).stock.parts < cfg.buildCost.gate * 1.1) return;
    if (world.stations.some(st => !st.dead && st.factionId === fac.id && st.type === 'gate')) return; // уже есть
    let best = null, bestDeg = -1;
    for (const s of owned) {
      if (hasStationType(world, s, fac.id, 'gate')) continue;
      const deg = world.adjacency.get(s.id).length;
      if (deg > bestDeg) { bestDeg = deg; best = s; }
    }
    if (best) createProject(world, fac, best, 'gate');
  }

  function strategize(world, fac) {
    const owned = ownedSectors(world, fac);
    if (owned.length === 0) return;
    maybeExpand(world, fac, owned);   // экспансия имеет приоритет на слот стройки
    ensureEconomy(world, fac, owned); // экономика заполняет оставшиеся слоты
    maybeBuildGate(world, fac, owned);
    militaryPlan(world, fac, owned);
    planShipQueue(world, fac, owned);
  }

  // ---- ежетиковое назначение простаивающих кораблей ----
  function findMiningSector(world, fac, fromSector) {
    const here = world.sectors[fromSector];
    if (here && here.owner === fac.id && liveAsteroids(here) > 0) return fromSector;
    let best = null, bestCost = Infinity;
    for (const s of ownedSectors(world, fac)) {
      if (liveAsteroids(s) === 0) continue;
      const p = G.findPath(world, fromSector, s.id);
      if (p && p.cost < bestCost) { bestCost = p.cost; best = s.id; }
    }
    return best;
  }

  function haulNeed(world, fac, owned) {
    if (owned.length < 2) return null;
    // 1) топливный голод на фронте
    let starved = null, fuelSrc = null;
    for (const s of owned) {
      if (s.stock.fuel < 40 && !world.hasStationFunction(s, fac.id, 'solar')) { if (!starved || s.stock.fuel < starved.stock.fuel) starved = s; }
      if (s.stock.fuel > 220) { if (!fuelSrc || s.stock.fuel > fuelSrc.stock.fuel) fuelSrc = s; }
    }
    if (starved && fuelSrc && fuelSrc.id !== starved.id) return { res: 'fuel', from: fuelSrc.id, to: starved.id, amount: 150 };
    // 2) балансировка блоков
    let hi = null, lo = null;
    for (const s of owned) {
      if (!hi || s.stock.parts > hi.stock.parts) hi = s;
      if (!lo || s.stock.parts < lo.stock.parts) lo = s;
    }
    if (hi && lo && hi.id !== lo.id && hi.stock.parts - lo.stock.parts > 300)
      return { res: 'parts', from: hi.id, to: lo.id, amount: Math.floor((hi.stock.parts - lo.stock.parts) / 2) };
    return null;
  }

  function assignIdle(world, fac) {
    const owned = ownedSectors(world, fac);
    for (const sh of world.ships) {
      if (sh.dead || sh.factionId !== fac.id || sh.sectorId == null) continue;
      if (sh.order.kind !== 'idle') continue;

      if (sh.type === 'miner') {
        const sec = world.sectors[sh.sectorId];
        if (sec.owner === fac.id && liveAsteroids(sec) > 0) { sh.order = { kind: 'mine' }; sh.phase = null; }
        else {
          const dest = findMiningSector(world, fac, sh.sectorId);
          if (dest != null && dest !== sh.sectorId) sh.order = { kind: 'goto', dest };
        }
      } else if (sh.type === 'builder') {
        // первый проект без назначенного строителя
        const projects = incompleteStations(world, fac);
        let assignedTo = new Set();
        for (const s of world.ships) if (s.type === 'builder' && s.order.kind === 'build') assignedTo.add(s.buildStationId);
        const target = projects.find(p => !assignedTo.has(p.id));
        if (target) {
          sh.order = { kind: 'build' };
          sh.buildStationId = target.id;
          sh.buildSource = bestPartsSector(world, fac).id;
          sh.phase = null;
        }
      } else if (sh.type === 'freighter') {
        const need = haulNeed(world, fac, owned);
        if (need) { sh.order = { kind: 'haul', res: need.res, from: need.from, to: need.to, amount: need.amount }; sh.phase = null; }
      } else if (isWarType(sh.type)) {
        if (fac.warMode === 'attack') sh.order = { kind: 'attack', sector: fac.warTarget };
        else sh.order = { kind: 'patrol', sector: fac.warTarget != null ? fac.warTarget : fac.homeSector };
      }
    }
  }

  // ---- директивы наблюдателя (приоритетные цели) ----
  function rallyWarships(world, fac, kind, sector) {
    for (const sh of world.ships)
      if (!sh.dead && sh.factionId === fac.id && isWarType(sh.type)) sh.order = { kind, sector };
  }

  // Наблюдатель навязывает фракции цель поверх ИИ. attack/defend — ЛИПКИЕ
  // (держатся до выполнения, см. militaryPlan), остальные — разовые действия.
  function applyPlayerDirective(world, fac, dir) {
    const log = (m) => world.logEvent('▶ ' + fac.name + ': ' + m, fac.id);
    const secName = dir.sector != null ? world.sectors[dir.sector].name : '';
    if (dir.type === 'attack') {
      fac.order = { type: 'attack', sector: dir.sector };
      fac.warMode = 'attack'; fac.warTarget = dir.sector; // чтобы свежие корабли сразу шли в бой
      fac.queuedByPlayer = Math.max(fac.queuedByPlayer || 0, 2);
      rallyWarships(world, fac, 'attack', dir.sector);
      log('атаковать «' + secName + '»');
    } else if (dir.type === 'defend') {
      fac.order = { type: 'defend', sector: dir.sector };
      fac.warMode = 'defend'; fac.warTarget = dir.sector;
      rallyWarships(world, fac, 'patrol', dir.sector);
      log('оборонять «' + secName + '»');
    } else if (dir.type === 'expand') {
      const sec = world.sectors[dir.sector];
      if (sec.owner == null && sec.stations.length === 0)
        log(createProject(world, fac, sec, 'refinery') ? 'осваивать «' + secName + '»' : 'не хватает блоков для освоения');
    } else if (dir.type === 'buildStation') {
      const sec = world.sectors[dir.sector];
      if (sec.owner === fac.id)
        log(createProject(world, fac, sec, dir.station) ? 'строить (' + dir.station + ') в «' + secName + '»' : 'не хватает блоков/слотов');
    } else if (dir.type === 'orderWarship') {
      fac.queuedByPlayer = (fac.queuedByPlayer || 0) + 2;
      log('заказаны боевые корабли (+2)');
    } else if (dir.type === 'orderCruiser') {
      fac.queuedCruisers = (fac.queuedCruisers || 0) + 1;
      log('заказан крейсер T2 (+1)');
    } else if (dir.type === 'cancel') {
      fac.order = null;
      log('приказ отменён');
    }
    if (!fac.directives) fac.directives = [];
    fac.directives.push(dir);
  }

  function update(world) {
    if (world.gameOver) return;
    const cfg = world.config;
    for (const fac of world.factions) {
      if (!fac.alive) continue;
      if (!fac.buildQueue) fac.buildQueue = [];
      if ((world.tick % cfg.strategyInterval) === ((fac.id * 11) % cfg.strategyInterval)) {
        strategize(world, fac);
      }
      assignIdle(world, fac);
    }
  }

  G.AI = { update, applyPlayerDirective };
})(window.G);
