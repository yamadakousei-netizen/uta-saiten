// 音の計算（画面とは切り離してある。試し\ から単独で確かめられる）
(function (g) {
  'use strict';
  const FPS = 20;                       // 1秒を20こまに分ける
  const BPS = 5;                        // 半音を5つに分けて高さを探す
  const f2m = f => 69 + 12 * Math.log2(f / 440);
  const m2f = m => 440 * Math.pow(2, (m - 69) / 12);
  const median = a => { const b = Array.from(a).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
  // 差をオクターブ違いを無視して -6〜6 にたたむ
  const fold = d => d - 12 * Math.round(d / 12);

  // ---- FFT ----
  const fftCache = {};
  function fftPlan(n) {
    if (fftCache[n]) return fftCache[n];
    const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), rev = new Uint32Array(n), win = new Float32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    for (let i = 0; i < n; i++) {
      let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = r; win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    }
    return fftCache[n] = { cos, sin, rev, win };
  }
  function magnitude(x) {
    const n = x.length, { cos, sin, rev, win } = fftPlan(n);
    const re = new Float32Array(n), im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[rev[i]] = x[i] * win[i];
    for (let s = 2; s <= n; s <<= 1) {
      const h = s >> 1, st = n / s;
      for (let i = 0; i < n; i += s) for (let j = 0, k = 0; j < h; j++, k += st) {
        const a = i + j, b = a + h;
        const tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    const m = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i]);
    return m;
  }

  // ---- 1人の声の高さ（YIN）。声がなければ NaN ----
  function voicePitch(x, sr, gate) {
    let e = 0; for (let i = 0; i < x.length; i++) e += x[i] * x[i];
    const rms = Math.sqrt(e / x.length);
    if (rms < (gate || 0.006)) return { midi: NaN, rms };
    const n = x.length >> 1, r = sr / 2, y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = (x[2 * i] + x[2 * i + 1]) / 2;
    const maxT = Math.min(Math.floor(r / 75), n >> 1), minT = Math.floor(r / 1100), W = n - maxT;
    const d = new Float32Array(maxT + 1); let sum = 0; d[0] = 1;
    for (let t = 1; t <= maxT; t++) {
      let s = 0; for (let i = 0; i < W; i++) { const q = y[i] - y[i + t]; s += q * q; }
      sum += s; d[t] = sum > 0 ? s * t / sum : 1;
    }
    let T = -1;
    for (let t = Math.max(2, minT); t < maxT; t++) if (d[t] < 0.18) { while (t + 1 < maxT && d[t + 1] < d[t]) t++; T = t; break; }
    if (T < 0) return { midi: NaN, rms };
    const a = d[T - 1], b = d[T], c = d[T + 1], den = a - 2 * b + c;
    return { midi: f2m(r / (T + (den ? 0.5 * (a - c) / den : 0))), rms };
  }

  // ---- 伴奏つきの音源から、歌の旋律らしい高さの候補を出す ----
  // 歌はふつう左右の真ん中に置かれるので、左右で違う成分（side）を引いてから倍音を足し合わせる
  function candidates(mid, side, sr, lo, hi) {
    const n = mid.length, M = magnitude(mid), S = side ? magnitude(side) : null, hz = sr / n;
    if (S) for (let i = 0; i < M.length; i++) M[i] = Math.max(0, M[i] - S[i]);
    const top = Math.min(M.length - 2, Math.floor(5000 / hz)), bot = Math.max(2, Math.floor(75 / hz));
    let mx = 0; for (let i = bot; i <= top; i++) if (M[i] > mx) mx = M[i];
    if (mx / n < 2e-5) return [];
    const nb = Math.round((hi - lo) * BPS) + 1, sal = new Float32Array(nb);
    for (let i = bot; i <= top; i++) {
      const b = M[i]; if (b < mx * 0.012 || b <= M[i - 1] || b < M[i + 1]) continue;
      const la = Math.log(M[i - 1] + 1e-9), lb = Math.log(b), lc = Math.log(M[i + 1] + 1e-9), den = la - 2 * lb + lc;
      const f = (i + (den ? Math.max(-0.5, Math.min(0.5, 0.5 * (la - lc) / den)) : 0)) * hz;
      const amp = Math.pow(b / n, 0.6) * Math.sqrt(f / (f + 250));
      let w = 1;
      for (let h = 1; h <= 10; h++, w *= 0.82) {
        const c = (f2m(f / h) - lo) * BPS;
        if (c < -3) break; if (c > nb + 2) continue;
        for (let k = Math.max(0, Math.ceil(c - 2.5)); k <= Math.min(nb - 1, c + 2.5); k++) {
          const q = Math.cos((k - c) / 2.5 * Math.PI / 2); sal[k] += w * amp * q * q;
        }
      }
    }
    const out = [];
    for (let k = 1; k < nb - 1; k++) if (sal[k] > 0 && sal[k] >= sal[k - 1] && sal[k] > sal[k + 1]) out.push([lo + k / BPS, sal[k]]);
    return out.sort((a, b) => b[1] - a[1]).slice(0, 7);
  }

  const pause = () => new Promise(r => setTimeout(r, 0));
  const cut = (x, c, n) => { const o = new Float32Array(n), s = Math.max(0, c), e = Math.min(x.length, c + n); if (e > s) o.set(x.subarray(s, e), s - c); return o; };

  // ---- AI で分けた歌声だけの音から、お手本の高さの線を作る ----
  // 小さな音（分け残りの伴奏・息）は捨て、前後0.9秒の中央から10.5半音より離れた所はオクターブの読み違いとみて直す（voice-trader の方法）
  async function voiceLine(x, sr) {
    const n = Math.ceil(x.length / sr * FPS), rms = new Float32Array(n), at = i => Math.round(i * sr / FPS) - 2048;
    for (let i = 0; i < n; i++) { const c = at(i); let e = 0; for (let k = Math.max(0, c); k < Math.min(x.length, c + 4096); k++) e += x[k] * x[k]; rms[i] = Math.sqrt(e / 4096); }
    const loud = Float32Array.from(rms).sort()[Math.floor(n * 0.95)] || 0, gate = Math.max(0.004, loud * 0.1), p = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) { if (rms[i] > gate) p[i] = voicePitch(cut(x, at(i), 4096), sr, gate).midi; if (i % 200 === 199) await pause(); }
    const w = Math.round(0.9 * FPS), out = p.slice();
    for (let i = 0; i < n; i++) {
      if (isNaN(p[i])) continue;
      const m = median(p.slice(Math.max(0, i - w), i + w + 1).filter(v => !isNaN(v)));
      while (out[i] - m > 10.5) out[i] -= 12; while (m - out[i] > 10.5) out[i] += 12;
    }
    return out;
  }
  // ---- 混ざった音から旋律を推測する線（歌声が入っていない、ガイドの旋律だけのカラオケ用） ----
  async function mixLine(L, R, sr, lo, hi) {
    const n = Math.ceil(L.length / sr * FPS), fr = [];
    for (let i = 0; i < n; i++) {
      const c = Math.round(i * sr / FPS) - 4096, l = cut(L, c, 8192), r = cut(R, c, 8192), s = new Float32Array(8192);
      for (let k = 0; k < 8192; k++) { const a = l[k], b = r[k]; l[k] = (a + b) / 2; s[k] = (a - b) / 2; }
      fr.push(candidates(l, s, sr, lo, hi)); if (i % 100 === 99) await pause();
    }
    return track(fr);
  }
  // ---- 伴奏でいちばん目立つ音の高さ。1こま1文字（文字の番号＝高さ、空白＝なし）。マイクに回りこんだ伴奏を見分けるのに使う ----
  async function backTone(L, R, sr) {
    const n = Math.ceil(L.length / sr * FPS); let s = '';
    for (let i = 0; i < n; i++) {
      const c = Math.round(i * sr / FPS) - 4096, l = cut(L, c, 8192), r = cut(R, c, 8192); for (let k = 0; k < 8192; k++) l[k] = (l[k] + r[k]) / 2;
      const q = candidates(l, null, sr, 45, 82); s += q.length ? String.fromCharCode(Math.round(q[0][0])) : ' '; if (i % 100 === 99) await pause();
    }
    return s;
  }

  // ---- 候補のつながりから、いちばん自然な1本の旋律を選ぶ（ビタビ） ----
  function track(frames, strict) {
    const tops = []; for (const f of frames) if (f && f.length) tops.push(f[0][1]);
    const out = new Float32Array(frames.length).fill(NaN);
    if (!tops.length) return out;
    tops.sort((a, b) => a - b);
    const ref = tops[Math.floor(tops.length * 0.75)] || 1, theta = strict || 0.55;
    let prev = [{ p: NaN, s: 0 }]; const hist = [];
    for (let i = 0; i < frames.length; i++) {
      const cur = [{ p: NaN, e: theta }];
      for (const c of frames[i] || []) cur.push({ p: c[0], e: Math.min(1.5, c[1] / ref) });
      for (const c of cur) {
        let best = -1e9, from = 0;
        for (let j = 0; j < prev.length; j++) {
          const q = prev[j], pv = !isNaN(q.p), cv = !isNaN(c.p);
          const cost = pv && cv ? Math.min(0.9, 0.07 * Math.max(0, Math.abs(q.p - c.p) - 0.3)) : pv !== cv ? 0.3 : 0;
          if (q.s - cost > best) { best = q.s - cost; from = j; }
        }
        c.s = best + c.e; c.from = from;
      }
      hist.push(cur); prev = cur;
    }
    let k = 0; prev.forEach((c, i) => { if (c.s > prev[k].s) k = i; });
    for (let i = hist.length - 1; i >= 0; i--) { out[i] = hist[i][k].p; k = hist[i][k].from; }
    return out;
  }

  // ---- 高さの線を音符 [始まり秒, 長さ秒, 高さ] にまとめる ----
  function toNotes(line, t0) {
    const p = Array.from(line);
    for (let i = 1; i < p.length - 1; i++) if (isNaN(p[i]) && Math.abs(p[i - 1] - p[i + 1]) < 1) p[i] = (p[i - 1] + p[i + 1]) / 2;
    const q = p.map((v, i) => isNaN(v) ? NaN : median(p.slice(Math.max(0, i - 2), i + 3).filter(x => !isNaN(x))));
    const raw = []; let s = -1, buf = [];
    const close = e => { if (s >= 0 && e - s >= 3) raw.push([s, e, median(buf)]); s = -1; buf = []; };
    for (let i = 0; i <= q.length; i++) {
      if (i === q.length || isNaN(q[i])) { close(i); continue; }
      if (s >= 0) {
        const m = median(buf.slice(-12));
        if (Math.abs(q[i] - m) > 0.65 && (i + 1 >= q.length || isNaN(q[i + 1]) || Math.abs(q[i + 1] - m) > 0.65)) close(i);
      }
      if (s < 0) s = i;
      buf.push(q[i]);
    }
    if (!raw.length) return [];
    // 曲全体の調律のずれを見つけて、半音のます目にそろえる
    let x = 0, y = 0; for (const n of raw) { const a = 2 * Math.PI * n[2], w = n[1] - n[0]; x += w * Math.cos(a); y += w * Math.sin(a); }
    const tune = Math.atan2(y, x) / (2 * Math.PI), out = [];
    for (const n of raw) {
      const pit = Math.round(n[2] - tune) + tune, l = out[out.length - 1];
      if (l && Math.abs(l[2] - pit) < 0.1 && n[0] - l[1] < 1) { l[1] = n[1]; continue; }
      out.push([n[0], n[1], pit]);
    }
    return out.map(n => [+(t0 + n[0] / FPS).toFixed(2), +((n[1] - n[0]) / FPS).toFixed(2), +n[2].toFixed(2)]);
  }

  function phrases(notes) {
    const out = [];
    for (const n of notes) {
      const l = out[out.length - 1];
      if (l && n[0] - l.end < 0.35 && n[0] - l.start < 12) { l.notes.push(n); l.end = n[0] + n[1]; }
      else out.push({ start: n[0], end: n[0] + n[1], notes: [n] });
    }
    return out;
  }

  const credit = d => { d = Math.abs(d); return d <= 0.4 ? 1 : d >= 1.4 ? 0 : 1.4 - d; };

  // ---- 採点。sung は こま番号 → 高さ（NaN＝声なし、undefined＝その所は再生していない） ----
  function score(notes, sung, key) {
    key = key || 0;
    const at = i => sung[i], seen = i => sung[i] !== undefined;
    const cells = [];
    for (const n of notes) for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) cells.push([i, n[2] + key]);
    // マイクの遅れを自動で合わせる
    let lag = 0, best = -1;
    for (let l = -4; l <= 12; l++) {
      let s = 0; for (const [i, p] of cells) { const v = at(i + l); if (v === v && v !== undefined) s += credit(fold(v - p)); }
      s *= 1 - 0.004 * Math.abs(l - 3);
      if (s > best) { best = s; lag = l; }
    }
    const part = ns => {
      let ref = 0, on = 0, hit = 0, dev = 0; const st = [];
      for (const n of ns) {
        const seg = [];
        for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) {
          if (!seen(i + lag)) continue; ref++;
          const v = at(i + lag); if (isNaN(v)) continue;
          const d = fold(v - n[2] - key); on++; hit += credit(d); dev += d; seg.push(d);
        }
        if (seg.length >= 6) {
          const t = seg.slice(2), m = median(t); if (Math.abs(m) < 3) st.push(median(t.map(x => Math.abs(x - m))));
        }
      }
      return { ref, on, pitch: on ? hit / on : 0, cover: ref ? on / ref : 0, dev: on ? dev / on : 0, st };
    };
    const all = part(notes);
    if (all.ref < 4 * FPS || all.on < 2 * FPS) return { ok: false, lag: lag / FPS };
    const ph = phrases(notes), rh = [], list = [];
    for (const p of ph) {
      const i0 = Math.round(p.start * FPS) + lag; let near = null;
      if (!seen(i0)) continue;
      for (let k = -14; k <= 14; k++) {
        const v = at(i0 + k), u = at(i0 + k - 1);
        if (v === v && v !== undefined && !(u === u && u !== undefined) && (near === null || Math.abs(k) < Math.abs(near))) near = k;
      }
      const e = near === null ? 0 : Math.max(0, Math.min(1, 1 - (Math.abs(near) / FPS - 0.12) / 0.4));
      rh.push(e);
      const r = part(p.notes); if (r.ref) list.push({ start: p.start, end: p.end, score: Math.round(100 * r.pitch * Math.min(1, r.cover / 0.8)), dev: r.dev, cover: r.cover });
    }
    const pitch = all.pitch * Math.min(1, all.cover / 0.8);
    const rhythm = rh.length ? rh.reduce((a, b) => a + b, 0) / rh.length : 0;
    const sd = all.st.length ? all.st.reduce((a, b) => a + b, 0) / all.st.length : 1;
    const steady = Math.max(0, Math.min(1, 1 - (sd - 0.12) / 0.6)) * Math.min(1, all.cover / 0.8);
    // 全体が同じだけずれて歌われていないか（伴奏のキー違いの見つけ方）
    let kb = 0, ks = -1, k0 = 0;
    for (let k = -6; k < 6; k++) {
      let s = 0; for (const [i, p] of cells) { const v = at(i + lag); if (v === v && v !== undefined) s += credit(fold(v - p - k)); }
      if (k === 0) k0 = s; if (s > ks) { ks = s; kb = k; }
    }
    return {
      ok: true, lag: lag / FPS, total: Math.round(70 * pitch + (20 * rhythm + 10 * steady) * (0.3 + 0.7 * pitch)),   // 音程が外れていれば、ほかの点も減らす
      pitch: Math.round(100 * pitch), rhythm: Math.round(100 * rhythm), steady: Math.round(100 * steady),
      cover: Math.round(100 * all.cover), phrases: list, keyHint: kb !== 0 && ks > k0 * 1.5 && ks / all.on > 0.45 ? kb : 0
    };
  }

  // ---- お手本と、別の動画（カラオケ）から読み取った高さの線を照らし、始まりのずれ（秒）とキーの差を探す ----
  function align(notes, line) {
    const l = notes[notes.length - 1], a = new Float32Array(Math.ceil((l[0] + l[1]) * FPS) + 1).fill(NaN), all = [];
    for (const n of notes) for (let i = Math.ceil(n[0] * FPS); i < (n[0] + n[1]) * FPS; i++) a[i] = n[2];
    for (let sh = -30 * FPS; sh <= 30 * FPS; sh++) {
      const c = new Array(12).fill(0); let n = 0;
      for (let i = Math.max(0, -sh); i < Math.min(a.length, line.length - sh); i++) { const d = line[i + sh] - a[i]; if (d === d) { n++; c[((Math.round(d) % 12) + 12) % 12]++; } }
      let k = 0; for (let j = 1; j < 12; j++) if (c[j] > c[k]) k = j;
      all.push({ hit: c[k], sh, key: k > 6 ? k - 12 : k, n });
    }
    all.sort((x, y) => y.hit - x.hit);
    const b = all[0], far = all.find(x => Math.abs(x.sh - b.sh) > FPS / 2);
    return { offset: b.sh / FPS, key: b.key, hit: b.hit / FPS, both: b.n / FPS, next: far.hit / FPS, sure: b.hit >= 5 * FPS && b.hit >= 1.2 * far.hit };
  }

  const ytId = s => {
    s = String(s || '').trim();
    if (/^[\w-]{11}$/.test(s)) return s;
    const m = s.match(/(?:youtu\.be\/|[?&]v=|\/(?:embed|shorts|live)\/)([\w-]{11})(?![\w-])/);
    return m ? m[1] : '';
  };

  // 見本：ふるさと（岡野貞一、1914年）のはじめの8小節
  const demo = () => {
    const seq = [65, 1, 65, 1, 65, 1, 67, 1.5, 69, .5, 67, 1, 69, 1, 69, 1, 70, 1, 72, 3, 70, 1, 72, 1, 74, 1, 69, 1.5, 70, .5, 69, 1, 67, 1, 67, 1, 64, 1, 65, 3];
    const b = 0.75, out = []; let t = 3;
    for (let i = 0; i < seq.length; i += 2) { out.push([+t.toFixed(2), +(seq[i + 1] * b - (seq[i + 1] === 3 ? 0.6 : 0.08)).toFixed(2), seq[i]]); t += seq[i + 1] * b; }
    return out;
  };

  g.Core = { FPS, f2m, m2f, median, fold, credit, magnitude, voicePitch, voiceLine, mixLine, backTone, candidates, track, toNotes, phrases, score, align, ytId, demo };
})(typeof window !== 'undefined' ? window : globalThis);
