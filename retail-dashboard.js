"use strict";

const distributorLabels = {
  "S.M. SADIQ AND CO.": "S.M. Sadiq & Co.",
  "SEHAR AGENCIES": "Sehar Agencies",
  "MONACO AGENCIES": "Monaco Agencies",
};
const pageSize = 25;
let records = [];
let selectedDistributor = "ALL";
let page = 1;
let pythonReady;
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
  if ([dbIndex, retailerIndex, targetIndex, achievedIndex].some((index) => index < 0)) {
    throw new Error("Required columns not found. Include DB Name, Retailer Name, Target, and ACH.");
  }
  const parsed = lines.slice(1).map((line, index) => {
    const cells = parseCsvLine(line);
    const db = cells[dbIndex] || "";
    const retailer = cells[retailerIndex] || "";
    const target = Number(String(cells[targetIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    const achieved = Number(String(cells[achievedIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    const pending = pendingIndex < 0
      ? Math.max(target - achieved, 0)
      : Number(String(cells[pendingIndex] || "0").replace(/,/g, "").replace(/[^\d.-]/g, ""));
    if (!retailer || !Number.isFinite(target) || !Number.isFinite(achieved)) return null;
    return {
      id: index,
      db,
      retailer,
      target,
      achieved,
      pending,
      percent: target > 0 ? achieved / target * 100 : 0,
      distributor: distributorForDb(db),
    };
  }).filter(Boolean);
  if (!parsed.length) throw new Error("No valid retailer rows found in this CSV.");
  return parsed;
}

function selectedRows() {
  return records.filter((row) => selectedDistributor === "ALL" || row.distributor === selectedDistributor);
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
  const retailers = new Set(rows.map((row) => row.retailer.toLowerCase().trim())).size;
  $("retailerTotal").textContent = amount(retailers);
  $("targetTotal").textContent = amount(target);
  $("achievedTotal").textContent = amount(achieved);
  $("achievementPercent").textContent = `${target ? (achieved / target * 100).toFixed(1) : "0.0"}%`;
}

function renderChart() {
  const distributors = ["S.M. SADIQ AND CO.", "SEHAR AGENCIES", "MONACO AGENCIES"];
  const rows = selectedDistributor === "ALL" ? records : records.filter((row) => row.distributor === selectedDistributor);
  const groups = distributors.filter((name) => selectedDistributor === "ALL" || name === selectedDistributor)
    .map((name) => ({
      name,
      target: rows.filter((row) => row.distributor === name).reduce((sum, row) => sum + row.target, 0),
      achieved: rows.filter((row) => row.distributor === name).reduce((sum, row) => sum + row.achieved, 0),
    }));
  const max = Math.max(1, ...groups.flatMap((group) => [group.target, group.achieved]));
  $("chart").innerHTML = groups.length && rows.length
    ? groups.map((group) => `<div class="chart-group" title="${distributorLabels[group.name]} · target ${amount(group.target)} · achieved ${amount(group.achieved)}">
        <div class="chart-bar target" style="height:${Math.max(2, group.target / max * 100)}%"></div>
        <div class="chart-bar achieved" style="height:${Math.max(2, group.achieved / max * 100)}%"></div>
        <span class="chart-label">${distributorLabels[group.name]}</span>
      </div>`).join("")
    : '<p class="empty-chart">Upload your retailer report to see distributor performance.</p>';
}

function renderTable() {
  const query = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  const rows = selectedRows().filter((row) => !query || `${row.db} ${row.retailer}`.toLowerCase().includes(query));
  rows.sort((a, b) => {
    if (sort === "ach-desc") return b.achieved - a.achieved;
    if (sort === "pct-asc") return a.percent - b.percent;
    if (sort === "name-asc") return a.retailer.localeCompare(b.retailer);
    return b.target - a.target;
  });
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  page = Math.min(page, pages);
  const start = (page - 1) * pageSize;
  const visible = rows.slice(start, start + pageSize);
  $("retailerRows").innerHTML = visible.length ? visible.map((row) => {
    const status = row.percent >= 100 ? "good" : row.percent >= 50 ? "mid" : "low";
    return `<tr><td>${escapeHtml(row.db)}</td><td class="retailer" title="${escapeHtml(row.retailer)}">${escapeHtml(row.retailer)}</td>
      <td class="num">${amount(row.target)}</td><td class="num">${amount(row.achieved)}</td>
      <td class="num percent ${status}">${row.percent.toFixed(0)}%</td><td class="num">${row.pending ? amount(row.pending) : "—"}</td></tr>`;
  }).join("") : `<tr><td class="empty-row" colspan="6">${records.length ? "No retailers match this filter." : "Upload the Excel or CSV report to show retailer details."}</td></tr>`;
  $("rowCount").textContent = rows.length ? `Showing ${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length} rows` : "No matching retailers";
  $("pageLabel").textContent = `Page ${page} of ${pages}`;
  $("previous").disabled = page <= 1;
  $("next").disabled = page >= pages;
  $("tableTitle").textContent = selectedDistributor === "ALL" ? "All retailers" : distributorLabels[selectedDistributor];
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function render() {
  const rows = selectedRows();
  renderTabs();
  renderMetrics(rows);
  renderChart();
  renderTable();
}

document.querySelectorAll(".distributor-tab").forEach((tab) => tab.addEventListener("click", () => {
  selectedDistributor = tab.dataset.distributor;
  page = 1;
  render();
}));
$("search").addEventListener("input", () => { page = 1; renderTable(); });
$("sort").addEventListener("change", () => { page = 1; renderTable(); });
$("previous").addEventListener("click", () => { page--; renderTable(); });
$("next").addEventListener("click", () => { page++; renderTable(); });
$("reportFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    records = /\.xlsx$/i.test(file.name)
      ? await parseExcelReport(file)
      : parseReport(await file.text());
    selectedDistributor = "ALL";
    page = 1;
    $("error").hidden = true;
    $("uploadNote").hidden = true;
    $("exportButton").disabled = false;
    render();
  } catch (error) {
    $("error").textContent = error.message;
    $("error").hidden = false;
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
    $("uploadNote").querySelector("span").textContent = "Loading the local Excel reader for your workbook…";
    pythonReady = initializePython();
  }
  const py = await pythonReady;
  const bytes = new Uint8Array(await file.arrayBuffer());
  py.FS.writeFile("/home/pyodide/retail-report.xlsx", bytes);
  py.runPython("import sys, json\nsys.path.insert(0, '/home/pyodide/lib')\nsys.path.insert(0, '/home/pyodide')\nimport retail_xlsx");
  return JSON.parse(py.runPython("retail_xlsx.read_retail_report('/home/pyodide/retail-report.xlsx')"))
    .map((row, id) => ({
      ...row,
      id,
      percent: row.target > 0 ? row.achieved / row.target * 100 : 0,
      distributor: distributorForDb(row.db),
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

render();
