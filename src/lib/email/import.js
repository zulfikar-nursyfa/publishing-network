import { parse } from "csv-parse/browser/esm/sync";
import { formatRecipients, readRecipients } from "./message";

export function importRecipients(text) {
  let rows;
  try {
    rows = parse(text, { bom: true, trim: true, skip_empty_lines: true, max_record_size: 10000 });
  } catch {
    return { error: "Check the CSV for mismatched columns or quotation marks." };
  }
  const header = rows.shift()?.map((s) => s.toLowerCase().trim()) ?? [];
  const address = header.findIndex((s) => s === "email" || s === "email address");
  const name = header.findIndex((s) => s === "name" || s === "full name");
  if (address < 0 || !rows.length)
    return { error: "Use a CSV with an email header and at least one address. A name column is optional." };
  const people = [];
  for (const [i, row] of rows.entries()) {
    const person = { name: row[name]?.trim() ?? "", email: row[address].trim() };
    if (!person.email || /[<>\s,;]/.test(person.email) || /[<>\r\n]/.test(person.name))
      return { error: `Check the name and address in CSV row ${i + 2}.` };
    people.push(person);
  }
  return readRecipients(formatRecipients(people));
}
