// Rows for a spreadsheet (`silo audit --csv`, `silo usage --csv`).

/**
 * One row. A text that starts as a formula does is written as text: a command the agent ran must not become something a
 * spreadsheet runs.
 */
export function csvRow(cells: readonly unknown[]): string {
  return cells
    .map((c) => {
      const text = c === undefined || c === null ? '' : String(c);
      const safe = typeof c === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    })
    .join(',');
}
