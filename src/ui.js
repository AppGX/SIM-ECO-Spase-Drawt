// ui.js — HUD с ИНКРЕМЕНТАЛЬНЫМ обновлением (без пересборки DOM каждый тик).
// Каркас строится один раз; при обновлении меняются только значения, поэтому
// кнопки и элементы не мигают и стабильно кликаются.
window.G = window.G || {};
(function (G) {
  'use strict';
  const { util, RESMETA } = G;
  let sim = null;
  let el = {};
  let lastWorld = null;
  let facEls = [];          // ссылки на элементы строк фракций
  let curSelKey = '__init__';
  let inspUpdate = null;    // функция обновления значений текущего инспектора
  let lastLogSig = '';

  const ORDER_NAME = {
    idle: 'простаивает', mine: 'добыча руды', goto: 'перелёт', build: 'строит станцию',
    haul: 'грузоперевозка', attack: 'атака', patrol: 'патруль',
  };
  const TYPE_NAME = { miner: 'Шахтёр', freighter: 'Грузовик', builder: 'Строитель', warship: 'Боевой', cruiser: 'Крейсер T2' };
  const STATION_NAME = { hq: 'Штаб', refinery: 'НПЗ', fabricator: 'Фабрика блоков', solar: 'Солнечная', shipyard: 'Верфь', defense: 'Оборона', gate: 'Врата', advfab: 'Продв. фабрика (T2)' };

  // Справочник станций: назначение + производственная цепочка (темпы берутся из CONFIG,
  // чтобы подсказка всегда совпадала с балансом). active(s) — есть ли сырьё в складе сектора.
  function stationInfo(cfg) {
    return {
      hq: {
        desc: 'Сердце фракции и завод «всё-в-одном»: сам перерабатывает руду, куёт блоки и топливо, строит корабли и отстреливается от врагов. Самый прочный объект; пока жив штаб, у фракции есть тыл.',
        inputs: ['ironOre', 'copperOre', 'siliconOre'], outputs: ['iron', 'copper', 'silicon', 'parts', 'fuel'],
        lines: [`руда → металл: до ${cfg.hqRefine}/тик каждого`,
                `Fe+Cu → блоки: ${cfg.hqFab}/тик (+${cfg.hqPartsTrickle} трикл)`,
                `→ топливо: ${cfg.hqSolar}/тик`],
        active: () => true, weapon: { dmg: cfg.hqDmg, range: cfg.hqRange },
      },
      refinery: {
        desc: 'Перерабатывает добытую руду в чистый металл. Первое звено экономики: без металла фабрика не сделает ни одного блока.',
        inputs: ['ironOre', 'copperOre', 'siliconOre'], outputs: ['iron', 'copper', 'silicon'],
        lines: [`Fe / Cu / Si-руда → металл: до ${cfg.refineRate}/тик каждого`],
        active: (s) => s.ironOre > 0 || s.copperOre > 0 || s.siliconOre > 0,
      },
      fabricator: {
        desc: 'Куёт конструкционные блоки — главный строительный ресурс. Из блоков собираются ВСЕ станции и корабли.',
        inputs: ['iron', 'copper'], outputs: ['parts'],
        lines: [`${cfg.fabIron} Fe + ${cfg.fabCopper} Cu → 1 блок, до ${cfg.fabParts}/тик`],
        active: (s) => s.iron >= cfg.fabIron && s.copper >= cfg.fabCopper,
      },
      advfab: {
        desc: 'Тир T2: собирает модули из блоков и кремния. Модули нужны верфи для постройки крейсеров. Строится только в секторе, где есть кремний.',
        inputs: ['parts', 'silicon'], outputs: ['modules'],
        lines: [`${cfg.modParts} блока + ${cfg.modSilicon} кремния → 1 модуль, до ${cfg.modRate}/тик`],
        active: (s) => s.parts >= cfg.modParts && s.silicon >= cfg.modSilicon,
      },
      solar: {
        desc: 'Солнечная электростанция: вырабатывает топливо. Топливо корабли тратят на межсекторные прыжки — чем дальше прыжок, тем больше расход.',
        inputs: [], outputs: ['fuel'],
        lines: [`→ топливо: ${cfg.solarRate}/тик`],
        active: () => true,
      },
      shipyard: {
        desc: 'Верфь строит корабли из накопленных в секторе блоков (а крейсеры T2 — ещё и из модулей). Чем больше блоков рядом, тем быстрее пополняется флот.',
        inputs: ['parts', 'modules'], outputs: [],
        lines: [`сборка корпуса: ${cfg.shipBuildRate} блоков/тик`],
        active: (s) => s.parts > 1,
      },
      defense: {
        desc: 'Оборонительная платформа: неподвижная турель, прикрывает сектор от вражеских кораблей. Дешевле верфи, но только воюет.',
        inputs: [], outputs: [], lines: [],
        weapon: { dmg: cfg.defenseDmg, range: cfg.defenseRange },
      },
      gate: {
        desc: `Врата (поздняя постройка) превращают сектор в транспортный хаб: все прыжки через смежные рёбра дешевле и быстрее (×${cfg.gateDiscount} дистанции). Резко ускоряет логистику и переброску флота.`,
        inputs: [], outputs: [], lines: [],
      },
    };
  }

  function pointer(e) { const r = el.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  // ---- точечные сеттеры (трогают DOM только при реальном изменении) ----
  function setTextEl(e, str) { str = String(str); if (e && e.textContent !== str) e.textContent = str; }
  function setText(root, key, str) { setTextEl(root.querySelector('[data-f="' + key + '"]'), str); }
  function setHTML(root, key, html) { const e = root.querySelector('[data-f="' + key + '"]'); if (e && e._h !== html) { e.innerHTML = html; e._h = html; } }
  function setBar(root, key, frac, color) {
    const e = root.querySelector('[data-f="' + key + '"]'); if (!e) return;
    const w = Math.round(util.clamp(frac, 0, 1) * 100) + '%';
    if (e.style.width !== w) e.style.width = w;
    if (color && e.style.background !== color) e.style.background = color;
  }
  function barHTML(key, frac, color) {
    return `<span class="pbar"><span data-f="${key}" style="width:${Math.round(util.clamp(frac, 0, 1) * 100)}%;background:${color}"></span></span>`;
  }

  function init(s) {
    sim = s;
    el.canvas = document.getElementById('canvas');
    el.top = document.getElementById('topbar');
    el.left = document.getElementById('left');
    el.right = document.getElementById('right');
    el.banner = document.getElementById('banner');
    // правая панель: отдельные контейнеры инспектора и лога
    el.inspector = document.createElement('div'); el.inspector.id = 'inspector';
    el.log = document.createElement('div'); el.log.id = 'log';
    el.right.append(el.inspector, el.log);

    buildTopbar();
    bindCanvas();
    bindDelegation();
    refresh();
  }

  // ================= ТОПБАР =================
  function buildTopbar() {
    el.top.innerHTML = `
      <div class="brand">🛰 ЭКО-СИМ <span>X4-like экономическая симуляция</span></div>
      <div class="speeds" id="speeds">
        <button data-speed="0" title="Пауза">⏸</button>
        <button data-speed="1">1×</button>
        <button data-speed="2">3×</button>
        <button data-speed="3">10×</button>
        <button data-speed="4">20×</button>
      </div>
      <div class="tick">Тик: <b id="tickv">0</b></div>
      <div class="grow"></div>
      <button id="viewBtn" class="btn">Войти в сектор</button>
      <div class="fcount" id="fcount">Фракций:
        <button data-fc="3" class="btn sm">3</button>
        <button data-fc="4" class="btn sm">4</button>
      </div>
      <div class="fcount" id="mapsel">Карта:
        <button data-map="0.9" class="btn sm" title="маленькая">S</button>
        <button data-map="1.7" class="btn sm" title="средняя">M</button>
        <button data-map="2.6" class="btn sm" title="большая">L</button>
        <button data-map="3.6" class="btn sm" title="огромная">XL</button>
      </div>
      <button id="restart" class="btn">⟳ Новая игра</button>`;

    el.top.querySelector('#speeds').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-speed]'); if (!b) return;
      sim.setSpeed(+b.dataset.speed); refresh();
    });
    el.top.querySelector('#viewBtn').addEventListener('click', () => {
      if (sim.renderer.view.mode === 'sector') sim.renderer.enterGalaxy();
      else if (sim.renderer.selection && sim.renderer.selection.type === 'sector') sim.renderer.enterSector(sim.renderer.selection.ref);
      refresh();
    });
    el.top.querySelector('#restart').addEventListener('click', () => sim.restart());
    el.top.querySelector('#fcount').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-fc]'); if (!b) return;
      sim.restart({ factions: +b.dataset.fc });
    });
    el.top.querySelector('#mapsel').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-map]'); if (!b) return;
      sim.restart({ coeff: +b.dataset.map });
    });
  }

  function updateTopbar() {
    const sp = el.top.querySelector('#speeds');
    if (sp) for (const b of sp.children) b.classList.toggle('active', +b.dataset.speed === sim.speedIndex);
    const fc = el.top.querySelector('#fcount');
    if (fc) for (const b of fc.querySelectorAll('button')) b.classList.toggle('active', +b.dataset.fc === G.CONFIG.factionCount);
    const ms = el.top.querySelector('#mapsel');
    if (ms) for (const b of ms.querySelectorAll('button')) b.classList.toggle('active', +b.dataset.map === G.CONFIG.freeCoeff);
    setTextEl(el.top.querySelector('#tickv'), sim.world.tick);
    setTextEl(el.top.querySelector('#viewBtn'), sim.renderer.view.mode === 'sector' ? '← К галактике' : 'Войти в сектор');
  }

  // ================= ВВОД =================
  function bindCanvas() {
    const c = el.canvas;
    let down = false, dragged = false, sx = 0, sy = 0, lx = 0, ly = 0;
    c.addEventListener('mousedown', (e) => { down = true; dragged = false; const p = pointer(e); sx = lx = p.x; sy = ly = p.y; });
    window.addEventListener('mousemove', (e) => {
      if (!down) return;
      const p = pointer(e);
      if (Math.hypot(p.x - sx, p.y - sy) > 5) dragged = true;
      if (dragged) sim.renderer.pan(p.x - lx, p.y - ly);
      lx = p.x; ly = p.y;
    });
    window.addEventListener('mouseup', (e) => {
      if (down && !dragged) { sim.renderer.selection = sim.renderer.pickAt(pointer(e).x, pointer(e).y); refresh(); }
      down = false;
    });
    c.addEventListener('dblclick', (e) => {
      const hit = sim.renderer.pickAt(pointer(e).x, pointer(e).y);
      if (hit && hit.type === 'sector') { sim.renderer.selection = hit; sim.renderer.enterSector(hit.ref); refresh(); }
    });
    c.addEventListener('wheel', (e) => { e.preventDefault(); const p = pointer(e); sim.renderer.zoom(e.deltaY < 0 ? 1.12 : 0.89, p.x, p.y); }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { sim.renderer.enterGalaxy(); refresh(); }
      if (e.key === ' ') { e.preventDefault(); sim.setSpeed(sim.speedIndex === 0 ? 1 : 0); refresh(); }
    });
  }

  function bindDelegation() {
    el.left.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-focus]'); if (!b) return;
      sim.setFocus(+b.dataset.focus); refresh();
    });
    el.right.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-order]'); if (!b) return;
      const fac = sim.world.factions[sim.focusFaction];
      if (!fac || !fac.alive) return;
      const dir = { type: b.dataset.order };
      if (b.dataset.sector != null) dir.sector = +b.dataset.sector;
      if (b.dataset.station) dir.station = b.dataset.station;
      G.AI.applyPlayerDirective(sim.world, fac, dir);
      refresh();
    });
  }

  // ================= ФРАКЦИИ (слева) =================
  function facStats(world, fac) {
    let sectors = 0, parts = 0;
    for (const s of world.sectors) if (s.owner === fac.id) { sectors++; parts += s.stock.parts; }
    let ships = 0, war = 0, stations = 0;
    for (const sh of world.ships) if (!sh.dead && sh.factionId === fac.id) { ships++; if (sh.type === 'warship') war++; }
    for (const st of world.stations) if (!st.dead && st.factionId === fac.id) stations++;
    return { sectors, parts, ships, war, stations };
  }

  function buildLeft() {
    const world = sim.world;
    let html = '<div class="panel-h">Фракции</div>';
    for (const fac of world.factions) {
      html += `<div class="fac" data-fid="${fac.id}">
        <div class="fac-top"><span class="sw" style="background:${fac.color}"></span>
          <b>${fac.name}</b> <span class="x" data-badge></span>
          <span class="grow"></span>
          <button class="btn xs" data-focus="${fac.id}"></button></div>
        <div class="fac-stats">
          <span title="секторы">🪐 <span data-k="sec"></span></span>
          <span title="станции">🏭 <span data-k="st"></span></span>
          <span title="корабли">🚀 <span data-k="ships"></span></span>
          <span title="боевые">⚔ <span data-k="war"></span></span>
          <span title="блоки">🧱 <span data-k="parts"></span></span>
        </div></div>`;
    }
    html += `<div class="hint">ЛКМ — выбрать · 2×ЛКМ по сектору — войти · колесо — зум · перетаскивание — панорама · пробел — пауза</div>`;
    el.left.innerHTML = html;
    facEls = [];
    for (const fac of world.factions) {
      const row = el.left.querySelector(`.fac[data-fid="${fac.id}"]`);
      facEls[fac.id] = {
        row, badge: row.querySelector('[data-badge]'), focusBtn: row.querySelector('[data-focus]'),
        sec: row.querySelector('[data-k="sec"]'), st: row.querySelector('[data-k="st"]'),
        ships: row.querySelector('[data-k="ships"]'), war: row.querySelector('[data-k="war"]'), parts: row.querySelector('[data-k="parts"]'),
      };
    }
  }

  function updateLeft() {
    const world = sim.world;
    for (const fac of world.factions) {
      const r = facEls[fac.id]; if (!r) continue;
      const s = facStats(world, fac);
      setTextEl(r.sec, s.sectors); setTextEl(r.st, s.stations); setTextEl(r.ships, s.ships);
      setTextEl(r.war, s.war); setTextEl(r.parts, util.fmt(s.parts));
      r.row.classList.toggle('dead', !fac.alive);
      r.row.classList.toggle('focus', sim.focusFaction === fac.id);
      setTextEl(r.badge, fac.alive ? '' : '✖');
      setTextEl(r.focusBtn, sim.focusFaction === fac.id ? '★ командуете' : '▶ командовать');
    }
  }

  // ================= ИНСПЕКТОР (справа) =================
  function selKeyOf(sel) {
    if (!sel) return 'none';
    if (sel.type === 'asteroid') return 'asteroid:' + sel.ref.sector + ':' + sel.ref.ast;
    return sel.type + ':' + sel.ref;
  }

  function buildInspector(sel) {
    if (!sel) return { html: '<div class="panel-h">Инспектор</div><div class="muted">Ничего не выбрано. Кликните сектор или объект.</div>', update: null };
    if (sel.type === 'sector') return inspSector(sel.ref);
    if (sel.type === 'ship') return inspShip(sel.ref);
    if (sel.type === 'station') return inspStation(sel.ref);
    if (sel.type === 'asteroid') return inspAsteroid(sel.ref);
    return { html: '', update: null };
  }

  function inspSector(id) {
    const world = sim.world, sec = world.sectors[id];
    const html = '<div class="panel-h">Инспектор</div>' +
      `<div class="title">🪐 Сектор «${sec.name}»</div>` +
      `<div class="row"><span>Владелец</span><b data-f="owner"></b></div>` +
      `<div class="row"><span>Астероиды</span><b data-f="ast"></b></div>` +
      `<div class="row"><span>Запас руды</span><span class="muted" data-f="ore"></span></div>` +
      `<div class="sub">Станции</div><div data-f="stations"></div>` +
      `<div class="sub">Корабли</div><div class="muted" data-f="ships"></div>` +
      `<div class="sub">Склад сектора</div><div class="chips" data-f="stock"></div>` +
      `<div class="orders" data-f="orders"></div>`;
    const update = (root) => {
      setHTML(root, 'owner', sec.owner == null ? '<span class="muted">нейтральный</span>'
        : `<span style="color:${world.factions[sec.owner].color}">${world.factions[sec.owner].name}</span>`);
      let live = 0, fe = 0, cu = 0;
      for (const a of sec.asteroids) { if (a.amount > 0) live++; if (a.type === 'iron') fe += a.amount; else cu += a.amount; }
      setText(root, 'ast', live + ' активн.');
      setText(root, 'ore', 'Fe ' + util.fmt(fe) + ' · Cu ' + util.fmt(cu));
      let st = '';
      for (const sid of sec.stations) { const s = world.stationById(sid); if (!s) continue; st += `<div class="row"><span>${STATION_NAME[s.type]}</span><span class="muted">${s.complete ? Math.round(s.hp) + ' hp' : 'стройка ' + Math.round(100 * s.buildProgress / s.buildCost) + '%'}</span></div>`; }
      setHTML(root, 'stations', st || '<div class="muted">нет</div>');
      const cnt = { miner: 0, freighter: 0, builder: 0, warship: 0, cruiser: 0 };
      for (const sid of sec.ships) { const s = world.shipById(sid); if (s) cnt[s.type]++; }
      setText(root, 'ships', `🛠${cnt.miner} 📦${cnt.freighter} 🏗${cnt.builder} ⚔${cnt.warship} ❖${cnt.cruiser}`);
      let stock = '';
      for (const r of G.RES) { const v = sec.stock[r]; if (v < 1) continue; stock += `<span class="chip" style="border-color:${RESMETA[r].color}">${RESMETA[r].short}: ${util.fmt(v)}</span>`; }
      setHTML(root, 'stock', stock || '<span class="muted">пусто</span>');
      let orders = '';
      const fac = sim.focusFaction != null ? world.factions[sim.focusFaction] : null;
      if (fac && fac.alive) {
        const hasType = (type) => sec.stations.some(id => { const s = world.stationById(id); return s && !s.dead && s.factionId === fac.id && s.type === type; });
        if (sec.owner == null && live > 0) orders += `<button class="btn order" data-order="expand" data-sector="${sec.id}">🏗 Осваивать «${sec.name}»</button>`;
        if (sec.owner != null && sec.owner !== fac.id) orders += `<button class="btn order danger" data-order="attack" data-sector="${sec.id}">⚔ Атаковать «${sec.name}»</button>`;
        if (sec.owner === fac.id) {
          orders += `<button class="btn order" data-order="defend" data-sector="${sec.id}">🛡 Оборонять</button>`;
          if (!hasType('shipyard')) orders += `<button class="btn order" data-order="buildStation" data-station="shipyard" data-sector="${sec.id}">🏭 Построить верфь</button>`;
          if (!hasType('defense')) orders += `<button class="btn order" data-order="buildStation" data-station="defense" data-sector="${sec.id}">🛡 Оборон. платформа</button>`;
          if (!hasType('gate')) orders += `<button class="btn order" data-order="buildStation" data-station="gate" data-sector="${sec.id}">🌀 Построить врата</button>`;
          if (sec.asteroids.some(a => a.amount > 0 && a.type === 'silicon') && !hasType('advfab')) orders += `<button class="btn order" data-order="buildStation" data-station="advfab" data-sector="${sec.id}">🔬 Продв. фабрика (T2)</button>`;
        }
        orders += `<div class="osep"></div>`;
        orders += `<button class="btn order" data-order="orderWarship">⚔ Заказать боевые (+2)</button>`;
        if (world.stations.some(s => !s.dead && s.complete && s.factionId === fac.id && s.type === 'advfab')) orders += `<button class="btn order" data-order="orderCruiser">❖ Заказать крейсер T2 (+1)</button>`;
        if (fac.order) {
          const t = world.sectors[fac.order.sector];
          orders += `<div class="active-order">▶ Приказ: ${fac.order.type === 'attack' ? 'атака' : 'оборона'} «${t ? t.name : '?'}»</div>`;
          orders += `<button class="btn order danger" data-order="cancel">✖ Отменить приказ</button>`;
        }
      } else {
        orders = '<div class="hint">Выберите фракцию «командовать» слева, чтобы отдавать приказы.</div>';
      }
      setHTML(root, 'orders', orders);
    };
    return { html, update };
  }

  function inspShip(id) {
    const world = sim.world, sh0 = world.shipById(id);
    const col = sh0 ? world.factions[sh0.factionId].color : '#fff';
    const facName = sh0 ? world.factions[sh0.factionId].name : '';
    const html = '<div class="panel-h">Инспектор</div>' +
      `<div class="title" style="color:${col}">🚀 ${sh0 ? TYPE_NAME[sh0.type] : ''}</div>` +
      `<div class="row"><span>Фракция</span><b>${facName}</b></div>` +
      `<div class="row"><span>Локация</span><b data-f="loc"></b></div>` +
      `<div class="row"><span>Приказ</span><b data-f="order"></b></div>` +
      `<div class="row"><span>Прочность</span>${barHTML('hp', 1, '#5ad17a')}</div>` +
      `<div class="row"><span>Топливо</span>${barHTML('fuel', 1, '#f2d65c')}</div>` +
      `<div class="sub">Груз</div><div class="chips" data-f="cargo"></div>`;
    const update = (root) => {
      const sh = world.shipById(id);
      if (!sh) { setText(root, 'loc', '—'); setText(root, 'order', 'уничтожен'); setBar(root, 'hp', 0); setBar(root, 'fuel', 0); setHTML(root, 'cargo', '<span class="muted">—</span>'); return; }
      const loc = sh.sectorId != null ? world.sectors[sh.sectorId].name
        : (sh.transit ? 'перелёт ' + world.sectors[sh.transit.a].name + '→' + world.sectors[sh.transit.b].name : '—');
      let ord = ORDER_NAME[sh.order.kind] || sh.order.kind;
      if (sh.order.sector != null) ord += ' → ' + world.sectors[sh.order.sector].name;
      if (sh.order.dest != null) ord += ' → ' + world.sectors[sh.order.dest].name;
      setText(root, 'loc', loc); setText(root, 'order', ord);
      setBar(root, 'hp', sh.hp / sh.maxHp); setBar(root, 'fuel', sh.fuel / sh.fuelMax);
      let cargo = '';
      for (const r in sh.cargo) if (sh.cargo[r] > 0.5) cargo += `<span class="chip">${RESMETA[r].short}: ${util.fmt(sh.cargo[r])}</span>`;
      setHTML(root, 'cargo', cargo || '<span class="muted">пусто</span>');
    };
    return { html, update };
  }

  function inspStation(id) {
    const world = sim.world, st0 = world.stationById(id);
    const col = st0 ? world.factions[st0.factionId].color : '#fff';
    const info = st0 ? stationInfo(world.config)[st0.type] : null;
    const hasProd = info && info.lines && info.lines.length;
    let html = '<div class="panel-h">Инспектор</div>' +
      `<div class="title" style="color:${col}">🏭 ${st0 ? STATION_NAME[st0.type] : ''}</div>` +
      `<div class="row"><span>Фракция</span><b>${st0 ? world.factions[st0.factionId].name : ''}</b></div>` +
      `<div class="row"><span>Сектор</span><b>${st0 ? world.sectors[st0.sectorId].name : ''}</b></div>` +
      `<div class="row"><span>Статус</span><b data-f="status"></b></div>` +
      `<div class="row"><span>Прочность</span>${barHTML('hp', 1, '#4aa3ff')}</div>`;
    if (info) {
      html += `<div class="sub">Назначение</div><div class="desc">${info.desc}</div>`;
      if (hasProd) {
        html += `<div class="sub">Что производит</div>`;
        for (const ln of info.lines) html += `<div class="recipe">${ln}</div>`;
        html += `<div class="row"><span>Сейчас</span><b data-f="prod"></b></div>`;
        html += `<div class="chips" data-f="flow"></div>`;
      }
      if (info.weapon) html += `<div class="sub">Вооружение</div><div class="row"><span>Урон · дальность</span><b>${info.weapon.dmg}/тик · ${info.weapon.range}</b></div>`;
    }
    const update = (root) => {
      const st = world.stationById(id);
      if (!st) {
        setText(root, 'status', 'уничтожена'); setBar(root, 'hp', 0);
        if (hasProd) { setHTML(root, 'prod', '<span class="muted">—</span>'); setHTML(root, 'flow', ''); }
        return;
      }
      setText(root, 'status', st.complete ? 'работает' : 'строится ' + Math.round(100 * st.buildProgress / st.buildCost) + '%');
      setBar(root, 'hp', st.hp / st.maxHp);
      if (hasProd) {
        const s = world.sectors[st.sectorId].stock;
        const act = !st.complete ? null : (info.active ? info.active(s) : true);
        setHTML(root, 'prod', act === null ? '<span class="muted">⏳ стройка…</span>'
          : act ? '<span style="color:#5ad17a">⚙ работает</span>'
                : '<span style="color:#e0a14a">⏸ ждёт сырьё</span>');
        let flow = '';
        for (const r of [...info.inputs, ...info.outputs]) {
          const v = s[r] || 0;
          flow += `<span class="chip" style="border-color:${RESMETA[r].color}">${RESMETA[r].short}: ${util.fmt(v)}</span>`;
        }
        setHTML(root, 'flow', flow);
      }
    };
    return { html, update };
  }

  function inspAsteroid(ref) {
    const world = sim.world, sec = world.sectors[ref.sector];
    const a0 = sec && sec.asteroids.find(x => x.id === ref.ast);
    const meta = a0 ? (a0.type === 'iron' ? RESMETA.ironOre : RESMETA.copperOre) : RESMETA.ironOre;
    const head = a0 ? (a0.type === 'iron' ? 'Железо (T0)' : 'Медь (T0)') : '';
    const html = '<div class="panel-h">Инспектор</div>' +
      `<div class="title" style="color:${meta.color}">🪨 Астероид — ${head}</div>` +
      `<div class="row"><span>Сектор</span><b>${sec ? sec.name : '—'}</b></div>` +
      `<div class="row"><span>Запас</span><b data-f="amt"></b></div>` +
      `<div class="row"><span>Остаток</span>${barHTML('bar', 1, meta.color)}</div>` +
      `<div class="row"><span>Добывают</span><b data-f="miners"></b></div>` +
      `<div data-f="note"></div>`;
    const update = (root) => {
      const a = sec && sec.asteroids.find(x => x.id === ref.ast);
      if (!a) { setText(root, 'amt', '—'); setBar(root, 'bar', 0); setText(root, 'miners', '0'); setHTML(root, 'note', '<div class="muted">Узел недоступен.</div>'); return; }
      let miners = 0;
      for (const id of sec.ships) { const sh = world.shipById(id); if (sh && sh.type === 'miner' && sh.astId === a.id) miners++; }
      setText(root, 'amt', util.fmt(a.amount) + ' / ' + util.fmt(a.max));
      setBar(root, 'bar', a.amount / a.max);
      setText(root, 'miners', miners + ' шахт.');
      setHTML(root, 'note', a.amount <= 0 ? '<div class="muted">Полностью выработан.</div>' : '');
    };
    return { html, update };
  }

  function updateInspector() {
    const sel = sim.renderer.selection;
    const key = selKeyOf(sel);
    if (key !== curSelKey) {
      const built = buildInspector(sel);
      el.inspector.innerHTML = built.html;
      inspUpdate = built.update;
      curSelKey = key;
    }
    if (inspUpdate) inspUpdate(el.inspector);
  }

  // ================= ЛОГ =================
  function updateLog() {
    const world = sim.world;
    const items = world.log.slice(-12);
    const sig = world.log.length + '|' + (items.length ? items[items.length - 1].msg : '');
    if (sig === lastLogSig) return;
    lastLogSig = sig;
    let html = '<div class="panel-h">События</div>';
    for (let i = items.length - 1; i >= 0; i--) {
      const e = items[i];
      const col = e.factionId == null ? '#9aa3ad' : world.factions[e.factionId].color;
      html += `<div class="logline"><span class="dot" style="background:${col}"></span><span>${e.msg}</span></div>`;
    }
    el.log.innerHTML = html;
  }

  // ================= БАННЕР ПОБЕДЫ =================
  function updateBanner() {
    const world = sim.world;
    if (world.gameOver && world.winner) {
      if (el.banner.style.display !== 'flex') {
        el.banner.style.display = 'flex';
        el.banner.innerHTML = `<div class="winbox"><div class="wt" style="color:${world.winner.color}">🏆 ${world.winner.name}</div><div>последняя выжившая фракция — победа за ${world.tick} тиков</div><button class="btn" id="closeBanner">Смотреть карту</button></div>`;
        el.banner.querySelector('#closeBanner').addEventListener('click', () => { el.banner.style.display = 'none'; });
      }
    } else if (!world.gameOver) {
      el.banner.style.display = 'none';
    }
  }

  // ================= ГЛАВНЫЙ REFRESH =================
  function refresh() {
    if (!sim) return;
    if (sim.world !== lastWorld) { // новая игра -> пересобрать каркасы
      lastWorld = sim.world;
      buildLeft();
      curSelKey = '__reset__';
      lastLogSig = '';
    }
    updateTopbar();
    updateLeft();
    updateInspector();
    updateLog();
    updateBanner();
  }

  G.UI = { init, refresh };
})(window.G);
