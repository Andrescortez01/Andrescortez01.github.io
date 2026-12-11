import { fieldValue, isTimestampColumn, parseScore, targetColumn } from "./parse.js";
import { clone, nowIso, uid } from "./util.js";

export const DEFAULT_COLUMNS = [
  "Submitted At",
  "Unique User ID",
  "Student Name",
  "Email",
  "Assignment",
  "Score",
  "Comments"
];

export const DEFAULT_TEMPLATE = "Hi {first name},\n\nI noticed your latest score in {class} ({assignment}) was {score}%. Let's find a time this week to go over it together. You can do this!\n\n— Your teacher";

export function clampThreshold(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 70;
  return Math.min(100, Math.max(1, number));
}

export function clampBand(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 10;
  return Math.min(50, Math.max(0, number));
}

export function bandStatus(score, threshold, band) {
  const pass = clampThreshold(threshold);
  const width = clampBand(band);
  const floor = Math.max(0, pass - width);
  if (score >= pass) return "passing";
  if (width > 0 && score >= floor) return "work";
  return "failing";
}

export function bandCopy(threshold, band) {
  const pass = clampThreshold(threshold);
  const width = clampBand(band);
  const floor = Math.max(0, pass - width);
  return {
    passing: pass + "% and above",
    work: width > 0 ? floor + "% to just under " + pass + "%" : "Band is 0, so nobody lands here",
    failing: "Below " + (width > 0 ? floor : pass) + "%"
  };
}

export function newClassBundle({ teacherId, name, now }) {
  const classId = uid();
  const sheetId = uid();
  const settingsId = uid();
  const stamp = now || nowIso();
  const className = String(name || "").trim();
  return {
    class: { id: classId, teacher_id: teacherId, name: className, created_at: stamp },
    sheet: {
      id: sheetId,
      teacher_id: teacherId,
      class_id: classId,
      name: className + " sheet",
      columns: DEFAULT_COLUMNS.slice(),
      created_at: stamp,
      updated_at: stamp
    },
    settings: {
      id: settingsId,
      teacher_id: teacherId,
      class_id: classId,
      threshold: 70,
      band: 10,
      template: DEFAULT_TEMPLATE,
      channel: "email",
      mode: "off",
      episodes: {},
      status_before: {},
      updated_at: stamp
    },
    students: [],
    rows: [],
    audit: [],
    outbox: []
  };
}

export function identityFromData(data) {
  const uniqueId = fieldValue(data, /unique[\s_]*user[\s_]*id|^unique[\s_]*id$|school[\s_]*uid/i);
  const email = fieldValue(data, /e-?mail/i);
  const firstField = fieldValue(data, /^first\s*name$|preferred\s*first/i);
  const lastField = fieldValue(data, /^last\s*name$/i);
  const full = fieldValue(data, /student\s*name|^full\s*name$|^name$/i);
  let first = firstField;
  let last = lastField;
  let display = [first, last].filter(Boolean).join(" ");
  if (!display) {
    const parts = full.split(/\s+/).filter(Boolean);
    first = parts[0] || "";
    last = parts.slice(1).join(" ");
    display = full;
  }
  if (!display && email) display = email;
  return {
    unique_user_id: uniqueId || null,
    email: email || null,
    first_name: first || "",
    last_name: last || "",
    display_name: display || ""
  };
}

function sameText(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function matchStudent(students, identity) {
  if (identity.unique_user_id) {
    const byId = students.find((student) => sameText(student.unique_user_id, identity.unique_user_id));
    if (byId) return byId;
  }
  if (identity.email) {
    const byEmail = students.find((student) => sameText(student.email, identity.email));
    if (byEmail) return byEmail;
  }
  if (identity.display_name) {
    const byName = students.find((student) => sameText(student.display_name, identity.display_name));
    if (byName) return byName;
  }
  return null;
}

function stampForColumn(column, now) {
  const date = new Date(now || nowIso());
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const datePart = yyyy + "-" + mm + "-" + dd;
  if (/at|time/i.test(column)) {
    const hh = String(date.getHours()).padStart(2, "0");
    const min = String(date.getMinutes()).padStart(2, "0");
    return datePart + " " + hh + ":" + min;
  }
  return datePart;
}

export function buildReview(records, mapping, columns, now) {
  const fields = [];
  (records || []).forEach((record) => {
    Object.keys(record.fields || {}).forEach((key) => {
      if (!fields.includes(key)) fields.push(key);
    });
  });
  const reviewColumns = columns.slice();
  fields.forEach((field) => {
    const target = targetColumn(field, mapping);
    if (target && !reviewColumns.includes(target)) reviewColumns.push(target);
  });
  const visible = [];
  const pending = (records || []).map((record) => {
    const cells = {};
    reviewColumns.forEach((column) => {
      cells[column] = { value: "", confidence: 1, mapped: false };
    });
    fields.forEach((field) => {
      const target = targetColumn(field, mapping);
      if (!target) return;
      const source = record.fields[field];
      if (!source) return;
      if (cells[target].mapped && cells[target].value) return;
      cells[target] = { value: source.value, confidence: source.confidence == null ? 1 : source.confidence, mapped: true };
      if (!visible.includes(target)) visible.push(target);
    });
    reviewColumns.forEach((column) => {
      if (!cells[column].mapped && isTimestampColumn(column)) {
        cells[column] = { value: stampForColumn(column, now), confidence: 1, mapped: true, auto: true };
        if (!visible.includes(column)) visible.push(column);
      }
    });
    return { id: record.id || uid(), decision: "pending", cells };
  });
  return { columns: visible.length ? visible : reviewColumns, pending };
}

function rowData(pendingRow) {
  const data = {};
  Object.keys(pendingRow.cells || {}).forEach((column) => {
    const cell = pendingRow.cells[column];
    if (!cell || !cell.mapped) return;
    data[column] = cell.value == null ? "" : String(cell.value);
  });
  return data;
}

function appendRows(bundle, datas, { sourceLabel, rejectedCount, action, teacherId, now }) {
  const next = clone(bundle);
  const columnsBefore = bundle.sheet.columns.slice();
  const createdStudents = [];
  const rowIds = [];
  const batchId = uid();
  const stamp = now || nowIso();
  const stampMs = new Date(stamp).getTime();
  datas.forEach((data, index) => {
    const rowStamp = new Date(stampMs + index).toISOString();
    Object.keys(data).forEach((column) => {
      if (!next.sheet.columns.includes(column)) next.sheet.columns.push(column);
    });
    const identity = identityFromData(data);
    let student = null;
    if (identity.display_name || identity.email || identity.unique_user_id) {
      student = matchStudent(next.students, identity);
      if (!student) {
        student = {
          id: uid(),
          teacher_id: teacherId,
          class_id: next.class.id,
          unique_user_id: identity.unique_user_id,
          first_name: identity.first_name,
          last_name: identity.last_name,
          email: identity.email,
          display_name: identity.display_name || identity.email || identity.unique_user_id,
          created_at: rowStamp
        };
        next.students.push(student);
        createdStudents.push(student.id);
      } else if (identity.unique_user_id && !student.unique_user_id) {
        student.unique_user_id = identity.unique_user_id;
      }
    }
    const rowId = uid();
    rowIds.push(rowId);
    next.rows.push({
      id: rowId,
      teacher_id: teacherId,
      sheet_id: next.sheet.id,
      student_id: student ? student.id : null,
      data,
      approved_at: stamp,
      approved_by: teacherId,
      source: sourceLabel,
      batch_id: batchId,
      created_at: rowStamp
    });
  });
  next.sheet.updated_at = stamp;
  next.audit.unshift({
    id: uid(),
    teacher_id: teacherId,
    class_id: next.class.id,
    sheet_id: next.sheet.id,
    action,
    payload: {
      batch_id: batchId,
      row_ids: rowIds,
      student_ids_created: createdStudents,
      columns_before: columnsBefore,
      source: sourceLabel,
      rows_added: datas.length,
      rejected: rejectedCount || 0
    },
    undone_at: null,
    created_at: stamp
  });
  return next;
}

export function approveBundle(bundle, pending, { sourceLabel, teacherId, now }) {
  const approved = (pending || []).filter((row) => row.decision === "approved");
  if (!approved.length) throw new Error("Mark at least one row as Approve. Nothing is added until you do.");
  const rejected = (pending || []).filter((row) => row.decision === "rejected").length;
  return appendRows(bundle, approved.map(rowData), {
    sourceLabel: sourceLabel || "Approved batch",
    rejectedCount: rejected,
    action: "append",
    teacherId,
    now
  });
}

export function undoBundle(bundle, now) {
  const entry = (bundle.audit || []).find((item) => !item.undone_at && (item.action === "append" || item.action === "import"));
  if (!entry) throw new Error("There is nothing to undo.");
  const next = clone(bundle);
  const ids = new Set(entry.payload.row_ids || []);
  next.rows = next.rows.filter((row) => !ids.has(row.id));
  if (Array.isArray(entry.payload.columns_before)) next.sheet.columns = entry.payload.columns_before.slice();
  const created = new Set(entry.payload.student_ids_created || []);
  next.students = next.students.filter((student) => {
    if (!created.has(student.id)) return true;
    return next.rows.some((row) => row.student_id === student.id);
  });
  const saved = next.audit.find((item) => item.id === entry.id);
  saved.undone_at = now || nowIso();
  next.sheet.updated_at = saved.undone_at;
  return next;
}

function findKey(data, pattern) {
  return Object.keys(data || {}).find((key) => pattern.test(key)) || "";
}

export function scoresInRow(row) {
  const data = row.data || {};
  const name = fieldValue(data, /student\s*name|^full\s*name$|^name$/i);
  const date = fieldValue(data, /submitted|date|timestamp/i);
  const scoreKey = findKey(data, /^score$|^grade$|^percent$|^percentage$/i) || findKey(data, /score|grade|percent/i);
  if (scoreKey) {
    const raw = String(data[scoreKey] ?? "").trim();
    const percent = parseScore(raw);
    if (percent == null) return { events: [], skipped: raw ? (name || "One row") + " (" + raw + ")" : "" };
    const assignment = fieldValue(data, /^assignment$|^quiz$|^test$|^assessment$/i)
      || fieldValue(data, /assignment|quiz|assessment|\btest\b/i)
      || "Score";
    return {
      events: [{ assignment, date, percent, raw, name }],
      skipped: ""
    };
  }
  const events = [];
  Object.keys(data).forEach((key) => {
    if (/unique|email|e-mail|first name|last name|student name|^name$|comment|note|submitted|date|timestamp|source|^points$/i.test(key)) return;
    const raw = String(data[key] ?? "").trim();
    if (!raw) return;
    const percent = parseScore(raw);
    if (percent == null) return;
    events.push({ assignment: key, date, percent, raw, name });
  });
  return { events, skipped: "" };
}

function shortName(student, fallback) {
  const first = student?.first_name || "";
  const last = student?.last_name || "";
  if (first && last) return first + " " + last.charAt(0).toUpperCase() + ".";
  if (student?.display_name) {
    const parts = student.display_name.trim().split(/\s+/);
    if (parts.length > 1) return parts[0] + " " + parts[parts.length - 1].charAt(0).toUpperCase() + ".";
    return student.display_name;
  }
  return fallback || "Student";
}

function initials(student, fallback) {
  const first = student?.first_name || (fallback || "").split(/\s+/)[0] || "";
  const last = student?.last_name || "";
  if (first || last) return (first.charAt(0) + (last.charAt(0) || "")).toUpperCase();
  const parts = String(fallback || "").trim().split(/\s+/);
  return ((parts[0] || "").charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase() || "?";
}

export function boardStudents(bundle) {
  const groups = new Map();
  const skipped = [];
  (bundle.rows || []).forEach((row) => {
    const parsed = scoresInRow(row);
    if (parsed.skipped) skipped.push(parsed.skipped);
    if (!parsed.events.length) return;
    const student = (bundle.students || []).find((item) => item.id === row.student_id) || null;
    const name = student?.display_name || parsed.events[0].name || "Student";
    const key = row.student_id || ("name:" + name.toLowerCase());
    if (!groups.has(key)) {
      groups.set(key, {
        id: key,
        studentId: row.student_id || null,
        first: student?.first_name || name.split(/\s+/)[0] || name,
        display: shortName(student, name),
        fullName: name,
        initials: initials(student, name),
        history: []
      });
    }
    parsed.events.forEach((event) => {
      groups.get(key).history.push({
        assignment: event.assignment,
        date: event.date,
        score: event.percent,
        raw: event.raw,
        created_at: row.created_at || "",
        rowId: row.id
      });
    });
  });
  const list = [...groups.values()];
  list.forEach((student) => {
    student.history.sort((a, b) => {
      const date = String(a.date || "").localeCompare(String(b.date || ""));
      if (date) return date;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
  });
  return { students: list, skipped };
}

export function renderTemplate(template, { first, className, score, assignment }) {
  return String(template || DEFAULT_TEMPLATE)
    .replace(/\{first name\}/gi, first || "there")
    .replace(/\{class\}/gi, className || "class")
    .replace(/\{score\}/gi, String(score))
    .replace(/\{assignment\}/gi, assignment || "the latest assignment");
}

function channelLabel(channel) {
  if (channel === "text") return "Text";
  if (channel === "both") return "Email + text";
  return "Email";
}

export { channelLabel };

function makeMessage(student, latest, settings, now) {
  const scoreText = Number.isInteger(latest.score) ? String(latest.score) : String(Math.round(latest.score * 10) / 10);
  return {
    id: uid(),
    teacher_id: settings.teacher_id,
    class_id: settings.class_id,
    student_id: student.studentId,
    student_name: student.display,
    channel: settings.channel || "email",
    assignment: latest.assignment,
    score: latest.score,
    body: renderTemplate(settings.template, {
      first: student.first,
      className: settings.className,
      score: scoreText,
      assignment: latest.assignment
    }),
    status: "queued",
    edited: false,
    created_at: now,
    sent_at: null
  };
}

export function reconcileOutbox(bundle, now, options) {
  const opts = options || {};
  const next = clone(bundle);
  const settings = next.settings;
  settings.episodes = settings.episodes || {};
  settings.status_before = settings.status_before || {};
  settings.threshold = clampThreshold(settings.threshold);
  settings.band = clampBand(settings.band);
  const board = boardStudents(next).students;
  const messagesOn = settings.mode === "approval";
  const stamp = now || nowIso();
  const beforeState = JSON.stringify({ episodes: bundle.settings.episodes || {}, status: bundle.settings.status_before || {}, outbox: bundle.outbox.length, mode: bundle.settings.mode, threshold: bundle.settings.threshold, band: bundle.settings.band });
  board.forEach((student) => {
    const latest = student.history[student.history.length - 1];
    const status = bandStatus(latest.score, settings.threshold, settings.band);
    const before = settings.status_before[student.id];
    if (status !== "failing") {
      settings.episodes[student.id] = false;
    } else if ((opts.queueAllCurrent || before !== "failing") && messagesOn && !settings.episodes[student.id]) {
      next.outbox.unshift(makeMessage(student, latest, {
        ...settings,
        className: next.class.name
      }, stamp));
      settings.episodes[student.id] = true;
    }
    settings.status_before[student.id] = status;
  });
  const afterState = JSON.stringify({ episodes: settings.episodes, status: settings.status_before, outbox: next.outbox.length, mode: settings.mode, threshold: settings.threshold, band: settings.band });
  if (beforeState !== afterState) settings.updated_at = stamp;
  return next;
}

export function setOutboxStatus(bundle, messageId, status, now, body) {
  const next = clone(bundle);
  const message = next.outbox.find((item) => item.id === messageId);
  if (!message) throw new Error("That message is no longer in the outbox.");
  if (status !== "sent" && status !== "skipped" && status !== "queued") {
    throw new Error("That status is not available in this pilot.");
  }
  if (body != null) {
    message.body = String(body);
    message.edited = true;
  }
  message.status = status;
  message.sent_at = status === "sent" ? (now || nowIso()) : message.sent_at;
  return next;
}

export function normalizeSettings(settings, teacherId, classId) {
  const base = settings || {};
  return {
    id: base.id || uid(),
    teacher_id: base.teacher_id || teacherId,
    class_id: base.class_id || classId,
    threshold: clampThreshold(base.threshold == null ? 70 : base.threshold),
    band: clampBand(base.band == null ? 10 : base.band),
    template: base.template || DEFAULT_TEMPLATE,
    channel: ["email", "text", "both"].includes(base.channel) ? base.channel : "email",
    mode: base.mode === "approval" ? "approval" : "off",
    episodes: base.episodes && typeof base.episodes === "object" ? base.episodes : {},
    status_before: base.status_before && typeof base.status_before === "object" ? base.status_before : {},
    updated_at: base.updated_at || nowIso()
  };
}
