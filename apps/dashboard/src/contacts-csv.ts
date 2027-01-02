import { type ContactInput, contactInput } from "@sendock/contracts";
import type { MarketingResult } from "@sendock/contracts";
type Contact = NonNullable<MarketingResult["contacts"]>[number];

export const columns = [
  "email",
  "firstName",
  "lastName",
  "tags",
  "properties",
  "metadata",
  "status",
  "createdAt",
];
// Preserve commas, line breaks and escaped quotes inside quoted cells.
function* records(text: string) {
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw new Error(`Line ${start}: unclosed quote.`);
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        cell += c;
        if (c === "\n") line++;
      }
    } else if (c === "," || c === "\n" || c === "\r" || c === undefined) {
      row.push(cell);
      cell = "";
      closed = false;
      if (row.length > columns.length) throw new Error(`Line ${start}: too many columns.`);
      if (c === ",") continue;
      if (row.length > 1 || row[0]) yield { row, start };
      if (c === "\r" && text[i + 1] === "\n") i++;
      row = [];
      start = ++line;
    } else if (!closed && c === '"' && !cell) quoted = true;
    else if (closed || c === '"') throw new Error(`Line ${line}: unexpected character near quote.`);
    else cell += c;
  }
}
export function parseContacts(text: string) {
  const rows = records(text.replace(/^\uFEFF/, ""));
  const header = rows.next().value?.row.map((key) => key.trim());
  if (
    !header?.includes("email") ||
    new Set(header).size !== header.length ||
    header.some((key) => !columns.includes(key))
  )
    throw new Error(`Use unique headers including email. Allowed: ${columns.join(", ")}.`);
  const contacts: ContactInput[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { row, start } of rows) {
    if (row.length !== header.length) {
      errors.push(`Line ${start}: expected ${header.length} columns.`);
      continue;
    }
    const input: Record<string, unknown> = {};
    try {
      for (const [i, key] of header.entries()) {
        const v = row[i] ?? "";
        if (key === "status" || key === "createdAt") continue;
        if (["properties", "metadata", "tags"].includes(key)) {
          if (v.trim()) input[key] = JSON.parse(v);
        } else input[key] = key === "email" ? v.trim() : v;
      }
    } catch {
      errors.push(`Line ${start}: invalid JSON in tags, properties or metadata.`);
      continue;
    }
    const parsed = contactInput.safeParse(input);
    if (!parsed.success) {
      errors.push(
        `Line ${start}: check ${parsed.error.issues.map((e) => e.path.join(".")).join(", ")}.`,
      );
      continue;
    }
    const key = parsed.data.email.toLowerCase();
    if (seen.has(key)) {
      errors.push(`Line ${start}: duplicate email.`);
      continue;
    }
    seen.add(key);
    contacts.push(parsed.data);
  }
  if (!contacts.length && !errors.length) throw new Error("The file contains no contacts.");
  return { contacts, errors };
}
export function* batches(contacts: ContactInput[]) {
  // Leave room for the envelope under the dashboard's JSON body limit.
  const encoder = new TextEncoder();
  let bytes = 0;
  let batch: ContactInput[] = [];
  for (const contact of contacts) {
    const size = encoder.encode(JSON.stringify(contact)).length + 1;
    if (batch.length && (batch.length === 200 || bytes + size > 250000)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(contact);
    bytes += size;
  }
  if (batch.length) yield batch;
}
function cell(value: string) {
  // CSV quoting alone does not prevent spreadsheet formula evaluation.
  const safe = /^(?:[\t\r\n]|\s*[=+@\-＝＋＠－])/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function csvRows(contacts: Contact[]) {
  return contacts
    .map(
      (c) =>
        `${[
          c.email,
          c.firstName ?? "",
          c.lastName ?? "",
          JSON.stringify(c.tags ?? []),
          JSON.stringify(c.properties ?? {}),
          JSON.stringify(c.metadata ?? {}),
          c.status,
          c.createdAt,
        ]
          .map(cell)
          .join(",")}\r\n`,
    )
    .join("");
}
