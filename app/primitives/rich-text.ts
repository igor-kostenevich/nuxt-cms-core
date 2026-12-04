import { h, type VNodeChild } from 'vue'
import { resolveCmsLink } from './link'

// Renders the rich text JSON of MASTER_PLAN C-49 without Tiptap and without
// v-html. The document comes from the database unchecked, so every node is
// validated here and anything unknown is skipped.

export interface RenderRichTextOptions {
  /** Render paragraphs as inline content separated by `<br>`, e.g. inside a heading. */
  inline?: boolean
  /** Maps a site path to the current locale (the Client's link resolver). */
  localize?: (href: string) => string
}

type UnknownRecord = Record<string, unknown>

const TEXT_COLOR = /^#[0-9a-f]{6}$/i

/** A text colour of the stored format: `#RRGGBB`, nothing else. Same rule as `cms_rich_text_valid` in SQL. */
export function richTextColor(value: unknown): string | null {
  return typeof value === 'string' && TEXT_COLOR.test(value) ? value : null
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function childrenOf(node: UnknownRecord): unknown[] {
  return Array.isArray(node.content) ? node.content : []
}

function applyMark(child: VNodeChild, mark: UnknownRecord, options: RenderRichTextOptions): VNodeChild {
  switch (mark.type) {
    case 'bold':
      return h('strong', [child])
    case 'italic':
      return h('em', [child])
    case 'textStyle': {
      const color = richTextColor(isRecord(mark.attrs) ? mark.attrs.color : null)

      return color ? h('span', { style: `color: ${color}` }, [child]) : child
    }
    case 'link': {
      const attrs = isRecord(mark.attrs) ? mark.attrs : {}
      const link = resolveCmsLink(attrs.href, attrs.target === '_blank', options.localize)

      return link ? h('a', link, [child]) : child
    }
    default:
      return child
  }
}

function renderText(node: UnknownRecord, options: RenderRichTextOptions): VNodeChild | null {
  if (typeof node.text !== 'string' || !node.text) {
    return null
  }

  const marks = Array.isArray(node.marks) ? node.marks.filter(isRecord) : []
  // A repeated mark type is applied once, at its first position.
  const unique = marks.filter((mark, index) => marks.findIndex(other => other.type === mark.type) === index)

  // The colour goes innermost: a link has its own colour, which would hide a colour around it.
  unique.sort((a, b) => Number(a.type === 'textStyle') - Number(b.type === 'textStyle'))

  // Wrap from the last mark outwards, so the first mark ends up outermost.
  return unique.reduceRight<VNodeChild>((child, mark) => applyMark(child, mark, options), node.text)
}

function renderInline(paragraph: UnknownRecord, options: RenderRichTextOptions): VNodeChild[] {
  const children: VNodeChild[] = []

  for (const node of childrenOf(paragraph)) {
    if (!isRecord(node)) {
      continue
    }

    if (node.type === 'hardBreak') {
      children.push(h('br'))
    }
    else if (node.type === 'text') {
      const text = renderText(node, options)

      if (text !== null) {
        children.push(text)
      }
    }
  }

  return children
}

/** True for a rich text document; anything else (e.g. a plain string from an older format) is not. */
export function isRichTextDoc(value: unknown): value is UnknownRecord {
  return isRecord(value) && value.type === 'doc'
}

// Tags whose content model is phrasing only: a `<p>` inside them is invalid
// HTML that the browser re-parses, which breaks hydration.
const PHRASING_TAGS = new Set(['p', 'span', 'a', 'button', 'label', 'strong', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** Dev-only hint for a block rich text rendered into an inline-only tag. */
export function warnBlockInPhrasingTag(tag: string, inline: boolean): void {
  if (import.meta.dev && !inline && PHRASING_TAGS.has(tag.toLowerCase())) {
    console.warn(`[nuxt-cms-core] CmsRichText: tag "${tag}" cannot contain paragraphs. Add the "inline" prop.`)
  }
}

export function renderRichText(value: unknown, options: RenderRichTextOptions = {}): VNodeChild[] {
  if (!isRichTextDoc(value)) {
    return []
  }

  const paragraphs = childrenOf(value).filter(
    (node): node is UnknownRecord => isRecord(node) && node.type === 'paragraph',
  )

  if (options.inline) {
    return paragraphs.flatMap((paragraph, index) =>
      index === 0 ? renderInline(paragraph, options) : [h('br'), ...renderInline(paragraph, options)])
  }

  return paragraphs.map(paragraph => h('p', renderInline(paragraph, options)))
}
