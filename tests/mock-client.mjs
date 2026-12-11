function run(db, ctx) {
  const table = db[ctx.table] || (db[ctx.table] = []);
  const match = (row) => ctx.filters.every(([op, col, val]) => {
    if (op === "eq") return row[col] === val;
    if (op === "in") return val.includes(row[col]);
    return true;
  });
  if (ctx.op === "insert") {
    const rows = ctx.payload.map((row) => ({ ...row }));
    rows.forEach((row) => table.push(row));
    return { data: rows, error: null };
  }
  if (ctx.op === "upsert") {
    const rows = ctx.payload.map((row) => ({ ...row }));
    const conflict = ctx.onConflict || "id";
    const saved = rows.map((row) => {
      const existing = table.find((item) => item[conflict] === row[conflict]);
      if (existing) {
        Object.assign(existing, row);
        return existing;
      }
      table.push(row);
      return row;
    });
    return { data: saved, error: null };
  }
  if (ctx.op === "update") {
    const saved = [];
    table.forEach((row) => {
      if (!match(row)) return;
      Object.assign(row, ctx.payload);
      saved.push(row);
    });
    return { data: saved, error: null };
  }
  if (ctx.op === "delete") {
    const removed = [];
    for (let i = table.length - 1; i >= 0; i -= 1) {
      if (match(table[i])) removed.push(table.splice(i, 1)[0]);
    }
    return { data: removed, error: null };
  }
  let data = table.filter(match).map((row) => ({ ...row }));
  if (ctx.orderCol) {
    const dir = ctx.ascending === false ? -1 : 1;
    data.sort((a, b) => String(a[ctx.orderCol]).localeCompare(String(b[ctx.orderCol])) * dir);
  }
  return { data, error: null };
}

export function mockClient(seed) {
  const db = {};
  Object.keys(seed || {}).forEach((table) => {
    db[table] = (seed[table] || []).map((row) => ({ ...row }));
  });
  const calls = [];
  function from(table) {
    const ctx = { table, filters: [], op: null, payload: null, orderCol: null, ascending: true, onConflict: "id" };
    let result = null;
    const api = {
      select() { ctx.op = ctx.op || "select"; return api; },
      insert(rows) {
        ctx.op = "insert";
        ctx.payload = Array.isArray(rows) ? rows : [rows];
        calls.push({ op: "insert", table, rows: ctx.payload });
        return api;
      },
      upsert(rows, opts) {
        ctx.op = "upsert";
        ctx.payload = Array.isArray(rows) ? rows : [rows];
        ctx.onConflict = opts && opts.onConflict ? opts.onConflict : "id";
        calls.push({ op: "upsert", table, rows: ctx.payload });
        return api;
      },
      update(payload) {
        ctx.op = "update";
        ctx.payload = payload;
        calls.push({ op: "update", table, payload });
        return api;
      },
      delete() {
        ctx.op = "delete";
        calls.push({ op: "delete", table, filters: ctx.filters });
        return api;
      },
      eq(col, val) { ctx.filters.push(["eq", col, val]); return api; },
      in(col, val) { ctx.filters.push(["in", col, val]); return api; },
      order(col, opts) {
        ctx.orderCol = col;
        ctx.ascending = !opts || opts.ascending !== false;
        return api;
      },
      maybeSingle() {
        const res = api._run();
        if (res.error) return Promise.resolve(res);
        if (!res.data.length) return Promise.resolve({ data: null, error: null });
        if (res.data.length > 1) return Promise.resolve({ data: null, error: { message: "multiple rows" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      single() {
        const res = api._run();
        if (res.error) return Promise.resolve(res);
        if (res.data.length !== 1) return Promise.resolve({ data: null, error: { message: "expected one row" } });
        return Promise.resolve({ data: res.data[0], error: null });
      },
      _run() {
        if (!result) result = run(db, ctx);
        return result;
      },
      then(resolve, reject) {
        return Promise.resolve(api._run()).then(resolve, reject);
      }
    };
    return api;
  }
  return { from, db, calls };
}
