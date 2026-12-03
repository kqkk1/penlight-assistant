/**
 * Penlight Assistant (for MIX PENLa PRO) - grouper.js
 * まとめ処理（なし／完全一致／同系色）
 * 同系色クラスタリングと登録名（12文字）の生成
 */
"use strict";

class ColorGrouper {
  static build(targets, store, rankCalc) {
    const mode = store.mergeMode;
    const is361 = store.penMode !== "56";
    const entries = targets.map((it, idx) => {
      const sp = store.getActiveSpec(it);
      const lab = sp.pen !== "--" ? ColorUtil.hexToOklab(sp.hex) : null;
      return { it, idx, pen: sp.pen, lab, lch: ColorUtil.toLch(lab), code: ColorUtil.parseCode(sp.pen) };
    });

    // 1) 初期グループ: 同じペンラコード同士
    let clusters = [];
    const keyed = new Map();
    entries.forEach(e => {
      if (e.pen === "--" || mode === "none") { clusters.push([e]); return; }
      const key = e.pen;
      if (!keyed.has(key)) { const c = []; keyed.set(key, c); clusters.push(c); }
      keyed.get(key).push(e);
    });

    // 2) 同系色: 同じ頭文字の中で完全連結クラスタリング
    if (mode === "family") {
      const table = CONFIG.FAMILY_THRESHOLDS[is361 ? "361" : "56"];
      const th = table[store.familyStrength];
      if (th != null) clusters = ColorGrouper.completeLinkage(clusters, th);
    }
    // 2') 自動: 上限の色数を超えるときだけ、近い組から順に、収まるまでまとめる（同系色・強の範囲まで）
    if (mode === "fit") {
      const table = CONFIG.FAMILY_THRESHOLDS[is361 ? "361" : "56"];
      clusters = ColorGrouper.fitLinkage(clusters, table.strong, CONFIG.MAX_COLORS);
    }

    // 3) 出力（並び順）
    //    まとめているとき・「公式の順」のとき: 書き込む色（代表コード）の公式の順
    //    まとめずに「選んだ順」「カスタム」のとき: 今までどおり、その順番（先頭メンバーの位置）
    const groups = clusters.map(members => ColorGrouper.finalize(members, mode, store.favorites));
    //    まとめて「選んだ順」のときは、追加予定の一覧で手で並べ替えた順番を優先する
    //    （グループの位置＝メンバーの色のうち一番前のもの。まだ並べていない色は、後ろに公式の順で足す）
    const official = store.sortMode === "code" || mode !== "none";
    const order = mode !== "none" && store.sortMode === "select" && Array.isArray(store.groupOrder) ? store.groupOrder : [];
    const pos = g => { let p = 1e9; g.pens.forEach(c => { const i = order.indexOf(c); if (i >= 0 && i < p) p = i; }); return p; };
    const key = g => official ? [order.length ? pos(g) : 0, rankCalc(g.pen), g.firstIdx] : [g.firstIdx, 0, 0];
    return groups.sort((a, b) => { const x = key(a), y = key(b); return (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]); });
  }

  static completeLinkage(clusters, th) {
    const out = [], byPrefix = new Map();
    clusters.forEach(c => {
      if (c[0].pen === "--") { out.push(c); return; }
      const p = c[0].code.prefix;
      if (!byPrefix.has(p)) byPrefix.set(p, []);
      byPrefix.get(p).push(c.slice());
    });
    byPrefix.forEach(list => {
      for (;;) {
        let best = null;
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const d = ColorGrouper.linkage(list[i], list[j]);
            if (d <= th && (!best || d < best.d)) best = { i, j, d };
          }
        }
        if (!best) break;
        list[best.i] = list[best.i].concat(list[best.j]).sort((a, b) => a.idx - b.idx);
        list.splice(best.j, 1);
      }
      out.push(...list);
    });
    return out;
  }

  /**
   * 色数が target 以下になるまでだけ、まとめる。ブランドをまたいで、いちばん近い組（同じ頭文字の中・距離 th 以内）から順に1組ずつ。
   * 同系色の「強・中・弱」のように距離で一律にまとめるのと違い、必要な分しかまとめないので、色の変わる人が最小限になる
   */
  static fitLinkage(clusters, th, target) {
    const list = clusters.map(c => c.slice());
    const colors = () => list.filter(c => c[0].pen !== "--").length;
    while (colors() > target) {
      let best = null;
      for (let i = 0; i < list.length; i++) {
        if (list[i][0].pen === "--") continue;
        for (let j = i + 1; j < list.length; j++) {
          if (list[j][0].pen === "--" || list[i][0].code.prefix !== list[j][0].code.prefix) continue;
          const d = ColorGrouper.linkage(list[i], list[j]);
          if (d >= 0 && d <= th && (!best || d < best.d)) best = { i, j, d };
        }
      }
      if (!best) break;   // これ以上は、色が離れすぎるのでまとめない
      list[best.i] = list[best.i].concat(list[best.j]).sort((a, b) => a.idx - b.idx);
      list.splice(best.j, 1);
    }
    return list;
  }

  static dist(x, y) { return ColorUtil.penDist(x.lch, y.lch, x.code.block === y.code.block); }

  // 完全連結: 2グループ間で最も離れたメンバー同士の距離（色が読めない場合はまとめない）
  static linkage(a, b) {
    let max = -1;
    for (const x of a) {
      if (!x.lch) continue;
      for (const y of b) {
        if (!y.lch) continue;
        const d = ColorGrouper.dist(x, y);
        if (d > max) max = d;
      }
    }
    return max < 0 ? Infinity : max;
  }

  static finalize(members, mode, favorites) {
    const first = members[0];
    const base = { members: members.map(m => m.it), pens: members.map(m => m.pen).filter(p => p !== "--"), firstIdx: first.idx };
    if (members.length === 1) return { ...base, n: first.it.n, pen: first.pen, label: "" };

    // 代表ボタン（登録する色）: メンバーに一番多いコード。同数のときは、ほかのメンバーとの色の違いの合計が一番小さいコード
    //   （黄色の人が多いグループが、1人だけの別の色で登録されないように）
    const byPen = new Map();
    members.forEach(m => { if (m.pen !== "--") byPen.set(m.pen, (byPen.get(m.pen) || 0) + 1); });
    const top = Math.max(0, ...byPen.values());
    const spread = m => members.reduce((s, o) => s + (m.lch && o.lch && o !== m ? ColorGrouper.dist(m, o) : 0), 0);
    const cands = members.filter(m => m.pen !== "--" && byPen.get(m.pen) === top);
    const rep = cands.length ? cands.reduce((best, m) => spread(m) < spread(best) ? m : best) : first;
    // ラベル（プレビューのツールチップ用）: グループ内で最も多い56色ブロック名
    const counts = new Map();
    members.forEach(m => counts.set(m.code.block, (counts.get(m.code.block) || 0) + 1));
    let block = rep.code.block, maxCount = counts.get(block) || 0;
    counts.forEach((v, k) => { if (v > maxCount) { maxCount = v; block = k; } });
    const label = BLOCK_NAMES[block] || `${rep.code.prefix}系`;

    // 看板（キュー順で最初のお気に入り → いなければ先頭）を先頭に並べ、12文字に収める
    const lead = members.find(m => favorites.has(`${m.it.brand}:${m.it.n}`)) || first;
    const names = [lead, ...members.filter(m => m !== lead)].map(m => m.it.n);
    return { ...base, n: ColorGrouper.fitName(names), pen: rep.pen, label };
  }

  // 2〜3名: 全員が入れば "本田未央/大槻唯"、入らなければ看板＋総人数
  // 4名以上: 看板＋総人数 "天道輝ら6名"
  static fitName(names, max = CONFIG.TITLE_MAX) {
    const len = s => [...s].length;
    const cut = (s, n) => len(s) <= n ? s : [...s].slice(0, Math.max(1, n - 1)).join("") + "…";
    if (names.length === 1) return cut(names[0], max);
    if (names.length <= 3) {
      const all = names.join("/");
      if (len(all) <= max) return all;
    }
    const suffix = `ら${names.length}名`;
    return cut(names[0], max - len(suffix)) + suffix;
  }
}
