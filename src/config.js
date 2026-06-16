// config.js — все настраиваемые параметры симуляции в одном месте.
// Глобальный namespace G, чтобы работало без сборки прямо из file://.
window.G = window.G || {};
(function (G) {
  'use strict';

  // Список всех ресурсов, которыми оперирует экономика.
  const RES = ['ironOre', 'copperOre', 'siliconOre', 'iron', 'copper', 'silicon', 'parts', 'modules', 'fuel'];

  // Метаданные ресурсов: имя для UI, цвет, тир.
  const RESMETA = {
    ironOre:    { name: 'Желез. руда',  short: 'Fe-руда', color: '#b5651d', tier: 0 },
    copperOre:  { name: 'Медная руда',  short: 'Cu-руда', color: '#c8803a', tier: 0 },
    siliconOre: { name: 'Кремн. руда',  short: 'Si-руда', color: '#7d8ca8', tier: 1 },
    iron:       { name: 'Железо',       short: 'Fe',      color: '#9aa3ad', tier: 0 },
    copper:     { name: 'Медь',         short: 'Cu',      color: '#d98e4a', tier: 0 },
    silicon:    { name: 'Кремний',      short: 'Si',      color: '#aab4c8', tier: 1 },
    parts:      { name: 'Констр. блоки', short: 'Блоки',  color: '#6fd1c4', tier: 1 },
    modules:    { name: 'Модули T2',    short: 'Модули',  color: '#b98cff', tier: 2 },
    fuel:       { name: 'Топливо',      short: 'Топл.',   color: '#f2d65c', tier: 0 },
  };

  const CONFIG = {
    seed: 1337,

    // --- Карта ---
    factionCount: 3,        // 3..4 фракции
    sectorsPerFaction: 5,   // базовое "5 * n"
    freeCoeff: 1.7,         // k — коэффициент свободных систем под экспансию
    galaxyW: 2600,
    galaxyH: 1700,
    margin: 160,            // отступ от краёв карты при расстановке секторов
    minSectorDist: 270,     // минимальная дистанция между узлами секторов
    linkMaxDist: 560,       // соединять сектора, если ближе этой дистанции
    sectorRadius: 1000,     // половина размера локального пространства сектора

    // --- Астероиды ---
    astMinPerSector: 3,
    astMaxPerSector: 7,
    astAmountMin: 4000,
    astAmountMax: 13000,
    astRegen: 0,            // восстановление узла/тик (0 = выработка необратима)
    copperChance: 0.42,     // вероятность, что узел — медь (иначе железо)
    siliconSectorChance: 0.4,  // доля секторов с кремнием (T1-руда под T2)
    siliconNodeChance: 0.45,   // доля кремниевых узлов в таких секторах

    // --- Экономика (за тик) ---
    mineRate: 8,
    refineRate: 5,          // на каждый тип руды
    fabIron: 2,             // расход железа на 1 блок
    fabCopper: 1,           // расход меди на 1 блок
    fabParts: 2.0,          // выпуск блоков за тик
    modRate: 1.1,           // выпуск модулей T2 за тик (продвинутая фабрика)
    modParts: 2,            // расход блоков на 1 модуль
    modSilicon: 2,          // расход кремния на 1 модуль
    solarRate: 4,
    hqRefine: 3,
    hqFab: 1.2,
    hqSolar: 2.5,
    hqPartsTrickle: 0.4,    // базовый выпуск блоков штабом (анти-дедлок при выработке руды)
    repairRate: 3,          // ремонт hp/тик у дружественной станции

    // --- Корабли ---
    minerCargo: 130, minerSpeed: 95, minerHp: 60,
    freighterCargo: 320, freighterSpeed: 75, freighterHp: 90,
    builderCargo: 260, builderSpeed: 62, builderHp: 120,
    warshipSpeed: 115, warshipHp: 230, warshipDmg: 15, warshipRange: 190,
    cruiserSpeed: 92, cruiserHp: 520, cruiserDmg: 27, cruiserRange: 240, // T2 тяжёлый боевой
    fuelTank: 160,
    fuelPerDist: 0.055,     // топливо на единицу дистанции прыжка (дальше = дороже)
    maxShipsPerFaction: 46,

    // --- Станции ---
    stationHp: {
      hq: 1600, refinery: 650, fabricator: 650, solar: 420,
      shipyard: 950, defense: 760, gate: 1300, advfab: 720,
    },
    buildCost: {            // в блоках (parts)
      refinery: 220, fabricator: 220, solar: 150,
      shipyard: 420, defense: 280, gate: 820, advfab: 300,
    },
    // стоимость кораблей: parts (накапливается) + modules (списываются разово в начале)
    shipCost: {
      miner: { parts: 60 }, freighter: { parts: 95 }, builder: { parts: 130 },
      warship: { parts: 170 }, cruiser: { parts: 210, modules: 55 },
    },
    buildRate: 15,          // блоков/тик откладывает строитель на стройке
    shipBuildRate: 10,      // блоков/тик на верфи при постройке корабля
    defenseDmg: 11, defenseRange: 250,
    hqDmg: 7, hqRange: 230,
    gateDiscount: 0.35,     // множитель дистанции при прыжке через врата

    // --- ИИ ---
    strategyInterval: 45,   // тиков между прогонами стратега
    startMiners: 4,
    expandFuelBudget: 300,  // максимум стоимости пути для экспансии (ограничение дальности)

    // --- Симуляция ---
    baseTPS: 10,            // тиков/сек при 1x
    speeds: [0, 1, 3, 10, 20],
  };

  G.RES = RES;
  G.RESMETA = RESMETA;
  G.CONFIG = CONFIG;
})(window.G);
