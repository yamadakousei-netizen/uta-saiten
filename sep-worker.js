// 歌声と伴奏を AI（HT-Demucs）で分ける。画面を止めないよう、裏の作業者（Worker）で動く。
// 受け取る：{ left, right }（44.1kHz）／ 返す：{ step, done, total } を何度か、最後に { vocal:[L,R], back:[L,R], ep }
// 作り方の参考：https://github.com/timcsy/demucs-web （MIT）。モデルはこの置き場所に入れず、使うときに読む
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.0/dist/ort.webgpu.min.mjs';
import { stft, istft, reflectPad } from './demucs-fft.js';
const MODEL = 'https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx';
const N = 343980, OVER = N >> 2, STEP = N - OVER;
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.0/dist/';
let session = null, ep = '';

async function model() { // 約180MB。初回だけ取り、あとはこの端末に置いたものを使う
  let c = null; try { c = await caches.open('utasaiten-model'); const h = await c.match(MODEL); if (h) return new Uint8Array(await h.arrayBuffer()); } catch (e) { }
  const r = await fetch(MODEL); if (!r.ok) throw new Error('AI の部品を取れませんでした（' + r.status + '）');
  const total = +r.headers.get('content-length') || 181e6, rd = r.body.getReader(), parts = []; let got = 0, last = 0;
  for (; ;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (got - last > 2e6) { last = got; postMessage({ step: 'model', done: got, total: Math.max(total, got) }); } }
  const b = new Uint8Array(got); let p = 0; for (const x of parts) { b.set(x, p); p += x.length; }
  try { if (c) await c.put(MODEL, new Response(b)); } catch (e) { }
  return b;
}
async function open(force) {
  const m = await model(); postMessage({ step: 'ready', done: 0, total: 1 });
  if (!force && self.navigator.gpu) {
    try { if (await navigator.gpu.requestAdapter()) { session = await ort.InferenceSession.create(m, { executionProviders: ['webgpu'], graphOptimizationLevel: 'basic' }); ep = 'webgpu'; return; } } catch (e) { console.warn(e); }
  }
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 2, 8) : 1;
  session = await ort.InferenceSession.create(m, { executionProviders: ['wasm'], graphOptimizationLevel: 'basic' }); ep = 'wasm';
}
const F = 4096, H = 1024, BINS = 2048, FR = 336, PAD = 1536;
// 1区切り（7.8秒・左右）を渡すと、歌声だけの波を返す
async function run(buf) {
  const mag = new Float32Array(4 * BINS * FR);
  for (let c = 0; c < 2; c++) {
    const x = buf.subarray(c * N, (c + 1) * N), y = reflectPad(reflectPad(x, PAD, PAD + Math.ceil(N / H) * H - N), F / 2, F / 2), s = stft(y, F, H);
    for (let f = 0; f < FR; f++) for (let b = 0; b < BINS; b++) { const q = (f + 2) * s.numBins + b, o = b * FR + f; mag[2 * c * BINS * FR + o] = s.real[q]; mag[(2 * c + 1) * BINS * FR + o] = s.imag[q]; }
  }
  const nm = session.inputNames, r = await session.run({ [nm[0]]: new ort.Tensor('float32', buf.slice(), [1, 2, N]), [nm[1]]: new ort.Tensor('float32', mag, [1, 4, BINS, FR]) });
  let td, fd; for (const k of session.outputNames) { const t = r[k]; if (t.dims.length === 4) td = await t.getData(); else fd = await t.getData(); if (t.dispose) t.dispose(); }
  const out = new Float32Array(2 * N), B = BINS + 1, FP = FR + 4;
  for (let c = 0; c < 2; c++) { // 出力は 0太鼓 1低音 2その他 3歌声。周波数の側と波の側を足す
    const re = new Float32Array(FP * B), im = new Float32Array(FP * B), p = (3 * 4 + 2 * c) * BINS * FR, q = p + BINS * FR;
    for (let f = 0; f < FR; f++) for (let b = 0; b < BINS; b++) { re[(f + 2) * B + b] = fd[p + b * FR + f]; im[(f + 2) * B + b] = fd[q + b * FR + f]; }
    const w = istft(re, im, FP, B, F, H, (FP - 1) * H + F), a = (6 + c) * N; for (let i = 0; i < N; i++) out[c * N + i] = td[a + i] + w[F / 2 + PAD + i];
  }
  return out;
}
onmessage = async e => {
  try {
    const mix = [e.data.left, e.data.right], len = mix[0].length;
    if (!session) await open(e.data.cpu);
    const win = new Float32Array(N).fill(1); for (let i = 0; i < OVER; i++) { win[i] = (i + 1) / OVER; win[N - 1 - i] = (i + 1) / OVER; }
    const v = [new Float32Array(len), new Float32Array(len)], w = new Float32Array(len), buf = new Float32Array(2 * N), total = Math.max(1, Math.ceil((len - OVER) / STEP));
    for (let k = 0; k < total; k++) {
      const s = k * STEP, n = Math.min(N, len - s); buf.fill(0); for (let c = 0; c < 2; c++) buf.set(mix[c].subarray(s, s + n), c * N);
      let o = await run(buf);
      if (k === 0 && ep === 'webgpu' && !Number.isFinite(o[n >> 1])) { await session.release(); await open(true); o = await run(buf); } // GPU で計算が壊れる機種は CPU に切りかえる
      for (let c = 0; c < 2; c++) { const q = c * N; for (let i = 0; i < n; i++) v[c][s + i] += o[q + i] * win[i]; }
      for (let i = 0; i < n; i++) w[s + i] += win[i];
      postMessage({ step: 'sep', done: k + 1, total, ep });
    }
    const b = [new Float32Array(len), new Float32Array(len)];
    for (let c = 0; c < 2; c++) for (let i = 0; i < len; i++) { v[c][i] /= w[i] || 1; b[c][i] = mix[c][i] - v[c][i]; }
    postMessage({ vocal: v, back: b, ep }, [v[0].buffer, v[1].buffer, b[0].buffer, b[1].buffer]);
  } catch (x) { postMessage({ error: String(x && x.message || x) }); }
};
