// main.js — точка входа: создание мира, рендера, UI и главный цикл.
window.G = window.G || {};
(function (G) {
  'use strict';
  const cfg = G.CONFIG;
  const canvas = document.getElementById('canvas');

  const sim = {
    world: null,
    renderer: null,
    speedIndex: 1,
    focusFaction: null,
    accum: 0,

    setSpeed(i) { this.speedIndex = i; },
    setFocus(id) { this.focusFaction = (this.focusFaction === id) ? null : id; },

    restart(opts) {
      opts = opts || {};
      if (opts.factions) cfg.factionCount = opts.factions;
      if (opts.coeff != null) cfg.freeCoeff = opts.coeff;
      cfg.seed = (Math.random() * 1e9) | 0;
      this.world = new G.World(cfg);
      this.renderer.attach(this.world);
      this.renderer.enterGalaxy();
      this.renderer.selection = null;
      this.focusFaction = null;
      this.accum = 0;
      G.UI.refresh();
    },
  };

  sim.renderer = new G.Renderer(canvas);
  sim.world = new G.World(cfg);
  sim.renderer.attach(sim.world);
  G.UI.init(sim);

  window.addEventListener('resize', () => {
    sim.renderer.resize();
    if (sim.renderer.view.mode === 'galaxy') sim.renderer.fitGalaxy(); else sim.renderer.fitSector();
  });

  let last = performance.now();
  let uiAccum = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const speed = cfg.speeds[sim.speedIndex] || 0;
    if (speed > 0 && !sim.world.gameOver) {
      sim.accum += dt * cfg.baseTPS * speed;
      let steps = Math.floor(sim.accum);
      if (steps > 25) { steps = 25; sim.accum = 0; } // отстали (фон/лаг) — пропускаем лишнее, без спирали
      else sim.accum -= steps;
      for (let i = 0; i < steps; i++) { sim.world.step(); if (sim.world.gameOver) break; }
    }
    // дробная часть аккумулятора — фактор интерполяции для плавного движения
    sim.renderer.render(sim.world.gameOver ? 1 : sim.accum, dt);
    uiAccum += dt;
    if (uiAccum > 0.25) { uiAccum = 0; G.UI.refresh(); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})(window.G);
