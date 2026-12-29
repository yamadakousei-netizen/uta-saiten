// 曲を QR コードで渡す。YouTube の曲（音の高さと時刻だけ）を小さくたたみ、リンクの # の後ろに数字で入れる。# の後ろはサーバーに送られない
(function (g) {
  'use strict';
  const HOME = 'https://yamadakousei-netizen.github.io/uta-saiten/', PART = 1900, STORE = 'utasaiten.part';
  const flow = async (b, s) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
  const put = (a, n) => { while (n > 127) { a.push(n % 128 + 128); n = Math.floor(n / 128); } a.push(n); };
  const zig = n => n < 0 ? -2 * n - 1 : 2 * n, zag = n => n % 2 ? -(n + 1) / 2 : n / 2;
  const sum = s => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003; return String(h % 10000).padStart(4, '0'); };

  async function pack(o) {
    const q = o.notes.map(n => n.map(x => Math.round(x * 100))), tu = q.every(n => n[0] % 5 === 0 && n[1] % 5 === 0) ? 5 : 1; // 時刻は 1/20 秒きざみがふつう
    const f = q.length ? ((q[0][2] % 100) + 100) % 100 : 0, pu = q.every(n => (n[2] - f) % 100 === 0) ? 100 : 1;               // 高さは半音きざみ＋曲ぜんたいのずれ
    const head = new TextEncoder().encode(JSON.stringify([1, o.title, o.ref, o.kar, o.range, o.offset, o.key, tu, pu, f, q.length])), a = []; put(a, head.length); for (const x of head) a.push(x);
    let e = 0, p = 0; for (const n of q) { put(a, zig((n[0] - e) / tu)); e = n[0] + n[1]; } for (const n of q) put(a, n[1] / tu); for (const n of q) { const v = (n[2] - f) / pu; put(a, zig(v - p)); p = v; }
    const z = await flow(new Uint8Array(a), new CompressionStream('deflate-raw')); let hex = '0x01'; for (const x of z) hex += x.toString(16).padStart(2, '0');
    return BigInt(hex).toString();
  }
  async function unpack(s) {
    let hex = BigInt(s).toString(16); if (hex.length % 2) hex = '0' + hex; const z = new Uint8Array(hex.length / 2 - 1); for (let i = 0; i < z.length; i++) z[i] = parseInt(hex.substr(2 + i * 2, 2), 16);
    const b = await flow(z, new DecompressionStream('deflate-raw')); let k = 0;
    const get = () => { let n = 0, m = 1; for (; ;) { if (k >= b.length) throw new Error('途中で切れています'); const x = b[k++]; n += (x & 127) * m; if (x < 128) return n; m *= 128; } };
    const l = get(), [ver, title, ref, kar, range, offset, key, tu, pu, f, n] = JSON.parse(new TextDecoder().decode(b.subarray(k, k + l))); k += l; if (ver !== 1 || !(n >= 0 && n < 20000)) throw new Error('形が違います');
    const G = [], D = [], notes = []; for (let i = 0; i < n; i++) G.push(zag(get()) * tu); for (let i = 0; i < n; i++) D.push(get() * tu);
    let e = 0, p = 0; for (let i = 0; i < n; i++) { p += zag(get()); const at = e + G[i]; notes.push([at / 100, D[i] / 100, (p * pu + f) / 100]); e = at + D[i]; }
    return { title, ref, kar, range, offset, key, notes };
  }
  // localhost で作った曲も、公開のページで開く
  const base = () => /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? HOME : location.origin + location.pathname;
  async function links(o) {
    const s = await pack(o), n = Math.ceil(s.length / PART), w = Math.ceil(s.length / n), id = sum(s);
    return Array.from({ length: n }, (_, i) => ({ head: base() + '#q=' + (i + 1) + '.' + n + '.' + id + '.', body: s.slice(i * w, (i + 1) * w) }));
  }
  function draw(cv, k) {
    const q = qrcode(0, 'L'); q.addData(k.head, 'Byte'); q.addData(k.body, 'Numeric'); q.make();
    const c = q.getModuleCount(), r = window.devicePixelRatio || 1, u = Math.max(3, Math.floor(640 * r / (c + 8))), w = (c + 8) * u; cv.width = cv.height = w; cv.style.width = w / r + 'px';
    const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, w); x.fillStyle = '#000'; for (let i = 0; i < c; i++) for (let j = 0; j < c; j++) if (q.isDark(i, j)) x.fillRect((j + 4) * u, (i + 4) * u, u, u);
    return c;
  }
  // 読んだ文字を受け取る。何枚かに分かれているときは、そろうまでためておく。うちの QR でなければ null
  async function take(text) {
    const m = /#q=(\d{1,2})\.(\d{1,2})\.(\d{4})\.(\d{1,3000})$/.exec(text); if (!m) return null; const i = +m[1], n = +m[2]; if (i < 1 || i > n) return null;
    let h = null; try { h = JSON.parse(localStorage.getItem(STORE)); } catch (e) { } if (!h || h.id !== m[3] || h.n !== n || !h.p) h = { id: m[3], n, p: {} }; h.p[i] = m[4];
    const left = []; for (let j = 1; j <= n; j++) if (!h.p[j]) left.push(j); if (left.length) { localStorage.setItem(STORE, JSON.stringify(h)); return { left, n }; }
    localStorage.removeItem(STORE); let s = ''; for (let j = 1; j <= n; j++) s += h.p[j]; if (sum(s) !== m[3]) throw new Error('QR コードを正しく読めませんでした。もう一度読んでください。');
    try { return { song: await unpack(s) }; } catch (e) { throw new Error('QR コードの曲を開けませんでした。もう一度読んでください。'); }
  }
  g.Share = { links, draw, take };
})(window);