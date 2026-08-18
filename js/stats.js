/* 体重トレンド — 計算まわり。
 *
 * 毎日の体重は水分と食事の残りで ±1kg ほど平気で動きます。生の点をつないだ
 * 折れ線はギザギザで、増えたのか減ったのかが読み取れません。そこで
 * Hacker's Diet と同じ指数平滑（EMA）で「トレンド体重」を出し、
 * グラフでも数字でもそちらを主役にしています。
 *
 * 画面の描画やデータの保存は扱いません（js/charts.js, js/app.js）。
 */
(() => {
  'use strict';

  const WT = (window.WT = window.WT || {});

  const DAY_MS = 86400000;

  /** 1日あたりどれだけ実測に寄せるか。0.1 なら約10日で新しい水準に落ち着く。 */
  const ALPHA = 0.1;

  /** 脂肪 1kg あたりの熱量の目安（kcal）。増減ペースからカロリー収支を逆算するのに使う。 */
  const KCAL_PER_KG = 7200;

  // ---------- 日付 ----------

  /** Date → 'YYYY-MM-DD'（ローカル時間） */
  function toKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /** 'YYYY-MM-DD' → Date（ローカルの 0 時） */
  function fromKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  /**
   * 日付キーどうしの日数差。夏時間で 23/25 時間になる日を挟んでもずれないよう、
   * UTC の正午に揃えてから引き算する。
   */
  function diffDays(aKey, bKey) {
    const [ay, am, ad] = aKey.split('-').map(Number);
    const [by, bm, bd] = bKey.split('-').map(Number);
    return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / DAY_MS);
  }

  function addDays(key, n) {
    const d = fromKey(key);
    d.setDate(d.getDate() + n);
    return toKey(d);
  }

  function todayKey() {
    return toKey(new Date());
  }

  /** グラフの横軸に使う数値（UTC 正午のミリ秒）。 */
  function keyToX(key) {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }

  const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'];

  function weekdayJa(key) {
    return WEEKDAY_JA[fromKey(key).getDay()];
  }

  /** その日が属する週（月曜はじまり）の月曜日を返す。 */
  function weekStart(key) {
    const d = fromKey(key);
    const shift = (d.getDay() + 6) % 7; // 月曜=0 になるようずらす
    d.setDate(d.getDate() - shift);
    return toKey(d);
  }

  // ---------- トレンド ----------

  /**
   * 記録の配列からグラフ用の系列を組み立てる。
   *
   * @param {Array<{d:string, w:number, f:number|null}>} entries 日付順は問わない
   * @returns {Array<object>} 日付の昇順。各要素に実測とトレンドが入る。
   */
  function buildSeries(entries) {
    const sorted = entries.slice().sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    const out = [];
    let trend = null;
    let fatTrend = null;
    let prevKey = null;
    let prevFatKey = null;

    for (const e of sorted) {
      if (!Number.isFinite(e.w)) continue;

      if (trend === null) {
        trend = e.w;
      } else {
        // 間が空いたぶんだけ平滑を進める。7日ぶりの記録なら 7日分いっきに寄せる。
        const gap = Math.min(Math.max(diffDays(e.d, prevKey), 1), 30);
        const a = 1 - Math.pow(1 - ALPHA, gap);
        trend += (e.w - trend) * a;
      }
      prevKey = e.d;

      const f = Number.isFinite(e.f) ? e.f : null;
      if (f !== null) {
        if (fatTrend === null) {
          fatTrend = f;
        } else {
          const gap = Math.min(Math.max(diffDays(e.d, prevFatKey), 1), 30);
          const a = 1 - Math.pow(1 - ALPHA, gap);
          fatTrend += (f - fatTrend) * a;
        }
        prevFatKey = e.d;
      }

      out.push({
        d: e.d,
        x: keyToX(e.d),
        w: e.w,
        f,
        trend,
        fatTrend,
        // 体組成は実測どうしを掛けるとブレが二重になるので、どちらもトレンド値から出す
        fatMass: fatTrend === null ? null : (trend * fatTrend) / 100,
        leanMass: fatTrend === null ? null : trend * (1 - fatTrend / 100),
      });
    }
    return out;
  }

  /**
   * 直近の増減ペース（kg / 週）。トレンド値に最小二乗の直線をあてて傾きを取る。
   * 2点の差だけで出すより、記録の抜けやまとめ入力に強い。
   *
   * @returns {number|null} 判断できるだけの記録がなければ null
   */
  function ratePerWeek(series, windowDays = 21) {
    if (series.length < 2) return null;
    const lastX = series[series.length - 1].x;
    const from = lastX - windowDays * DAY_MS;
    const pts = series.filter((p) => p.x >= from);
    if (pts.length < 3) return null;

    const spanDays = (pts[pts.length - 1].x - pts[0].x) / DAY_MS;
    if (spanDays < 5) return null; // 数日ぶんの傾きを週に引き伸ばすと数字が暴れる

    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) {
      const x = (p.x - pts[0].x) / DAY_MS;
      sx += x; sy += p.trend; sxx += x * x; sxy += x * p.trend;
    }
    const n = pts.length;
    const denom = n * sxx - sx * sx;
    if (denom === 0) return null;
    return ((n * sxy - sx * sy) / denom) * 7;
  }

  /**
   * 目標に届く日の予測。ペースが目標と逆向き、または止まっているときは null。
   * @returns {{key:string, days:number}|null}
   */
  function projectGoal(currentTrend, goal, rate) {
    if (!Number.isFinite(currentTrend) || !Number.isFinite(goal) || !Number.isFinite(rate)) return null;
    const remain = goal - currentTrend;
    if (Math.abs(remain) < 0.05) return { key: todayKey(), days: 0 };
    if (Math.abs(rate) < 0.02) return null;          // ほぼ横ばい
    if (Math.sign(remain) !== Math.sign(rate)) return null; // 目標から遠ざかっている
    const days = Math.ceil((remain / rate) * 7);
    if (days > 365 * 3) return null;                 // 遠すぎる予測は出さない
    return { key: addDays(todayKey(), days), days };
  }

  /** 目標日までに間に合わせるのに必要なペース（kg/週）。 */
  function requiredRate(currentTrend, goal, targetDateKey) {
    if (!Number.isFinite(currentTrend) || !Number.isFinite(goal) || !targetDateKey) return null;
    const days = diffDays(targetDateKey, todayKey());
    if (days <= 0) return null;
    return ((goal - currentTrend) / days) * 7;
  }

  function bmi(weight, heightCm) {
    if (!Number.isFinite(weight) || !Number.isFinite(heightCm) || heightCm <= 0) return null;
    const h = heightCm / 100;
    return weight / (h * h);
  }

  /** 増減ペースから逆算した1日あたりのカロリー収支（マイナス＝不足）。 */
  function kcalPerDay(rate) {
    if (!Number.isFinite(rate)) return null;
    return (rate / 7) * KCAL_PER_KG;
  }

  /** 今日から何日連続で記録できているか。今日がまだなら昨日から数える。 */
  function streak(entries) {
    if (!entries.length) return 0;
    const days = new Set(entries.map((e) => e.d));
    let cursor = todayKey();
    if (!days.has(cursor)) {
      cursor = addDays(cursor, -1);
      if (!days.has(cursor)) return 0;
    }
    let n = 0;
    while (days.has(cursor)) {
      n++;
      cursor = addDays(cursor, -1);
    }
    return n;
  }

  /** 直近 days 日のうち何日記録したか。 */
  function logRate(entries, days = 30) {
    const from = addDays(todayKey(), -(days - 1));
    const hit = new Set(entries.filter((e) => e.d >= from).map((e) => e.d));
    return hit.size / days;
  }

  WT.stats = {
    DAY_MS, ALPHA, KCAL_PER_KG,
    toKey, fromKey, diffDays, addDays, todayKey, keyToX, weekdayJa, weekStart,
    buildSeries, ratePerWeek, projectGoal, requiredRate, bmi, kcalPerDay, streak, logRate,
  };
})();
