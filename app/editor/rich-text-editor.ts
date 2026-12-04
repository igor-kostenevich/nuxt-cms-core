import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { Mark, type Editor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { useAdminI18n } from '../admin/useAdminI18n'
import { toSafeHref } from '../primitives/link'
import { richTextColor } from '../primitives/rich-text'
import { colorAt, colorTarget, colorTransaction, isLightColor, type ColorTarget } from './text-color'

/**
 * The rich text editor of Core, shared by Edit Mode (EditableRichText and its
 * panel) and the Texts screen (RichTextInput, 010c-3): one Tiptap
 * configuration and one set of formatting commands. Only the formatting the
 * stored format allows is enabled (MASTER_PLAN C-49); links go through the
 * same allow-list as the public render (`toSafeHref`). Editor and admin
 * chunks only: Tiptap never reaches the public runtime (C-21).
 */

/**
 * The text colour of the stored format (C-49), chosen with RichTextColor
 * (018). Only a span this editor wrote is read back (`data-cms-color`), so
 * pasted pages bring no colours of their own.
 */
const TextColor = Mark.create({
  name: 'textStyle',
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: element => richTextColor(element.getAttribute('data-cms-color')),
        renderHTML: (attributes) => {
          const color = richTextColor(attributes.color)

          if (!color) {
            return {}
          }

          // `data-cms-color-light`: the Texts screen outlines text a white field would hide.
          return { 'style': `color: ${color}`, 'data-cms-color': color, 'data-cms-color-light': isLightColor(color) ? '' : null }
        },
      },
    }
  },
  parseHTML() {
    return [{
      tag: 'span[data-cms-color]',
      getAttrs: element => (richTextColor(element.getAttribute('data-cms-color')) ? null : false),
    }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0]
  },
})

/**
 * Extensions of every Core rich text editor. `undo`: Edit Mode leaves undo to
 * the Engine (C-12, one step per editing session); a standalone input keeps
 * Tiptap's own.
 */
export function richTextExtensions(options: { undo: boolean }) {
  return [
    StarterKit.configure({
      blockquote: false,
      bulletList: false,
      code: false,
      codeBlock: false,
      dropcursor: false,
      gapcursor: false,
      heading: false,
      horizontalRule: false,
      listItem: false,
      listKeymap: false,
      orderedList: false,
      strike: false,
      trailingNode: false,
      underline: false,
      ...(options.undo ? {} : { undoRedo: false as const }),
      link: {
        openOnClick: false,
        autolink: false,
        HTMLAttributes: { rel: null, target: null, class: null },
        isAllowedUri: url => toSafeHref(url) !== null,
      },
    }),
    TextColor,
  ]
}

/**
 * Formatting commands and state of one editor: bold, italic, a link (with
 * its address checked as on the site), the text colour, the length of the
 * text. The toolbar markup is the caller's.
 */
export function useRichTextFormat(editor: Ref<Editor | null | undefined>) {
  const { t } = useAdminI18n()
  const tick = ref(0)
  let detach: (() => void) | null = null

  watch(editor, (instance) => {
    detach?.()
    detach = null

    if (!instance) {
      return
    }

    const bump = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      tick.value++

      // The text the colour was chosen for is not there any more: never apply it elsewhere.
      if (transaction.docChanged) {
        closeColor(false)
      }
    }
    const destroyed = () => closeColor(false)

    instance.on('transaction', bump)
    instance.on('destroy', destroyed)
    detach = () => {
      instance.off('transaction', bump)
      instance.off('destroy', destroyed)
    }
  }, { immediate: true })

  // Another editor (a field reused, another field of Edit Mode): what was chosen is not for it.
  watch(editor, () => closeColor(false))

  onBeforeUnmount(() => detach?.())

  function active(name: string): boolean {
    void tick.value
    return editor.value?.isActive(name) ?? false
  }

  const length = computed(() => {
    void tick.value
    // Code points, as the database counts a text (an emoji is one character).
    let count = 0

    for (const _ of editor.value?.state.doc.textContent ?? '') {
      count++
    }

    return count
  })

  const linkOpen = ref(false)
  const href = ref('')
  const hrefError = computed(() => href.value.trim() === '' || toSafeHref(href.value.trim()) !== null
    ? undefined
    : t('cms.editor.link.types.invalid'))
  /** The link form, to focus its field when it opens. */
  const linkForm = ref<HTMLFormElement | null>(null)

  async function openLink() {
    closeColor(false)
    href.value = (editor.value?.getAttributes('link').href as string | undefined) ?? ''
    linkOpen.value = true
    await nextTick()
    linkForm.value?.querySelector('input')?.focus()
  }

  function closeLink() {
    linkOpen.value = false
    editor.value?.commands.focus()
  }

  function applyLink() {
    const instance = editor.value

    if (!instance || hrefError.value) {
      return
    }

    const chain = instance.chain().focus().extendMarkRange('link')

    if (href.value.trim() === '') {
      chain.unsetLink().run()
    } else {
      chain.setLink({ href: href.value.trim() }).run()
    }

    linkOpen.value = false
  }

  // ── Text colour (018) ──────────────────────────────────────────────
  const colorOpen = ref(false)
  /** The document and selection the picker was opened for; a colour lands there or nowhere. */
  const colorFor = shallowRef<ColorTarget | null>(null)

  /** The colour at the selection: of the next typed text when it is empty. Null: none or mixed. */
  const color = computed(() => {
    void tick.value
    const state = editor.value?.state
    return state ? colorAt(state) : null
  })

  /** Opens the picker for the selection as it is now. Reads only: no transaction, no draft. */
  function openColor() {
    const instance = editor.value

    if (!instance?.isEditable) {
      return
    }

    linkOpen.value = false
    colorFor.value = colorTarget(instance.state)
    colorOpen.value = true
  }

  /** Closes the picker; `refocus` gives focus back to the text (not after a click elsewhere). */
  function closeColor(refocus = true) {
    if (!colorOpen.value) {
      return
    }

    colorOpen.value = false
    colorFor.value = null

    if (refocus) {
      editor.value?.commands.focus()
    }
  }

  /**
   * A colour (null: the default) on the text the picker was opened for. A
   * change of the document, the selection or the field since then closes it
   * without applying. The same colour makes no transaction, so no write; an
   * empty selection changes only stored marks, which write nothing either.
   */
  function applyColor(value: string | null) {
    const instance = editor.value
    const target = colorFor.value

    if (!instance || !target || !instance.isEditable) {
      closeColor(false)
      return false
    }

    const tr = colorTransaction(instance.state, target, value)

    if (tr === 'stale') {
      closeColor(false)
      return false
    }

    // Closed first: the dispatch below changes the document, which closes a picker still open.
    colorOpen.value = false
    colorFor.value = null

    if (tr) {
      instance.view.dispatch(tr)
    }

    instance.commands.focus()
    return true
  }

  return {
    active,
    length,
    color,
    colorOpen,
    openColor,
    closeColor,
    applyColor,
    toggleBold: () => editor.value?.chain().focus().toggleBold().run(),
    toggleItalic: () => editor.value?.chain().focus().toggleItalic().run(),
    unlink: () => editor.value?.chain().focus().extendMarkRange('link').unsetLink().run(),
    linkOpen,
    href,
    hrefError,
    linkForm,
    openLink,
    closeLink,
    applyLink,
  }
}
