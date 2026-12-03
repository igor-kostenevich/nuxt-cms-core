import Papa from 'papaparse'

/**
 * CSV of a translation file (010c-4, C-124): UTF-8 with a BOM (Excel reads
 * it as UTF-8), comma, CRLF; read with Papa Parse, any of `,` `;` tab.
 *
 * CSV injection: a cell that a spreadsheet would run as a formula (starting
 * with `=`, `+`, `-`, `@`, a tab or CR, or the full-width forms of the four
 * signs, which some spreadsheets and locales fold to them) is written with a
 * leading `'`. One `'` before such a start is removed on reading, so a text
 * comes back as it was; a text that itself starts with `'` before such a
 * character gets one more `'` on writing. Only the start of a cell matters:
 * a spreadsheet does not evaluate what follows a first ordinary character.
 * Admin chunk only (Papa Parse).
 */

const FORMULA_SIGNS = '=+\\-@\\t\\r\\uFF1D\\uFF0B\\uFF0D\\uFF20'
const FORMULA_START = new RegExp(`^'*[${FORMULA_SIGNS}]`)
const GUARDED_START = new RegExp(`^'+[${FORMULA_SIGNS}]`)

export function guardCell(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value
}

export function unguardCell(value: string): string {
  return GUARDED_START.test(value) ? value.slice(1) : value
}

export function writeCsv(rows: readonly (readonly string[])[]): string {
  return `\uFEFF${Papa.unparse(rows.map(row => row.map(guardCell)), { newline: '\r\n', quotes: true })}`
}

export interface CsvTable {
  header: string[]
  /** Data rows with their line number in the file (1-based, the header is line 1). */
  rows: { line: number, cells: string[] }[]
  /** `code`: the type of Papa Parse's error (`Quotes`, `Delimiter`, `FieldMismatch`). */
  errors: { line: number, code: string }[]
}

export function readCsv(text: string): CsvTable {
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', ';', '\t'],
  })
  const [header = [], ...data] = parsed.data
  const errors = parsed.errors.map(error => ({ line: (error.row ?? 0) + 1, code: error.type }))

  return {
    header: header.map(cell => cell.trim()),
    rows: data.map((cells, index) => ({ line: index + 2, cells: cells.map(unguardCell) })),
    errors,
  }
}
