/**
 * Minimal RFC-4180 CSV parser — a faithful browser port of the csv-uploader's
 * `src/csv.ts`. No external dependencies.
 *
 * Handles:
 *   - quoted fields containing commas, newlines and escaped quotes ("")
 *   - CRLF and LF line endings
 *   - a header row mapped to objects keyed by column name
 */

export type CsvRow = {
  /** 1-based line number in the source file (for error reporting). */
  line: number;
  /** Column name -> cell value. */
  values: Record<string, string>;
};

/** Splits the raw text into rows of raw string cells, respecting quotes. */
function tokenize(text: string): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;

  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          // Escaped quote inside a quoted field.
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === ',') {
      pushField();
      i++;
      continue;
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
      i++;
      continue;
    }
    if (ch === '\n') {
      pushRow();
      i++;
      continue;
    }
    field += ch;
    i++;
  }

  if (field.length > 0 || row.length > 0) {
    pushRow();
  }
  return rows;
}

/**
 * Parses CSV text into header-keyed rows.
 *
 * @throws if the file is empty or has a duplicate column.
 */
export function parseCsv(text: string): CsvRow[] {
  const tokens = tokenize(text);
  if (tokens.length === 0) {
    throw new Error('CSV file is empty.');
  }

  const header = tokens[0].map((h) => h.trim());
  const seen = new Set<string>();
  for (const col of header) {
    if (seen.has(col)) throw new Error(`Duplicate column in header: "${col}"`);
    seen.add(col);
  }

  const rows: CsvRow[] = [];
  for (let r = 1; r < tokens.length; r++) {
    const cells = tokens[r];
    if (cells.length === 1 && cells[0].trim() === '') continue;

    const values: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      values[header[c]] = (cells[c] ?? '').trim();
    }
    rows.push({ line: r + 1, values });
  }
  return rows;
}
