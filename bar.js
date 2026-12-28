// 音程バーの表示。お手本のバーに、合っている声が金色に埋まっていく。めくり式（実機ふう）と流れる式
(function (g) {
  'use strict';
  const C = g.Core, FPS = C.FPS, TAU = Math.PI * 2;
  const COL = { guide: '#6f8fd0', body: '#2b3d6b', hit1: '#ffe27a', hit2: '#ffab2e', off: '#ff6f61', dim: '#51608a' };
  const WAZA = { scoop: ['しゃくり', '#7fe0ff'], kobushi: ['こぶし', '#ffb3e6'], fall: ['フォール', '#b9a6ff'], vib: ['ビブラート', '#8dffb0'], long: ['ロングトーン', '#ffe27a'] };
  const still = () => g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 光の粒の元絵を先に作っておく（毎回ぼかすとスマホで重い）
  const spr = {}; function sprite(c) {
    if (spr[c]) return spr[c]; const s = document.createElement('canvas'); s.width = s.height = 32; const x = s.getContext('2d'), q = x.createRadialGradient(16, 16, 0, 16, 16, 16);
    q.addColorStop(0, '#ffffffdd'); q.addColorStop(0.18, c); q.addColorStop(0.5, c + '55'); q.addColorStop(1, c + '00'); x.fillStyle = q; x.fillRect(0, 0, 32, 32); return spr[c] = s;
  }
  const rr = (x, a, b, w, h, r) => { x.beginPath(); if (x.roundRect) x.roundRect(a, b, w, h, Math.min(r, w / 2, h / 2)); else x.rect(a, b, w, h); };

  class PitchBar {
    constructor(cv) { this.cv = cv; this.reset([], [], 0); }
    // bars=まとめたバー、raw=元の細かい音（それに合っていても正解）、key=キーの差
    reset(bars, raw, key) {
      Object.assign(this, { bars, key, pages: C.pages(bars), sung: [], lag: 0.1, parts: [], words: [], done: [], combo: 0, best: 0, hits: 0, cells: 0, pg: -1, flipAt: 0, dt: 0, last: 0, cam: null, phr: null, sweep: [] });
      this.at = []; this.alt = []; bars.forEach((n, k) => { for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) this.at[i] = k; });
      for (const n of raw) for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) this.alt[i] = n[2]; this.ph = C.phrases(bars); this.phI = 0;
    }
    // お手本の時刻 i（1/20秒）の声：{ hit, d } 。hit 2=ぴったり 1=合っている 0=外れ、声なしは null
    cell(i) {
      const v = this.sung[i + Math.round(this.lag * FPS)]; if (v === undefined || isNaN(v)) return null; const k = this.at[i]; if (k === undefined) return { hit: -1, v };
      const d = C.fold(v - this.bars[k][2] - this.key), a = this.alt[i] === undefined ? 9 : Math.abs(C.fold(v - this.alt[i] - this.key)), m = Math.min(Math.abs(d), a); return { hit: m <= 0.28 ? 2 : m <= 0.65 ? 1 : 0, d, k };
    }
    // 短い切れ目（子音など0.2秒まで）と外れ（0.1秒まで）は、両側が合っていれば丸ごと埋める
    calm(i) {
      const c = this.cell(i); if (c && c.hit > 0) return c; const k = this.at[i]; if (k === undefined) return c; let off = c ? 1 : 0, n = 1;
      for (const s of [-1, 1]) { let j = 1, q; for (; j < 5; j++) { q = this.at[i + s * j] === k ? this.cell(i + s * j) : undefined; if (q === undefined || (q && q.hit > 0)) break; n++; if (q) off++; } if (!q || !(q.hit > 0)) return c; }
      return n <= 4 && off <= 2 ? { hit: 1, d: 0, k } : c;
    }
    ratio(k) { const n = this.bars[k]; let t = 0, h = 0, p = 0; for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) { t++; const c = this.calm(i); if (c && c.hit > 0) h++; if (c && c.hit === 2) p++; } return { r: t ? h / t : 0, p: t ? p / t : 0, t, h }; }
    waza(type, t, bar) { this.words.push({ s: WAZA[type][0], c: WAZA[type][1], t, bar, b: performance.now() }); this.burst(t, bar, 14, WAZA[type][1]); }
    burst(t, k, n, c, w) { if (!this.fx || !this.view) return; const { X, Y } = this.view, a = X(t), y = Y(this.bars[k][2]); for (let i = 0; i < n && this.parts.length < 240; i++) { const q = Math.random() * TAU, v = 40 + Math.random() * 130; this.parts.push({ x: a - Math.random() * (w || 0), y, vx: Math.cos(q) * v * 0.7, vy: Math.sin(q) * v - 40, l: 1, d: 0.9 + Math.random() * 0.9, s: 5 + Math.random() * 9, c }); } }

    // 過ぎたバーを数え、連続・光を起こす
    judge(t) {
      for (let k = this.done.length; k < this.bars.length; k++) {
        const n = this.bars[k], e = n[0] + n[1]; if (t - this.lag < e + 0.12) break; const q = this.ratio(k); this.done[k] = q; this.hits += q.h; this.cells += q.t;
        const heard = this.sung.length > n[0] * FPS && this.sung.slice(Math.ceil(n[0] * FPS), Math.ceil(e * FPS)).some(v => v !== undefined); if (!heard) { this.hits -= q.h; this.cells -= q.t; continue; } // 途中から始めたとき
        if (q.r >= 0.6) {
          this.combo++; this.best = Math.max(this.best, this.combo); const top = q.r >= 0.9 && q.p >= 0.6;
          if (q.r >= 0.8) { this.sweep[k] = performance.now(); const w = this.view ? this.view.X(e) - this.view.X(n[0]) : 0; this.burst(e, k, top ? 14 : 7, top ? '#ffd24a' : '#7fc4ff', w); if (top && n[1] > 0.8) this.burst(e, k, 12, '#ff9ad5', w); }
          if (this.combo % 10 === 0) this.words.push({ s: this.combo + ' 連続！', c: '#ffd24a', t: e, bar: k, b: performance.now(), big: 1 });
        } else this.combo = 0;
      }
      for (; this.phI < this.ph.length; this.phI++) { // 句の終わりのひとこと
        const p = this.ph[this.phI]; if (t - this.lag < p.end + 0.15) break; let h = 0, c = 0, seen = 0;
        for (let i = Math.ceil(p.start * FPS); i < p.end * FPS; i++) if (this.at[i] !== undefined) { c++; if (this.sung[i + Math.round(this.lag * FPS)] !== undefined) seen++; const q = this.calm(i); if (q && q.hit > 0) h++; }
        if (seen > c * 0.6 && c > FPS) { const r = h / c; this.phr = { r, s: r >= 0.95 ? 'かんぺき' : r >= 0.85 ? 'すばらしい' : r >= 0.7 ? 'いい調子' : r >= 0.5 ? 'もう少し' : '', b: performance.now() }; }
      }
    }

    draw(t, o) {
      o = o || {}; this.fx = o.fx !== false && !still(); const now = performance.now(), el = Math.min(0.05, (now - this.last) / 1000 || 0); this.last = now;
      // 動画や音の時刻は飛び飛びに届くことがあるので、見た目の時刻はなめらかに進める
      if (Math.abs(t - this.dt) > 0.3) this.dt = t; else this.dt += el * (o.run ? 1 : 0) + (t - this.dt) * 0.12; t = this.dt; if (o.run) this.judge(t);
      const cv = this.cv, w = cv.clientWidth, h = cv.clientHeight, r = Math.min(2, g.devicePixelRatio || 1); if (!w) return;
      if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
      const x = cv.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0); const bg = x.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#0b1226'); bg.addColorStop(1, '#1a2750'); x.fillStyle = bg; x.fillRect(0, 0, w, h);
      if (!this.bars.length) return; const top = 30, next = o.flow ? 0 : 44, H = h - top - next - 8;
      let p = 0; while (p + 1 < this.pages.length && t >= this.pages[p + 1].flip) p++; if (p !== this.pg) { this.pg = p; this.flipAt = now; } const P = this.pages[p];
      let X, lo = P.lo, hi = P.hi, list = P.bars;
      if (o.flow) { const span = Math.max(5, Math.min(9, w / 75)); X = s => w * 0.3 + (s - t) * w / span; list = this.bars.filter(n => X(n[0] + n[1]) > -20 && X(n[0]) < w + 20); const k = 1 - Math.pow(0.02, el); this.cam = this.cam ? [this.cam[0] + (lo - this.cam[0]) * k, this.cam[1] + (hi - this.cam[1]) * k] : [lo, hi]; [lo, hi] = this.cam; }
      else { const m = 12; X = s => m + (s - P.t0) / P.span * (w - 2 * m); }
      const ease = o.flow || !this.fx ? 1 : 1 - Math.pow(1 - Math.min(1, (now - this.flipAt) / 260), 3), dy = (1 - ease) * H * 0.5, Y = m => top + H - (m - lo) / (hi - lo) * H + dy, bh = Math.max(10, Math.min(17, H / (hi - lo) * 0.95)), R = 5; this.view = { X, Y };
      x.globalAlpha = 0.35 + 0.65 * ease;
      for (let m = Math.ceil(lo); m <= hi; m++) { x.fillStyle = [1, 3, 6, 8, 10].includes(((Math.round(m) % 12) + 12) % 12) ? '#ffffff08' : '#ffffff00'; x.fillRect(0, Y(m + 0.5), w, H / (hi - lo)); }
      const lag = this.lag, head = t - lag; // 声の届いている所
      for (const n of list) {
        const k = this.bars.indexOf(n), a = X(n[0]) + 1, b = X(n[0] + n[1]) - 1, y = Y(n[2]) - bh / 2, W = Math.max(9, b - a), live = t >= n[0] && t < n[0] + n[1];
        rr(x, a, y, W, bh, R); x.fillStyle = COL.body; x.fill(); x.lineWidth = 2; x.strokeStyle = live ? '#c9dcff' : COL.guide; x.stroke();
        const i0 = Math.ceil(n[0] * FPS), i1 = Math.min(Math.ceil((n[0] + n[1]) * FPS), Math.floor(head * FPS) + 1); let run = null; const segs = [];
        for (let i = i0; i < i1; i++) { const c = this.calm(i), kd = !c ? '' : c.hit > 0 ? 'h' : 'o' + Math.max(-6, Math.min(6, Math.round(c.d) || Math.sign(c.d))); if (run && run.kd === kd) run.e = i + 1; else { run = { kd, s: i, e: i + 1 }; segs.push(run); } }
        x.save(); rr(x, a, y, W, bh, R); x.clip();
        for (const q of segs) if (q.kd === 'h') { const f = x.createLinearGradient(0, y, 0, y + bh); f.addColorStop(0, '#fff3b8'); f.addColorStop(0.4, COL.hit1); f.addColorStop(1, COL.hit2); x.fillStyle = f; const s0 = Math.max(a, X(q.s / FPS) - (q.s === i0 ? 9 : 0)), s1 = q.e >= (n[0] + n[1]) * FPS ? b : X(Math.min(q.e / FPS, Math.max(head, q.s / FPS))); x.fillRect(s0, y, s1 - s0 + 0.5, bh); }
        const sw = this.sweep[k] ? (now - this.sweep[k]) / 450 : 2; if (sw < 1 && this.fx) { const sx = a + W * sw, z = x.createLinearGradient(sx - 30, 0, sx + 30, 0); z.addColorStop(0, '#ffffff00'); z.addColorStop(0.5, '#ffffffee'); z.addColorStop(1, '#ffffff00'); x.fillStyle = z; x.fillRect(a, y, W, bh); }
        x.restore();
        // 外れた声は、段にそろえた赤い棒で、どちらへどれだけ外れたかを見せる（0.15秒より短いものは出さない）
        for (const q of segs) if (q.kd[0] === 'o' && q.e - q.s >= 3) { const yy = Math.max(top + 4, Math.min(top + H - 4, Y(n[2] + +q.kd.slice(1)))); rr(x, X(q.s / FPS), yy - bh * 0.3, Math.max(4, X(q.e / FPS) - X(q.s / FPS)), bh * 0.6, bh * 0.3); x.fillStyle = COL.off; x.fill(); }
      }
      x.globalAlpha = 1;
      // 位置の線と、声の玉
      const px = Math.max(6, Math.min(w - 6, X(t))), lead = x.createLinearGradient(px - 60, 0, px, 0); lead.addColorStop(0, '#ffffff00'); lead.addColorStop(1, '#ffffff18'); x.fillStyle = lead; x.fillRect(px - 60, top, 60, H); x.fillStyle = '#ffffffcc'; x.fillRect(px - 1, top, 2, H);
      if (o.run) {
        const c = this.calm(Math.floor(head * FPS)) || this.calm(Math.floor(head * FPS) - 1), near = list.reduce((a, n) => { const d = head < n[0] ? n[0] - head : head > n[0] + n[1] ? head - n[0] - n[1] : 0; return !a || d < a.d ? { d, n } : a; }, null);
        if (c && near) {
          const good = c.hit > 0, base = near.n[2], yy = Math.max(top + 6, Math.min(top + H - 6, Y(good ? base : base + (c.hit === 0 ? c.d : C.fold(c.v - base - this.key))))); this.orb = this.orb === undefined ? yy : this.orb + (yy - this.orb) * Math.min(1, el * 18); const col = good ? '#ffd24a' : c.hit === 0 ? '#ff6f61' : '#9fb0d8', s = good ? 44 : 28;
          x.globalCompositeOperation = 'lighter'; x.drawImage(sprite(col), px - s / 2, this.orb - s / 2, s, s); if (good && c.hit === 2) x.drawImage(sprite('#fff1b0'), px - s * 0.4, this.orb - s * 0.4, s * 0.8, s * 0.8); x.globalCompositeOperation = 'source-over';
          if (good && this.fx && this.parts.length < 200 && Math.random() < el * (c.hit === 2 ? 55 : 25)) this.parts.push({ x: px, y: this.orb, vx: -30 - Math.random() * 90, vy: (Math.random() - 0.5) * 110, l: 1, d: 1.6, s: 4 + Math.random() * 7, c: c.hit === 2 ? '#ffd24a' : '#7fc4ff' });
        } else this.orb = undefined;
        const wait = P.start - t; if (wait > 1.2 && wait < 30) { x.fillStyle = '#dfe8ff'; x.font = '700 22px sans-serif'; x.textAlign = 'left'; x.fillText(wait > 3 ? 'まもなく歌います' : String(Math.ceil(wait)), px + 12, top + 26); }
      }
      // つぎの1画面を、下に小さく
      const Nx = this.pages[p + 1]; if (!o.flow && Nx) { x.fillStyle = '#ffffff0a'; x.fillRect(0, h - next, w, next); x.fillStyle = '#9fb0d8'; x.font = '12px sans-serif'; x.textAlign = 'left'; x.fillText('つぎ', 8, h - next + 15); const f = s => 44 + (s - Nx.t0) / Nx.span * (w - 56); for (const n of Nx.bars) { rr(x, f(n[0]), h - 6 - (n[2] - Nx.lo) / (Nx.hi - Nx.lo) * (next - 12) - 2, Math.max(3, f(n[0] + n[1]) - f(n[0]) - 1), 4, 2); x.fillStyle = COL.dim; x.fill(); } }
      // 光の粒
      if (this.parts.length) { x.globalCompositeOperation = 'lighter'; this.parts = this.parts.filter(q => (q.l -= el * q.d) > 0); for (const q of this.parts) { q.x += q.vx * el; q.y += q.vy * el; q.vy += 120 * el; x.globalAlpha = q.l; x.drawImage(sprite(q.c), q.x - q.s, q.y - q.s, q.s * 2, q.s * 2); } x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; }
      // 技術の名前：バーの上に浮かぶ
      this.words = this.words.filter(q => now - q.b < 1500); this.words.forEach((q, i) => { const u = (now - q.b) / 1500, n = this.bars[q.bar], here = list.includes(n), tx = Math.max(56, Math.min(w - 56, here ? X(q.t) : px)), ty = Math.max(top + 16, (here ? Y(n[2]) : top + 70) - bh - 6 - u * 22 - this.words.slice(0, i).filter(z => z.bar === q.bar).length * 20); x.globalAlpha = Math.min(1, (1 - u) * 3); x.font = `700 ${q.big ? 22 : 16}px "BIZ UDPGothic","Noto Sans JP",sans-serif`; x.textAlign = 'center'; x.lineWidth = 4; x.lineJoin = 'round'; x.strokeStyle = '#0b1226'; x.strokeText(q.s, tx, ty); x.fillStyle = q.c; x.fillText(q.s, tx, ty); x.globalAlpha = 1; });
      // 上の帯：音程の正確さ・ひとこと・連続
      x.font = '700 15px "BIZ UDPGothic","Noto Sans JP",sans-serif'; x.fillStyle = '#dfe8ff'; x.textAlign = 'left'; if (this.cells) x.fillText('音程 ' + (100 * this.hits / this.cells).toFixed(0) + '%', 10, 21);
      if (this.combo > 2) { x.textAlign = 'right'; x.fillStyle = '#ffd24a'; x.fillText(this.combo + ' 連続', w - 10, 21); }
      if (this.phr && this.phr.s && now - this.phr.b < 2200) { x.textAlign = 'center'; x.fillStyle = this.phr.r >= 0.85 ? '#ffd24a' : '#dfe8ff'; x.font = '700 18px "BIZ UDPGothic","Noto Sans JP",sans-serif'; x.fillText(this.phr.s, w / 2, 22); }
    }
  }
  g.PitchBar = PitchBar; g.WAZA = WAZA;
})(window);
