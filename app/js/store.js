import { newClassBundle, normalizeSettings } from "./gradebook.js";
import { nowIso } from "./util.js";

const TRIAL_KEY = "teacherApp.trial.v1";
const TABLES = ["classes", "students", "sheets", "rows", "audit_log", "checkin_settings", "outbox"];

function emptyDb() {
  return {
    classes: [],
    students: [],
    sheets: [],
    rows: [],
    audit_log: [],
    checkin_settings: [],
    outbox: []
  };
}

function readDb(storage) {
  try {
    const raw = storage.getItem(TRIAL_KEY);
    if (!raw) return emptyDb();
    const parsed = JSON.parse(raw);
    const db = emptyDb();
    TABLES.forEach((table) => {
      db[table] = Array.isArray(parsed[table]) ? parsed[table] : [];
    });
    return db;
  } catch (err) {
    return emptyDb();
  }
}

function writeDb(storage, db) {
  storage.setItem(TRIAL_KEY, JSON.stringify(db));
}

function bundleFrom(db, classId, teacherId) {
  const cls = db.classes.find((item) => item.id === classId);
  if (!cls) return null;
  const sheet = db.sheets.find((item) => item.class_id === classId);
  if (!sheet) return null;
  const settingsRow = db.checkin_settings.find((item) => item.class_id === classId);
  const rows = db.rows.filter((item) => item.sheet_id === sheet.id)
    .slice()
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const audit = db.audit_log.filter((item) => item.class_id === classId)
    .slice()
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const outbox = db.outbox.filter((item) => item.class_id === classId)
    .slice()
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return {
    class: cls,
    sheet,
    settings: normalizeSettings(settingsRow, teacherId, classId),
    students: db.students.filter((item) => item.class_id === classId),
    rows,
    audit,
    outbox
  };
}

function replaceClass(db, bundle) {
  const classId = bundle.class.id;
  const sheetId = bundle.sheet.id;
  db.classes = db.classes.filter((item) => item.id !== classId).concat([bundle.class]);
  db.students = db.students.filter((item) => item.class_id !== classId).concat(bundle.students);
  db.sheets = db.sheets.filter((item) => item.class_id !== classId).concat([bundle.sheet]);
  db.rows = db.rows.filter((item) => item.sheet_id !== sheetId).concat(bundle.rows);
  db.audit_log = db.audit_log.filter((item) => item.class_id !== classId).concat(bundle.audit);
  db.checkin_settings = db.checkin_settings.filter((item) => item.class_id !== classId).concat([bundle.settings]);
  db.outbox = db.outbox.filter((item) => item.class_id !== classId).concat(bundle.outbox);
}

export function createTrialStore(storage, teacherId = "local-trial") {
  const box = storage || globalThis.localStorage;
  return {
    mode: "trial",
    teacherId,
    async listClasses() {
      const db = readDb(box);
      return db.classes
        .filter((item) => item.teacher_id === teacherId)
        .slice()
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .map((item) => ({
          ...item,
          studentCount: db.students.filter((student) => student.class_id === item.id).length
        }));
    },
    async createClass(name) {
      const bundle = newClassBundle({ teacherId, name, now: nowIso() });
      const db = readDb(box);
      replaceClass(db, bundle);
      writeDb(box, db);
      return bundle.class;
    },
    async loadClass(classId) {
      return bundleFrom(readDb(box), classId, teacherId);
    },
    async commit(_before, after) {
      const db = readDb(box);
      replaceClass(db, after);
      writeDb(box, db);
    },
    async deleteClass(classId) {
      const db = readDb(box);
      const sheet = db.sheets.find((item) => item.class_id === classId);
      db.classes = db.classes.filter((item) => item.id !== classId);
      db.students = db.students.filter((item) => item.class_id !== classId);
      db.sheets = db.sheets.filter((item) => item.class_id !== classId);
      db.rows = db.rows.filter((item) => !sheet || item.sheet_id !== sheet.id);
      db.audit_log = db.audit_log.filter((item) => item.class_id !== classId);
      db.checkin_settings = db.checkin_settings.filter((item) => item.class_id !== classId);
      db.outbox = db.outbox.filter((item) => item.class_id !== classId);
      writeDb(box, db);
    },
    async deleteAll() {
      const db = readDb(box);
      TABLES.forEach((table) => {
        db[table] = db[table].filter((item) => item.teacher_id !== teacherId);
      });
      writeDb(box, db);
    }
  };
}

function unwrap(result) {
  if (!result) throw new Error("The database did not respond.");
  if (result.error) throw new Error(result.error.message || "The database request failed.");
  return result.data;
}

function only(row, keys) {
  const out = {};
  keys.forEach((key) => {
    if (row[key] !== undefined) out[key] = row[key];
  });
  return out;
}

const CLASS_KEYS = ["id", "teacher_id", "name", "created_at"];
const STUDENT_KEYS = ["id", "teacher_id", "class_id", "unique_user_id", "first_name", "last_name", "email", "display_name", "created_at"];
const SHEET_KEYS = ["id", "teacher_id", "class_id", "name", "columns", "created_at", "updated_at"];
const ROW_KEYS = ["id", "teacher_id", "sheet_id", "student_id", "data", "approved_at", "approved_by", "source", "batch_id", "created_at"];
const AUDIT_KEYS = ["id", "teacher_id", "class_id", "sheet_id", "action", "payload", "undone_at", "created_at"];
const SETTINGS_KEYS = ["id", "teacher_id", "class_id", "threshold", "band", "template", "channel", "mode", "episodes", "status_before", "updated_at"];
const OUTBOX_KEYS = ["id", "teacher_id", "class_id", "student_id", "student_name", "channel", "assignment", "score", "body", "status", "edited", "created_at", "sent_at"];

function diffById(before, after) {
  const prior = new Map((before || []).map((item) => [item.id, item]));
  const next = new Map((after || []).map((item) => [item.id, item]));
  const insert = [];
  const update = [];
  const remove = [];
  next.forEach((row, id) => {
    if (!prior.has(id)) insert.push(row);
    else if (JSON.stringify(prior.get(id)) !== JSON.stringify(row)) update.push(row);
  });
  prior.forEach((row, id) => {
    if (!next.has(id)) remove.push(row);
  });
  return { insert, update, remove };
}

async function insertRows(client, table, rows, keys) {
  if (!rows.length) return;
  unwrap(await client.from(table).insert(rows.map((row) => only(row, keys))).select("*"));
}

async function updateRows(client, table, rows, keys, teacherId) {
  for (let i = 0; i < rows.length; i += 1) {
    unwrap(await client.from(table).update(only(rows[i], keys)).eq("id", rows[i].id).eq("teacher_id", teacherId));
  }
}

async function deleteIds(client, table, rows, teacherId) {
  if (!rows.length) return;
  unwrap(await client.from(table).delete().in("id", rows.map((row) => row.id)).eq("teacher_id", teacherId));
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function coerceBundle(cls, sheet, students, rows, audit, settings, outbox, teacherId) {
  const sheetRow = { ...sheet, columns: Array.isArray(sheet.columns) ? sheet.columns : [] };
  return {
    class: cls,
    sheet: sheetRow,
    settings: normalizeSettings(settings, teacherId, cls.id),
    students: asArray(students),
    rows: asArray(rows).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
    audit: asArray(audit).slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
    outbox: asArray(outbox).map((item) => ({
      ...item,
      score: item.score == null || item.score === "" ? null : Number(item.score)
    })).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  };
}

export function createSupabaseStore(client, teacherId) {
  if (!teacherId) throw new Error("Sign in before saving.");
  return {
    mode: "cloud",
    teacherId,
    async listClasses() {
      const classes = asArray(unwrap(await client.from("classes").select("*").eq("teacher_id", teacherId).order("created_at", { ascending: true })));
      const students = asArray(unwrap(await client.from("students").select("class_id,teacher_id").eq("teacher_id", teacherId)));
      return classes.map((item) => ({
        ...item,
        studentCount: students.filter((student) => student.class_id === item.id).length
      }));
    },
    async createClass(name) {
      const bundle = newClassBundle({ teacherId, name, now: nowIso() });
      unwrap(await client.from("classes").insert(only(bundle.class, CLASS_KEYS)).select("*").single());
      try {
        unwrap(await client.from("sheets").insert(only(bundle.sheet, SHEET_KEYS)).select("*").single());
        unwrap(await client.from("checkin_settings").insert(only(bundle.settings, SETTINGS_KEYS)).select("*").single());
      } catch (err) {
        try { await client.from("classes").delete().eq("id", bundle.class.id).eq("teacher_id", teacherId); } catch (ignore) { /* best effort */ }
        throw err;
      }
      return bundle.class;
    },
    async loadClass(classId) {
      const cls = unwrap(await client.from("classes").select("*").eq("id", classId).eq("teacher_id", teacherId).maybeSingle());
      if (!cls) return null;
      const sheet = unwrap(await client.from("sheets").select("*").eq("class_id", classId).eq("teacher_id", teacherId).maybeSingle());
      if (!sheet) throw new Error("This class has no sheet yet.");
      const [students, rows, audit, settings, outbox] = await Promise.all([
        client.from("students").select("*").eq("class_id", classId).eq("teacher_id", teacherId),
        client.from("rows").select("*").eq("sheet_id", sheet.id).eq("teacher_id", teacherId).order("created_at", { ascending: true }),
        client.from("audit_log").select("*").eq("class_id", classId).eq("teacher_id", teacherId).order("created_at", { ascending: false }),
        client.from("checkin_settings").select("*").eq("class_id", classId).eq("teacher_id", teacherId).maybeSingle(),
        client.from("outbox").select("*").eq("class_id", classId).eq("teacher_id", teacherId).order("created_at", { ascending: false })
      ]);
      return coerceBundle(cls, sheet, unwrap(students), unwrap(rows), unwrap(audit), unwrap(settings), unwrap(outbox), teacherId);
    },
    async commit(before, after) {
      const students = diffById(before.students, after.students);
      const rows = diffById(before.rows, after.rows);
      const audit = diffById(before.audit, after.audit);
      const messages = diffById(before.outbox, after.outbox);
      await insertRows(client, "students", students.insert, STUDENT_KEYS);
      await updateRows(client, "students", students.update, STUDENT_KEYS, teacherId);
      if (before.class.name !== after.class.name) {
        unwrap(await client.from("classes").update(only(after.class, CLASS_KEYS)).eq("id", after.class.id).eq("teacher_id", teacherId));
      }
      if (JSON.stringify(before.sheet) !== JSON.stringify(after.sheet)) {
        unwrap(await client.from("sheets").update(only(after.sheet, SHEET_KEYS)).eq("id", after.sheet.id).eq("teacher_id", teacherId));
      }
      await insertRows(client, "rows", rows.insert, ROW_KEYS);
      await updateRows(client, "rows", rows.update, ROW_KEYS, teacherId);
      await deleteIds(client, "rows", rows.remove, teacherId);
      await insertRows(client, "audit_log", audit.insert, AUDIT_KEYS);
      await updateRows(client, "audit_log", audit.update, AUDIT_KEYS, teacherId);
      if (JSON.stringify(before.settings) !== JSON.stringify(after.settings)) {
        unwrap(await client.from("checkin_settings").upsert(only(after.settings, SETTINGS_KEYS), { onConflict: "class_id" }).select("*").maybeSingle());
      }
      await insertRows(client, "outbox", messages.insert, OUTBOX_KEYS);
      await updateRows(client, "outbox", messages.update, OUTBOX_KEYS, teacherId);
      await deleteIds(client, "outbox", messages.remove, teacherId);
      await deleteIds(client, "students", students.remove, teacherId);
    },
    async deleteClass(classId) {
      const sheet = unwrap(await client.from("sheets").select("id").eq("class_id", classId).eq("teacher_id", teacherId).maybeSingle());
      unwrap(await client.from("outbox").delete().eq("class_id", classId).eq("teacher_id", teacherId));
      unwrap(await client.from("audit_log").delete().eq("class_id", classId).eq("teacher_id", teacherId));
      if (sheet && sheet.id) unwrap(await client.from("rows").delete().eq("sheet_id", sheet.id).eq("teacher_id", teacherId));
      unwrap(await client.from("checkin_settings").delete().eq("class_id", classId).eq("teacher_id", teacherId));
      if (sheet && sheet.id) unwrap(await client.from("sheets").delete().eq("id", sheet.id).eq("teacher_id", teacherId));
      unwrap(await client.from("students").delete().eq("class_id", classId).eq("teacher_id", teacherId));
      unwrap(await client.from("classes").delete().eq("id", classId).eq("teacher_id", teacherId));
    },
    async deleteAll() {
      for (const table of ["outbox", "audit_log", "rows", "checkin_settings", "sheets", "students", "classes"]) {
        unwrap(await client.from(table).delete().eq("teacher_id", teacherId));
      }
    }
  };
}
