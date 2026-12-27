(function () {
  'use strict';
  const C = Core, FPS = C.FPS, $ = id => document.getElementById(id), KEY = 'utasaiten.songs';
  const RANGE = { male: [43, 72], female: [52, 82], wide: [45, 82] };
  let songs = load(), song = null, screen = 'home', msgT = 0;

  // ---- 保存 ----
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(s)) return s.map(clean).filter(Boolean); } catch (e) { }
    return [clean({ title: 'ふるさと（練習用の見本・動画なし）', notes: C.demo() })];
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(songs)); } catch (e) { say('保存できませんでした。端末の空きを確かめてください。'); } }
  function clean(o) {
    if (!o || typeof o !== 'object') return null;
    const num = (v, d) => Number.isFinite(+v) ? +v : d;
    return {
      id: String(o.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), title: String(o.title || '名前のない曲').slice(0, 100),
      ref: C.ytId(o.ref), kar: C.ytId(o.kar), range: RANGE[o.range] ? o.range : 'male', offset: num(o.offset, 0), key: num(o.key, 0), lag: num(o.lag, 0.1),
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
            onStateChange: e => { if (e.data === 0 && onEnd) onEnd(); },
            onError: e => {
              ytErr = true;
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
    start(mode, at) { this.mode = mode; this.base = at || 0; this.t0 = performance.now(); this.last = -1; this.run = true; if (mode === 'yt') { player.seekTo(this.base, true); player.playVideo(); } },
    stop() { if (this.mode === 'yt' && this.run && player) player.pauseVideo(); this.run = false; },
    now() {
      if (!this.run) return NaN;
      const n = performance.now();
      if (this.mode !== 'yt') return this.base + (n - this.t0) / 1000;
      if (!player.getPlayerState || player.getPlayerState() !== 1) { this.last = -1; return NaN; }
      const c = player.getCurrentTime();
      if (c !== this.last) {
        const guess = this.last < 0 ? c : this.lt + (n - this.lp) / 1000;
        this.lt = Math.abs(guess - c) < 0.2 ? guess * 0.8 + c * 0.2 : c; this.last = c; this.lp = n;
      }
      return this.lt + Math.min(1, (n - this.lp) / 1000);
    }
  };

  // ---- 音の入口 ----
  let ctx = null, inp = null, osc = null, gain = null, lock = null;
  function audio() { ctx = ctx || new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); return ctx; }
  async function openInput(kind) {
    closeInput(); audio();
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let st;
    if (kind === 'tab') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('この端末では PV の音を直接読めません。PC の Chrome で行うか、ほかの取り方を選んでください。');
      st = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: Object.assign({ suppressLocalAudioPlayback: false }, raw), preferCurrentTab: !$('other').checked, selfBrowserSurface: 'include', systemAudio: 'include' });
      if (!st.getAudioTracks().length) { st.getTracks().forEach(t => t.stop()); throw new Error('音が共有されていません。共有の画面で「音声も共有」を入れてください。'); }
    } else {
      if (!navigator.mediaDevices) throw new Error('マイクは https の頁でだけ使えます。');
      st = await navigator.mediaDevices.getUserMedia({ audio: raw });
    }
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
  function halt() { clearInterval(timer); timer = 0; clock.stop(); closeInput(); hush(); onEnd = null; }
  function show(s) {
    halt(); screen = s;
    for (const e of document.querySelectorAll('main>section')) e.hidden = e.id !== 's-' + s;
    $('back').hidden = s === 'home';
    $('head').textContent = s === 'home' ? 'うたの採点' : ({ rec: 'お手本を作る：', edit: 'お手本を直す：', tap: '歌い出しを合わせる：', sing: '', res: '結果：' }[s] || '') + song.title;
    $('stage').hidden = true;
    ({ home, song: songView, rec: recView, edit: editView, tap: tapView, sing: singView, res: () => { } })[s]();
    scrollTo(0, 0);
  }
  $('back').onclick = () => { save(); show(screen === 'song' ? 'home' : 'song'); };

  function home() {
    const d = $('songs'); d.textContent = '';
    for (const s of songs) {
      const b = document.createElement('button'), t = document.createElement('b'), p = document.createElement('span'); b.className = 'song'; t.textContent = s.title;
      p.textContent = !s.notes.length ? 'お手本なし' : s.hist.length ? '最高 ' + Math.max(...s.hist.map(h => h.p)) + ' 点' : 'まだ歌っていない';
      b.append(t, p); b.onclick = () => { if (song !== s) undo = null; song = s; show('song'); }; d.append(b);
    }
    if (!songs.length) d.textContent = 'まだ曲がありません。';
  }
  $('add').onclick = () => { undo = null; song =clean({ title: '新しい曲' }); songs.push(song); save(); show('song'); $('fTitle').select(); };

  function songView() {
    $('fTitle').value = song.title; $('fRange').value = song.range;
    $('fRef').value = song.ref ? 'https://youtu.be/' + song.ref : ''; $('fKar').value = song.kar ? 'https://youtu.be/' + song.kar : '';
    refresh();
  }
  function refresh() {
    const n = song.notes.length;
    $('goSing').disabled = $('goEdit').disabled = $('exp').disabled = !n; $('fit').hidden = !n; $('goTap').hidden = !(song.kar || song.ref);
    $('state').textContent = n ? 'お手本：' + n + ' 音' : 'まずお手本を作ってください。お手本の動画の URL を入れて「お手本を作る」を押します。';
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
  $('del').onclick = () => { if (confirm('「' + song.title + '」を消しますか。お手本と点数も消えます。')) { songs = songs.filter(s => s !== song); save(); show('home'); } };
  $('goSing').onclick = () => show('sing'); $('goRec').onclick = () => show('rec'); $('goEdit').onclick = () => show('edit'); $('goTap').onclick = () => show('tap');

  // 家族に送る・受け取る（点数は入れない）
  $('exp').onclick = async () => {
    const o = Object.assign({}, song, { hist: [], id: undefined }), f = new File([JSON.stringify({ utasaiten: 1, song: o })], song.title.replace(/[\\/:*?"<>|]/g, '_') + '.txt', { type: 'text/plain' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: song.title }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('imp').onclick = () => $('file').click();
  $('file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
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
  function editView() { cue(song.ref); sel = null; ranging = false; marks = null; et = song.notes.length ? song.notes[0][0] : 0; editDraw(); }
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
    clock.start(v ? 'yt' : 'free', mFrom); onEnd = markEnd;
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
    audio(); const v = $('eVideo').checked && song.ref && player && !ytErr; clock.start(v ? 'yt' : 'free', et); onEnd = editStop;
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
  let sung = [], from = 0;
  function singView() {
    const id = song.kar || song.ref; cue(id); sung = []; $('guide').checked = !id; $('singGo').disabled = false; $('singEnd').disabled = true;
    $('singState').textContent = '青い棒がお手本、緑が合っている声、赤が外れている声です。1オクターブ違いは正解にします。'; draw($('cSing'), Math.max(0, from), { key: song.key }); $('lvl2').style.width = 0;
  }
  $('singGo').onclick = async () => {
    const id = song.kar || song.ref; if (id && (!player || ytErr)) return say('動画の準備ができていません。少し待ってからもう一度押してください。');
    $('singGo').disabled = true;
    try { await openInput('sing'); } catch (e) { $('singGo').disabled = false; return inputError(e); }
    if (screen !== 'sing') return closeInput();
    sung = []; const off = id ? song.offset : 0; clock.start(id ? 'yt' : 'free', Math.max(0, from + off)); from = 0; onEnd = finish; $('singEnd').disabled = false;
    const l = song.notes[song.notes.length - 1], end = l[0] + l[1] + 1.5; let pi = -1, pv = NaN;
    timer = setInterval(() => {
      const lv = inp.read(); $('lvl2').style.width = Math.min(100, lv * 400) + '%';
      const t = clock.now() - off; if (isNaN(t)) return tone(NaN);
      const i = Math.round((t - inp.n / 2 / ctx.sampleRate) * FPS), v = C.voicePitch(inp.mid, ctx.sampleRate).midi;
      if (i >= 0) { if (pi >= 0 && i === pi + 2) sung[i - 1] = pv; sung[i] = v; pi = i; pv = v; }
      if ($('guide').checked) tone(noteAt(t) + song.key); else hush();
      draw($('cSing'), t, { key: song.key, sung, lag: song.lag });
      if (t > end) finish();
    }, 40);
  };
  $('singEnd').onclick = () => finish();
  function finish() {
    if (screen !== 'sing' || !timer) return;
    const r = C.score(song.notes, sung, song.key); halt();
    if (!r.ok) { singView(); return say('歌声がほとんど聞き取れませんでした。マイクの許可と、口元との距離を確かめてください。'); }
    song.lag = r.lag; const d = new Date(); song.hist.push({ d: (d.getMonth() + 1) + '/' + d.getDate(), p: r.total }); song.hist = song.hist.slice(-20); save();
    result(r);
  }
  function result(r) {
    show('res'); $('rTotal').textContent = r.total; const b = $('rBars'); b.textContent = '';
    for (const [n, v] of [['音程', r.pitch], ['リズム', r.rhythm], ['安定', r.steady]]) {
      const e = document.createElement('div'); e.className = 'bar'; e.innerHTML = '<span></span><div class="meter"><i></i></div><b></b>';
      e.children[0].textContent = n; e.querySelector('i').style.width = v + '%'; e.children[2].textContent = v; b.append(e);
    }
    $('rNote').textContent = 'お手本の ' + r.cover + '% の所で声が出ていました。点は 音程70・リズム20・安定10 の重みです。';
    const k = $('rKey'); k.textContent = '';
    if (r.keyHint) {
      const p = document.createElement('p'), x = document.createElement('button'), hint = r.keyHint;
      p.textContent = '全体に半音 ' + Math.abs(hint) + ' つ分' + (hint > 0 ? '高く' : '低く') + '歌っています。歌うときの動画のキーがお手本と違うなら、設定を合わせてください。'; x.textContent = 'キーの差を合わせて採点し直す';
      x.onclick = () => { song.key += hint; const q = C.score(song.notes, sung, song.key); if (q.ok) { song.hist[song.hist.length - 1].p = q.total; save(); result(q); } }; k.append(p, x);
    }
    const l = $('rList'); l.textContent = ''; const bad = r.phrases.filter(p => p.score < 85).sort((a, c) => a.score - c.score).slice(0, 5);
    if (!bad.length) l.textContent = '大きく外れた所はありません。';
    for (const p of bad) {
      const e = document.createElement('div'), s = document.createElement('span'), x = document.createElement('button'); e.className = 'ph';
      const m = p.start + (song.kar || song.ref ? song.offset : 0);
      s.textContent = Math.floor(m / 60) + ':' + String(Math.floor(m % 60)).padStart(2, '0') + ' から　' + p.score + ' 点　' + (p.cover < 0.5 ? '声が出ていない所が多い' : p.dev > 0.3 ? '高めに外れている' : p.dev < -0.3 ? '低めに外れている' : '音の上下がずれている');
      x.textContent = 'ここから歌う'; x.onclick = () => { from = Math.max(0, p.start - 3); show('sing'); }; e.append(s, x); l.append(e);
    }
  }
  $('again').onclick = () => { from = 0; show('sing'); };
  addEventListener('pagehide', save);
  addEventListener('resize', () => { if (screen === 'edit') editDraw(); });
  show('home');
})();
