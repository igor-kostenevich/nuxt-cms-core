import { Parser } from 'htmlparser2'
import type { CmsRichTextInline, CmsRichTextMark, CmsRichTextParagraph, CmsRichTextValue } from '../../types/primitives'
import { toSafeHref } from '../../primitives/link'
import { isRichTextDoc, richTextColor } from '../../primitives/rich-text'

/**
 * Rich text in a translation file (010c-4, C-124): the stored document as a
 * small subset of HTML and back — `p`, `br`, `strong` / `b`, `em` / `i`,
 * `a[href, target=_blank]`, `span[style="color: #RRGGBB"]`. Strict both ways: what the subset cannot say is
 * an error of the row, never dropped quietly; links pass the same allow-list
 * as the site (`toSafeHref`). The server checks the document again
 * (`cms_rich_text_valid`). Admin chunk only (htmlparser2).
 */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

function escape(value: string): string {
  return value.replace(/[&<>"]/g, char => ESCAPES[char]!)
}

/** Opening and closing tags of a text's marks: the link outside, then the colour, bold, italic. */
function wrap(text: string, marks: readonly CmsRichTextMark[] = []): string {
  const link = marks.find(mark => mark.type === 'link')
  let html = escape(text)

  if (marks.some(mark => mark.type === 'italic')) {
    html = `<em>${html}</em>`
  }

  if (marks.some(mark => mark.type === 'bold')) {
    html = `<strong>${html}</strong>`
  }

  const color = marks.find(mark => mark.type === 'textStyle')

  if (color) {
    html = `<span style="color: ${escape(color.attrs.color)}">${html}</span>`
  }

  if (link) {
    const target = link.attrs.target === '_blank' ? ' target="_blank"' : ''
    html = `<a href="${escape(link.attrs.href)}"${target}>${html}</a>`
  }

  return html
}

/** The stored document as HTML of the subset; one `<p>` per paragraph. */
export function richTextToHtml(doc: CmsRichTextValue): string {
  return (doc.content ?? [])
    .map(paragraph => `<p>${(paragraph.content ?? [])
      .map(node => (node.type === 'hardBreak' ? '<br>' : wrap(node.text, node.marks)))
      .join('')}</p>`)
    .join('')
}

/** A problem of a cell: a code of `cms.texts.file.problems.html.*` and its parameters. */
export interface HtmlProblem {
  code: string
  params?: Record<string, string | number>
}

export type HtmlResult = { doc: CmsRichTextValue } | { error: HtmlProblem }

const MARK_ORDER: readonly string[] = ['link', 'bold', 'italic', 'textStyle']

/** The only style of a `span`: one `color` with a `#RRGGBB` value. */
const COLOR_STYLE = /^\s*color\s*:\s*(#[0-9a-f]{6})\s*;?\s*$/i

const MARK_TAGS: Record<string, 'bold' | 'italic'> = { strong: 'bold', b: 'bold', em: 'italic', i: 'italic' }

/** An own tag of the subset: `constructor`, `__proto__`, `toString` are tags the subset does not know. */
function markOf(name: string): 'bold' | 'italic' | null {
  return Object.hasOwn(MARK_TAGS, name) ? MARK_TAGS[name]! : null
}

function sameMarks(a: readonly CmsRichTextMark[] | undefined, b: readonly CmsRichTextMark[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}

/** Adds a text node; next to a text node with the same marks it joins it (the parser hands text over in pieces). */
function pushText(list: CmsRichTextInline[], text: string, marks: readonly CmsRichTextMark[]) {
  const last = list.at(-1)

  if (last?.type === 'text' && sameMarks(last.marks, marks)) {
    last.text += text
    return
  }

  list.push(marks.length > 0 ? { type: 'text', text, marks: [...marks] } : { type: 'text', text })
}

/**
 * HTML of the subset as a document. Text without any tag is one paragraph.
 * Errors name the problem: an unknown tag or attribute, a duplicate
 * attribute, a tag closed implicitly or not at all, an unsafe link, a
 * paragraph inside a paragraph, text beside paragraphs.
 */
export function htmlToRichText(html: string): HtmlResult {
  const paragraphs: CmsRichTextParagraph[] = []
  const stack: { tag: string, mark?: CmsRichTextMark }[] = []
  let current: CmsRichTextInline[] | null = null
  const loose: CmsRichTextInline[] = []
  let attributes = new Map<string, number>()
  let error: HtmlProblem | null = null

  function fail(code: string, params?: Record<string, string | number>) {
    error ??= { code, params }
  }

  /**
   * The marks of the open tags, once each and in the order of the editor. Of
   * nested colours the inner one holds, as in HTML.
   */
  function marks(): CmsRichTextMark[] {
    const open = stack.filter(item => item.mark).map(item => item.mark!)
    const unique = open.filter((mark, index) => {
      if (mark.type === 'link') {
        return true
      }

      return mark.type === 'textStyle'
        ? open.findLastIndex(other => other.type === mark.type) === index
        : open.findIndex(other => other.type === mark.type) === index
    })
    return unique.sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type))
  }

  function target(): CmsRichTextInline[] {
    if (current) {
      return current
    }

    if (paragraphs.length > 0) {
      fail('textOutside')
    }

    return loose
  }

  const parser = new Parser({
    onattribute(name) {
      attributes.set(name, (attributes.get(name) ?? 0) + 1)
    },
    onopentag(name, attribs) {
      const duplicate = [...attributes].find(([, count]) => count > 1)
      const names = Object.keys(attribs)
      attributes = new Map()

      if (duplicate) {
        fail('duplicateAttribute', { name: duplicate[0], tag: name })
        return
      }

      if (name === 'p') {
        if (names.length > 0) {
          fail('noAttributes', { tag: 'p' })
        }

        if (current || stack.length > 0) {
          fail('paragraphInside')
        }

        if (loose.some(node => node.type !== 'text' || node.text.trim() !== '')) {
          fail('textOutside')
        }

        // Whitespace before the first paragraph is only layout.
        loose.length = 0
        current = []
        stack.push({ tag: 'p' })
        return
      }

      if (name === 'br') {
        if (names.length > 0) {
          fail('noAttributes', { tag: 'br' })
        }

        target().push({ type: 'hardBreak' })
        return
      }

      const mark = markOf(name)

      if (mark) {
        if (names.length > 0) {
          fail('noAttributes', { tag: name })
        }

        stack.push({ tag: name, mark: { type: mark } })
        return
      }

      if (name === 'span') {
        const color = names.length === 1 && names[0] === 'style' ? COLOR_STYLE.exec(attribs.style ?? '')?.[1] : undefined

        if (!color || !richTextColor(color)) {
          fail('spanColor')
          stack.push({ tag: name })
          return
        }

        stack.push({ tag: name, mark: { type: 'textStyle', attrs: { color } } })
        return
      }

      if (name === 'a') {
        const extra = names.filter(item => item !== 'href' && item !== 'target')
        const href = attribs.href ?? ''
        const safe = toSafeHref(href)

        if (extra.length > 0) {
          fail('linkAttributes', { names: extra.join(', ') })
        } else if (!safe) {
          fail('linkNotAllowed', { href: href.slice(0, 80) })
        } else if (attribs.target !== undefined && attribs.target !== '_blank') {
          fail('linkTarget')
        } else if (stack.some(item => item.tag === 'a')) {
          fail('linkInside')
        }

        stack.push({ tag: 'a', mark: { type: 'link', attrs: attribs.target === '_blank' ? { href, target: '_blank' } : { href } } })
        return
      }

      fail('tagNotAllowed', { tag: name.slice(0, 40) })
      stack.push({ tag: name })
    },
    ontext(text) {
      if (!current && stack.length === 0 && paragraphs.length > 0 && text.trim() === '') {
        // Whitespace between paragraphs (after the first one). Before one, and between
        // the tags of a text without paragraphs, it is a text: a space is meaningful.
        return
      }

      pushText(target(), text, marks())
    },
    onclosetag(name, isImplied) {
      if (name === 'br') {
        return
      }

      if (isImplied) {
        fail('tagNotClosed', { tag: name })
      }

      const open = stack.pop()

      if (!open || open.tag !== name) {
        fail('tagMismatch', { tag: name.slice(0, 40), open: open?.tag ?? '' })
        return
      }

      if (name === 'p' && current) {
        paragraphs.push(current.length > 0 ? { type: 'paragraph', content: current } : { type: 'paragraph' })
        current = null
      }
    },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: true })

  parser.write(html)
  parser.end()

  if (stack.length > 0 || current) {
    fail('tagNotClosed', { tag: stack.at(-1)?.tag ?? 'p' })
  }

  if (error) {
    return { error }
  }

  if (loose.length > 0) {
    if (paragraphs.length > 0) {
      return { error: { code: 'textOutside' } }
    }

    // Only layout (no word, no break): no paragraph.
    if (loose.some(node => node.type !== 'text' || node.text.trim() !== '')) {
      paragraphs.push({ type: 'paragraph', content: loose })
    }
  }

  return { doc: { type: 'doc', content: paragraphs } }
}

/**
 * A document as structure (the client side of cms_rich_text_canonical):
 * per paragraph, runs of text with their set of marks, adjacent runs with the
 * same marks joined. For tests of the round trip and a local Review hint.
 */
export function canonicalRichText(value: unknown): unknown {
  if (!isRichTextDoc(value)) {
    return null
  }

  return ((value as unknown as CmsRichTextValue).content ?? []).map((paragraph) => {
    const runs: ({ t: string, m: string } | 'br')[] = []

    for (const node of paragraph.content ?? []) {
      if (node.type === 'hardBreak') {
        runs.push('br')
        continue
      }

      if (node.text === '') {
        continue
      }

      const key = JSON.stringify((node.marks ?? [])
        .map((mark) => {
          if (mark.type === 'link') {
            return { type: 'link', href: mark.attrs.href, target: mark.attrs.target ?? null }
          }

          return mark.type === 'textStyle' ? { type: mark.type, color: mark.attrs.color.toLowerCase() } : { type: mark.type }
        })
        .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)))
      const last = runs.at(-1)

      if (last && last !== 'br' && last.m === key) {
        last.t += node.text
      } else {
        runs.push({ t: node.text, m: key })
      }
    }

    return runs
  })
}
