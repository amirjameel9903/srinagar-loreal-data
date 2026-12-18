/* Daily Sales Summary: everything runs in this browser.
   Python (Pyodide) reads the CombinedSalesData file with the same code that was checked against
   the user's own pivots; this file draws the page, builds the team message and keeps the record
   (kept in this browser and mirrored to the page's private Claude storage, so it follows you). */
"use strict";
const VER = "12";
const PY_FILES = ["sales_core.py", "xlsx_tab.py", "summary_tab.py", "web_api.py", "brands.py"];
const KEY = { settings: "dss.settings", record: "dss.record", items: "dss.items", general: "dss.general" };
const YTD_KEY = "dss.ytd.compare.v1";
const DEFAULT_DBB = {
  DBB1: { label: "Elseve 80ml shampoo", auto: "elseve80" },
  DBB2: { label: "Garnier UV 23g", auto: "uv23" },
};
const AUTO_TEXT = {
  elseve80: "Elseve shampoo in the 75-85 ml pack, whatever the item is called",
  uv23: "Garnier Bright Complete UV 23g",
};
const METRIC_TEXT = {
  TODSEC: "Sale billed on the report date", MTD: "Sale billed this month", ECO: "Shops billed this month",
  TLSD: "Lines billed this month", DBB1: "", DBB2: "",
};
const TARGET_KEY = { MTD: "sec", ECO: "eco", TLSD: "tlsd", DBB1: "dbb1", DBB2: "dbb2" };

const $ = (id) => document.getElementById(id);
const S = { py: null, ready: null, bytes: null, fileName: "", outBytes: null, res: null, pending: null, catalog: [] };

// ---------------------------------------------------------------- storage
// STORE holds every key as a JSON string (fresh copy on each load). localStorage is a cache;
// the page's private db (when available) is the lasting copy.
const STORE = {};
for (const k of Object.values(KEY)) { try { const v = localStorage.getItem(k); if (v != null) STORE[k] = v; } catch {} }
const load = (k, d) => { try { return JSON.parse(STORE[k] ?? "null") ?? d; } catch { return d; } };
let YTD = (() => { try { return JSON.parse(localStorage.getItem(YTD_KEY)) || { baseline: null, current: { days: {} } }; }
  catch { return { baseline: null, current: { days: {} } }; } })();
const save = (k, v) => {
  STORE[k] = JSON.stringify(v);
  try { localStorage.setItem(k, STORE[k]); } catch {}
  syncKey(k);
};
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// ---------------------------------------------------------------- private cloud copy (db)
let DB = null;
const synced = {};          // doc path -> json last written / read
const queue = new Map();    // doc path -> json waiting to be written
let flushing = false;
function setSync(t) { const el = $("syncText"); if (el) el.textContent = t; }
function docsFor(k) {
  if (k === KEY.settings) return { "app/settings": STORE[k] };
  if (k === KEY.general) return { "app/general": STORE[k] };
  if (k === KEY.record) {
    const out = {};
    for (const [date, day] of Object.entries(load(KEY.record, {}))) out["days/" + date] = JSON.stringify(day);
    return out;
  }
  return {};
}
function syncKey(k) {
  if (!DB) return;
  for (const [path, json] of Object.entries(docsFor(k))) if (json != null && synced[path] !== json) queue.set(path, json);
  flush();
}
async function flush() {
  if (flushing || !DB) return;
  flushing = true;
  try {
    while (queue.size) {
      const [path, json] = queue.entries().next().value;
      queue.delete(path);
      setSync("Saving…");
      try { await DB.doc(path).set({ json, at: Date.now() }); synced[path] = json; }
      catch (e) { console.warn("save failed", path, e); setSync("Could not save to your Claude storage; kept in this browser"); flushing = false; return; }
    }
    setSync("Saved to your Claude storage");
  } finally { flushing = false; }
}
const parseDoc = (snap) => { try { return snap && snap.exists ? JSON.parse(snap.data().json) : null; } catch { return null; } };
async function initDb() {
  let db = null;
  try { db = window.claude && window.claude.use ? await window.claude.use("db") : null; } catch { db = null; }
  if (!db) { setSync(""); return; }
  setSync("Loading your saved days…");
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 10000));
    const [s, g, days] = await Promise.race([Promise.all([db.doc("app/settings").get(), db.doc("app/general").get(), db.collection("days").get()]), timeout]);
    const fresh = (snap) => !(snap.metadata && snap.metadata.fromCache);
    const rs = parseDoc(s), rg = parseDoc(g);
    if (rs) { STORE[KEY.settings] = JSON.stringify({ ...load(KEY.settings, {}), ...rs }); synced["app/settings"] = JSON.stringify(rs); }
    if (rg) {
      const lg = load(KEY.general, {}), known = [...(rg.salesmen || [])];
      for (const r of lg.salesmen || []) if (!known.some((x) => x.dist === r.dist && x.name.trim() === r.name.trim())) known.push(r);
      STORE[KEY.general] = JSON.stringify({ ...lg, ...rg, salesmen: known });
      synced["app/general"] = JSON.stringify(rg);
    }
    const rec = load(KEY.record, {});
    for (const d of days.docs || []) {
      const day = parseDoc(d); if (!day || !day.date) continue;
      synced["days/" + day.date] = JSON.stringify(day);
      const mine = rec[day.date];
      if (!mine || (day.saved_at || "") >= (mine.saved_at || "")) rec[day.date] = day;
    }
    STORE[KEY.record] = JSON.stringify(rec);
    for (const k of [KEY.settings, KEY.general, KEY.record]) try { localStorage.setItem(k, STORE[k]); } catch {}
    DB = db;
    // send up whatever only this browser had (never when the read came from a stale cache)
    if (fresh(s) && fresh(g) && fresh(days)) { syncKey(KEY.settings); syncKey(KEY.general); syncKey(KEY.record); }
    setSync("Saved to your Claude storage");
    refreshView();
  } catch (e) {
    console.warn("db load failed", e);
    setSync("Could not reach your Claude storage; saving in this browser for now");
  }
}
function refreshView() {
  $("hqLabel").textContent = settingsFor((S.res && S.res.month) || localDay().slice(0, 7)).hq;
  if (S.res) renderToday();
  if (!$("view-month").classList.contains("hidden")) renderMonth();
  if (!$("view-settings").classList.contains("hidden") && editing) renderSettingsKeep(editing.month);
}
let toastTimer = null;
function toast(t) {
  const el = $("toast"); el.textContent = t; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
}
const allSettings = () => load(KEY.settings, {});
const record = () => load(KEY.record, {});
// distributor short codes + the total column's name: same for every month
const general = () => ({ codes: {}, total_label: "Total", ...load(KEY.general, {}) });

function settingsFor(month) {
  const all = allSettings();
  if (all[month]) return fill(all[month]);
  // new month: carry over the message lines and DBB products, never the targets
  const prev = Object.keys(all).filter((m) => m < month).sort().pop();
  const base = prev ? all[prev] : {};
  // sub-distributors: same names, SSR and town; targets empty like the salesmen's
  const subdb = (base.subdb || []).map((r) => ({ ...r, tgt: "" }));
  return fill({ greeting: base.greeting, hq: base.hq, dbb: base.dbb, spark: base.spark, layout: base.layout, subdb, targets: {}, _new: true });
}
function fill(s) {
  return {
    greeting: s.greeting ?? "Good evening everyone",
    hq: s.hq ?? "",
    targets: s.targets ?? {},
    dbb: s.dbb ?? JSON.parse(JSON.stringify(DEFAULT_DBB)),
    spark: s.spark ?? "",
    psr_targets: s.psr_targets ?? {},
    subdb: s.subdb ?? [],
    fp_targets: s.fp_targets ?? {},
    layout: s.layout ?? {},   // PSR Targets headers: { earning, pay1, pay2 }
    _new: !!s._new,
  };
}
function storeSettings(month, s) {
  const all = allSettings();
  const { _new, ...clean } = s;
  all[month] = clean;
  save(KEY.settings, all);
}

// ---------------------------------------------------------------- formatting
const inr = (x) => "₹" + Math.round(x || 0).toLocaleString("en-IN");
const int = (x) => (x == null || x === "" ? "" : Number(x).toLocaleString("en-IN"));
const trunc = (x, d) => { const p = 10 ** d; return (Math.floor(x * p + 1e-6) / p).toFixed(d); };
const lakh = (x) => (x || 0) / 1e5;
const num = (x) => (x === "" || x == null ? null : Number(x));
const monthName = (m) => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const dayLabel = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" });
const daysInMonth = (d) => { const x = new Date(d + "T00:00:00"); return new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function buildMessage(total, st, spark) {
  const tg = st.targets || {};
  const of = (k) => (num(tg[k]) ? "/" + Number(tg[k]) : "");
  const lines = [st.greeting || "Good evening everyone"];
  if (st.hq) lines.push(st.hq);
  lines.push("");
  lines.push(`Today's Secondary :- ${trunc(lakh(total.TODSEC), 2)}`);
  lines.push(`MTD Secondary :- ${trunc(lakh(total.MTD), 1)}${of("sec")}`);
  lines.push(`MTD TLSD :- ${total.TLSD}${of("tlsd")}`);
  lines.push(`MTD ECO :- ${total.ECO}${of("eco")}`);
  lines.push(`MTD DBB 1 :- ${total.DBB1}${of("dbb1")}`);
  lines.push(`MTD DBB 2 :- ${total.DBB2}${of("dbb2")}`);
  if (spark !== "" && spark != null) lines.push(`Spark PSR count :- ${spark}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- python
async function initPy() {
  setStatus("Getting ready… (first time takes about 15 seconds)");
  // Python itself ships with the page (pyodide/), so nothing is fetched from another site
  // the standard library is shipped as base64 text (some hosts refuse .zip files) and handed over as a blob
  const b64 = await (await fetch("pyodide/python_stdlib.b64.txt")).text();
  const bin = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
  const stdLibURL = URL.createObjectURL(new Blob([bin], { type: "application/zip" }));
  const py = await loadPyodide({ indexURL: new URL("pyodide/", location.href).href, stdLibURL });
  // openpyxl ships with the page (lib/openpyxl.json), so nothing is fetched from outside but Python itself
  let lib = null;
  try { const r = await fetch("lib/openpyxl.json"); if (r.ok) lib = await r.json(); } catch {}
  if (lib) {
    for (const [p, txt] of Object.entries(lib)) {
      const full = "/home/pyodide/lib/" + p;
      py.FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
      py.FS.writeFile(full, txt);
    }
  } else {
    await py.loadPackage("openpyxl");
  }
  for (const f of PY_FILES) {
    const txt = await (await fetch(`py/${f}.txt`)).text();
    py.FS.writeFile(`/home/pyodide/${f}`, txt);
  }
  py.runPython("import sys, json\nsys.path.insert(0, '/home/pyodide/lib')\nsys.path.insert(0, '/home/pyodide')\nimport web_api");
  S.py = py;
  setStatus("Ready", "ready");
  return py;
}
function pyCall(code, args) {
  S.py.globals.set("ARGS", JSON.stringify(args || {}));
  try {
    return JSON.parse(S.py.runPython(code));
  } catch (e) {
    const msg = String(e.message || e);
    const last = msg.trim().split("\n").filter(Boolean).pop() || msg;
    throw new Error(last.replace(/^SystemExit: /, ""));
  }
}

// ---------------------------------------------------------------- processing
async function takeFile(file) {
  if (!file) return;
  if (!/\.xlsx$/i.test(file.name)) return showError("Please choose the .xlsx file downloaded from the system.");
  S.bytes = new Uint8Array(await file.arrayBuffer());
  S.fileName = file.name;
  hideError();
  $("drop").classList.add("busy");
  $("drop").querySelector(".drop-main").innerHTML = `Reading <b>${esc(file.name)}</b>…`;
  try {
    await S.ready;
    S.py.FS.writeFile("/home/pyodide/in.xlsx", S.bytes);
    const dates = pyCall("json.dumps(web_api.file_dates('/home/pyodide/in.xlsx'))");
    if (!dates.length) throw new Error("No bill dates found in this file.");
    fillDates(dates, dates[dates.length - 1]);
    run(dates[dates.length - 1]);
  } catch (e) {
    showError("Could not read this file: " + e.message);
  } finally {
    $("drop").classList.remove("busy");
    $("drop").querySelector(".drop-main").innerHTML = "Drop today's <b>CombinedSalesData</b> file here";
  }
}

function fillDates(dates, chosen) {
  const month = chosen.slice(0, 7);
  $("reportDate").innerHTML = dates.filter((d) => d.slice(0, 7) === month).reverse()
    .map((d) => `<option value="${d}" ${d === chosen ? "selected" : ""}>${dayLabel(d)} ${d.slice(0, 4)}</option>`).join("");
}

function run(reportDate) {
  const month = reportDate.slice(0, 7);
  const st = settingsFor(month);
  if (st._new && !allSettings()[month]) storeSettings(month, st); // keep the carried-over products for the month
  const g = general();
  const res = pyCall(
    "a = json.loads(ARGS)\njson.dumps(web_api.process('/home/pyodide/in.xlsx', '/home/pyodide/out.xlsx', a['rd'], a['spec'], a['codes'], a['total'], a['psr'], a['extras']))",
    { rd: reportDate, spec: st.dbb, codes: g.codes, total: g.total_label, psr: st.psr_targets, extras: { ...st.layout, hq: st.hq, subdb: st.subdb, fp: (st.dbb || {}).FP, fp_targets: st.fp_targets } });
  S.res = res;
  S.outBytes = S.py.FS.readFile("/home/pyodide/out.xlsx");
  save(KEY.items, { month: res.month, file: S.fileName, items: res.items, ss_items: res.ss_items,
    dists: res.dists.map((d) => ({ partner: d.partner, code: d.code, name: d.name })),
    psr: res.targets_table.filter((r) => !r.total).map((r) => ({ dist: r.dist, name: r.name })) });
  const g0 = general(), known = g0.salesmen || [];
  for (const r of res.salesmen) if (!known.some((k) => k.dist === r.dist && k.name.trim() === r.name.trim())) known.push({ dist: r.dist, name: r.name });
  save(KEY.general, { ...g0, salesmen: known });
  $("result").classList.remove("hidden");
  $("fileName").textContent = S.fileName;
  $("spark").value = st.spark;
  renderToday();
  saveSnapshot();
  if (editing && !$("view-settings").classList.contains("hidden")) renderSettingsKeep(editing.month);
}

function saveSnapshot() {
  const res = S.res; if (!res) return;
  const st = settingsFor(res.month);
  const spark = $("spark").value;
  const rec = record();
  rec[res.report_date] = {
    date: res.report_date, saved_at: new Date().toISOString(), file: S.fileName,
    total: res.total, dists: res.dists.map(({ code, name, ...m }) => ({ code, ...m })),
    targets: st.targets, spark, dbb_labels: res.dbb_labels,
    salesmen: res.salesmen, targets_table: res.targets_table, psr_targets: st.psr_targets,
    brands: noBy(res.brands), types: noBy(res.types),
    message: buildMessage(res.total, st, spark),
  };
  save(KEY.record, rec);
  $("savedBadge").textContent = `✓ Saved to record (${dayLabel(res.report_date)})`;
}

// ---------------------------------------------------------------- today view
function renderToday() {
  const res = S.res, st = settingsFor(res.month);
  $("hqLabel").textContent = st.hq;
  const msg = buildMessage(res.total, st, $("spark").value);
  $("message").textContent = msg;
  $("waBtn").href = "https://wa.me/?text=" + encodeURIComponent(msg);
  const noTargets = !Object.values(st.targets || {}).some((v) => num(v));
  $("targetsNote").classList.toggle("hidden", !noTargets);
  $("targetsNote").innerHTML = `Targets for <b>${monthName(res.month)}</b> are not set yet, so the message shows the numbers without targets. <a href="#" id="goSettings">Set them in Settings</a>.`;
  $("goSettings").onclick = (e) => { e.preventDefault(); show("settings"); };
  $("pace").innerHTML = paceHtml(res.total, st.targets, res.report_date);
  renderSummary(res, st);
  renderSalesmen(res);
  renderTargets(res, st);
  renderBrands(res);
  renderDays(res);
}

function paceHtml(total, targets, rd) {
  const dim = daysInMonth(rd), day = Number(rd.slice(8, 10)), pace = day / dim, left = dim - day;
  const rows = [
    ["Secondary", total.MTD / 1e5, num(targets.sec), (v) => trunc(v, 1) + " L"],
    ["TLSD", total.TLSD, num(targets.tlsd), int],
    ["ECO", total.ECO, num(targets.eco), int],
    ["DBB 1", total.DBB1, num(targets.dbb1), int],
    ["DBB 2", total.DBB2, num(targets.dbb2), int],
  ];
  let h = "";
  for (const [name, v, t, f] of rows) {
    if (!t) {
      h += `<div class="pace-row"><div class="pace-name">${name}</div><div class="muted small">no target set</div><div class="pace-num"><b>${f(v)}</b></div></div>`;
      continue;
    }
    const p = v / t, cls = p >= pace ? "ahead" : "behind";
    h += `<div class="pace-row"><div class="pace-name">${name}</div>
      <div class="pace-bar"><div class="pace-fill ${cls}" style="width:${Math.min(100, p * 100).toFixed(1)}%"></div>
      <div class="pace-mark" style="left:${(pace * 100).toFixed(1)}%" title="Where an even pace would be today"></div></div>
      <div class="pace-num"><b>${f(v)}</b> / ${f(t)} · ${(p * 100).toFixed(0)}%</div></div>`;
  }
  const sec = num(targets.sec);
  const need = sec && left > 0 ? Math.max(0, sec * 1e5 - total.MTD) / left : null;
  h += `<div class="pace-foot muted small">Day ${day} of ${dim}. The line on each bar is where an even pace would be today.` +
    (need != null ? ` To reach ${sec} L, about <b>${trunc(need / 1e5, 2)} L a day</b> is needed for the ${left} days left.` : "") + "</div>";
  return h;
}

function renderSummary(res, st) {
  const codes = res.codes, tg = st.targets || {};
  const labels = { ...METRIC_TEXT, DBB1: `Shops billed 2+ pcs this month of ${res.dbb_labels.DBB1}`, DBB2: `Shops billed 2+ pcs this month of ${res.dbb_labels.DBB2}` };
  const names = { DBB1: "DBB 1", DBB2: "DBB 2" };
  let h = `<tr><th>Code</th><th style="text-align:left">What it means</th>${codes.map((c) => `<th>${c}</th>`).join("")}<th class="total">${esc(res.total_label)}</th><th>Target</th><th>Done</th></tr>`;
  for (const m of ["TODSEC", "MTD", "ECO", "TLSD", "DBB1", "DBB2"]) {
    const money = m === "TODSEC" || m === "MTD";
    const cell = (v) => (v == null ? `<td class="nil">no billing</td>` : `<td>${money ? inr(v) : int(v)}</td>`);
    let t = TARGET_KEY[m] ? num(tg[TARGET_KEY[m]]) : null;
    if (m === "MTD" && t) t = t * 1e5;
    const done = t ? ((res.total[m] / t) * 100).toFixed(0) + "%" : "";
    h += `<tr><td class="code">${names[m] || m}</td><td class="desc">${esc(labels[m])}</td>${res.dists.map((d) => cell(d[m])).join("")}` +
      `<td class="total">${money ? inr(res.total[m]) : int(res.total[m])}</td><td>${t ? (money ? inr(t) : int(t)) : ""}</td><td>${done}</td></tr>`;
  }
  $("summaryTable").innerHTML = h;
}

function renderSalesmen(res) {
  const totMtd = res.total.MTD || 1;
  const nameOf = Object.fromEntries(res.dists.map((d) => [d.code, d.name]));
  let h = `<tr><th>Distributor</th><th style="text-align:left">Salesman</th><th>Today</th><th>MTD</th><th>Shops (ECO)</th><th>Lines (TLSD)</th><th>DBB 1</th><th>DBB 2</th><th>Share</th></tr>`;
  for (const code of res.codes) {
    const rows = res.salesmen.filter((s) => s.dist === code).sort((a, b) => b.mtd - a.mtd);
    rows.forEach((s, i) => {
      h += `<tr><td class="dist">${i === 0 ? esc(nameOf[code]) : ""}</td><td class="left">${esc(s.name)}</td>` +
        `<td>${s.today ? inr(s.today) : '<span class="nil">-</span>'}</td><td>${inr(s.mtd)}</td><td>${s.eco}</td><td>${s.tlsd}</td>` +
        `<td>${s.dbb1}</td><td>${s.dbb2}</td><td>${((s.mtd / totMtd) * 100).toFixed(1)}%</td></tr>`;
    });
  }
  const t = res.total;
  h += `<tr class="totrow"><td>All ${res.codes.length} (${esc(res.total_label)})</td><td></td><td>${inr(t.TODSEC)}</td><td>${inr(t.MTD)}</td><td>${t.ECO}</td><td>${t.TLSD}</td><td>${t.DBB1}</td><td>${t.DBB2}</td><td>100%</td></tr>`;
  $("salesTable").innerHTML = h;
}

// His PSR target layout (WhatsApp image, 10 Dec): per distributor, Secondary + DBB 1 + DBB 2 on top,
// TLSD + ECO + Bill cut below. Worked out in Python (web_api.dist_blocks); the Excel tab is the same.
const LAY = [
  [["sec", null, ["TGT RET", "SEC.ACH", "% Ach", "BTD"]], ["dbb1", "DBB1", ["DBB TARGET", "DBB ACH", "% ACH", "BAL"]],
   ["dbb2", "DBB2", ["DBB TARGET", "DBB ACH", "% ACH", "BAL"]]],
  [["tlsd", null, ["TLSD TARGET", "ACH", "% ACH", "BAL"]], ["eco", "ECO", ["ECO TARGET", "ECO ACH", "% ACH", "BAL"]],
   ["bill", "BILL CUT", ["BILL CUT TGT", "BILL CUT ACH", "% ACH", "BAL"]]],
];
const ARROW = { up: "↑", mid: "→", down: "↓" };
const pctStatus = (pct, pace) => (pct == null ? null : pct >= pace - 1e-9 ? "up" : pct >= pace / 2 ? "mid" : "down");
function bandText(k, res, st) {
  if (k === "DBB1" || k === "DBB2") {
    const pay = String((st.layout || {})[k === "DBB1" ? "pay1" : "pay2"] ?? "").trim();
    return `DBB ${k[3]} - ${res.dbb_labels[k]} (min 2 pcs)` + (pay ? ` (${pay})` : "");
  }
  if (k === "BILL CUT") return `BILL CUT (${res.bill_min}+ bills a day)`;
  return k || "";
}
function renderTargets(res, st) {
  const any = Object.values(st.psr_targets || {}).some((t) => Object.values(t || {}).some((v) => num(v)));
  $("targetsNoneNote").classList.toggle("hidden", any);
  $("goPsr").onclick = (e) => { e.preventDefault(); show("settings"); };
  const lay = st.layout || {};
  const earn = String(lay.earning ?? "").trim();
  const earnTxt = earn ? (isNaN(Number(earn)) ? earn : Number(earn).toLocaleString("en-IN")) : "";
  const f = (k, x) => (x == null ? "" : k === "sec" ? Math.round(x).toLocaleString("en-IN") : int(Math.round(x * 100) / 100));
  let h = "";
  for (const b of res.psr_layout || []) {
    h += `<div class="psrBlock"><div class="psrTitle"><span class="nm">${esc(b.title)}</span>` +
      `<span class="earn">${earnTxt ? "Total Earning - " + esc(earnTxt) : ""}</span></div>`;
    for (const half of LAY) {
      h += `<table class="lay"><tr><th class="hd" rowspan="2">PSR Name</th>` +
        half.map(([, k]) => `<th class="band" colspan="4">${esc(bandText(k, res, st))}</th>`).join("") + `</tr><tr>` +
        half.map(([, , hs]) => hs.map((x) => `<th class="hd">${x}</th>`).join("")).join("") + `</tr>`;
      for (const row of b.rows.concat(b.total ? [b.total] : [])) {
        h += `<tr class="${row.total ? "tot" : ""}"><td class="${row.total ? "" : "nm"}">${esc(row.name)}</td>`;
        for (const [k] of half) {
          const v = row[k], stt = pctStatus(v.pct, res.pace);
          h += `<td>${f(k, v.tgt)}</td><td>${f(k, v.ach)}</td>` +
            `<td class="pct ${stt || ""}">${stt ? `${ARROW[stt]} ${Math.round(v.pct * 100)}%` : ""}</td><td>${f(k, v.bal)}</td>`;
        }
        h += `</tr>`;
      }
      h += `</table>`;
    }
    h += `</div>`;
  }
  $("psrLayout").innerHTML = h;
  renderSubdb(res);
  renderFp(res);
}

// ---------------------------------------------------------------- brands
// rows come as a tree (path = [brand, sub-brand, product] or [category, (type), pack, product]).
// Saved days keep everything above the product level, without the per-distributor split.
const noBy = (rows) => (rows || []).filter((r) => !r.leaf).map(({ by, ...r }) => r);
const BRAND_KEYS = ["today_pcs", "today_val", "mtd_pcs", "mtd_val", "outlets"];
const toggled = new Set();   // nodes the user opened or closed by hand
let allProducts = false;     // "Show every product"
const keyOf = (r) => r.path.join("|");
function isOpen(r) {           // a node holding products starts closed, the rest open
  const def = !(r.has_kids && !r.leaf && r.kidsAreLeaves) || allProducts;
  return toggled.has(keyOf(r)) ? !def : def;
}
function brandRows(rows, code) {
  const kidsLeaf = new Set(rows.filter((r) => r.leaf).map((r) => r.path.slice(0, -1).join("|")));
  rows = rows.map((r) => ({ ...r, kidsAreLeaves: kidsLeaf.has(keyOf(r)) }));
  if (!code) return rows;
  return rows.map((r) => ({ ...r, ...(r.by[code] || Object.fromEntries(BRAND_KEYS.map((k) => [k, 0]))) }))
    .filter((r) => r.level === "total" || r.mtd_pcs || r.mtd_val);
}
function brandTableHtml(rows, gHead, cHead, total_label, n) {
  const tot = rows.find((r) => r.level === "total") || {};
  const share = (v) => (tot.mtd_val ? `${((v / tot.mtd_val) * 100).toFixed(1)}%` : "");
  const pcs = (v) => (v ? int(v) : '<span class="nil">-</span>');
  const val = (v) => (v ? inr(v) : '<span class="nil">-</span>');
  const open = {};
  for (const r of rows) if (r.level !== "total") open[keyOf(r)] = isOpen(r);
  const shown = (r) => r.path.slice(0, -1).every((_, i) => open[r.path.slice(0, i + 1).join("|")] !== false);
  let h = `<tr><th>${gHead}</th><th style="text-align:left">${cHead}</th><th>Today pcs</th><th>Today ₹</th><th>MTD pcs</th><th>MTD ₹</th><th>Outlets</th><th>Share</th></tr>`;
  for (const r of rows) {
    const cells = `<td>${pcs(r.today_pcs)}</td><td>${val(r.today_val)}</td><td>${int(r.mtd_pcs)}</td><td>${inr(r.mtd_val)}</td><td>${int(r.outlets)}</td><td>${share(r.mtd_val)}</td>`;
    if (r.level === "total") { h += `<tr class="totrow"><td>All ${n} (${esc(total_label)})</td><td></td>${cells}</tr>`; continue; }
    const arrow = r.has_kids ? `<span class="arrow ${open[keyOf(r)] ? "" : "shut"}"></span>` : "";
    const cls = ["d" + r.depth, r.has_kids ? "fold" : "", r.leaf ? "leaf" : "", r.depth === 0 ? "bgroup" : "", shown(r) ? "" : "hidden"].join(" ");
    const name = r.depth === 0 ? `<td>${arrow}${esc(r.name)}</td><td></td>`
      : `<td></td><td class="left" style="padding-left:${10 + 18 * (r.depth - 1)}px">${arrow}${esc(r.name)}</td>`;
    h += `<tr class="${cls}" data-key="${esc(keyOf(r))}">${name}${cells}</tr>`;
  }
  return h;
}
function renderBrands(res) {
  const sel = $("brandDist"), cur = sel.value;
  sel.innerHTML = `<option value="">All distributors</option>` +
    res.dists.map((d) => `<option value="${d.code}" ${d.code === cur ? "selected" : ""}>${esc(d.name)}</option>`).join("");
  const code = sel.value, n = code ? 1 : res.codes.length;
  const label = code ? (res.dists.find((d) => d.code === code) || {}).name || code : res.total_label;
  $("brandTable").innerHTML = brandTableHtml(brandRows(res.brands || [], code), "Brand", "Sub-brand / product", label, n);
  $("typeTable").innerHTML = brandTableHtml(brandRows(res.types || [], code), "Category", "Type / pack size / product", label, n);
  $("allProducts").textContent = allProducts ? "Hide products" : "Show every product";
  document.querySelectorAll("#brandTable tr.fold, #typeTable tr.fold").forEach((tr) => tr.onclick = () => {
    const k = tr.dataset.key;
    toggled.has(k) ? toggled.delete(k) : toggled.add(k);
    renderBrands(S.res);
  });
}

function exportBrandsCsv() {
  const rec = record();
  const days = Object.values(rec).filter((r) => r.brands).sort((a, b) => (a.date < b.date ? -1 : 1));
  const lines = [["Date", "Table", "Path", "Name", "Today pcs", "Today value", "MTD pcs", "MTD value", "Outlets"]];
  for (const d of days) {
    for (const [tbl, rows] of [["Brand", d.brands], ["Product type", d.types || []]]) {
      for (const r of rows) lines.push([d.date, tbl, (r.path || [r.group]).join(" > "), r.name,
        r.today_pcs, r.today_val, r.mtd_pcs, r.mtd_val, r.outlets]);
    }
  }
  const csv = lines.map((l) => l.map((v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n");
  download(new Blob(["﻿" + csv], { type: "text/csv" }), `Brand record ${localDay()}.csv`);
}

function renderDays(res) {
  const max = Math.max(...res.daily.map((d) => d.total), 1);
  $("dayBars").innerHTML = res.daily.map((d) =>
    `<div class="daybar ${d.date === res.report_date ? "today" : ""}"><div>${dayLabel(d.date)}</div>` +
    `<div class="b"><span style="width:${((d.total / max) * 100).toFixed(1)}%"></span></div><div class="v">${inr(d.total)}</div></div>`).join("") +
    `<div class="daybar"><div><b>Month</b></div><div></div><div class="v"><b>${inr(res.total.MTD)}</b></div></div>`;
}

// ---------------------------------------------------------------- month view
function renderMonth() {
  const rec = record();
  const months = [...new Set([...Object.keys(rec).map((d) => d.slice(0, 7)), ...(S.res ? [S.res.month] : [])])].sort().reverse();
  const sel = $("monthSel");
  const cur = sel.value && months.includes(sel.value) ? sel.value : months[0];
  sel.innerHTML = months.map((m) => `<option value="${m}" ${m === cur ? "selected" : ""}>${monthName(m)}</option>`).join("");
  if (!cur) {
    $("monthPace").innerHTML = `<div class="muted">Nothing saved yet. Process a file on the Today page.</div>`;
    $("recordTable").innerHTML = "";
    return;
  }
  const days = Object.values(rec).filter((r) => r.date.slice(0, 7) === cur).sort((a, b) => (a.date < b.date ? 1 : -1));
  const st = settingsFor(cur);
  $("monthPace").innerHTML = days.length ? `<div class="muted small" style="margin-bottom:6px">As of ${dayLabel(days[0].date)}</div>` + paceHtml(days[0].total, st.targets, days[0].date)
    : `<div class="muted">No days saved for this month.</div>`;
  let h = `<tr><th>Date</th><th>Today's sale</th><th>MTD</th><th>TLSD</th><th>ECO</th><th>DBB 1</th><th>DBB 2</th><th>Spark PSR</th><th></th></tr>`;
  for (const r of days) {
    h += `<tr><td>${dayLabel(r.date)}</td><td>${inr(r.total.TODSEC)}</td><td>${inr(r.total.MTD)}</td><td>${r.total.TLSD}</td>` +
      `<td>${r.total.ECO}</td><td>${r.total.DBB1}</td><td>${r.total.DBB2}</td><td>${esc(r.spark)}</td>` +
      `<td><button class="copyOld" data-d="${r.date}">Copy message</button></td></tr>`;
  }
  $("recordTable").innerHTML = h;
  document.querySelectorAll(".copyOld").forEach((b) => b.onclick = () => copyText(rec[b.dataset.d].message, b));
}

// ---------------------------------------------------------------- YTD comparison (kept in this browser only; never synced to the private app DB)
function saveYtd(data) {
  try {
    localStorage.setItem(YTD_KEY, JSON.stringify(data));
    YTD = data;
  } catch {
    throw new Error("Browser storage is full or unavailable. Export or clear browser data before adding more days.");
  }
}
function ytdExtras() {
  const s = settingsFor("2027-01");
  return { ...(s.layout || {}), ss: s.layout ? s.layout.ss : true };
}
function ytdError(message) {
  $("ytdError").textContent = message;
  $("ytdError").classList.remove("hidden");
}
function clearYtdError() { $("ytdError").classList.add("hidden"); }
async function parseYtdWorkbook(file, path) {
  await S.ready;
  S.py.FS.writeFile(path, new Uint8Array(await file.arrayBuffer()));
  try {
    return pyCall("a = json.loads(ARGS)\njson.dumps(web_api.ytd_daily(a['path'], a['extras']))",
      { path, extras: ytdExtras() });
  } finally {
    try { S.py.FS.unlink(path); } catch {}
  }
}
async function takeYtdBaseline(file) {
  if (!file) return;
  clearYtdError();
  $("ytdBaselineStatus").textContent = `Reading ${file.name} locally…`;
  try {
    const data = await parseYtdWorkbook(file, "/home/pyodide/ytd-baseline.xlsx");
    if (!data.min_date.startsWith("2026-") || !data.max_date.startsWith("2026-"))
      throw new Error("The baseline workbook must contain 2026 sales only.");
    const next = { ...YTD, baseline: data };
    saveYtd(next);
    $("ytdBaselineStatus").textContent = `2026 baseline saved locally: ${data.min_date} to ${data.max_date}.`;
    renderYtdCompare();
  } catch (e) {
    $("ytdBaselineStatus").textContent = YTD.baseline
      ? `2026 baseline saved locally: ${YTD.baseline.min_date} to ${YTD.baseline.max_date}.`
      : "No 2026 baseline selected.";
    ytdError(`Could not process the 2026 baseline: ${e.message}`);
  } finally { $("ytdBaselineFile").value = ""; }
}
async function loadBundledYtdBaseline() {
  if (YTD.baseline) {
    renderYtdCompare();
    return;
  }
  clearYtdError();
  $("ytdBaselineStatus").textContent = "Loading bundled 2026 baseline…";
  try {
    const response = await fetch("CombinedSalesData_2026_Jan-Nov_Consolidated.xlsx");
    if (!response.ok) throw new Error(`Could not load bundled workbook (${response.status})`);
    const buffer = await response.arrayBuffer();
    const data = await parseYtdWorkbook(
      { name: "CombinedSalesData_2026_Jan-Nov_Consolidated.xlsx", arrayBuffer: () => Promise.resolve(buffer) },
      "/home/pyodide/ytd-bundled-baseline.xlsx",
    );
    if (!data.min_date.startsWith("2026-") || !data.max_date.startsWith("2026-"))
      throw new Error("The bundled baseline workbook must contain 2026 sales only.");
    saveYtd({ ...YTD, baseline: data });
    $("ytdBaselineStatus").textContent = `2026 baseline loaded: ${data.min_date} to ${data.max_date}.`;
    renderYtdCompare();
  } catch (e) {
    $("ytdBaselineStatus").textContent = "Bundled 2026 baseline unavailable.";
    ytdError(`Could not load the bundled 2026 baseline: ${e.message}`);
  }
}
async function takeYtdDaily(files) {
  if (!files || !files.length) return;
  clearYtdError();
  $("ytdCurrentStatus").textContent = `Reading ${files.length} workbook${files.length === 1 ? "" : "s"} locally…`;
  try {
    const next = JSON.parse(JSON.stringify(YTD));
    next.current = next.current || { days: {} };
    next.current.days = next.current.days || {};
    for (let i = 0; i < files.length; i++) {
      const data = await parseYtdWorkbook(files[i], `/home/pyodide/ytd-current-${i}.xlsx`);
      if (Object.keys(data.days).some((date) => !date.startsWith("2027-")))
        throw new Error(`${files[i].name} contains dates outside 2027.`);
      Object.assign(next.current.days, data.days);
      next.current.partners = [...new Set([...(next.current.partners || []), ...(data.partners || [])])];
    }
    const dates = Object.keys(next.current.days).sort();
    if (!dates.length) throw new Error("No 2027 sales dates found.");
    next.current.min_date = dates[0];
    next.current.max_date = dates[dates.length - 1];
    saveYtd(next);
    $("ytdCurrentStatus").textContent = `2027 data saved locally: ${dates.length} date${dates.length === 1 ? "" : "s"}, through ${dates[dates.length - 1]}.`;
    renderYtdCompare(dates[dates.length - 1]);
  } catch (e) {
    $("ytdCurrentStatus").textContent = YTD.current && YTD.current.max_date
      ? `2027 data saved locally through ${YTD.current.max_date}.` : "No 2027 daily data saved.";
    ytdError(`Could not process the 2027 workbook(s): ${e.message}`);
  } finally { $("ytdDailyFiles").value = ""; }
}
function ytdAggregate(dataset, year, endDate) {
  const out = {};
  for (const [date, byPartner] of Object.entries((dataset && dataset.days) || {})) {
    if (!date.startsWith(`${year}-`) || date > endDate) continue;
    for (const [partner, day] of Object.entries(byPartner)) {
      const d = out[partner] || (out[partner] = {
        sales: 0, tlsd: 0, outlets: new Set(), bill: 0, brands: {},
        focus_tlsd: 0, focus_outlets: new Set(), focus_bill: 0,
      });
      d.sales += Number(day.sales || 0);
      d.tlsd += Number(day.tlsd || 0);
      d.bill += Number(day.bill || 0);
      d.focus_tlsd += Number(day.focus_tlsd || 0);
      d.focus_bill += Number(day.focus_bill || 0);
      for (const outlet of day.outlets || []) d.outlets.add(outlet);
      for (const outlet of day.focus_outlets || []) d.focus_outlets.add(outlet);
      for (const [brand, value] of Object.entries(day.brands || {}))
        d.brands[brand] = (d.brands[brand] || 0) + Number(value || 0);
    }
  }
  for (const d of Object.values(out)) {
    d.outlets = d.outlets.size;
    d.focus_outlets = d.focus_outlets.size;
  }
  return out;
}
function metricValue(d, metric) {
  if (!d) return 0;
  return metric === "ECO" ? d.outlets : metric === "FOCUS_ECO" ? d.focus_outlets
    : metric === "FOCUS_TLSD" ? d.focus_tlsd : metric === "FOCUS_BILL" ? d.focus_bill
      : d[metric.toLowerCase()] || 0;
}
function metricTableHtml(previous, current, partners, totalLabel, metric) {
  const fmt = metric === "Sales" ? inr : int;
  const values = partners.map((p) => [p, metricValue(previous[p], metric), metricValue(current[p], metric)]);
  values.push([`All ${partners.length} (${totalLabel})`,
    values.reduce((n, r) => n + r[1], 0), values.reduce((n, r) => n + r[2], 0)]);
  const label = metric === "Sales" ? "CLP"
    : metric === "FOCUS_TLSD" ? "TLSD"
      : metric === "FOCUS_ECO" ? "ECO"
        : metric === "FOCUS_BILL" ? "bill cut"
          : metric;
  let html = `<tr><th>Distributor</th><th>2026 YTD ${label}</th><th>2027 YTD ${label}</th><th>Change</th><th>Change %</th></tr>`;
  for (const [name, before, now] of values) {
    const change = now - before, pct = before ? `${(change / Math.abs(before) * 100).toFixed(1)}%` : (now ? "New" : "—");
    const cls = change > 0 ? "ytd-up" : change < 0 ? "ytd-down" : "ytd-flat";
    html += `<tr${name.startsWith("All ") ? ' class="totrow"' : ""}><td class="dist">${esc(name)}</td>` +
      `<td>${fmt(before)}</td><td>${fmt(now)}</td><td class="${cls}">${change > 0 ? "+" : ""}${fmt(change)}</td><td class="${cls}">${pct}</td></tr>`;
  }
  return html;
}
function ytdSummaryHtml(previous, current, priorEnd, currentEnd) {
  const before = Object.values(previous).reduce((n, d) => n + d.sales, 0);
  const now = Object.values(current).reduce((n, d) => n + d.sales, 0);
  const change = now - before;
  const pct = before ? (change / Math.abs(before) * 100) : (now ? null : 0);
  const cls = change > 0 ? "ytd-up" : change < 0 ? "ytd-down" : "ytd-flat";
  return [
    ["2026 CLP YTD", inr(before), `1 Jan–${dayLabel(priorEnd)}`],
    ["2027 CLP YTD", inr(now), `1 Jan–${dayLabel(currentEnd)}`],
    ["CLP change", `${change > 0 ? "+" : ""}${inr(change)}`, "Compared till matching date"],
    ["Growth", pct === null ? "New" : `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`, "2027 vs 2026"],
  ].map(([label, value, detail]) => `<div class="ytd-summary-card"><span>${esc(label)}</span>` +
    `<strong class="${label === "CLP change" ? cls : ""}">${value}</strong><small class="muted">${esc(detail)}</small></div>`).join("");
}
function ytdPendingTable(headers, columns, message) {
  return `<tr>${headers.map((header) => `<th>${esc(header)}</th>`).join("")}</tr>` +
    `<tr><td class="left muted" colspan="${columns}">${esc(message)}</td></tr>`;
}
function renderYtdPending() {
  $("ytdSummary").innerHTML = [
    ["2026 CLP YTD", "—", "Baseline loaded"],
    ["2027 CLP YTD", "—", "Waiting for daily uploads"],
    ["CLP change", "—", "Available after first upload"],
    ["Growth", "—", "Available after first upload"],
  ].map(([label, value, detail]) => `<div class="ytd-summary-card"><span>${label}</span>` +
    `<strong>${value}</strong><small class="muted">${detail}</small></div>`).join("");
  $("ytdSalesTable").innerHTML = ytdPendingTable(
    ["Distributor", "2026 YTD CLP", "2027 YTD CLP", "Change", "Change %"], 5,
    "Upload 2027 daily workbooks to populate the CLP comparison.",
  );
  $("ytdTrendTable").innerHTML = ytdPendingTable(
    ["Month", "2026 YTD CLP", "2027 YTD CLP", "Change"], 4,
    "The cumulative trend will appear when 2027 data is available.",
  );
  const activityHeaders = ["Measure", "2026 YTD", "2027 YTD", "Growth / degrowth"];
  const activityRows = ["TLSD", "ECO", "Bill cut"].map((metric) =>
    `<tr><td class="left">${metric}</td><td>—</td><td>—</td><td>—</td></tr>`).join("");
  $("ytdActivityTable").innerHTML = `<tr>${activityHeaders.map((h) => `<th>${h}</th>`).join("")}</tr>` + activityRows;
  $("ytdFocusTable").innerHTML = `<tr>${activityHeaders.map((h) => `<th>${h}</th>`).join("")}</tr>` + activityRows;
  const brandHeaders = ["Brand", "2026 CLP", "2027 CLP", "Change", "Change %"];
  $("ytdGrowthTable").innerHTML = ytdPendingTable(brandHeaders, 5, "Top 20 growing brands will appear after the first 2027 upload.");
  $("ytdDeclineTable").innerHTML = ytdPendingTable(brandHeaders, 5, "Top 20 declining brands will appear after the first 2027 upload.");
  $("ytdDate").innerHTML = `<option value="">Upload 2027 data first</option>`;
  $("ytdDate").disabled = true;
  $("ytdNotice").textContent = "Dashboard ready. Upload 2027 daily workbooks to show CLP, brand, TLSD, ECO and bill-cut comparisons.";
  $("ytdNotice").classList.remove("hidden");
  $("ytdResult").classList.remove("hidden");
}
function monthlySalesTable(previous, current, priorEnd, currentEnd) {
  const priorMonthEnd = priorEnd.slice(0, 7), currentMonthEnd = currentEnd.slice(0, 7);
  const rows = [];
  for (let month = 1; month <= Number(currentEnd.slice(5, 7)); month++) {
    const mm = String(month).padStart(2, "0");
    const currentCut = currentMonthEnd === `2027-${mm}` ? currentEnd : `2027-${mm}-31`;
    const priorCut = priorMonthEnd === `2026-${mm}` ? priorEnd : `2026-${mm}-31`;
    const curMonth = ytdAggregate(current, 2027, currentCut);
    const prevMonth = ytdAggregate(previous, 2026, priorCut);
    const curSales = Object.values(curMonth).reduce((n, d) => n + d.sales, 0);
    const prevSales = Object.values(prevMonth).reduce((n, d) => n + d.sales, 0);
    rows.push([`${monthName(`2027-${mm}`)}`, prevSales, curSales]);
  }
  return `<tr><th>Month</th><th>2026 YTD CLP</th><th>2027 YTD CLP</th><th>Change</th></tr>` +
    rows.map(([month, before, now]) => `<tr><td class="left">${esc(month)}</td><td>${inr(before)}</td><td>${inr(now)}</td>` +
      `<td class="${now >= before ? "ytd-up" : "ytd-down"}">${now > before ? "+" : ""}${inr(now - before)}</td></tr>`).join("");
}
function brandGrowthTable(previous, current, partners, totalLabel, descending) {
  const brands = new Set();
  for (const d of [...Object.values(previous), ...Object.values(current)])
    for (const name of Object.keys(d.brands)) brands.add(name);
  const rows = [...brands].map((brand) => {
    const prev = partners.map((p) => previous[p]?.brands[brand] || 0);
    const now = partners.map((p) => current[p]?.brands[brand] || 0);
    return { brand, prev, now, delta: now.reduce((a, b) => a + b, 0) - prev.reduce((a, b) => a + b, 0) };
  }).filter((r) => descending ? r.delta < 0 : r.delta > 0)
    .sort((a, b) => descending ? a.delta - b.delta : b.delta - a.delta).slice(0, 20);
  const columns = partners.flatMap((p) => [`${p} 2026`, `${p} 2027`, `${p} Δ`]);
  let html = `<tr><th>Brand</th>${columns.map((x) => `<th>${esc(x)}</th>`).join("")}` +
    `<th>All ${partners.length} (${esc(totalLabel)}) 2026</th><th>2027</th><th>Δ</th><th>Δ %</th></tr>`;
  if (!rows.length) return html + `<tr><td colspan="${1 + columns.length + 4}" class="left">No ${descending ? "declining" : "growing"} brands in this period.</td></tr>`;
  for (const r of rows) {
    const before = r.prev.reduce((a, b) => a + b, 0), now = r.now.reduce((a, b) => a + b, 0);
    const cls = r.delta > 0 ? "ytd-up" : "ytd-down";
    const cells = partners.flatMap((_, i) => [inr(r.prev[i]), inr(r.now[i]), `${r.now[i] > r.prev[i] ? "+" : ""}${inr(r.now[i] - r.prev[i])}`]);
    html += `<tr><td class="left">${esc(r.brand)}</td>${cells.map((v, i) => `<td${i % 3 === 2 ? ` class="${cls}"` : ""}>${v}</td>`).join("")}` +
      `<td>${inr(before)}</td><td>${inr(now)}</td><td class="${cls}">${r.delta > 0 ? "+" : ""}${inr(r.delta)}</td>` +
      `<td>${before ? `${(r.delta / Math.abs(before) * 100).toFixed(1)}%` : "New"}</td></tr>`;
  }
  return html;
}
function renderYtdCompare(chosen) {
  const baseline = YTD.baseline, current = YTD.current;
  $("ytdBaselineStatus").textContent = baseline ? `2026 baseline saved locally: ${baseline.min_date} to ${baseline.max_date}.` : "No 2026 baseline selected.";
  const savedDates = Object.keys((current && current.days) || {}).sort();
  $("ytdCurrentStatus").textContent = savedDates.length
    ? `2027 data saved locally: ${savedDates.length} date${savedDates.length === 1 ? "" : "s"}, through ${savedDates[savedDates.length - 1]}.`
    : "No 2027 daily data saved.";
  if (!baseline) {
    $("ytdResult").classList.add("hidden");
    $("ytdNotice").classList.add("hidden");
    return;
  }
  if (!savedDates.length) {
    renderYtdPending();
    return;
  }
  $("ytdDate").disabled = false;
  const dateSel = $("ytdDate"), selected = chosen || (savedDates.includes(dateSel.value) ? dateSel.value : savedDates[savedDates.length - 1]);
  dateSel.innerHTML = savedDates.slice().reverse().map((d) => `<option value="${d}" ${d === selected ? "selected" : ""}>${dayLabel(d)} ${d.slice(0, 4)}</option>`).join("");
  const requestedPriorEnd = `2026-${selected.slice(5)}`;
  const priorEnd = requestedPriorEnd < baseline.max_date ? requestedPriorEnd : baseline.max_date;
  const currentEnd = `2027-${priorEnd.slice(5)}`;
  const previous = ytdAggregate(baseline, 2026, priorEnd);
  const now = ytdAggregate(current, 2027, currentEnd);
  $("ytdSummary").innerHTML = ytdSummaryHtml(previous, now, priorEnd, currentEnd);
  const knownPartners = new Set([
    ...(baseline.partners || []), ...((current && current.partners) || []),
    ...Object.keys(previous), ...Object.keys(now),
  ]);
  const configured = Object.keys(general().codes || {}).filter((partner) => knownPartners.has(partner));
  const partners = [...configured, ...[...knownPartners].filter((partner) => !configured.includes(partner)).sort()];
  const totalLabel = general().total_label || "Total";
  $("ytdSalesTable").innerHTML = metricTableHtml(previous, now, partners, totalLabel, "Sales");
  $("ytdActivityTable").innerHTML = metricTableHtml(previous, now, partners, totalLabel, "TLSD") +
    `<tr class="ytd-subhead"><th colspan="5">ECO</th></tr>` + metricTableHtml(previous, now, partners, totalLabel, "ECO") +
    `<tr class="ytd-subhead"><th colspan="5">Bill cut</th></tr>` + metricTableHtml(previous, now, partners, totalLabel, "BILL");
  $("ytdFocusTable").innerHTML = metricTableHtml(previous, now, partners, totalLabel, "FOCUS_TLSD") +
    `<tr class="ytd-subhead"><th colspan="5">ECO</th></tr>` + metricTableHtml(previous, now, partners, totalLabel, "FOCUS_ECO") +
    `<tr class="ytd-subhead"><th colspan="5">Bill cut</th></tr>` + metricTableHtml(previous, now, partners, totalLabel, "FOCUS_BILL");
  $("ytdTrendTable").innerHTML = monthlySalesTable(baseline, current, priorEnd, currentEnd);
  $("ytdGrowthTable").innerHTML = brandGrowthTable(previous, now, partners, totalLabel, false);
  $("ytdDeclineTable").innerHTML = brandGrowthTable(previous, now, partners, totalLabel, true);
  const partial = requestedPriorEnd > baseline.max_date
    ? `The 2026 baseline ends ${baseline.max_date}; comparison is limited to ${currentEnd}. Upload the missing 2026 data for a complete YTD comparison.`
    : `Comparing 1 Jan through ${currentEnd} against 1 Jan through ${priorEnd}.`;
  $("ytdNotice").textContent = partial;
  $("ytdNotice").classList.remove("hidden");
  $("ytdResult").classList.remove("hidden");
}

function exportRecord() {
  const rec = record();
  const rows = Object.values(rec).sort((a, b) => (a.date < b.date ? -1 : 1));
  const codes = [...new Set(rows.flatMap((r) => r.dists.map((d) => d.code)))];
  const head = ["Date", "Today's sale", "MTD sale", "TLSD", "ECO", "DBB 1", "DBB 2", "Spark PSR count",
    "Target secondary (L)", "Target TLSD", "Target ECO", "Target DBB 1", "Target DBB 2",
    ...codes.flatMap((c) => [`${c} today`, `${c} MTD`, `${c} ECO`, `${c} TLSD`, `${c} DBB 1`, `${c} DBB 2`]), "File"];
  const lines = [head];
  for (const r of rows) {
    const t = r.total, g = r.targets || {}, by = Object.fromEntries(r.dists.map((d) => [d.code, d]));
    lines.push([r.date, t.TODSEC, t.MTD, t.TLSD, t.ECO, t.DBB1, t.DBB2, r.spark, g.sec, g.tlsd, g.eco, g.dbb1, g.dbb2,
      ...codes.flatMap((c) => { const d = by[c] || {}; return [d.TODSEC, d.MTD, d.ECO, d.TLSD, d.DBB1, d.DBB2]; }), r.file]);
  }
  const csv = lines.map((l) => l.map((v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n");
  download(new Blob(["﻿" + csv], { type: "text/csv" }), `Sales record ${localDay()}.csv`);
}

// ---------------------------------------------------------------- settings view
let editing = null; // {month, s}
function renderSettings() {
  const months = new Set([...Object.keys(allSettings()), ...Object.keys(record()).map((d) => d.slice(0, 7))]);
  const thisMonth = S.res ? S.res.month : localDay().slice(0, 7);
  months.add(thisMonth);
  const sel = $("setMonth");
  const cur = editing?.month || thisMonth;
  sel.innerHTML = [...months].sort().reverse().map((m) => `<option value="${m}" ${m === cur ? "selected" : ""}>${monthName(m)}</option>`).join("");
  editing = { month: cur, s: settingsFor(cur) };
  const s = editing.s;
  $("s_greeting").value = s.greeting; $("s_hq").value = s.hq;
  $("t_sec").value = s.targets.sec ?? ""; $("t_tlsd").value = s.targets.tlsd ?? ""; $("t_eco").value = s.targets.eco ?? "";
  $("t_dbb1").value = s.targets.dbb1 ?? ""; $("t_dbb2").value = s.targets.dbb2 ?? "";
  $("l_earn").value = s.layout.earning ?? ""; $("l_pay1").value = s.layout.pay1 ?? ""; $("l_pay2").value = s.layout.pay2 ?? "";
  $("l_billmin").value = s.layout.bill_min ?? "";
  $("l_selective").checked = !!s.layout.selective;
  $("l_ss").checked = s.layout.ss !== false;
  $("settingsSaved").textContent = s._new ? `Not saved yet for ${monthName(cur)}: products carried over from the month before, targets empty.` : "";
  document.querySelectorAll(".card.dbb").forEach((card) => renderDbb(card));
  psrEdit = JSON.parse(JSON.stringify(s.psr_targets || {}));
  renderPsr();
  subEdit = JSON.parse(JSON.stringify(s.subdb || []));
  renderSubEdit();
  fpEdit = JSON.parse(JSON.stringify(s.fp_targets || {}));
  renderFpTargets();
  const g = general();
  const dists = (load(KEY.items, {}).dists) || Object.entries(g.codes).map(([partner, code]) => ({ partner, code }));
  $("s_total").value = g.total_label;
  $("distList").innerHTML = dists.length
    ? dists.map((d) => `<label class="field">${esc(titleCase(d.partner))}<input type="text" class="distCode" data-partner="${esc(d.partner)}" value="${esc(g.codes[d.partner.toUpperCase()] || d.code)}"></label>`).join("")
    : `<div class="muted small">Process a file first to see its distributors here.</div>`;
}
const titleCase = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// DBB product pickers: filters (brand / sub-brand / category / search / ticked only) + tick all shown
function dbbState(card) {
  const key = card.dataset.key;
  if (key === "FP" && !editing.s.dbb.FP) editing.s.dbb.FP = { label: "Focus pack", items: [] };
  const spec = editing.s.dbb[key];
  // built-in product list + whatever the last processed file had (the file wins: it has pieces);
  // Focus pack: the H.F. Traders products instead of the GT-Retail ones
  const byLot = new Map(S.catalog.map((it) => [it.lot, { ...it }]));
  for (const it of (load(KEY.items, {})[key === "FP" ? "ss_items" : "items"]) || []) byLot.set(it.lot, { ...(byLot.get(it.lot) || {}), ...it });
  const items = [...byLot.values()];
  const chosen = new Set(spec.items || []);
  const isOn = (it) => (spec.items ? chosen.has(it.lot) : !!it["auto_" + spec.auto]);
  return { key, spec, items, isOn };
}
const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
function fillSelect(sel, allText, values) {
  const cur = sel.value;
  sel.innerHTML = `<option value="">${allText}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  sel.value = values.includes(cur) ? cur : "";
}

function renderDbb(card) {
  const { key, spec, items } = dbbState(card);
  card.querySelector(".dbbLabel").value = spec.label;
  card.querySelector(".dbbMode").innerHTML = key === "FP"
    ? `Counting the <b>${(spec.items || []).length}</b> ticked products, H.F. Traders sales only. Pieces show what H.F. Traders billed this month.`
    : spec.items
    ? `Counting the <b>${spec.items.length}</b> ticked products. <a href="#" class="toAuto">Use the automatic rule instead</a>`
    : `Automatic: ${esc(AUTO_TEXT[spec.auto] || spec.auto)}. Ticking or unticking below switches to your own list.`;
  const toAuto = card.querySelector(".toAuto");
  if (toAuto) toAuto.onclick = (e) => {
    e.preventDefault();
    const auto = spec.auto || (key === "DBB1" ? "elseve80" : "uv23");
    editing.s.dbb[key] = { label: spec.label, auto };
    renderDbb(card);
  };
  const brand = card.querySelector(".fBrand");
  fillSelect(brand, "All brands", uniq(items.map((i) => i.brand)));
  fillSelect(card.querySelector(".fSub"), "All sub-brands", uniq(items.filter((i) => !brand.value || i.brand === brand.value).map((i) => i.sub)));
  fillSelect(card.querySelector(".fCat"), "All categories", uniq(items.map((i) => i.cat)));
  renderDbbList(card);
}

function dbbShown(card, items, isOn) {
  const q = card.querySelector(".dbbSearch").value.trim().toLowerCase();
  const br = card.querySelector(".fBrand").value, sub = card.querySelector(".fSub").value, cat = card.querySelector(".fCat").value;
  const onlyTicked = card.querySelector(".fTicked").checked;
  return items.filter((it) => (!br || it.brand === br) && (!sub || it.sub === sub) && (!cat || it.cat === cat) &&
    (!onlyTicked || isOn(it)) &&
    (!q || [it.lot, it.item, it.brand, it.sub, it.cat].some((v) => (v || "").toLowerCase().includes(q))))
    .sort((a, b) => (isOn(b) - isOn(a)) || a.lot.localeCompare(b.lot));
}

function setTicked(card, lots) {
  const { key, spec, items } = dbbState(card);
  // keep ticked products that are not in the list (not billed this month), so a click elsewhere never drops them
  const listed = new Set(items.map((it) => it.lot)), keep = (spec.items || []).filter((l) => !listed.has(l));
  editing.s.dbb[key] = { label: card.querySelector(".dbbLabel").value.trim() || spec.label, items: [...new Set([...lots, ...keep])].sort(), auto: spec.auto };
  renderDbb(card);
}

function renderDbbList(card) {
  const { items, isOn } = dbbState(card);
  const list = card.querySelector(".dbbList"), count = card.querySelector(".dbbCount");
  if (!items.length) {
    list.innerHTML = `<div class="empty">No products yet. They show here after a file is processed on the Today page.</div>`;
    count.textContent = "";
    return;
  }
  const shown = dbbShown(card, items, isOn);
  count.textContent = `${items.filter(isOn).length} ticked · showing ${shown.length} of ${items.length}`;
  list.innerHTML = shown.length ? shown.map((it) => `<label class="${isOn(it) ? "on" : ""}"><input type="checkbox" data-lot="${esc(it.lot)}" ${isOn(it) ? "checked" : ""}>` +
    `<span>${esc(it.lot)}${it.item && it.item !== it.lot ? ` <span class="muted">(${esc(it.item)})</span>` : ""}` +
    `<span class="muted"> · ${esc(it.brand)}${it.sub ? " / " + esc(it.sub) : ""}</span></span><span class="pcs">${it.pcs != null ? int(it.pcs) + " pcs" : ""}</span></label>`).join("")
    : `<div class="empty">No product matches these filters.</div>`;
  list.querySelectorAll("input").forEach((box) => box.onchange = () => {
    const current = new Set(items.filter(isOn).map((it) => it.lot));
    box.checked ? current.add(box.dataset.lot) : current.delete(box.dataset.lot);
    setTicked(card, current);
  });
}

function wireDbbCards() {
  document.querySelectorAll(".card.dbb").forEach((card) => {
    card.querySelector(".dbbSearch").oninput = () => renderDbbList(card);
    card.querySelector(".fTicked").onchange = () => renderDbbList(card);
    card.querySelector(".fSub").onchange = () => renderDbbList(card);
    card.querySelector(".fCat").onchange = () => renderDbbList(card);
    card.querySelector(".fBrand").onchange = () => { card.querySelector(".fSub").value = ""; renderDbb(card); };
    card.querySelector(".dbbLabel").oninput = (e) => { if (editing) editing.s.dbb[card.dataset.key].label = e.target.value; };
    card.querySelector(".tickAll").onclick = () => {
      const { items, isOn } = dbbState(card);
      setTicked(card, new Set([...items.filter(isOn), ...dbbShown(card, items, isOn)].map((it) => it.lot)));
    };
    card.querySelector(".untickAll").onclick = () => {
      const { items, isOn } = dbbState(card);
      const drop = new Set(dbbShown(card, items, isOn).map((it) => it.lot));
      setTicked(card, new Set(items.filter(isOn).map((it) => it.lot).filter((l) => !drop.has(l))));
    };
  });
}

const PSR_COLS = [["sec", "Secondary (₹)"], ["dbb1", "DBB 1"], ["dbb2", "DBB 2"], ["tlsd", "TLSD"], ["eco", "ECO"], ["bill", "Bill cut"]];
let psrEdit = {}; // working copy of the month's salesman targets while on Settings (kept while switching salesman)

function distName(code) {
  const d = (load(KEY.items, {}).dists || []).find((x) => x.code === code);
  if (d) return d.name || titleCase(d.partner);
  const g = general(), partner = Object.keys(g.codes).find((k) => g.codes[k] === code);
  return partner ? titleCase(partner) : code;
}

function knownSalesmen() {
  // latest file first, then every salesman this browser has seen, then anyone with a saved target
  const out = [], seen = new Set();
  const add = (dist, name) => {
    const n = String(name || "").trim(), k = `${dist}|${n}`;
    if (n && !seen.has(k.toUpperCase())) { seen.add(k.toUpperCase()); out.push({ dist, name: n, key: k }); }
  };
  for (const r of load(KEY.items, {}).psr || []) add(r.dist, r.name);
  for (const r of general().salesmen || []) add(r.dist, r.name);
  for (const day of Object.values(record()).sort((x, y) => (x.date < y.date ? 1 : -1)))
    for (const r of day.salesmen || []) add(r.dist, r.name);
  for (const k of Object.keys(psrEdit)) { const [d, ...n] = k.split("|"); add(d, n.join("|")); }
  const order = [...new Set(out.map((r) => r.dist))];
  return out.sort((x, y) => order.indexOf(x.dist) - order.indexOf(y.dist));
}

function knownDists() {
  const fromFile = (load(KEY.items, {}).dists || []).map((d) => d.code);
  return [...new Set([...fromFile, ...Object.values(general().codes)])];
}

function addSalesman() {
  const name = $("psrAddName").value.trim(), dist = $("psrAddDist").value;
  if (!name || !dist) return;
  const g = general(), known = [...(g.salesmen || [])];
  if (!known.some((k) => k.dist === dist && k.name.trim().toUpperCase() === name.toUpperCase())) known.push({ dist, name });
  save(KEY.general, { ...g, salesmen: known });
  $("psrAddName").value = "";
  renderPsr();
  const hit = knownSalesmen().find((r) => r.dist === dist && r.name.toUpperCase() === name.toUpperCase());
  if (hit) { $("psrWho").value = hit.key; renderPsr(); }
}

function renderPsr() {
  const all = knownSalesmen(), who = $("psrWho"), what = $("psrWhat");
  const addSel = $("psrAddDist"), addCur = addSel.value;
  addSel.innerHTML = knownDists().map((c) => `<option value="${esc(c)}">${esc(distName(c))}</option>`).join("");
  if (addCur) addSel.value = addCur;
  const cur = who.value;
  who.innerHTML = `<option value="">All salesmen</option>` +
    all.map((r) => `<option value="${esc(r.key)}">${esc(distName(r.dist))} · ${esc(r.name)}</option>`).join("");
  who.value = all.some((r) => r.key === cur) ? cur : "";
  if (!all.length) {
    $("psrTargets").innerHTML = `<tr><td class="left muted psrNone">No salesmen yet. They show here after a file is processed on the Today page.</td></tr>`;
    $("psrSum").textContent = "";
    return;
  }
  const rows = who.value ? all.filter((r) => r.key === who.value) : all;
  const cols = what.value ? PSR_COLS.filter(([c]) => c === what.value) : PSR_COLS;
  let h = `<tr><th>Distributor</th><th style="text-align:left">Salesman</th>${cols.map(([, t]) => `<th>${t}</th>`).join("")}</tr>`;
  const seen = new Set();
  for (const r of rows) {
    const t = psrEdit[r.key] || {};
    h += `<tr><td class="dist">${seen.has(r.dist) ? "" : esc(distName(r.dist))}</td><td class="left">${esc(r.name)}</td>` +
      cols.map(([c]) => `<td><input type="number" min="0" step="1" class="psrIn" data-key="${esc(r.key)}" data-b="${c}" value="${esc(t[c] ?? "")}"></td>`).join("") + `</tr>`;
    seen.add(r.dist);
  }
  if (!who.value) h += `<tr class="sum"><td>Sum of salesmen</td><td></td>${cols.map(([c]) => `<td id="psrSum_${c}"></td>`).join("")}</tr>`;
  $("psrTargets").innerHTML = h;
  document.querySelectorAll(".psrIn").forEach((i) => (i.oninput = () => {
    const k = i.dataset.key, c = i.dataset.b;
    if (i.value === "") { if (psrEdit[k]) { delete psrEdit[k][c]; if (!Object.keys(psrEdit[k]).length) delete psrEdit[k]; } }
    else (psrEdit[k] = psrEdit[k] || {})[c] = i.value;
    psrSums();
  }));
  psrSums();
}

function psrSums() {
  const area = { sec: $("t_sec").value, dbb1: $("t_dbb1").value, dbb2: $("t_dbb2").value, tlsd: $("t_tlsd").value, eco: $("t_eco").value };
  const parts = [];
  for (const [c, label] of PSR_COLS) {
    const sum = Object.values(psrEdit).reduce((acc, x) => acc + (num(x[c]) || 0), 0);
    const txt = c === "sec" ? inr(sum) : int(sum);
    const cell = $(`psrSum_${c}`);
    if (cell) cell.textContent = txt;
    const areaTxt = !num(area[c]) ? "-" : c === "sec" ? inr(num(area[c]) * 1e5) : int(area[c]);  // area secondary is typed in lakh
    parts.push(`${label}: ${txt} of ${areaTxt}`);
  }
  $("psrSum").textContent = "Salesmen add up to: " + parts.join(" · ") + " (area targets above, not linked).";
}

function saveSettingsForm() {
  const s = editing.s;
  s.greeting = $("s_greeting").value.trim();
  s.hq = $("s_hq").value.trim();
  s.targets = { sec: $("t_sec").value, tlsd: $("t_tlsd").value, eco: $("t_eco").value, dbb1: $("t_dbb1").value, dbb2: $("t_dbb2").value };
  s.psr_targets = JSON.parse(JSON.stringify(psrEdit));
  s.subdb = subEdit.map((r) => ({ name: (r.name || "").trim(), ssr: (r.ssr || "").trim(), town: (r.town || "").trim(), tgt: String(r.tgt ?? "").trim() }))
    .filter((r) => r.name);
  s.fp_targets = {};
  for (const [k, v] of Object.entries(fpEdit)) {
    const q = String(v.qty ?? "").trim(), e = String(v.eco ?? "").trim();
    if (q || e) s.fp_targets[k] = { qty: q, eco: e };
  }
  s.layout = { earning: $("l_earn").value.trim(), pay1: $("l_pay1").value.trim(), pay2: $("l_pay2").value.trim(),
    bill_min: $("l_billmin").value.trim(), selective: $("l_selective").checked, ss: $("l_ss").checked };
  document.querySelectorAll(".card.dbb").forEach((card) => {
    const k = card.dataset.key;
    s.dbb[k].label = card.querySelector(".dbbLabel").value.trim() || s.dbb[k].label;
  });
  storeSettings(editing.month, s);
  const g = general(), codes = {};
  document.querySelectorAll(".distCode").forEach((i) => { if (i.value.trim()) codes[i.dataset.partner.toUpperCase()] = i.value.trim(); });
  save(KEY.general, { ...g, codes: Object.keys(codes).length ? codes : g.codes, total_label: $("s_total").value.trim() || "Total" });
  editing.s = settingsFor(editing.month);
  $("settingsSaved").textContent = `Saved for ${monthName(editing.month)}.`;
  if (S.res && S.res.month === editing.month) { run(S.res.report_date); }
}

// ---------------------------------------------------------------- helpers + wiring
let DLP = null;
async function download(blob, name) {
  let dl = null;
  try { DLP = DLP || (window.claude && window.claude.use ? window.claude.use("downloads") : Promise.resolve(null)); dl = await DLP; } catch { dl = null; }
  if (!dl) {
    if (window.claude) { toast("Downloads don't work in this view. Open the page in a browser."); return; }
    // a normal web page (e.g. GitHub Pages): plain browser download
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return;
  }
  try {
    await dl.save({ filename: name, data: blob });
  } catch (e) {
    const c = e && e.code;
    if (c === "declined") return;
    if (c === "rate_limited") toast("A download is already waiting for you to confirm.");
    else if (c === "host_unavailable") toast("This app can't save files. Open the page in a browser or on a computer.");
    else toast("Could not save the file" + (e && e.message ? ": " + e.message : "."));
  }
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
  }
  const old = btn.textContent; btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = old), 1500);
}
function setStatus(text, cls) { $("statusText").textContent = text; $("status").className = "status " + (cls || ""); }
function showError(t) { $("error").textContent = t; $("error").classList.remove("hidden"); }
function hideError() { $("error").classList.add("hidden"); }
function show(view) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
  if (view === "month") renderMonth();
  if (view === "compare") renderYtdCompare();
  if (view === "settings") { editing = null; renderSettings(); }
}

// Starting setup (Srinagar HQ, Dec 2026): used only when nothing is saved yet.
// Targets come from Aamir's PSR sheet; DBB products are the same as the Panchkula tool.
const SEED = {
  month: "2026-12", hq: "SRINAGAR HQ",
  codes: { "MONACO AGENCIES": "MON", "SEHAR AGENCIES": "SEH", "S.M.SADIQ AND CO.": "SMS", "H.F. TRADERS": "HFT" },
  total_label: "AAMIR",
  salesmen: [{ dist: "SEH", name: "Rashid Dar" }, { dist: "SMS", name: "OMAIR" }, { dist: "SMS", name: "FAISAL" },
    { dist: "SMS", name: "umar danish" }, { dist: "SMS", name: "Muzamil Amin" },
    { dist: "MON", name: "Suhail Najar" }, { dist: "MON", name: "Munshi Afnan Ali" }],
  // sec = 50.3 L for the 7 PSRs (his PSR sheet) + 19 L for H.F. Traders (super stockist)
  targets: { sec: "69.3", tlsd: "9100", eco: "1025", dbb1: "400", dbb2: "470" },
  psr_targets: {
    "SEH|Rashid Dar": { sec: "1600000", dbb1: "100", dbb2: "100", tlsd: "2400", eco: "225", bill: "20" },
    "SMS|OMAIR": { sec: "800000", dbb1: "70", dbb2: "100", tlsd: "1600", eco: "170", bill: "20" },
    "SMS|FAISAL": { sec: "800000", dbb1: "70", dbb2: "100", tlsd: "1600", eco: "170", bill: "20" },
    "SMS|umar danish": { sec: "100000", dbb1: "20", dbb2: "30", tlsd: "700", eco: "120" },
    "SMS|Muzamil Amin": { sec: "1250000" },
    "MON|Suhail Najar": { sec: "240000", dbb1: "70", dbb2: "70", tlsd: "1400", eco: "170", bill: "20" },
    "MON|Munshi Afnan Ali": { sec: "240000", dbb1: "70", dbb2: "70", tlsd: "1400", eco: "170", bill: "20" },
  },
  layout: { pay1: "1500", pay2: "1500", bill_min: "9", selective: true, ss: true },
  // Sub-distributors of H.F. Traders (his SUB DB sheet). Adil Enterprises and Ahmad Traders are billed by
  // SUHAIL REYAZ in the file (his sheet named Sahil Shafi but counted them in Suhail's total).
  subdb: [
    {"name": "Friends Trading Agencies", "ssr": "SAHIL SHAFI", "town": "Nascent 1", "tgt": "400000"},
    {"name": "F.A TRADERS", "ssr": "SAHIL SHAFI", "town": "Nascent 1", "tgt": "110000"},
    {"name": "BIGG BAZZAR", "ssr": "SAHIL SHAFI", "town": "Nascent 2", "tgt": "165000"},
    {"name": "WASIL", "ssr": "SAHIL SHAFI", "town": "Nascent 3", "tgt": "200000"},
    {"name": "BURHAAN AGENCIES", "ssr": "SAHIL SHAFI", "town": "Nascent 3", "tgt": "148500"},
    {"name": "FAIR DEAL MULTIVENTURES", "ssr": "SAHIL SHAFI", "town": "Nascent 1", "tgt": "500000"},
    {"name": "K .B. ENTERPRISES", "ssr": "SUHAIL REYAZ", "town": "Nascent 3", "tgt": "165000"},
    {"name": "JEELANI PAHRMACEUTICALS", "ssr": "SUHAIL REYAZ", "town": "Nascent 1", "tgt": "200000"},
    {"name": "KARGIL ENTERPIRSES", "ssr": "SUHAIL REYAZ", "town": "Nascent 3- Ashwamedha", "tgt": "70000"},
    {"name": "SHAMIM AGENCIES", "ssr": "SUHAIL REYAZ", "town": "Nascent 1", "tgt": "500000"},
    {"name": "A R TRADERS", "ssr": "SUHAIL REYAZ", "town": "Nascent 3- Ashwamedha", "tgt": "200000"},
    {"name": "ADIL ENTERPRISES", "ssr": "SUHAIL REYAZ", "town": "Nascent 1", "tgt": "210000"},
    {"name": "AHMAD TRADERS", "ssr": "SUHAIL REYAZ", "town": "Nascent 2", "tgt": "155000"},
    {"name": "BIN TRADERS", "ssr": "AAKIF HUSSAIN", "town": "Nascent 1", "tgt": "200000"},
    {"name": "MIR ENTERPRISES", "ssr": "AAKIF HUSSAIN", "town": "Nascent 2", "tgt": "280000"},
    {"name": "DAR TRADING AGENCY", "ssr": "AAKIF HUSSAIN", "town": "Nascent 1", "tgt": "308000"},
    {"name": "AL HAYAT", "ssr": "AAKIF HUSSAIN", "town": "Nascent 1", "tgt": "450000"},
    {"name": "SOFI ENTERPRISES", "ssr": "AAKIF HUSSAIN", "town": "Nascent 2", "tgt": "300000"},
  ],
};
// browsers set up before H.F. Traders was added: give it its short code
function addSuperStockistCode() {
  const g = general();
  if (Object.keys(g.codes || {}).length && !g.codes["H.F. TRADERS"]) save(KEY.general, { ...g, codes: { ...g.codes, "H.F. TRADERS": "HFT" } });
}
// Dec 2026 set up before the H.F. Traders target was added: 50.3 L -> 69.3 L (only if still 50.3)
function addSuperStockistTarget() {
  const all = allSettings(), s = all["2026-12"];
  if (s && s.targets && String(s.targets.sec).trim() === "50.3") {
    const st = settingsFor("2026-12"); st.targets = { ...st.targets, sec: "69.3" }; storeSettings("2026-12", st);
  }
}
// Focus pack (H.F. Traders): GFW 50 = Garnier face wash 50g packs; targets per SSR from his SUB DB sheet
const SEED_FP = {
  label: "GFW 50",
  items: ["GAR BC FC WSH 50g-R", "GAR MN ACN FIG FC WSH 50g POFF-P", "GAR MN ACN FIG FC WSH 50g-R", "GAR MN BRI POW FC WSH DUO 50g-R",
    "GAR MN BRI POW FC WSH FW 50g POFF-P", "GAR MN OL FC WSH 50g POFF-P", "GAR MN OL FC WSH 50g-R", "GAR SKIN PA Neem FW 50g."],
};
const SEED_FP_TARGETS = { "SAHIL SHAFI": { qty: "72", eco: "3" }, "SUHAIL REYAZ": { qty: "72", eco: "3" }, "AAKIF HUSSAIN": { qty: "72", eco: "3" } };
function addFpSeed() {
  const all = allSettings(), s = all["2026-12"];
  if (s && !(s.dbb && s.dbb.FP)) {
    const st = settingsFor("2026-12");
    st.dbb = { ...st.dbb, FP: JSON.parse(JSON.stringify(SEED_FP)) };
    if (!Object.keys(st.fp_targets || {}).length) st.fp_targets = JSON.parse(JSON.stringify(SEED_FP_TARGETS));
    storeSettings("2026-12", st);
  }
}
// Dec 2026 set up before the sub-distributor list was added
function addSubdbSeed() {
  const all = allSettings(), s = all["2026-12"];
  if (s && !s.subdb) { const st = settingsFor("2026-12"); st.subdb = JSON.parse(JSON.stringify(SEED.subdb)); storeSettings("2026-12", st); }
}
function applySetupLink() {
  if (Object.keys(allSettings()).length || Object.keys(general().codes || {}).length) return;
  try {
    const cfg = SEED;
    const month = cfg.month;
    const s = settingsFor(month);
    for (const k of ["greeting", "hq", "spark"]) if (cfg[k] != null) s[k] = cfg[k];
    if (cfg.targets) s.targets = { ...s.targets, ...cfg.targets };
    if (cfg.dbb) s.dbb = cfg.dbb;
    if (cfg.psr_targets) s.psr_targets = JSON.parse(JSON.stringify(cfg.psr_targets));
    if (cfg.layout) s.layout = { ...s.layout, ...cfg.layout };
    if (cfg.subdb) s.subdb = JSON.parse(JSON.stringify(cfg.subdb));
    storeSettings(month, s);
    if (cfg.codes || cfg.total_label || cfg.salesmen) {
      const g = general(), known = [...(g.salesmen || [])];
      for (const r of cfg.salesmen || []) if (!known.some((k) => k.dist === r.dist && k.name.trim() === r.name.trim())) known.push(r);
      save(KEY.general, { ...g, codes: cfg.codes || g.codes, total_label: cfg.total_label || g.total_label, salesmen: known });
    }
  } catch (e) { console.warn("setup ignored", e); }
}

function wire() {
  document.querySelectorAll(".tab").forEach((b) => b.onclick = () => show(b.dataset.view));
  $("ytdBaselineFile").onchange = (e) => takeYtdBaseline(e.target.files[0]);
  $("ytdDailyFiles").onchange = (e) => takeYtdDaily(e.target.files);
  $("ytdDate").onchange = () => renderYtdCompare($("ytdDate").value);
  const drop = $("drop");
  $("file").onchange = (e) => takeFile(e.target.files[0]);
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => takeFile(e.dataTransfer.files[0]));
  $("reportDate").onchange = (e) => { try { run(e.target.value); } catch (err) { showError(err.message); } };
  $("spark").oninput = () => {
    if (!S.res) return;
    const st = settingsFor(S.res.month); st.spark = $("spark").value; storeSettings(S.res.month, st);
    renderToday(); saveSnapshot();
  };
  $("copyBtn").onclick = (e) => copyText($("message").textContent, e.target);
  $("xlsxBtn").onclick = () => {
    if (!S.outBytes) return;
    const base = S.fileName.replace(/\.xlsx$/i, "");
    download(new Blob([S.outBytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${base} - with Summary.xlsx`);
  };
  $("monthSel").onchange = renderMonth;
  $("exportBtn").onclick = exportRecord;
  $("exportBrands").onclick = exportBrandsCsv;
  $("brandDist").onchange = () => S.res && renderBrands(S.res);
  $("allProducts").onclick = () => { allProducts = !allProducts; toggled.clear(); S.res && renderBrands(S.res); };
  $("backupBtn").onclick = () => download(new Blob([JSON.stringify({ settings: allSettings(), record: record(), made: new Date().toISOString() }, null, 1)],
    { type: "application/json" }), `Sales summary backup ${localDay()}.json`);
  $("restoreFile").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const b = JSON.parse(await f.text());
      save(KEY.settings, { ...allSettings(), ...(b.settings || {}) });
      save(KEY.record, { ...record(), ...(b.record || {}) });
      renderMonth(); toast("Backup restored.");
    } catch { toast("That file is not a backup from this tool."); }
    e.target.value = "";
  };
  $("setMonth").onchange = (e) => renderSettingsKeep(e.target.value);
  wireDbbCards();
  $("saveSettings").onclick = saveSettingsForm;
  $("copyPsr").onclick = () => {
    const all = allSettings(), cur = editing.month;
    const prev = Object.keys(all).filter((m) => m < cur && Object.keys(all[m].psr_targets || {}).length).sort().pop();
    if (!prev) { toast("No earlier month has salesman targets."); return; }
    psrEdit = JSON.parse(JSON.stringify(all[prev].psr_targets));
    renderPsr();
    $("settingsSaved").textContent = `Copied from ${monthName(prev)}. Click Save settings to keep them.`;
  };
  ["t_sec", "t_dbb1", "t_dbb2", "t_tlsd", "t_eco"].forEach((id) => $(id).addEventListener("input", psrSums));
  $("psrWho").onchange = renderPsr;
  $("psrAddBtn").onclick = addSalesman;
  $("psrAddName").onkeydown = (e) => { if (e.key === "Enter") addSalesman(); };
  $("psrWhat").onchange = renderPsr;
  $("subdbEdit").addEventListener("change", renderFpTargets); // a new SSR name shows in the focus pack targets
  $("subAdd").onclick = () => { subEdit.push({ name: "", ssr: subEdit.length ? subEdit[subEdit.length - 1].ssr : "", town: "", tgt: "" }); renderSubEdit(); };
  $("subCopy").onclick = () => {
    const all = allSettings(), cur = editing.month;
    const prev = Object.keys(all).filter((m) => m < cur && (all[m].subdb || []).some((r) => num(r.tgt))).sort().pop();
    if (!prev) { toast("No earlier month has sub-distributor targets."); return; }
    subEdit = JSON.parse(JSON.stringify(all[prev].subdb));
    renderSubEdit();
    $("settingsSaved").textContent = `Copied from ${monthName(prev)}. Click Save settings to keep them.`;
  };
  $("subFromFile").onclick = () => {
    const extra = (S.res && S.res.subdb ? S.res.subdb.groups.flatMap((g) => g.rows) : []).filter((r) => !r.listed);
    if (!S.res) { toast("Drop a file on the Today page first."); return; }
    if (!extra.length) { toast("Every sub-distributor billed in the last file is already in the list."); return; }
    for (const r of extra) subEdit.push({ name: r.name, ssr: r.ssr, town: "", tgt: "" });
    renderSubEdit();
    toast(`Added ${extra.length}. Type their targets, then Save settings.`);
  };
}

// ---------------------------------------------------------------- sub-distributors (H.F. Traders)
let subEdit = []; // working copy of the month's sub-distributor rows while on Settings
const pct0 = (x) => (x == null ? "" : Math.round(x * 100) + "%");
function renderSubdb(res) {
  const t = res.subdb, card = $("subdbCard");
  card.classList.toggle("hidden", !t);
  if (!t) return;
  const f = (x) => (x == null ? "" : Math.round(x).toLocaleString("en-IN"));
  let h = `<tr><th class="left">SUB DB NAME</th><th>SSR NAME</th><th>Town</th><th>${esc(t.month)} TGT</th><th>Ach</th><th>ACH %</th></tr>`;
  let unlisted = 0;
  for (const g of t.groups) {
    for (const r of g.rows) {
      if (!r.listed) unlisted++;
      h += `<tr><td class="nm">${esc(r.name)}${r.listed ? "" : `<span class="new">not in Settings</span>`}</td><td>${esc((r.ssr || "").toUpperCase())}</td>` +
        `<td class="town">${esc(r.town || "")}</td><td>${f(r.tgt)}</td><td>${f(r.ach)}</td><td>${pct0(r.pct)}</td></tr>`;
    }
    h += `<tr class="grp"><td class="nm">TOTAL</td><td>${esc((g.ssr || "").toUpperCase())}</td><td></td><td>${f(g.total.tgt)}</td><td>${f(g.total.ach)}</td><td>${pct0(g.total.pct)}</td></tr>`;
  }
  h += `<tr class="all"><td class="nm">ALL TOTAL</td><td></td><td></td><td>${f(t.total.tgt)}</td><td>${f(t.total.ach)}</td><td>${pct0(t.total.pct)}</td></tr>`;
  $("subdbTable").innerHTML = h;
  $("subdbNote").textContent = unlisted ? `${unlisted} sub-distributor${unlisted > 1 ? "s" : ""} billed this month ${unlisted > 1 ? "are" : "is"} not in Settings yet, so ${unlisted > 1 ? "they have" : "it has"} no target.` : "";
}
function renderSubEdit() {
  let h = `<tr><th class="left">Sub DB name</th><th class="left">SSR name</th><th class="left">Town</th><th>Target (₹)</th><th></th></tr>`;
  subEdit.forEach((r, i) => {
    h += `<tr><td><input type="text" class="subIn" data-i="${i}" data-f="name" value="${esc(r.name || "")}"></td>` +
      `<td><input type="text" class="subIn" data-i="${i}" data-f="ssr" value="${esc(r.ssr || "")}"></td>` +
      `<td><input type="text" class="subIn" data-i="${i}" data-f="town" value="${esc(r.town || "")}"></td>` +
      `<td><input type="number" min="0" step="1" class="subIn tg" data-i="${i}" data-f="tgt" value="${esc(r.tgt ?? "")}"></td>` +
      `<td><button type="button" class="subDel" data-i="${i}" aria-label="Remove ${esc(r.name || "row")}">✕</button></td></tr>`;
  });
  if (!subEdit.length) h += `<tr><td colspan="5" class="left muted">No sub-distributors yet. Add them here, or drop a file and click "Add sub-DBs from the last file".</td></tr>`;
  $("subdbEdit").innerHTML = h;
  document.querySelectorAll(".subIn").forEach((el) => (el.oninput = () => { subEdit[+el.dataset.i][el.dataset.f] = el.value; subSum(); }));
  document.querySelectorAll(".subDel").forEach((b) => (b.onclick = () => { subEdit.splice(+b.dataset.i, 1); renderSubEdit(); }));
  subSum();
}
function subSum() {
  const by = {};
  let all = 0;
  for (const r of subEdit) { const v = num(r.tgt) || 0; all += v; const k = (r.ssr || "—").trim().toUpperCase(); by[k] = (by[k] || 0) + v; }
  $("subSum").textContent = subEdit.length ? "  Targets: " + Object.entries(by).map(([k, v]) => `${k} ₹${v.toLocaleString("en-IN")}`).join(" · ") + ` · all ₹${all.toLocaleString("en-IN")}` : "";
}

// ---------------------------------------------------------------- focus pack (H.F. Traders)
let fpEdit = {}; // working copy of the month's focus pack targets per SSR while on Settings
function renderFp(res) {
  const t = res.fp, card = $("fpCard");
  card.classList.toggle("hidden", !t);
  if (!t) return;
  const f = (x) => (x == null ? "" : Math.round(x).toLocaleString("en-IN"));
  let h = `<tr><th class="band" colspan="5">Focus pack - ${esc(t.label)}</th></tr>` +
    `<tr><th class="left">SSR NAME</th><th>FP VALUE TGT</th><th>FP ACH</th><th>FP ECO TGT</th><th>FP VALUE ACH</th></tr>`;
  for (const r of t.rows) h += `<tr><td class="nm">${esc(r.ssr)}</td><td>${f(r.qty_tgt)}</td><td>${f(r.qty)}</td><td>${f(r.eco_tgt)}</td><td>${f(r.eco)}</td></tr>`;
  $("fpTable").innerHTML = h;
  $("fpNote").textContent = t.products ? "" : "No focus pack products are ticked yet. Pick them in Settings.";
}
function fpSsrs() {
  const out = [], seen = new Set();
  const add = (n) => { const v = String(n || "").trim(); if (v && !seen.has(v.toUpperCase())) { seen.add(v.toUpperCase()); out.push(v); } };
  subEdit.forEach((r) => add(r.ssr));
  Object.keys(fpEdit).forEach(add);
  ((S.res && S.res.fp && S.res.fp.rows) || []).forEach((r) => add(r.ssr));
  return out;
}
function renderFpTargets() {
  const ssrs = fpSsrs();
  let h = `<tr><th class="left">SSR</th><th>FP value target (pcs)</th><th>FP ECO target (sub-DBs)</th></tr>`;
  for (const n of ssrs) {
    const k = Object.keys(fpEdit).find((x) => x.toUpperCase() === n.toUpperCase()) || n, t = fpEdit[k] || {};
    h += `<tr><td class="left">${esc(n)}</td>` +
      `<td><input type="number" min="0" step="1" class="fpIn" data-k="${esc(k)}" data-f="qty" value="${esc(t.qty ?? "")}"></td>` +
      `<td><input type="number" min="0" step="1" class="fpIn" data-k="${esc(k)}" data-f="eco" value="${esc(t.eco ?? "")}"></td></tr>`;
  }
  if (!ssrs.length) h += `<tr><td colspan="3" class="left muted">SSRs show here once they are in the sub-distributor list.</td></tr>`;
  $("fpTargets").innerHTML = h;
  document.querySelectorAll(".fpIn").forEach((el) => (el.oninput = () => { (fpEdit[el.dataset.k] = fpEdit[el.dataset.k] || {})[el.dataset.f] = el.value; }));
}
function renderSettingsKeep(m) { editing = { month: m }; renderSettings(); }

applySetupLink();
addSuperStockistCode();
addSuperStockistTarget();
addSubdbSeed();
addFpSeed();
wire();
fetch("products.json").then((r) => r.json()).then((j) => {
  S.catalog = j.items || [];
  if (editing && !$("view-settings").classList.contains("hidden")) document.querySelectorAll(".card.dbb").forEach(renderDbb);
}).catch(() => {});
$("hqLabel").textContent = settingsFor(localDay().slice(0, 7)).hq;
S.ready = initPy().catch((e) => { console.error(e); setStatus("Could not start Python. Check the internet and reload.", "err"); throw e; });
S.ready.then(loadBundledYtdBaseline).catch(() => {});
initDb();
