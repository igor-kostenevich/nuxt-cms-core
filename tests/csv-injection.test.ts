import { describe, expect, it } from 'vitest'
import { guardCell, readCsv, unguardCell, writeCsv } from '../app/admin/translation-file/csv'
import { readTranslationFile } from '../app/admin/translation-file/file'
import { reportToCsv } from '../app/admin/translation-file/review'

// CSV injection protection (010c-4, C-124): a cell a spreadsheet would run as a
// formula is written with a leading `'`; one `'` before such a start is removed
// on reading, so a text is never lost or changed on the way back. What is not
// claimed: how Excel or Google Sheets treat the file has not been checked here.
// What is checked: the bytes written, and that Papa Parse (comma, semicolon, tab)
// reads every text back. Excel, LibreOffice and Google Sheets are not run.

// The full-width forms of the four signs (U+FF1D, U+FF0B, U+FF0D, U+FF20) are guarded too:
// some spreadsheets and locales fold them to the ASCII signs.
const FORMULA_STARTS = ['=', '+', '-', '@', '\t', '\r', '\uFF1D', '\uFF0B', '\uFF0D', '\uFF20']

/** Texts that matter: formula starts, apostrophes, spaces, new lines, quotes, Unicode, combinations. */
const TEXTS = [
  '=SUM(A1:A9)', '+1+1', '-2+3', '@cmd', '\t=1', '\r=1', '- a list item', '-5', '+380 44 123 45 67', '@mention',
  "'", "''", "'abc", "'Tis the season", "it's", "'=1+1", "''=1+1", "'+1", "'-x", "'@y", "'\t=1",
  ' =1+1', '  -x', ' @x', ' \'=x',
  'line 1\nline 2', 'line 1\r\nline 2', '=1\n=2', '\n=1', 'a\r\n=b',
  'say "hi"', '"=quoted"', '=1,2', '=1;2', '"', '""', 'a,"b"\n"c"',
  'Привіт', '=Привіт', "'Привіт", '日本語', '=日本語', 'emoji 😀', '=😀', ' =narrow', ' =nbsp',
  '=HYPERLINK("http://example.com","x")', "=cmd|'/c calc'!A1", '@SUM(1)', '=-1', "-'a",
  '', ' ', '0', '==x', '=+-@',
  '＝1+1', '＋1', '－5', '＠user', "'＝1", 'x＝1', ' ＝1', '＝＝', '－',
]

describe('guarding a cell', () => {
  it('guards every start a spreadsheet would run, and nothing else', () => {
    for (const start of FORMULA_STARTS) {
      expect(guardCell(`${start}x`), JSON.stringify(start)).toBe(`'${start}x`)
    }

    for (const text of ['Hello', 'a=b', 'x-y', 'a+b', '1 + 1', 'mail@site', "'quoted'", "it's", '', ' =1', ' =x']) {
      expect(guardCell(text), JSON.stringify(text)).toBe(text)
    }
  })

  it('gives back every text exactly, apostrophes of the text included', () => {
    for (const text of TEXTS) {
      expect(unguardCell(guardCell(text)), JSON.stringify(text)).toBe(text)
    }
  })

  it('tells the apostrophe of the guard from an apostrophe of the text', () => {
    // A real apostrophe before a formula start gets one more, and loses only one.
    expect(guardCell("'=1")).toBe("''=1")
    expect(unguardCell("''=1")).toBe("'=1")
    // A real apostrophe not before a formula start is not touched either way.
    expect(guardCell("'Tis")).toBe("'Tis")
    expect(unguardCell("'Tis")).toBe("'Tis")
    expect(unguardCell("'")).toBe("'")
    // The guard of "=1" is one apostrophe; the text "'=1" differs from it.
    expect(guardCell('=1')).not.toBe(guardCell("'=1"))
  })

  it('does not lose a text a translator typed without the guard', () => {
    // An editor may drop the guard: the text is read as it stands.
    expect(unguardCell('=1+1')).toBe('=1+1')
    expect(unguardCell('-5')).toBe('-5')
  })
})

describe('the file', () => {
  const cellsOf = (csv: string) => readCsv(csv).rows.map(row => row.cells)

  it('leaves no cell of the written file starting like a formula', () => {
    const csv = writeCsv([['id', 'context', 'original', 'uk'], ...TEXTS.map((text, index) => [`text:a.k${index}`, text, text, text])])
    // After the opening quote of a cell: never a formula start.
    for (const match of csv.matchAll(/(?:^|,)"([^"]|"")?/gm)) {
      const first = match[1] ?? ''
      expect(FORMULA_STARTS.includes(first), JSON.stringify(first)).toBe(false)
    }
  })

  it('brings every text back through writing and reading, in every column', () => {
    const rows = TEXTS.map((text, index) => [`text:a.k${index}`, text, text, text])
    const read = cellsOf(writeCsv([['id', 'context', 'original', 'uk'], ...rows]))
    expect(read).toHaveLength(rows.length)

    read.forEach((cells, index) => {
      expect(cells[1], `context ${JSON.stringify(TEXTS[index])}`).toBe(TEXTS[index])
      expect(cells[2], `original ${JSON.stringify(TEXTS[index])}`).toBe(TEXTS[index])
      expect(cells[3], `translation ${JSON.stringify(TEXTS[index])}`).toBe(TEXTS[index])
    })
  })

  it('imports the same texts the export wrote: the original and the translation of a row, unchanged', () => {
    const rows = TEXTS.filter(text => text !== '' && text.trim() !== '').map((text, index) => [`text:a.k${index}`, 'ctx', text, text])
    const parsed = readTranslationFile(writeCsv([['id', 'context', 'original', 'uk'], ...rows]), ['uk'])

    expect(parsed.problems).toEqual([])
    parsed.rows.forEach((row, index) => {
      expect(row.originalCell).toBe(rows[index]![2])
      expect(row.valueCell).toBe(rows[index]![3])
    })
  })

  it('reads a file saved by a spreadsheet with a semicolon or a tab: every text and the guard come back', () => {
    for (const delimiter of [';', '\t']) {
      const cells = ['text:a.b', 'Menu, item; "one"', "'=1+1", 'Привіт\nсвіте']
      const quoted = cells.map(cell => `"${cell.replace(/"/g, '""')}"`).join(delimiter)
      const parsed = readTranslationFile(`id${delimiter}context${delimiter}original${delimiter}uk\r\n${quoted}\r\n`, ['uk'])
      expect(parsed.problems, JSON.stringify(delimiter)).toEqual([])
      expect(parsed.rows.map(row => [row.id, row.context, row.originalCell, row.valueCell]), JSON.stringify(delimiter))
        .toEqual([['text:a.b', 'Menu, item; "one"', '=1+1', 'Привіт\nсвіте']])
    }
  })

  it('writes a BOM, commas and CRLF, every cell in quotes (the bytes of the file)', () => {
    const csv = writeCsv([['id', 'context', 'original', 'uk'], ['text:a.b', '=1', 'x', 'y']])
    expect(csv.startsWith('\uFEFF"id","context","original","uk"\r\n')).toBe(true)
    expect(csv.endsWith('"text:a.b","\'=1","x","y"')).toBe(true)
  })

  it('keeps CRLF and LF as they are in a cell (the server treats them alike)', () => {
    const cells = cellsOf(writeCsv([['id', 'context', 'original', 'uk'], ['text:a.b', '', 'a\r\nb', 'c\nd']]))[0]!
    expect([cells[2], cells[3]]).toEqual(['a\r\nb', 'c\nd'])
  })

  it('guards the report the same way, in every column', () => {
    const csv = reportToCsv([{ line: 2, id: '=id', status: 'failed', reason: '+reason', detail: 'x' }], () => '@detail "x"\n=second line')
    expect(cellsOf(csv)[0]).toEqual(['2', '=id', 'failed', '+reason', '@detail "x"\n=second line'])
    expect(csv).toContain(`"'=id"`)
    expect(csv).toContain(`"'+reason"`)
    expect(csv).toContain(`"'@detail`)
  })
})
