// 音の解析。DJの出音をリアルタイムに聴いて
//   - キック   : 構図の組み替えトリガ
//   - ハイハット: 誌面の震えトリガ
//   - 曲の節目 : 色の世界の転換トリガ
// を取り出す。尺という概念は持たない（時間軸は音側にしかない）。

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** 適応しきい値によるオンセット検出。帯域エネルギーの立ち上がりだけを拾う。 */
class Onset {
  constructor({ refractory = 0.12, ratio = 1.3, floor = 0.05, decay = 0.9, adapt = 0.04 } = {}) {
    Object.assign(this, { refractory, ratio, floor, decay, adapt });
    this.avg = 0;
    this.peak = 0;
    this.last = -1e9;
  }
  push(v, t) {
    this.avg += (v - this.avg) * this.adapt;
    this.peak *= this.decay;
    let fired = false;
    let strength = 0;
    if (v > this.floor && v > this.avg * this.ratio && v > this.peak && t - this.last > this.refractory) {
      fired = true;
      strength = clamp((v - this.avg * this.ratio) / 0.06, 0.15, 1);
      this.last = t;
    }
    if (v > this.peak) this.peak = v;
    return { fired, strength };
  }
}

const NOVELTY_BANDS = 24;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.freq = null;
    this.node = null;      // 解析対象ノード
    this.stream = null;
    this.media = null;     // <audio> 経由のとき
    this.demo = null;
    this.label = '未接続';

    this.kickDet = new Onset({ refractory: 0.12, ratio: 1.6, floor: 0.012, decay: 0.72, adapt: 0.05 });
    this.hatDet = new Onset({ refractory: 0.055, ratio: 1.4, floor: 0.006, decay: 0.6, adapt: 0.1 });
    this.snareDet = new Onset({ refractory: 0.22, ratio: 2.0, floor: 0.014, decay: 0.62, adapt: 0.06 });

    this.short = new Float32Array(NOVELTY_BANDS);
    this.long = new Float32Array(NOVELTY_BANDS);
    this.profile = new Float32Array(NOVELTY_BANDS);
    this.novelty = 0;
    this.lastSection = 0;
    this.quietSince = null;

    this.kickTimes = [];
    this.bpm = 0;
    this.level = 0;
    this.sensitivity = 1;
    this.sectionHold = 9;   // 節目転換の最短間隔(秒)
    this.sectionThresh = 0.24;
  }

  get connected() { return !!this.node; }

  async _ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.12;
      this.freq = new Uint8Array(this.analyser.frequencyBinCount);
      this.prev = new Uint8Array(this.analyser.frequencyBinCount);
      this.gainToOut = this.ctx.createGain();
      this.gainToOut.gain.value = 1;
      this.gainToOut.connect(this.ctx.destination);
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  _attach(node, { monitor = false, label = '' } = {}) {
    this.detach();
    this.node = node;
    node.connect(this.analyser);
    if (monitor) node.connect(this.gainToOut);
    this.label = label;
  }

  detach() {
    if (this.demo) { this.demo.stop(); this.demo = null; }
    if (this.node) { try { this.node.disconnect(); } catch { /* noop */ } this.node = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    if (this.media) { this.media.pause(); this.media.removeAttribute('src'); this.media.load(); this.media = null; }
    this.label = '未接続';
  }

  /** マイク入力。フロアの音をそのまま聴く一番確実な経路。 */
  async useMic() {
    await this._ensure();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    this.stream = stream;
    this._attach(this.ctx.createMediaStreamSource(stream), { monitor: false, label: 'マイク' });
  }

  /** タブ/システム音声。DJソフトを同じPCで回しているとき用(Chrome系)。 */
  async useSystemAudio() {
    await this._ensure();
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('音声トラックが取れませんでした（共有ダイアログで「音声を共有」を有効に）');
    }
    stream.getVideoTracks().forEach((t) => t.stop());
    this.stream = stream;
    this._attach(this.ctx.createMediaStreamSource(stream), { monitor: false, label: 'システム音声' });
  }

  /** 音源ファイル。リハーサル用。 */
  async useFile(file) {
    await this._ensure();
    const el = document.createElement('audio');
    el.src = URL.createObjectURL(file);
    el.loop = true;
    el.crossOrigin = 'anonymous';
    await el.play();
    this.media = el;
    this._attach(this.ctx.createMediaElementSource(el), { monitor: true, label: `音源: ${file.name}` });
  }

  /** 内蔵デモビート。素材の見え方を確認するための仮のDJ。 */
  async useDemo(bpm = 124) {
    await this._ensure();
    const ctx = this.ctx;
    const bus = ctx.createGain();
    bus.gain.value = 0.9;
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    const env = (node, t, peak, dur) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      node.connect(g);
      g.connect(bus);
      return g;
    };
    const kick = (t) => {
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(44, t + 0.11);
      env(o, t, 1.0, 0.24);
      o.start(t); o.stop(t + 0.3);
    };
    const hat = (t, peak) => {
      const s = ctx.createBufferSource(); s.buffer = noise;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7800;
      s.connect(hp); env(hp, t, peak, 0.05);
      s.start(t); s.stop(t + 0.08);
    };
    const snare = (t) => {
      const s = ctx.createBufferSource(); s.buffer = noise;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.7;
      s.connect(bp); env(bp, t, 0.5, 0.16);
      s.start(t); s.stop(t + 0.2);
    };
    let pad = null;
    const padChange = (t) => {
      if (pad) { try { pad.stop(t + 0.4); } catch { /* noop */ } }
      const o = ctx.createOscillator();
      o.type = ['sawtooth', 'square', 'triangle'][(Math.random() * 3) | 0];
      o.frequency.value = 220 * Math.pow(2, ((Math.random() * 12) | 0) / 12);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 400 + Math.random() * 3000;
      const g = ctx.createGain(); g.gain.value = 0.1;
      o.connect(lp); lp.connect(g); g.connect(bus);
      o.start(t);
      pad = o;
    };

    const state = { step: 0, next: ctx.currentTime + 0.1, bpm };
    const tick = () => {
      const spb = 15 / state.bpm; // 16分音符
      while (state.next < ctx.currentTime + 0.25) {
        const t = state.next;
        const s = state.step;
        if (s % 4 === 0) kick(t);
        if (s % 2 === 0) hat(t, s % 4 === 2 ? 0.32 : 0.16);
        else if (Math.random() < 0.25) hat(t, 0.1);
        if (s % 16 === 8) snare(t);
        if (s % 256 === 0) padChange(t);
        state.step++;
        state.next += spb;
      }
    };
    tick();
    const timer = setInterval(tick, 60);
    this._attach(bus, { monitor: true, label: `内蔵ビート ${bpm}BPM` });
    this.demo = {
      stop() {
        clearInterval(timer);
        try { bus.disconnect(); } catch { /* noop */ }
        if (pad) { try { pad.stop(); } catch { /* noop */ } }
      },
      set bpm(v) { state.bpm = v; },
      get bpm() { return state.bpm; },
    };
  }

  _band(lo, hi) {
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const a = Math.max(1, Math.floor(lo / binHz));
    const b = Math.min(this.freq.length - 1, Math.ceil(hi / binHz));
    let s = 0;
    for (let i = a; i <= b; i++) s += this.freq[i];
    return s / ((b - a + 1) * 255);
  }

  /**
   * 帯域内のスペクトル増加分（正のフラックス）。
   * 鳴りっぱなしのベースやパッドは無視して、立ち上がりだけを拾う。
   * DJミックスのように低域が常に埋まっている音源でもキックが取れる。
   */
  _flux(lo, hi) {
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const a = Math.max(1, Math.floor(lo / binHz));
    const b = Math.min(this.freq.length - 1, Math.ceil(hi / binHz));
    let s = 0;
    for (let i = a; i <= b; i++) {
      const d = this.freq[i] - this.prev[i];
      if (d > 0) s += d;
    }
    return s / ((b - a + 1) * 255);
  }

  /** 毎フレーム呼ぶ。音が鳴っていなければ何も起きない。 */
  update(t) {
    const idle = { kick: null, hat: null, snare: null, section: false, level: 0, low: 0, mid: 0, high: 0, novelty: 0, bpm: 0 };
    if (!this.node) return idle;
    this.analyser.getByteFrequencyData(this.freq);

    const s = this.sensitivity;
    const low = this._band(28, 120) * s;
    const lowMid = this._band(120, 420) * s;
    const mid = this._band(420, 2200) * s;
    const high = this._band(6200, 15000) * s;
    const level = (low + lowMid + mid + high) / 4;
    this.level = level;

    const kick = this.kickDet.push(this._flux(28, 130) * s, t);
    const hat = this.hatDet.push(this._flux(6200, 15000) * s, t);
    const snare = this.snareDet.push(this._flux(1200, 2800) * s, t);

    if (kick.fired) {
      this.kickTimes.push(t);
      if (this.kickTimes.length > 9) this.kickTimes.shift();
      const gaps = [];
      for (let i = 1; i < this.kickTimes.length; i++) gaps.push(this.kickTimes[i] - this.kickTimes[i - 1]);
      const good = gaps.filter((g) => g > 0.28 && g < 1.1).sort((a, b) => a - b);
      if (good.length >= 3) this.bpm = Math.round(60 / good[good.length >> 1]);
    }

    // 曲の節目: スペクトル形状の短期平均と長期平均のズレ
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    let sum = 0;
    for (let b = 0; b < NOVELTY_BANDS; b++) {
      const lo = 40 * Math.pow(15000 / 40, b / NOVELTY_BANDS);
      const hi = 40 * Math.pow(15000 / 40, (b + 1) / NOVELTY_BANDS);
      const a0 = Math.max(1, Math.floor(lo / binHz));
      const a1 = Math.min(this.freq.length - 1, Math.max(a0, Math.ceil(hi / binHz)));
      let e = 0;
      for (let i = a0; i <= a1; i++) e += this.freq[i];
      e /= (a1 - a0 + 1) * 255;
      this.profile[b] = e;
      sum += e;
    }
    let novelty = 0;
    if (sum > 1e-4) {
      for (let b = 0; b < NOVELTY_BANDS; b++) {
        const n = this.profile[b] / sum;
        this.short[b] += (n - this.short[b]) * 0.05;
        this.long[b] += (n - this.long[b]) * 0.0025;
        novelty += Math.abs(this.short[b] - this.long[b]);
      }
    }
    this.novelty = novelty;

    let section = false;
    const quiet = level < 0.025;
    if (quiet) { if (this.quietSince === null) this.quietSince = t; }
    else if (this.quietSince !== null) {
      // ブレイクから戻ってきた = 節目
      if (t - this.quietSince > 0.7 && t - this.lastSection > 4) section = true;
      this.quietSince = null;
    }
    if (!section && !quiet && t - this.lastSection > this.sectionHold && novelty > this.sectionThresh) section = true;
    if (!section && !quiet && t - this.lastSection > 110) section = true;
    if (section) {
      this.lastSection = t;
      for (let b = 0; b < NOVELTY_BANDS; b++) this.long[b] = this.short[b];
    }

    this.prev.set(this.freq);
    return { kick, hat, snare, section, level, low, mid, high, novelty, bpm: this.bpm };
  }

  dispose() {
    this.detach();
    if (this.ctx) { this.ctx.close(); this.ctx = null; }
  }
}
