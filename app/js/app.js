import { checkConfig } from "./config-check.js";
import {
  approveBundle,
  bandCopy,
  bandStatus,
  boardStudents,
  buildReview,
  channelLabel,
  clampBand,
  clampThreshold,
  reconcileOutbox,
  renderTemplate,
  setOutboxStatus,
  undoBundle
} from "./gradebook.js";
import {
  SAMPLE_OCR,
  SAMPLE_QUIZ_CSV,
  SAMPLE_QUIZ_JSON,
  SAMPLE_QUIZ_PASTE,
  autoMatch,
  cellFlag,
  detectedFields,
  duplicateTargets,
  parseCSV,
  parsePastedText,
  recordsFromJSON,
  recordsFromTable,
  targetColumn
} from "./parse.js";
import { SAMPLE_SCHOOLOGY_CSV, exportFilename, recordsFromSchoology, schoologyExportCsv } from "./schoology.js";
import { createSupabaseStore, createTrialStore } from "./store.js";
import { clone, esc, friendlyDbError, nowIso, uid } from "./util.js";

const ENTERED = "teacherApp.trial.entered";
const TEMPLATES = "teacherApp.templates.v1";
const STEPS = [
  ["input", "Input"],
  ["map", "Map"],
  ["review", "Review & Approve"],
  ["sheet", "Sheet"],
  ["checkin", "Class Check-In"],
  ["outbox", "Outbox"]
];

const ui = {
  config: checkConfig(),
  mode: null,
  session: null,
  client: null,
  store: null,
  route: "gate",
  classes: [],
  bundle: null,
  step: "input",
  working: blankWorking(),
  drafts: { template: null },
  error: "",
  authNote: "",
  magicSent: false,
  busy: false,
  deleteArmed: false,
  detailId: null,
  editingId: null,
  previewStudentId: null
};

function blankWorking() {
  return {
    tab: "paste",
    pasteText: "",
    records: [],
    sourceLabel: "",
    mapping: {},
    origin: {},
    pending: null,
    reviewColumns: [],
    thumb: "",
    captureNote: "",
    fileNote: ""
  };
}

let chain = Promise.resolve();
function enqueue(task) {
  const run = chain.then(task);
  chain = run.catch(() => {});
  return run;
}

function toast(message) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3400);
}

function render() {
  const active = document.activeElement;
  const id = active && active.id;
  const start = active && typeof active.selectionStart === "number" ? active.selectionStart : null;
  const end = active && typeof active.selectionEnd === "number" ? active.selectionEnd : null;
  document.getElementById("app").innerHTML = view();
  if (!id) return;
  const el = document.getElementById(id);
  if (!el || el.disabled) return;
  el.focus();
  if (start != null && el.setSelectionRange) {
    try { el.setSelectionRange(start, end); } catch (err) { /* number inputs */ }
  }
}

function saveMutation(mutator, options) {
  const quiet = options && options.quiet;
  if (!quiet) {
    ui.busy = true;
    render();
  }
  return enqueue(async () => {
    try {
      const next = mutator(clone(ui.bundle));
      await ui.store.commit(ui.bundle, next);
      ui.bundle = next;
      ui.error = "";
    } catch (err) {
      ui.error = /Mark at least|nothing to undo|no longer/i.test(err.message || "") ? err.message : friendlyDbError(err);
      throw err;
    } finally {
      if (!quiet) ui.busy = false;
      if (!quiet || ui.error) render();
    }
  });
}

function parseHash(hash) {
  const clean = String(hash || "").replace(/^#/, "");
  if (/access_token|error_description|refresh_token/.test(clean)) return { name: "auth" };
  const parts = clean.split("/").filter(Boolean);
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "classes") return { name: "classes" };
  if (parts[0] === "c" && parts[1]) {
    const step = STEPS.some((item) => item[0] === parts[2]) ? parts[2] : "input";
    return { name: "workspace", classId: decodeURIComponent(parts[1]), step };
  }
  return { name: "home" };
}

function go(hash) {
  const next = hash.startsWith("#") ? hash : "#" + hash;
  if (location.hash === next) return applyRoute();
  location.hash = next;
  return Promise.resolve();
}

let applying = false;
async function applyRoute() {
  if (applying) return;
  applying = true;
  try {
    const route = parseHash(location.hash);
    if (!ui.mode) {
      ui.route = "gate";
      render();
      return;
    }
    if (route.name === "settings") {
      ui.route = "settings";
      ui.deleteArmed = false;
      render();
      return;
    }
    if (route.name === "workspace") {
      if (!ui.bundle || ui.bundle.class.id !== route.classId) {
        ui.bundle = await ui.store.loadClass(route.classId);
        ui.working = blankWorking();
        ui.drafts.template = null;
        ui.detailId = null;
        ui.editingId = null;
        if (ui.bundle) {
          const reconciled = reconcileOutbox(ui.bundle, nowIso());
          const changed = JSON.stringify(reconciled.settings) !== JSON.stringify(ui.bundle.settings)
            || reconciled.outbox.length !== ui.bundle.outbox.length;
          if (changed) {
            await ui.store.commit(ui.bundle, reconciled);
            ui.bundle = reconciled;
          }
        }
      }
      if (!ui.bundle) {
        applying = false;
        go("#/classes");
        return;
      }
      ui.step = route.step;
      ui.route = "workspace";
      if (ui.step === "map") ensureMapping();
      if (ui.step === "review") ensureReview();
      render();
      return;
    }
    ui.route = "classes";
    ui.bundle = null;
    ui.classes = await ui.store.listClasses();
    render();
  } catch (err) {
    ui.error = friendlyDbError(err);
    ui.route = ui.mode ? "classes" : "gate";
    render();
  } finally {
    applying = false;
  }
}

function ensureMapping() {
  if (!ui.working.records.length || Object.keys(ui.working.mapping).length) return;
  const matched = autoMatch(detectedFields(ui.working.records), ui.bundle.sheet.columns);
  ui.working.mapping = matched.mapping;
  ui.working.origin = matched.origin;
}

function ensureReview() {
  if (!ui.working.records.length || ui.working.pending) return;
  ensureMapping();
  const built = buildReview(ui.working.records, ui.working.mapping, ui.bundle.sheet.columns, nowIso());
  ui.working.pending = built.pending;
  ui.working.reviewColumns = built.columns;
}

function reviewInfo() {
  const fields = detectedFields(ui.working.records);
  return {
    fields,
    dupes: duplicateTargets(fields, ui.working.mapping),
    mapped: fields.filter((field) => targetColumn(field, ui.working.mapping)).length
  };
}

function canVisit(step) {
  if ((step === "map" || step === "review") && !ui.working.records.length) return false;
  if (step === "review") {
    const info = reviewInfo();
    if (!info.mapped || info.dupes.length) return false;
  }
  return true;
}

function templates() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TEMPLATES) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}
function saveTemplates(list) {
  localStorage.setItem(TEMPLATES, JSON.stringify(list.slice(0, 30)));
}

function redirectUrl() {
  return new URL("./", window.location.href).href;
}

async function boot() {
  try {
    const params = new URLSearchParams(location.search);
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const urlError = params.get("error_description") || hashParams.get("error_description");
    if (urlError) ui.authNote = urlError;
    if (ui.config.ok) {
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm");
      ui.client = createClient(ui.config.url, ui.config.key, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          flowType: "pkce"
        }
      });
      const { data, error } = await ui.client.auth.getSession();
      if (error) ui.authNote = error.message;
      if (data.session) adoptSession(data.session);
      if (data.session && /code=/.test(location.search)) {
        history.replaceState({}, "", location.pathname + location.hash);
      }
      ui.client.auth.onAuthStateChange((_event, session) => {
        if (session && session.user) {
          const same = ui.session && ui.session.user && ui.session.user.id === session.user.id;
          adoptSession(session);
          if (!same) go("#/classes");
        } else if (ui.mode === "cloud") {
          ui.mode = null;
          ui.store = null;
          ui.session = null;
          go("#/");
        }
      });
    } else if (ui.config.reason === "service_role") {
      ui.authNote = "The key in config.js is a secret key. Remove it and paste the anon public key or the sb_publishable_ key instead. A secret key must never live in this website.";
    } else if (localStorage.getItem(ENTERED) === "1") {
      ui.mode = "trial";
      ui.store = createTrialStore();
    }
  } catch (err) {
    ui.error = friendlyDbError(err);
  }
  if (!location.hash) location.hash = ui.mode ? "#/classes" : "#/";
  await applyRoute();
}

function adoptSession(session) {
  ui.session = session;
  ui.mode = "cloud";
  ui.store = createSupabaseStore(ui.client, session.user.id);
}

function view() {
  if (ui.route === "gate" || !ui.mode) return gateView();
  return shell(ui.route === "settings" ? settingsView() : ui.route === "classes" ? classesView() : workspaceView());
}

function shell(inner) {
  const cloud = ui.mode === "cloud";
  const who = cloud && ui.session && ui.session.user ? ui.session.user.email || "Signed in" : "";
  return `<div class="wrap">
    <header class="top">
      <div class="brand">
        <div class="logo" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h11v4H4zM4 11h7M4 15h7M4 19h7"/><path d="M14 16l2.5 2.5L21 14"/></svg>
        </div>
        <div>
          <h1>Teacher app</h1>
          <p>${cloud ? esc(who) : "Local trial on this device"}</p>
        </div>
      </div>
      <div class="head-actions">
        <span class="badge ${cloud ? "cloud" : "warn"}">${cloud ? "Only you can see this" : "Not saved to an account"}</span>
        ${ui.route === "workspace" ? '<button class="btn sm" type="button" data-action="classes">All classes</button>' : ""}
        <button class="btn sm" type="button" id="btnSettings" data-action="settings">Settings</button>
        <button class="btn sm ghost" type="button" data-action="sign-out">${cloud ? "Sign out" : "Exit trial"}</button>
      </div>
    </header>
    ${cloud ? "" : '<div class="banner"><strong>Setup needed.</strong> This trial stays in this browser. <a href="./setup.html">Connect Supabase</a> when you want sign-in and saving across devices.</div>'}
    ${ui.error ? `<div class="msg err">${esc(ui.error)}</div>` : ""}
    ${inner}
    <p class="foot">Pilot · <a href="./privacy.html">Privacy</a> · <a href="./setup.html">Setup</a> · <a href="../approve-and-append/">Clickable demo</a></p>
  </div>`;
}

function gateView() {
  if (ui.config.reason === "service_role") {
    return `<div class="wrap"><section class="card" id="setupNote"><h2>Wrong key in config.js</h2><p class="msg err">${esc(ui.authNote)}</p><p><a href="./setup.html">Setup steps</a></p><button class="btn primary" type="button" id="btnTrial" data-action="trial">Try it in this browser</button></section></div>`;
  }
  if (!ui.config.ok) {
    return `<div class="wrap">
      <header class="top"><div class="brand"><div class="logo" aria-hidden="true">✓</div><div><h1>Teacher app</h1><p>Approve every row before it lands on the sheet.</p></div></div></header>
      <section class="card" id="setupNote">
        <h2>Setup needed</h2>
        <p class="sub">Sign-in is not connected yet, so nothing is saved to an account. You can still try the whole app on this device. Classes, scores, and messages stay in this browser until you clear its data.</p>
        <div class="actions">
          <a class="btn" href="./setup.html">Read the setup steps</a>
          <button class="btn primary" type="button" id="btnTrial" data-action="trial">Try it in this browser</button>
        </div>
      </section>
      <p class="foot"><a href="./privacy.html">Privacy</a> · <a href="../approve-and-append/">Clickable demo</a></p>
    </div>`;
  }
  return `<div class="wrap">
    <header class="top"><div class="brand"><div class="logo" aria-hidden="true">✓</div><div><h1>Teacher app</h1><p>Sign in to your classes.</p></div></div></header>
    <section class="card">
      <h2>Sign in</h2>
      <p class="sub">Use the email you teach with. We'll send a sign-in link. Google works after it is turned on in Supabase.</p>
      ${ui.authNote ? `<div class="msg ${ui.magicSent ? "info" : "err"}">${esc(ui.authNote)}</div>` : ""}
      ${ui.magicSent ? "" : `<form id="signInForm">
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
        <div class="actions"><button class="btn primary" type="submit" id="btnMagic">Email me a sign-in link</button></div>
      </form>`}
      <div class="actions"><button class="btn" type="button" id="btnGoogle" data-action="google">Continue with Google</button></div>
      <p class="hint">Open the email link in this same browser. Nothing is shared with other teachers.</p>
    </section>
    <p class="foot"><a href="./privacy.html">Privacy</a> · <a href="./setup.html">Setup</a></p>
  </div>`;
}

function classesView() {
  const cards = ui.classes.length
    ? `<div class="class-list">${ui.classes.map((item) => `<button class="class-link" type="button" data-action="open-class" data-id="${esc(item.id)}"><span><b>${esc(item.name)}</b><span class="hint">${item.studentCount} students</span></span><span aria-hidden="true">→</span></button>`).join("")}</div>`
    : `<p class="empty">No classes yet. Create one to bring in scores.</p>`;
  return `<section class="card">
      <h2>Your classes</h2>
      <p class="sub">Each class has one sheet, a roster, and a check-in board. Nothing is added to the sheet until you approve it.</p>
      ${cards}
    </section>
    <section class="card">
      <h2>New class</h2>
      <div class="field"><label for="className">Class name</label><input id="className" type="text" maxlength="80" placeholder="Period 3 Biology"></div>
      <div class="actions"><button class="btn primary" type="button" id="btnCreateClass" data-action="create-class">Create class</button></div>
    </section>`;
}

function workspaceView() {
  const steps = `<nav class="stepper" aria-label="Steps">${STEPS.map(([id, label], index) => {
    const on = ui.step === id;
    const done = STEPS.findIndex((item) => item[0] === ui.step) > index;
    return `<button class="step${on ? " active" : ""}${done ? " done" : ""}" type="button" data-action="step" data-step="${id}" ${canVisit(id) ? "" : "disabled"}><span class="num">${done ? "✓" : index + 1}</span><span>${label}</span></button>`;
  }).join("")}</nav>`;
  const panels = { input: inputView, map: mapView, review: reviewView, sheet: sheetView, checkin: checkinView, outbox: outboxView };
  return steps + (panels[ui.step] || inputView)();
}

function inputView() {
  const tab = ui.working.tab || "paste";
  const preview = previewTable();
  return `<section class="card">
    <h2>1 · Bring in results</h2>
    <p class="sub">Paste a form, upload CSV or JSON, or try a screen capture. This is only a preview. The sheet does not change until you approve rows.</p>
    <div class="tabs" role="tablist">
      <button class="tab${tab === "paste" ? " active" : ""}" type="button" data-action="tab" data-tab="paste">Paste text</button>
      <button class="tab${tab === "file" ? " active" : ""}" type="button" data-action="tab" data-tab="file">Upload CSV / JSON</button>
      <button class="tab${tab === "capture" ? " active" : ""}" type="button" data-action="tab" data-tab="capture">Screen capture <span class="sim">Beta</span></button>
    </div>
    <div ${tab === "paste" ? "" : "hidden"}>
      <label class="lbl" for="pasteArea">Pasted results</label>
      <textarea class="paste" id="pasteArea" spellcheck="false" placeholder="Student Name: Ava Martinez&#10;Score: 18/20&#10;&#10;---&#10;&#10;Student Name: Noah Kim&#10;Score: 12/20">${esc(ui.working.pasteText)}</textarea>
      <div class="actions">
        <span class="hint">Use <code>Label: value</code> lines. Separate students with a blank line or ---.</span>
        <span class="inline"><button class="btn sm" type="button" id="btnPasteSample" data-action="paste-sample">Load sample</button><button class="btn sm ghost" type="button" data-action="clear-paste">Clear</button></span>
      </div>
    </div>
    <div ${tab === "file" ? "" : "hidden"}>
      <div class="dropzone" id="dropzone">
        <h3>Drop a CSV or JSON export</h3>
        <p class="hint">Quiz exports, form exports, or any table with a header row.</p>
        <div class="inline" style="justify-content:center">
          <button class="btn" type="button" data-action="pick-file">Choose file</button>
          <button class="btn" type="button" id="btnCsvSample" data-action="csv-sample">Load sample CSV</button>
          <button class="btn" type="button" data-action="json-sample">Load sample JSON</button>
        </div>
        <input id="fileInput" type="file" accept=".csv,.json,.tsv,.txt,text/csv,application/json" hidden>
      </div>
      ${ui.working.fileNote ? `<div class="msg info">${esc(ui.working.fileNote)}</div>` : ""}
    </div>
    <div ${tab === "capture" ? "" : "hidden"}>
      <div class="capture">
        <div>
          <div class="inline">
            <button class="btn primary" type="button" id="btnCapture" data-action="capture">Capture screen</button>
            <button class="btn" type="button" id="btnCaptureSample" data-action="capture-sample">Use sample screenshot</button>
          </div>
          <p class="hint">Beta: the picture stays on this device. This pilot does not read text from pictures yet. The fields are a sample reading so you can practice mapping and approval.</p>
          <div class="thumb">${ui.working.thumb ? `<img alt="Screenshot preview" src="${ui.working.thumb}">` : "No screenshot yet."}</div>
          ${ui.working.captureNote ? `<div class="msg warn">${esc(ui.working.captureNote)}</div>` : ""}
        </div>
        <div>
          <div class="section-title">Extracted fields <span class="sim">Beta · simulated</span></div>
          ${ocrList()}
        </div>
      </div>
    </div>
    ${preview}
    <div class="actions">
      <span class="hint">${ui.working.records.length ? esc(ui.working.records.length + " submissions · " + ui.working.sourceLabel) : "Nothing loaded yet."}</span>
      <button class="btn primary" type="button" id="btnToMap" data-action="to-map" ${ui.working.records.length ? "" : "disabled"}>Continue to mapping</button>
    </div>
  </section>`;
}

function previewTable() {
  if (!ui.working.records.length || ui.working.tab === "capture") return "";
  const fields = detectedFields(ui.working.records).slice(0, 8);
  const rows = ui.working.records.slice(0, 8).map((record, index) => `<tr><td>${index + 1}</td>${fields.map((field) => `<td>${esc(record.fields[field] ? record.fields[field].value : "")}</td>`).join("")}</tr>`).join("");
  return `<div class="stack"><div class="section-title">Detected submissions</div><div class="table-scroll"><table class="data"><thead><tr><th>#</th>${fields.map((field) => `<th>${esc(field)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

function ocrList() {
  const record = ui.working.sourceLabel.startsWith("Screen") ? ui.working.records[0] : null;
  if (!record) return `<p class="empty">Fields show up here after a capture.</p>`;
  return Object.keys(record.fields).map((key) => {
    const cell = record.fields[key];
    const flag = cellFlag(key, cell.value, cell.confidence);
    return `<div class="map-row"><div class="map-field">${esc(key)}</div><div>${esc(cell.value || "—")}</div><span class="tag ${flag.type === "bad" || flag.type === "low" || flag.type === "empty" ? flag.type === "empty" ? "" : "bad" : "auto"}">${esc(flag.text || "Read")}</span></div>`;
  }).join("");
}

function mapView() {
  if (!ui.working.records.length) {
    return `<section class="card"><h2>2 · Map fields</h2><p class="sub">Bring in results first.</p><button class="btn" type="button" data-action="step" data-step="input">Back to input</button></section>`;
  }
  ensureMapping();
  const fields = detectedFields(ui.working.records);
  const info = reviewInfo();
  const cols = ui.bundle.sheet.columns;
  const rows = fields.map((field) => {
    const current = ui.working.mapping[field] || "__ignore__";
    const sample = (ui.working.records.find((record) => record.fields[field] && record.fields[field].value) || { fields: {} });
    const sampleText = sample.fields[field] ? sample.fields[field].value : "";
    const options = [`<option value="__ignore__">Ignore this field</option>`]
      .concat(cols.map((column) => `<option value="${esc(column)}"${current === column ? " selected" : ""}>${esc(column)}</option>`));
    const fresh = "__new__:" + field;
    if (!cols.some((column) => column.toLowerCase() === field.toLowerCase())) {
      options.push(`<option value="${esc(fresh)}"${current === fresh ? " selected" : ""}>Add column “${esc(field)}”</option>`);
    }
    const target = targetColumn(field, ui.working.mapping);
    let tag = "Ignored";
    let tagClass = "";
    if (current === "__ignore__") tag = "Ignored";
    else if (String(current).startsWith("__new__:")) { tag = "New column"; tagClass = "new"; }
    else if (ui.working.origin[field] === "manual") { tag = "Chosen"; tagClass = "manual"; }
    else { tag = "Auto-matched"; tagClass = "auto"; }
    if (target && info.dupes.includes(target)) { tag = "Duplicate"; tagClass = "bad"; }
    return `<div class="map-row"><div class="map-field">${esc(field)}<small>${sampleText ? "e.g. " + esc(sampleText) : "empty"}</small></div><select data-map-field="${esc(field)}" aria-label="Column for ${esc(field)}">${options.join("")}</select><span class="tag ${tagClass}">${tag}</span></div>`;
  }).join("");
  const saved = templates();
  return `<section class="card">
    <h2>2 · Map fields to the sheet</h2>
    <p class="sub">Matched by name. Change anything, or ignore a field you don't need. The class sheet is “${esc(ui.bundle.sheet.name)}”.</p>
    <div class="inline" style="margin-bottom:12px">
      <button class="btn sm" type="button" data-action="automatch">Auto-match by name</button>
      <select id="tplSelect" aria-label="Saved templates"><option value="">Saved templates</option>${saved.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("")}</select>
      <button class="btn sm" type="button" data-action="tpl-load">Load</button>
      <input id="tplName" type="text" maxlength="60" placeholder="Template name" style="max-width:200px">
      <button class="btn sm" type="button" data-action="tpl-save">Save template</button>
    </div>
    <div class="map-list">${rows}</div>
    <p class="hint">${fields.length} fields · ${info.mapped} mapped${info.dupes.length ? " · " + esc(info.dupes.join(", ")) + " used more than once" : ""}.</p>
    ${ui.working.fileNote ? `<div class="msg info">${esc(ui.working.fileNote)}</div>` : ""}
    <div class="actions">
      <button class="btn" type="button" data-action="step" data-step="input">Back</button>
      <button class="btn primary" type="button" id="btnToReview" data-action="to-review" ${info.mapped && !info.dupes.length ? "" : "disabled"}>Continue to review</button>
    </div>
  </section>`;
}

function reviewView() {
  if (!ui.working.records.length) {
    return `<section class="card"><h2>3 · Review &amp; approve</h2><p>Bring in results first.</p></section>`;
  }
  ensureReview();
  const counts = { approved: 0, rejected: 0, pending: 0 };
  ui.working.pending.forEach((row) => { counts[row.decision] = (counts[row.decision] || 0) + 1; });
  const cards = ui.working.pending.map((row, index) => {
    const fields = ui.working.reviewColumns.map((column) => {
      const cell = row.cells[column] || { value: "", confidence: 1, mapped: false };
      if (!cell.mapped) return "";
      const flag = cellFlag(column, cell.value, cell.confidence);
      return `<div class="field cell ${flag.type}"><label for="cell-${index}-${esc(column)}">${esc(column)}</label><textarea id="cell-${index}-${esc(column)}" data-row="${index}" data-col="${esc(column)}" rows="2">${esc(cell.value)}</textarea><span class="flag">${esc(flag.text)}</span></div>`;
    }).join("");
    return `<article class="review-card ${esc(row.decision)}">
      <div class="actions" style="margin-top:0">
        <div class="seg">
          <button type="button" data-action="decide" data-row="${index}" data-decision="approved" class="${row.decision === "approved" ? "on-approve" : ""}">Approve</button>
          <button type="button" data-action="decide" data-row="${index}" data-decision="rejected" class="${row.decision === "rejected" ? "on-reject" : ""}">Reject</button>
        </div>
        <span class="hint">${row.decision === "approved" ? "Will be appended" : row.decision === "rejected" ? "Will not be appended" : "Not decided"}</span>
      </div>
      <div class="row-2">${fields}</div>
    </article>`;
  }).join("");
  return `<section class="card">
    <h2>3 · Review &amp; approve</h2>
    <p class="sub">Fix anything that looks off. Only rows you mark Approve are written, and only when you press the green button.</p>
    <div class="lock"><div aria-hidden="true">🔒</div><div><strong>Nothing is written until you approve.</strong><div>Rejected and undecided rows stay off the sheet.</div></div></div>
    <div class="actions" style="margin-top:0">
      <span class="hint">${ui.working.pending.length} rows from ${esc(ui.working.sourceLabel || "this batch")}</span>
      <span class="inline"><button class="btn sm" type="button" id="btnApproveAll" data-action="approve-all">Mark all as Approve</button><button class="btn sm ghost" type="button" data-action="clear-decisions">Clear choices</button></span>
    </div>
    ${cards}
    <div class="summary">
      <span class="stat"><b>${counts.approved}</b> approved</span>
      <span class="stat"><b>${counts.rejected}</b> rejected</span>
      <span class="stat"><b>${counts.pending}</b> not decided</span>
    </div>
    <div class="actions">
      <button class="btn" type="button" data-action="step" data-step="map">Back</button>
      <button class="btn success" type="button" id="btnAppend" data-action="append" ${counts.approved ? "" : "disabled"}>${ui.busy ? "Saving…" : "Approve " + counts.approved + " & append"}</button>
    </div>
  </section>`;
}

function sheetView() {
  const sheet = ui.bundle.sheet;
  const columns = sheet.columns;
  const body = ui.bundle.rows.map((row, index) => `<tr class="new"><td>${index + 2}</td>${columns.map((column) => `<td>${esc(row.data[column] || "")}</td>`).join("")}</tr>`).join("");
  const audit = ui.bundle.audit.length
    ? `<ul class="audit">${ui.bundle.audit.map((item) => `<li class="${item.undone_at ? "undone" : ""}"><div class="hint">${esc(item.created_at.replace("T", " ").slice(0, 16))}${item.undone_at ? " · undone" : ""}</div><div class="main">${esc(item.action)} · ${esc(String((item.payload && item.payload.rows_added) || 0))} rows</div><div class="hint">${esc((item.payload && item.payload.source) || "")}</div></li>`).join("")}</ul>`
    : `<p class="empty" id="auditEmpty">No appends yet. Approved rows are logged here.</p>`;
  const undoable = ui.bundle.audit.some((item) => !item.undone_at && (item.action === "append" || item.action === "import"));
  const roster = ui.bundle.students.length
    ? `<div class="table-scroll"><table class="data"><thead><tr><th>Student</th><th>Unique User ID</th><th>Email</th></tr></thead><tbody>${ui.bundle.students.map((student) => `<tr><td>${esc(student.display_name)}</td><td>${esc(student.unique_user_id || "")}</td><td>${esc(student.email || "")}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="empty">The roster fills in when you approve rows that have a name, email, or Unique User ID.</p>`;
  return `<section class="card">
      <h2>4 · Sheet</h2>
      <p class="sub">Approved rows for ${esc(ui.bundle.class.name)}. Undo removes the last batch and writes that to the audit log.</p>
      <div class="actions" style="margin-top:0">
        <span class="inline">
          <button class="btn sm" type="button" id="btnUndo" data-action="undo" ${undoable && !ui.busy ? "" : "disabled"}>Undo last append</button>
          <button class="btn sm" type="button" id="btnExport" data-action="export">Export for Schoology</button>
          <button class="btn sm" type="button" data-action="pick-schoology">Import Schoology gradebook</button>
          <button class="btn sm" type="button" id="btnSchoologySample" data-action="schoology-sample">Load sample Schoology file</button>
        </span>
      </div>
      <p class="hint">Export is a Unique User ID column plus one score column per assignment, which Schoology's gradebook import accepts. Scores written as 18/20 export as points earned (18). Blank cells are left blank.</p>
      <input id="schoologyFile" type="file" accept=".csv,text/csv" hidden>
      <div class="gsheet" style="margin-top:12px">
        <div class="gs-top"><b>${esc(sheet.name)}</b><span class="hint">${ui.bundle.rows.length} approved rows</span></div>
        <div class="sheet-scroll"><table class="gs" id="sheetRows" data-count="${ui.bundle.rows.length}"><thead><tr><th></th>${columns.map((column) => `<th>${esc(column)}</th>`).join("")}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length + 1}">No approved rows yet.</td></tr>`}</tbody></table></div>
      </div>
    </section>
    <div class="layout" style="margin-top:14px">
      <section class="card"><h2>Roster</h2>${roster}</section>
      <section class="card"><h2>Audit log</h2>${audit}<div class="actions"><button class="btn" type="button" data-action="step" data-step="checkin">Class Check-In</button></div></section>
    </div>`;
}

function checkinView() {
  const settings = ui.bundle.settings;
  const board = boardStudents(ui.bundle);
  const copy = bandCopy(settings.threshold, settings.band);
  const groups = { passing: [], work: [], failing: [] };
  board.students.forEach((student) => {
    const latest = student.history[student.history.length - 1];
    groups[bandStatus(latest.score, settings.threshold, settings.band)].push(student);
  });
  const column = (key, title) => {
    const people = groups[key].slice().sort((a, b) => b.history[b.history.length - 1].score - a.history[a.history.length - 1].score);
    const body = people.length ? people.map((student) => {
      const latest = student.history[student.history.length - 1];
      return `<button class="student" type="button" data-action="student" data-id="${esc(student.id)}"><span class="avatar">${esc(student.initials)}</span><span class="meta"><b>${esc(student.display)}</b><span>${esc(latest.assignment)}</span></span><span class="pts">${esc(String(latest.score))}%</span></button>`;
    }).join("") : `<p class="empty">No students here</p>`;
    const countId = key === "passing" ? "countPassing" : key === "work" ? "countWork" : "countFailing";
    return `<section class="col ${key}"><header><div><b>${title}</b><small>${esc(copy[key])}</small></div><span class="count" id="${countId}">${people.length}</span></header><div class="body">${body}</div></section>`;
  };
  const template = ui.drafts.template ?? settings.template;
  const previewStudent = board.students.find((student) => student.id === ui.previewStudentId) || board.students.find((student) => bandStatus(student.history.at(-1).score, settings.threshold, settings.band) === "failing") || board.students[0];
  const previewBody = previewStudent ? renderTemplate(template, {
    first: previewStudent.first,
    className: ui.bundle.class.name,
    score: previewStudent.history.at(-1).score,
    assignment: previewStudent.history.at(-1).assignment
  }) : "Approve a scored row to preview a message.";
  return `<section class="card">
      <h2>5 · Class Check-In</h2>
      <p class="sub">Students land in Passing, Needs some work, or Failing from their latest score. The passing line starts at 70%, and the band below it is 10 points.</p>
      <div class="settings-grid">
        <div class="field"><label for="cciPass">Passing line %</label><input id="cciPass" type="number" min="1" max="100" step="1" value="${esc(settings.threshold)}"></div>
        <div class="field"><label for="cciBand">Needs-some-work band</label><input id="cciBand" type="number" min="0" max="50" step="1" value="${esc(settings.band)}"></div>
        <div class="field"><label for="classNameInput">Class name in messages</label><input id="classNameInput" type="text" maxlength="80" value="${esc(ui.bundle.class.name)}"></div>
      </div>
      ${board.skipped.length ? `<div class="msg warn">Not on the board because the score is not a number: ${esc(board.skipped.join(", "))}</div>` : ""}
      ${board.students.length ? "" : `<p class="empty">No scores yet. Approve a batch with a Score column, or import a Schoology gradebook.</p>`}
    </section>
    <div class="layout" style="margin-top:14px">
      <div class="board" id="board">${column("passing", "Passing")}${column("work", "Needs some work")}${column("failing", "Failing")}</div>
      <aside class="card">
        <div class="actions" style="margin-top:0">
          <h2 style="margin:0">Check-in messages</h2>
          <label class="switch"><input id="cciToggle" type="checkbox" ${settings.mode === "approval" ? "checked" : ""}> <span>${settings.mode === "approval" ? "On" : "Off"}</span></label>
        </div>
        <p class="hint">Optional. In this pilot, messages are only queued here and marked as sent. Nothing is emailed or texted.</p>
        <div class="field"><span class="lbl">Channel</span><div class="choices">
          ${["email", "text", "both"].map((value) => `<label class="choice"><input type="radio" name="channel" value="${value}" ${settings.channel === value ? "checked" : ""}><span>${value === "both" ? "Both" : value === "text" ? "Text" : "Email"}</span></label>`).join("")}
        </div></div>
        ${settings.channel === "text" || settings.channel === "both" ? `<div class="msg warn">Text is not available in this pilot. The choice is saved for later. No text is sent.</div>` : ""}
        <div class="field"><label for="cciTemplate">Message template</label><textarea class="tpl" id="cciTemplate">${esc(template)}</textarea>
          <div class="inline">${["{first name}", "{class}", "{score}", "{assignment}"].map((token) => `<button class="ph" type="button" data-action="ph" data-ph="${esc(token)}">${esc(token)}</button>`).join("")}</div>
        </div>
        <div class="field"><span class="lbl">Preview</span><div class="msg-card"><div class="hint">${previewStudent ? esc(previewStudent.display) : ""}</div><div class="body" id="cciPreviewBody">${esc(previewBody)}</div></div></div>
        <p class="hint">A student gets at most one message each time they drop into Failing. Staying there does not queue another.</p>
        ${settings.mode === "approval" ? outboxCards() : `<p class="hint"><a href="#/c/${esc(ui.bundle.class.id)}/outbox">Open the outbox</a></p>`}
      </aside>
    </div>
    ${detailModal(board.students)}`;
}

function outboxView() {
  return `<section class="card">
    <h2>6 · Outbox</h2>
    <p class="sub">Messages wait here for your approval. Approving one only marks it as sent in this app. Nothing is delivered in this pilot.</p>
    ${ui.bundle.settings.mode === "off" ? `<div class="msg info">Check-in messages are off. Turn them on from Class Check-In when you want a queue. No message is created until then.</div>` : ""}
    ${outboxCards()}
    <div class="actions"><button class="btn" type="button" data-action="step" data-step="checkin">Back to Class Check-In</button></div>
  </section>`;
}

function outboxCards() {
  if (!ui.bundle.outbox.length) return `<p class="empty" id="outboxList">No check-in messages yet.</p>`;
  return `<div class="outbox" id="outboxList">${ui.bundle.outbox.map((message) => {
    const label = message.status === "queued" ? "Waiting for your approval" : message.status === "sent" ? "Marked as sent — nothing was actually sent" : "Skipped";
    const editing = ui.editingId === message.id;
    const body = editing
      ? `<textarea id="edit-${esc(message.id)}" data-edit-id="${esc(message.id)}">${esc(message.body)}</textarea>`
      : `<div class="body">${esc(message.body)}</div>`;
    const actions = message.status !== "queued" ? "" : editing
      ? `<div class="inline"><button class="btn sm primary" type="button" data-action="msg-save" data-id="${esc(message.id)}">Save &amp; mark sent</button><button class="btn sm" type="button" data-action="msg-cancel">Cancel</button></div>`
      : `<div class="inline"><button class="btn sm success" type="button" data-action="msg-sent" data-id="${esc(message.id)}">Approve &amp; mark sent</button><button class="btn sm" type="button" data-action="msg-edit" data-id="${esc(message.id)}">Edit</button><button class="btn sm ghost" type="button" data-action="msg-skip" data-id="${esc(message.id)}">Skip</button></div>`;
    return `<article class="msg-card ${esc(message.status)}"><div class="actions" style="margin-top:0"><b>${esc(message.student_name || "Student")}</b><span class="status">${label}</span></div><div class="hint">${esc(channelLabel(message.channel))} · ${esc(message.assignment || "")} · ${esc(String(message.score))}%</div>${body}${actions}</article>`;
  }).join("")}</div>`;
}

function detailModal(students) {
  if (!ui.detailId) return "";
  const student = students.find((item) => item.id === ui.detailId);
  if (!student) return "";
  const rows = student.history.slice().reverse().map((item) => `<tr><td>${esc(item.assignment)}</td><td>${esc(item.date || "")}</td><td>${esc(String(item.score))}%</td></tr>`).join("");
  return `<div class="backdrop" data-action="close-detail"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="detailTitle"><h2 id="detailTitle">${esc(student.fullName)}</h2><p class="hint">Latest: ${esc(String(student.history.at(-1).score))}% · ${esc(bandStatus(student.history.at(-1).score, ui.bundle.settings.threshold, ui.bundle.settings.band))}</p><div class="table-scroll"><table class="data"><thead><tr><th>Assignment</th><th>Date</th><th>Score</th></tr></thead><tbody>${rows}</tbody></table></div><div class="actions"><button class="btn" type="button" data-action="close-detail">Close</button></div></div></div>`;
}

function settingsView() {
  const cloud = ui.mode === "cloud";
  return `<section class="card">
      <h2>Settings</h2>
      <p class="sub">${cloud ? "Signed in" + (ui.session && ui.session.user && ui.session.user.email ? " as " + esc(ui.session.user.email) : "") + ". Row-level security lets this login read only its own classes." : "Local trial. Data is in this browser only, on this device."}</p>
      <p><a href="./privacy.html">Privacy</a> · <a href="./setup.html">Setup steps</a></p>
      ${ui.route === "settings" && ui.bundle ? "" : ""}
      <h2>Delete my data</h2>
      <p>This deletes your classes, students, sheets, scores, audit log, and queued messages. ${cloud ? "Your sign-in email stays, so you can start again." : "It clears the copy stored in this browser."} It cannot be undone.</p>
      ${ui.deleteArmed
        ? `<div class="msg warn">Delete everything now?</div><div class="inline"><button class="btn danger" type="button" id="btnDeleteYes" data-action="delete-yes">Yes, delete my data</button><button class="btn" type="button" data-action="delete-no">Cancel</button></div>`
        : `<button class="btn danger" type="button" id="btnDelete" data-action="delete-arm">Delete my data</button>`}
    </section>`;
}

function useRecords(records, label, note) {
  if (!records.length) {
    ui.error = note || "Nothing was found to import.";
    render();
    return false;
  }
  ui.working.records = records;
  ui.working.sourceLabel = label;
  ui.working.mapping = {};
  ui.working.origin = {};
  ui.working.pending = null;
  ui.working.fileNote = note || "";
  ui.error = "";
  return true;
}

function drawSample() {
  const canvas = document.createElement("canvas");
  canvas.width = 900;
  canvas.height = 520;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#eef1f6";
  ctx.fillRect(0, 0, 900, 520);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 900, 90);
  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText("New client intake — Jordan Hale", 28, 40);
  ctx.fillStyle = "#475569";
  ctx.font = "18px sans-serif";
  ctx.fillText("Sample screenshot · not read by the app", 28, 70);
  SAMPLE_OCR.forEach((field, index) => {
    const y = 120 + index * 46;
    ctx.fillStyle = index % 2 ? "#f8fafc" : "#fff";
    ctx.fillRect(20, y - 28, 860, 42);
    ctx.fillStyle = "#64748b";
    ctx.font = "16px sans-serif";
    ctx.fillText(field.label, 36, y);
    ctx.fillStyle = "#0f172a";
    ctx.fillText(field.value || "—", 280, y);
  });
  return canvas.toDataURL("image/png");
}

function applyCapture(thumb, how) {
  const fields = {};
  SAMPLE_OCR.forEach((field) => { fields[field.label] = { value: field.value, confidence: field.confidence }; });
  ui.working.records = [{ id: uid(), fields }];
  ui.working.sourceLabel = "Screen capture (beta, simulated reading)";
  ui.working.mapping = {};
  ui.working.pending = null;
  ui.working.thumb = thumb || "";
  ui.working.tab = "capture";
  ui.working.captureNote = how === "live"
    ? "Beta: a picture was taken, but this pilot does not read text from it yet. The fields below are a sample reading."
    : "Beta: sample screenshot. The fields are a simulated reading, not real text recognition.";
  render();
}

function readFile(file, kind) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || "");
    if (kind === "schoology") {
      const parsed = recordsFromSchoology(text);
      if (useRecords(parsed.records, "Schoology gradebook · " + file.name, parsed.warnings.join(" "))) go("#/c/" + ui.bundle.class.id + "/map");
      return;
    }
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith(".json") || /^\s*[[{]/.test(text)) {
        if (useRecords(recordsFromJSON(JSON.parse(text)), "JSON upload · " + file.name)) render();
      } else if (useRecords(recordsFromTable(parseCSV(text)), "CSV upload · " + file.name)) render();
    } catch (err) {
      ui.error = err.message || "That file could not be read.";
      render();
    }
  };
  reader.onerror = () => { ui.error = "Could not read that file."; render(); };
  reader.readAsText(file);
}

function download(filename, text) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function paintPreview() {
  const body = document.getElementById("cciPreviewBody");
  if (!body || !ui.bundle) return;
  const board = boardStudents(ui.bundle);
  const student = board.students.find((item) => item.id === ui.previewStudentId) || board.students[0];
  if (!student) return;
  const template = document.getElementById("cciTemplate");
  body.textContent = renderTemplate(template ? template.value : ui.bundle.settings.template, {
    first: student.first,
    className: (document.getElementById("classNameInput") || {}).value || ui.bundle.class.name,
    score: student.history.at(-1).score,
    assignment: student.history.at(-1).assignment
  });
}

let templateTimer = 0;
let pasteTimer = 0;
function scheduleTemplateSave() {
  clearTimeout(templateTimer);
  templateTimer = setTimeout(() => {
    const value = (document.getElementById("cciTemplate") || {}).value;
    if (value == null || !ui.bundle) return;
    ui.drafts.template = value;
    saveMutation((bundle) => {
      bundle.settings.template = value;
      bundle.settings.updated_at = nowIso();
      return bundle;
    }, { quiet: true }).catch(() => {});
  }, 400);
}

document.getElementById("app").addEventListener("click", (event) => {
  if (event.target.closest("[data-action='close-detail']") && event.target.closest(".modal") && event.target.getAttribute("data-action") !== "close-detail") return;
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const action = button.getAttribute("data-action");
  if (action === "trial") {
    ui.mode = "trial";
    ui.store = createTrialStore();
    localStorage.setItem(ENTERED, "1");
    go("#/classes");
    return;
  }
  if (action === "google") {
    ui.client.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectUrl() } })
      .then(({ error }) => { if (error) { ui.authNote = error.message; render(); } });
    return;
  }
  if (action === "settings") { go("#/settings"); return; }
  if (action === "classes") { go("#/classes"); return; }
  if (action === "sign-out") {
    const finish = () => { ui.mode = null; ui.store = null; ui.session = null; ui.bundle = null; go("#/"); };
    if (ui.mode === "trial") localStorage.removeItem(ENTERED);
    if (ui.client && ui.mode === "cloud") ui.client.auth.signOut().finally(finish);
    else finish();
    return;
  }
  if (action === "create-class") {
    const name = (document.getElementById("className").value || "").trim();
    if (!name) { ui.error = "Give the class a name."; render(); return; }
    ui.busy = true;
    render();
    ui.store.createClass(name).then((created) => { ui.busy = false; ui.error = ""; go("#/c/" + created.id + "/input"); })
      .catch((err) => { ui.busy = false; ui.error = friendlyDbError(err); render(); });
    return;
  }
  if (action === "open-class") { go("#/c/" + button.getAttribute("data-id") + "/input"); return; }
  if (action === "step") {
    const step = button.getAttribute("data-step");
    if (!canVisit(step)) return;
    go("#/c/" + ui.bundle.class.id + "/" + step);
    return;
  }
  if (action === "tab") { ui.working.tab = button.getAttribute("data-tab"); render(); return; }
  if (action === "paste-sample") {
    ui.working.pasteText = SAMPLE_QUIZ_PASTE;
    ui.working.tab = "paste";
    const parsed = parsePastedText(SAMPLE_QUIZ_PASTE);
    useRecords(parsed.records, "Pasted text");
    render();
    toast("Loaded 4 sample quiz results");
    return;
  }
  if (action === "clear-paste") {
    ui.working.pasteText = "";
    if (ui.working.sourceLabel === "Pasted text") ui.working.records = [];
    ui.working.pending = null;
    render();
    return;
  }
  if (action === "csv-sample") {
    ui.working.tab = "file";
    useRecords(recordsFromTable(parseCSV(SAMPLE_QUIZ_CSV)), "Sample quiz CSV");
    render();
    return;
  }
  if (action === "json-sample") {
    ui.working.tab = "file";
    useRecords(recordsFromJSON(JSON.parse(SAMPLE_QUIZ_JSON)), "Sample quiz JSON");
    render();
    return;
  }
  if (action === "pick-file") { document.getElementById("fileInput").click(); return; }
  if (action === "capture-sample") { applyCapture(drawSample(), "sample"); return; }
  if (action === "capture") {
    captureScreen();
    return;
  }
  if (action === "to-map") { if (ui.working.records.length) go("#/c/" + ui.bundle.class.id + "/map"); return; }
  if (action === "to-review") {
    const info = reviewInfo();
    if (info.mapped && !info.dupes.length) go("#/c/" + ui.bundle.class.id + "/review");
    return;
  }
  if (action === "automatch") {
    const matched = autoMatch(detectedFields(ui.working.records), ui.bundle.sheet.columns);
    ui.working.mapping = matched.mapping;
    ui.working.origin = matched.origin;
    ui.working.pending = null;
    render();
    return;
  }
  if (action === "tpl-save") {
    const name = (document.getElementById("tplName").value || "").trim();
    if (!name) { toast("Give the template a name first."); return; }
    const list = templates().filter((item) => item.name.toLowerCase() !== name.toLowerCase());
    list.unshift({ id: uid(), name, mapping: clone(ui.working.mapping) });
    saveTemplates(list);
    toast("Saved template “" + name + "” on this device");
    render();
    return;
  }
  if (action === "tpl-load") {
    const id = document.getElementById("tplSelect").value;
    const found = templates().find((item) => item.id === id);
    if (!found) { toast("Choose a saved template."); return; }
    detectedFields(ui.working.records).forEach((field) => {
      const key = Object.keys(found.mapping).find((name) => name === field || name.toLowerCase() === field.toLowerCase());
      if (key) {
        ui.working.mapping[field] = found.mapping[key];
        ui.working.origin[field] = "manual";
      }
    });
    ui.working.pending = null;
    render();
    return;
  }
  if (action === "approve-all") {
    ui.working.pending.forEach((row) => { if (row.decision === "pending") row.decision = "approved"; });
    render();
    return;
  }
  if (action === "clear-decisions") {
    ui.working.pending.forEach((row) => { row.decision = "pending"; });
    render();
    return;
  }
  if (action === "decide") {
    const row = ui.working.pending[Number(button.getAttribute("data-row"))];
    const decision = button.getAttribute("data-decision");
    row.decision = row.decision === decision ? "pending" : decision;
    render();
    return;
  }
  if (action === "append") {
    const approved = ui.working.pending.filter((row) => row.decision === "approved").length;
    saveMutation((bundle) => approveBundle(bundle, ui.working.pending, {
      sourceLabel: ui.working.sourceLabel || "Approved batch",
      teacherId: ui.store.teacherId,
      now: nowIso()
    })).then(() => {
      ui.working = blankWorking();
      toast(approved + (approved === 1 ? " row appended." : " rows appended."));
      go("#/c/" + ui.bundle.class.id + "/sheet");
    }).catch(() => {});
    return;
  }
  if (action === "undo") {
    saveMutation((bundle) => reconcileOutbox(undoBundle(bundle, nowIso()), nowIso()))
      .then(() => toast("Undid the last append."))
      .catch(() => {});
    return;
  }
  if (action === "export") {
    const result = schoologyExportCsv(ui.bundle);
    if (!result.studentCount) { toast("There are no scores to export yet."); return; }
    download(exportFilename(ui.bundle.class.name), result.csv);
    toast("Exported " + result.studentCount + " students" + (result.missingIds ? ". " + result.missingIds + " have no Unique User ID." : "."));
    return;
  }
  if (action === "pick-schoology") { document.getElementById("schoologyFile").click(); return; }
  if (action === "schoology-sample") {
    const parsed = recordsFromSchoology(SAMPLE_SCHOOLOGY_CSV);
    if (useRecords(parsed.records, "Schoology gradebook sample", parsed.warnings.join(" "))) go("#/c/" + ui.bundle.class.id + "/map");
    return;
  }
  if (action === "student") { ui.detailId = button.getAttribute("data-id"); render(); return; }
  if (action === "close-detail") { ui.detailId = null; render(); return; }
  if (action === "ph") {
    const area = document.getElementById("cciTemplate");
    const token = button.getAttribute("data-ph");
    const at = area.selectionStart == null ? area.value.length : area.selectionStart;
    const end = area.selectionEnd == null ? area.value.length : area.selectionEnd;
    area.value = area.value.slice(0, at) + token + area.value.slice(end);
    ui.drafts.template = area.value;
    area.focus();
    paintPreview();
    scheduleTemplateSave();
    return;
  }
  if (action === "msg-sent" || action === "msg-skip" || action === "msg-save") {
    const id = button.getAttribute("data-id");
    const status = action === "msg-skip" ? "skipped" : "sent";
    const editor = document.getElementById("edit-" + id);
    const body = editor ? editor.value : null;
    saveMutation((bundle) => setOutboxStatus(bundle, id, status, nowIso(), body))
      .then(() => {
        ui.editingId = null;
        toast(status === "sent" ? "Marked as sent. Nothing was actually sent." : "Skipped.");
        render();
      }).catch(() => {});
    return;
  }
  if (action === "msg-edit") { ui.editingId = button.getAttribute("data-id"); render(); return; }
  if (action === "msg-cancel") { ui.editingId = null; render(); return; }
  if (action === "delete-arm") { ui.deleteArmed = true; render(); return; }
  if (action === "delete-no") { ui.deleteArmed = false; render(); return; }
  if (action === "delete-yes") {
    ui.busy = true;
    render();
    ui.store.deleteAll().then(async () => {
      localStorage.removeItem(TEMPLATES);
      if (ui.mode === "trial") localStorage.removeItem(ENTERED);
      if (ui.client && ui.mode === "cloud") await ui.client.auth.signOut();
      ui.mode = null;
      ui.store = null;
      ui.session = null;
      ui.bundle = null;
      ui.busy = false;
      toast("Your data was deleted.");
      go("#/");
    }).catch((err) => { ui.busy = false; ui.error = friendlyDbError(err); render(); });
  }
});

document.getElementById("app").addEventListener("change", (event) => {
  const target = event.target;
  if (target.dataset && target.dataset.mapField) {
    ui.working.mapping[target.dataset.mapField] = target.value;
    ui.working.origin[target.dataset.mapField] = "manual";
    ui.working.pending = null;
    render();
    return;
  }
  if (target.id === "fileInput" && target.files && target.files[0]) {
    readFile(target.files[0], "generic");
    target.value = "";
    return;
  }
  if (target.id === "schoologyFile" && target.files && target.files[0]) {
    readFile(target.files[0], "schoology");
    target.value = "";
    return;
  }
  if (target.id === "cciPass" || target.id === "cciBand") {
    const threshold = clampThreshold(document.getElementById("cciPass").value);
    const band = clampBand(document.getElementById("cciBand").value);
    saveMutation((bundle) => {
      bundle.settings.threshold = threshold;
      bundle.settings.band = band;
      return reconcileOutbox(bundle, nowIso());
    }).catch(() => {});
    return;
  }
  if (target.id === "classNameInput") {
    const name = target.value.trim();
    if (!name) return;
    saveMutation((bundle) => {
      bundle.class.name = name;
      bundle.sheet.name = name + " sheet";
      return bundle;
    }, { quiet: true }).then(() => render()).catch(() => {});
    return;
  }
  if (target.name === "channel") {
    saveMutation((bundle) => {
      bundle.settings.channel = target.value;
      bundle.settings.updated_at = nowIso();
      return bundle;
    }).catch(() => {});
    return;
  }
  if (target.id === "cciToggle") {
    const on = target.checked;
    const before = ui.bundle.outbox.length;
    saveMutation((bundle) => {
      bundle.settings.mode = on ? "approval" : "off";
      return reconcileOutbox(bundle, nowIso(), { queueAllCurrent: on });
    }).then(() => {
      const created = ui.bundle.outbox.length - before;
      toast(on ? "Messages on. " + created + " waiting for approval. Nothing is sent." : "Messages off. Nothing is sent.");
    }).catch(() => {});
  }
});

document.getElementById("app").addEventListener("input", (event) => {
  const target = event.target;
  if (target.id === "pasteArea") {
    ui.working.pasteText = target.value;
    ui.working.pending = null;
    const parsed = parsePastedText(target.value);
    if (parsed.records.length) {
      ui.working.records = parsed.records;
      ui.working.sourceLabel = "Pasted text";
      ui.working.mapping = {};
    } else if (ui.working.sourceLabel === "Pasted text") {
      ui.working.records = [];
    }
    clearTimeout(pasteTimer);
    pasteTimer = setTimeout(() => render(), 280);
    return;
  }
  if (target.id === "cciTemplate") {
    ui.drafts.template = target.value;
    paintPreview();
    scheduleTemplateSave();
    return;
  }
  if (target.dataset && target.dataset.col) {
    const row = ui.working.pending[Number(target.dataset.row)];
    const cell = row.cells[target.dataset.col];
    cell.value = target.value;
    cell.confidence = 1;
    const flag = cellFlag(target.dataset.col, target.value, 1);
    const wrap = target.closest(".cell");
    wrap.className = "field cell " + (flag.type || "");
    const note = wrap.querySelector(".flag");
    if (note) note.textContent = flag.text;
  }
});

document.getElementById("app").addEventListener("submit", (event) => {
  if (event.target.id !== "signInForm") return;
  event.preventDefault();
  const email = document.getElementById("email").value.trim();
  ui.busy = true;
  render();
  ui.client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectUrl() } })
    .then(({ error }) => {
      ui.busy = false;
      if (error) ui.authNote = error.message;
      else {
        ui.magicSent = true;
        ui.authNote = "Check your email for a sign-in link. Open it in this browser. It brings you back here.";
      }
      render();
    })
    .catch((err) => { ui.busy = false; ui.authNote = err.message; render(); });
});

document.addEventListener("dragover", (event) => {
  if (event.target.closest && event.target.closest("#dropzone")) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  const zone = event.target.closest && event.target.closest("#dropzone");
  if (!zone) return;
  event.preventDefault();
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) readFile(file, "generic");
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ui.detailId) {
    ui.detailId = null;
    render();
  }
});

async function captureScreen() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    ui.working.captureNote = "This browser cannot share the screen here. Use the sample screenshot, or paste the scores.";
    ui.working.tab = "capture";
    render();
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const video = document.createElement("video");
    video.srcObject = stream;
    await video.play();
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 360;
    canvas.getContext("2d").drawImage(video, 0, 0);
    applyCapture(canvas.toDataURL("image/png"), "live");
  } catch (err) {
    ui.working.captureNote = "Screen sharing was cancelled. You can try again or use the sample screenshot.";
    ui.working.tab = "capture";
    render();
  } finally {
    if (stream) stream.getTracks().forEach((track) => track.stop());
  }
}

window.__teacherApp = {
  ready: true,
  snapshot() {
    return {
      mode: ui.mode,
      route: ui.route,
      step: ui.step,
      error: ui.error,
      rowCount: ui.bundle ? ui.bundle.rows.length : 0,
      outbox: ui.bundle ? ui.bundle.outbox.map((message) => ({ status: message.status, name: message.student_name, body: message.body })) : []
    };
  }
};

window.addEventListener("hashchange", () => { applyRoute(); });
boot();
