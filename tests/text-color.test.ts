import { describe, expect, it } from 'vitest'
import { getSchema } from '@tiptap/vue-3'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { normalizeRichText } from '../app/editor/rich-text'
import { richTextExtensions } from '../app/editor/rich-text-editor'
import {
  colorAt,
  colorTarget,
  colorTransaction,
  isLightColor,
  normalizeHex,
  readRecentColors,
  RECENT_COLORS_KEY,
  rememberColor,
} from '../app/editor/text-color'

const schema = getSchema(richTextExtensions({ undo: true }))
const bold = { type: 'bold' }
const italic = { type: 'italic' }
const link = { type: 'link', attrs: { href: '/about' } }
const color = (value: string) => ({ type: 'textStyle', attrs: { color: value } })

function state(nodes: unknown[], from: number, to = from) {
  const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] })
  return EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, to) })
}

function text(value: string, marks?: unknown[]) {
  return marks ? { type: 'text', text: value, marks } : { type: 'text', text: value }
}

/** The stored format after a transaction (what the field would write). */
function after(start: EditorState, value: string | null) {
  const tr = colorTransaction(start, colorTarget(start), value)
  return tr && tr !== 'stale' ? normalizeRichText(start.apply(tr).doc.toJSON()) : tr
}

function memory(initial?: string) {
  const data = new Map<string, string>(initial === undefined ? [] : [[RECENT_COLORS_KEY, initial]])
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data }
}

describe('a typed colour', () => {
  it('is read as #rrggbb, and nothing else is a colour', () => {
    expect(normalizeHex('#FF5733')).toBe('#ff5733')
    expect(normalizeHex('ff5733')).toBe('#ff5733')
    expect(normalizeHex(' #abc ')).toBe('#aabbcc')
    for (const value of ['', '#', 'red', '#ff573', '#ff57331', '#ff5733aa', 'rgb(1,2,3)', '#gg0000', '#ff5733;x']) {
      expect(normalizeHex(value), value).toBeNull()
    }
  })

  it('tells the colours a white field would hide', () => {
    expect(isLightColor('#ffffff')).toBe(true)
    expect(isLightColor('#fafafa')).toBe(true)
    expect(isLightColor('#ff5733')).toBe(false)
    expect(isLightColor('#000000')).toBe(false)
    expect(isLightColor('nope')).toBe(false)
  })
})

describe('recent colours', () => {
  it('keeps 8, newest first, once each, normalized', () => {
    const storage = memory()
    for (const value of ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888', '#999999']) {
      rememberColor(value, storage)
    }
    expect(rememberColor('#333333', storage)).toEqual(['#333333', '#999999', '#888888', '#777777', '#666666', '#555555', '#444444', '#222222'])
    expect(rememberColor('#ABC', storage)[0]).toBe('#aabbcc')
    expect(rememberColor('not a colour', storage)).toHaveLength(8)
  })

  it('reads a broken or foreign entry as an empty list, and drops what is not a colour', () => {
    expect(readRecentColors(memory('{oops'))).toEqual([])
    expect(readRecentColors(memory('"#ffffff"'))).toEqual([])
    expect(readRecentColors(memory('["#FFF", "#ffffff", 3, "red", "#000000"]'))).toEqual(['#ffffff', '#000000'])
  })

  it('works without storage, or with storage that refuses to write', () => {
    expect(readRecentColors(null)).toEqual([])
    expect(rememberColor('#123456', null)).toEqual(['#123456'])
    const refusing = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('full') } }
    expect(readRecentColors(refusing)).toEqual([])
    // The list of this page still has it: nothing throws.
    expect(rememberColor('#123456', refusing)).toEqual(['#123456'])
  })
})

describe('the colour of a selection', () => {
  it('colours the selected text and keeps its other marks', () => {
    const start = state([text('Hello '), text('bold', [bold, italic]), text(' end')], 7, 11)
    expect(after(start, '#FF5733')).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [text('Hello '), text('bold', [bold, italic, color('#ff5733')]), text(' end')] }],
    })
  })

  it('colours a single character and a link', () => {
    expect(after(state([text('abc')], 2, 3), '#00aa11')).toEqual({
      type: 'doc', content: [{ type: 'paragraph', content: [text('a'), text('b', [color('#00aa11')]), text('c')] }],
    })
    const linked = after(state([text('site', [link])], 1, 5), '#123456') as { content: { content: { marks: unknown[] }[] }[] }
    expect(linked.content[0]!.content[0]!.marks).toEqual([link, color('#123456')])
  })

  it('makes no transaction for the colour the text already has (no write, no draft)', () => {
    const start = state([text('red', [color('#FF5733')])], 1, 4)
    expect(colorTransaction(start, colorTarget(start), '#ff5733')).toBeNull()
    expect(colorTransaction(start, colorTarget(start), 'not a colour')).toBeNull()
  })

  it('resets every colour of a mixed selection, and only the colour', () => {
    const start = state([text('a', [color('#111111'), bold]), text('b'), text('c', [color('#222222'), link])], 1, 4)
    expect(colorAt(start)).toBeNull()
    expect(after(start, null)).toEqual({
      type: 'doc', content: [{ type: 'paragraph', content: [text('a', [bold]), text('b'), text('c', [link])] }],
    })
  })

  it('has nothing to reset in text without a colour', () => {
    const start = state([text('plain', [bold])], 1, 6)
    expect(colorAt(start)).toBeNull()
    expect(colorTransaction(start, colorTarget(start), null)).toBeNull()
  })

  it('reads the colour of a selection in one colour', () => {
    expect(colorAt(state([text('ab', [color('#ABCDEF')])], 1, 3))).toBe('#ABCDEF')
  })
})

describe('the colour at the cursor', () => {
  it('colours the next typed text only, keeping the stored bold', () => {
    const start = state([text('ab')], 2)
    const withBold = start.apply(start.tr.addStoredMark(schema.marks.bold!.create()))
    const tr = colorTransaction(withBold, colorTarget(withBold), '#ff5733')

    expect(tr).not.toBeNull()
    expect(tr).not.toBe('stale')
    const next = withBold.apply(tr as Exclude<typeof tr, null | 'stale'>)
    expect(next.doc.eq(withBold.doc)).toBe(true)
    expect((tr as Exclude<typeof tr, null | 'stale'>).docChanged).toBe(false)
    expect(next.storedMarks?.map(mark => mark.type.name).sort()).toEqual(['bold', 'textStyle'])
    expect(colorAt(next)).toBe('#ff5733')

    const typed = next.apply(next.tr.insertText('X'))
    expect(normalizeRichText(typed.doc.toJSON()).content![0]!.content).toEqual([text('a'), text('X', [bold, color('#ff5733')]), text('b')])
  })

  it('resets the colour of the next typed text, not of the text around it', () => {
    const start = state([text('red', [color('#ff5733'), bold])], 2)
    expect(colorAt(start)).toBe('#ff5733')
    const tr = colorTransaction(start, colorTarget(start), null) as Exclude<ReturnType<typeof colorTransaction>, null | 'stale'>

    expect(tr.docChanged).toBe(false)
    const next = start.apply(tr)
    expect(next.doc.eq(start.doc)).toBe(true)
    expect(next.storedMarks?.map(mark => mark.type.name)).toEqual(['bold'])
  })

  it('makes no transaction for the colour the cursor already has', () => {
    const start = state([text('red', [color('#ff5733')])], 2)
    expect(colorTransaction(start, colorTarget(start), '#FF5733')).toBeNull()
  })
})

describe('a picker opened for other text', () => {
  it('applies nothing once the document changed, whatever the positions', () => {
    const start = state([text('Hello world')], 7, 12)
    const target = colorTarget(start)
    const changed = start.apply(start.tr.insertText('Hey ', 1))

    expect(colorTransaction(changed, target, '#ff5733')).toBe('stale')
    expect(colorTransaction(changed, target, null)).toBe('stale')
  })

  it('applies nothing once the selection moved', () => {
    const start = state([text('Hello world')], 7, 12)
    const target = colorTarget(start)
    const moved = start.apply(start.tr.setSelection(TextSelection.create(start.doc, 1, 6)))

    expect(colorTransaction(moved, target, '#ff5733')).toBe('stale')
  })

  it('applies nothing to another document with the same text', () => {
    const one = state([text('same')], 1, 5)
    const other = state([text('same')], 1, 5)

    expect(colorTransaction(other, colorTarget(one), '#ff5733')).toBe('stale')
  })
})
