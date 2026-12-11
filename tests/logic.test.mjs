import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkConfig } from "../app/js/config-check.js";
import {
  approveBundle,
  bandStatus,
  boardStudents,
  newClassBundle,
  reconcileOutbox,
  setOutboxStatus,
  undoBundle
} from "../app/js/gradebook.js";
import {
  SAMPLE_QUIZ_CSV,
  SAMPLE_QUIZ_JSON,
  SAMPLE_QUIZ_PASTE,
  autoMatch,
  cellFlag,
  detectedFields,
  parseCSV,
  parsePastedText,
  parseScore,
  recordsFromJSON,
  recordsFromTable
} from "../app/js/parse.js";
import { SAMPLE_SCHOOLOGY_CSV, recordsFromSchoology, schoologyExportCsv } from "../app/js/schoology.js";
import { createSupabaseStore, createTrialStore } from "../app/js/store.js";
import { looksLikeServiceRole } from "../app/js/util.js";
import { mockClient } from "./mock-client.mjs";

function memory() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  };
}

function approvedPending(records, columns) {
  const fields = detectedFields(records);
  const { mapping } = autoMatch(fields, columns);
  return records.map((record) => {
    const cells = {};
    fields.forEach((field) => {
      const source = record.fields[field];
      if (!source) return;
      const target = mapping[field].startsWith("__new__:") ? mapping[field].slice(8) : mapping[field];
      cells[target] = { value: source.value, confidence: source.confidence, mapped: true };
    });
    return { id: record.id, decision: "approved", cells };
  });
}

test("paste, csv, and json parsers keep quiz rows", () => {
  const pasted = parsePastedText(SAMPLE_QUIZ_PASTE);
  assert.equal(pasted.records.length, 4);
  assert.equal(pasted.records[1].fields["Student Name"].value, "Liam O'Brien");
  const table = recordsFromTable(parseCSV(SAMPLE_QUIZ_CSV));
  assert.equal(table.length, 6);
  assert.equal(table[1].fields.Comments.value, "Asked to retake, was sick");
  const json = recordsFromJSON(JSON.parse(SAMPLE_QUIZ_JSON));
  assert.equal(json.length, 2);
  assert.equal(json[0].fields["student name"].value, "Grace Liu");
  assert.equal(parseScore("18/20"), 90);
  assert.equal(parseScore("14/20"), 70);
  assert.equal(parseScore("12/20"), 60);
  assert.equal(parseScore("11/20"), 55);
  assert.equal(cellFlag("Score", "ninteen", 1).type, "bad");
  assert.equal(cellFlag("Email", "grace.liu@school", 1).type, "bad");
});

test("bands use 70 and a width of 10", () => {
  assert.equal(bandStatus(90, 70, 10), "passing");
  assert.equal(bandStatus(70, 70, 10), "passing");
  assert.equal(bandStatus(60, 70, 10), "work");
  assert.equal(bandStatus(69, 70, 10), "work");
  assert.equal(bandStatus(59, 70, 10), "failing");
  assert.equal(bandStatus(55, 70, 10), "failing");
  assert.equal(bandStatus(60, 70, 0), "failing");
});

test("nothing is stored until approval, and undo uses the audit log", async () => {
  const store = createTrialStore(memory(), "teacher-1");
  const created = await store.createClass("Period 3 Biology");
  const bundle = await store.loadClass(created.id);
  assert.equal(bundle.rows.length, 0);
  const records = parsePastedText(SAMPLE_QUIZ_PASTE).records;
  const pending = approvedPending(records, bundle.sheet.columns);
  pending[3].decision = "rejected";
  const next = approveBundle(bundle, pending, {
    sourceLabel: "Pasted text",
    teacherId: "teacher-1",
    now: "2026-12-11T12:00:00.000Z"
  });
  assert.equal(next.rows.length, 3);
  assert.equal(next.rows.every((row) => row.approved_by === "teacher-1" && row.approved_at), true);
  assert.equal(next.audit[0].action, "append");
  assert.equal(next.audit[0].payload.rejected, 1);
  await store.commit(bundle, next);
  const saved = await store.loadClass(created.id);
  assert.equal(saved.rows.length, 3);
  const undone = undoBundle(saved, "2026-12-11T12:05:00.000Z");
  assert.equal(undone.rows.length, 0);
  assert.equal(undone.students.length, 0);
  assert.ok(undone.audit[0].undone_at);
  await store.commit(saved, undone);
  assert.equal((await store.loadClass(created.id)).rows.length, 0);
});

test("schoology import becomes roster rows and a gradebook export", () => {
  const parsed = recordsFromSchoology(SAMPLE_SCHOOLOGY_CSV);
  assert.equal(parsed.records.length, 6);
  assert.equal(parsed.records.some((record) => record.fields["Student Name"].value === "Points Possible"), false);
  const bundle = newClassBundle({ teacherId: "teacher-1", name: "Biology", now: "2026-12-11T12:00:00.000Z" });
  const pending = approvedPending(parsed.records, bundle.sheet.columns);
  const next = approveBundle(bundle, pending, {
    sourceLabel: "Schoology gradebook",
    teacherId: "teacher-1",
    now: "2026-12-11T12:00:00.000Z"
  });
  assert.equal(next.students.length, 3);
  assert.equal(next.students.find((student) => student.display_name === "Owen Park").unique_user_id, "S2003");
  const board = boardStudents(next);
  const owen = board.students.find((student) => student.fullName === "Owen Park");
  assert.equal(owen.history.at(-1).score, 50);
  const maya = board.students.find((student) => student.fullName === "Maya Singh");
  assert.equal(maya.history.at(-1).score, 95);
  const chris = board.students.find((student) => student.fullName === "Chris Allen");
  assert.equal(chris.history.at(-1).score, 60);
  const csv = schoologyExportCsv(next);
  const lines = csv.csv.trim().split("\n");
  assert.equal(lines[0], "Unique User ID,Quiz 1,Quiz 2");
  assert.ok(lines.some((line) => line.startsWith("S2003,14,10")));
  assert.equal(csv.missingIds, 0);
});

test("failing students are queued once and marking sent does not deliver anything", () => {
  const bundle = newClassBundle({ teacherId: "teacher-1", name: "Biology", now: "2026-12-11T12:00:00.000Z" });
  const records = parsePastedText(SAMPLE_QUIZ_PASTE).records;
  const pending = approvedPending(records, bundle.sheet.columns);
  let next = approveBundle(bundle, pending, { sourceLabel: "Pasted text", teacherId: "teacher-1", now: "2026-12-11T12:00:00.000Z" });
  next = reconcileOutbox(next, "2026-12-11T12:01:00.000Z");
  assert.equal(next.outbox.length, 0);
  next.settings.mode = "approval";
  next = reconcileOutbox(next, "2026-12-11T12:02:00.000Z", { queueAllCurrent: true });
  assert.equal(next.outbox.length, 1);
  assert.equal(next.outbox[0].student_name, "Sofia R.");
  assert.equal(next.outbox[0].status, "queued");
  assert.match(next.outbox[0].body, /Sofia/);
  const again = reconcileOutbox(next, "2026-12-11T12:03:00.000Z", { queueAllCurrent: true });
  assert.equal(again.outbox.length, 1);
  const sent = setOutboxStatus(again, again.outbox[0].id, "sent", "2026-12-11T12:04:00.000Z");
  assert.equal(sent.outbox[0].status, "sent");
  assert.equal(sent.outbox[0].sent_at, "2026-12-11T12:04:00.000Z");
  assert.equal(JSON.stringify(sent).includes("formsubmit"), false);
  assert.equal(JSON.stringify(sent).includes("mailto:"), false);
});

test("supabase store writes teacher_id and does not touch another teacher", async () => {
  const client = mockClient({
    classes: [{ id: "other-class", teacher_id: "someone-else", name: "Not yours", created_at: "2020-01-01T00:00:00.000Z" }]
  });
  const store = createSupabaseStore(client, "teacher-1");
  const created = await store.createClass("Period 3 Biology");
  assert.equal(created.teacher_id, "teacher-1");
  const loaded = await store.loadClass(created.id);
  const records = parsePastedText(SAMPLE_QUIZ_PASTE).records.slice(0, 1);
  const pending = approvedPending(records, loaded.sheet.columns);
  const approved = approveBundle(loaded, pending, {
    sourceLabel: "Pasted text",
    teacherId: "teacher-1",
    now: "2026-12-11T12:00:00.000Z"
  });
  await store.commit(loaded, approved);
  const again = await store.loadClass(created.id);
  assert.equal(again.rows.length, 1);
  assert.equal(again.rows[0].approved_by, "teacher-1");
  assert.equal(again.rows[0].teacher_id, "teacher-1");
  const listed = await store.listClasses();
  assert.equal(listed.some((item) => item.teacher_id === "someone-else"), false);
  await store.deleteAll();
  assert.equal(client.db.classes.some((item) => item.teacher_id === "teacher-1"), false);
  assert.equal(client.db.classes.some((item) => item.teacher_id === "someone-else"), true);
  assert.equal(client.db.rows.some((item) => item.teacher_id === "teacher-1"), false);
  const deletes = client.calls.filter((call) => call.op === "delete").map((call) => call.table);
  for (const table of ["outbox", "audit_log", "rows", "checkin_settings", "sheets", "students", "classes"]) {
    assert.ok(deletes.includes(table), table);
  }
});

test("config accepts the publishable key and rejects a secret key", () => {
  const config = readFileSync(new URL("../app/config.js", import.meta.url), "utf8");
  assert.match(config, /SUPABASE_ANON_KEY = "sb_publishable_/);
  const live = checkConfig();
  assert.equal(live.ok, true);
  assert.equal(live.url, "https://njsypwvrwnnhqzxwfixo.supabase.co");
  assert.match(live.key, /^sb_publishable_/);
  assert.deepEqual(checkConfig("", ""), { ok: false, reason: "blank" });
  assert.equal(checkConfig("https://example.supabase.co", "sb_secret_example").reason, "service_role");
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
  const key = header + "." + body + ".sig";
  assert.equal(looksLikeServiceRole(key), true);
  assert.equal(checkConfig("https://example.supabase.co", key).reason, "service_role");
  assert.equal(checkConfig("https://example.supabase.co", header + "." + Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url") + ".sig").ok, true);
});
