// PDF一冊分を「デザインのエレメント」に解体する。
// 写真(画像XObject)・本文/見出し(テキストブロック)・罫線・図版領域・見開き全体を
// それぞれビットマップとして切り出し、後段のコンポジタが自由に再構成できる素材にする。

import * as pdfjs from '../vendor/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

export const QUALITY = {
  low: { page: 1100, image: 420, text: 300, budgetMB: 120 },
  mid: { page: 1600, image: 600, text: 400, budgetMB: 260 },
  high: { page: 2200, image: 820, text: 520, budgetMB: 460 },
};

const IMAGE_OPS = new Set([
  pdfjs.OPS.paintImageXObject,
  pdfjs.OPS.paintImageMaskXObject,
  pdfjs.OPS.paintImageXObjectRepeat,
  pdfjs.OPS.paintInlineImageXObject,
].filter((v) => typeof v === 'number'));

/** 単位正方形を ctm で変換したときの外接矩形。PDFの画像は常に単位正方形に描かれる。 */
function unitSquareBox(m) {
  const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

async function imageBoxes(page, viewport) {
  const ops = await page.getOperatorList();
  const out = [];
  const stack = [];
  let ctm = viewport.transform.slice();
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === pdfjs.OPS.save) stack.push(ctm.slice());
    else if (fn === pdfjs.OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === pdfjs.OPS.transform) ctm = pdfjs.Util.transform(ctm, ops.argsArray[i]);
    else if (IMAGE_OPS.has(fn)) out.push({ ...unitSquareBox(ctm), kind: 'image' });
  }
  return out;
}

function overlap(a, b, axis) {
  const [p, s] = axis === 'x' ? ['x', 'w'] : ['y', 'h'];
  return Math.min(a[p] + a[s], b[p] + b[s]) - Math.max(a[p], b[p]);
}

async function textBoxes(page, viewport) {
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const m = pdfjs.Util.transform(viewport.transform, it.transform);
    const h = Math.hypot(m[2], m[3]) || Math.abs(m[3]) || 1;
    const w = it.width * Math.hypot(m[0], m[1]) / (Math.hypot(it.transform[0], it.transform[1]) || 1);
    if (!(w > 0) || !(h > 0)) continue;
    items.push({ x: m[4], y: m[5] - h, w, h });
  }
  if (!items.length) return [];
  items.sort((a, b) => a.y - b.y || a.x - b.x);

  // 行にまとめる
  const lines = [];
  for (const it of items) {
    const line = lines.find((l) => overlap(l, it, 'y') > Math.min(l.h, it.h) * 0.45
      && it.x >= l.x - it.h * 3 && it.x <= l.x + l.w + it.h * 3);
    if (line) {
      const x0 = Math.min(line.x, it.x), y0 = Math.min(line.y, it.y);
      const x1 = Math.max(line.x + line.w, it.x + it.w), y1 = Math.max(line.y + line.h, it.y + it.h);
      line.x = x0; line.y = y0; line.w = x1 - x0; line.h = y1 - y0;
    } else lines.push({ ...it });
  }

  // 行を段落にまとめる
  const blocks = [];
  for (const ln of lines.sort((a, b) => a.y - b.y)) {
    const blk = blocks.find((b) => overlap(b, ln, 'x') > Math.min(b.w, ln.w) * 0.4
      && ln.y - (b.y + b.h) < Math.max(b.h / (b.lines || 1), ln.h) * 1.1
      && ln.y >= b.y - ln.h);
    if (blk) {
      const x0 = Math.min(blk.x, ln.x), y0 = Math.min(blk.y, ln.y);
      const x1 = Math.max(blk.x + blk.w, ln.x + ln.w), y1 = Math.max(blk.y + blk.h, ln.y + ln.h);
      blk.x = x0; blk.y = y0; blk.w = x1 - x0; blk.h = y1 - y0; blk.lines = (blk.lines || 1) + 1;
    } else blocks.push({ ...ln, lines: 1, kind: 'text' });
  }
  return blocks;
}

function iou(a, b) {
  const ox = overlap(a, b, 'x');
  const oy = overlap(a, b, 'y');
  if (ox <= 0 || oy <= 0) return 0;
  const inter = ox * oy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

function crop(pageCanvas, box, maxPx) {
  const sx = Math.max(0, Math.floor(box.x));
  const sy = Math.max(0, Math.floor(box.y));
  const sw = Math.min(pageCanvas.width - sx, Math.ceil(box.w));
  const sh = Math.min(pageCanvas.height - sy, Math.ceil(box.h));
  if (sw < 8 || sh < 8) return null;
  const k = Math.min(1, maxPx / Math.max(sw, sh));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(sw * k));
  cv.height = Math.max(1, Math.round(sh * k));
  const cx = cv.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return cv;
}

/**
 * @param {ArrayBuffer} buf PDFのバイト列
 * @returns {Promise<{elements:Array, pages:number, name:string}>}
 */
export async function ingestPdf(buf, { quality = 'mid', maxPages = 160, onProgress = () => {} } = {}) {
  const Q = QUALITY[quality] || QUALITY.mid;
  const doc = await pdfjs.getDocument({ data: buf, disableFontFace: false }).promise;
  const total = doc.numPages;
  // 本一冊が長いときは全体から均等に間引いて拾う（偏った素材にしない）
  const step = Math.max(1, Math.ceil(total / maxPages));
  const pageNos = [];
  for (let p = 1; p <= total; p += step) pageNos.push(p);

  const elements = [];
  let bytes = 0;
  const budget = Q.budgetMB * 1024 * 1024;

  const push = async (cv, kind, page) => {
    if (!cv) return;
    const cost = cv.width * cv.height * 4;
    if (bytes + cost > budget) return;
    bytes += cost;
    const bmp = await createImageBitmap(cv);
    elements.push({ bmp, w: bmp.width, h: bmp.height, aspect: bmp.width / bmp.height, kind, page });
  };

  for (let i = 0; i < pageNos.length; i++) {
    if (bytes > budget) break;
    const page = await doc.getPage(pageNos[i]);
    const base = page.getViewport({ scale: 1 });
    const scale = Q.page / Math.max(base.width, base.height);
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.round(vp.width);
    cv.height = Math.round(vp.height);
    const cx = cv.getContext('2d');
    cx.fillStyle = '#ffffff';
    cx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: cx, viewport: vp }).promise;

    let boxes = [];
    try { boxes = boxes.concat(await imageBoxes(page, vp)); } catch { /* noop */ }
    try { boxes = boxes.concat(await textBoxes(page, vp)); } catch { /* noop */ }

    const minSide = cv.width * 0.012;
    boxes = boxes.filter((b) => b.w > minSide && b.h > minSide
      && b.w < cv.width * 1.02 && b.h < cv.height * 1.02
      && b.x > -cv.width * 0.2 && b.y > -cv.height * 0.2);

    // ほぼ同じ矩形はまとめる（大きい方を残す）
    boxes.sort((a, b) => b.w * b.h - a.w * a.h);
    const kept = [];
    for (const b of boxes) {
      if (kept.some((k) => iou(k, b) > 0.55)) continue;
      kept.push(b);
      if (kept.length > 42) break;
    }

    for (const b of kept) {
      const thin = Math.max(b.w / b.h, b.h / b.w) > 11;
      const kind = thin ? 'rule' : b.kind;
      const pad = kind === 'text' ? b.h * 0.12 : 0;
      const box = { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
      await push(crop(cv, box, kind === 'image' ? Q.image : Q.text), kind, pageNos[i]);
    }

    // 見開き全体と、無作為の版面切り抜き（図面やベクタ要素を取りこぼさないため）
    await push(crop(cv, { x: 0, y: 0, w: cv.width, h: cv.height }, Q.image), 'spread', pageNos[i]);
    for (let r = 0; r < 3; r++) {
      const w = cv.width * (0.18 + Math.random() * 0.42);
      const h = cv.height * (0.18 + Math.random() * 0.42);
      await push(crop(cv, {
        x: Math.random() * (cv.width - w), y: Math.random() * (cv.height - h), w, h,
      }, Q.image), 'fragment', pageNos[i]);
    }

    page.cleanup();
    onProgress({ done: i + 1, total: pageNos.length, elements: elements.length, mb: bytes / 1048576 });
  }

  doc.destroy();
  return { elements, pages: pageNos.length, totalPages: total, mb: bytes / 1048576 };
}

/** 画像ファイル（書き出し済みの誌面など）からも同じ形の素材を作れるようにしておく。 */
export async function ingestImages(files, { quality = 'mid', onProgress = () => {} } = {}) {
  const Q = QUALITY[quality] || QUALITY.mid;
  const elements = [];
  for (let i = 0; i < files.length; i++) {
    const bmp = await createImageBitmap(files[i]);
    const cv = document.createElement('canvas');
    const k = Math.min(1, Q.page / Math.max(bmp.width, bmp.height));
    cv.width = Math.round(bmp.width * k);
    cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close();
    const full = await createImageBitmap(cv);
    elements.push({ bmp: full, w: full.width, h: full.height, aspect: full.width / full.height, kind: 'spread', page: i + 1 });
    for (let r = 0; r < 5; r++) {
      const w = cv.width * (0.16 + Math.random() * 0.45);
      const h = cv.height * (0.16 + Math.random() * 0.45);
      const c = crop(cv, { x: Math.random() * (cv.width - w), y: Math.random() * (cv.height - h), w, h }, Q.image);
      if (!c) continue;
      const b = await createImageBitmap(c);
      elements.push({ bmp: b, w: b.width, h: b.height, aspect: b.width / b.height, kind: 'fragment', page: i + 1 });
    }
    onProgress({ done: i + 1, total: files.length, elements: elements.length, mb: 0 });
  }
  return { elements, pages: files.length, totalPages: files.length, mb: 0 };
}
