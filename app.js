(function () {
  'use strict';
  const C = Core, S = Sound, FPS = C.FPS, $ = id => document.getElementById(id), KEY = 'utasaiten.songs';
  const RANGE = { male: [43, 72], female: [52, 82], wide: [45, 82] };
  let seen = null, songs = load(), song = null, screen = 'home', msgT = 0;

  // ---- 保存 ----
  function load() {
    try { seen = localStorage.getItem(KEY); const s = JSON.parse(seen); if (Array.isArray(s)) return s.map(clean).filter(Boolean); } catch (e) { }
    return [clean({ title: 'ふるさと（練習用の見本・動画なし）', notes: C.demo() })];
  }
  function save() { try { const t = JSON.stringify(songs); localStorage.setItem(KEY, t); seen = t; } catch (e) { say('保存できませんでした。端末の空きを確かめてください。'); } }
  // ほかのタブ（QR から開いたものなど）で曲が増えたら、取り込む。古いタブが新しい曲を消さないように
  function sync() { let t = null; try { t = localStorage.getItem(KEY); } catch (e) { } if (!t || t === seen || job || timer) return; const id = song && song.id; songs = load(); song = songs.find(s => s.id === id) || song; if (screen === 'home') home(); }
  function clean(o) {
    if (!o || typeof o !== 'object') return null;
    const num = (v, d) => Number.isFinite(+v) ? +v : d;
    return {
      id: String(o.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), title: String(o.title || '名前のない曲').slice(0, 100),
      ref: C.ytId(o.ref), kar: C.ytId(o.kar), range: RANGE[o.range] ? o.range : 'male', offset: num(o.offset, 0), key: num(o.key, 0), lag: num(o.lag, 0.1), snd: !!o.snd, bg: typeof o.bg === 'string' && o.bg.length < 40000 ? o.bg : '',
      notes: (Array.isArray(o.notes) ? o.notes : []).filter(n => Array.isArray(n) && n.length === 3 && n.every(Number.isFinite) && n[1] > 0 && n[2] > 20 && n[2] < 110).sort((a, b) => a[0] - b[0]),
      hist: (Array.isArray(o.hist) ? o.hist : []).filter(h => h && Number.isFinite(h.p)).slice(-20).map(h => ({ d: String(h.d), p: h.p }))
    };
  }
  function say(t) { $('msg').textContent = t; $('msg').hidden = false; clearTimeout(msgT); msgT = setTimeout(() => $('msg').hidden = true, 5000 + t.length * 60); }

  // ---- YouTube ----
  let player = null, ready = null, loaded = '', ytErr = false;
  function yt() {
    return ready || (ready = new Promise((ok, ng) => {
      const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { ready = null; ng(new Error('YouTube につながりません')); };
      window.onYouTubeIframeAPIReady = () => {
        player = new YT.Player('yt', {
          width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0 },
          events: {
            onReady: () => ok(player),
            onStateChange: e => { if (e.data === 0 && onEnd) onEnd(); if (e.data === 1 && screen === 'sing' && !timer && !$('singGo').disabled) startSing(true); },
            onError: e => {
              ytErr = e.data || true;
              say(e.data === 101 || e.data === 150 ? 'この動画は、ほかの画面での再生が禁止されています。別の動画を選ぶか、お手本づくりでは「別の場所で再生する」を使ってください。' : 'この動画を再生できません（番号 ' + e.data + '）。URL を確かめてください。');
            }
          }
        });
      };
      document.head.appendChild(s);
    }));
  }
  let onEnd = null;
  async function cue(id) {
    $('stage').hidden = !id; if (!id) return;
    try { await yt(); if (loaded !== id) { ytErr = false; loaded = id; player.cueVideoById(id); } } catch (e) { say(e.message); }
  }

  // ---- 時刻。YouTube の時刻は飛び飛びに届くので、間を時計で埋める ----
  const clock = {
    mode: 'free', t0: 0, base: 0, last: -1, lp: 0, run: false,
    start(mode, at, id) { this.mode = mode; this.base = at || 0; this.t0 = performance.now(); this.last = -1; this.run = true; if (mode === 'snd') playSound(this.base); if (mode === 'yt') { if (id) player.loadVideoById(id, 0); else { player.seekTo(this.base, true); player.playVideo(); } } },
    stop() { stopSound(); if (this.mode === 'yt' && this.run && player) player.pauseVideo(); this.run = false; },
    now() {
      if (!this.run) return NaN;
      const n = performance.now();
      if (this.mode === 'snd') return snd ? this.base + ctx.currentTime - snd.at - (ctx.outputLatency || 0) : NaN;
      if (this.mode !== 'yt') return this.base + (n - this.t0) / 1000;
      if (!player.getPlayerState || player.getPlayerState() !== 1) { this.last = -1; return NaN; }
      const c = player.getCurrentTime(); if (c === this.last && n - this.lp > 1500) return NaN; // 広告や読み込み待ちで進んでいない
      if (c !== this.last) {
        const guess = this.last < 0 ? c : this.lt + (n - this.lp) / 1000;
        this.lt = Math.abs(guess - c) < 0.2 ? guess * 0.8 + c * 0.2 : c; this.last = c; this.lp = n;
      }
      return this.lt + Math.min(1, (n - this.lp) / 1000);
    }
  };

  // ---- 分けた伴奏と歌声を鳴らす（音のファイルから作った曲） ----
  let snd = null, bufs = null;
  async function loadSound() { if (bufs && bufs.id === song.id) return; bufs = null; const id = song.id, r = await S.get(id); if (!r) throw new Error('この端末に、この曲の音がありません。曲のファイルを読み込み直してください。'); audio(); const back = await S.unpack(r.back, ctx), voc = await S.unpack(r.voc, ctx); bufs = { id, back, voc }; }
  function playSound(at) {
    stopSound(); const t = ctx.currentTime + 0.15, v = ctx.createGain(); v.gain.value = $('vol').value / 100;
    const ns = [[bufs.back, ctx.destination], [bufs.voc, v]].map(([b, to]) => { const s = ctx.createBufferSource(); s.buffer = b; s.connect(to); s.start(t, at); return s; }); v.connect(ctx.destination);
    ns[0].onended = () => { if (snd && snd.ns === ns && onEnd) onEnd(); }; snd = { at: t, ns, v };
  }
  function stopSound() { if (snd) { const s = snd; snd = null; s.ns.forEach(n => { try { n.stop(); } catch (e) { } }); } }
  $('vol').oninput = () => { if (snd) snd.v.gain.value = $('vol').value / 100; };

  // ---- 音の入口 ----
  let ctx = null, inp = null, osc = null, gain = null, lock = null;
  function audio() { ctx = ctx || new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  async function openInput(kind, whole) {
    closeInput(); audio();
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let st;
    if (kind === 'tab') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('この端末では PV の音を直接読めません。PC の Chrome で行うか、ほかの取り方を選んでください。');
      st = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: Object.assign({ suppressLocalAudioPlayback: false }, raw), preferCurrentTab: !$('other').checked, selfBrowserSurface: 'include', systemAudio: 'include' });
      if (!st.getAudioTracks().length) { st.getTracks().forEach(t => t.stop()); throw new Error('音が共有されていません。共有の画面で「音声も共有」を入れてください。'); }
    } else {
      if (!navigator.mediaDevices) throw new Error('マイクは https の頁でだけ使えます。');
      if (kind === 'sing' && $('out').value === 'spk') raw.echoCancellation = true; // スピーカーから出た伴奏を、声から引く
      try { st = await navigator.mediaDevices.getUserMedia({ audio: mic.id ? Object.assign({ deviceId: { exact: mic.id } }, raw) : raw }); }
      catch (e) { if (!mic.id || !/^(OverconstrainedError|NotFoundError|NotReadableError)$/.test(e.name)) throw e; st = await navigator.mediaDevices.getUserMedia({ audio: raw }); say('「' + mic.name + '」を使えないため、ふつうのマイクに切りかえました。つなぎ直したら、もう一度選んでください。'); }
      micUsed = st.getAudioTracks()[0].label; micList();
    }
    if (kind === 'tab' && whole) { try { lock = await navigator.wakeLock.request('screen'); } catch (e) { } return inp = { st }; }
    const n = kind === 'tab' || kind === 'mic' ? 8192 : 4096;
    // モノラルの入力も左右同じ音として扱う
    const g = ctx.createGain(); g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers';
    const sp = ctx.createChannelSplitter(2), an = [0, 1].map(() => { const a = ctx.createAnalyser(); a.fftSize = n; return a; });
    const s = ctx.createMediaStreamSource(st); s.connect(g); g.connect(sp); an.forEach((a, i) => sp.connect(a, i));
    const L = new Float32Array(n), R = new Float32Array(n);
    inp = {
      st, n, mid: new Float32Array(n), side: new Float32Array(n),
      read() {
        an[0].getFloatTimeDomainData(L); an[1].getFloatTimeDomainData(R); let e = 0;
        for (let i = 0; i < n; i++) { this.mid[i] = (L[i] + R[i]) / 2; this.side[i] = (L[i] - R[i]) / 2; e += this.mid[i] * this.mid[i]; }
        return Math.sqrt(e / n);
      }
    };
    try { lock = await navigator.wakeLock.request('screen'); } catch (e) { }
    return inp;
  }
  function closeInput() { if (inp) { inp.st.getTracks().forEach(t => t.stop()); inp = null; } if (lock) { lock.release().catch(() => { }); lock = null; } }
  // ---- マイクを選ぶ（Bluetooth など）。選んだものは端末ごとに覚える。名前は、マイクを一度許可したあとに出る ----
  let mic = { id: '', name: '' }, micUsed = '', tryT = 0;
  try { const m = JSON.parse(localStorage.getItem('utasaiten.mic')); if (m && typeof m.id === 'string') mic = { id: m.id, name: String(m.name || '') }; } catch (e) { }
  async function micList() {
    let ds = []; try { ds = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.label && !/^(default|communications)$/.test(d.deviceId)); } catch (e) { }
    const s = $('fMic'); s.textContent = ''; s.add(new Option('自動（この端末のふつうのマイク）', '')); for (const d of ds) s.add(new Option(d.label, d.deviceId));
    if (mic.id && !ds.some(d => d.deviceId === mic.id)) s.add(new Option(mic.name + (ds.length ? '（いまつながっていません）' : ''), mic.id)); s.value = mic.id;
    $('micInfo').textContent = !ds.length ? 'マイクを一度許可すると、ほかのマイクも選べるようになります。' : (micUsed ? 'いちばん最近使ったマイク：' + micUsed + '。' : '') + 'Bluetooth のマイクを使うと、伴奏の音質が落ちたり、声が遅れて届いたりすることがあります。';
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', micList);
  const tryStop = () => { clearInterval(tryT); tryT = 0; };
  // 選んだら6秒だけ開き、声が届くかを見せる
  $('fMic').onchange = async () => {
    const s = $('fMic'); mic = { id: s.value, name: s.value ? s.options[s.selectedIndex].text.replace('（いまつながっていません）', '') : '' }; try { localStorage.setItem('utasaiten.mic', JSON.stringify(mic)); } catch (e) { }
    tryStop(); s.disabled = $('singGo').disabled = true; $('live').style.color = 'var(--sub)'; $('live').textContent = 'マイクを開いています。';
    try { await openInput('sing'); } catch (e) { $('live').textContent = ''; s.disabled = $('singGo').disabled = false; return inputError(e); }
    if (screen !== 'sing') return closeInput(); s.disabled = $('singGo').disabled = false; if (!song.snd && player && player.getPlayerState && player.getPlayerState() === 1) return startSing(true);
    const end = performance.now() + 6000; let top = 0; tryT = setInterval(() => {
      if (!inp || performance.now() > end) { tryStop(); closeInput(); $('lvl2').style.width = 0; $('live').textContent = top > 0.01 ? 'このマイクで歌えます。' : '声が届きませんでした。マイクの電源とつながりを確かめてください。'; return; }
      const lv = inp.read(); top = Math.max(top, lv); $('lvl2').style.width = Math.min(100, lv * 400) + '%'; $('live').textContent = top > 0.01 ? '声が届いています。' : '声を出してみてください。';
    }, 40);
  };
  const inputError = e => say(e.name === 'NotAllowedError' ? 'マイク（または音の共有）が許可されませんでした。ブラウザの設定で許可してください。' : e.name === 'NotFoundError' ? 'マイクが見つかりません。' : e.message);
  function tone(m) {
    if (!osc) { audio(); osc = ctx.createOscillator(); gain = ctx.createGain(); osc.type = 'triangle'; gain.gain.value = 0; osc.connect(gain); gain.connect(ctx.destination); osc.start(); }
    if (isNaN(m)) gain.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    else { osc.frequency.setTargetAtTime(C.m2f(m), ctx.currentTime, 0.005); gain.gain.setTargetAtTime(0.15, ctx.currentTime, 0.01); }
  }
  const hush = () => { if (osc) tone(NaN); };
  const noteAt = t => { for (const n of song.notes) { if (n[0] > t) break; if (t < n[0] + n[1]) return n[2]; } return NaN; };

  // ---- 旋律の絵 ----
  function draw(cv, t, o) {
    const w = cv.clientWidth, h = cv.clientHeight, r = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
    const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    const span = o.span || 6, x0 = w * (o.at === undefined ? 0.3 : o.at), px = w / span, X = s => x0 + (s - t) * px;
    const key = o.key || 0, vis = song.notes.filter(n => X(n[0] + n[1]) > -w && X(n[0]) < w * 2), ps = vis.map(n => n[2] + key);
    let lo = ps.length ? Math.min(...ps) - 3 : 55, hi = ps.length ? Math.max(...ps) + 3 : 75; if (hi - lo < 14) { const c = (hi + lo) / 2; lo = c - 7; hi = c + 7; }
    const Y = m => h - (m - lo) / (hi - lo) * h, bh = Math.max(6, h / (hi - lo) * 0.8);
    g.strokeStyle = '#26365c'; g.lineWidth = 1;
    for (let m = Math.ceil(lo); m <= hi; m++) if (((m % 12) + 12) % 12 === 0) { g.beginPath(); g.moveTo(0, Y(m)); g.lineTo(w, Y(m)); g.stroke(); }
    song.notes.forEach((n, i) => {
      const a = X(n[0]), b = X(n[0] + n[1]); if (b < 0 || a > w) return;
      g.fillStyle = o.sel && i >= o.sel[0] && i <= o.sel[1] ? '#f2b632' : o.marks && n[0] >= o.from && n[0] + n[1] / 2 < t ? (kept(n, o.marks) ? '#5fd39b' : '#46506b') : '#6f8fd0'; g.fillRect(a, Y(n[2] + key) - bh / 2, Math.max(3, b - a - 1), bh);
    });
    if (o.sung) for (let i = Math.max(0, Math.floor((t - x0 / px) * FPS)); i < (t + (w - x0) / px) * FPS; i++) {
      const v = o.sung[i]; if (v === undefined || isNaN(v)) continue;
      const s = i / FPS, ref = noteAt(s - (o.lag || 0)); let m = v, col = '#c9cfdd';
      if (!isNaN(ref)) { const d = C.fold(v - ref - key); m = ref + key + d; col = C.credit(d) > 0.6 ? '#5fd39b' : '#ff8a6b'; }
      else { while (m < lo) m += 12; while (m > hi) m -= 12; }
      g.fillStyle = col; g.fillRect(X(s - (o.lag || 0)), Y(m) - 2, px / FPS + 1, 4);
    }
    g.strokeStyle = '#fff'; g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0, h); g.stroke();
    return { hit: (x, y) => { let k = -1, best = 1e9; song.notes.forEach((n, i) => { const a = X(n[0]), b = X(n[0] + n[1]); const dx = x < a ? a - x : x > b ? x - b : 0; const d = dx * 2 + Math.abs(y - Y(n[2] + key)); if (dx < 16 && d < best) { best = d; k = i; } }); return k; } };
  }

  // ---- 画面の切り替え ----
  let timer = 0;
  function halt() { tryStop(); camStop(); clearInterval(timer); timer = 0; clock.stop(); closeInput(); hush(); onEnd = null; if (job) { const j = job; job = null; if (j.stop) j.stop(); } }
  function show(s) {
    halt(); screen = s;
    for (const e of document.querySelectorAll('main>section')) e.hidden = e.id !== 's-' + s;
    $('back').hidden = s === 'home';
    $('head').textContent = s === 'home' ? 'うたの採点' : ({ add: '曲を足す', scan: 'QR コードを読む', qr: 'スマホに入れる：', make: '作っています：', rec: 'お手本を作る：', edit: 'お手本を直す：', tap: '歌い出しを合わせる：', sing: '', res: '結果：' }[s] || '') + (s === 'add' || s === 'scan' ? '' : song.title);
    $('stage').hidden = true;
    ({ home, song: songView, rec: recView, edit: editView, tap: tapView, sing: singView, add: addView, qr: qrView, scan: scanView, make: () => { }, res: () => { } })[s]();
    scrollTo(0, 0);
  }
  $('back').onclick = () => { save(); show(screen === 'song' || screen === 'add' || screen === 'scan' || !songs.includes(song) ? 'home' : 'song'); };

  function home() {
    const d = $('songs'); d.textContent = '';
    for (const s of songs) {
      const b = document.createElement('button'), t = document.createElement('b'), p = document.createElement('span'); b.className = 'song'; t.textContent = s.title;
      p.textContent = !s.notes.length ? 'お手本なし' : s.hist.length ? '最高 ' + Math.max(...s.hist.map(h => h.p)) + ' 点' : 'まだ歌っていない';
      b.append(t, p); b.onclick = () => { if (song !== s) undo = null; song = s; show('song'); }; d.append(b);
    }
    if (!songs.length) d.textContent = 'まだ曲がありません。';
  }
  // ---- 曲を足す：ファイルを入れるか、URL を貼るだけ ----
  let job = null;
  $('add').onclick = () => show('add');
  function addView() {
    const t = canTab(); $('aUrl').value = ''; $('aGo').disabled = !t;
    $('aHelp').textContent = t ? '曲を1回、終わりまで流しながら作ります。押すと共有の画面が出るので、このタブを選び、音声の共有を入れてください。歌うときは、この動画に合わせて歌います。' : 'YouTube から作るのは PC の Chrome だけです。PC で作り、曲の画面の「QR コードでスマホに入れる」を、この端末で読んでください。';
  }
  $('pick').onclick = () => $('pickFile').click();
  $('pickFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) fromFile(f); };
  const drop = $('drop'); for (const t of ['dragover', 'dragleave', 'drop']) document.addEventListener(t, e => { e.preventDefault(); drop.classList.toggle('over', t === 'dragover'); if (t === 'drop' && screen === 'add' && e.dataTransfer.files[0]) fromFile(e.dataTransfer.files[0]); });
  function step(t, r, info) { $('mkStep').textContent = t; $('mkBar').style.width = Math.round(100 * Math.max(0, Math.min(1, r))) + '%'; $('mkInfo').textContent = info || ''; }
  // やめる・戻るを押すと job が入れかわるので、待ったあとは必ず確かめる
  const alive = j => { if (job !== j) throw new Error(''); };
  async function making(f) {
    const j = job = {}; $('mkCut').hidden = true; try { lock = await navigator.wakeLock.request('screen'); } catch (e) { }
    try { await f(j); alive(j); job = null; save(); show('song'); say('できました。「歌って採点する」で歌えます。' + (song.snd ? '' : 'スマホで歌うときは「QR コードでスマホに入れる」を押してください。')); }
    catch (e) { if (e.message) { if (job === j) { job = null; show(songs.includes(song) ? 'song' : 'add'); } say(e.message); } }
  }
  $('mkStop').onclick = () => $('back').click();
  function fromFile(f) {
    song = clean({ title: f.name.replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '') || '新しい曲' }); undo = null; show('make');
    return making(async j => { step('曲を読み込んでいます', 0); const pcm = await S.decode(f); alive(j); await build(pcm, j, true); songs.push(song); });
  }
  // 分ける → お手本 → （ファイルの曲だけ）音を端末に置く
  async function build(pcm, j, keep) {
    const mix = keep ? null : pcm.map(x => x.slice()), t0 = performance.now(); let t1 = 0;
    const r = await S.separate(pcm, d => {
      if (d.step === 'model') step('AI の部品を取り込んでいます（初めの1回だけ）', d.done / d.total, Math.round(d.done / 1e6) + ' / ' + Math.round(d.total / 1e6) + ' MB');
      else if (d.step === 'ready') step('歌声と伴奏を分けています', 0, '始めています。');
      else { t1 = t1 || performance.now(); const left = d.done > 1 ? Math.ceil((performance.now() - t1) / (d.done - 1) * (d.total - d.done) / 1000) : 0; step('歌声と伴奏を分けています', d.done / d.total, (left ? 'あと約 ' + (left > 90 ? Math.round(left / 60) + ' 分' : left + ' 秒') : '') + (d.ep === 'wasm' ? '　この端末は GPU が使えないため、時間がかかります。' : '')); }
    }, j); alive(j);
    step('お手本を作っています', 0.3); const v = r.vocal[0].map((x, i) => (x + r.vocal[1][i]) / 2); let line = await C.voiceLine(v, S.SR), guide = false; alive(j);
    if (line.reduce((n, x) => n + !isNaN(x), 0) < line.length * 0.05 && mix) { guide = true; const q = RANGE[song.range]; line = await C.mixLine(mix[0], mix[1], S.SR, q[0], q[1]); alive(j); } // 歌声がない動画（ガイドの旋律だけ）
    const ns = guide ? C.toNotes(line, 0) : C.steadyNotes(line, 0); if (ns.length < 5) throw new Error('歌声を見つけられませんでした。歌の入った曲（カラオケではないもの）を選んでください。');
    step('お手本を作っています', 0.7); const bg = await C.backTone(r.back[0], r.back[1], S.SR); alive(j);
    if (keep) { step('曲をしまっています', 0.9); const back = await S.pack(r.back, 128000), voc = await S.pack([v], 48000); alive(j); await S.put(song.id, { back, voc }); alive(j); bufs = null; }
    undo = song.notes.length ? song.notes : null; song.notes = ns; song.bg = bg; song.snd = !!keep; song.lag = 0.1; song.hist = [];
    if (guide) setTimeout(() => say('歌声が入っていない動画のようなので、伴奏の中の旋律から推測しました。お手本が違うときは、歌の入った動画で作り直してください。'), 100);
  }
  $('aGo').onclick = () => { const id = C.ytId($('aUrl').value); if (!id) return say('YouTube の動画の URL を入れてください。'); undo = null; song = clean({ title: '新しい曲', ref: id }); fromTube(true); };
  // 動画を流しながらタブの音を受け取る。音はお手本を作る間だけ使い、保存しない
  async function fromTube(add) {
    if (!canTab()) return say('YouTube から作るのは PC の Chrome だけです。'); $('other').checked = false; const old = song.title;
    let st; try { await openInput('tab', true); st = inp; inp = null; } catch (e) { return inputError(e); } // 共有の許しは、押した直後にもらう
    show('make'); inp = st; const s = song;
    return making(async j => {
      step('動画の準備をしています', 0); $('stage').hidden = false; await yt(); alive(j);
      const rate = audio().sampleRate, code = "registerProcessor('take',class extends AudioWorkletProcessor{constructor(){super();this.a=[[],[]]}process(i){const x=i[0];if(x.length){this.a[0].push(x[0].slice());this.a[1].push((x[1]||x[0]).slice());if(this.a[0].length>=16){this.port.postMessage(this.a);this.a=[[],[]]}}return true}})";
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' })); try { await ctx.audioWorklet.addModule(url); } catch (e) { } URL.revokeObjectURL(url); alive(j);
      const src = ctx.createMediaStreamSource(st.st), node = new AudioWorkletNode(ctx, 'take', { numberOfOutputs: 0 }), parts = []; src.connect(node); let pos = -1, peak = 0;
      const all = await new Promise((ok, ng) => {
        const done = f => { clearInterval(timer); timer = 0; clock.stop(); node.port.onmessage = null; src.disconnect(); closeInput(); $('mkCut').hidden = true; onEnd = null; j.stop = null; f(); };
        j.stop = () => done(() => ng(new Error(''))); onEnd = () => done(ok); $('mkCut').onclick = () => done(ok); $('mkCut').hidden = false; st.st.getTracks().forEach(t => t.onended = () => { if (j.stop) done(ok); });
        node.port.onmessage = e => { // 動画の時刻の所に置く。止まっている間・広告の間の音は捨てる
          const t = clock.now(), n = e.data[0].reduce((q, x) => q + x.length, 0); if (isNaN(t)) return; const p = Math.round(t * rate) - n; if (pos < 0 || Math.abs(p - pos) > rate * 0.25) pos = Math.max(0, p);
          parts.push([pos, e.data]); pos += n; for (const x of e.data[0]) for (let i = 0; i < x.length; i += 16) if (Math.abs(x[i]) > peak) peak = Math.abs(x[i]);
        };
        let wait = 0; ytErr = false; loaded = song.ref; clock.start('yt', 0, song.ref);
        timer = setInterval(() => {
          if (ytErr) return done(() => ng(new Error(ytErr === 101 || ytErr === 150 ? 'この動画は、ほかの画面での再生が禁止されているため使えません。同じ曲の別の動画をお試しください。' : '動画を再生できませんでした（番号 ' + ytErr + '）。もう一度押すか、同じ曲の別の動画をお試しください。')));
          const t = clock.now(), d = player.getDuration() || 0; if (isNaN(t)) { if (++wait > 150) step('動画の再生を待っています', 0, '始まらないときは、上の動画の再生ボタンを押してください。'); return; } wait = 0;
          const vd = player.getVideoData && player.getVideoData(); if (old === '新しい曲' && vd && vd.title && s.title === old) { s.title = vd.title.slice(0, 100); $('head').textContent = '作っています：' + s.title; }
          step('曲を聞いています', d ? t / d : 0, Math.floor(t / 60) + ' 分 ' + Math.floor(t % 60) + ' 秒' + (d ? ' ／ ' + Math.floor(d / 60) + ' 分 ' + Math.floor(d % 60) + ' 秒' : '') + '。このタブを開いたままにしてください。'); if (d > 900) return done(() => ng(new Error('長すぎます（15分まで）。1曲だけの動画を選んでください。')));
        }, 100);
      }).then(() => parts); alive(j);
      const len = all.reduce((m, [p, d]) => Math.max(m, p + d[0].reduce((q, x) => q + x.length, 0)), 0); if (len < rate * 10) throw new Error('曲を聞けた時間が短すぎます。もう一度お試しください。'); if (peak < 0.001) throw new Error('動画の音が届いていません。共有の画面で「音声も共有」を入れて、もう一度お試しください。');
      let pcm = [new Float32Array(len), new Float32Array(len)]; for (const [p, d] of all) for (let c = 0; c < 2; c++) { let q = p; for (const x of d[c]) { pcm[c].set(x, q); q += x.length; } } parts.length = 0;
      $('stage').hidden = true; pcm = (await S.resample(pcm, rate, S.SR)).map(x => x.slice()); alive(j); await build(pcm, j, false); if (add) songs.push(song);
    });
  }
  $('goMake').onclick = $('reMake').onclick = () => { if (song.ref) fromTube(false); };
  function songView() {
    $('fTitle').value = song.title; $('fRange').value = song.range;
    $('fRef').value = song.ref ? 'https://youtu.be/' + song.ref : ''; $('fKar').value = song.kar ? 'https://youtu.be/' + song.kar : '';
    refresh();
  }
  function refresh() {
    const n = song.notes.length;
    const tube = !song.snd; $('goSing').hidden = !n; $('goMake').hidden = !!n || !song.ref; $('goEdit').disabled = $('exp').disabled = $('goQr').disabled = !n; $('goQr').hidden = !tube; $('giveInfo').textContent = tube ? 'スマホのカメラで写すだけで、曲が入ります。' : '音の入った曲は大きいので、ファイルで渡します。スマホで同じ音のファイルを選んで作ることもできます。'; $('fit').hidden = !n || !tube; $('reMake').hidden = !tube || !song.ref || !n; $('goRec').hidden = !tube; document.querySelectorAll('.ytOnly').forEach(e => e.hidden = !tube); $('goTap').hidden = !(song.kar || song.ref);
    $('state').textContent = n ? 'お手本：' + n + ' 音' : song.ref ? '動画を1回、終わりまで流してお手本を作ります（PC の Chrome）。共有の画面でこのタブを選び、音声の共有を入れてください。' : '「細かい設定」でお手本の動画の URL を入れてください。';
    $('vOff').textContent = (song.offset > 0 ? '+' : '') + song.offset.toFixed(1) + ' 秒'; $('vKey').textContent = (song.key > 0 ? '+' : '') + song.key;
    $('hist').hidden = !song.hist.length; $('histList').textContent = song.hist.slice().reverse().map(h => h.d + '　' + h.p + ' 点').join(' ／ ');
  }
  $('fTitle').onchange = e => { song.title = e.target.value.trim() || '名前のない曲'; $('head').textContent = song.title; save(); };
  $('fRange').onchange = e => { song.range = e.target.value; save(); };
  for (const [f, k] of [['fRef', 'ref'], ['fKar', 'kar']]) $(f).onchange = e => {
    const v = e.target.value.trim(), id = C.ytId(v);
    if (v && !id) say('YouTube の動画の URL として読めませんでした。');
    song[k] = id; if (k === 'kar') { song.offset = 0; song.key = 0; } save(); refresh();
  };
  document.querySelectorAll('[data-off]').forEach(b => b.onclick = () => { song.offset = +(song.offset + +b.dataset.off).toFixed(2); save(); refresh(); });
  document.querySelectorAll('[data-key]').forEach(b => b.onclick = () => { song.key = Math.max(-12, Math.min(12, song.key + +b.dataset.key)); save(); refresh(); });
  $('del').onclick = () => { if (confirm('「' + song.title + '」を消しますか。お手本と点数も消えます。')) { songs = songs.filter(s => s !== song); if (song.snd) S.del(song.id).catch(() => { }); save(); show('home'); } };
  $('goSing').onclick = () => { from = 0; $('vol').value = 0; show('sing'); }; $('goRec').onclick = () => show('rec'); $('goEdit').onclick = () => show('edit'); $('goTap').onclick = () => show('tap');

  // ---- QR コードで渡す・受け取る（YouTube の曲だけ。点数は入れない） ----
  let qr = [], qi = 0, cam = null;
  $('goQr').onclick = () => show('qr');
  async function qrView() { qr = []; $('qrNav').hidden = true; $('qrInfo').textContent = '用意しています。'; const s = song; try { const l = await Share.links(s); if (screen !== 'qr' || song !== s) return; qr = l; qi = 0; qrDraw(); } catch (e) { $('qrInfo').textContent = 'QR コードを作れませんでした。「ファイルで渡す」をお使いください。'; } }
  function qrDraw() {
    Share.draw($('cQr'), qr[qi]); const n = qr.length; $('qrNav').hidden = n < 2; $('qrPrev').disabled = !qi; $('qrNext').disabled = qi === n - 1;
    $('qrInfo').textContent = 'スマホのカメラで写し、出てきたリンクを開くと、この曲が入ります。' + (n > 1 ? '長い曲なので ' + n + ' 枚あります。いまは ' + (qi + 1) + ' 枚目です。順に全部読んでください。' : '');
  }
  $('qrPrev').onclick = () => { qi--; qrDraw(); }; $('qrNext').onclick = () => { qi++; qrDraw(); };
  // 読めたら true。何枚かに分かれているときは、残りを知らせる
  async function receive(text) {
    let r; try { r = await Share.take(text); } catch (e) { say(e.message); return false; } if (!r) return false;
    if (r.left) { const m = r.n + ' 枚のうち ' + (r.n - r.left.length) + ' 枚を読みました。次は ' + r.left[0] + ' 枚目です。'; if (screen === 'scan') $('scInfo').textContent = m; else say(m); return false; }
    enter(clean(Object.assign({}, r.song, { id: '' }))); return true;
  }
  function enter(s) {
    halt(); sync(); undo = null; const same = songs.filter(x => !x.snd && x.ref && x.ref === s.ref), old = same.find(x => x.title === s.title) || same[0], key = x => JSON.stringify([x.notes, x.kar, x.offset, x.key]); let m = '「' + s.title + '」が入りました。「歌って採点する」で歌えます。';
    if (!old) { songs.push(s); song = s; }
    else { song = old; if (key(old) === key(s)) m = 'この曲は、もう入っています。'; else if (!old.notes.length || confirm('「' + old.title + '」は、もう入っています。新しいお手本に入れかえますか。点数は残ります。')) for (const k of ['title', 'kar', 'range', 'offset', 'key', 'notes']) old[k] = s[k]; else m = '入れかえませんでした。'; }
    save(); show('song'); say(m);
  }
  function arrive() { const h = location.hash; if (!h.startsWith('#q=')) return; history.replaceState(null, '', location.pathname + location.search); receive(h); }
  if (window.BarcodeDetector) BarcodeDetector.getSupportedFormats().then(f => { $('goScan').hidden = !f.includes('qr_code'); }).catch(() => { });
  $('goScan').onclick = () => show('scan');
  function camStop() { if (cam) { const c = cam; cam = null; c.getTracks().forEach(t => t.stop()); $('cam').srcObject = null; } }
  async function scanView() {
    const v = $('cam'); $('scInfo').textContent = 'PC の画面の QR コードを、枠いっぱいに写してください。'; let st;
    try { st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } }); } catch (e) { $('scInfo').textContent = 'カメラを使えませんでした。ブラウザの設定で許可するか、スマホのふつうのカメラで QR コードを写してください。'; return; }
    if (screen !== 'scan') return st.getTracks().forEach(t => t.stop()); cam = st; v.srcObject = st; try { await v.play(); } catch (e) { }
    const det = new BarcodeDetector({ formats: ['qr_code'] }); let last = '';
    while (cam === st) { let cs = []; try { cs = await det.detect(v); } catch (e) { } if (cam !== st) return; for (const c of cs) if (c.rawValue !== last) { last = c.rawValue; if (await receive(last)) return; } await new Promise(r => setTimeout(r, 120)); }
  }

  // 家族に送る・受け取る（点数は入れない）
  $('exp').onclick = async () => {
    const o = Object.assign({}, song, { hist: [], id: undefined }); if (song.snd) { try { const r = await S.get(song.id); if (!r) throw new Error('この端末に、この曲の音がありません。'); const a = document.createElement('a'); a.href = URL.createObjectURL(S.join(o, r)); a.download = song.title.replace(/[\\/:*?"<>|]/g, '_') + '.uta'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); say('ダウンロードに「' + a.download + '」を作りました。スマホに送り、「できあがった曲のファイルを読み込む」で開きます。'); } catch (e) { say(e.message); } return; }
    const f = new File([JSON.stringify({ utasaiten: 1, song: o })], song.title.replace(/[\\/:*?"<>|]/g, '_') + '.txt', { type: 'text/plain' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: song.title }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('imp').onclick = () => $('file').click();
  $('file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const u = await S.split(f); if (u) { const s = clean(Object.assign({}, u.song, { id: '', snd: true })); await S.put(s.id, u.snd); songs.push(s); save(); home(); return say('「' + s.title + '」を読み込みました。'); } } catch (x) { return say(x.message || '読み込めませんでした。'); }
    try { // 1曲（song）でも、何曲かまとめたもの（songs）でも読む
      const o = JSON.parse(await f.text()); if (!o.utasaiten) throw 0;
      const got = (Array.isArray(o.songs) ? o.songs : [o.song]).map(x => clean(x && Object.assign({}, x, { id: '' }))).filter(Boolean); if (!got.length) throw 0;
      songs.push(...got); save(); home(); say(got.length > 1 ? got.length + ' 曲を読み込みました。' : '「' + got[0].title + '」を読み込みました。');
    }
    catch (x) { say('このアプリの曲のファイルではないようです。'); }
  };

  // ---- お手本を作る ----
  const canTab = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad/.test(navigator.userAgent);
  let cand = [], recT = 0, kind = 'tab', heard = false;
  function recView() {
    const can = canTab();
    $('src').value = can ? 'tab' : 'mic'; $('src').options[0].disabled = !can; $('other').checked = !song.ref;
    recHelp(); $('recGo').textContent = '始める'; $('recState').textContent = song.notes.length ? '録り直した所だけ、前のお手本と入れ替わります。' : ''; draw($('cRec'), 0, {});
  }
  function recHelp() {
    const o = $('other').checked; cue(o ? '' : song.ref);
    $('srcHelp').textContent = {
      tab: o ? '別のウィンドウで動画を開き、頭で止めておきます。「始める」を押して、共有の画面でその動画のタブを選び、音声の共有を入れてから、動画を再生します。このウィンドウは隠さず、横に並べてください。' : '「始める」を押すと共有の画面が出ます。このタブを選び、音声の共有を入れてください。',
      mic: 'イヤホンを外し、静かな所で音量を上げて流します。伴奏の音を拾いやすいので、あとで「お手本を直す」で確かめてください。',
      voice: 'イヤホンで PV を聞きながら歌うと、その歌がお手本になります。うまく読み取れなかった所だけを歌って直すこともできます。'
    }[$('src').value] + (o ? '' : ' 途中から録り直すときは、先に動画をその場所まで進めておきます。');
  }
  $('src').onchange = $('other').onchange = recHelp;
  $('recGo').onclick = async () => {
    if (timer) return recStop();
    const other = $('other').checked; kind = $('src').value;
    if (!other && (!song.ref || !player || ytErr)) return say('お手本の動画を再生できません。曲の設定で URL を入れるか、「別の場所で再生する」を選んでください。');
    const at = other ? 0 : Math.max(0, player.getCurrentTime() || 0);
    try { await openInput(kind); } catch (e) { return inputError(e); }
    if (screen !== 'rec') return closeInput();
    cand = []; heard = !other; if (!other) clock.start('yt', at);
    onEnd = recStop; inp.st.getTracks().forEach(t => t.onended = () => { if (timer) recStop(); });
    $('recGo').textContent = '終わる'; timer = setInterval(recTick, 40);
  };
  function recTick() {
    const lv = inp.read(); $('lvl').style.width = Math.min(100, lv * 400) + '%';
    if (!heard) { $('recState').textContent = '音が鳴るのを待っています。'; if (lv > 0.004) { heard = true; clock.start('free', 0); } return; }
    const t = clock.now(); if (isNaN(t)) return;
    recT = t; const i = Math.round((t - inp.n / 2 / ctx.sampleRate) * FPS); if (i < 0 || cand[i]) return;
    if (kind === 'voice') { const v = C.voicePitch(inp.mid, ctx.sampleRate).midi; cand[i] = isNaN(v) ? [] : [[v, 1]]; }
    else { const r = RANGE[song.range]; cand[i] = C.candidates(inp.mid, kind === 'tab' ? inp.side : null, ctx.sampleRate, r[0], r[1]); }
    $('recState').textContent = Math.floor(t / 60) + ' 分 ' + Math.floor(t % 60) + ' 秒まで読み取り中。曲の終わりまで流してください。';
    if (i % 3 === 0) { // 途中の様子（仮）
      const keep = song.notes; song.notes = cand.reduce((a, c, k) => (k > i - 120 && c && c.length && a.push([k / FPS, 1 / FPS, c[0][0]]), a), []); draw($('cRec'), t, { at: 0.9 }); song.notes = keep;
    }
  }
  function recStop() {
    const got = cand, idx = Object.keys(got).map(Number); halt(); $('recGo').textContent = '始める';
    if (idx.length < FPS * 2) return $('recState').textContent = '読み取れた時間が短すぎます。もう一度お試しください。';
    const a = idx[0], b = idx[idx.length - 1], fr = []; for (let i = a; i <= b; i++) fr.push(got[i] || got[i - 1] || []);
    let ns = C.toNotes(C.track(fr), a / FPS);
    if (!ns.length) return $('recState').textContent = '旋律を読み取れませんでした。音量と、音の取り方を確かめてください。';
    const s = a / FPS, e = b / FPS; undo = song.notes;
    song.notes = song.notes.filter(n => n[0] + n[1] <= s || n[0] >= e).concat(ns).sort((x, y) => x[0] - y[0]); save();
    show('edit'); say(ns.length + ' 音を読み取りました。「聞く」で確かめ、違う所を直してください。');
  }

  // ---- お手本を直す ----
  let et = 0, sel = null, ranging = false, undo = null, view = null, marks = null, mFrom = 0, holding = false;
  function editView() { cue(song.snd ? '' : song.ref); if (song.snd) { $('vol').value = 100; loadSound().catch(e => say(e.message)); } sel = null; ranging = false; marks = null; et = song.notes.length ? song.notes[0][0] : 0; editDraw(); }
  // 押していた間 [始まり, 終わり] に、長さの4割より多く重なる音を歌とみなす。押し始めは少し遅れるので、その分さかのぼる
  function kept(n, m) { return m.reduce((s, x) => s + Math.max(0, Math.min(n[0] + n[1], x[1] - 0.1) - Math.max(n[0], x[0] - 0.35)), 0) > n[1] * 0.4; }
  function markEnd() {
    const m = marks, s = mFrom, e = et; if (!m) return; marks = null; holding = false; editStop();
    if (!m.length) return say('ボタンが押されなかったので、何も消していません。');
    const all = song.notes, ns = all.filter(n => n[0] < s || n[0] + n[1] / 2 > e || kept(n, m)); if (!ns.length) return say('残る音がなくなるので、何も消していません。');
    undo = all; song.notes = ns; save(); et = ns[0][0]; editDraw(); say('歌の所だけ残し、' + (all.length - ns.length) + ' 音を消しました。違っていたら「元に戻す」で戻せます。');
  }
  $('eMark').onclick = () => {
    if (marks) return markEnd();
    if (timer) editStop(); audio(); const v = song.ref && player && !ytErr; sel = null; ranging = false; mFrom = Math.max(0, et - 2); et = mFrom; marks = []; holding = false;
    clock.start(v ? 'yt' : song.snd && bufs && bufs.id === song.id ? 'snd' : 'free', mFrom); onEnd = markEnd;
    timer = setInterval(() => {
      const t = clock.now(); if (isNaN(t)) return; et = t; if (holding) marks[marks.length - 1][1] = t; if (!v) tone(noteAt(t));
      const l = song.notes[song.notes.length - 1]; if (t > l[0] + l[1] + 1) return markEnd(); editDraw();
    }, 40); editDraw(); $('eHold').focus();
  };
  const press = e => { e.preventDefault(); const t = clock.now(); if (!marks || holding || isNaN(t)) return; marks.push([t, t]); holding = true; $('eHold').classList.add('on'); };
  const release = () => { holding = false; $('eHold').classList.remove('on'); };
  $('eHold').onpointerdown = e => { try { $('eHold').setPointerCapture(e.pointerId); } catch (x) { } press(e); $('eHold').focus(); };
  $('eHold').onpointerup = $('eHold').onpointercancel = $('eHold').onblur = release; $('eHold').oncontextmenu = e => e.preventDefault();
  $('eHold').onkeydown = e => { if (e.key === ' ' || e.key === 'Enter') press(e); }; $('eHold').onkeyup = release;
  function editDraw() {
    $('eNorm').hidden = !!marks; $('eHold').hidden = !marks; $('eMark').textContent = marks ? 'ここで終わる' : 'いまの位置から始める';
    $('mInfo').textContent = marks ? '声が聞こえている間だけ、下のボタン（またはスペースキー）を押し続けます。緑が残る音、暗い色が消える音です。' : '前奏・間奏や歌の合間に拾った伴奏の音を、まとめて消します。動画を聞きながら、声が聞こえる間だけボタンを押し続けます。途中で終われば、そこまでの分だけ直します。';
    view = draw($('cEdit'), et, { at: marks ? 0.5 : 0.2, span: 8, sel, marks, from: mFrom }); $('ePlay').textContent = timer ? '止める' : '聞く'; $('eRange').classList.toggle('on', ranging);
    $('eInfo').textContent = ranging ? '範囲の終わりの音を押してください。' : sel ? (sel[1] - sel[0] + 1) + ' 音を選んでいます。' : '音（青い棒）を押して選びます。間奏の楽器を拾った音は「範囲で選ぶ」でまとめて消せます。';
    $('eUndo').disabled = !undo;
  }
  function editStop() { clearInterval(timer); timer = 0; clock.stop(); hush(); editDraw(); }
  $('ePlay').onclick = () => {
    if (timer) return editStop();
    audio(); const v = $('eVideo').checked && song.ref && player && !ytErr; clock.start(v ? 'yt' : $('eVideo').checked && song.snd && bufs && bufs.id === song.id ? 'snd' : 'free', et); onEnd = editStop;
    timer = setInterval(() => { const t = clock.now(); if (isNaN(t)) return tone(NaN); et = t; tone(noteAt(t)); const l = song.notes[song.notes.length - 1]; if (!v && (!l || t > l[0] + l[1] + 1)) return editStop(); editDraw(); }, 40); editDraw();
  };
  const go = d => { if (timer) editStop(); et = Math.max(0, et + d); editDraw(); };
  $('ePrev').onclick = () => go(-6); $('eNext').onclick = () => go(6);
  $('cEdit').onclick = e => {
    if (marks) return; if (timer) editStop(); const r = $('cEdit').getBoundingClientRect(), k = view.hit(e.clientX - r.left, e.clientY - r.top);
    if (k < 0) { if (!ranging) sel = null; } else if (ranging && sel) { sel = [Math.min(sel[0], k), Math.max(sel[1], k)]; ranging = false; }
    else { sel = [k, k]; const n = song.notes[k]; tone(n[2]); setTimeout(() => { if (!timer) hush(); }, 350); }
    editDraw();
  };
  $('eRange').onclick = () => { if (!sel) return say('先に、範囲の始まりの音を押してください。'); ranging = !ranging; editDraw(); };
  const change = f => { if (!sel) return say('先に、直す音を押して選んでください。'); undo = song.notes; f(); save(); editDraw(); };
  document.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => change(() => { song.notes = song.notes.map((n, i) => i >= sel[0] && i <= sel[1] ? [n[0], n[1], Math.max(21, Math.min(109, n[2] + +b.dataset.mv))] : n); }));
  $('eDel').onclick = () => change(() => { song.notes = song.notes.filter((n, i) => i < sel[0] || i > sel[1]); sel = null; ranging = false; });
  $('eUndo').onclick = () => { if (undo) { [song.notes, undo] = [undo, song.notes]; sel = null; save(); editDraw(); } };

  // ---- 歌い出しを合わせる ----
  function tapView() {
    cue(song.kar || song.ref); $('autoCard').hidden = !canTab(); $('tapAuto').textContent = '自動で合わせる'; $('autoInfo').textContent = '歌うときの動画をはじめから約75秒流し、お手本と音を照らして合わせます。共有の画面でこのタブを選び、音声の共有を入れてください。';
    $('tapInfo').textContent = '手で合わせるとき：動画を再生し、お手本の初めの音（いちばん初めの青い棒）の瞬間に下のボタンを押します。細かいずれは、前の画面の − ＋ で直せます。'; tapReady();
  }
  function tapReady() { clock.mode = 'yt'; clock.last = -1; clock.run = true; }
  let ac = [];
  $('tapAuto').onclick = async () => {
    if (timer) return autoStop();
    if (!player || ytErr) return say('動画の準備ができていません。少し待ってからもう一度押してください。');
    $('other').checked = false;
    try { await openInput('tab'); } catch (e) { return inputError(e); }
    if (screen !== 'tap') return closeInput();
    ac = []; clock.start('yt', 0); onEnd = autoStop; inp.st.getTracks().forEach(t => t.onended = () => { if (timer) autoStop(); }); $('tapAuto').textContent = 'ここまでで合わせる';
    timer = setInterval(() => {
      inp.read(); const t = clock.now(); if (isNaN(t)) return;
      const i = Math.round((t - inp.n / 2 / ctx.sampleRate) * FPS), r = RANGE[song.range]; if (i < 0 || ac[i]) return;
      ac[i] = C.candidates(inp.mid, inp.side, ctx.sampleRate, r[0], r[1]); $('autoInfo').textContent = '聞いています … ' + Math.floor(t) + ' 秒（75秒で終わります）'; if (t > 75) autoStop();
    }, 40);
  };
  function autoStop() {
    const got = ac, n = got.length; halt(); tapReady(); $('tapAuto').textContent = '自動で合わせる';
    if (n < 20 * FPS) return $('autoInfo').textContent = '聞いた時間が短すぎます。歌の入った所まで、20秒より長く流してください。';
    const r = C.align(song.notes, C.track(Array.from({ length: n }, (_, i) => got[i] || got[i - 1] || [])));
    if (!r.sure) return $('autoInfo').textContent = '自動では、はっきり合う所を見つけられませんでした。下のボタンで合わせてください（いちばん近いのは ' + r.offset.toFixed(1) + ' 秒）。';
    song.offset = r.offset; song.key = r.key; save(); show('song'); say('お手本を ' + Math.abs(r.offset).toFixed(1) + ' 秒' + (r.offset < 0 ? '早め' : '遅らせ') + 'て合わせました。' + (r.key ? 'キーの差は ' + (r.key > 0 ? '+' : '') + r.key + ' です。' : ''));
  }
  $('tapNow').onclick = () => { const t = player ? clock.now() : NaN; if (isNaN(t)) return say('動画を再生してから押してください。'); song.offset = +(t - 0.1 - song.notes[0][0]).toFixed(2); save(); show('song'); say('歌い出しを ' + t.toFixed(1) + ' 秒に合わせました。'); };

  // ---- 歌う ----
  const FINE = { easy: 0.32, mid: 0.2, raw: 0 }; let look = { fine: 'mid', move: 'page', fx: true };
  try { const v = JSON.parse(localStorage.getItem('utasaiten.look')); if (v) look = { fine: v.fine in FINE ? v.fine : 'mid', move: v.move === 'flow' ? 'flow' : 'page', fx: v.fx !== false }; } catch (e) { }
  let sung = [], from = 0, bars = [], F = null, bar = null, count = {};
  function lookSet() { $('vFine').value = look.fine; $('vMove').value = look.move; $('vFx').checked = look.fx; }
  $('vFine').onchange = $('vMove').onchange = $('vFx').onchange = () => { look = { fine: $('vFine').value, move: $('vMove').value, fx: $('vFx').checked }; try { localStorage.setItem('utasaiten.look', JSON.stringify(look)); } catch (e) { } if (!timer) prep(); };
  function prep() { bars = C.tidy(song.notes, FINE[look.fine]); if (!bars.length) bars = song.notes; bar = bar || new PitchBar($('cSing')); bar.reset(bars, song.notes, song.key); bar.lag = song.lag; count = {}; chips(); requestAnimationFrame(() => { if (screen === 'sing' && !timer) bar.draw(Math.max(from, bars[0][0] - 0.6), { flow: look.move === 'flow', fx: false }); }); }
  function chips() { const d = $('waza'); d.textContent = ''; for (const k in WAZA) { const e = document.createElement('span'); e.className = 'chip' + (count[k] ? ' got' : ''); e.style.setProperty('--c', WAZA[k][1]); e.textContent = WAZA[k][0] + ' ' + (k === 'vib' ? (count[k] || 0).toFixed(1) + '秒' : count[k] || 0); d.append(e); } }
  function singView() {
    const id = song.snd ? '' : song.kar || song.ref; cue(id); sung = []; $('live').textContent = ''; $('volBox').hidden = !song.snd; $('guide').checked = !id && !song.snd; $('singGo').disabled = $('fMic').disabled = false; $('singEnd').disabled = true; $('vFine').disabled = false; micList();
    $('singState').textContent = (id && !song.kar ? '動画の歌声がマイクに入らないよう、必ずイヤホンで聞いてください。' : '') + 'お手本の歌声の高さがバーで出ます。合っていればバーが金色に埋まり、外れると赤い棒が、外れた高さに出ます。1オクターブ違いは正解です。'; lookSet(); prep(); $('lvl2').style.width = 0;
  }
  $('singGo').onclick = () => startSing(false);
  // playing：動画の再生ボタンで始まったとき。頭に戻さず、いまの所から採点する
  async function startSing(playing) {
    const id = song.snd ? '' : song.kar || song.ref; if (id && (!player || ytErr)) return say('動画の準備ができていません。少し待ってからもう一度押してください。');
    tryStop(); $('singGo').disabled = $('fMic').disabled = true;
    try { if (song.snd) { say('曲を用意しています。'); await loadSound(); $('msg').hidden = true; } if (screen !== 'sing') return; $('live').style.color = 'var(--sub)'; $('live').textContent = 'マイクの許可を待っています。画面の上に問いが出ていたら「許可」を押してください。'; await openInput('sing'); $('live').textContent = ''; } catch (e) { $('singGo').disabled = $('fMic').disabled = false; $('live').textContent = 'マイクが使えないため、採点を始められません。'; return inputError(e); }
    if (screen !== 'sing') return closeInput();
    prep(); $('vFine').disabled = true; F = { t: [], p: [], r: [] }; sung = bar.sung; const off = id ? song.offset : 0; if (playing && id) { from = Math.max(0, player.getCurrentTime() - off); tapReady(); } else clock.start(song.snd ? 'snd' : id ? 'yt' : 'free', Math.max(0, from + off)); const begin = from; from = 0; onEnd = finish; $('singEnd').disabled = false;
    const l = bars[bars.length - 1], end = l[0] + l[1] + 1.5, spk = $('out').value === 'spk', rest = [], W = 2560, sr = ctx.sampleRate, barAt = t => { const k = bar.at[Math.round(t * FPS)]; return k === undefined ? NaN : bars[k][2]; };
    let gate = 0.003, lt = 0, ls = [], heard = 0, wk = 0, lagT = 0, lastT = begin; while (wk < bars.length && bars[wk][0] + bars[wk][1] < begin) wk++;
    const tick = now => {
      const t = clock.now() - off; if (isNaN(t)) { if ($('guide').checked) tone(NaN); return; }
      if (now - heard >= 11) { // 1秒に60回ほど声を読む。技術を見分けるには細かさがいる
        heard = now; const lv = inp.read(), mt = t - W / 2 / sr, tr = mt - song.lag, ref = barAt(tr); $('lvl2').style.width = Math.min(100, lv * 400) + '%';
        let v = C.voicePitch(inp.mid.subarray(inp.n - W), sr, gate).midi;
        // お手本が休みの所の音量を「声でない音」とみて、それより小さい音は声に数えない
        if (isNaN(ref) && isNaN(barAt(tr - 0.4)) && isNaN(barAt(tr + 0.4))) { rest.push(lv); if (rest.length > 240) rest.shift(); if (rest.length % 20 === 0) gate = Math.min(0.02, Math.max(0.003, C.median(rest) * 1.4)); }
        // スピーカーのとき、お手本と違い、伴奏と同じ高さの音は、回りこんだ伴奏とみて捨てる
        if (spk && !isNaN(v) && song.bg) { const b = song.bg.charCodeAt(Math.round(tr * FPS)) || 32; if (b > 32 && Math.abs(C.fold(v - b - song.key)) < 0.5 && (isNaN(ref) || Math.abs(C.fold(v - ref - song.key)) > 0.8)) v = NaN; }
        if (mt < lastT - 0.3) { while (F.t.length && F.t[F.t.length - 1] >= mt) { F.t.pop(); F.p.pop(); F.r.pop(); } sung.length = Math.max(0, Math.min(sung.length, Math.floor(mt * FPS))); while (wk > 0 && bars[wk - 1][0] + bars[wk - 1][1] > mt) wk--; } // 動画を巻きもどしたとき
        if (mt >= 0 && (!F.t.length || mt > F.t[F.t.length - 1])) { F.t.push(mt); F.p.push(v); F.r.push(lv); lastT = mt; const i = Math.floor(mt * FPS); for (let q = Math.max(0, i - 3); q <= i; q++) { const c = C.cellPitch(F, q); if (c !== undefined) sung[q] = c; } }
        if (!isNaN(ref) && !isNaN(v)) { ls.push(C.fold(v - ref - song.key)); if (ls.length > 20) ls.shift(); } else if (isNaN(v)) ls = [];
        for (; wk < bars.length && tr > bars[wk][0] + bars[wk][1] + 0.5; wk++) for (const w of C.techOf(bars, wk, F, song.lag, song.key)) { count[w.type] = (count[w.type] || 0) + (w.sec || 1); bar.waza(w.type, w.end, wk); chips(); }
        if (now - lagT > 4000) { lagT = now; const q = C.findLag(bars, sung, song.key); if (q.on > 6 * FPS && q.best > q.on * 0.55) { song.lag += (q.lag / FPS - song.lag) * 0.5; bar.lag = song.lag; } } // マイクの遅れに、歌いながら合わせていく
      }
      if (now - lt > 250) { lt = now; const m = ls.length > 8 ? C.median(ls) : NaN, g = Math.abs(m) <= 0.6; $('live').textContent = isNaN(m) ? '' : g ? '合っています' : m > 0 ? '高い　少し下げて' : '低い　少し上げて'; $('live').style.color = g ? 'var(--ok)' : 'var(--accent)'; }
      if ($('guide').checked) tone(noteAt(t) + song.key); else hush();
      bar.draw(t, { run: true, flow: look.move === 'flow', fx: look.fx });
      if (t > end) finish();
    };
    const me = timer = setInterval(() => { }, 3.6e6), loop = n => { if (timer !== me) return; tick(n); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  $('singEnd').onclick = () => finish();
  // 基礎点（94点満点）＋ 技術の加点（10点まで）
  function judge() {
    const r0 = C.score(bars, sung, song.key, song.notes), ev = C.techniques(bars, F, r0.lag, song.key); if (!r0.ok) return r0;
    const r = C.score(bars, C.sungFrom(F, ev, bars, r0.lag, song.key), song.key, song.notes); if (!r.ok) return r;
    r.b = C.bonus(ev, C.dynamics(bars, F, r.lag), r.rate); r.main = r.base * 0.94; r.total = Math.min(100, Math.round((r.main + r.b.p) * 1000) / 1000); r.combo = bar.best; return r;
  }
  function finish() {
    if (screen !== 'sing' || !timer || !F) return;
    const r = judge(); halt();
    if (!r.ok) { singView(); return say('歌声がほとんど聞き取れませんでした。マイクの許可と、口元との距離を確かめてください。'); }
    const old = Math.max(0, ...song.hist.map(h => h.p)); song.lag = r.lag; const d = new Date(); song.hist.push({ d: (d.getMonth() + 1) + '/' + d.getDate(), p: r.total }); song.hist = song.hist.slice(-20); save();
    result(r, old);
  }
  function result(r, old) {
    show('res'); const b = $('rBars'); b.textContent = '';
    const T = $('rTotal'), t0 = performance.now(), quick = !look.fx || matchMedia('(prefers-reduced-motion: reduce)').matches, up = () => { const u = quick ? 1 : Math.min(1, (performance.now() - t0) / 1600); T.textContent = (r.total * (1 - Math.pow(1 - u, 4))).toFixed(3); if (u < 1 && screen === 'res') requestAnimationFrame(up); else T.textContent = r.total.toFixed(3); }; up();
    $('rBest').textContent = old && r.total > old ? '自己最高！（前は ' + old + ' 点）' : ''; $('rSum').textContent = '基礎点 ' + r.main.toFixed(1) + ' ＋ 技術 ' + r.b.p.toFixed(1);
    for (const [n, v] of [['音程', r.pitch], ['リズム', r.rhythm], ['安定', r.steady], ['抑揚', Math.round(100 * r.b.dyn)]]) {
      const e = document.createElement('div'); e.className = 'bar'; e.innerHTML = '<span></span><div class="meter"><i></i></div><b></b>';
      e.children[0].textContent = n; e.querySelector('i').style.width = v + '%'; e.children[2].textContent = v; b.append(e);
    }
    const z = $('rWaza'); z.textContent = ''; for (const k in WAZA) { const q = r.b.by[k], e = document.createElement('span'); e.className = 'chip' + (q.n ? ' got' : ''); e.style.setProperty('--c', WAZA[k][1]); e.textContent = q.name + ' ' + q.n + '回' + (k === 'vib' && q.n ? '・' + q.sec.toFixed(1) + '秒' : ''); z.append(e); }
    $('rNote').textContent = 'お手本の ' + r.cover + '% の所で声が出ていました。続けて合ったバーは最高 ' + r.combo + ' 本です。基礎点は94点満点（音程70・リズム20・安定10 の重み）、技術の加点は10点までです。';
    const k = $('rKey'); k.textContent = '';
    if (r.keyHint) {
      const p = document.createElement('p'), x = document.createElement('button'), hint = r.keyHint;
      p.textContent = '全体に半音 ' + Math.abs(hint) + ' つ分' + (hint > 0 ? '高く' : '低く') + '歌っています。歌うときの動画のキーがお手本と違うなら、設定を合わせてください。'; x.textContent = 'キーの差を合わせて採点し直す';
      x.onclick = () => { song.key += hint; const q = judge(); if (q.ok) { song.hist[song.hist.length - 1].p = q.total; save(); result(q, 0); } }; k.append(p, x);
    }
    const l = $('rList'); l.textContent = ''; const bad = r.phrases.filter(p => p.score < 85).sort((a, c) => a.score - c.score).slice(0, 5);
    if (!bad.length) l.textContent = '大きく外れた所はありません。';
    for (const p of bad) {
      const e = document.createElement('div'), s = document.createElement('span'), x = document.createElement('button'); e.className = 'ph';
      const m = p.start + (!song.snd && (song.kar || song.ref) ? song.offset : 0);
      s.textContent = Math.floor(m / 60) + ':' + String(Math.floor(m % 60)).padStart(2, '0') + ' から　' + p.score + ' 点　' + (p.cover < 0.5 ? '声が出ていない所が多い' : p.dev > 0.3 ? '高めに外れている' : p.dev < -0.3 ? '低めに外れている' : '音の上下がずれている');
      x.textContent = 'ここから歌う'; x.onclick = () => { from = Math.max(0, p.start - 3); show('sing'); }; e.append(s, x); l.append(e);
    }
  }  $('again').onclick = () => { from = 0; show('sing'); };
  addEventListener('pagehide', () => { try { if (localStorage.getItem(KEY) === seen) save(); } catch (e) { } }); addEventListener('storage', sync); document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  addEventListener('resize', () => { if (screen === 'edit') editDraw(); });
  show('home'); arrive(); addEventListener('hashchange', arrive);
})();
