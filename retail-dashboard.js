"use strict";

const distributorLabels = {
  "S.M. SADIQ AND CO.": "S.M. Sadiq & Co.",
  "SEHAR AGENCIES": "Sehar Agencies",
  "MONACO AGENCIES": "Monaco Agencies",
};
let records = [];
let baseRecords = [];
let selectedDistributor = "ALL";
let pythonReady;
let savedRosterReady;
const achievementStorageKey = "srinagar-retail-achievements.v1";
const $ = (id) => document.getElementById(id);
const amount = (value) => Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const normalized = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function parseCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && line[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function distributorForDb(db) {
  const key = String(db || "").toUpperCase().replace(/\s+/g, " ").trim();
  if (key.includes("1003308") || key.includes("S.M.SADIQ") || key.includes("S.M. SADIQ")) return "S.M. SADIQ AND CO.";
  if (key.includes("1000117") || key.includes("SEHAR")) return "SEHAR AGENCIES";
  if (key.includes("1005776") || key.includes("MONACO")) return "MONACO AGENCIES";
  return "";
}

function parseReport(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("The CSV is empty or has no data rows.");
  const headers = parseCsvLine(lines[0]).map(normalized);
  const indexOf = (names) => headers.findIndex((header) => names.some((name) => header.includes(name)));
  const dbIndex = indexOf(["dbname"]);
  const retailerIndex = indexOf(["retailername", "retailer"]);
  const targetIndex = indexOf(["asmdec", "target"]);
  const achievedIndex = indexOf(["ach"]);
  const pendingIndex = headers.findIndex((header) => header === "pending" || header === "pendingamount");
  if ([dbIndex, retailerIndex, achievedIndex].some((index) => index < 0)) {
    throw new Error("Required columns not found. Include DB Name, Retailer Name, and ACH.");
  }
  const parsed = lines.slice(1).map((line, index) => {
    const cells = parseCsvLine(line);
    const db = cells[dbIndex] || "";
    const retailer = cells[retailerIndex] || "";
    const target = targetIndex < 0 ? null : Number(String(cells[targetIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    const achieved = Number(String(cells[achievedIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    const pending = pendingIndex < 0 || !cells[pendingIndex]
      ? (target == null ? null : Math.max(target - achieved, 0))
      : Number(String(cells[pendingIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    if (!retailer || (target != null && !Number.isFinite(target)) || !Number.isFinite(achieved)) return null;
    return {
      id: index,
      db,
      retailer,
      target,
      achieved,
      pending,
      percent: target > 0 ? achieved / target * 100 : null,
      distributor: distributorForDb(db),
    };
  }).filter(Boolean);
  if (!parsed.length) throw new Error("No valid retailer rows found in this CSV.");
  return parsed;
}

function selectedRows() {
  return records.filter((row) => selectedDistributor === "ALL" || row.distributor === selectedDistributor);
}

function accountKey(row) {
  const distributor = distributorForDb(row.db) || normalized(row.db);
  return `${distributor}|${normalized(row.retailer)}`;
}

function withAchievement(base, update) {
  const achieved = update ? update.achieved : base.achieved;
  return {
    ...base,
    achieved,
    percent: base.target > 0 ? achieved / base.target * 100 : 0,
    pending: update && update.pending != null
      ? update.pending
      : update
        ? Math.max(base.target - achieved, 0)
        : base.pending,
  };
}

function storedAchievementUpdates() {
  try {
    return JSON.parse(localStorage.getItem(achievementStorageKey) || "null");
  } catch {
    return null;
  }
}

function updateAchievements(reportRows, fileName) {
  const report = new Map(reportRows.map((row) => [accountKey(row), row]));
  const matched = baseRecords.filter((row) => report.has(accountKey(row))).length;
  if (!matched) {
    throw new Error("No retailer names in this report match the saved Srinagar retailer list.");
  }
  records = baseRecords.map((base) => withAchievement(
    base,
    report.get(accountKey(base)) || { achieved: 0, pending: null }
  ));
  const values = Object.fromEntries(records.map((row) => [accountKey(row), { achieved: row.achieved, pending: row.pending }]));
  try {
    localStorage.setItem(achievementStorageKey, JSON.stringify({ fileName, values }));
    $("sourceMessage").textContent = `Retailer list and targets are unchanged. Achievement refreshed from ${fileName} and saved in this browser.`;
  } catch {
    $("sourceMessage").textContent = `Achievement refreshed from ${fileName}, but this browser could not save the update; re-upload it after reopening.`;
  }
}

function renderTabs() {
  $("countAll").textContent = records.length;
  $("countSms").textContent = records.filter((row) => row.distributor === "S.M. SADIQ AND CO.").length;
  $("countSehar").textContent = records.filter((row) => row.distributor === "SEHAR AGENCIES").length;
  $("countMonaco").textContent = records.filter((row) => row.distributor === "MONACO AGENCIES").length;
  document.querySelectorAll(".distributor-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.distributor === selectedDistributor);
  });
}

function renderMetrics(rows) {
  const target = rows.reduce((sum, row) => sum + row.target, 0);
  const achieved = rows.reduce((sum, row) => sum + row.achieved, 0);
  const accountKey = (row) => `${row.db.toLowerCase().trim()}|${row.retailer.toLowerCase().trim()}`;
  const retailers = new Set(rows.map(accountKey));
  const achievedRetailers = new Set(rows.filter((row) => row.percent >= 100).map(accountKey));
  $("retailerTotal").textContent = amount(retailers.size);
  $("targetTotal").textContent = amount(target);
  $("achievedTotal").textContent = amount(achieved);
  $("achievedRetailers").textContent = `${amount(achievedRetailers.size)} / ${amount(retailers.size)}`;
  $("retailerAchievementPercent").textContent = `${retailers.size ? (achievedRetailers.size / retailers.size * 100).toFixed(2) : "0.00"}%`;
}

function renderTable() {
  const query = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  const rows = selectedRows().filter((row) => !query || `${row.db} ${row.retailer}`.toLowerCase().includes(query));
  const distributorOrder = ["S.M. SADIQ AND CO.", "SEHAR AGENCIES", "MONACO AGENCIES"];
  rows.sort((a, b) => {
    if (selectedDistributor === "ALL") {
      const distributorDifference = distributorOrder.indexOf(a.distributor) - distributorOrder.indexOf(b.distributor);
      if (distributorDifference !== 0) return distributorDifference;
    }
    if (sort === "ach-desc") return b.achieved - a.achieved;
    if (sort === "pct-asc") return a.percent - b.percent;
    if (sort === "name-asc") return a.retailer.localeCompare(b.retailer);
    return b.target - a.target;
  });
  let previousDistributor = null;
  $("retailerRows").innerHTML = rows.length ? rows.map((row) => {
    let heading = "";
    if (selectedDistributor === "ALL" && row.distributor !== previousDistributor) {
      previousDistributor = row.distributor;
      const title = distributorLabels[row.distributor] || row.distributor || "Other retailers";
      heading = `<tr class="distributor-heading"><td colspan="6">${escapeHtml(title)}</td></tr>`;
    }
    const status = row.percent >= 100 ? "good" : row.percent >= 50 ? "mid" : "low";
    return `${heading}<tr><td>${escapeHtml(row.db)}</td><td class="retailer" title="${escapeHtml(row.retailer)}">${escapeHtml(row.retailer)}</td>
      <td class="num">${amount(row.target)}</td><td class="num">${amount(row.achieved)}</td>
      <td class="num percent ${status}">${row.percent.toFixed(0)}%</td><td class="num">${row.pending ? amount(row.pending) : "—"}</td></tr>`;
  }).join("") : `<tr><td class="empty-row" colspan="6">${records.length ? "No retailers match this filter." : "Upload the Excel or CSV report to show retailer details."}</td></tr>`;
  $("rowCount").textContent = `${rows.length} retailer${rows.length === 1 ? "" : "s"} shown`;
  $("tableTitle").textContent = selectedDistributor === "ALL" ? "All retailers" : distributorLabels[selectedDistributor];
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function render() {
  const rows = selectedRows();
  renderTabs();
  renderMetrics(rows);
  renderTable();
}

document.querySelectorAll(".distributor-tab").forEach((tab) => tab.addEventListener("click", () => {
  selectedDistributor = tab.dataset.distributor;
  render();
}));
$("search").addEventListener("input", renderTable);
$("sort").addEventListener("change", renderTable);
$("reportFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const reportRows = /\.xlsx$/i.test(file.name)
      ? await parseExcelReport(file)
      : parseReport(await file.text());
    if (!await savedRosterReady) throw new Error("The saved retailer list is not available yet. Refresh the page and try again.");
    updateAchievements(reportRows, file.name);
    selectedDistributor = "ALL";
    $("error").hidden = true;
    $("exportButton").disabled = false;
    render();
  } catch (error) {
    $("error").textContent = error.message;
    $("error").hidden = false;
  } finally {
    event.target.value = "";
  }
});
$("exportButton").addEventListener("click", () => {
  const csv = [["DB Name", "Retailer Name", "Target", "ACH", "Ach%", "PENDING"],
    ...selectedRows().map((row) => [row.db, row.retailer, row.target, row.achieved, `${row.percent.toFixed(1)}%`, row.pending])];
  const encode = (cell) => `"${String(cell).replace(/"/g, '""')}"`;
  const blob = new Blob([csv.map((line) => line.map(encode).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "srinagar-retail-target-achievement.csv";
  link.click();
  URL.revokeObjectURL(url);
});

async function parseExcelReport(file) {
  if (!pythonReady) {
    $("sourceMessage").textContent = "Loading the local Excel reader…";
    pythonReady = initializePython().catch((error) => {
      pythonReady = null;
      throw error;
    });
  }
  const py = await pythonReady;
  const bytes = new Uint8Array(await file.arrayBuffer());
  py.FS.writeFile("/home/pyodide/retail-report.xlsx", bytes);
  py.runPython("import sys, json\nsys.path.insert(0, '/home/pyodide/lib')\nsys.path.insert(0, '/home/pyodide')\nimport retail_xlsx");
  return JSON.parse(py.runPython("retail_xlsx.read_retail_report('/home/pyodide/retail-report.xlsx', False)"))
    .map((row, id) => ({
      ...row,
      id,
      percent: row.target > 0 ? row.achieved / row.target * 100 : null,
      distributor: distributorForDb(row.db)
    }));
}

async function initializePython() {
  const b64Response = await fetch("pyodide/python_stdlib.b64.txt");
  if (!b64Response.ok) throw new Error("Could not load the bundled Python standard library.");
  const binary = Uint8Array.from(atob((await b64Response.text()).trim()), (char) => char.charCodeAt(0));
  const stdLibURL = URL.createObjectURL(new Blob([binary], { type: "application/zip" }));
  const py = await loadPyodide({ indexURL: new URL("pyodide/", location.href).href, stdLibURL });
  const libraryResponse = await fetch("lib/openpyxl.json");
  if (!libraryResponse.ok) throw new Error("Could not load the bundled Excel reader.");
  const library = await libraryResponse.json();
  for (const [path, content] of Object.entries(library)) {
    const fullPath = `/home/pyodide/lib/${path}`;
    py.FS.mkdirTree(fullPath.slice(0, fullPath.lastIndexOf("/")));
    py.FS.writeFile(fullPath, content);
  }
  const parserResponse = await fetch("py/retail_xlsx.py.txt");
  if (!parserResponse.ok) throw new Error("Could not load the Excel report parser.");
  py.FS.writeFile("/home/pyodide/retail_xlsx.py", await parserResponse.text());
  return py;
}

async function loadSavedRetailers() {
  try {
    const response = await fetch("program-retail.json");
    if (!response.ok) throw new Error("Could not load the saved program retailer file.");
    baseRecords = (await response.json()).map((row, id) => ({
      ...row,
      id,
      distributor: distributorForDb(row.db),
    }));
    if (!baseRecords.length) throw new Error("The saved program retailer file contains no retailer rows.");
    const saved = storedAchievementUpdates();
    records = baseRecords.map((row) => withAchievement(row, saved?.values?.[accountKey(row)]));
    $("sourceMessage").textContent = saved
      ? `${records.length} saved retailer accounts loaded. Achievement values restored from ${saved.fileName || "your last report"} in this browser.`
      : `${records.length} saved retailer accounts loaded. Upload a report to refresh achievement; retailer names and targets stay fixed.`;
    $("exportButton").disabled = false;
    render();
    return true;
  } catch (error) {
    $("sourceMessage").textContent = "The saved retailer list could not be loaded.";
    $("error").textContent = error.message;
    $("error").hidden = false;
    return false;
  }
}

savedRosterReady = loadSavedRetailers();
