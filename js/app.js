/* 体重トレンド — 画面と状態。
 *
 * 記録は localStorage にだけ入り、外には出ません。通信するコードはありません。
 * 体重計は eufy でもタニタでも構わない前提なので、手入力を最短手数にしつつ、
 * アプリからの CSV 書き出しをまとめて取り込めるようにしてあります（js/import.js）。
 */
(() => {
  'use strict';

  const S = WT.stats;
  const C = WT.charts;
  const IO = WT.io;

  const DATA_KEY = 'weight-trend.data.v1';
  const THEME_KEY = 'weight-trend.theme';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const MINUS = '−'; // 表示用のマイナス記号。ハイフンより横棒が長くて読みやすい。
  const fmt1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
  const signed = (n, digits = 1) => (n > 0 ? '+' : n < 0 ? MINUS : '±') + Math.abs(n).toFixed(digits);

  // ---------- 状態 ----------

  const state = {
    entries: [],   // [{d:'YYYY-MM-DD', w:number, f:number|null}]
    settings: { height: null, goal: null, targetDate: null, sameDay: 'avg' },
  };
  const ui = { range: 90, entryDate: S.todayKey(), recordLimit: 60 };
  let series = [];       // 全期間ぶんのトレンド系列
  let lastUndo = null;   // 直前の保存を取り消すための控え

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(DATA_KEY) || 'null');
      if (raw && Array.isArray(raw.entries)) {
        state.entries = raw.entries.filter((e) => e && typeof e.d === 'string' && Number.isFinite(e.w));
        Object.assign(state.settings, raw.settings || {});
      }
    } catch { /* 壊れていたら空から始める */ }
  }

  function save() {
    try {
      localStorage.setItem(DATA_KEY, JSON.stringify({ entries: state.entries, settings: state.settings }));
    } catch {
      toast('保存できませんでした。ブラウザの空き容量を確認してください');
    }
  }

  function entryOf(key) {
    return state.entries.find((e) => e.d === key) || null;
  }

  function upsert(key, weight, fat) {
    const i = state.entries.findIndex((e) => e.d === key);
    const rec = { d: key, w: weight, f: fat };
    if (i >= 0) state.entries[i] = rec; else state.entries.push(rec);
    state.entries.sort((a, b) => (a.d < b.d ? -1 : 1));
  }

  function rebuild() {
    series = S.buildSeries(state.entries);
  }

  // ---------- トースト ----------

  let toastTimer = null;
  function toast(message, undo) {
    const el = $('#toast');
    el.innerHTML = '';
    el.append(Object.assign(document.createElement('span'), { textContent: message }));
    if (undo) {
      const b = Object.assign(document.createElement('button'), { textContent: '取り消す', type: 'button' });
      b.addEventListener('click', () => { undo(); el.hidden = true; });
      el.append(b);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 3200);
  }

  // ---------- 記録カード ----------

  function renderEntry() {
    const key = ui.entryDate;
    const existing = entryOf(key);
    const latest = state.entries.length ? state.entries[state.entries.length - 1] : null;

    $('#entry-date').value = key;
    $('#entry-date').max = S.todayKey(); // 先の日付は記録できないようにしておく
    $$('.day-chip').forEach((b) => {
      b.setAttribute('aria-pressed', String(S.addDays(S.todayKey(), Number(b.dataset.day)) === key));
    });

    const w = $('#entry-weight');
    if (document.activeElement !== w) {
      // 前回の値から始めれば、たいていの日は ± を数回押すだけで終わる
      w.value = existing ? fmt1(existing.w) : latest ? fmt1(latest.w) : '';
    }
    const f = $('#entry-fat');
    if (document.activeElement !== f) f.value = existing && existing.f !== null ? fmt1(existing.f) : '';
    f.placeholder = latest && latest.f !== null ? fmt1(latest.f) : '--';

    $('#entry-save').textContent = existing ? '更新する' : '保存する';
    const label = `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日（${S.weekdayJa(key)}）`;
    $('#entry-state').textContent = existing
      ? `${label}は記録ずみ`
      : latest
        ? `前回 ${latest.d.slice(5).replace('-', '/')} は ${fmt1(latest.w)}kg`
        : 'いまの体重を入れて始めましょう';
  }

  function readEntry() {
    const w = IO.parseNum($('#entry-weight').value);
    if (w === null || w < 10 || w > 400) {
      $('#entry-weight').focus();
      toast('体重は 10〜400kg の範囲で入れてください');
      return null;
    }
    const raw = $('#entry-fat').value.trim();
    let f = raw === '' ? null : IO.parseNum(raw);
    if (raw !== '' && (f === null || f <= 0 || f >= 80)) {
      $('#entry-fat').focus();
      toast('体脂肪率は 1〜79% の範囲で入れてください');
      return null;
    }
    return { w: Math.round(w * 10) / 10, f: f === null ? null : Math.round(f * 10) / 10 };
  }

  function saveEntry() {
    const v = readEntry();
    if (!v) return;
    const key = ui.entryDate;
    const before = entryOf(key);
    lastUndo = before ? { ...before } : { d: key, removed: true };

    upsert(key, v.w, v.f);
    save();
    renderAll();
    toast(`${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))} を ${fmt1(v.w)}kg で記録しました`, () => {
      if (lastUndo.removed) state.entries = state.entries.filter((e) => e.d !== key);
      else upsert(lastUndo.d, lastUndo.w, lastUndo.f);
      save();
      renderAll();
    });
  }

  /** ± ボタン。押しっぱなしで連続して動き、だんだん速くなる。 */
  function bindStepper(btn) {
    const delta = Number(btn.dataset.delta);
    let timer = null, started = 0;

    const bump = () => {
      const input = $('#entry-weight');
      const now = IO.parseNum(input.value);
      const base = now === null ? (state.entries.length ? state.entries[state.entries.length - 1].w : 60) : now;
      const next = Math.min(400, Math.max(10, Math.round((base + delta) * 10) / 10));
      input.value = fmt1(next);
    };
    const stop = () => { clearTimeout(timer); timer = null; };
    const tick = () => {
      bump();
      const elapsed = Date.now() - started;
      timer = setTimeout(tick, elapsed > 1800 ? 45 : elapsed > 800 ? 85 : 130);
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      bump();
      started = Date.now();
      timer = setTimeout(tick, 420);
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, stop);
  }

  // ---------- 見出しの数字とグラフ ----------

  function filtered() {
    if (!ui.range) return series;
    const from = Date.now() - ui.range * S.DAY_MS;
    const win = series.filter((p) => p.x >= from - S.DAY_MS);
    return win.length >= 2 ? win : series.slice(-2);
  }

  function renderLead() {
    const empty = series.length === 0;
    $('#lead-empty').hidden = !empty;
    $('#lead-figures').hidden = empty;
    if (empty) return;

    const last = series[series.length - 1];
    $('#lead-value').textContent = fmt1(last.trend);
    const week = series.filter((p) => p.x <= last.x - 7 * S.DAY_MS).pop();
    const parts = [`実測 ${fmt1(last.w)}kg（${last.d.slice(5).replace('-', '/')}）`];
    if (week) parts.push(`7日で ${signed(last.trend - week.trend)}kg`);
    $('#lead-sub').textContent = parts.join(' ・ ');

    const goal = state.settings.goal;
    const box = $('#lead-goal');
    if (!Number.isFinite(goal)) {
      box.innerHTML = '<button type="button" class="link" data-open="settings">目標体重を決める</button>';
      return;
    }
    const remain = last.trend - goal;
    const startWeight = series[0].trend;
    const total = startWeight - goal;
    const done = total > 0 ? Math.max(0, Math.min(1, (startWeight - last.trend) / total)) : 0;
    box.innerHTML = `
      <p class="goal-line">目標まで <b>${remain <= 0 ? '達成' : fmt1(remain) + 'kg'}</b></p>
      <div class="meter" role="img" aria-label="目標までの進み ${Math.round(done * 100)}%"><span style="width:${(done * 100).toFixed(1)}%"></span></div>
      <p class="goal-note">${fmt1(startWeight)} → 目標 ${fmt1(goal)}kg（${Math.round(done * 100)}%）</p>`;
  }

  function renderTiles() {
    const box = $('#tiles');
    if (series.length === 0) { box.innerHTML = ''; return; }
    const last = series[series.length - 1];
    const rate = S.ratePerWeek(series);
    const goal = state.settings.goal;
    const tiles = [];

    if (rate === null) {
      tiles.push(tile('いまのペース', '—', 'kg / 週', '5日以上の記録がたまると出ます'));
    } else {
      const dir = rate < -0.05 ? 'down' : rate > 0.05 ? 'up' : 'flat';
      tiles.push(tile('いまのペース', signed(rate, 2), 'kg / 週',
        dir === 'down' ? '減っています（直近3週間の傾き）' : dir === 'up' ? '増えています（直近3週間の傾き）' : 'ほぼ横ばい', dir));
    }

    const kcal = S.kcalPerDay(rate);
    tiles.push(kcal === null
      ? tile('推定カロリー収支', '—', 'kcal / 日', 'ペースが出ると計算されます')
      : tile('推定カロリー収支', `${kcal < 0 ? MINUS : '+'}${Math.abs(Math.round(kcal))}`, 'kcal / 日',
        kcal < 0 ? '消費が上回っている計算' : '摂取が上回っている計算'));

    if (Number.isFinite(goal)) {
      const need = S.requiredRate(last.trend, goal, state.settings.targetDate);
      const p = S.projectGoal(last.trend, goal, rate);
      if (last.trend <= goal) {
        tiles.push(tile('目標', '達成', '', '維持できているか週の増減で確認しましょう', 'down'));
      } else if (p) {
        const md = `${Number(p.key.slice(5, 7))}/${Number(p.key.slice(8, 10))}`;
        tiles.push(tile('このペースだと', md, 'ごろ達成', `あと約${p.days}日${need !== null ? ` ／ 目標日には ${fmt1(need)}kg/週 必要` : ''}`));
      } else {
        tiles.push(tile('このペースだと', '—', '', need !== null ? `目標日までには ${fmt1(need)}kg/週 のペースが必要` : '減るペースになると予測が出ます'));
      }
    } else {
      tiles.push(tile('目標', '未設定', '', '決めると残りと予測日が出ます'));
    }

    const b = S.bmi(last.trend, state.settings.height);
    tiles.push(b === null
      ? tile('BMI', '—', '', '設定に身長を入れると出ます')
      : tile('BMI', b.toFixed(1), '', bmiLabel(b)));

    box.innerHTML = tiles.join('');
  }

  function tile(label, value, unit, note, tone = '') {
    return `<div class="tile${tone ? ' t-' + tone : ''}">
      <p class="tile-label">${label}</p>
      <p class="tile-value">${value}${unit ? `<small>${unit}</small>` : ''}</p>
      <p class="tile-note">${note}</p></div>`;
  }

  function bmiLabel(b) {
    if (b < 18.5) return '低体重';
    if (b < 25) return '普通体重';
    if (b < 30) return '肥満（1度）';
    if (b < 35) return '肥満（2度）';
    return '肥満（3度以上）';
  }

  function renderCharts() {
    const win = filtered();
    // 高さは窓の幅ではなくグラフ欄の実寸で決める。左右2段組みでも畳んだ表示でも、
    // その場の横幅に見合った高さになる。
    const tall = $('#chart-trend').clientWidth >= 560;
    C.trend($('#chart-trend'), win, { goal: state.settings.goal, height: tall ? 300 : 240 });
    C.weekly($('#chart-weekly'), win, { height: tall ? 200 : 180, weeks: ui.range ? Math.max(4, Math.ceil(ui.range / 7)) : 26 });
    C.composition($('#chart-composition'), win, { height: tall ? 140 : 124 });
    C.calendar($('#chart-calendar'), state.entries);

    const st = S.streak(state.entries);
    const rate30 = Math.round(S.logRate(state.entries, 30) * 30);
    $('#streak-note').textContent = state.entries.length
      ? `連続 ${st} 日 ・ 直近30日のうち ${rate30} 日を記録`
      : 'まだ記録がありません';
  }

  // ---------- 記録の一覧 ----------

  function renderRecords() {
    const rows = state.entries.slice().reverse();
    const shown = rows.slice(0, ui.recordLimit);
    $('#records-count').textContent = `${state.entries.length}件`;
    if (!rows.length) {
      $('#records-body').innerHTML = '<tr><td colspan="6" class="muted">まだ記録がありません</td></tr>';
      $('#records-more').hidden = true;
      return;
    }
    const byKey = new Map(series.map((p) => [p.d, p]));
    $('#records-body').innerHTML = shown.map((e, i) => {
      const prev = shown[i + 1];
      const diff = prev ? e.w - prev.w : null;
      const t = byKey.get(e.d);
      return `<tr>
        <th scope="row">${e.d.slice(5).replace('-', '/')}<span class="wd">${S.weekdayJa(e.d)}</span></th>
        <td class="num">${fmt1(e.w)}</td>
        <td class="num ${diff === null ? '' : diff > 0 ? 'up' : diff < 0 ? 'down' : ''}">${diff === null ? '' : signed(diff)}</td>
        <td class="num">${t ? fmt1(t.trend) : ''}</td>
        <td class="num">${e.f === null || e.f === undefined ? '' : fmt1(e.f)}</td>
        <td class="row-act">
          <button type="button" class="icon" data-edit="${e.d}" title="この日を編集">編集</button>
          <button type="button" class="icon danger" data-del="${e.d}" title="この日を削除">削除</button>
        </td></tr>`;
    }).join('');
    $('#records-more').hidden = rows.length <= ui.recordLimit;
  }

  // ---------- 設定 ----------

  function renderSettings() {
    $('#set-height').value = state.settings.height ?? '';
    $('#set-goal').value = state.settings.goal ?? '';
    $('#set-target').value = state.settings.targetDate ?? '';
    $('#set-sameday').value = state.settings.sameDay;
  }

  function readSettings() {
    const h = IO.parseNum($('#set-height').value);
    const g = IO.parseNum($('#set-goal').value);
    state.settings.height = h !== null && h >= 80 && h <= 250 ? h : null;
    state.settings.goal = g !== null && g >= 20 && g <= 300 ? g : null;
    state.settings.targetDate = $('#set-target').value || null;
    state.settings.sameDay = $('#set-sameday').value;
    save();
    renderLead(); renderTiles(); renderCharts();
  }

  // ---------- 取り込み ----------

  let table = null;   // parseText の結果
  let mapping = null;

  function loadText(text) {
    table = IO.parseText(text);
    if (!table.rows.length) {
      $('#map').hidden = true;
      toast('表として読み取れませんでした。CSV かタブ区切りのテキストを入れてください');
      return;
    }
    mapping = IO.guessMapping(table.headers, table.rows);
    renderMapping();
    $('#map').hidden = false;
    $('#map').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderMapping() {
    const options = (sel) => ['<option value="-1">（使わない）</option>']
      .concat(table.headers.map((h, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${escapeHtml(h || `列${i + 1}`)}</option>`))
      .join('');
    $('#map-date').innerHTML = options(mapping.date);
    $('#map-weight').innerHTML = options(mapping.weight);
    $('#map-fat').innerHTML = options(mapping.fat);
    $('#map-fatkind').value = mapping.fatKind;
    $('#map-unit').value = mapping.unit;
    $('#map-order').value = mapping.dateOrder;
    renderPreview();
  }

  function renderPreview() {
    const result = IO.extract(table, mapping, state.settings.sameDay);
    const head = `${result.records.length}日ぶんを取り込みます`;
    const notes = [];
    if (result.skipped) notes.push(`読めなかった行 ${result.skipped}`);
    if (result.dupDays) notes.push(`1日に複数回の記録 ${result.dupDays}日ぶんはまとめます`);
    const withFat = result.records.filter((r) => r.f !== null).length;
    if (withFat) notes.push(`体脂肪率つき ${withFat}日`);

    $('#map-summary').innerHTML = `<b>${head}</b>${notes.length ? `<span>${notes.join(' ・ ')}</span>` : ''}`;
    // 先頭と末尾だけ見せる。日付の読み違いがあればこの6行で気づける。
    const sample = [...result.records.slice(0, 3), ...result.records.slice(-3)];
    const uniq = [...new Map(sample.map((r) => [r.d, r])).values()];
    $('#map-preview').innerHTML = uniq.length
      ? `<table class="mini-table"><thead><tr><th>日付</th><th>体重</th><th>体脂肪率</th></tr></thead><tbody>${
        uniq.map((r) => `<tr><td>${r.d}</td><td class="num">${fmt1(r.w)}</td><td class="num">${r.f === null ? '' : fmt1(r.f)}</td></tr>`).join('')
      }</tbody></table>`
      : '<p class="muted">この割り当てでは1件も取り出せませんでした。列を選び直してください。</p>';
    $('#map-apply').disabled = result.records.length === 0;
    $('#map-apply').textContent = result.records.length ? `${result.records.length}日ぶんを取り込む` : '取り込めません';
  }

  function applyImport() {
    const result = IO.extract(table, mapping, state.settings.sameDay);
    const keep = $('#map-existing').value === 'keep';
    const before = state.entries.slice();
    let added = 0, updated = 0;

    for (const r of result.records) {
      const cur = entryOf(r.d);
      if (cur && keep) continue;
      if (cur) updated++; else added++;
      upsert(r.d, r.w, r.f);
    }
    save();
    renderAll();
    $('#map').hidden = true;
    $('#paste').value = '';
    $('#file').value = '';
    toast(`${added}日ぶんを追加、${updated}日ぶんを更新しました`, () => {
      state.entries = before;
      save();
      renderAll();
    });
  }

  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- サンプル ----------

  /** 使い勝手を先に見たい人のための仮データ。90日ぶん、ゆるやかに減っていく形。 */
  function sampleData() {
    const out = [];
    let w = 74.2, fat = 26.4;
    for (let i = 89; i >= 0; i--) {
      const key = S.addDays(S.todayKey(), -i);
      w -= 0.075 + Math.sin(i / 9) * 0.02;
      fat -= 0.038;
      if (i % 7 === 5 || i % 7 === 6) w += 0.12;          // 週末は少し戻る
      if (i % 11 === 3) continue;                          // ときどき計り忘れる
      const noise = (Math.sin(i * 2.3) + Math.sin(i * 5.7)) * 0.32;
      out.push({
        d: key,
        w: Math.round((w + noise) * 10) / 10,
        f: i % 3 === 0 ? Math.round((fat + noise * 0.25) * 10) / 10 : null,
      });
    }
    return out;
  }

  // ---------- 全体 ----------

  function renderAll() {
    rebuild();
    // グラフは要素の実寸から幅を取るので、表示/非表示の切り替えを先に済ませておく
    document.body.classList.toggle('is-empty', state.entries.length === 0);
    renderEntry();
    renderLead();
    renderTiles();
    renderCharts();
    renderRecords();
  }

  // ---------- 起動 ----------

  function bind() {
    // 記録
    $('#entry-save').addEventListener('click', saveEntry);
    $$('.step').forEach(bindStepper);
    $$('.day-chip').forEach((b) => b.addEventListener('click', () => {
      ui.entryDate = S.addDays(S.todayKey(), Number(b.dataset.day));
      renderEntry();
    }));
    $('#entry-date').addEventListener('change', (e) => {
      if (e.target.value) { ui.entryDate = e.target.value; renderEntry(); }
    });
    $('#entry').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); saveEntry(); }
    });

    // 期間
    $$('.range-chip').forEach((b) => b.addEventListener('click', () => {
      ui.range = Number(b.dataset.range);
      $$('.range-chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderCharts();
    }));

    // 設定
    $$('#panel-settings input, #panel-settings select').forEach((el) => el.addEventListener('change', readSettings));
    document.addEventListener('click', (e) => {
      const open = e.target.closest('[data-open]');
      if (open) {
        const panel = $(`#panel-${open.dataset.open}`);
        panel.open = true;
        panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
        panel.querySelector('input')?.focus();
      }
    });

    // 一覧
    $('#records-body').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        const key = del.dataset.del;
        const before = entryOf(key);
        state.entries = state.entries.filter((x) => x.d !== key);
        save(); renderAll();
        toast(`${key} の記録を削除しました`, () => { upsert(before.d, before.w, before.f); save(); renderAll(); });
        return;
      }
      const edit = e.target.closest('[data-edit]');
      if (edit) {
        ui.entryDate = edit.dataset.edit;
        renderEntry();
        $('#entry').scrollIntoView({ behavior: 'smooth', block: 'center' });
        $('#entry-weight').focus();
      }
    });
    $('#records-more').addEventListener('click', () => { ui.recordLimit += 120; renderRecords(); });
    $('#records-clear').addEventListener('click', () => {
      if (!confirm('すべての記録を消します。よろしいですか？')) return;
      const before = state.entries.slice();
      state.entries = [];
      save(); renderAll();
      toast('すべての記録を消しました', () => { state.entries = before; save(); renderAll(); });
    });

    // 取り込み
    $('#file').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then(loadText).catch(() => toast('ファイルを読めませんでした'));
    });
    $('#parse').addEventListener('click', () => {
      const t = $('#paste').value.trim();
      if (!t) { toast('CSV を貼り付けるか、ファイルを選んでください'); return; }
      loadText(t);
    });
    const drop = $('#drop');
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
      e.preventDefault(); drop.classList.remove('is-over');
    }));
    drop.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) f.text().then(loadText).catch(() => toast('ファイルを読めませんでした'));
    });
    $('#map').addEventListener('change', (e) => {
      const id = e.target.id;
      if (id === 'map-date') mapping.date = Number(e.target.value);
      else if (id === 'map-weight') mapping.weight = Number(e.target.value);
      else if (id === 'map-fat') mapping.fat = Number(e.target.value);
      else if (id === 'map-fatkind') mapping.fatKind = e.target.value;
      else if (id === 'map-unit') mapping.unit = e.target.value;
      else if (id === 'map-order') mapping.dateOrder = e.target.value;
      if (id !== 'map-existing') renderPreview();
    });
    $('#map-apply').addEventListener('click', applyImport);
    $('#map-cancel').addEventListener('click', () => { $('#map').hidden = true; });

    // 書き出し
    $('#panel-export').addEventListener('toggle', (e) => {
      if (e.target.open) $('#export-text').value = IO.toCSV(state.entries);
    });
    $('#export-copy').addEventListener('click', async () => {
      const text = IO.toCSV(state.entries);
      try {
        await navigator.clipboard.writeText(text);
        toast('CSV をコピーしました');
      } catch {
        $('#export-text').select();
        toast('下の枠を選択してコピーしてください');
      }
    });
    $('#export-download').addEventListener('click', () => {
      const blob = new Blob([IO.toCSV(state.entries)], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `weight-trend-${S.todayKey()}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

    // サンプル
    $$('[data-sample]').forEach((b) => b.addEventListener('click', () => {
      if (state.entries.length && !confirm('いまの記録をサンプルで置き換えます。よろしいですか？')) return;
      const before = state.entries.slice();
      state.entries = sampleData();
      if (!state.settings.goal) state.settings.goal = 66;
      if (!state.settings.height) state.settings.height = 170;
      save(); renderSettings(); renderAll();
      toast('サンプルを入れました', () => { state.entries = before; save(); renderAll(); });
    }));

    // テーマ
    $('#theme').addEventListener('click', () => {
      const now = document.documentElement.getAttribute('data-theme')
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = now === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch { /* 保存できなくても表示は変わる */ }
      $('#theme').setAttribute('aria-label', next === 'dark' ? '明るい配色に切り替え' : '暗い配色に切り替え');
    });

    // グラフは要素の実寸で SVG を組み立てるので、幅が変わったら描き直す。
    // window の resize だけだと、開いた直後にまだ幅が確定していない場合や、
    // パネルの開閉で欄の幅が変わった場合を取りこぼす。
    let resizeTimer = null;
    const widths = new WeakMap();
    const observer = new ResizeObserver((entries) => {
      const changed = entries.some((e) => Math.abs((widths.get(e.target) || 0) - e.contentRect.width) >= 2);
      for (const e of entries) widths.set(e.target, e.contentRect.width);
      if (!changed) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderCharts, 120);
    });
    observer.observe($('#chart-trend'));
    observer.observe($('#chart-calendar'));

    // 端末の回転や窓のリサイズは、上の監視と合わせて二重に拾っておく
    addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderCharts, 160);
    });
  }

  function start() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t) document.documentElement.setAttribute('data-theme', t);
    } catch { /* 既定は OS の設定に従う */ }
    load();
    renderSettings();
    bind();
    renderAll();
    // マウスのある画面ではすぐ打ち込めるように。スマホで開くたびにキーボードが
    // せり上がってくるのは邪魔なので、そちらでは当てない。
    if (matchMedia('(pointer: fine)').matches) $('#entry-weight').focus({ preventScroll: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
