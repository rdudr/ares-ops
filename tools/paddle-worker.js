// The Energy Ledger's PaddleOCR reader (public/ledger-ocr.js), run as a worker from the Console's own
// address. Built by tools/bundle-paddle.mjs into public/vendor/paddle/paddle-worker.js, with ONNX
// Runtime (WebAssembly only) and OpenCV.js inside, and the PP-OCR models beside it: nothing is
// fetched from a CDN, so bills never leave the Console and the page's security policy holds.
//
// Messages in:  { id, image: ImageBitmap, model?: 'v6' (default) | 'v5' }
// Messages out: { id, progress: 'loading' | 'reading' }
//               { id, ok: true, width, height, ms, lines: [{ text, score, box: [x0, y0, x1, y1] }] }
//               { id, ok: false, error }
import { PaddleOCR } from '@paddleocr/paddleocr-js';
import cvModule from '@techstark/opencv-js';

/* The SDK's direct mode turns a picture into pixels with a page <canvas>, which a worker does not have.
   It also takes an OpenCV image (cv.Mat) as it is, so the worker makes that itself on an OffscreenCanvas
   (the same RGBA layout cv.imread gives). OpenCV is ready once the engine has started. */
async function toMat(image) {
  const cv = cvModule instanceof Promise ? await cvModule : cvModule;
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  return cv.matFromImageData(ctx.getImageData(0, 0, image.width, image.height));
}

const BASE = new URL('./', self.location.href).href; // .../vendor/paddle/
const MODELS = {
  v5: ['PP-OCRv5_mobile_det', 'PP-OCRv5_mobile_rec'],
  v6: ['PP-OCRv6_small_det', 'PP-OCRv6_small_rec'],
};
const engines = {};

function engine(model) {
  const [det, rec] = MODELS[model] || MODELS.v6;
  engines[model] ||= PaddleOCR.create({
    textDetectionModelName: det, textDetectionModelAsset: { url: `${BASE}${det}.tar` },
    textRecognitionModelName: rec, textRecognitionModelAsset: { url: `${BASE}${rec}.tar` },
    // One thread: the Console is not cross-origin isolated, so WebAssembly threads are not available.
    ortOptions: { backend: 'wasm', wasmPaths: BASE, numThreads: 1, simd: true },
  }).catch(err => { delete engines[model]; throw err; });
  return engines[model];
}

// A failure deep inside OpenCV.js or ONNX Runtime may not reach the await below; report it anyway, so
// the page falls back to Tesseract instead of waiting.
let current = null;
const report = err => { if (current !== null) self.postMessage({ id: current, ok: false, error: String(err && err.message || err), stack: err && err.stack ? String(err.stack).slice(0, 1500) : undefined }); };
self.addEventListener('unhandledrejection', e => report(e.reason));
self.addEventListener('error', e => report(e.error || e.message));

self.onmessage = async ({ data }) => {
  const { id, image, model = 'v6' } = data || {};
  current = id;
  try {
    if (!engines[model]) self.postMessage({ id, progress: 'loading' });
    const ocr = await engine(model);
    self.postMessage({ id, progress: 'reading' });
    const t0 = performance.now();
    // A bill page is large and dense: let detection see it at a good size.
    const mat = await toMat(image);
    let r;
    try { [r] = await ocr.predict(mat, { textDetLimitSideLen: 1600, textDetLimitType: 'max', textDetMaxSideLimit: 4000 }); }
    finally { mat.delete(); }
    const items = (r.items || []).filter(x => x.text && x.text.trim() && x.poly && x.poly.length >= 4);
    // A photo taken at a slight angle tilts every row, so a figure at the right edge sits level with
    // the label of the next row down. The slope of the long lines' top edges gives the page's tilt;
    // the boxes are turned back by it before they become rows.
    const slopes = items.map(x => { const [a, b] = x.poly, w = b[0] - a[0]; return w > 3 * Math.abs(x.poly[3][1] - a[1]) && w > 40 ? Math.atan2(b[1] - a[1], w) : null; })
      .filter(v => v !== null).sort((p, q) => p - q);
    const tilt = slopes.length >= 5 ? slopes[slopes.length >> 1] : 0;
    const turn = Math.abs(tilt) > 0.003 && Math.abs(tilt) < 0.26; // about 0.2 to 15 degrees
    const cx = r.image.width / 2, cy = r.image.height / 2, cos = Math.cos(-tilt), sin = Math.sin(-tilt);
    const level = ([x, y]) => (turn ? [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos] : [x, y]);
    const lines = items.map(x => {
      const pts = x.poly.map(level), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { text: x.text, score: x.score, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
    });
    self.postMessage({ id, ok: true, width: r.image.width, height: r.image.height, tilt: turn ? tilt * 180 / Math.PI : 0, ms: Math.round(performance.now() - t0), lines });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err), stack: err && err.stack ? String(err.stack).slice(0, 1500) : undefined });
  } finally {
    current = null;
    if (image && image.close) image.close();
  }
};
