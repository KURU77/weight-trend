/* 体重トレンド — グラフの描画。
 *
 * 外部ライブラリは使わず SVG を組み立てています。色はすべて CSS 変数を参照する
 * クラス（css/style.css の「グラフ」の節）で当てるので、ダークモードに切り替えても
 * 描き直しは要りません。幅は要素の実寸から取るため、再描画は app.js が
 * リサイズ時に呼びます。
 */
(() => {
  'use strict';

  const WT = (window.WT = window.WT || {});
  const S = WT.stats;
  const DAY = S.DAY_MS;

  // ---------- 小道具 ----------

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const r1 = (n) => Math.round(n * 10) / 10;
  const f1 = (n) => n.toFixed(1);
  /** 表示用の符号つき。マイナスは横棒の長い記号にすると小さい字でも見分けやすい。 */
  const sign1 = (n) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(1);
  const px = (n) => Math.round(n * 100) / 100;

  /** 軸に置いてきれいに見える目盛り値を選ぶ（1, 2, 5 の系列）。 */
  function niceTicks(min, max, count) {
    const span = (max - min) || 1;
    const mag = Math.pow(10, Math.floor(Math.log10(span / count)));
    const norm = span / count / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-6; v += step) {
      ticks.push(Math.round(v / step) * step);
    }
    return ticks;
  }

  function fmtDateTick(x, spanDays) {
    const d = new Date(x);
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
    if (spanDays > 400) return `${String(y).slice(2)}/${m}`;
    if (spanDays > 110) return `${m}月`;
    return `${m}/${day}`;
  }

  /** ベースラインから伸びる棒。データ側の端だけ角を丸め、基線側は角のままにする。 */
  function barPath(x, base, end, w, radius) {
    const h = Math.abs(end - base);
    const r = Math.min(radius, w / 2, h);
    const dir = end < base ? 1 : -1; // 1 = 上に伸びる
    const near = end + r * dir;
    return `M${px(x)},${px(base)} L${px(x)},${px(near)} Q${px(x)},${px(end)} ${px(x + r)},${px(end)}`
      + ` L${px(x + w - r)},${px(end)} Q${px(x + w)},${px(end)} ${px(x + w)},${px(near)}`
      + ` L${px(x + w)},${px(base)} Z`;
  }

  function linePath(pts) {
    return pts.map((p, i) => `${i ? 'L' : 'M'}${px(p[0])},${px(p[1])}`).join(' ');
  }

  /** 空のときの案内。グラフの枠だけ残して中央に一言置く。 */
  function empty(el, message) {
    el.innerHTML = `<p class="chart-empty">${esc(message)}</p>`;
  }

  // ---------- 体重トレンド（主役） ----------

  /**
   * 実測を薄い点で、トレンドを太い線で重ねる。目標があれば水平線を引く。
   *
   * @param {HTMLElement} el
   * @param {Array<object>} series stats.buildSeries の戻り
   * @param {{goal:number|null, height:number}} opts
   */
  function trend(el, series, opts = {}) {
    if (series.length === 0) { empty(el, 'まだ記録がありません'); return; }

    const W = Math.max(el.clientWidth || 0, 280);
    const H = opts.height || 250;
    const pad = { t: 18, r: 54, b: 26, l: 42 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const goal = Number.isFinite(opts.goal) ? opts.goal : null;

    // 1点しかないと横幅がつぶれるので、前後半日ぶんの幅を持たせる
    let x0 = series[0].x, x1 = series[series.length - 1].x;
    if (x1 === x0) { x0 -= DAY / 2; x1 += DAY / 2; }
    const spanDays = (x1 - x0) / DAY;

    let lo = Infinity, hi = -Infinity;
    for (const p of series) {
      lo = Math.min(lo, p.w, p.trend);
      hi = Math.max(hi, p.w, p.trend);
    }
    // 目標が視野の外だと「あとどれくらい」が見えないので、離れすぎない限り軸に入れる
    if (goal !== null && goal > lo - (hi - lo || 2) * 2.5 && goal < hi + (hi - lo || 2) * 2.5) {
      lo = Math.min(lo, goal); hi = Math.max(hi, goal);
    }
    const margin = Math.max((hi - lo) * 0.12, 0.4);
    lo -= margin; hi += margin;

    const sx = (x) => pad.l + ((x - x0) / (x1 - x0)) * iw;
    const sy = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ih;

    const parts = [];

    // 目盛り線と縦軸のラベル
    for (const t of niceTicks(lo, hi, 4)) {
      const y = sy(t);
      parts.push(`<line class="c-grid" x1="${px(pad.l)}" y1="${px(y)}" x2="${px(pad.l + iw)}" y2="${px(y)}"/>`);
      parts.push(`<text class="c-axis" x="${px(pad.l - 8)}" y="${px(y + 4)}" text-anchor="end">${r1(t)}</text>`);
    }

    // 横軸のラベル
    const tickCount = Math.max(2, Math.min(6, Math.floor(iw / 78)));
    for (let i = 0; i <= tickCount; i++) {
      const x = x0 + ((x1 - x0) * i) / tickCount;
      parts.push(`<text class="c-axis" x="${px(sx(x))}" y="${px(H - 8)}" text-anchor="${i === 0 ? 'start' : i === tickCount ? 'end' : 'middle'}">${esc(fmtDateTick(x, spanDays))}</text>`);
    }

    // 目標線。ふつうの目盛りと見分けたいので破線にし、名前を添える。
    if (goal !== null && goal >= lo && goal <= hi) {
      const y = sy(goal);
      parts.push(`<line class="c-goal" x1="${px(pad.l)}" y1="${px(y)}" x2="${px(pad.l + iw)}" y2="${px(y)}"/>`);
      parts.push(`<text class="c-goal-label" x="${px(pad.l + 4)}" y="${px(y - 6)}">目標 ${f1(goal)}</text>`);
    }

    // 実測。日々のばらつきそのものなので、点は小さく淡く置く。
    const dots = series.map((p) => `<circle class="c-raw" cx="${px(sx(p.x))}" cy="${px(sy(p.w))}" r="2.6"/>`).join('');

    // トレンド線
    const tp = series.map((p) => [sx(p.x), sy(p.trend)]);
    parts.push(`<path class="c-area" d="${linePath(tp)} L${px(tp[tp.length - 1][0])},${px(pad.t + ih)} L${px(tp[0][0])},${px(pad.t + ih)} Z"/>`);
    parts.push(dots);
    parts.push(`<path class="c-trend" d="${linePath(tp)}"/>`);

    // 直近の値だけ線の先に書き出す（全点に数字を振ると読めなくなる）
    const last = series[series.length - 1];
    const lx = sx(last.x), ly = sy(last.trend);
    parts.push(`<circle class="c-end" cx="${px(lx)}" cy="${px(ly)}" r="4.5"/>`);
    parts.push(`<text class="c-end-label" x="${px(Math.min(lx + 10, W - 4))}" y="${px(ly + 4)}">${f1(last.trend)}</text>`);

    // 触ったところを読むための層
    parts.push(`<g class="c-cursor" hidden><line class="c-cursor-line" y1="${px(pad.t)}" y2="${px(pad.t + ih)}"/><circle class="c-cursor-dot" r="4.5"/></g>`);
    parts.push(`<rect class="c-hit" x="${px(pad.l)}" y="${px(pad.t)}" width="${px(iw)}" height="${px(ih)}" fill="transparent"/>`);

    el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"`
      + ` aria-label="体重トレンドの推移。実測${series.length}件、現在のトレンドは${f1(last.trend)}kg。"`
      + ` tabindex="0">${parts.join('')}</svg><div class="chart-tip" hidden></div>`;

    attachCursor(el, series, { sx, sy, pad, iw, W });
  }

  /** 指でなぞる／マウスを載せると、その日の実測とトレンドを吹き出しで出す。 */
  function attachCursor(el, series, geo) {
    const svg = el.querySelector('svg');
    const cursor = el.querySelector('.c-cursor');
    const cline = el.querySelector('.c-cursor-line');
    const cdot = el.querySelector('.c-cursor-dot');
    const tip = el.querySelector('.chart-tip');
    let index = -1;

    function show(i) {
      if (i < 0 || i >= series.length) return;
      index = i;
      const p = series[i];
      const x = geo.sx(p.x), y = geo.sy(p.trend);
      cline.setAttribute('x1', px(x)); cline.setAttribute('x2', px(x));
      cdot.setAttribute('cx', px(x)); cdot.setAttribute('cy', px(y));
      cursor.hidden = false;
      tip.innerHTML = `<b>${p.d.slice(5).replace('-', '/')}（${S.weekdayJa(p.d)}）</b>`
        + `<span><i class="key key-trend"></i>トレンド <b>${f1(p.trend)}</b> kg</span>`
        + `<span><i class="key key-raw"></i>実測 <b>${f1(p.w)}</b> kg</span>`
        + (p.f !== null ? `<span><i class="key key-fat"></i>体脂肪 <b>${f1(p.f)}</b> %</span>` : '');
      tip.hidden = false;
      // 端では吹き出しが切れるので、内側に折り返す
      const tw = tip.offsetWidth || 150;
      tip.style.left = `${Math.max(4, Math.min(x - tw / 2, geo.W - tw - 4))}px`;
      tip.style.top = `${Math.max(0, y - tip.offsetHeight - 14)}px`;
    }

    function hide() {
      cursor.hidden = true;
      tip.hidden = true;
      index = -1;
    }

    function nearest(clientX) {
      const rect = svg.getBoundingClientRect();
      const x = clientX - rect.left;
      let best = 0, bestD = Infinity;
      for (let i = 0; i < series.length; i++) {
        const d = Math.abs(geo.sx(series[i].x) - x);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }

    svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
    svg.addEventListener('pointerdown', (e) => show(nearest(e.clientX)));
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = index < 0 ? series.length - 1 : index + (e.key === 'ArrowRight' ? 1 : -1);
        show(Math.max(0, Math.min(series.length - 1, next)));
      } else if (e.key === 'Escape') hide();
    });
  }

  // ---------- 週ごとの増減 ----------

  /** 各週の終わりのトレンド値を拾って前週との差にする。実測の平均より跳ねにくい。 */
  function weeklyDeltas(series, weeks) {
    if (series.length < 2) return [];
    const byWeek = new Map();
    for (const p of series) byWeek.set(S.weekStart(p.d), p.trend); // 同じ週は後の値で上書き
    const keys = [...byWeek.keys()].sort();
    const out = [];
    for (let i = 1; i < keys.length; i++) {
      // 週が飛んでいたら比較しない（記録の空白を「変化なし」と誤読させない）
      if (S.diffDays(keys[i], keys[i - 1]) > 7) continue;
      out.push({ key: keys[i], value: byWeek.get(keys[i]) - byWeek.get(keys[i - 1]) });
    }
    return out.slice(-weeks);
  }

  /**
   * 減った週は青、増えた週は赤。ゼロを挟んだ発散配色にして、
   * 健康的とされる −1.0〜−0.5 kg/週の帯を背景に敷く。
   */
  function weekly(el, series, opts = {}) {
    const H = opts.height || 190;
    const data = weeklyDeltas(series, opts.weeks || 14);
    if (data.length === 0) { empty(el, '週ごとの増減は、1週間ぶんの記録がたまると出ます'); return; }

    const W = Math.max(el.clientWidth || 0, 280);
    const pad = { t: 14, r: 12, b: 24, l: 42 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;

    const peak = Math.max(1.2, ...data.map((d) => Math.abs(d.value))) * 1.15;
    const sy = (v) => pad.t + (1 - (v + peak) / (peak * 2)) * ih;
    const band = iw / data.length;
    const bw = Math.min(24, band * 0.62);

    const parts = [];

    // 健康的なペースの帯
    const bandTop = sy(-0.5), bandBottom = sy(-1.0);
    parts.push(`<rect class="c-zone" x="${px(pad.l)}" y="${px(bandTop)}" width="${px(iw)}" height="${px(bandBottom - bandTop)}"/>`);

    for (const t of niceTicks(-peak, peak, 4)) {
      const y = sy(t);
      parts.push(`<line class="c-grid" x1="${px(pad.l)}" y1="${px(y)}" x2="${px(pad.l + iw)}" y2="${px(y)}"/>`);
      parts.push(`<text class="c-axis" x="${px(pad.l - 8)}" y="${px(y + 4)}" text-anchor="end">${t > 0 ? '+' : t < 0 ? '−' : ''}${Math.abs(r1(t))}</text>`);
    }

    const zero = sy(0);
    parts.push(`<line class="c-baseline" x1="${px(pad.l)}" y1="${px(zero)}" x2="${px(pad.l + iw)}" y2="${px(zero)}"/>`);

    const step = Math.ceil(data.length / Math.max(2, Math.floor(iw / 54)));
    data.forEach((d, i) => {
      const x = pad.l + band * i + (band - bw) / 2;
      const cls = d.value <= 0 ? 'down' : 'up';
      parts.push(`<path class="c-bar ${cls}" d="${barPath(x, zero, sy(d.value), bw, 4)}"><title>${esc(d.key)}の週 ${sign1(d.value)}kg</title></path>`);
      if (i % step === 0 || i === data.length - 1) {
        const m = Number(d.key.slice(5, 7)), day = Number(d.key.slice(8, 10));
        parts.push(`<text class="c-axis" x="${px(x + bw / 2)}" y="${px(H - 7)}" text-anchor="middle">${m}/${day}</text>`);
      }
    });

    // いちばん新しい週だけ数字を出す
    const lastIdx = data.length - 1;
    const last = data[lastIdx];
    const lx = pad.l + band * lastIdx + band / 2;
    const ly = sy(last.value);
    parts.push(`<text class="c-bar-label" x="${px(lx)}" y="${px(last.value <= 0 ? ly + 15 : ly - 7)}" text-anchor="middle">${sign1(last.value)}</text>`);

    el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"`
      + ` aria-label="週ごとの体重の増減。直近の週は${last.value > 0 ? 'プラス' : 'マイナス'}${Math.abs(r1(last.value))}kg。">${parts.join('')}</svg>`;
  }

  // ---------- 体組成（小さい折れ線を2つ並べる） ----------

  /**
   * 脂肪量と除脂肪量。どちらも kg なので、1枚に2軸を入れず横並びの2枚に分ける。
   * 「体重は減っているが中身は何が減ったのか」がここで分かる。
   */
  function composition(el, series, opts = {}) {
    const pts = series.filter((p) => p.fatMass !== null);
    if (pts.length < 2) {
      empty(el, '体脂肪率も記録すると、脂肪量と除脂肪量の推移が出ます');
      return;
    }
    el.innerHTML = `
      <div class="mini-grid">
        <figure class="mini"><figcaption><i class="key key-fat"></i>脂肪量 <b class="mini-now"></b> kg</figcaption><div class="mini-plot" data-k="fat"></div></figure>
        <figure class="mini"><figcaption><i class="key key-lean"></i>除脂肪量 <b class="mini-now"></b> kg</figcaption><div class="mini-plot" data-k="lean"></div></figure>
      </div>`;
    const last = pts[pts.length - 1];
    const caps = el.querySelectorAll('.mini-now');
    caps[0].textContent = f1(last.fatMass);
    caps[1].textContent = f1(last.leanMass);
    miniLine(el.querySelector('[data-k="fat"]'), pts.map((p) => [p.x, p.fatMass]), { cls: 'fat', height: opts.height || 130 });
    miniLine(el.querySelector('[data-k="lean"]'), pts.map((p) => [p.x, p.leanMass]), { cls: 'lean', height: opts.height || 130 });
  }

  function miniLine(el, pairs, opts) {
    const W = Math.max(el.clientWidth || 0, 140);
    const H = opts.height;
    const pad = { t: 10, r: 8, b: 18, l: 34 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const x0 = pairs[0][0], x1 = pairs[pairs.length - 1][0] || pairs[0][0] + DAY;
    let lo = Math.min(...pairs.map((p) => p[1]));
    let hi = Math.max(...pairs.map((p) => p[1]));
    const m = Math.max((hi - lo) * 0.18, 0.3);
    lo -= m; hi += m;
    const sx = (x) => pad.l + (x1 === x0 ? iw / 2 : ((x - x0) / (x1 - x0)) * iw);
    const sy = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ih;

    const parts = [];
    for (const t of niceTicks(lo, hi, 3)) {
      const y = sy(t);
      parts.push(`<line class="c-grid" x1="${px(pad.l)}" y1="${px(y)}" x2="${px(pad.l + iw)}" y2="${px(y)}"/>`);
      parts.push(`<text class="c-axis" x="${px(pad.l - 6)}" y="${px(y + 4)}" text-anchor="end">${r1(t)}</text>`);
    }
    const line = pairs.map((p) => [sx(p[0]), sy(p[1])]);
    parts.push(`<path class="c-line ${opts.cls}" d="${linePath(line)}"/>`);
    const e = line[line.length - 1];
    parts.push(`<circle class="c-end ${opts.cls}" cx="${px(e[0])}" cy="${px(e[1])}" r="4"/>`);
    parts.push(`<text class="c-axis" x="${px(pad.l)}" y="${px(H - 5)}">${esc(fmtDateTick(x0, (x1 - x0) / DAY))}</text>`);
    parts.push(`<text class="c-axis" x="${px(pad.l + iw)}" y="${px(H - 5)}" text-anchor="end">${esc(fmtDateTick(x1, (x1 - x0) / DAY))}</text>`);

    el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${parts.join('')}</svg>`;
  }

  // ---------- 記録カレンダー ----------

  /** 記録した日を塗った週×曜日のマス目。続けられているかを一目で確かめる用。 */
  function calendar(el, entries) {
    const cell = 13, gap = 3;
    const avail = Math.max(el.clientWidth || 0, 200) - 22; // 左の曜日ラベルぶん
    const weeks = Math.max(6, Math.min(26, Math.floor(avail / (cell + gap))));
    const days = new Set(entries.map((e) => e.d));
    const today = S.todayKey();
    const startMonday = S.weekStart(S.addDays(today, -(weeks - 1) * 7));

    let cols = '';
    for (let w = 0; w < weeks; w++) {
      let col = '';
      for (let d = 0; d < 7; d++) {
        const key = S.addDays(startMonday, w * 7 + d);
        if (key > today) { col += '<i class="cal-cell is-future"></i>'; continue; }
        const on = days.has(key);
        col += `<i class="cal-cell${on ? ' is-on' : ''}${key === today ? ' is-today' : ''}" title="${key}${on ? ' 記録あり' : ''}"></i>`;
      }
      cols += `<div class="cal-col">${col}</div>`;
    }
    el.innerHTML = `<div class="cal"><div class="cal-days"><span>月</span><span>水</span><span>金</span><span>日</span></div><div class="cal-grid">${cols}</div></div>`;
  }

  WT.charts = { trend, weekly, composition, calendar, weeklyDeltas };
})();
