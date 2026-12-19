import { CMS_DISPLAY_NAME_MAX } from '../types/users'

/**
 * The rule for the name a person gives (015 invitation, 023 «My account»),
 * built from one set of code point ranges (X-3, X-7, X-8). The database applies
 * the same ranges (`cms_display_name_ok`, migration 20261226100000, generated
 * from these lists — tests/account-session.test.ts compares them), so the page,
 * the server and the database agree without depending on either engine's
 * Unicode tables.
 *
 * A name must have at least one meaningful visible character: one that is not
 * a space, not a control and not invisible. «Invisible» is Unicode's
 * Default_Ignorable_Code_Point (Unicode 15.1, a stable property: zero-width
 * characters, bidi marks, the soft hyphen, Hangul fillers, variation selectors,
 * tags…) plus blanks that are not in it (the Braille blank, Egyptian
 * hieroglyph format controls). Such characters may stand inside a name — ZWJ
 * in emoji, ZWNJ in Persian, LRM / ALM in mixed scripts — but not at its
 * start; at its end only the modifiers that complete the character before
 * them (variation selectors, emoji tags, CGJ, Mongolian and Khmer signs).
 * Characters that reorder or hide text — bidi embedding / override / isolate,
 * line and paragraph separators, the BOM, interlinear annotation controls —
 * are refused anywhere. Letters, marks, digits, symbols of any script and emoji
 * are allowed. Residual: a name made only of combining marks counts as visible.
 */

/** An inclusive range of code points. */
export type CodeRange = readonly [number, number]

/** Spaces (an explicit list: the same in JS and in the database, whatever its locale). */
const SPACE: CodeRange[] = [
  [0x09, 0x0D], [0x20, 0x20], [0x85, 0x85], [0xA0, 0xA0], [0x1680, 0x1680], [0x2000, 0x200A],
  [0x2028, 0x2029], [0x202F, 0x202F], [0x205F, 0x205F], [0x3000, 0x3000],
]

/** C0, DEL, C1 (the check of 015 refuses them in the database too). */
const CONTROL: CodeRange[] = [[0x00, 0x1F], [0x7F, 0x9F]]

/** Unicode 15.1 Default_Ignorable_Code_Point (DerivedCoreProperties.txt). */
export const DEFAULT_IGNORABLE: CodeRange[] = [
  [0xAD, 0xAD], [0x34F, 0x34F], [0x61C, 0x61C], [0x115F, 0x1160], [0x17B4, 0x17B5], [0x180B, 0x180F],
  [0x200B, 0x200F], [0x202A, 0x202E], [0x2060, 0x206F], [0x3164, 0x3164], [0xFE00, 0xFE0F],
  [0xFEFF, 0xFEFF], [0xFFA0, 0xFFA0], [0xFFF0, 0xFFF8], [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A],
  [0xE0000, 0xE0FFF],
]

/** Blanks outside that property: the Braille pattern blank, Egyptian hieroglyph format controls. */
const BLANK: CodeRange[] = [[0x2800, 0x2800], [0x13430, 0x1343F]]

/** Invisible characters that complete the one before them, so they may end a name (emoji with VS16, tag flags). */
const MODIFIER: CodeRange[] = [
  [0x34F, 0x34F], [0x17B4, 0x17B5], [0x180B, 0x180D], [0x180F, 0x180F], [0xFE00, 0xFE0F],
  [0xE0020, 0xE007F], [0xE0100, 0xE01EF],
]

/** Refused anywhere: they reorder or hide text, or break the line. */
const SPOOFING: CodeRange[] = [[0x2028, 0x2029], [0x202A, 0x202E], [0x2066, 0x2069], [0xFEFF, 0xFEFF], [0xFFF9, 0xFFFB]]

function union(...sets: CodeRange[][]): CodeRange[] {
  const sorted = sets.flat().map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []

  for (const [a, b] of sorted) {
    const last = out.at(-1)

    if (last && a <= last[1] + 1) {
      last[1] = Math.max(last[1], b)
    } else {
      out.push([a, b])
    }
  }

  return out
}

function minus(set: CodeRange[], remove: CodeRange[]): CodeRange[] {
  let out: CodeRange[] = union(set)

  for (const [ra, rb] of union(remove)) {
    out = out.flatMap(([a, b]): CodeRange[] => {
      if (rb < a || ra > b) {
        return [[a, b]]
      }

      return [...(a < ra ? [[a, ra - 1] as const] : []), ...(rb < b ? [[rb + 1, b] as const] : [])]
    })
  }

  return out
}

const INVISIBLE = union(SPACE, DEFAULT_IGNORABLE, BLANK)

/** The four character classes of the rule, as code point ranges (also written into the database function). */
export const DISPLAY_NAME_CLASSES = {
  /** Refused anywhere. */
  spoofing: union(SPOOFING),
  /** Not the first character. */
  start: INVISIBLE,
  /** Not the last character. */
  end: minus(INVISIBLE, MODIFIER),
  /** At least one character outside this class. */
  notVisible: union(INVISIBLE, CONTROL),
} as const

function jsClass(ranges: readonly CodeRange[]): string {
  const hex = (n: number) => `\\u{${n.toString(16).toUpperCase()}}`
  return ranges.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join('')
}

const CONTROL_RE = new RegExp(`[${jsClass(CONTROL)}]`, 'u')
const SPOOFING_RE = new RegExp(`[${jsClass(DISPLAY_NAME_CLASSES.spoofing)}]`, 'u')
const START_RE = new RegExp(`^[${jsClass(DISPLAY_NAME_CLASSES.start)}]`, 'u')
const END_RE = new RegExp(`[${jsClass(DISPLAY_NAME_CLASSES.end)}]$`, 'u')
const VISIBLE_RE = new RegExp(`[^${jsClass(DISPLAY_NAME_CLASSES.notVisible)}]`, 'u')

/** Why a name is refused, for the message next to the field (023): nothing visible, too long, or characters a name may not have. */
export type DisplayNameProblem = 'required' | 'too_long' | 'invalid'

export function displayNameProblem(value: unknown): DisplayNameProblem | null {
  if (typeof value !== 'string') {
    return 'required'
  }

  const name = value.trim()

  if (!name || !VISIBLE_RE.test(name)) {
    return 'required'
  }

  if ([...name].length > CMS_DISPLAY_NAME_MAX) {
    return 'too_long'
  }

  return CONTROL_RE.test(name) || SPOOFING_RE.test(name) || START_RE.test(name) || END_RE.test(name)
    ? 'invalid'
    : null
}

/**
 * The name, trimmed, when it follows the rule (1–CMS_DISPLAY_NAME_MAX code
 * points, as `char_length` counts them); null otherwise. The page and the
 * server use this one rule; the database has the last word.
 */
export function readDisplayName(value: unknown): string | null {
  return displayNameProblem(value) === null ? (value as string).trim() : null
}
