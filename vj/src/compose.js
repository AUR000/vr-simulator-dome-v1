// 構図の生成。キックごとにページを解体・再構成する。
// 座標はすべて出力キャンバスに対する 0..1 の正規化値。

const rnd = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
const rndInt = (a, b) => Math.floor(rnd(a, b + 1));
const chance = (p) => Math.random() < p;
const choice = (arr) => arr[(Math.random() * arr.length) | 0];

/** kind の重み付きで素材を引く。 */
function picker(pool) {
  const by = { image: [], text: [], rule: [], spread: [], fragment: [] };
  for (const e of pool) (by[e.kind] || by.fragment).push(e);
  const nonEmpty = (ks) => ks.filter((k) => by[k].length);
  return (prefer = ['image', 'fragment', 'spread', 'text']) => {
    const ks = nonEmpty(prefer);
    if (!ks.length) return pool.length ? choice(pool) : null;
    return choice(by[choice(ks)]);
  };
}

function item(el, x, y, w, h, extra = {}) {
  return {
    el, x, y, w, h,
    rot: 0, alpha: 1, fit: 'cover', layer: 'work', solid: null, flipX: false, flipY: false,
    ...extra,
  };
}

/** 矩形を再帰的に割る。誌面のグリッドを壊して組み直す基本形。 */
function subdivide(count) {
  let cells = [{ x: 0, y: 0, w: 1, h: 1 }];
  while (cells.length < count) {
    cells.sort((a, b) => b.w * b.h - a.w * a.h);
    const c = cells.shift();
    const r = rnd(0.28, 0.72);
    if (c.w * 1.05 >= c.h) {
      cells.push({ x: c.x, y: c.y, w: c.w * r, h: c.h }, { x: c.x + c.w * r, y: c.y, w: c.w * (1 - r), h: c.h });
    } else {
      cells.push({ x: c.x, y: c.y, w: c.w, h: c.h * r }, { x: c.x, y: c.y + c.h * r, w: c.w, h: c.h * (1 - r) });
    }
  }
  return cells;
}

const GENERATORS = {
  // 版面をグリッドごと組み替える
  subdiv(pick, o) {
    const items = [];
    for (const c of subdivide(rndInt(3, Math.round(4 + 12 * o.density)))) {
      if (chance(0.16)) { items.push(item(null, c.x, c.y, c.w, c.h, { solid: chance(0.55) ? 0 : 1 })); continue; }
      const el = pick(chance(0.25) ? ['text', 'rule'] : ['image', 'fragment', 'spread']);
      if (el) items.push(item(el, c.x, c.y, c.w, c.h, { flipX: chance(0.12) }));
    }
    return items;
  },

  // 帯。誌面を短冊に切って別のページと入れ替える
  bands(pick, o) {
    const items = [];
    const n = rndInt(3, Math.round(4 + 8 * o.density));
    const vertical = chance(0.45);
    const ws = Array.from({ length: n }, () => rnd(0.4, 1.6));
    const sum = ws.reduce((a, b) => a + b, 0);
    let p = 0;
    for (const w of ws) {
      const s = w / sum;
      const r = vertical ? { x: p, y: 0, w: s, h: 1 } : { x: 0, y: p, w: 1, h: s };
      p += s;
      if (chance(0.14)) { items.push(item(null, r.x, r.y, r.w, r.h, { solid: chance(0.5) ? 0 : 1 })); continue; }
      const el = pick(['image', 'spread', 'fragment']);
      if (el) items.push(item(el, r.x, r.y, r.w, r.h, { flipY: chance(0.15) }));
    }
    return items;
  },

  // 主役ひとつ + 破片
  hero(pick, o) {
    const items = [];
    const big = pick(['spread', 'image']);
    const w = rnd(0.55, 1.0);
    const h = rnd(0.55, 1.0);
    if (big) items.push(item(big, rnd(0, 1 - w), rnd(0, 1 - h), w, h));
    const n = rndInt(2, Math.round(3 + 7 * o.density));
    for (let i = 0; i < n; i++) {
      const el = pick(['text', 'fragment', 'image', 'rule']);
      if (!el) continue;
      const sw = rnd(0.1, 0.42);
      items.push(item(el, rnd(-0.05, 1 - sw * 0.6), rnd(-0.05, 0.95), sw, sw / Math.max(0.25, el.aspect) * rnd(0.7, 1.4), {
        rot: chance(0.5) ? rnd(-0.28, 0.28) : 0,
        fit: 'contain',
      }));
    }
    return items;
  },

  // 破片。細長い板が斜めに走る
  shards(pick, o) {
    const items = [];
    const n = rndInt(6, Math.round(8 + 16 * o.density));
    for (let i = 0; i < n; i++) {
      const len = rnd(0.3, 1.5);
      const thick = rnd(0.012, 0.12);
      const rot = rnd(-Math.PI / 2, Math.PI / 2);
      const x = rnd(-0.2, 1);
      const y = rnd(-0.2, 1);
      if (chance(0.42)) {
        items.push(item(null, x, y, len, thick, { rot, solid: chance(0.6) ? 0 : 1, layer: chance(0.45) ? 'ink' : 'work' }));
      } else {
        const el = pick(['fragment', 'image', 'text']);
        if (el) items.push(item(el, x, y, len, thick, { rot }));
      }
    }
    return items;
  },

  // 散らす。回転した板が重なる
  scatter(pick, o) {
    const items = [];
    const n = rndInt(4, Math.round(5 + 10 * o.density));
    for (let i = 0; i < n; i++) {
      const el = pick(['image', 'fragment', 'spread', 'text']);
      if (!el) continue;
      const w = rnd(0.16, 0.62);
      items.push(item(el, rnd(-0.12, 0.96), rnd(-0.12, 0.96), w, w / Math.max(0.2, el.aspect) * rnd(0.8, 1.25), {
        rot: rnd(-0.42, 0.42),
        alpha: chance(0.2) ? rnd(0.45, 0.85) : 1,
      }));
    }
    return items;
  },

  // 同じ要素を敷き詰める
  tile(pick, o) {
    const items = [];
    const cols = rndInt(2, Math.round(3 + 5 * o.density));
    const rows = Math.max(1, Math.round(cols / Math.max(0.3, o.aspect)));
    const els = [pick(['image', 'fragment', 'text']), pick(['image', 'fragment', 'text'])].filter(Boolean);
    if (!els.length) return items;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const el = els[(r + c) % els.length];
        items.push(item(el, c / cols, r / rows, 1 / cols, 1 / rows, {
          flipX: (c & 1) === 1 && chance(0.7),
          flipY: (r & 1) === 1 && chance(0.4),
        }));
      }
    }
    return items;
  },

  // 積む。ページが束のようにずれて重なる
  stack(pick, o) {
    const items = [];
    const n = rndInt(3, Math.round(4 + 7 * o.density));
    const bx = rnd(0.02, 0.35);
    const by = rnd(0.02, 0.35);
    const w = rnd(0.4, 0.72);
    const dx = rnd(-0.06, 0.06);
    const dy = rnd(-0.05, 0.06);
    const dr = rnd(-0.06, 0.06);
    for (let i = 0; i < n; i++) {
      const el = pick(["spread", "image", "text"]);
      if (!el) continue;
      items.push(item(el, bx + dx * i, by + dy * i, w, w / Math.max(0.25, el.aspect), { rot: dr * i, fit: 'contain' }));
    }
    return items;
  },

  // 余白。ほとんど白のまま、要素をひとつだけ置く
  space(pick) {
    const items = [];
    const n = rndInt(1, 3);
    for (let i = 0; i < n; i++) {
      const el = pick(['text', 'fragment', 'rule', 'image']);
      if (!el) continue;
      const w = rnd(0.1, 0.36);
      items.push(item(el, rnd(0.04, 0.96 - w), rnd(0.04, 0.9), w, w / Math.max(0.25, el.aspect), { fit: 'contain' }));
    }
    return items;
  },

  // ドーム専用: 放射のくさび
  wedges(pick, o) {
    const items = [];
    const n = rndInt(4, Math.round(6 + 10 * o.density));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd(-0.1, 0.1);
      const len = rnd(0.25, 0.5);
      const el = pick(['image', 'fragment', 'text']);
      const mid = 0.5 - len / 2;
      items.push(item(el, 0.5 + Math.cos(a) * mid - len / 2, 0.5 + Math.sin(a) * mid - len / 2 * 0.28, len, len * 0.28, {
        rot: a + Math.PI / 2, solid: el ? null : 0,
      }));
    }
    return items;
  },

  // ドーム専用: 同心の輪
  rings(pick, o) {
    const items = [];
    const n = rndInt(3, Math.round(3 + 5 * o.density));
    for (let i = n; i >= 1; i--) {
      const r = (i / n) * rnd(0.85, 1.0);
      const el = pick(['spread', 'image', 'fragment']);
      items.push(item(el, 0.5 - r / 2, 0.5 - r / 2, r, r, { solid: el ? null : (i & 1), circle: true }));
    }
    return items;
  },
};

// 全面を埋める型を厚めに。余白の型(space)は息継ぎとしてたまに出る程度にする。
const FLAT_WEIGHTS = {
  subdiv: 5, bands: 4, tile: 3, hero: 3, shards: 3, scatter: 3, stack: 2, space: 1,
};
const DOME_WEIGHTS = {
  ...FLAT_WEIGHTS, rings: 4, wedges: 3, subdiv: 4, stack: 1,
};

function weighted(table, avoid) {
  const keys = Object.keys(table).filter((k) => k !== avoid);
  const total = keys.reduce((a, k) => a + table[k], 0);
  let r = Math.random() * total;
  for (const k of keys) { r -= table[k]; if (r <= 0) return k; }
  return keys[keys.length - 1];
}

/**
 * 構図をひとつ組む。
 * @param {object} o
 * @param {Array} o.pool     素材
 * @param {number} o.aspect  出力の縦横比 (w/h)
 * @param {number} o.density 密度 0..1
 * @param {object} o.palette 現在の色の世界
 * @param {boolean} o.dome   ドームマスター出力か
 * @param {string=} o.avoid  直前のジェネレータ名（続けて同じものを引かない）
 */
export function compose(o) {
  const pool = o.pool;
  if (!pool || !pool.length) return { gen: 'empty', items: [] };
  const pick = picker(pool);
  const gen = weighted(o.dome ? DOME_WEIGHTS : FLAT_WEIGHTS, o.avoid);

  const ctx = { ...o, pick, density: o.density ?? 0.5, aspect: o.aspect ?? 16 / 9 };
  const items = GENERATORS[gen](pick, ctx) || [];

  // 画面がすかすかになったときは下に一枚敷く。誌面は端まで埋まっているのが基本。
  if (gen !== 'space') {
    const cover = items.reduce((a, it) => a + Math.min(1, Math.abs(it.w)) * Math.min(1, Math.abs(it.h)), 0);
    if (cover < 0.75 && chance(0.8)) {
      const base = pick(['spread', 'image', 'fragment']);
      // 黒・青焼きは screen 合成なので、全面に明るい版を敷くと画が飛ぶ
      const screen = o.palette.op === 'screen';
      items.unshift(base
        ? item(base, 0, 0, 1, 1, { alpha: screen ? rnd(0.45, 0.8) : (chance(0.3) ? rnd(0.5, 0.9) : 1) })
        : item(null, 0, 0, 1, 1, { solid: screen ? 0 : (chance(0.5) ? 0 : 1) }));
    }
  }

  // 上に乗る硬いグラフィック（黒/白/差し色の板と線）
  const hardN = rndInt(0, 4 + Math.round(o.density * 4));
  for (let i = 0; i < hardN; i++) {
    const color = choice(o.palette.hard);
    const line = chance(0.55);
    const len = line ? rnd(0.35, 1.4) : rnd(0.08, 0.45);
    items.push(item(null, rnd(-0.15, 1), rnd(-0.15, 1), len, line ? rnd(0.002, 0.014) : len * rnd(0.2, 1.6), {
      rot: chance(0.6) ? rnd(-Math.PI / 2, Math.PI / 2) : 0,
      layer: 'ink', hard: color,
    }));
  }

  // ごくたまに色が残る（本の写真がそのまま出てくる）
  if (o.palette.colorLeak) {
    for (const it of items) {
      if (it.el && it.el.kind !== 'text' && chance(o.palette.colorLeak)) it.layer = 'color';
    }
  }

  return { gen, items };
}
