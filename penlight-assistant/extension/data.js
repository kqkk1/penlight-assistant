/**
 * Penlight Assistant (for MIX PENLa PRO) - data.js
 * データと状態
 * Store: 選択状態・設定の保存 / DataFetcher: カラーデータの取得（colors.json またはスプシ）とキャッシュ
 */
"use strict";

class Store {
  constructor() {
    this.cache = {}; this.selected = new Map(); this.counter = 0;
    this.groupOrder = [];   // まとめているときに手で並べ替えた順番（ペンラコードの並び）。空なら公式の順
    this.showBrand = true; this.showStaff = true; this.showUnitColor = true; this.showVariant = false; 
    this.sortMode = localStorage.getItem(CONFIG.KEYS.SORT) || "select";
    this.penMode = localStorage.getItem(CONFIG.KEYS.PEN) || "361";
    // まとめモード（旧設定 ps_merge_dup からの移行込み）
    let mm = localStorage.getItem(CONFIG.KEYS.MERGE);
    if (!mm) {
      mm = localStorage.getItem(CONFIG.KEYS.DUP) === "true" ? "exact" : "none";
      localStorage.setItem(CONFIG.KEYS.MERGE, mm);
      localStorage.removeItem(CONFIG.KEYS.DUP);
    }
    this.mergeMode = ["none", "exact", "fit", "family"].includes(mm) ? mm : "none";
    const fs = localStorage.getItem(CONFIG.KEYS.STRENGTH);
    this.familyStrength = ["weak", "medium", "strong"].includes(fs) ? fs : "weak";
    this.searchQuery = ""; this.selectedUnit = "";
    this.currentBrand = CONFIG.SHEETS[0];
    this.favorites = new Set(JSON.parse(localStorage.getItem(CONFIG.KEYS.FAV) || "[]"));
  }
  // 色とペンラコードを必ず同じ組み合わせで返す（特殊色コードを使う時だけ特殊色HEXを使う）
  getActiveSpec(it) {
    const is361 = this.penMode !== "56";
    const vPen = this.showVariant ? (is361 ? it.p_v_361 : it.p_v_56) : "";
    if (vPen) return { pen: vPen, hex: it.c_v || "", color: it.c_v || it.c || "#fff" };
    return { pen: (is361 ? it.p_361 : it.p_56) || "--", hex: it.c || "", color: it.c || "#fff" };
  }
  getActiveColor(it) { return this.getActiveSpec(it).color; }
  getActivePen(it) { return this.getActiveSpec(it).pen; }
  setPref(key, val, storeKey) { this[key] = val; localStorage.setItem(CONFIG.KEYS[storeKey], val); }
  toggleFavorite(key) {
    this.favorites.has(key) ? this.favorites.delete(key) : this.favorites.add(key);
    localStorage.setItem(CONFIG.KEYS.FAV, JSON.stringify([...this.favorites]));
  }
  clearSelection() { this.selected.clear(); this.counter = 0; this.groupOrder = []; }
  // 追加予定を保存しておく（ページの再読み込み・誤操作で消えても戻せるように）。中身は「ブランド:名前」と選んだ順だけ
  saveSelection() {
    try {
      if (!this.selected.size) { localStorage.removeItem(CONFIG.KEYS.QUEUE); return; }
      const keys = [...this.selected.values()].sort((a, b) => (a.selectOrder || 0) - (b.selectOrder || 0)).map(it => `${it.brand}:${it.n}`);
      localStorage.setItem(CONFIG.KEYS.QUEUE, JSON.stringify({ t: Date.now(), keys, go: this.groupOrder }));
    } catch (e) {}
  }
  loadSavedSelection() {
    try {
      const v = JSON.parse(localStorage.getItem(CONFIG.KEYS.QUEUE));
      const ok = v && Date.now() - v.t < CONFIG.QUEUE_EXPIRY && Array.isArray(v.keys);
      if (ok && Array.isArray(v.go)) this.groupOrder = v.go.filter(x => typeof x === "string");
      return ok ? v.keys : [];
    } catch (e) { return []; }
  }
  forgetSavedSelection() { localStorage.removeItem(CONFIG.KEYS.QUEUE); }
  reorderSelection(draggedKey, targetKey) {
    if (this.sortMode !== "select") return;
    const arr = [...this.selected.values()].sort((a, b) => (a.selectOrder || 0) - (b.selectOrder || 0));
    const [dIdx, tIdx] = [draggedKey, targetKey].map(k => arr.findIndex(it => `${it.brand}:${it.n}` === k));
    if (dIdx < 0 || tIdx < 0) return;
    arr.splice(tIdx, 0, arr.splice(dIdx, 1)[0]);
    arr.forEach((it, idx) => it.selectOrder = idx + 1);
  }
  // 検索中（searchQueryあり）は全ブランド横断、それ以外は表示中のブランドのみ
  getVisibleList() {
    const q = this.searchQuery;
    const list = q ? CONFIG.SHEETS.flatMap(sh => this.cache[sh] || []) : (this.cache[this.currentBrand] || []);
    const brandIdx = b => CONFIG.SHEETS.indexOf(b);
    return list.filter(it => {
      if (it.role === "brand" && !this.showBrand) return false;
      if (it.role === "staff" && !this.showStaff) return false;
      if (q) {
        if (it.role === "unit_color" && !this.showUnitColor) return false;
        return Utils.normalizeText(it.n).includes(q);
      }
      if (it.role === "unit_color" && !this.showUnitColor && it.unit !== this.selectedUnit) return false;
      if (this.selectedUnit && it.unit !== this.selectedUnit) return false;
      return true;
    }).sort((a, b) => {
      const priority = i => (this.favorites.has(`${i.brand}:${i.n}`) ? 100 : 0) + (i.role === "brand" ? 40 : (i.role === "staff" ? 30 : (i.role === "unit_color" ? 20 : 0)));
      return (q ? brandIdx(a.brand) - brandIdx(b.brand) : 0) || (priority(b) - priority(a)) || ((a.rawIndex || 0) - (b.rawIndex || 0));
    });
  }
  // "ブランド:名前" のキーから、どのブランドのデータでも探す
  findItem(key) {
    for (const sh of CONFIG.SHEETS) {
      const it = (this.cache[sh] || []).find(i => `${i.brand}:${i.n}` === key);
      if (it) return it;
    }
    return null;
  }
  getSortedSelectedList(rankCalculator) {
    return [...this.selected.values()].sort((a, b) => {
      if (this.sortMode === "code") return rankCalculator(this.getActivePen(a)) - rankCalculator(this.getActivePen(b));
      if (this.sortMode === "preset") return rankCalculator(a.sort_code || this.getActivePen(a)) - rankCalculator(b.sort_code || this.getActivePen(b));
      return (a.selectOrder || 0) - (b.selectOrder || 0);
    });
  }
  getUnits() {
    return [...new Set((this.cache[this.currentBrand] || []).map(it => it.unit).filter(u => u && !CONFIG.EXCLUDE_ROLES.includes(u)))];
  }
}

class DataFetcher {
  /**
   * 1シート分（CSVを解析した行の配列）→ アイドルの一覧。1行目は見出し。
   * colors.json を作るスクリプト（tools/build-colors.js）も、この関数をそのまま使う（読み取りの規則を1か所にまとめるため）
   */
  static parseRows(rows, sheetName) {
    if (!rows || rows.length <= 1) return [];
    const items = [], seen = new Set();
    // ペンラコードは、全角（Ｇ２－１）や、いろいろな横棒（－ − ‐ など）で書かれていても、半角の「G2-1」として読む
    const half = r => r.normalize("NFKC").replace(/[‐‑‒–—―−ー]/g, "-");
    const ext = r => r ? (half(r).match(/[A-Za-z]+[0-9]+(?:-[0-9]+)?/)?.[0].toUpperCase() || r.replace(/\s*△.*/, "").trim()) : "";
    const clean = c => c ? c.replace(/^"|"$/g, "").trim() : "";
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]; if (cols.length < 3) continue;
      let name = clean(cols[0]);
      // シート名が見つからないと、スプシは先頭のシート（765AS）を返してくる。そのときは空として扱う
      if (sheetName !== "765AS" && name === "天海春香" && !items.length) return [];
      if (sheetName === "876" && name.includes("秋月涼")) name = "秋月涼";

      const [p361, p56, unit, sortCode] = [ext(clean(cols[2])), ext(clean(cols[3])), clean(cols[4]), ext(clean(cols[8]))];
      if (name && (p361 || p56) && !seen.has(name)) {
        // 属性(E列)で判定。E列が空のときだけ名前から推定（名前に「色」「プロ」等を含むアイドルの誤判定を防ぐ）
        const role = unit
          ? (/ブランド/.test(unit) ? "brand" : /事務員/.test(unit) ? "staff" : /ユニット|色|カラー/.test(unit) ? "unit_color" : "idol")
          : (/ブランド|プロダクション|学園/.test(name) ? "brand" : /事務員|社長/.test(name) ? "staff" : "idol");
        const aliases = [...new Set([...DataFetcher.jointNames(name), ...clean(cols[9]).split(/[,、，\n]+/)].map(a => a.trim()))].filter(a => a && a !== name);
        seen.add(name);
        items.push({ n: name, c: clean(cols[1]).normalize("NFKC"), p_361: p361, p_56: p56, unit, c_v: clean(cols[5]).normalize("NFKC"), p_v_361: ext(clean(cols[6])), p_v_56: ext(clean(cols[7])), sort_code: sortCode, brand: sheetName, role, rawIndex: i, ...(aliases.length ? { aliases } : {}) });
      }
    }
    return items;
  }

  /**
   * 照合用の別名（ボタンは1つのまま、出演者の照合にだけ使う）
   *  - A列が「双海亜美・双海真美」のように、同じ名字で始まる名前を「・」でつないだ形なら、1人ずつの名前でも照合する
   *    （名字が違う「イヴ・サンタクロース」のような1人の名前は分けない）
   *  - J列「別名」（任意）にカンマ区切りで書いた名前でも照合する（A列の書き方を変えたくないとき用）
   */
  static jointNames(name) {
    const parts = String(name || "").split("・").map(s => s.trim()).filter(Boolean);
    const head = s => [...s].slice(0, 2).join("");
    return parts.length >= 2 && parts.every(p => [...p].length >= 3 && head(p) === head(parts[0])) ? parts : [];
  }

  /**
   * カラーデータの取得
   *   ・標準: colors.json（配布版のスプシから作ったもの。1回の取得で全ブランド）
   *   ・自分のスプシIDを設定しているとき: 配布版の色に、自分のスプシの色を重ねる（SheetOverlay）。
   *     配布版でアイドルが増えたり色が直ったりしても、自分で変えていない部分には反映される
   *   ・colors.json が読めないときは、スプシを直接読む（従来の方法）
   */
  static async fetch(sheetName, force = false) {
    DataFetcher.lastError = false;
    const own = localStorage.getItem(CONFIG.KEYS.ID);
    const bundle = await DataFetcher.loadBundle(force);
    if (bundle) { DataFetcher.applySheetList(bundle.sheets); DataFetcher.dataUpdatedAt = bundle.updatedAt || null; }
    if (!own) return bundle ? (bundle.items[sheetName] || []) : DataFetcher.fetchSheet(sheetName, force);
    const mine = await DataFetcher.fetchSheet(sheetName, force);
    if (!bundle) return mine;
    if (DataFetcher.lastError && !mine.length) DataFetcher.lastError = false;   // 自分のスプシが読めなくても、配布版の色で動かす
    return SheetOverlay.merge(bundle.items[sheetName] || [], mine, sheetName);
  }

  // colors.json の取得（同時に呼ばれても1回だけ取りに行く）。取れなければ、期限切れでも前回のものを使う。どちらもなければ null
  static loadBundle(force = false) {
    if (!force && DataFetcher._bundle) return Promise.resolve(DataFetcher._bundle);
    if (!force && DataFetcher._bundleFailed) return Promise.resolve(null);   // この画面で一度失敗したら、再読み込みボタンを押すまでスプシ直読みで動かす
    if (DataFetcher._bundleLoading) return DataFetcher._bundleLoading;
    DataFetcher._bundleLoading = (async () => {
      let cached = null;
      try { cached = JSON.parse(localStorage.getItem(CONFIG.KEYS.BUNDLE)); } catch (e) {}
      if (!force && cached?.data && Date.now() - cached.timestamp < CONFIG.CACHE_EXPIRY) return cached.data;
      try {
        const res = await fetch(CONFIG.COLORS_URL, { cache: force ? "reload" : "default" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data || typeof data.items !== "object" || !Object.keys(data.items).length) throw new Error("invalid colors.json");
        try { localStorage.setItem(CONFIG.KEYS.BUNDLE, JSON.stringify({ timestamp: Date.now(), data })); } catch (e) {}
        CONFIG.SHEETS.forEach(sheet => localStorage.removeItem(`ps_cache_${sheet}`));   // 以前のシートごとのキャッシュは、もう使わないので消す
        return data;
      } catch (e) {
        return cached?.data || null;
      }
    })();
    return DataFetcher._bundleLoading.then(data => {
      DataFetcher._bundle = data; DataFetcher._bundleFailed = !data; DataFetcher._bundleLoading = null;
      return data;
    });
  }

  // colors.json に書かれたブランドの一覧を使う（ブランドを増やしても、拡張機能の更新が要らないように）
  static applySheetList(list) {
    if (!Array.isArray(list) || !list.length || !list.every(x => typeof x === "string" && x)) return;
    if (list.join("\u0000") === CONFIG.SHEETS.join("\u0000")) return;
    CONFIG.SHEETS.splice(0, CONFIG.SHEETS.length, ...list);
    DataFetcher.sheetsChanged = true;
  }

  static clearCache() {
    localStorage.removeItem(CONFIG.KEYS.BUNDLE);
    CONFIG.SHEETS.forEach(sheet => localStorage.removeItem(`ps_cache_${sheet}`));
    DataFetcher._bundle = null; DataFetcher._bundleFailed = false;
  }

  // スプシをシートごとに直接読む（カスタムスプシID、または colors.json が読めないとき）
  static async fetchSheet(sheetName, force = false) {
    const cacheKey = `ps_cache_${sheetName}`;
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(cacheKey)); } catch (e) {}
    if (!force && cached && Date.now() - cached.timestamp < CONFIG.CACHE_EXPIRY) return cached.data;
    try {
      const targetId = localStorage.getItem(CONFIG.KEYS.ID) || CONFIG.DEFAULT_SPREADSHEET_ID;
      const res = await fetch(`https://docs.google.com/spreadsheets/d/${targetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}&_=${Date.now()}`);
      if (!res.ok) throw new Error("Network error");
      const items = DataFetcher.parseRows(Utils.parseCSV(await res.text()), sheetName);
      try { localStorage.setItem(cacheKey, JSON.stringify({ timestamp: Date.now(), data: items })); } catch (e) {}
      return items;
    } catch (e) {
      // オフライン等で取得できない時は、期限切れでも前回のデータで動かす
      if (cached?.data?.length) return cached.data;
      DataFetcher.lastError = true;
      return [];
    }
  }
}

/**
 * 配布版の色に、自分のスプシの色を重ねる
 *   ・自分のスプシに書いた色（空のセルは配布版の色）を、配布版の同じ名前のアイドルに上書きする
 *   ・配布版にいないアイドル（自分で足した行）は、そのまま追加する
 *   ・配布版と色が違う行が「自分で変えた色」か「配布版のほうが後で直った色」かは、データだけでは分からない。
 *     そこで、行ごとに「自分のスプシの値」と「どちらを使うか」を覚えておく（localStorage。スプシIDごと）
 *       - 配布版と同じだった行 → 配布版に合わせる、と覚える。のちに配布版が直れば、その色になる
 *       - 覚えたあとで自分のスプシの値が変わった行 → 自分で変えた色なので、自分の色を使う
 *       - はじめて見る、配布版と違う行 → 確認待ち（pending）。決めるまでは、これまで通り自分の色を使う
 */
class SheetOverlay {
  static FIELDS = ["c", "p_361", "p_56", "c_v", "p_v_361", "p_v_56"];
  static pending = new Map();   // key → { key, brand, name, mine, base }（確認待ち。読み込んだブランドの分だけ）
  static _choices = null; static _dirty = false;

  static key(brand, name) { return `${brand}:${Utils.normalizeText(name)}`; }
  static LABELS = { p_361: "361色", p_56: "56色", c: "カラー", p_v_361: "特殊色の361色", p_v_56: "特殊色の56色", c_v: "特殊色のカラー" };
  static val(f, v) { v = String(v || "").normalize("NFKC").trim(); return f === "c" || f === "c_v" ? v.toLowerCase().replace(/^#/, "") : v.toUpperCase(); }   // 全角半角・大文字小文字・カラーの先頭の # の有無は区別しない
  /** 自分のスプシと配布版で違う項目（確認画面に出す用） */
  static diffFields(it) { return SheetOverlay.FIELDS.filter(f => SheetOverlay.val(f, it.mine[f]) !== SheetOverlay.val(f, it.base[f])); }
  static sig(it) { return SheetOverlay.FIELDS.map(f => SheetOverlay.val(f, it[f])).join("|"); }   // 自分のスプシの、その行の値（変わったかを見る用）
  static storeKey() { return `${CONFIG.KEYS.OVERLAY}:${localStorage.getItem(CONFIG.KEYS.ID) || ""}`; }
  static choices() {
    if (!SheetOverlay._choices) { try { SheetOverlay._choices = JSON.parse(localStorage.getItem(SheetOverlay.storeKey())) || {}; } catch (e) { SheetOverlay._choices = {}; } }
    return SheetOverlay._choices;
  }
  static save() {
    if (!SheetOverlay._dirty) return;
    try { localStorage.setItem(SheetOverlay.storeKey(), JSON.stringify(SheetOverlay.choices())); SheetOverlay._dirty = false; } catch (e) {}
  }
  static remember(key, u, keepMine) {
    const ch = SheetOverlay.choices(), cur = ch[key];
    if (cur && cur.u === u && !!cur.k === !!keepMine) return;
    ch[key] = { u, k: keepMine ? 1 : 0 }; SheetOverlay._dirty = true;
  }
  /** 設定を変えたとき（スプシIDの変更など）に、覚えている内容を読み直す */
  static reset() { SheetOverlay._choices = null; SheetOverlay._dirty = false; SheetOverlay.pending.clear(); }

  static merge(base, mine, brand) {
    const F = SheetOverlay.FIELDS, ch = SheetOverlay.choices();
    const byName = new Map(mine.map(it => [Utils.normalizeText(it.n), it]));
    const withMine = (b, m) => { const o = { ...b, custom: true }; F.forEach(f => { if (String(m[f] || "").trim()) o[f] = m[f]; }); return o; };
    SheetOverlay.pending.forEach((v, k) => { if (v.brand === brand) SheetOverlay.pending.delete(k); });   // このブランドの確認待ちは、今の内容で数え直す
    const out = base.map(b => {
      const nk = Utils.normalizeText(b.n), m = byName.get(nk);
      if (!m) return b;
      byName.delete(nk);
      const key = SheetOverlay.key(brand, b.n), u = SheetOverlay.sig(m);
      SheetOverlay.pending.delete(key);
      // 空のセルは配布版の色を使う。値が書いてあって、配布版と違うところだけを「違い」とみなす
      const diff = F.some(f => String(m[f] || "").trim() && SheetOverlay.val(f, m[f]) !== SheetOverlay.val(f, b[f]));
      if (!diff) { SheetOverlay.remember(key, u, false); return b; }
      const c = ch[key];
      if (c && c.u === u) return c.k ? withMine(b, m) : b;
      if (c) { SheetOverlay.remember(key, u, true); return withMine(b, m); }   // 覚えたあとで自分のスプシを直した → 自分の色
      SheetOverlay.pending.set(key, { key, brand, name: b.n, mine: withMine(b, m), base: b, u });
      return withMine(b, m);
    });
    // 配布版にいない行（自分で足したアイドルなど）は、そのまま使う
    byName.forEach(m => out.push({ ...m, custom: true }));
    SheetOverlay.save();
    return out;
  }
  /** 確認画面で決めた内容を覚える。decisions: [{ key, u, keepMine }] */
  static decide(decisions) {
    decisions.forEach(d => { SheetOverlay.remember(d.key, d.u, d.keepMine); SheetOverlay.pending.delete(d.key); });
    SheetOverlay.save();
  }
}
