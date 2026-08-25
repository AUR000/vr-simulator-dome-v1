// 描画。色の世界（白 / 青焼き / 黒 / ゼロックス）へ版面を焼き付ける。
//
// 構図が変わったときだけ重い合成をやり直し(rebuild)、毎フレームは
// 焼き上がった2枚のレイヤーを揺らして重ねるだけにしてある。
// ハイハットの震えを 60fps で追わせるための構造。

export const PALETTES = [
  {
    key: 'white', name: '白',
    paper: '#f6f5f2', op: 'multiply',
    filter: 'grayscale(1) contrast(1.3) brightness(1.04)',
    hard: ['#0a0a0a', '#0a0a0a', '#ffffff', '#1f1f1f'],
    grain: 0.05, streaks: 0, colorLeak: 0.06, flash: '#ffffff',
  },
  {
    key: 'blue', name: '青焼き',
    paper: '#10269a', op: 'screen',
    filter: 'grayscale(1) contrast(1.75) brightness(0.82)',
    hard: ['#000000', '#ffffff', '#ffffff', '#0a1a6e'],
    grain: 0.07, streaks: 0, colorLeak: 0.04, flash: '#dfe6ff',
  },
  {
    key: 'black', name: '黒',
    paper: '#050505', op: 'screen',
    filter: 'grayscale(1) contrast(1.65) brightness(0.8)',
    hard: ['#ffffff', '#000000', '#ffffff', '#d8d2c4'],
    grain: 0.06, streaks: 0, colorLeak: 0.07, flash: '#ffffff',
  },
  {
    key: 'xerox', name: 'ゼロックス',
    paper: '#eeeae1', op: 'multiply',
    filter: 'grayscale(1) contrast(3.4) brightness(1.16)',
    hard: ['#111111', '#111111', '#eeeae1'],
    grain: 0.22, streaks: 0.8, colorLeak: 0, flash: '#000000',
  },
];

export const PALETTE_BY_KEY = Object.fromEntries(PALETTES.map((p) => [p.key, p]));

function noiseTile(size = 128) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const cx = cv.getContext('2d');
  const img = cx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 110 + Math.random() * 90;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  cx.putImageData(img, 0, 0);
  return cv;
}

function drawItem(ctx, it, W, H) {
  const w = it.w * W;
  const h = it.h * H;
  if (!(w > 0) || !(h > 0)) return;
  const cx = it.x * W + w / 2;
  const cy = it.y * H + h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  if (it.rot) ctx.rotate(it.rot);
  ctx.globalAlpha = it.alpha;
  if (it.circle) {
    ctx.beginPath();
    ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.clip();
  }
  if (it.hard) {
    ctx.fillStyle = it.hard;
    ctx.fillRect(-w / 2, -h / 2, w, h);
  } else if (it.solid !== null && it.solid !== undefined) {
    ctx.fillStyle = it.solid ? '#ffffff' : '#000000';
    ctx.fillRect(-w / 2, -h / 2, w, h);
  } else if (it.el) {
    if (it.flipX || it.flipY) ctx.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
    const b = it.el.bmp;
    if (it.fit === 'contain') {
      const k = Math.min(w / b.width, h / b.height);
      ctx.drawImage(b, (-b.width * k) / 2, (-b.height * k) / 2, b.width * k, b.height * k);
    } else {
      const da = w / h;
      let sw = b.width;
      let sh = b.height;
      if (b.width / b.height > da) sw = b.height * da; else sh = b.width / da;
      ctx.drawImage(b, (b.width - sw) / 2, (b.height - sh) / 2, sw, sh, -w / 2, -h / 2, w, h);
    }
  }
  ctx.restore();
}

export class Renderer {
  constructor(canvas) {
    this.out = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.work = document.createElement('canvas');
    this.wctx = this.work.getContext('2d');
    this.over = document.createElement('canvas');
    this.octx = this.over.getContext('2d');
    this.noise = noiseTile();
    this.pattern = this.ctx.createPattern(this.noise, 'repeat');
    this.W = 0;
    this.H = 0;
    this.comp = null;
    this.hasOver = false;
    this.palette = PALETTES[0];
  }

  setSize(w, h) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    if (w === this.W && h === this.H) return false;
    this.W = w; this.H = h;
    for (const cv of [this.out, this.work, this.over]) { cv.width = w; cv.height = h; }
    this.pattern = this.ctx.createPattern(this.noise, 'repeat');
    return true;
  }

  /** 構図を焼き直す。キック / 色の転換 / リサイズのときだけ呼ぶ。 */
  rebuild(comp, palette) {
    this.comp = comp;
    this.palette = palette;
    const { W, H } = this;
    this.wctx.setTransform(1, 0, 0, 1, 0, 0);
    this.octx.setTransform(1, 0, 0, 1, 0, 0);
    this.wctx.clearRect(0, 0, W, H);
    this.octx.clearRect(0, 0, W, H);
    if (!comp) return;

    this.wctx.filter = palette.filter;
    for (const it of comp.items) if (it.layer === 'work') drawItem(this.wctx, it, W, H);
    this.wctx.filter = 'none';

    this.octx.filter = 'none';
    this.hasOver = false;
    for (const it of comp.items) {
      if (it.layer === 'work') continue;
      drawItem(this.octx, it, W, H);
      this.hasOver = true;
    }
  }

  /**
   * @param {object} f
   * @param {number} f.shake   誌面の震え 0..1（ハイハット）
   * @param {number} f.glitch  横ずれ 0..1
   * @param {number} f.flash   転換のフラッシュ 0..1
   * @param {number} f.push    キックの押し 0..1
   * @param {boolean} f.dome   円形マスク
   * @param {boolean} f.blackout
   * @param {boolean} f.invert
   */
  frame(f) {
    const { ctx, W, H } = this;
    const pal = this.palette;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.fillStyle = pal.paper;
    ctx.fillRect(0, 0, W, H);

    if (f.blackout) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }

    const amp = f.shake * Math.min(W, H) * 0.018;
    const dx = (Math.random() - 0.5) * 2 * amp;
    const dy = (Math.random() - 0.5) * 2 * amp;
    const sc = 1 + f.push * 0.035 + f.shake * 0.006;
    const rot = (Math.random() - 0.5) * f.shake * 0.012;

    const blit = (src, op) => {
      ctx.globalCompositeOperation = op;
      ctx.save();
      ctx.translate(W / 2 + dx, H / 2 + dy);
      ctx.rotate(rot);
      ctx.scale(sc, sc);
      ctx.translate(-W / 2, -H / 2);
      if (f.glitch > 0.001) {
        const slices = 6 + ((f.glitch * 18) | 0);
        const sh = H / slices;
        for (let i = 0; i < slices; i++) {
          const off = (Math.random() - 0.5) * f.glitch * W * 0.22;
          ctx.drawImage(src, 0, i * sh, W, sh, off, i * sh, W, sh);
        }
      } else {
        ctx.drawImage(src, 0, 0);
      }
      ctx.restore();
    };

    blit(this.work, pal.op);
    if (this.hasOver) blit(this.over, 'source-over');

    ctx.globalCompositeOperation = 'source-over';

    if (pal.streaks > 0) {
      // コピー機のムラ
      const n = 3 + ((Math.random() * 5) | 0);
      for (let i = 0; i < n; i++) {
        const x = Math.random() * W;
        ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.055)' : 'rgba(255,255,255,0.09)';
        ctx.fillRect(x, 0, 1 + Math.random() * 3 * pal.streaks, H);
      }
    }

    const grain = pal.grain * (f.grain ?? 1);
    if (grain > 0.004) {
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = grain * (0.7 + f.shake * 0.6);
      ctx.translate(-Math.random() * 128, -Math.random() * 128);
      ctx.fillStyle = this.pattern;
      ctx.fillRect(0, 0, W + 128, H + 128);
      ctx.restore();
    }

    if (f.invert) {
      ctx.globalCompositeOperation = 'difference';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }

    if (f.flash > 0.001) {
      ctx.globalAlpha = Math.min(1, f.flash);
      ctx.fillStyle = pal.flash;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    if (f.dome) {
      // ドームマスターは円の外を黒く落とす
      const r = Math.min(W, H) / 2;
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2, true);
      ctx.fillStyle = '#000';
      ctx.fill('evenodd');
    }
  }
}
