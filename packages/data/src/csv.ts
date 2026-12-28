/** Minimal RFC 4180 reader: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, BOM. */
export function* csvRows(text: string): Generator<string[]> {
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") {
      row.push(field);
      if (row.length > 1 || row[0] !== "") yield row;
      row = []; field = "";
    } else if (c !== "\r") field += c;
  }
  if (quoted) throw new Error("CSV ends inside a quoted field");
  if (field !== "" || row.length) { row.push(field); yield row; }
}

/** Rows keyed by header. Throws if a required column is absent. */
export function* csvRecords<K extends string>(text: string, required: readonly K[]): Generator<Record<K, string> & Record<string, string>> {
  const rows = csvRows(text);
  const first = rows.next();
  const header = first.done ? [] : first.value.map((h) => h.trim());
  for (const column of required) {
    if (!header.includes(column)) throw new Error(`CSV is missing column "${column}" (has: ${header.join(",")})`);
  }
  for (const row of rows) {
    yield Object.fromEntries(header.map((h, i) => [h, (row[i] ?? "").trim()])) as Record<K, string> & Record<string, string>;
  }
}
