// Headless-прогон симуляции для проверки логики без браузера.
const fs = require('fs');
const path = require('path');
const win = {};
function load(n) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', n + '.js'), 'utf8');
  new Function('window', code)(win);
}
['config', 'rng', 'util', 'galaxy', 'world', 'ai'].forEach(load);
const G = win.G;

function stats(w) {
  return w.factions.map(f => {
    let sec = 0, ships = 0, war = 0, st = 0, parts = 0;
    for (const s of w.sectors) if (s.owner === f.id) { sec++; parts += s.stock.parts; }
    for (const s of w.ships) if (!s.dead && s.factionId === f.id) { ships++; if (s.type === 'warship') war++; }
    for (const s of w.stations) if (!s.dead && s.factionId === f.id) st++;
    return { name: f.name, alive: f.alive, sec, st, ships, war, parts: Math.round(parts) };
  });
}

let seeds = [1337, 42, 7, 2024, 999];
for (const seed of seeds) {
  G.CONFIG.seed = seed;
  G.CONFIG.factionCount = 3;
  const w = new G.World(G.CONFIG);
  console.log(`\n=== seed ${seed} | секторов: ${w.sectors.length} | связей: ${w.links.length} ===`);
  const checkpoints = new Set([300, 1500, 4000]);
  let maxTicks = 60000;
  let err = null;
  try {
    for (let i = 0; i < maxTicks && !w.gameOver; i++) {
      w.step();
      if (checkpoints.has(w.tick)) {
        const s = stats(w);
        console.log(`  t=${w.tick}: ` + s.map(x => `${x.name}[сек${x.sec} ст${x.st} кор${x.ships} ⚔${x.war} 🧱${x.parts}]`).join('  '));
      }
    }
  } catch (e) { err = e; }
  if (err) { console.log('  ❌ ИСКЛЮЧЕНИЕ:', err.message, '\n', err.stack.split('\n').slice(1, 4).join('\n')); continue; }
  const fin = stats(w);
  console.log(`  ИТОГ t=${w.tick} over=${w.gameOver} winner=${w.winner ? w.winner.name : '—'}`);
  console.log('  ' + fin.map(x => `${x.name}:${x.alive ? 'жив' : 'мёртв'}(сек${x.sec} ст${x.st} кор${x.ships})`).join('  '));
}
