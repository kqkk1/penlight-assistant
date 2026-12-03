/**
 * Penlight Assistant (for MIX PENLa PRO) - main.js
 * 起動と全体の流れ
 * App: 初期化、データ読込、URLパラメータ連携、公式サイトへの自動登録
 */
"use strict";

class App {
  constructor() {
    this.store = new Store(); this.siteAdapter = new SiteAdapter(); this.ui = new UIManager(this, this.store, this.siteAdapter);
    this.running = false; this.abortRequested = false;
  }
  async init() {
    if (!window.location.href.includes("penlight-supporter.onrender.com")) return;
    if (this.ui.inject()) {
      this.siteAdapter.startObserving();
      this.ui.renderQueue();
      await this.loadData();
      // ★ 起動時にURLパラメータ（?auto_cast=... や &special=1）があれば自動実行。なければ、前回の追加予定を戻す
      const fromUrl = await this.checkUrlAutoExtract();
      if (!fromUrl) await this.restoreSelection();
      this.ui.queueReady = true; this.ui.renderQueue();
      this.checkOverlay();
    }
  }
  // 自分のスプシを使っているとき、全ブランドを読み込んで、配布版と色が違うアイドルがいれば一覧の上で知らせる
  async checkOverlay() {
    if (!localStorage.getItem(CONFIG.KEYS.ID)) { this.ui.renderOverlayNote(); return; }
    await this.ensureAllLoaded();
    this.ui.renderOverlayNote();
  }
  // 確認画面で決めたあと、色を重ね直して、一覧と追加予定に反映する（スプシは読み直さない）
  async reapplyColors() {
    this.store.cache = {};
    await this.loadData(false);
    await this.ensureAllLoaded();
    const s = this.store;
    s.selected.forEach((v, key) => { const it = s.findItem(key); if (it) s.selected.set(key, { ...it, selectOrder: v.selectOrder }); });
    this.ui.renderQueue(); this.ui.renderList(); this.ui.renderOverlayNote();
  }
  async loadData(force = false) {
    if (!this.store.cache[this.store.currentBrand] || force) {
      this.ui.els.list.innerHTML = `<div class="ps-empty">${force ? '再取得中…' : '読込中…'}</div>`;
      this.store.cache[this.store.currentBrand] = await DataFetcher.fetch(this.store.currentBrand, force);
      // colors.json のブランド一覧が変わっていたら、選択肢を作り直す
      if (DataFetcher.sheetsChanged) {
        DataFetcher.sheetsChanged = false;
        const before = this.store.currentBrand;
        this.ui.renderBrandOptions();
        if (this.store.currentBrand !== before) this.store.cache[this.store.currentBrand] = await DataFetcher.fetch(this.store.currentBrand, false);
      }
    }
    this.ui.renderUnitChips(); this.ui.renderList(); this.ui.updateDataInfo();
    if (DataFetcher.lastError && !this.store.cache[this.store.currentBrand]?.length) {
      this.store.cache[this.store.currentBrand] = null; // 次回また取得を試みる
      this.ui.els.list.innerHTML = `<div class="ps-empty err">データを取得できませんでした。通信状況を確認して、検索欄の右の再読み込みボタンで試してください。</div>`;
    }
  }
  // 全ブランドのデータを揃える（横断検索・抽出用。同時に呼ばれても取得は1回）
  ensureAllLoaded() {
    if (!this._allLoading) {
      this._allLoading = Promise.all(CONFIG.SHEETS.map(async sh => {
        if (!this.store.cache[sh]?.length) this.store.cache[sh] = await DataFetcher.fetch(sh, false);
      })).finally(() => { this._allLoading = null; });
    }
    return this._allLoading;
  }
  // 前回（12時間以内）の追加予定を戻す。カラーデータは最新のものを使う
  async restoreSelection() {
    const keys = this.store.loadSavedSelection();
    if (!keys.length) return;
    await this.ensureAllLoaded();
    let restored = 0;
    keys.forEach(key => { const it = this.store.findItem(key); if (it && !this.store.selected.has(key)) { this.store.selected.set(key, { ...it, selectOrder: ++this.store.counter }); restored++; } });
    if (!restored) return;
    this.ui.renderQueue(); this.ui.renderList();
    this.ui.showToast(`前回の追加予定（${restored}名）を戻しました。\n不要なら「全クリア」で消せます。`);
  }
  // ★ NotionからのURLパラメータ（?auto_cast=... および &special=1）を受け取り、特殊色トグルON＆自動抽出を実行する処理
  async checkUrlAutoExtract() {
    try {
      const urlObj = new URL(window.location.href);
      const castParam = urlObj.searchParams.get("auto_cast") || urlObj.searchParams.get("cast");
      const isSpecial = urlObj.searchParams.get("special") === "1" || urlObj.searchParams.get("special") === "true";
      const live = urlObj.searchParams.get("live"), show = urlObj.searchParams.get("show") || urlObj.searchParams.get("day");

      if (!castParam && !isSpecial && !live) return false;

      // リロード時に二重実行されないよう、アドレスバーからパラメータを消去
      ["auto_cast", "cast", "special", "live", "show", "day"].forEach(k => urlObj.searchParams.delete(k));
      window.history.replaceState({}, document.title, urlObj.pathname + urlObj.search + urlObj.hash);

      // 1. &special=1 が指定されている場合、「特殊色」トグル（ps-toggle-variant）と内部状態（showVariant）をONにする
      if (isSpecial) {
        this.store.showVariant = true;
        if (this.ui.els.toggles?.var) {
          this.ui.els.toggles.var.checked = true;
        }
        this.ui.renderQueue();
        this.ui.renderList();
      }

      // 2. 出演者: live と show があれば、ポータルの events.json から全員の名前を読む（人数が多いと auto_cast は途中までしか入らない）
      //    読めなければ、URLの auto_cast を使う
      let castText = castParam || "", partial = false;
      if (live && show) {
        const names = await this.fetchLiveCast(live, show);
        if (names) castText = names.join(",");
        else partial = !!castParam;
      }
      if (!castText) return false;

      // 3. 抽出処理を直接実行（モーダルを経由しないので待ち時間に左右されない）
      //    別のライブのURLから来たので、前回の追加予定は戻さない
      this.store.forgetSavedSelection();
      await this.ui.extractFromText(castText);
      if (partial) this.ui.showToast("ポータルから出演者を読めなかったため、リンクに入っている分だけ追加しました。人数が多いライブでは、全員そろっていないことがあります。", true);
      return true;
    } catch (e) {
      console.error("Penlight Assistant: Auto extract failed", e);
    }
    return false;
  }
  /**
   * URLの live（ライブのID）と show（公演のID）から、ポータルの events.json にある、その公演のペンライト用の出演者を読む
   *   公演はIDで探す（同じ日に昼・夜の公演があっても取り違えない）。IDで見つからないときだけ、公演の名前（Day1 昼 など）で探す。
   *   名前で探すときに同じ名前の公演が2つ以上あれば、取り違えないよう使わない
   *   読めないときは null（呼び出し側で URL の auto_cast を使う）
   */
  async fetchLiveCast(live, show) {
    const norm = v => String(v || "").normalize("NFKC").replace(/[\s-]+/g, "").toLowerCase();
    const id = norm(live), d = norm(show);
    const only = list => list.length === 1 ? list[0] : null;
    const keyOf = sc => norm(String(sc.label || "").split(/[:：]/)[0]);
    for (const url of CONFIG.EVENTS_URLS) {
      try {
        const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(url, { cache: "no-cache", signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const data = await res.json(), events = Array.isArray(data) ? data : (data.events || []);
        const ev = events.find(e => norm(e.id) === id);
        if (!ev) continue;
        const scs = ev.schedules || [];
        const sc = scs.find(x => x.id && norm(x.id) === d) || only(scs.filter(x => keyOf(x) === d)) || only(scs.filter(x => norm(x.title) === d)) || only(scs);
        const names = sc ? (sc.penlightNames || sc.castNames || []) : [];
        return names.length ? names : null;
      } catch (e) { /* 次のURLを試す */ }
    }
    return null;
  }
  async executeAutoAdd() {
    const rank = this.siteAdapter.getRankCalculator();
    const targets = this.store.getSortedSelectedList(rank);
    if (!targets.length) return this.ui.showToast("メンバーを選択してください", true);
    this.ui.els.run.disabled = true; this.siteAdapter.buildCache();

    const pTargets = ColorGrouper.build(targets, this.store, rank);
    const validCount = pTargets.filter(g => g.pen !== "--").length;
    if (validCount > CONFIG.MAX_COLORS) {
      const sug = this.ui.suggestMerge(this.ui.mergeCounts(targets, rank));
      const tip = sug ? `設定の「まとめ」を「${sug.opt.label}」にすると、${sug.count}色になり上限に収まります。` : "まとめても上限に収まらないので、選択メンバーを減らしてください。";
      await this.ui.openModal({
        title: "登録できる色数を超えています",
        message: `一度に登録できるのは「${CONFIG.MAX_COLORS}色」までです。\n（現在: ${validCount}色 追加予定）\n\n※${tip}`,
        hideCancel: true
      });
      this.ui.els.run.disabled = false;
      return;
    }

    // 公式サイトのカラーボタンが1つも見つからないときは、始めずに知らせる（読み込み途中・サイトの仕様変更）
    if (!this.siteAdapter.btnCache.size) {
      await this.ui.openModal({
        title: "カラーボタンが見つかりません",
        message: "公式サイトのペンライトのカラーボタンが見つかりませんでした。\n\nページの読み込みが終わってから、もう一度押してください。\n何度やっても同じ場合は、公式サイトの仕様が変わった可能性があります。",
        hideCancel: true
      });
      this.ui.els.run.disabled = false;
      return;
    }

    // 登録前の確認（まとめると情報が減るので、実際に登録される内容を見せる）。ボタンが見つからないコードも先に知らせる
    const noBtn = g => g.pen !== "--" && !this.siteAdapter.getButton(g.pen);
    const lines = pTargets.map(g => g.pen === "--" ? `・${g.n}（コード未設定のためスキップ）` : noBtn(g) ? `・${g.n}（${g.pen}：公式サイトにボタンがないためスキップ）` : `・${g.n}（${g.pen}${g.members.length > 1 ? `／${g.members.length}名` : ""}）`);
    const addCount = pTargets.filter(g => g.pen !== "--" && !noBtn(g)).length;
    const ok = await this.ui.openModal({
      title: "登録内容の確認",
      message: `以下の${addCount}色を公式サイトに追加します。\n\n${lines.join("\n")}`,
      okText: "登録する"
    });
    if (!ok) { this.ui.els.run.disabled = false; return; }

    let count = 0, aborted = false;
    const skipped = [], nameFailed = [];
    const site = this.siteAdapter, run = this.ui.els.run;
    this.running = true; this.abortRequested = false;
    run.disabled = false; run.classList.add("running"); // 実行中は「中断」ボタンとして押せる
    try {
      for (let i = 0; i < pTargets.length; i++) {
        if (this.abortRequested) { aborted = true; break; }
        const it = pTargets[i], activePen = it.pen;
        run.textContent = `中断する（${i + 1}/${pTargets.length}）${it.n.substring(0, 12)}${it.n.length > 12 ? "…" : ""}`;
        if (activePen === "--") { skipped.push(`・${it.n} (コード未設定)`); continue; }

        const btn = site.getButton(activePen);
        if (!btn) { skipped.push(`・${it.n} (コード: ${activePen})`); continue; }

        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
        const before = site.getEditButtons();
        Utils.simulateClick(btn);
        // 行が追加される（編集ボタンが増える）まで待つ。増えなければ既存の行を上書きしないよう名前入力はしない
        const newBtn = await Utils.waitFor(() => {
          const after = site.getEditButtons();
          return after.length > before.length ? (after.find(el => !before.includes(el)) || after[after.length - 1]) : null;
        });
        count++;
        if (!newBtn) { nameFailed.push(`・${it.n}`); continue; }

        const inBefore = site.getSiteInputs();
        Utils.simulateClick(newBtn);
        const targetIn = await Utils.waitFor(() => {
          const inAfter = site.getSiteInputs();
          const fresh = inAfter.find(el => !inBefore.includes(el));
          if (fresh) return fresh;
          const act = document.activeElement;
          return act && inAfter.includes(act) ? act : null;
        }, 1000);
        if (!targetIn) { nameFailed.push(`・${it.n}`); continue; }
        Utils.setInputValue(targetIn, it.n);
        targetIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
        await Utils.sleep(40);
      }
    } catch (err) {
      console.error("Penlight Assistant: auto add failed", err);
      this.ui.showToast("登録中にエラーが発生しました。途中まで登録されています。", true);
    } finally {
      this.running = false; this.abortRequested = false;
      run.disabled = false; run.classList.remove("running");
    }
    run.textContent = aborted ? `中断 (${count}/${pTargets.length}件)` : `完了 (${count}/${pTargets.length}件)`;

    const notes = [];
    if (aborted) notes.push(`途中で中断しました。${count}件まで追加済みです。`);
    if (skipped.length) notes.push(`以下のメンバーはスキップされました：\n${skipped.join("\n")}`);
    if (nameFailed.length) notes.push(`色は追加しましたが、名前を入力できませんでした（手動で入力してください）：\n${nameFailed.join("\n")}`);
    if (notes.length) {
      await this.ui.openModal({ title: "お知らせ", message: notes.join("\n\n"), hideCancel: true });
    } else {
      this.ui.showToast(`登録が完了しました（${count}色）`);
    }
    // スマホではパネルが画面を覆うので、完了後は自動で縮めて公式サイトの結果を見せる
    if (!aborted && window.matchMedia?.("(max-width: 768px)").matches) this.ui.els.min.click();
    setTimeout(() => {
      if (this.running) return;
      this.ui.renderQueue();   // 実行ボタンの表示を、登録される色数に戻す
      if (!aborted && count) this.store.forgetSavedSelection();   // 登録が終わった分は、次に開いたときに戻さない
    }, 2000);
  }
}


// 起動（二重読み込み防止）
if (!window.__psHelperLoaded) {
  window.__psHelperLoaded = true;
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", () => new App().init()) : setTimeout(() => new App().init(), 500);
}
