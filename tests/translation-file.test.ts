import { describe, expect, it } from 'vitest'
import { guardCell, readCsv, unguardCell, writeCsv } from '../app/admin/translation-file/csv'
import { canonicalRichText, htmlToRichText, richTextToHtml } from '../app/admin/translation-file/html'
import { byDocument, cellOf, chunkRows, chunkRowsByDocument, formatId, parseId, planBatches, readTranslationFile, typeRow, type RawRow, type TypedRow } from '../app/admin/translation-file/file'
import { countCharacters } from '../app/admin/texts-rows'
import { categoryOf, plannedReport, readableText, reportToCsv, willWrite, type ReviewRow } from '../app/admin/translation-file/review'
import type { CmsRichTextValue } from '../app/types/primitives'

// Translation file (010c-4, C-124).

const text = (value: string, marks?: object[]) => (marks ? { type: 'text', text: value, marks } : { type: 'text', text: value })
const doc = (...paragraphs: object[][]) => ({ type: 'doc', content: paragraphs.map(content => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' })) }) as CmsRichTextValue

describe('rich text as HTML of the subset', () => {
  const cases: CmsRichTextValue[] = [
    doc([text('Plain')]),
    doc([text('We '), text('build', [{ type: 'bold' }]), text(' sites')], [text('Second')]),
    doc([text('both', [{ type: 'bold' }, { type: 'italic' }]), { type: 'hardBreak' }, text('next line')]),
    doc([text('a link', [{ type: 'link', attrs: { href: 'https://example.com/a?b=1&c=2' } }])]),
    doc([text('new tab', [{ type: 'link', attrs: { href: '/about', target: '_blank' } }, { type: 'italic' }])]),
    doc([text('<tags> & "quotes" — Юнікод ✓')]),
    doc([], [text('after an empty paragraph')]),
  ]

  it('goes there and back with the same structure', () => {
    for (const value of cases) {
      const back = htmlToRichText(richTextToHtml(value))
      expect('doc' in back && canonicalRichText(back.doc), richTextToHtml(value)).toEqual(canonicalRichText(value))
    }
  })

  it('reads equivalent HTML the same: b / strong, i / em, nesting order, entities, self-closing br', () => {
    const a = htmlToRichText('<p><b><i>x</i></b> &amp; <br/>y</p>')
    const b = htmlToRichText('<p><em><strong>x</strong></em> &amp; <br>y</p>')
    expect('doc' in a && 'doc' in b && canonicalRichText(a.doc)).toEqual('doc' in b && canonicalRichText(b.doc))
  })

  it('text without tags is one paragraph; whitespace between paragraphs is ignored', () => {
    expect(htmlToRichText('Just text')).toEqual({ doc: doc([text('Just text')]) })
    expect(htmlToRichText('<p>a</p>\n  <p>b</p>')).toEqual({ doc: doc([text('a')], [text('b')]) })
  })

  it('refuses what the subset cannot hold, never dropping it quietly', () => {
    for (const [html, code] of [
      ['<p>a<span>b</span></p>', 'spanColor'],
      ['<p>a<u>b</u></p>', 'tagNotAllowed'],
      ['<h2>Title</h2>', 'tagNotAllowed'],
      ['<p class="x">a</p>', 'noAttributes'],
      ['<p><a href="javascript:alert(1)">x</a></p>', 'linkNotAllowed'],
      ['<p><a href="/a" onclick="x()">x</a></p>', 'linkAttributes'],
      ['<p><a href="/a" target="_self">x</a></p>', 'linkTarget'],
      ['<p><a href="/a" href="/b">x</a></p>', 'duplicateAttribute'],
      ['<p>a<p>b</p>', 'tagNotClosed'],
      ['<p><strong>a</p>', 'tagNotClosed'],
      ['<p>a</p>b', 'textOutside'],
      ['<p><a href="/a"><a href="/b">x</a></a></p>', 'tagNotClosed'], // HTML closes the outer link: refused
      // Names of Object.prototype are not tags of the subset (an own-property check, not a lookup).
      ['<p><constructor>a</constructor></p>', 'tagNotAllowed'],
      ['<p><tostring>a</tostring></p>', 'tagNotAllowed'],
    ]) {
      const result = htmlToRichText(html!)
      expect('error' in result && result.error.code, html).toBe(code)
    }
  })

  it('keeps the spaces that are text: between inline tags, around entities, at the edges of text nodes', () => {
    const joined = (html: string) => {
      const result = htmlToRichText(html)
      return 'doc' in result ? canonicalRichText(result.doc) : result
    }

    // Without a paragraph: the space between two marks is a word break.
    expect(joined('<b>one</b> <i>two</i>')).toEqual([[{ t: 'one', m: '[{"type":"bold"}]' }, { t: ' ', m: '[]' }, { t: 'two', m: '[{"type":"italic"}]' }]])
    // Entities split what the parser hands over; a space between them stays, and the pieces join.
    expect(joined('a &amp; &amp; b')).toEqual([[{ t: 'a & & b', m: '[]' }]])
    expect(joined('<p> lead and trail </p>')).toEqual([[{ t: ' lead and trail ', m: '[]' }]])
    expect(joined('<p>non&nbsp;breaking</p>')).toEqual([[{ t: 'non\u00a0breaking', m: '[]' }]])
    // A marked piece next to a plain one keeps its edge space on the right side.
    expect(joined('<p>a<b> b </b>c</p>')).toEqual([[{ t: 'a', m: '[]' }, { t: ' b ', m: '[{"type":"bold"}]' }, { t: 'c', m: '[]' }]])
    // Layout around paragraphs is not text.
    expect(joined('\n  <p>a</p>\n  <p>b</p>\n')).toEqual([[{ t: 'a', m: '[]' }], [{ t: 'b', m: '[]' }]])
  })

  it('canonical text: neighbouring text nodes with the same marks are one, marks in one order, no duplicates', () => {
    const result = htmlToRichText('<p><b>a</b><strong>b</strong><i><b>c</b></i></p>')
    expect(result).toEqual({ doc: doc([text('ab', [{ type: 'bold' }]), text('c', [{ type: 'bold' }, { type: 'italic' }])]) })
  })
})

describe('CSV', () => {
  it('guards what a spreadsheet would run, and gives it back as it was', () => {
    for (const value of ['=SUM(A1)', '+1', '-2', '@cmd', '\tx', '\rx', "'=already", "''=twice", '- a list item', 'plain', "it's", "'quoted'"]) {
      expect(unguardCell(guardCell(value)), value).toBe(value)
    }

    expect(guardCell('=1+1')).toBe("'=1+1")
    expect(guardCell('Hello')).toBe('Hello')
  })

  it('writes UTF-8 with a BOM and CRLF, quotes and new lines in cells; reads it back', () => {
    const csv = writeCsv([['id', 'context', 'original', 'uk'], ['text:a', 'Menu', 'Line 1\nLine "2"', '=x']])
    expect(csv.startsWith('﻿')).toBe(true)
    expect(csv).toContain('\r\n')

    const table = readCsv(csv)
    expect(table.header).toEqual(['id', 'context', 'original', 'uk'])
    expect(table.rows[0]!.cells).toEqual(['text:a', 'Menu', 'Line 1\nLine "2"', '=x'])
  })

  it('reads ; and tab as Excel saves them in some languages', () => {
    expect(readCsv('id;context;original;uk\ntext:a;M;Home;Головна').rows[0]!.cells).toEqual(['text:a', 'M', 'Home', 'Головна'])
    expect(readCsv('id\tcontext\toriginal\tuk\ntext:a\tM\tHome\tГоловна').rows[0]!.cells[3]).toBe('Головна')
  })
})

describe('ids and file', () => {
  it('formats and parses the three kinds of id', () => {
    const cases = [
      [{ page: 'home' }, 'hero.cta.label', 'page:home:hero.cta.label'],
      [{ texts: 'nav' }, 'nav.home', 'text:nav.home'],
      [{ entry: 'd1000000-0000-4000-8000-000000000002', type: 'project' }, 'sections.s-7f3a.title', 'entry:project:d1000000-0000-4000-8000-000000000002:sections.s-7f3a.title'],
    ] as const

    for (const [target, address, id] of cases) {
      expect(formatId(target, address)).toBe(id)
      expect(parseId(id)).toEqual({ target, address })
    }

    for (const id of ['page:home', 'page:Home:x', 'entry:post:not-a-uuid:title', 'text:', 'other:x', 'page:home:a..b']) {
      expect(parseId(id), id).toBeNull()
    }
  })

  it('a rich text cell is HTML; a plain one stays as typed', () => {
    expect(cellOf(doc([text('a', [{ type: 'bold' }])]))).toBe('<p><strong>a</strong></p>')
    expect(cellOf('a < b')).toBe('a < b')
  })

  it('reads a file: language from the header, rows as cells, problems by line; nothing is read as HTML yet', () => {
    const csv = writeCsv([
      ['id', 'context', 'original', 'uk'],
      ['text:nav.home', 'Menu item', 'Home', 'Головна'],
      ['text:nav.about', '', 'About', ''],
      ['text:nav.home', '', 'Home', 'Ще раз'],
      ['bad', '', 'x', 'y'],
      ['page:home:hero.lead', 'Lead', '<p>We <b>build</b></p>', '<p>Ми <span>робимо</span></p>'],
    ])
    const parsed = readTranslationFile(csv, ['uk'])

    expect(parsed.locale).toBe('uk')
    expect(parsed.rows.map(row => [row.line, row.context, row.originalCell, row.valueCell])).toEqual([
      [2, 'Menu item', 'Home', 'Головна'],
      [3, '', 'About', ''],
      [6, 'Lead', '<p>We <b>build</b></p>', '<p>Ми <span>робимо</span></p>'],
    ])
    expect(parsed.problems.map(problem => [problem.line, problem.code, problem.params])).toEqual([
      [4, 'duplicateId', { line: 2 }],
      [5, 'unknownId', undefined],
    ])
  })

  it('refuses a wrong header or a language that is not a translation of the site', () => {
    expect(readTranslationFile('id,original,uk\n', ['uk']).problems[0]).toMatchObject({ code: 'missingColumn', params: { name: 'context' } })
    expect(readTranslationFile('id,context,original,de\n', ['uk']).problems[0]).toMatchObject({ code: 'notTranslationLanguage', params: { code: 'de' } })
    expect(readTranslationFile('id,context,original\n', ['uk']).problems[0]).toMatchObject({ code: 'missingLanguageColumn' })
  })

  it('a language code is found without regard to case, and comes back as the site writes it (S-1)', () => {
    for (const [header, code] of [['en-GB', 'en-GB'], ['EN-gb', 'en-GB'], ['pt-BR', 'pt-BR'], ['zh-Hant', 'zh-Hant'], ['ZH-HANT', 'zh-Hant']]) {
      const parsed = readTranslationFile(`ID,Context,Original,${header}\n"text:nav.home",x,Home,Home\n`, ['uk', 'en-GB', 'pt-BR', 'zh-Hant'])
      expect(parsed.problems, header).toEqual([])
      expect(parsed.locale, header).toBe(code)
      expect(parsed.rows, header).toHaveLength(1)
    }
  })

  it('other columns are ignored with a warning; a duplicate, a missing or a second language is refused (S-8)', () => {
    const read = (text: string) => readTranslationFile(text, ['uk', 'en'])

    // Notes, an empty column, a different order.
    const wide = read('id,Notes,context,original,uk,\ntext:nav.home,hi,Menu,Home,Головна,\ntext:nav.about,,Menu,About,,x,beyond\n')
    expect(wide.problems).toEqual([])
    expect(wide.locale).toBe('uk')
    expect(wide.rows.map(row => [row.context, row.originalCell, row.valueCell])).toEqual([['Menu', 'Home', 'Головна'], ['Menu', 'About', '']])
    expect(wide.warnings.map(warning => warning.code)).toEqual(['ignoredColumns', 'extraCells'])

    // A row shorter than the columns it needs is a problem of that row only.
    const short = read('id,context,original,uk\ntext:nav.home,Menu\ntext:nav.about,Menu,About,Про нас\n')
    expect(short.problems.map(problem => [problem.line, problem.code])).toEqual([[2, 'columns']])
    expect(short.rows).toHaveLength(1)

    expect(read('id,context,original,uk,uk\n').problems[0]!.code).toBe('twoLanguages')
    expect(read('id,context,original,uk,en\n').problems[0]!.code).toBe('twoLanguages')
    expect(read('id,id,context,original,uk\n').problems[0]).toMatchObject({ code: 'duplicateColumn', params: { name: 'id' } })
    expect(read('id,context,original,Original,uk\n').problems[0]).toMatchObject({ code: 'duplicateColumn', params: { name: 'original' } })
    expect(read('id,context,uk\n').problems[0]).toMatchObject({ code: 'missingColumn', params: { name: 'original' } })
  })
})

describe('the kind of a field is the field\'s, never the cell\'s (010c-4)', () => {
  const raw = (originalCell: string, valueCell: string): RawRow => ({
    line: 2, id: 'text:a.b', target: { texts: 'a' }, address: 'a.b', context: '', originalCell, valueCell,
  })
  const typed = (row: RawRow, leaf: 'text' | 'rich') => typeRow(row, leaf) as TypedRow

  it('a plain text that starts with an HTML tag stays a string', () => {
    const row = typed(raw('<p>Use the p tag</p>', '<p>Використовуйте тег p</p>'), 'text')
    expect([row.original, row.value]).toEqual(['<p>Use the p tag</p>', '<p>Використовуйте тег p</p>'])
  })

  it('a plain text with examples of HTML inside stays a string', () => {
    const value = 'Write <b>bold</b> with <strong>, and a link as <a href="/x">text</a>.'
    expect(typed(raw('Example', value), 'text').value).toBe(value)
  })

  it('a plain text with <, > and & stays exactly as typed', () => {
    for (const value of ['a < b && b > c', 'Tom & Jerry &amp; co', '1 < 2 > 0', '<<>>', '&lt;p&gt;']) {
      expect(typed(raw('x', value), 'text').value, value).toBe(value)
    }
  })

  it('a link label, a button label and an image alt are plain texts, whatever they look like', () => {
    for (const leaf of ['text'] as const) {
      expect(typed(raw('Read <more>', 'Читати <більше>'), leaf).value).toBe('Читати <більше>')
    }
  })

  it('a rich text is read through the HTML parser; plain text in it is one paragraph', () => {
    const row = typed(raw('<p>We <strong>build</strong> sites</p>', '<p>Ми <strong>робимо</strong> сайти</p>'), 'rich')
    expect(row.value).toEqual(doc([text('Ми '), text('робимо', [{ type: 'bold' }]), text(' сайти')]))
    expect(typed(raw('<p>Default</p>', 'Просто текст'), 'rich').value).toEqual(doc([text('Просто текст')]))
  })

  it('a rich text with the text from code as its original reads the same way', () => {
    // The original of a rich text from code is exported as paragraphs.
    const row = typed(raw('<p>First line</p><p>Second line</p>', '<p>Перший рядок</p><p>Другий рядок</p>'), 'rich')
    expect(row.original).toEqual(doc([text('First line')], [text('Second line')]))
    expect(row.value).toEqual(doc([text('Перший рядок')], [text('Другий рядок')]))
  })

  it('an HTML error in a rich text is a problem of the row, never a fallback to plain text', () => {
    expect(typeRow(raw('<p>a</p>', '<p>x <u>y</u></p>'), 'rich')).toMatchObject({ code: 'html.tagNotAllowed', params: { what: 'translation', tag: 'u' } })
    expect(typeRow(raw('<p>a</p>', '<p><a href="javascript:alert(1)">x</a></p>'), 'rich')).toMatchObject({ code: 'html.linkNotAllowed' })
  })

  it('does not guess what a field was from its cells: HTML in a plain text, plain text in a rich one', () => {
    // A plain text that is (or looks like) a whole `<p>…</p>` is a plain text and nothing else.
    const plainHtml = typed(raw('<p>Use the p tag</p>', '<p>Використовуйте p</p>'), 'text')
    expect([plainHtml.original, plainHtml.value]).toEqual(['<p>Use the p tag</p>', '<p>Використовуйте p</p>'])
    // A rich field whose original cell is plain text is read as that text in one paragraph:
    // equal to the original it is accepted, different it is the server's original_changed.
    const richPlain = typed(raw('Just a text', 'Просто текст'), 'rich')
    expect(richPlain.original).toEqual(doc([text('Just a text')]))
    expect(richPlain.value).toEqual(doc([text('Просто текст')]))
  })

  it('an empty cell is never written and needs no HTML', () => {
    expect(typed(raw('<p>a</p>', '  '), 'rich').value).toBeNull()
    expect(typed(raw('a', ''), 'text').value).toBeNull()
  })
})

describe('rich text, round trip and structure', () => {
  const plain = (value: CmsRichTextValue) => canonicalRichText(value)

  it('keeps paragraphs, the order of content, hard breaks, formatting, links and target', () => {
    const value = doc(
      [text('One '), text('two', [{ type: 'bold' }]), { type: 'hardBreak' }, text('three', [{ type: 'link', attrs: { href: '/x', target: '_blank' } }])],
      [],
      [text('Last', [{ type: 'italic' }, { type: 'bold' }])],
    )
    const back = htmlToRichText(richTextToHtml(value))
    expect('doc' in back && plain(back.doc)).toEqual(plain(value))
  })

  it('treats equivalent formatting as equal: tag aliases, nesting order, split text', () => {
    const a = doc([text('x', [{ type: 'bold' }, { type: 'italic' }])])
    const b = doc([text('x', [{ type: 'italic' }, { type: 'bold' }])])
    const split = doc([text('ab', [{ type: 'bold' }])])
    const parts = doc([text('a', [{ type: 'bold' }]), text('b', [{ type: 'bold' }])])
    expect(plain(a)).toEqual(plain(b))
    expect(plain(split)).toEqual(plain(parts))
  })

  it('does not ignore a change of content or of its order', () => {
    const base = doc([text('a', [{ type: 'bold' }]), text('b')])
    expect(plain(base)).not.toEqual(plain(doc([text('b'), text('a', [{ type: 'bold' }])])))
    expect(plain(base)).not.toEqual(plain(doc([text('a'), text('b')])))
    expect(plain(doc([text('a')], [text('b')]))).not.toEqual(plain(doc([text('b')], [text('a')])))
    expect(plain(doc([text('a'), { type: 'hardBreak' }, text('b')]))).not.toEqual(plain(doc([text('a'), text('b')])))
    expect(plain(doc([text('a', [{ type: 'link', attrs: { href: '/x' } }])])))
      .not.toEqual(plain(doc([text('a', [{ type: 'link', attrs: { href: '/y' } }])])))
    expect(plain(doc([text('a', [{ type: 'link', attrs: { href: '/x' } }])])))
      .not.toEqual(plain(doc([text('a', [{ type: 'link', attrs: { href: '/x', target: '_blank' } }])])))
    expect(plain(doc([text('a')]))).not.toEqual(plain(doc([text('a ')])))
  })
})

describe('Review and the report', () => {
  const row = (status: ReviewRow['status'], extra: Partial<ReviewRow> = {}): ReviewRow => ({
    line: 2, id: 'text:a.b', context: 'Menu', target: { texts: 'a' }, address: 'a.b', leaf: 'text',
    original: 'x', value: 'y', previous: null, status, reason: null, ...extra,
  })

  it('names what each row is in the plan, and Overwrite moves the rows that exist', () => {
    expect(categoryOf(row('ready'), false)).toBe('new')
    expect(categoryOf(row('exists'), false)).toBe('skipped')
    expect(categoryOf(row('exists'), true)).toBe('replace')
    expect(categoryOf(row('already_applied'), true)).toBe('unchanged')
    expect(categoryOf(row('empty'), true)).toBe('skipped')
    for (const status of ['original_changed', 'kind_changed', 'invalid', 'not_found', 'file'] as const) {
      expect(categoryOf(row(status), true), status).toBe('problem')
    }
  })

  it('Import writes exactly the new rows, and the replacements only with Overwrite', () => {
    const rows = [row('ready'), row('exists'), row('exists'), row('already_applied'), row('original_changed')]
    expect(rows.filter(item => willWrite(item, false))).toHaveLength(1)
    expect(rows.filter(item => willWrite(item, true))).toHaveLength(3)
  })

  it('reports rows Import did not write from Review: conflict, problem, nothing to do', () => {
    expect(plannedReport(row('original_changed'))).toMatchObject({ status: 'conflict', reason: 'original_changed' })
    expect(plannedReport(row('kind_changed'))).toMatchObject({ status: 'conflict', reason: 'kind_changed' })
    expect(plannedReport(row('invalid', { reason: 'bad link' }))).toMatchObject({ status: 'failed', detail: 'bad link' })
    expect(plannedReport(row('exists'))).toMatchObject({ status: 'skipped', reason: 'exists' })
    expect(plannedReport(row('already_applied'))).toMatchObject({ status: 'already_applied' })
    expect(plannedReport(row('empty'))).toMatchObject({ status: 'skipped', reason: 'empty' })
  })

  it('shows a rich text as its words, never as markup: paragraphs and breaks as lines', () => {
    const value = doc([text('Ми '), text('робимо', [{ type: 'bold' }]), { type: 'hardBreak' }, text('сайти')], [text('<b>not markup</b>')])
    expect(readableText(value)).toBe('Ми робимо\nсайти\n<b>not markup</b>')
    expect(readableText('a < b & c')).toBe('a < b & c')
    expect(readableText(null)).toBe('')
  })

  it('the CSV report is guarded like the file of texts', () => {
    const csv = reportToCsv([{ line: 3, id: '=cmd', status: 'failed', reason: 'invalid', detail: 'x' }], () => '+1 and "quotes"')
    const table = readCsv(csv)
    expect(table.rows[0]!.cells).toEqual(['3', '=cmd', 'failed', 'invalid', '+1 and "quotes"'])
    expect(csv).toContain(`"'=cmd"`)
    expect(csv).toContain(`"'+1 and ""quotes"""`)
  })
})

describe('batches', () => {
  const docOf = (n: number, rows: number, size = 1) => ({ target: { page: `p${n}` }, rows: Array.from({ length: rows }, () => 'x'.repeat(size)) })

  it('never splits a document; closes a batch before any limit', () => {
    const { batches, tooLarge } = planBatches([docOf(1, 3), docOf(2, 3), docOf(3, 3)], { docs: 10, rows: 5, bytes: 10_000 })
    expect(batches.map(batch => batch.map(item => (item.target as { page: string }).page))).toEqual([['p1'], ['p2'], ['p3']])
    expect(tooLarge).toEqual([])
  })

  it('counts the size of the request, not only rows', () => {
    const { batches } = planBatches([docOf(1, 1, 600), docOf(2, 1, 600)], { docs: 10, rows: 100, bytes: 1000 })
    expect(batches).toHaveLength(2)
  })

  it('a document over a limit alone is returned as too large, not split or dropped', () => {
    const { batches, tooLarge } = planBatches([docOf(1, 2), docOf(2, 9)], { docs: 10, rows: 5, bytes: 10_000 })
    expect(batches).toHaveLength(1)
    expect(tooLarge.map(item => (item.target as { page: string }).page)).toEqual(['p2'])
  })

  it('groups rows by document in lock order', () => {
    const rows = [
      { target: { entry: 'b', type: 't' } }, { target: { page: 'z' } }, { target: { texts: 'nav' } }, { target: { page: 'a' } }, { target: { page: 'z' } },
    ]
    expect(byDocument(rows).map(item => [JSON.stringify(item.target), item.rows.length])).toEqual([
      ['{"page":"a"}', 1], ['{"page":"z"}', 2], ['{"texts":"nav"}', 1], ['{"entry":"b","type":"t"}', 1],
    ])
  })
})

describe('limits that follow the database (X-5, Unicode)', () => {
  const raw = (valueCell: string): RawRow => ({ line: 2, id: 'text:a.b', target: { texts: 'a' }, address: 'a.b', context: '', originalCell: 'x', valueCell })

  it('counts characters as the database does: code points, so 2000 emoji fit and 2001 do not', () => {
    expect(countCharacters('😀')).toBe(1)
    expect(countCharacters('a😀b')).toBe(3)
    expect(countCharacters('e\u0301')).toBe(2)
    expect(typeRow(raw('😀'.repeat(2000)), 'text')).toMatchObject({ leaf: 'text' })
    expect(typeRow(raw('😀'.repeat(2001)), 'text')).toMatchObject({ code: 'translationTooLong', params: { max: 2000 } })
    // 2000 characters in UTF-16 units would be 4000 here.
    expect('😀'.repeat(2000).length).toBe(4000)
  })

  it('chunks rows by count and by size: large rich texts make fewer rows a request, never an oversized one', () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ i, value: 'x' }))
    expect(chunkRows(rows, { rows: 1000, bytes: 10_000_000 }).map(chunk => chunk.length)).toEqual([1000, 1000, 500])

    const large = Array.from({ length: 10 }, (_, i) => ({ i, value: 'я'.repeat(100_000) }))
    const chunks = chunkRows(large, { rows: 1000, bytes: 350_000 })
    // Each row is 200 KB in UTF-8: two rows would pass the limit, so one a request.
    expect(chunks.map(chunk => chunk.length)).toEqual(Array(10).fill(1))
    // A row over the limit alone still goes (the server decides); nothing is dropped.
    expect(chunkRows([{ value: 'я'.repeat(500_000) }], { rows: 10, bytes: 1000 })).toHaveLength(1)
    expect(chunks.flat()).toEqual(large)
  })

  it('keeps a document whole in a Review request while it fits one (its 1000 texts are counted per request)', () => {
    const row = (page: string, n: number) => ({ target: { page }, address: `s${n}` })
    const rows = [
      ...Array.from({ length: 1200 }, (_, n) => row('big', n)),
      ...Array.from({ length: 500 }, (_, n) => row('small', n)),
      ...Array.from({ length: 700 }, (_, n) => row('other', n)),
    ]
    // Interleaved as a file may be: the grouping is by document, not by line.
    const mixed = rows.map((r, i) => [r, i] as const).sort((a, b) => (a[1] % 3) - (b[1] % 3)).map(([r]) => r)
    const chunks = chunkRowsByDocument(mixed, { rows: 1000, bytes: 10_000_000 })

    expect(chunks.flat()).toHaveLength(2400)

    for (const page of ['big', 'small', 'other']) {
      expect(chunks.filter(chunk => chunk.some(r => r.target.page === page))).toHaveLength(1)
    }

    // A document past what one request takes is split, never dropped.
    const huge = Array.from({ length: 4500 }, (_, n) => row('huge', n))
    expect(chunkRowsByDocument(huge, { rows: 1000, bytes: 10_000_000 }).map(chunk => chunk.length)).toEqual([2000, 2000, 500])
  })

  it('does a 50 000 row file in one pass: no work grows with the square of the rows', () => {
    const rows = Array.from({ length: 50_000 }, (_, i) => [`page:p${i % 500}:s${i}.title`, '', `Original ${i}`, `Переклад ${i}`])
    const start = performance.now()
    const file = readTranslationFile(writeCsv([['id', 'context', 'original', 'uk'], ...rows]), ['uk'])
    const typed = file.rows.map(row => typeRow(row, 'text'))
    const chunks = chunkRows(typed.map(row => ({ i: (row as TypedRow).line })))
    const batches = planBatches(byDocument(typed as TypedRow[]).map(doc => ({ target: doc.target, rows: doc.rows })))

    expect(file.rows).toHaveLength(50_000)
    expect(chunks.flat()).toHaveLength(50_000)
    expect(batches.batches.flat().reduce((sum, doc) => sum + doc.rows.length, 0)).toBe(50_000)
    // Seconds on any machine, not minutes (about 0.3 s here).
    expect(performance.now() - start).toBeLessThan(10_000)
  })
})

describe('text colour in a file (HTML subset)', () => {
  const parsed = (html: string) => htmlToRichText(html) as { doc: CmsRichTextValue }

  it('reads a colour with bold, italic and a link, and writes the same structure back', () => {
    const html = '<p>a <span style="color: #FF5733">red <strong>bold</strong></span> <a href="/x" target="_blank"><span style="color:#00aa11;"><em>link</em></span></a></p>'
    const first = parsed(html).doc
    const written = richTextToHtml(first)

    expect(first.content![0]!.content![1]).toEqual({ type: 'text', text: 'red ', marks: [{ type: 'textStyle', attrs: { color: '#FF5733' } }] })
    expect(canonicalRichText(parsed(written).doc)).toEqual(canonicalRichText(first))
    expect(written).toContain('<a href="/x" target="_blank"><span style="color: #00aa11"><em>link</em></span></a>')
  })

  it('takes the inner of nested colours; the case of the digits is not a change', () => {
    expect(parsed('<p><span style="color: #111111"><span style="color: #222222">x</span></span></p>').doc.content![0]!.content)
      .toEqual([{ type: 'text', text: 'x', marks: [{ type: 'textStyle', attrs: { color: '#222222' } }] }])
    expect(canonicalRichText(parsed('<span style="color: #ABCDEF">x</span>').doc))
      .toEqual(canonicalRichText(parsed('<span style="color: #abcdef">x</span>').doc))
    expect(canonicalRichText(parsed('<span style="color: #abcdef">x</span>').doc))
      .not.toEqual(canonicalRichText(parsed('x').doc))
  })

  it('refuses any other style or attribute of a span', () => {
    for (const attributes of [
      '', ' class="x"', ' style=""', ' style="color: red"', ' style="color: #fff"', ' style="color: #FF5733FF"',
      ' style="background: #FF5733"', ' style="color: #FF5733; font-size: 90px"', ' style="color: rgb(1,2,3)"',
      ' style="color: var(--x)"', ' style="color: #FF5733" onclick="x()"', ' style="color: url(javascript:1)"',
    ]) {
      expect(htmlToRichText(`<p><span${attributes}>x</span></p>`), attributes).toMatchObject({ error: { code: 'spanColor' } })
    }
  })
})

describe('a rich text in Review', () => {
  it('is cut to 240 characters with its formatting kept', async () => {
    const { shortRichText } = await import('../app/admin/translation-file/review')
    const color = { type: 'textStyle', attrs: { color: '#ff5733' } } as const
    const doc: CmsRichTextValue = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'ab', marks: [{ type: 'bold' }] }, { type: 'text', text: 'cdef', marks: [color] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'second' }] },
    ] }

    expect(shortRichText(doc, 4)).toEqual({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'ab', marks: [{ type: 'bold' }] }, { type: 'text', text: 'cd…', marks: [color] }] },
    ] })
    expect(shortRichText(doc, 100)).toEqual(doc)
    expect(shortRichText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '😀😀😀' }] }] }, 2).content![0]!.content)
      .toEqual([{ type: 'text', text: '😀😀…' }])
  })
})
