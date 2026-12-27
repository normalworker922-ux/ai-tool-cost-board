"use strict";
const STORAGE_KEY = "ai-tool-cost-board:v1";
const PLACES = ["公式サイト", "App Store", "Google Play", "その他", "未確認"];
const DECISIONS = { undecided: "未判断", keep: "残す", stop: "止める", free: "無料枠へ戻す" };
const FREE_ALTS = { unknown: "未確認", yes: "あり", no: "なし" };

function yen(n) { return Math.round(Number(n || 0)).toLocaleString("ja-JP") + "円"; }
function isValidDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !isNaN(Date.parse(s)); }
function nonNegInt(v) {
  const n = Math.round(Number(v));
  return isFinite(n) && n > 0 ? n : 0;
}
function normalizeTool(t) {
  if (!t || !String(t.name || "").trim()) return null;
  return {
    id: String(t.id || (Date.now() + "-" + Math.random().toString(36).slice(2, 8))),
    name: String(t.name).trim().slice(0, 80),
    cycle: t.cycle === "yearly" ? "yearly" : "monthly",
    amount: nonNegInt(t.amount),
    renewalDate: isValidDate(t.renewalDate) ? t.renewalDate : "",
    place: PLACES.includes(t.place) ? t.place : "未確認",
    uses: nonNegInt(t.uses),
    published: nonNegInt(t.published),
    freeAlt: FREE_ALTS[t.freeAlt] ? t.freeAlt : "unknown",
    decision: DECISIONS[t.decision] ? t.decision : "undecided",
    memo: String(t.memo || "").slice(0, 160)
  };
}
function normalizeState(raw) {
  const tools = Array.isArray(raw && raw.tools) ? raw.tools.map(normalizeTool).filter(Boolean) : [];
  return { tools };
}
function monthlyCost(tool) { return tool.cycle === "yearly" ? tool.amount / 12 : tool.amount; }
function yearlyCost(tool) { return tool.cycle === "yearly" ? tool.amount : tool.amount * 12; }
function perPiece(tool) { return tool.published > 0 ? monthlyCost(tool) / tool.published : null; }
function perUse(tool) { return tool.uses > 0 ? monthlyCost(tool) / tool.uses : null; }
function daysUntil(dateStr, todayStr) {
  if (!isValidDate(dateStr) || !isValidDate(todayStr)) return null;
  const ms = Date.parse(dateStr + "T00:00:00Z") - Date.parse(todayStr + "T00:00:00Z");
  return Math.round(ms / 86400000);
}
function summarize(tools, todayStr) {
  const monthly = tools.reduce((s, t) => s + monthlyCost(t), 0);
  const yearly = tools.reduce((s, t) => s + yearlyCost(t), 0);
  const published = tools.reduce((s, t) => s + t.published, 0);
  const soon = tools.filter(t => {
    const d = daysUntil(t.renewalDate, todayStr);
    return d !== null && d >= 0 && d <= 30;
  }).length;
  const overdue = tools.filter(t => {
    const d = daysUntil(t.renewalDate, todayStr);
    return d !== null && d < 0;
  }).length;
  const byDecision = { undecided: 0, keep: 0, stop: 0, free: 0 };
  const monthlyByDecision = { undecided: 0, keep: 0, stop: 0, free: 0 };
  for (const t of tools) {
    byDecision[t.decision] += 1;
    monthlyByDecision[t.decision] += monthlyCost(t);
  }
  return {
    count: tools.length, monthly, yearly, published,
    perPiece: published > 0 ? monthly / published : null,
    soon, overdue, byDecision, monthlyByDecision
  };
}
// 判断材料を並べるだけ。解約の断定・推奨はしない。
function reviewHints(tool, todayStr) {
  const hints = [];
  if (tool.uses === 0) hints.push("今月の利用回数が0回です");
  else if (tool.uses <= 2) hints.push("今月の利用回数が少なめです（" + tool.uses + "回）");
  if (tool.published === 0) hints.push("今月、そのツールで公開・納品できた本数が0本です");
  if (tool.freeAlt === "yes") hints.push("無料代替で足りそう、と記録されています");
  if (tool.freeAlt === "unknown") hints.push("無料代替があるか未確認です");
  const d = daysUntil(tool.renewalDate, todayStr);
  if (d !== null && d < 0) hints.push("更新日を過ぎています。次回更新日を確認してください");
  else if (d !== null && d <= 30) hints.push("更新まであと" + d + "日です。更新前に判断する材料がそろっているか確認できます");
  if (!tool.renewalDate) hints.push("次回更新日が未入力です");
  if (tool.decision === "undecided" && hints.length === 0) {
    hints.push("利用も公開も記録されています。残す／止めるの判断を記録しておくと次回の棚卸しが楽になります");
  }
  return hints;
}
function sortTools(tools, sortBy) {
  const list = [...tools];
  if (sortBy === "monthly") list.sort((a, b) => monthlyCost(b) - monthlyCost(a));
  else if (sortBy === "perPiece") {
    list.sort((a, b) => {
      const pa = perPiece(a), pb = perPiece(b);
      if (pa === null && pb === null) return monthlyCost(b) - monthlyCost(a);
      if (pa === null) return -1; // 公開0本は先に目に入るよう上へ
      if (pb === null) return 1;
      return pb - pa;
    });
  } else {
    list.sort((a, b) => {
      if (!a.renewalDate && !b.renewalDate) return monthlyCost(b) - monthlyCost(a);
      if (!a.renewalDate) return 1;
      if (!b.renewalDate) return -1;
      return a.renewalDate.localeCompare(b.renewalDate);
    });
  }
  return list;
}
function csvCell(v) { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function buildCsv(tools, todayStr) {
  const lines = ["ツール名,支払い区分,金額,月額換算,年額換算,次回更新日,更新まであと何日,契約した場所,今月の利用回数,今月の公開・納品本数,公開1本あたりツール代,1回あたり単価,無料代替,判断,メモ"];
  for (const t of sortTools(tools, "renewal")) {
    const d = daysUntil(t.renewalDate, todayStr);
    const pp = perPiece(t), pu = perUse(t);
    lines.push([
      t.name, t.cycle === "yearly" ? "年額" : "月額", t.amount,
      Math.round(monthlyCost(t)), Math.round(yearlyCost(t)),
      t.renewalDate, d === null ? "" : d, t.place, t.uses, t.published,
      pp === null ? "" : Math.round(pp), pu === null ? "" : Math.round(pu),
      FREE_ALTS[t.freeAlt], DECISIONS[t.decision], t.memo
    ].map(csvCell).join(","));
  }
  const s = summarize(tools, todayStr);
  lines.push("");
  lines.push(["合計", "", "", Math.round(s.monthly), Math.round(s.yearly), "", "", "", "", s.published,
    s.perPiece === null ? "" : Math.round(s.perPiece), "", "", "", ""].map(csvCell).join(","));
  return lines.join("\r\n") + "\r\n";
}
function sampleTools(todayStr) {
  const base = isValidDate(todayStr) ? new Date(Date.parse(todayStr + "T00:00:00Z")) : new Date();
  const plusDays = n => {
    const d = new Date(base.getTime() + n * 86400000);
    return d.toISOString().slice(0, 10);
  };
  return [
    { id: "sample-1", name: "サンプル：文章AI（有料プラン）", cycle: "monthly", amount: 3000, renewalDate: plusDays(12), place: "公式サイト", uses: 18, published: 6, freeAlt: "no", decision: "keep", memo: "サンプルです。記事の下書きに使用" },
    { id: "sample-2", name: "サンプル：画像生成AI", cycle: "monthly", amount: 1500, renewalDate: plusDays(5), place: "App Store", uses: 2, published: 0, freeAlt: "yes", decision: "undecided", memo: "サンプルです。見出し画像用に契約したがあまり使っていない" },
    { id: "sample-3", name: "サンプル：動画編集ツール（年額）", cycle: "yearly", amount: 12000, renewalDate: plusDays(90), place: "公式サイト", uses: 4, published: 2, freeAlt: "unknown", decision: "undecided", memo: "サンプルです。年額なので月額換算は1,000円" }
  ].map(normalizeTool).filter(Boolean);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeTool, normalizeState, monthlyCost, yearlyCost, perPiece, perUse, daysUntil, summarize, reviewHints, sortTools, buildCsv, sampleTools };
}

if (typeof document !== "undefined") {
  let state = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}"));
  const $ = id => document.getElementById(id);
  const todayStr = () => {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  };

  function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  function status(msg) { $("statusText").textContent = msg; }
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  function render() {
    const today = todayStr();
    const s = summarize(state.tools, today);
    $("sumCount").textContent = s.count + "件";
    $("sumMonthly").textContent = yen(s.monthly);
    $("sumYearly").textContent = yen(s.yearly);
    $("sumPublished").textContent = s.published + "本";
    $("sumPerPiece").textContent = s.perPiece === null ? "—" : yen(s.perPiece);
    $("sumSoon").textContent = s.soon + "件" + (s.overdue > 0 ? "（期限切れ" + s.overdue + "件）" : "");
    $("decisionSummary").textContent = s.count === 0
      ? "ツールが登録されると、判断ごとの件数と月額換算がここに表示されます。"
      : "判断の内訳：残す " + s.byDecision.keep + "件（月額換算" + yen(s.monthlyByDecision.keep) + "）／"
        + "止める " + s.byDecision.stop + "件（" + yen(s.monthlyByDecision.stop) + "）／"
        + "無料枠へ戻す " + s.byDecision.free + "件（" + yen(s.monthlyByDecision.free) + "）／"
        + "未判断 " + s.byDecision.undecided + "件（" + yen(s.monthlyByDecision.undecided) + "）。"
        + "「止める」「無料枠へ戻す」にした分は、実際に手続きが終わるまで請求が止まらない場合があります。";

    const filter = $("filterDecision").value;
    const list = sortTools(state.tools.filter(t => filter === "all" || t.decision === filter), $("sortBy").value);
    $("emptyText").hidden = list.length > 0;
    $("toolList").innerHTML = list.map(t => {
      const d = daysUntil(t.renewalDate, today);
      const pp = perPiece(t), pu = perUse(t);
      let renewalBadge = "";
      if (d !== null && d < 0) renewalBadge = '<span class="badge overdue">更新日を' + (-d) + '日過ぎています</span>';
      else if (d !== null && d <= 30) renewalBadge = '<span class="badge soon">更新まであと' + d + '日</span>';
      const hints = reviewHints(t, today);
      return `
      <li>
        <div class="entry-head">
          <span class="tool-name">${esc(t.name)}</span>
          <span><span class="badge ${esc(t.decision)}">${esc(DECISIONS[t.decision])}</span> ${renewalBadge}</span>
        </div>
        <div class="small">
          ${t.cycle === "yearly" ? "年額" : "月額"} ${yen(t.amount)}（月額換算 ${yen(monthlyCost(t))}／年額換算 ${yen(yearlyCost(t))}）<br>
          次回更新日：${t.renewalDate ? esc(t.renewalDate) : "未入力"}　契約した場所：${esc(t.place)}<br>
          今月の利用 ${t.uses}回（1回あたり ${pu === null ? "—" : yen(pu)}）／公開・納品 ${t.published}本（1本あたり ${pp === null ? "—（公開0本）" : yen(pp)}）<br>
          無料代替：${esc(FREE_ALTS[t.freeAlt])}${t.memo ? "<br>メモ：" + esc(t.memo) : ""}
        </div>
        ${hints.length ? '<div class="hint">判断材料：' + hints.map(esc).join("／") + "</div>" : ""}
        <div class="entry-actions">
          <button type="button" data-edit="${esc(t.id)}">編集</button>
          <button type="button" data-delete="${esc(t.id)}">削除</button>
        </div>
      </li>`;
    }).join("");

    $("toolList").querySelectorAll("[data-edit]").forEach(btn => {
      btn.addEventListener("click", () => startEdit(btn.getAttribute("data-edit")));
    });
    $("toolList").querySelectorAll("[data-delete]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tool = state.tools.find(t => t.id === btn.getAttribute("data-delete"));
        if (!tool) return;
        if (!confirm("「" + tool.name + "」を削除しますか？")) return;
        state.tools = state.tools.filter(t => t.id !== tool.id);
        save(); render(); status("削除しました。");
      });
    });
  }

  function resetForm() {
    $("toolForm").reset();
    $("fId").value = "";
    $("fUses").value = "0";
    $("fPublished").value = "0";
    $("saveBtn").textContent = "登録する";
    $("cancelEditBtn").hidden = true;
  }
  function startEdit(id) {
    const t = state.tools.find(x => x.id === id);
    if (!t) return;
    $("fId").value = t.id;
    $("fName").value = t.name;
    $("fCycle").value = t.cycle;
    $("fAmount").value = t.amount;
    $("fRenewal").value = t.renewalDate;
    $("fPlace").value = t.place;
    $("fUses").value = t.uses;
    $("fPublished").value = t.published;
    $("fFreeAlt").value = t.freeAlt;
    $("fDecision").value = t.decision;
    $("fMemo").value = t.memo;
    $("saveBtn").textContent = "変更を保存する";
    $("cancelEditBtn").hidden = false;
    $("form-h").scrollIntoView({ behavior: "smooth" });
  }

  $("toolForm").addEventListener("submit", e => {
    e.preventDefault();
    const tool = normalizeTool({
      id: $("fId").value || undefined,
      name: $("fName").value,
      cycle: $("fCycle").value,
      amount: $("fAmount").value,
      renewalDate: $("fRenewal").value,
      place: $("fPlace").value,
      uses: $("fUses").value,
      published: $("fPublished").value,
      freeAlt: $("fFreeAlt").value,
      decision: $("fDecision").value,
      memo: $("fMemo").value
    });
    if (!tool) { status("ツール名を入力してください。"); return; }
    const idx = state.tools.findIndex(t => t.id === tool.id);
    if (idx >= 0) state.tools[idx] = tool; else state.tools.push(tool);
    save(); resetForm(); render();
    status(idx >= 0 ? "変更を保存しました。" : "登録しました。");
  });
  $("cancelEditBtn").addEventListener("click", resetForm);
  $("filterDecision").addEventListener("change", render);
  $("sortBy").addEventListener("change", render);

  $("csvBtn").addEventListener("click", () => {
    download("ai-tool-cost-board.csv", "\uFEFF" + buildCsv(state.tools, todayStr()), "text/csv;charset=utf-8");
    status("CSVを書き出しました。");
  });
  $("jsonBtn").addEventListener("click", () => {
    download("ai-tool-cost-board-backup.json", JSON.stringify(state, null, 2), "application/json");
    status("JSONバックアップを書き出しました。");
  });
  $("jsonFile").addEventListener("change", e => {
    const file = e.target.files[0];
    if (!file) return;
    file.text().then(text => {
      try {
        const next = normalizeState(JSON.parse(text));
        if (!confirm(next.tools.length + "件のデータを読み込み、今のデータを置き換えますか？")) return;
        state = next; save(); resetForm(); render();
        status("JSONを読み込みました（" + next.tools.length + "件）。");
      } catch (err) {
        status("JSONを読み込めませんでした。ファイルを確認してください。");
      }
      e.target.value = "";
    });
  });
  $("sampleBtn").addEventListener("click", () => {
    const samples = sampleTools(todayStr()).filter(s => !state.tools.some(t => t.id === s.id));
    if (samples.length === 0) { status("サンプルはすでに入っています。"); return; }
    state.tools.push(...samples);
    save(); render();
    status("サンプルを" + samples.length + "件入れました。編集・削除できます。");
  });
  $("clearBtn").addEventListener("click", () => {
    if (!confirm("全データを消しますか？この操作は戻せません。必要なら先にJSON書き出しでバックアップしてください。")) return;
    state = { tools: [] };
    save(); resetForm(); render();
    status("全データを消しました。");
  });

  render();
}
