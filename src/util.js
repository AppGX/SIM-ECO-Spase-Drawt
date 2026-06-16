// util.js — мелкие математические и вспомогательные функции.
window.G = window.G || {};
(function (G) {
  'use strict';

  const util = {
    dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); },
    dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; },
    clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; },
    lerp(a, b, t) { return a + (b - a) * t; },
    angle(ax, ay, bx, by) { return Math.atan2(by - ay, bx - ax); },

    // Двигает точку (obj.x,obj.y) к (tx,ty) со скоростью speed.
    // Возвращает true, если цель достигнута на этом шаге.
    moveToward(obj, tx, ty, speed) {
      const dx = tx - obj.x, dy = ty - obj.y;
      const d = Math.hypot(dx, dy);
      if (d <= speed || d < 0.0001) { obj.x = tx; obj.y = ty; return true; }
      obj.x += (dx / d) * speed;
      obj.y += (dy / d) * speed;
      return false;
    },

    // Сумма значений объекта-инвентаря.
    invTotal(inv) {
      let s = 0;
      for (const k in inv) s += inv[k];
      return s;
    },

    // Пустой инвентарь по всем ресурсам.
    emptyStock(RES) {
      const o = {};
      for (const r of RES) o[r] = 0;
      return o;
    },

    fmt(n) {
      n = Math.round(n);
      if (Math.abs(n) >= 10000) return (n / 1000).toFixed(1) + 'k';
      return String(n);
    },

    // Выбор по весам: items = [{w, ...}], возвращает элемент.
    weightedPick(rng, items, weightFn) {
      let total = 0;
      for (const it of items) total += Math.max(0, weightFn(it));
      if (total <= 0) return rng.pick(items);
      let r = rng.next() * total;
      for (const it of items) {
        r -= Math.max(0, weightFn(it));
        if (r <= 0) return it;
      }
      return items[items.length - 1];
    },
  };

  G.util = util;
})(window.G);
