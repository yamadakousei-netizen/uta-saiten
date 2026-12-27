// 音のファイルの読み込み・歌声の分離の呼び出し・端末の中への保存
(function (g) {
  'use strict';
  const SR = 44100;

  // ---- 曲のファイル → 左右の波（44.1kHz） ----
  async function decode(file) {
    let b; try { b = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await file.arrayBuffer()); } catch (e) { throw new Error('この音のファイルは読めませんでした。mp3・m4a・wav などで、コピー防止のないものを選んでください。'); }
    if (b.duration < 10) throw new Error('曲が短すぎます。'); if (b.duration > 900) throw new Error('長すぎます（15分まで）。1曲ずつのファイルを選んでください。');
    const l = b.getChannelData(0); return [l, b.numberOfChannels > 1 ? b.getChannelData(1) : l.slice()];
  }
  async function resample(chs, from, to) {
    if (from === to) return chs;
    const c = new OfflineAudioContext(chs.length, Math.ceil(chs[0].length * to / from), to), b = c.createBuffer(chs.length, chs[0].length, from), s = c.createBufferSource();
    chs.forEach((x, i) => b.copyToChannel(x, i)); s.buffer = b; s.connect(c.destination); s.start(); const r = await c.startRendering(); return chs.map((_, i) => r.getChannelData(i));
  }

  // ---- 歌声と伴奏を分ける。job.stop() で途中でやめる ----
  function separate(chs, on, job) {
    return new Promise((ok, ng) => {
      const w = new Worker('sep-worker.js', { type: 'module' }), end = f => { w.terminate(); job.stop = null; f(); };
      job.stop = () => end(() => ng(new Error('')));
      w.onerror = e => end(() => ng(new Error('AI の部品を動かせませんでした。ネットにつながっているか確かめてください。')));
      w.onmessage = e => { const d = e.data; if (d.error) end(() => ng(new Error('歌声を分けられませんでした（' + d.error.slice(0, 120) + '）。PC の Chrome でお試しください。'))); else if (d.vocal) end(() => ok(d)); else on(d); };
      w.postMessage({ left: chs[0], right: chs[1] });
    });
  }

  // ---- 音を小さくまとめる（Opus）・ほどく。形：[個数, ch, 長さ] の後に、各かたまりの大きさ、中身 ----
  async function pack(chs, bitrate) {
    const x = await resample(chs, SR, 48000), n = x[0].length, ch = x.length, parts = []; let err = null;
    const enc = new AudioEncoder({ output: c => { const b = new Uint8Array(c.byteLength); c.copyTo(b); parts.push(b); }, error: e => { err = e; } });
    enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: ch, bitrate });
    for (let p = 0; p < n; p += 48000) {
      const m = Math.min(48000, n - p), d = new Float32Array(m * ch); x.forEach((v, i) => d.set(v.subarray(p, p + m), i * m));
      const a = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: m, numberOfChannels: ch, timestamp: Math.round(p / 48000 * 1e6), data: d }); enc.encode(a); a.close();
      while (enc.encodeQueueSize > 20) await new Promise(r => setTimeout(r, 5)); if (err) throw err;
    }
    await enc.flush(); enc.close(); if (err) throw err;
    return new Blob([new Uint32Array([parts.length, ch, n]), new Uint16Array(parts.map(b => b.length)), ...parts]);
  }
  async function unpack(blob, ctx) {
    const a = await blob.arrayBuffer(), [cnt, ch, n] = new Uint32Array(a, 0, 3); if (ch < 1 || ch > 2 || n > 48000 * 960 || 12 + cnt * 2 > a.byteLength) throw new Error('曲の音がこわれています。');
    const lens = new Uint16Array(a, 12, cnt), out = ctx.createBuffer(ch, n, 48000); let p = 12 + cnt * 2, w = 0, err = null;
    const dec = new AudioDecoder({ output: d => { const m = Math.min(d.numberOfFrames, n - w); if (m > 0) for (let c = 0; c < ch; c++) { const t = new Float32Array(d.numberOfFrames); d.copyTo(t, { planeIndex: c, format: 'f32-planar' }); out.copyToChannel(t.subarray(0, m), c, w); } w += d.numberOfFrames; d.close(); }, error: e => { err = e; } });
    dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: ch });
    for (let i = 0; i < cnt; i++) { dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: i * 20000, data: new Uint8Array(a, p, lens[i]) })); p += lens[i]; if (i % 500 === 499) await new Promise(r => setTimeout(r, 0)); }
    await dec.flush(); dec.close(); if (err) throw err; return out;
  }

  // ---- 端末の中の置き場所（IndexedDB） ----
  const db = () => new Promise((ok, ng) => { const r = indexedDB.open('utasaiten', 1); r.onupgradeneeded = () => r.result.createObjectStore('sound'); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  async function tx(mode, f) { const d = await db(); try { return await new Promise((ok, ng) => { const t = d.transaction('sound', mode), q = f(t.objectStore('sound')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => ng(new Error('端末に保存できませんでした。空きを確かめてください。')); }); } finally { d.close(); } }
  const put = (id, v) => { try { navigator.storage.persist(); } catch (e) { } return tx('readwrite', s => s.put(v, id)); }, get = id => tx('readonly', s => s.get(id)), del = id => tx('readwrite', s => s.delete(id));

  // ---- 1曲を1つのファイルにする。形："UTA2"、JSON の長さ、伴奏の長さ、JSON、伴奏、歌声 ----
  const join = (song, snd) => { const j = new TextEncoder().encode(JSON.stringify(song)); return new Blob(['UTA2', new Uint32Array([j.length, snd.back.size]), j, snd.back, snd.voc]); };
  async function split(file) {
    if (file.size < 12 || await file.slice(0, 4).text() !== 'UTA2') return null;
    const [a, b] = new Uint32Array(await file.slice(4, 12).arrayBuffer()), p = 12 + a; if (p + b > file.size) throw new Error('曲のファイルが途中で切れています。');
    return { song: JSON.parse(await file.slice(12, p).text()), snd: { back: new Blob([await file.slice(p, p + b).arrayBuffer()]), voc: new Blob([await file.slice(p + b).arrayBuffer()]) } };
  }
  g.Sound = { SR, decode, resample, separate, pack, unpack, put, get, del, join, split };
})(window);
