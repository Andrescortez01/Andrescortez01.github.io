import { csvCell, uid } from "./util.js";
import { fieldValue, parseCSV, schoologyPoints } from "./parse.js";

export const SAMPLE_SCHOOLOGY_CSV = [
  "First Name,Last Name,Email,Unique User ID,Quiz 1,Quiz 2",
  "Points Possible,,,,20,20",
  "Maya,Singh,maya.singh@school.edu,S2001,18,19",
  "Chris,Allen,chris.allen@school.edu,S2002,16,12",
  "Owen,Park,owen.park@school.edu,S2003,14,10"
].join("\n");

const IDENTITY = /^(first name|preferred first name|last name|middle name|full name|student name|name|username|email|e-mail|unique user id|unique id|school uid|schoology user id|user id|student id|grade level|section|source|points)$/i;

function formatPercent(value) {
  const rounded = Math.round(Number(value) * 10) / 10;
  if (!Number.isFinite(rounded)) return "";
  return (Number.isInteger(rounded) ? String(rounded) : String(rounded)) + "%";
}

function interpretCell(raw, max) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (text.includes("/") || /%$/.test(text)) {
    return { score: text, points: schoologyPoints(text) };
  }
  const numeric = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return { score: text, points: "" };
  if (max > 0) return { score: formatPercent((numeric / max) * 100), points: String(numeric) };
  return { score: String(numeric), points: String(numeric) };
}

function isPointsRow(row) {
  return row.some((cell) => /^points(\s+possible)?$/i.test(String(cell || "").trim()));
}

function cell(row, index) {
  if (index < 0) return "";
  return String(row[index] == null ? "" : row[index]).trim();
}

export function recordsFromSchoology(text) {
  const table = parseCSV(text);
  if (table.length < 2) {
    return { records: [], warnings: ["That file needs a header row and at least one student."] };
  }
  const headers = table[0].map((header) => String(header || "").trim());
  const indexOf = (pattern) => headers.findIndex((header) => pattern.test(header));
  const firstIdx = indexOf(/^first name$|preferred first name/i);
  const lastIdx = indexOf(/^last name$/i);
  const nameIdx = indexOf(/^student name$|^full name$|^name$/i);
  const emailIdx = indexOf(/e-?mail/i);
  let uidIdx = indexOf(/unique\s*user\s*id|^unique\s*id$|school\s*uid/i);
  const usernameIdx = indexOf(/^username$/i);
  const warnings = [];
  if (uidIdx < 0 && usernameIdx >= 0) {
    uidIdx = usernameIdx;
    warnings.push("No Unique User ID column was found. Username was used instead. Schoology import works best with Unique User ID.");
  }
  if (uidIdx < 0 && emailIdx < 0 && nameIdx < 0 && firstIdx < 0) {
    return { records: [], warnings: ["Could not find a student column. Expected Unique User ID, Email, or a name column."] };
  }

  const assignmentCols = headers
    .map((header, index) => ({ header, index }))
    .filter((col) => col.header && !IDENTITY.test(col.header));

  let start = 1;
  const maxes = {};
  if (table[1] && isPointsRow(table[1])) {
    assignmentCols.forEach((col) => {
      const max = Number(String(table[1][col.index] || "").trim());
      if (max > 0) maxes[col.header] = max;
    });
    start = 2;
  }

  const records = [];
  for (let r = start; r < table.length; r += 1) {
    const row = table[r];
    if (isPointsRow(row)) continue;
    const first = cell(row, firstIdx);
    const last = cell(row, lastIdx);
    const full = cell(row, nameIdx) || [first, last].filter(Boolean).join(" ");
    const email = cell(row, emailIdx);
    const uniqueId = cell(row, uidIdx);
    if (!full && !email && !uniqueId) continue;

    const base = {
      "Student Name": full,
      "Email": email,
      "Unique User ID": uniqueId
    };
    const scores = [];
    assignmentCols.forEach((col) => {
      const interpreted = interpretCell(row[col.index], maxes[col.header] || 0);
      if (!interpreted) return;
      scores.push({ assignment: col.header, ...interpreted });
    });

    const pushRecord = (extra) => {
      const fields = {};
      const data = { ...base, ...extra };
      Object.keys(data).forEach((key) => {
        if (data[key] == null || data[key] === "") return;
        fields[key] = { value: String(data[key]), confidence: 1 };
      });
      records.push({ id: uid(), fields });
    };

    if (!scores.length) pushRecord({});
    else scores.forEach((score) => pushRecord({
      Assignment: score.assignment,
      Score: score.score,
      Points: score.points
    }));
  }

  if (!records.length) warnings.push("No students were found under the header row.");
  return { records, warnings };
}

function assignmentCells(data) {
  const explicitScore = fieldValue(data, /^score$|^grade$|^percent$|^percentage$/i);
  const explicitPoints = fieldValue(data, /^points$/i);
  const assignment = fieldValue(data, /^assignment$|^quiz$|^test$|^assessment$/i)
    || fieldValue(data, /assignment|quiz|assessment|\btest\b/i);
  if (explicitScore || explicitPoints) {
    const points = explicitPoints || schoologyPoints(explicitScore);
    if (!points) return [];
    return [{ assignment: assignment || "Score", points }];
  }
  const cells = [];
  Object.keys(data || {}).forEach((key) => {
    if (IDENTITY.test(key) || /comment|note|submitted|date|timestamp|source/i.test(key)) return;
    const points = schoologyPoints(data[key]);
    if (!points) return;
    cells.push({ assignment: key, points });
  });
  return cells;
}

export function schoologyExportCsv(bundle) {
  const students = (bundle.students || []).slice().sort((a, b) => {
    return String(a.display_name || "").localeCompare(String(b.display_name || ""));
  });
  const studentById = new Map(students.map((student) => [student.id, student]));
  const assignmentOrder = [];
  const seen = new Set();
  const latest = new Map();

  (bundle.rows || []).forEach((row) => {
    assignmentCells(row.data || {}).forEach((cellInfo) => {
      if (!seen.has(cellInfo.assignment)) {
        seen.add(cellInfo.assignment);
        assignmentOrder.push(cellInfo.assignment);
      }
      const student = studentById.get(row.student_id);
      const uniqueId = student ? (student.unique_user_id || "") : fieldValue(row.data, /unique[\s_]*user[\s_]*id|^unique[\s_]*id$/i);
      const name = student ? student.display_name : fieldValue(row.data, /student\s*name|^name$/i);
      const key = (row.student_id || "row:" + name) + "|" + cellInfo.assignment;
      const prev = latest.get(key);
      if (!prev || String(row.created_at || "") >= String(prev.created_at || "")) {
        latest.set(key, {
          uniqueId,
          name: name || "Student",
          studentId: row.student_id || "",
          assignment: cellInfo.assignment,
          points: cellInfo.points,
          created_at: row.created_at || ""
        });
      }
    });
  });

  const rowMap = new Map();
  latest.forEach((item) => {
    const id = item.studentId || "name:" + item.name;
    if (!rowMap.has(id)) rowMap.set(id, { uniqueId: item.uniqueId, name: item.name, scores: {} });
    rowMap.get(id).scores[item.assignment] = item.points;
    if (item.uniqueId) rowMap.get(id).uniqueId = item.uniqueId;
  });

  const exported = [...rowMap.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const missingIds = exported.filter((row) => !row.uniqueId).length;
  const header = ["Unique User ID", ...assignmentOrder];
  const lines = [header.map(csvCell).join(",")];
  exported.forEach((row) => {
    lines.push([row.uniqueId, ...assignmentOrder.map((name) => row.scores[name] || "")].map(csvCell).join(","));
  });
  return {
    csv: lines.join("\n") + "\n",
    studentCount: exported.length,
    assignmentCount: assignmentOrder.length,
    missingIds
  };
}

export function exportFilename(className) {
  const safe = String(className || "class").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "class";
  return safe + "-schoology.csv";
}
