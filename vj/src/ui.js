// 操作パネル。本番では H で消す。

import { PALETTES } from './render.js';

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  kids.forEach((c) => n.append(c));
  return n;
};

function section(title, ...kids) {
  return el('section', {}, el('h2', { text: title }), ...kids);
}

function slider(label, min, max, step, value, oninput) {
  const out = el('span', { class: 'val', text: String(value) });
  const input = el('input', { type: 'range', min, max, step, value, oninput: (e) => { out.textContent = e.target.value; oninput(Number(e.target.value)); } });
  return el('label', { class: 'slider' }, el('span', { text: label }), input, out);
}

function buttonRow(...b) { return el('div', { class: 'row' }, ...b); }

export function buildUI(root, vj, ASPECTS) {
  const status = el('div', { class: 'status' });
  const meter = el('div', { class: 'meter' }, el('i'));
  const bar = meter.firstElementChild;
  const audioLabel = el('div', { class: 'sub', text: '音: 未接続' });
  const quality = el('select', {},
    el('option', { value: 'low', text: '取り込み 低（軽い）' }),
    el('option', { value: 'mid', text: '取り込み 中', selected: 'selected' }),
    el('option', { value: 'high', text: '取り込み 高（重い）' }));

  const progress = el('div', { class: 'sub' });

  async function ingest(fn) {
    progress.textContent = '解体中…';
    root.classList.add('busy');
    try {
      await fn(quality.value, (p) => {
        progress.textContent = `解体中 ${p.done}/${p.total}ページ ・ ${p.elements}要素 ・ ${p.mb.toFixed(0)}MB`;
      });
      progress.textContent = '';
    } catch (err) {
      progress.textContent = `読み込めませんでした: ${err.message}`;
    } finally {
      root.classList.remove('busy');
    }
  }

  const pdfInput = el('input', {
    type: 'file', accept: 'application/pdf',
    onchange: (e) => e.target.files[0] && ingest((q, p) => vj.loadPdf(e.target.files[0], q, p)),
  });
  const imgInput = el('input', {
    type: 'file', accept: 'image/*', multiple: 'multiple',
    onchange: (e) => e.target.files.length && ingest((q, p) => vj.loadImages([...e.target.files], q, p)),
  });
  const audioInput = el('input', {
    type: 'file', accept: 'audio/*',
    onchange: (e) => e.target.files[0] && vj.audio.useFile(e.target.files[0]).then(sync).catch(fail),
  });

  const fail = (err) => { audioLabel.textContent = `音: ${err.message}`; };
  const fileBtn = (text, input) => el('label', { class: 'file' }, el('span', { text }), input);

  const paletteBtns = [];
  const paletteRow = buttonRow(
    el('button', { text: '自動', onclick: () => vj.setPalette('auto') }),
    ...PALETTES.map((p) => {
      const b = el('button', { class: 'sec', text: p.name, onclick: () => vj.setPalette(p.key) });
      paletteBtns.push([p.key, b]);
      return b;
    }));

  const resNote = el('div', { class: 'sub' });
  const resSel = el('select', { onchange: (e) => vj.setResolution(Number(e.target.value)) },
    ...[960, 1280, 1600, 1920, 2560].map((px) => el('option', { value: px, text: `${px}px`, ...(px === vj.state.maxLongSide ? { selected: 'selected' } : {}) })));

  const aspectSel = el('select', { onchange: (e) => vj.setAspect(e.target.value) },
    ...Object.entries(ASPECTS).map(([k, a]) => el('option', { value: k, text: a.label, ...(k === vj.state.aspect ? { selected: 'selected' } : {}) })));

  const toggles = buttonRow(
    el('button', { class: 'sec', text: '停止(G)', onclick: () => { vj.state.freeze = !vj.state.freeze; sync(); } }),
    el('button', { class: 'sec', text: '暗転(B)', onclick: () => { vj.state.blackout = !vj.state.blackout; sync(); } }),
    el('button', { class: 'sec', text: '反転(I)', onclick: () => { vj.state.invert = !vj.state.invert; sync(); } }),
    el('button', { class: 'sec', text: '組み替え(Space)', onclick: () => vj.recompose(true) }));

  const help = el('div', { class: 'help hidden' }, el('pre', {
    text: [
      'H          パネルの表示/非表示',
      'F          全画面',
      'Space      いま組み替える',
      '1 2 3 4    白 / 青焼き / 黒 / ゼロックス',
      '0          色の世界を自動に戻す',
      'G          構図を止める / 戻す',
      'B          暗転',
      'I          反転',
      'S          素材の束を引き直す',
      '[ ]        密度',
      '- =        組み替え間隔（何発のキックで組み替えるか）',
      'D          出力サイズを切り替え',
    ].join('\n'),
  }));

  root.append(
    section('素材（本一冊）',
      buttonRow(fileBtn('PDFを選ぶ', pdfInput), fileBtn('画像を選ぶ', imgInput)),
      buttonRow(quality),
      progress,
      status),
    section('音',
      buttonRow(
        el('button', { text: 'マイク', onclick: () => vj.audio.useMic().then(sync).catch(fail) }),
        el('button', { class: 'sec', text: 'システム音声', onclick: () => vj.audio.useSystemAudio().then(sync).catch(fail) }),
        fileBtn('音源ファイル', audioInput),
        el('button', { class: 'sec', text: '内蔵ビート', onclick: () => vj.audio.useDemo().then(sync).catch(fail) })),
      audioLabel,
      meter,
      slider('感度', 0.3, 3, 0.05, 1, (v) => { vj.audio.sensitivity = v; }),
      slider('節目の出やすさ', 0.1, 0.5, 0.01, 0.24, (v) => { vj.audio.sectionThresh = v; })),
    section('画',
      slider('密度', 0.05, 1, 0.01, vj.state.density, (v) => { vj.state.density = v; }),
      slider('組み替え間隔（キック）', 1, 8, 1, 1, (v) => { vj.state.everyN = v; }),
      slider('震え（ハイハット）', 0, 2, 0.05, 1, (v) => { vj.state.shakeAmount = v; }),
      slider('横ずれ', 0, 2, 0.05, 0.8, (v) => { vj.state.glitchAmount = v; }),
      el('div', { class: 'sub', text: '色の世界' }),
      paletteRow,
      slider('質感（グレイン）', 0, 2, 0.05, 1, (v) => { vj.state.grain = v; }),
      el('div', { class: 'sub', text: '出力' }),
      buttonRow(aspectSel, resSel, el('button', { class: 'sec', text: '全画面(F)', onclick: enterFullscreen })),
      resNote,
      toggles),
    help);

  function enterFullscreen() {
    document.documentElement.requestFullscreen?.().catch(() => {});
  }

  function sync() {
    const s = vj.state;
    const src = vj.source;
    status.textContent = src.elements
      ? `${src.name} ｜ ${src.elements}要素 ｜ ${src.pages}/${src.totalPages ?? src.pages}ページ ｜ ${src.mb.toFixed(0)}MB`
      : '素材が未読込です。PDFか画像を選んでください。';
    audioLabel.textContent = `音: ${vj.audio.label}${vj.audio.bpm ? ` ・ ${vj.audio.bpm}BPM` : ''}`;
    for (const [key, b] of paletteBtns) b.classList.toggle('on', s.paletteMode === 'manual' && s.paletteKey === key);
    aspectSel.value = s.aspect;
    resSel.value = String(s.maxLongSide);
    resNote.textContent = vj.autoScaleSteps
      ? `コマ落ちのため自動で ${vj.renderer.W}×${vj.renderer.H} に下げています`
      : `描画 ${vj.renderer.W}×${vj.renderer.H}`;
    root.classList.toggle('freeze', s.freeze);
  }

  vj.on(sync);
  sync();

  let tick = 0;
  const raf = () => {
    requestAnimationFrame(raf);
    if (root.classList.contains('hidden')) return;
    bar.style.width = `${Math.min(100, (vj.audio.level || 0) * 260)}%`;
    if (++tick % 20 === 0) {
      audioLabel.textContent = `音: ${vj.audio.label}${vj.audio.bpm ? ` ・ ${vj.audio.bpm}BPM` : ''} ・ ${vj.fps.toFixed(0)}fps`;
    }
  };
  raf();

  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const s = vj.state;
    switch (e.key) {
      case 'h': case 'H': root.classList.toggle('hidden'); break;
      case 'f': case 'F': enterFullscreen(); break;
      case ' ': e.preventDefault(); vj.recompose(true); break;
      case '1': vj.setPalette('white'); break;
      case '2': vj.setPalette('blue'); break;
      case '3': vj.setPalette('black'); break;
      case '4': vj.setPalette('xerox'); break;
      case '0': vj.setPalette('auto'); break;
      case 'g': case 'G': s.freeze = !s.freeze; sync(); break;
      case 'b': case 'B': s.blackout = !s.blackout; sync(); break;
      case 'i': case 'I': s.invert = !s.invert; sync(); break;
      case 's': case 'S': vj.reshuffle(); vj.recompose(true); break;
      case '[': s.density = Math.max(0.05, s.density - 0.05); break;
      case ']': s.density = Math.min(1, s.density + 0.05); break;
      case '-': s.everyN = Math.min(8, s.everyN + 1); break;
      case '=': s.everyN = Math.max(1, s.everyN - 1); break;
      case 'd': case 'D': {
        const keys = Object.keys(ASPECTS);
        vj.setAspect(keys[(keys.indexOf(s.aspect) + 1) % keys.length]);
        break;
      }
      case '?': help.classList.toggle('hidden'); break;
      default: break;
    }
  });

  // ドラッグ&ドロップでも素材を入れられる
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    const pdf = files.find((f) => f.type === 'application/pdf');
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    const audio = files.find((f) => f.type.startsWith('audio/'));
    if (pdf) ingest((q, p) => vj.loadPdf(pdf, q, p));
    else if (imgs.length) ingest((q, p) => vj.loadImages(imgs, q, p));
    if (audio) vj.audio.useFile(audio).then(sync).catch(fail);
  });
}
