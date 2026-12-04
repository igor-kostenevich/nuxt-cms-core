import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { richTextColor } from '../primitives/rich-text'

/**
 * Text colour of the rich text editor (018, C-49): the mark `textStyle` with
 * `color: #RRGGBB`. Pure helpers, no DOM: what a typed HEX means, the recent
 * colours of this browser, and the one transaction a colour makes.
 */

/** A typed colour as `#rrggbb`: `#abc`, `ABC`, `#AABBCC` are read; anything else is null. */
export function normalizeHex(input: string): string | null {
  let value = input.trim().toLowerCase()

  if (!value.startsWith('#')) {
    value = `#${value}`
  }

  if (/^#[0-9a-f]{3}$/.test(value)) {
    value = `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`
  }

  return richTextColor(value)
}

/** Two colours are the same: the case of the digits is not a change (as `cms_rich_text_canonical`). */
export function sameColor(a: unknown, b: unknown): boolean {
  const left = richTextColor(a)
  const right = richTextColor(b)
  return left !== null && right !== null && left.toLowerCase() === right.toLowerCase()
}

/** Text the eye barely tells from a white field (contrast to white under 1.6 : 1). */
export function isLightColor(color: unknown): boolean {
  const hex = typeof color === 'string' ? normalizeHex(color) : null

  if (!hex) {
    return false
  }

  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]

  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 1.6
}

// ── Recent colours (this browser only) ──────────────────────────────

export const RECENT_COLORS_KEY = 'cms_recent_colors'
export const RECENT_COLORS_LIMIT = 8

type ColorStorage = Pick<Storage, 'getItem' | 'setItem'>

function storageOf(storage?: ColorStorage | null): ColorStorage | null {
  if (storage !== undefined) {
    return storage
  }

  try {
    return globalThis.localStorage ?? null
  } catch {
    // Blocked storage (privacy settings) throws on access.
    return null
  }
}

/** The recent colours, newest first: valid, normalized, once each. A broken entry is an empty list. */
export function readRecentColors(storage?: ColorStorage | null): string[] {
  try {
    const raw = storageOf(storage)?.getItem(RECENT_COLORS_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []

    if (!Array.isArray(list)) {
      return []
    }

    const colors: string[] = []

    for (const item of list) {
      const color = typeof item === 'string' ? normalizeHex(item) : null

      if (color && !colors.includes(color)) {
        colors.push(color)
      }
    }

    return colors.slice(0, RECENT_COLORS_LIMIT)
  } catch {
    return []
  }
}

/** Puts a colour first; returns the list kept. Storage that cannot be written is ignored. */
export function rememberColor(color: string, storage?: ColorStorage | null): string[] {
  const hex = normalizeHex(color)
  const current = readRecentColors(storage)

  if (!hex) {
    return current
  }

  const next = [hex, ...current.filter(item => item !== hex)].slice(0, RECENT_COLORS_LIMIT)

  try {
    storageOf(storage)?.setItem(RECENT_COLORS_KEY, JSON.stringify(next))
  } catch {
    // Full or blocked storage: the list lives for this page only.
  }

  return next
}

// ── The transaction of a colour ─────────────────────────────────────

/** What the picker was opened for: this document and this selection, nothing else. */
export interface ColorTarget {
  doc: ProseMirrorNode
  from: number
  to: number
}

export function colorTarget(state: EditorState): ColorTarget {
  return { doc: state.doc, from: state.selection.from, to: state.selection.to }
}

/**
 * The colour at the selection, to start the picker from: of the next typed
 * text when the selection is empty. Null for no colour and for mixed colours
 * alike; Default color does not depend on it.
 */
export function colorAt(state: EditorState): string | null {
  const type = state.schema.marks.textStyle

  if (!type) {
    return null
  }

  const { from, to, empty, $from } = state.selection

  if (empty) {
    return richTextColor((state.storedMarks ?? $from.marks()).find(mark => mark.type === type)?.attrs.color)
  }

  let found: string | null | undefined

  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText || found === null) {
      return
    }

    const color = richTextColor(node.marks.find(mark => mark.type === type)?.attrs.color)

    if (found === undefined) {
      found = color
    } else if (!sameColor(found, color)) {
      found = null
    }
  })

  return found ?? null
}

/**
 * The transaction that gives the text of `target` a colour (null: the default
 * colour). `stale` when the document or the selection is not the one the
 * picker opened for: the colour must never land on other text, so positions
 * are not adjusted. Null when nothing would change (the same colour, nothing
 * to reset): no write and no draft come of it.
 *
 * An empty selection changes only the next typed text (stored marks, the
 * other stored marks kept); the text around it stays as it is.
 */
export function colorTransaction(state: EditorState, target: ColorTarget, color: string | null): Transaction | 'stale' | null {
  const type = state.schema.marks.textStyle

  if (!type || state.doc !== target.doc || state.selection.from !== target.from || state.selection.to !== target.to) {
    return 'stale'
  }

  const hex = color === null ? null : normalizeHex(color)

  if (color !== null && !hex) {
    return null
  }

  const { from, to, empty, $head } = state.selection
  const tr = state.tr

  if (empty) {
    const current = (state.storedMarks ?? $head.marks()).find(mark => mark.type === type)

    if (hex === null) {
      return current ? tr.removeStoredMark(type) : null
    }

    return sameColor(current?.attrs.color, hex) ? null : tr.addStoredMark(type.create({ color: hex }))
  }

  // Default color: every colour of the selection goes, mixed or one; the other marks stay.
  if (hex === null) {
    return state.doc.rangeHasMark(from, to, type) ? tr.removeMark(from, to, type) : null
  }

  let text = false
  let same = true

  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) {
      text = true
      same &&= sameColor(node.marks.find(mark => mark.type === type)?.attrs.color, hex)
    }
  })

  return !text || same ? null : tr.addMark(from, to, type.create({ color: hex }))
}
