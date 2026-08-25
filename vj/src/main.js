// 自動VJ本体。
// 音が鳴っている限り止まらない。尺は無い。素材(本一冊)と音だけで画が立ち上がる。

import { AudioEngine } from './audio.js';
import { ingestPdf, ingestImages } from './ingest.js';
import { compose } from './compose.js';
import { Renderer, PALETTES, PALETTE_BY_KEY } from './render.js';
import { buildUI } from './ui.js';

const ASPECTS = {
  screen: { label: '画面いっぱい', ratio: null, dome: false },
  '16:9': { label: '16:9', ratio: 16 / 9, dome: false },
  '4:3': { label: '4:3', ratio: 4 / 3, dome: false },
  dome: { label: 'ドームマスター 1:1', ratio: 1, dome: true },
  equirect: { label: 'equirect上半分 2:1', ratio: 2, dome: false },
};

class VJ {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new Renderer(canvas);
    this.audio = new AudioEngine();

    this.pool = [];        // 取り込んだ全素材
    this.working = [];     // いま使っている束（節目ごとに入れ替わる）
    this.source = { name: '未読込', elements: 0, pages: 0, mb: 0 };

    this.state = {
      density: 0.62,
      everyN: 1,          // 何発のキックで組み替えるか
      shakeAmount: 1,
      glitchAmount: 0.8,
      paletteMode: 'auto',
      paletteKey: 'white',
      aspect: '16:9',
      maxLongSide: 1600,
      grain: 1,
      freeze: false,
      blackout: false,
      invert: false,
    };

    this.env = { shake: 0, glitch: 0, flash: 0, push: 0 };
    this.kickCount = 0;
    this.lastComposeAt = 0;
    this.lastGen = null;
    this.comp = null;
    this.fps = 60;
    this._lastFrame = 0;
    this.autoScaleSteps = 0;   // 取りこぼしが続いたら解像度を自動で下げる
    this._slowSince = 0;
    this.listeners = new Set();

    addEventListener('resize', () => this.layout());
    this.layout();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  on(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  emit() { this.listeners.forEach((cb) => cb(this)); }

  get palette() {
    return PALETTE_BY_KEY[this.state.paletteKey] || PALETTES[0];
  }

  get dome() { return !!ASPECTS[this.state.aspect].dome; }

  layout() {
    const a = ASPECTS[this.state.aspect];
    const vw = innerWidth;
    const vh = innerHeight;
    let cssW = vw;
    let cssH = vh;
    if (a.ratio) {
      if (vw / vh > a.ratio) { cssH = vh; cssW = vh * a.ratio; } else { cssW = vw; cssH = vw / a.ratio; }
    }
    this.canvas.style.width = `${Math.round(cssW)}px`;
    this.canvas.style.height = `${Math.round(cssH)}px`;
    const cap = this.state.maxLongSide * Math.pow(0.8, this.autoScaleSteps);
    const k = Math.min(devicePixelRatio || 1, cap / Math.max(cssW, cssH));
    if (this.renderer.setSize(cssW * k, cssH * k)) this.recompose(true);
  }

  setResolution(px) {
    this.state.maxLongSide = px;
    this.autoScaleSteps = 0;
    this.layout();
    this.emit();
  }

  setAspect(key) {
    if (!ASPECTS[key]) return;
    this.state.aspect = key;
    this.layout();
    this.recompose(true);
    this.emit();
  }

  /** 素材の束を引き直す。節目ごとに世界の材料そのものを変える。 */
  reshuffle() {
    if (this.pool.length <= 140) { this.working = this.pool; return; }
    const n = Math.min(this.pool.length, 120 + ((Math.random() * 90) | 0));
    const idx = new Set();
    while (idx.size < n) idx.add((Math.random() * this.pool.length) | 0);
    this.working = [...idx].map((i) => this.pool[i]);
  }

  recompose(force = false) {
    if (this.state.freeze && !force) return;
    if (!this.working.length) { this.renderer.rebuild(null, this.palette); return; }
    this.comp = compose({
      pool: this.working,
      aspect: this.renderer.W / this.renderer.H,
      density: this.state.density,
      palette: this.palette,
      dome: this.dome,
      avoid: this.lastGen,
    });
    this.lastGen = this.comp.gen;
    this.renderer.rebuild(this.comp, this.palette);
    this.lastComposeAt = performance.now() / 1000;
  }

  nextPalette() {
    if (this.state.paletteMode !== 'auto') return;
    const others = PALETTES.filter((p) => p.key !== this.state.paletteKey);
    this.state.paletteKey = others[(Math.random() * others.length) | 0].key;
    this.emit();
  }

  setPalette(mode) {
    if (mode === 'auto') this.state.paletteMode = 'auto';
    else { this.state.paletteMode = 'manual'; this.state.paletteKey = mode; }
    this.recompose(true);
    this.emit();
  }

  async loadPdf(file, quality, onProgress) {
    const buf = await file.arrayBuffer();
    const res = await ingestPdf(buf, { quality, onProgress });
    this._adopt(res, file.name);
  }

  async loadImages(files, quality, onProgress) {
    const res = await ingestImages(files, { quality, onProgress });
    this._adopt(res, `${files.length}枚の画像`);
  }

  _adopt(res, name) {
    for (const e of this.pool) e.bmp.close?.();
    this.pool = res.elements;
    this.source = { name, elements: res.elements.length, pages: res.pages, mb: res.mb, totalPages: res.totalPages };
    this.reshuffle();
    this.recompose(true);
    this.emit();
  }

  _loop(now) {
    requestAnimationFrame(this._loop);
    const t = now / 1000;
    if (this._lastFrame) this.fps += ((1 / Math.max(1e-3, t - this._lastFrame)) - this.fps) * 0.05;
    this._lastFrame = t;

    const a = this.audio.update(t);
    const e = this.env;
    e.shake *= 0.80;
    e.glitch *= 0.84;
    e.flash *= 0.86;
    e.push *= 0.84;

    if (a.hat && a.hat.fired) e.shake = Math.min(1, e.shake + a.hat.strength * 0.9 * this.state.shakeAmount);
    if (a.snare && a.snare.fired && Math.random() < 0.35) {
      e.glitch = Math.min(1, e.glitch + a.snare.strength * 0.8 * this.state.glitchAmount);
    }
    if (a.kick && a.kick.fired) {
      e.push = Math.min(1, e.push + a.kick.strength);
      this.kickCount++;
      if (this.kickCount % this.state.everyN === 0) this.recompose();
    }
    if (a.section) {
      this.nextPalette();
      this.reshuffle();
      this.recompose(true);
      e.flash = 0.9;
    }
    // 音が薄いときも画は死なせない
    if (a.level > 0.005 && t - this.lastComposeAt > 6) this.recompose();

    // 本番でコマが落ちるのは致命的なので、続くようなら解像度を自動で落とす
    if (this.fps < 42 && this.autoScaleSteps < 3) {
      if (!this._slowSince) this._slowSince = t;
      else if (t - this._slowSince > 3) {
        this.autoScaleSteps++;
        this._slowSince = 0;
        this.layout();
        this.emit();
      }
    } else this._slowSince = 0;

    this.renderer.frame({
      shake: e.shake,
      glitch: e.glitch,
      flash: e.flash,
      push: e.push,
      grain: this.state.grain,
      dome: this.dome,
      blackout: this.state.blackout,
      invert: this.state.invert,
    });
    this.last = a;
  }
}

const canvas = document.getElementById('out');
const vj = new VJ(canvas);
buildUI(document.getElementById('ui'), vj, ASPECTS);
window.vj = vj;
