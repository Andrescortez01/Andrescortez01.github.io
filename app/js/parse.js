import { norm, uid } from "./util.js";

export const LOW_CONF = 0.75;

export const SAMPLE_OCR = [
  { label: "Full Name", value: "Jordan Hale", confidence: 0.97 },
  { label: "Email", value: "jordan.hale@haledesign.com", confidence: 0.93 },
  { label: "Phone", value: "415-555-O198", confidence: 0.52 },
  { label: "Company", value: "Hale Design Co.", confidence: 0.88 },
  { label: "Service", value: "Client portal setup", confidence: 0.81 },
  { label: "Budget", value: "$1,8OO", confidence: 0.55 },
  { label: "Preferred Start", value: "April 2027", confidence: 0.9 },
  { label: "Notes", value: "", confidence: 0.35 }
];

export const SAMPLE_QUIZ_PASTE = [
  "Student Name: Ava Martinez",
  "Email: ava.martinez@school.edu",
  "Unique User ID: S1001",
  "Quiz: Quiz 3",
  "Score: 18/20",
  "Submitted At: 2026-12-02 09:14",
  "",
  "---",
  "",
  "Student Name: Liam O'Brien",
  "Email: liam.obrien@school.edu",
  "Unique User ID: S1002",
  "Quiz: Quiz 3",
  "Score: 14/20",
  "Submitted At: 2026-12-02 09:16",
  "Comments: Asked to retake, was sick",
  "",
  "Student Name: Noah Kim",
  "Email: noah.kim@school.edu",
  "Unique User ID: S1003",
  "Quiz: Quiz 3",
  "Score: 12/20",
  "Submitted At: 2026-12-02 09:21",
  "",
  "Student Name: Sofia Rossi",
  "Email: sofia.rossi@school.edu",
  "Unique User ID: S1004",
  "Quiz: Quiz 3",
  "Score: 11/20",
  "Submitted At: 2026-12-02 09:30"
].join("\n");

export const SAMPLE_QUIZ_CSV = [
  "Student Name,Email,Unique User ID,Quiz,Score,Submitted At,Comments",
  "Ava Martinez,ava.martinez@school.edu,S1001,Quiz 3,18/20,2026-12-02 09:14,",
  'Liam O\'Brien,liam.obrien@school.edu,S1002,Quiz 3,14/20,2026-12-02 09:16,"Asked to retake, was sick"',
  "Noah Kim,noah.kim@school.edu,S1003,Quiz 3,12/20,2026-12-02 09:21,",
  "Sofia Rossi,sofia.rossi@school.edu,S1004,Quiz 3,11/20,2026-12-02 09:30,",
  "Ethan Brooks,ethan.brooks@school.edu,S1005,Quiz 3,,2026-12-02 09:33,Not graded yet",
  "Grace Liu,grace.liu@school,S1006,Quiz 3,ninteen,2026-12-02 09:40,Score looks mistyped"
].join("\n");

export const SAMPLE_QUIZ_JSON = JSON.stringify({
  submissions: [
    { student: { name: "Grace Liu", email: "grace.liu@school.edu" }, quiz: "Quiz 3", score: "17/20", submitted_at: "2026-12-02 09:40", unique_user_id: "S1006" },
    { student: { name: "Daniel Cruz", email: "daniel.cruz@school.edu" }, quiz: "Quiz 3", score: "", submitted_at: "2026-12-02 09:44", unique_user_id: "S1007" }
  ]
}, null, 2);

export function parsePastedText(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let current = [];
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (trimmed === "" || /^[-=_*]{3,}$/.test(trimmed)) {
      if (current.length) {
        blocks.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  });
  if (current.length) blocks.push(current);

  const records = [];
  let skipped = 0;
  blocks.forEach((block) => {
    const fields = {};
    const order = [];
    let lastLabel = null;
    block.forEach((line) => {
      let match = line.match(/^\s*([^:：\t]{1,80}?)\s*[:：]\s*(.*)$/);
      if (!match && line.indexOf("\t") > 0) {
        const parts = line.split("\t");
        match = [line, parts[0], parts.slice(1).join(" ")];
      }
      if (match && match[1].trim()) {
        const label = match[1].trim().replace(/^[-*•]\s*/, "");
        const value = match[2].trim();
        if (!(label in fields)) {
          fields[label] = { value, confidence: 1 };
          order.push(label);
        } else if (value) {
          fields[label].value = fields[label].value ? fields[label].value + "; " + value : value;
        }
        lastLabel = label;
      } else if (lastLabel) {
        fields[lastLabel].value = (fields[lastLabel].value ? fields[lastLabel].value + " " : "") + line.trim();
      } else {
        skipped += 1;
      }
    });
    if (order.length) records.push({ id: uid(), fields });
  });
  return { records, skipped };
}

export function detectDelimiter(text) {
  const firstLine = String(text || "").split(/\r?\n/)[0] || "";
  const counts = {
    ",": (firstLine.match(/,/g) || []).length,
    ";": (firstLine.match(/;/g) || []).length,
    "\t": (firstLine.match(/\t/g) || []).length
  };
  let best = ",";
  let bestN = counts[","];
  Object.keys(counts).forEach((delimiter) => {
    if (counts[delimiter] > bestN) {
      best = delimiter;
      bestN = counts[delimiter];
    }
  });
  return best;
}

export function parseCSV(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const delim = detectDelimiter(src);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => String(value).trim() !== ""));
}

export function uniqueHeaders(headers) {
  const seen = {};
  return headers.map((header, index) => {
    let name = String(header == null ? "" : header).trim() || ("Column " + (index + 1));
    const key = norm(name);
    if (seen[key]) {
      seen[key] += 1;
      name = name + " (" + seen[key] + ")";
    } else {
      seen[key] = 1;
    }
    return name;
  });
}

export function recordsFromTable(rows) {
  if (!rows.length) return [];
  const headers = uniqueHeaders(rows[0]);
  return rows.slice(1).map((cells) => {
    const fields = {};
    headers.forEach((header, index) => {
      fields[header] = { value: String(cells[index] == null ? "" : cells[index]).trim(), confidence: 1 };
    });
    return { id: uid(), fields };
  }).filter((record) => Object.values(record.fields).some((cell) => cell.value !== ""));
}

function flattenObject(obj, prefix, out) {
  const target = out || {};
  Object.keys(obj || {}).forEach((key) => {
    const value = obj[key];
    const nextKey = prefix ? prefix + " " + key : key;
    if (value && typeof value === "object" && !Array.isArray(value)) flattenObject(value, nextKey, target);
    else if (Array.isArray(value)) {
      target[nextKey] = value.map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item))).join(", ");
    } else {
      target[nextKey] = value == null ? "" : String(value);
    }
  });
  return target;
}

export function recordsFromJSON(data) {
  if (Array.isArray(data)) {
    if (data.length && Array.isArray(data[0])) return recordsFromTable(data);
    return data.map((item) => {
      const flat = item && typeof item === "object" ? flattenObject(item) : { value: item == null ? "" : String(item) };
      const fields = {};
      Object.keys(flat).forEach((key) => {
        fields[key] = { value: String(flat[key]).trim(), confidence: 1 };
      });
      return { id: uid(), fields };
    });
  }
  if (data && typeof data === "object") {
    const keys = Object.keys(data);
    for (let i = 0; i < keys.length; i += 1) {
      if (Array.isArray(data[keys[i]])) return recordsFromJSON(data[keys[i]]);
    }
    return recordsFromJSON([data]);
  }
  throw new Error("JSON should be a list of rows, or an object that contains one.");
}

export function detectedFields(records) {
  const seen = {};
  const out = [];
  (records || []).forEach((record) => {
    Object.keys(record.fields || {}).forEach((key) => {
      if (!seen[key]) {
        seen[key] = true;
        out.push(key);
      }
    });
  });
  return out;
}

const SYNONYMS = [
  ["fullname", "name", "studentname", "student", "pupil", "clientname", "yourname"],
  ["email", "emailaddress", "mail", "contactemail"],
  ["uniqueuserid", "uniqueid", "schooluid", "studentid", "userid"],
  ["phone", "phonenumber", "telephone", "mobile", "tel", "cell"],
  ["notes", "comments", "comment", "message", "additionalnotes", "details"],
  ["submittedat", "submitted", "timestamp", "date", "submissiondate"],
  ["quiz", "quizname", "assignment", "test", "assessment"],
  ["score", "grade", "percent", "percentage", "marks"]
];

function synonymGroup(name) {
  const key = norm(name);
  for (let i = 0; i < SYNONYMS.length; i += 1) {
    if (SYNONYMS[i].indexOf(key) >= 0) return i;
  }
  return -1;
}

export function findColumnFor(field, columns, used) {
  const taken = used || {};
  const exact = norm(field);
  for (let i = 0; i < columns.length; i += 1) {
    if (!taken[columns[i]] && norm(columns[i]) === exact) return columns[i];
  }
  const segments = String(field).split(/[.\s_]+/);
  const tail = norm(segments[segments.length - 1]);
  for (let i = 0; i < columns.length; i += 1) {
    if (!taken[columns[i]] && tail && norm(columns[i]) === tail) return columns[i];
  }
  let group = synonymGroup(field);
  if (group < 0 && segments.length > 1) group = synonymGroup(segments.slice(-2).join(""));
  if (group >= 0) {
    for (let i = 0; i < columns.length; i += 1) {
      if (!taken[columns[i]] && synonymGroup(columns[i]) === group) return columns[i];
    }
  }
  return null;
}

export function autoMatch(fields, columns) {
  const mapping = {};
  const origin = {};
  const used = {};
  fields.forEach((field) => {
    const column = findColumnFor(field, columns, used);
    if (column) {
      mapping[field] = column;
      used[column] = true;
    } else {
      mapping[field] = "__new__:" + field;
    }
    origin[field] = "auto";
  });
  return { mapping, origin };
}

export function targetColumn(field, mapping) {
  const value = mapping ? mapping[field] : "";
  if (!value || value === "__ignore__") return null;
  if (String(value).indexOf("__new__:") === 0) return String(value).slice(8);
  return value;
}

export function duplicateTargets(fields, mapping) {
  const counts = {};
  fields.forEach((field) => {
    const target = targetColumn(field, mapping);
    if (!target) return;
    counts[target] = (counts[target] || 0) + 1;
  });
  return Object.keys(counts).filter((name) => counts[name] > 1);
}

function isEmailField(name) { return /e-?mail/i.test(name); }
function isScoreField(name) { return /score|grade|points|marks|percent/i.test(name); }
function isPhoneField(name) { return /phone|mobile|cell|^tel/i.test(name); }
function isMoneyField(name) { return /budget|price|amount|cost/i.test(name); }

export function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || "").trim());
}
function validScore(value) {
  return /^\s*\d+(\.\d+)?\s*(%|\/\s*\d+(\.\d+)?)?\s*$/.test(String(value || ""));
}
function validPhone(value) {
  const text = String(value || "");
  return !/[a-z]/i.test(text) && text.replace(/\D/g, "").length >= 7;
}
function validMoney(value) {
  const text = String(value || "");
  return /^[^a-z]*\d[\d,]*(\.\d+)?[^a-z]*$/i.test(text) && !/[a-z]/i.test(text.replace(/usd|eur|gbp/ig, ""));
}

export function cellFlag(column, value, confidence) {
  const text = String(value == null ? "" : value).trim();
  const low = confidence != null && confidence < LOW_CONF;
  const lowText = "Low confidence (" + Math.round((confidence || 0) * 100) + "%)";
  if (text === "") return { type: "empty", text: low ? "Empty · " + lowText : "Empty" };
  let bad = "";
  if (isEmailField(column) && !validEmail(text)) bad = "Invalid email";
  else if (isScoreField(column) && !validScore(text)) bad = "Not a number";
  else if (isPhoneField(column) && !validPhone(text)) bad = "Check the phone number";
  else if (isMoneyField(column) && !validMoney(text)) bad = "Check the amount";
  if (bad) return { type: "bad", text: low ? bad + " · " + lowText : bad };
  if (low) return { type: "low", text: lowText };
  return { type: "", text: "" };
}

export function isTimestampColumn(name) {
  return /^(submitted|submitted at|timestamp|date submitted|received)$/i.test(String(name).trim());
}

export function parseScore(value) {
  const text = String(value == null ? "" : value).trim();
  const fraction = text.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fraction && Number(fraction[2]) > 0) {
    return Math.round((Number(fraction[1]) / Number(fraction[2])) * 1000) / 10;
  }
  const percent = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (percent) return Number(percent[1]);
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return null;
}

export function schoologyPoints(value) {
  const text = String(value == null ? "" : value).trim();
  const fraction = text.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fraction) return fraction[1];
  const percent = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (percent) return percent[1];
  if (/^\d+(?:\.\d+)?$/.test(text)) return text;
  return "";
}

export function fieldValue(data, pattern) {
  const keys = Object.keys(data || {});
  for (let i = 0; i < keys.length; i += 1) {
    if (pattern.test(keys[i]) && String(data[keys[i]] ?? "").trim() !== "") return String(data[keys[i]]).trim();
  }
  return "";
}
