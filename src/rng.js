// rng.js — детерминированный seedable RNG (mulberry32) для воспроизводимых прогонов.
window.G = window.G || {};
(function (G) {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Обёртка с удобными методами поверх потока случайных чисел.
  function makeRNG(seed) {
    const next = mulberry32(seed);
    const api = {
      next,
      // [min, max)
      range(min, max) { return min + next() * (max - min); },
      // целое [min, max]
      int(min, max) { return Math.floor(min + next() * (max - min + 1)); },
      pick(arr) { return arr[Math.floor(next() * arr.length)]; },
      chance(p) { return next() < p; },
      // случайная точка в круге радиуса r вокруг (0,0)
      inCircle(r) {
        const ang = next() * Math.PI * 2;
        const rad = Math.sqrt(next()) * r;
        return { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad };
      },
    };
    return api;
  }

  G.makeRNG = makeRNG;
})(window.G);
