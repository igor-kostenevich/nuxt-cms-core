import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { Mark, type Editor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { useAdminI18n } from '../admin/useAdminI18n'
import { toSafeHref } from '../primitives/link'
import { richTextColor } from '../primitives/rich-text'

/**
 * The rich text editor of Core, shared by Edit Mode (EditableRichText and its
 * panel) and the Texts screen (RichTextInput, 010c-3): one Tiptap
 * configuration and one set of formatting commands. Only the formatting the
 * stored format allows is enabled (MASTER_PLAN C-49); links go through the
 * same allow-list as the public render (`toSafeHref`). Editor and admin
 * chunks only: Tiptap never reaches the public runtime (C-21).
 */

/**
 * The text colour of the stored format: kept and shown, not yet chosen in the
 * toolbar. Only a span this editor wrote is read back (`data-cms-color`), so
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
          return color ? { 'style': `color: ${color}`, 'data-cms-color': color } : {}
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
 * its address checked as on the site), the length of the text. The toolbar
 * markup is the caller's.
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

    const bump = () => {
      tick.value++
    }

    instance.on('transaction', bump)
    detach = () => instance.off('transaction', bump)
  }, { immediate: true })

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

  return {
    active,
    length,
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
