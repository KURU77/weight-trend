/* 体重トレンド — 体重計アプリから書き出した CSV の取り込み。
 *
 * eufy（EufyLife）、Withings、タニタ ヘルスプラネット、オムロン connect、
 * Renpho、Apple ヘルスケアなど、書き出しの形はアプリごとにばらばらです。
 * ここでは特定のアプリを決め打ちせず、
 *   1. 区切り文字と見出し行を推測する
 *   2. 見出しの言葉と値の範囲から「日付」「体重」「体脂肪率」の列を当てる
 *   3. 当て違えたときのために、画面で列を選び直せるようにする
 * という順で処理します。3 があるので 2 は外しても致命傷になりません。
 */
(() => {
  'use strict';

  const WT = (window.WT = window.WT || {});
  const S = WT.stats;

  const LB_TO_KG = 0.45359237;

  // ---------- CSV ----------

  function detectDelimiter(text) {
    const line = text.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    const counts = [[',', 0], ['\t', 0], [';', 0]];
    let inQuote = false;
    for (const ch of line) {
      if (ch === '"') inQuote = !inQuote;
      else if (!inQuote) for (const c of counts) if (ch === c[0]) c[1]++;
    }
    counts.sort((a, b) => b[1] - a[1]);
    return counts[0][1] > 0 ? counts[0][0] : ',';
  }

  /** 引用符つきセル・改行入りセルにも耐える最小限の CSV パーサ。 */
  function splitRows(text, delim) {
    const rows = [];
    let row = [], cell = '', inQuote = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuote) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else inQuote = false;
        } else cell += ch;
        continue;
      }
      if (ch === '"') { inQuote = true; continue; }
      if (ch === delim) { row.push(cell); cell = ''; continue; }
      if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
      if (ch === '\r') continue;
      cell += ch;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((c) => c.trim()));
  }

  /**
   * 生のテキストを表にする。書き出しの先頭に説明行が入っている形式があるので、
   * いちばん多い列数の行だけを本体とみなす。
   */
  function parseText(text) {
    const clean = text.replace(/^﻿/, '');
    const delim = detectDelimiter(clean);
    const all = splitRows(clean, delim).filter((r) => r.some((c) => c !== ''));
    if (all.length === 0) return { headers: [], rows: [], delim };

    const tally = new Map();
    for (const r of all) tally.set(r.length, (tally.get(r.length) || 0) + 1);
    const width = [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    const body = all.filter((r) => r.length === width);

    // 数字だらけの行は見出しではない
    const first = body[0];
    const looksHeader = first.filter((c) => c !== '' && !isNumeric(c)).length >= Math.max(2, Math.ceil(width / 2));
    const headers = looksHeader ? first : first.map((_, i) => `列${i + 1}`);
    return { headers, rows: looksHeader ? body.slice(1) : body, delim };
  }

  const isNumeric = (s) => /^-?[\d.,]+$/.test(String(s).trim()) && /\d/.test(String(s));

  // ---------- 値 ----------

  /** "72.4kg" "72,4" "1,234.5" などを数値に。取れなければ null。 */
  function parseNum(raw) {
    if (raw === null || raw === undefined) return null;
    let s = String(raw).trim();
    if (s === '' || s === '-' || s === '--') return null;
    s = s.replace(/[^\d.,+-]/g, '');
    if (s === '') return null;
    const hasDot = s.includes('.'), hasComma = s.includes(',');
    if (hasComma && !hasDot) {
      // 小数点にカンマを使う書き出し（欧州式）と、3桁区切りのカンマを見分ける
      s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
    } else if (hasComma) {
      s = s.replace(/,/g, '');
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * さまざまな書き方の日付を 'YYYY-MM-DD' に。
   * @param {string} raw
   * @param {'auto'|'ymd'|'mdy'|'dmy'} order 数字3つの並び順。auto は数値から推測。
   */
  function parseDate(raw, order = 'auto') {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s) return null;

    // タニタなどの連結表記（20260818 / 202608180730 / 20260818073000）
    const packed = s.replace(/\D/g, '');
    if (/^\d{4}[-/.年]/.test(s) === false && (packed.length === 8 || packed.length === 12 || packed.length === 14) && s.replace(/\d/g, '').trim() === '') {
      return build(+packed.slice(0, 4), +packed.slice(4, 6), +packed.slice(6, 8));
    }

    // 年が先（ISO、日本語表記）
    let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (m) return build(+m[1], +m[2], +m[3]);

    // 年が最後
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) {
      const a = +m[1], b = +m[2];
      let y = +m[3];
      if (y < 100) y += y < 70 ? 2000 : 1900;
      if (order === 'dmy') return build(y, b, a);
      if (order === 'mdy') return build(y, a, b);
      // auto: 12 を超える数があればそちらが日。なければ月/日/年（英語圏の書き出しに多い）
      if (a > 12 && b <= 12) return build(y, b, a);
      return build(y, a, b);
    }

    const t = Date.parse(s);
    return Number.isNaN(t) ? null : S.toKey(new Date(t));
  }

  function build(y, m, d) {
    if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // ---------- 列を当てる ----------

  const DATE_WORDS = ['日時', '日付', '測定日', '測定時', '年月日', 'date', 'time', 'timestamp', 'datetime', '記録日'];
  const WEIGHT_WORDS = ['体重', 'weight', 'wt', 'マス', 'mass', '重量'];
  const FAT_PCT_WORDS = ['体脂肪率', '体脂肪', '脂肪率', 'body fat', 'bodyfat', 'fat percentage', 'fat%', 'fat (%)', 'bf%', 'fat_percent'];
  const FAT_MASS_WORDS = ['脂肪量', '体脂肪量', 'fat mass', 'fatmass'];

  const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

  function has(header, words) {
    const h = norm(header);
    return words.some((w) => h.includes(w));
  }

  /** 列ごとに「数値として読める割合」と「値の中央値」を測っておく。 */
  function profile(rows, col) {
    const nums = [];
    let dateHits = 0;
    for (const r of rows.slice(0, 200)) {
      const v = r[col];
      const n = parseNum(v);
      if (n !== null) nums.push(n);
      if (parseDate(v)) dateHits++;
    }
    const sample = Math.min(rows.length, 200) || 1;
    nums.sort((a, b) => a - b);
    return {
      numRatio: nums.length / sample,
      dateRatio: dateHits / sample,
      median: nums.length ? nums[Math.floor(nums.length / 2)] : null,
    };
  }

  /**
   * 見出しの言葉を第一の手がかりに、外したときは値の範囲で補う。
   * @returns {{date:number, weight:number, fat:number, fatKind:string, unit:string, dateOrder:string}}
   */
  function guessMapping(headers, rows) {
    const profiles = headers.map((_, i) => profile(rows, i));

    let date = headers.findIndex((h) => has(h, DATE_WORDS));
    if (date < 0) date = profiles.findIndex((p) => p.dateRatio > 0.7);

    let weight = headers.findIndex((h) => has(h, WEIGHT_WORDS) && !has(h, FAT_MASS_WORDS) && !has(h, ['筋肉', 'muscle', '骨', 'bone']));
    if (weight < 0) {
      weight = profiles.findIndex((p, i) => i !== date && p.numRatio > 0.7 && p.median !== null && p.median >= 20 && p.median <= 400);
    }

    let fatKind = 'pct';
    let fat = headers.findIndex((h) => has(h, FAT_PCT_WORDS) && !has(h, FAT_MASS_WORDS));
    if (fat < 0) {
      fat = headers.findIndex((h) => has(h, FAT_MASS_WORDS));
      if (fat >= 0) fatKind = 'mass';
    }
    if (fat < 0) {
      fat = profiles.findIndex((p, i) => i !== date && i !== weight && p.numRatio > 0.7 && p.median !== null && p.median >= 3 && p.median <= 65);
    }

    // 単位。見出しに lb と書いてあるか、体重が明らかに大きければポンド。
    const wh = weight >= 0 ? norm(headers[weight]) : '';
    let unit = 'kg';
    if (/\blbs?\b|ポンド|pound/.test(wh)) unit = 'lb';
    else if (weight >= 0 && profiles[weight].median > 160) unit = 'lb';

    return { date, weight, fat, fatKind, unit, dateOrder: 'auto' };
  }

  // ---------- 取り出し ----------

  /**
   * 表と列の割り当てから記録の配列を作る。同じ日が何度も出てくる（1日に何回も
   * 乗る使い方）ときの畳み方は呼び出し側が選ぶ。
   *
   * @param {object} table parseText の戻り
   * @param {object} map guessMapping の戻り（画面で直したもの）
   * @param {'avg'|'first'|'last'|'min'} sameDay
   * @returns {{records:Array, total:number, skipped:number, dupDays:number}}
   */
  function extract(table, map, sameDay = 'avg') {
    const buckets = new Map();
    let skipped = 0;

    for (const r of table.rows) {
      const d = map.date >= 0 ? parseDate(r[map.date], map.dateOrder) : null;
      let w = map.weight >= 0 ? parseNum(r[map.weight]) : null;
      if (!d || w === null) { skipped++; continue; }
      if (map.unit === 'lb') w *= LB_TO_KG;
      if (w < 10 || w > 400) { skipped++; continue; }

      let f = map.fat >= 0 ? parseNum(r[map.fat]) : null;
      if (f !== null && map.fatKind === 'mass') f = (f / w) * 100; // 脂肪「量」なら率に直す
      if (f !== null && (f <= 0 || f >= 80)) f = null;

      if (!buckets.has(d)) buckets.set(d, []);
      buckets.get(d).push({ w: Math.round(w * 100) / 100, f });
    }

    let dupDays = 0;
    const records = [];
    for (const [d, list] of buckets) {
      if (list.length > 1) dupDays++;
      records.push({ d, ...fold(list, sameDay) });
    }
    records.sort((a, b) => (a.d < b.d ? -1 : 1));
    return { records, total: table.rows.length, skipped, dupDays };
  }

  function fold(list, how) {
    const fats = list.map((x) => x.f).filter((x) => x !== null);
    const fat = fats.length ? Math.round((fats.reduce((a, b) => a + b, 0) / fats.length) * 10) / 10 : null;
    let w;
    if (how === 'first') w = list[0].w;
    else if (how === 'last') w = list[list.length - 1].w;
    else if (how === 'min') w = Math.min(...list.map((x) => x.w));
    else w = list.reduce((a, b) => a + b.w, 0) / list.length;
    return { w: Math.round(w * 10) / 10, f: fat };
  }

  // ---------- 書き出し ----------

  function toCSV(entries) {
    const head = '日付,体重(kg),体脂肪率(%)';
    const body = entries
      .slice()
      .sort((a, b) => (a.d < b.d ? -1 : 1))
      .map((e) => `${e.d},${e.w},${e.f === null || e.f === undefined ? '' : e.f}`);
    return [head, ...body].join('\r\n') + '\r\n';
  }

  WT.io = { parseText, parseNum, parseDate, guessMapping, extract, toCSV, LB_TO_KG };
})();
