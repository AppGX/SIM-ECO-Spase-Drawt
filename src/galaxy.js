// galaxy.js — процедурная генерация карты и поиск пути по графу секторов.
window.G = window.G || {};
(function (G) {
  'use strict';
  const { util } = G;

  const SECTOR_NAMES = [
    'Альфа', 'Бета', 'Гамма', 'Дельта', 'Эпсилон', 'Дзета', 'Эта', 'Тета',
    'Йота', 'Каппа', 'Лямбда', 'Мю', 'Ню', 'Кси', 'Омикрон', 'Пи', 'Ро',
    'Сигма', 'Тау', 'Ипсилон', 'Фи', 'Хи', 'Пси', 'Омега', 'Орион', 'Вега',
    'Лира', 'Кион', 'Нексус', 'Рубеж', 'Предел', 'Терминус', 'Гелиос', 'Бореа',
  ];

  const FACTIONS = [
    { name: 'Аргон',  color: '#4aa3ff' },
    { name: 'Терран', color: '#5ad17a' },
    { name: 'Сплит',  color: '#ff6f5e' },
    { name: 'Паранид', color: '#c07bff' },
  ];

  // Расстановка узлов секторов через rejection sampling с минимальной дистанцией.
  function placeSectors(cfg, rng, count) {
    const pts = [];
    const W = cfg.galaxyW, H = cfg.galaxyH, m = cfg.margin;
    let guard = 0;
    while (pts.length < count && guard < count * 400) {
      guard++;
      const x = util.lerp(m, W - m, rng.next());
      const y = util.lerp(m, H - m, rng.next());
      let ok = true;
      for (const p of pts) {
        if (util.dist(x, y, p.x, p.y) < cfg.minSectorDist) { ok = false; break; }
      }
      if (ok) pts.push({ x, y });
    }
    return pts;
  }

  // Минимальное остовное дерево (Prim) — гарантирует связность графа.
  function primMST(nodes) {
    const n = nodes.length;
    const inTree = new Array(n).fill(false);
    const edges = [];
    inTree[0] = true;
    for (let added = 1; added < n; added++) {
      let best = null;
      for (let i = 0; i < n; i++) {
        if (!inTree[i]) continue;
        for (let j = 0; j < n; j++) {
          if (inTree[j]) continue;
          const d = util.dist(nodes[i].x, nodes[i].y, nodes[j].x, nodes[j].y);
          if (!best || d < best.d) best = { a: i, b: j, d };
        }
      }
      if (!best) break;
      inTree[best.b] = true;
      edges.push(best);
    }
    return edges;
  }

  function buildLinks(cfg, sectors) {
    const n = sectors.length;
    const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
    const set = new Map();
    const add = (a, b) => {
      if (a === b) return;
      const k = key(a, b);
      if (set.has(k)) return;
      const d = util.dist(sectors[a].x, sectors[a].y, sectors[b].x, sectors[b].y);
      set.set(k, { a, b, dist: d });
    };
    // 1) MST для связности.
    for (const e of primMST(sectors)) add(e.a, e.b);
    // 2) Все короткие рёбра для развилок и альтернативных маршрутов.
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        if (util.dist(sectors[i].x, sectors[i].y, sectors[j].x, sectors[j].y) < cfg.linkMaxDist)
          add(i, j);

    const links = [];
    let id = 0;
    for (const e of set.values()) { e.id = id++; e.gate = false; links.push(e); }
    return links;
  }

  function buildAdjacency(sectors, links) {
    const adj = new Map();
    for (const s of sectors) adj.set(s.id, []);
    for (const l of links) {
      adj.get(l.a).push({ to: l.b, dist: l.dist, link: l });
      adj.get(l.b).push({ to: l.a, dist: l.dist, link: l });
    }
    return adj;
  }

  // Выбираем дома фракций так, чтобы они были максимально разнесены (жадный farthest-point).
  function pickHomes(sectors, count, rng) {
    const homes = [];
    homes.push(rng.int(0, sectors.length - 1));
    while (homes.length < count) {
      let best = -1, bestD = -1;
      for (let i = 0; i < sectors.length; i++) {
        if (homes.includes(i)) continue;
        let nearest = Infinity;
        for (const h of homes) {
          const d = util.dist(sectors[i].x, sectors[i].y, sectors[h].x, sectors[h].y);
          if (d < nearest) nearest = d;
        }
        if (nearest > bestD) { bestD = nearest; best = i; }
      }
      homes.push(best);
    }
    return homes;
  }

  function genAsteroids(cfg, rng, sector, guarantee, hasSilicon) {
    const cnt = rng.int(cfg.astMinPerSector, cfg.astMaxPerSector);
    const list = [];
    for (let i = 0; i < cnt; i++) {
      let type;
      if (hasSilicon && rng.chance(cfg.siliconNodeChance)) type = 'silicon';
      else type = rng.chance(cfg.copperChance) ? 'copper' : 'iron';
      // Гарантируем хотя бы по одному железу и меди в домашних секторах.
      if (guarantee) {
        if (i === 0) type = 'iron';
        if (i === 1) type = 'copper';
      }
      const p = rng.inCircle(cfg.sectorRadius * 0.82);
      const max = rng.int(cfg.astAmountMin, cfg.astAmountMax);
      list.push({ id: i, type, x: p.x, y: p.y, amount: max, max });
    }
    return list;
  }

  function generateGalaxy(cfg, rng) {
    const count = Math.max(
      cfg.factionCount + 2,
      Math.round(cfg.sectorsPerFaction * cfg.factionCount * cfg.freeCoeff)
    );
    // масштабируем габариты галактики под число секторов — плотность и связность постоянны
    const cell = cfg.minSectorDist * 1.65;
    const aspect = 1.5;
    cfg.galaxyH = Math.round(Math.sqrt(count * cell * cell / aspect));
    cfg.galaxyW = Math.round(cfg.galaxyH * aspect);
    // лимит флота растёт с размером карты — иначе осады огромных карт тянутся вечно
    cfg.maxShipsPerFaction = Math.max(40, Math.min(120, Math.round(26 + count * 0.8)));
    const pts = placeSectors(cfg, rng, count);

    const sectors = pts.map((p, i) => ({
      id: i,
      name: SECTOR_NAMES[i % SECTOR_NAMES.length] + (i >= SECTOR_NAMES.length ? '-' + i : ''),
      x: p.x, y: p.y,
      owner: null,
      asteroids: [],
      stations: [],
      ships: [],
      stock: util.emptyStock(G.RES),
      contested: false,
    }));

    const links = buildLinks(cfg, sectors);
    const adjacency = buildAdjacency(sectors, links);

    const homeIdx = pickHomes(sectors, cfg.factionCount, rng);
    const factions = [];
    for (let f = 0; f < cfg.factionCount; f++) {
      const meta = FACTIONS[f % FACTIONS.length];
      factions.push({
        id: f,
        name: meta.name,
        color: meta.color,
        alive: true,
        homeSector: homeIdx[f],
        directives: [],
        nextDirId: 1,
      });
    }

    // Астероиды: дома получают гарантированные базовые руды; кремний — региональный (не в домах),
    // поэтому T2 требует экспансии в кремниевые сектора.
    for (const s of sectors) {
      const isHome = homeIdx.includes(s.id);
      const hasSilicon = !isHome && rng.chance(cfg.siliconSectorChance);
      s.asteroids = genAsteroids(cfg, rng, s, isHome, hasSilicon);
    }

    return { sectors, links, adjacency, factions, homeIdx };
  }

  // Дейкстра по графу секторов. Вес ребра = дистанция (врата дают скидку).
  // Возвращает { route:[ids от from до to], cost } или null.
  function findPath(world, from, to) {
    if (from === to) return { route: [from], cost: 0 };
    const adj = world.adjacency;
    const dist = new Map();
    const prev = new Map();
    const visited = new Set();
    for (const s of world.sectors) dist.set(s.id, Infinity);
    dist.set(from, 0);
    // Маленький граф — простая выборка минимума без кучи.
    while (true) {
      let u = -1, best = Infinity;
      for (const [id, d] of dist) {
        if (!visited.has(id) && d < best) { best = d; u = id; }
      }
      if (u === -1) break;
      if (u === to) break;
      visited.add(u);
      for (const e of adj.get(u)) {
        const w = e.link.gate ? e.dist * world.config.gateDiscount : e.dist;
        const nd = dist.get(u) + w;
        if (nd < dist.get(e.to)) { dist.set(e.to, nd); prev.set(e.to, u); }
      }
    }
    if (!prev.has(to) && from !== to) return null;
    const route = [to];
    let cur = to;
    while (cur !== from) {
      cur = prev.get(cur);
      if (cur === undefined) return null;
      route.unshift(cur);
    }
    return { route, cost: dist.get(to) };
  }

  G.generateGalaxy = generateGalaxy;
  G.findPath = findPath;
})(window.G);
