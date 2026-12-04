<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { Editor } from '@tiptap/vue-3'
import type { CmsRichTextValue } from '../types/primitives'
import { isRichTextDoc } from '../primitives/rich-text'
import { stableStringify } from '../primitives/paths'
import { useAdminI18n } from '../admin/useAdminI18n'
import { normalizeRichText } from './rich-text'
import { richTextExtensions, useRichTextFormat } from './rich-text-editor'
import RichTextColor from './RichTextColor.vue'

/**
 * A rich text field of an admin form (010c-3, the Texts screen): the editor
 * and commands of Edit Mode (rich-text-editor.ts) in a field that looks like
 * AdminInput. The toolbar is always there (its buttons off while the field
 * takes no input). `v-model` is the stored format (C-49), normalized;
 * null while empty. Loaded on demand: it brings Tiptap (admin chunk only).
 */
const props = defineProps<{
  label: string
  /** Keeps the label for screen readers only (a table cell has its own header). */
  hideLabel?: boolean
  disabled?: boolean
  maxLength?: number | null
  placeholder?: string
  error?: string
}>()

const model = defineModel<CmsRichTextValue | null>({ default: null })
const emit = defineEmits<{ blur: [], focus: [] }>()

const { t } = useAdminI18n()
const id = useId()
const mount = ref<HTMLElement | null>(null)
const editor = shallowRef<Editor | null>(null)
const focused = ref(false)
const format = useRichTextFormat(editor)
const { active, length, linkOpen, href, hrefError, openLink, closeLink, applyLink } = format
const linkForm = format.linkForm
let lastWritten = stableStringify(model.value)

function isEmpty(value: CmsRichTextValue): boolean {
  return !(value.content ?? []).some(block => (block.content ?? []).some(node => node.type === 'text' && node.text.trim() !== ''))
}

onMounted(() => {
  if (!mount.value) {
    return
  }

  editor.value = new Editor({
    element: { mount: mount.value },
    content: isRichTextDoc(model.value) ? model.value : '',
    editable: !props.disabled,
    extensions: richTextExtensions({ undo: true }),
    editorProps: {
      attributes: {
        'spellcheck': 'true',
        'class': 'rich-input__content',
        'role': 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': `${id}-label`,
      },
    },
    onFocus: () => {
      focused.value = true
      emit('focus')
    },
    onBlur: ({ event }) => {
      // Moving to the toolbar or the link form keeps the field open.
      const next = (event as FocusEvent | undefined)?.relatedTarget as Node | null

      if (next && rootEl.value?.contains(next)) {
        return
      }

      focused.value = false
      emit('blur')
    },
    onUpdate: ({ editor: instance }) => {
      const value = normalizeRichText(instance.getJSON())
      const next = isEmpty(value) ? null : value
      lastWritten = stableStringify(next)
      model.value = next
    },
  })
})

// A value from outside (Copy original, a conflict resolved, another document).
watch(model, (value) => {
  const instance = editor.value
  const written = stableStringify(value)

  if (!instance || written === lastWritten) {
    return
  }

  lastWritten = written
  instance.commands.setContent(isRichTextDoc(value) ? value : '', { emitUpdate: false })
}, { deep: true })

watch(() => props.disabled, (disabled) => {
  // Not an edit: switching the field on or off must not emit an update (it would write the
  // normalized value of a document nobody changed, e.g. one that came from an Import).
  editor.value?.setEditable(!disabled, false)
})

onBeforeUnmount(() => {
  editor.value?.destroy()
})

const rootEl = ref<HTMLElement | null>(null)
const empty = computed(() => model.value === null)
const tooLong = computed(() => props.maxLength != null && length.value > props.maxLength)

function leaveToolbar(event: FocusEvent) {
  const next = event.relatedTarget as Node | null

  if (!next || !rootEl.value?.contains(next)) {
    focused.value = false
    emit('blur')
    // The toolbar stays, so a link form left behind closes. A moment later: focus also
    // "leaves" when the button that opened the form is replaced by it.
    setTimeout(() => {
      if (!rootEl.value?.contains(document.activeElement)) {
        linkOpen.value = false
        format.closeColor(false)
      }
    })
  }
}
</script>

<template>
  <div
    ref="rootEl"
    class="rich-input"
    :class="{ 'rich-input--focused': focused, 'rich-input--disabled': disabled, 'rich-input--error': error || tooLong }"
    @focusout="leaveToolbar"
  >
    <span
      :id="`${id}-label`"
      class="rich-input__label"
      :class="{ 'rich-input__label--hidden': hideLabel }"
    >{{ label }}</span>
    <div class="rich-input__toolbar">
      <template v-if="!linkOpen || disabled">
        <AdminButton
          variant="ghost"
          size="xs"
          icon-only
          :disabled="disabled"
          :aria-pressed="active('bold')"
          :title="t('cms.editor.richText.bold')"
          :aria-label="t('cms.editor.richText.bold')"
          @mousedown.prevent
          @click="format.toggleBold"
        >
          <Icon
            name="lucide:bold"
            aria-hidden="true"
          />
        </AdminButton>
        <AdminButton
          variant="ghost"
          size="xs"
          icon-only
          :disabled="disabled"
          :aria-pressed="active('italic')"
          :title="t('cms.editor.richText.italic')"
          :aria-label="t('cms.editor.richText.italic')"
          @mousedown.prevent
          @click="format.toggleItalic"
        >
          <Icon
            name="lucide:italic"
            aria-hidden="true"
          />
        </AdminButton>
        <RichTextColor
          :format="format"
          :disabled="disabled"
        />
        <AdminButton
          variant="ghost"
          size="xs"
          icon-only
          :disabled="disabled"
          :aria-pressed="active('link')"
          :title="t('cms.editor.richText.link')"
          :aria-label="t('cms.editor.richText.link')"
          @mousedown.prevent
          @click="openLink"
        >
          <Icon
            name="lucide:link"
            aria-hidden="true"
          />
        </AdminButton>
        <AdminButton
          v-if="active('link') && !disabled"
          variant="ghost"
          size="xs"
          icon-only
          :title="t('cms.editor.richText.unlink')"
          :aria-label="t('cms.editor.richText.unlink')"
          @mousedown.prevent
          @click="format.unlink"
        >
          <Icon
            name="lucide:unlink"
            aria-hidden="true"
          />
        </AdminButton>
        <span
          v-if="maxLength"
          class="rich-input__count"
          :class="{ 'rich-input__count--over': tooLong }"
        >{{ length }} / {{ maxLength }}</span>
      </template>
      <form
        v-else
        ref="linkForm"
        class="rich-input__link"
        @submit.prevent="applyLink"
        @keydown.esc.stop.prevent="closeLink"
      >
        <AdminInput
          v-model="href"
          :label="t('cms.editor.richText.linkPrompt')"
          hide-label
          :placeholder="t('cms.editor.richText.linkPrompt')"
          :error="hrefError"
          size="sm"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
        />
        <AdminButton
          variant="secondary"
          size="xs"
          @click="closeLink"
        >
          {{ t('cms.editor.leave.cancel') }}
        </AdminButton>
        <AdminButton
          variant="primary"
          size="xs"
          type="submit"
        >
          {{ t('cms.editor.field.done') }}
        </AdminButton>
      </form>
    </div>
    <!-- The placeholder shares the cell of the editor: a long one makes the field taller. -->
    <div class="rich-input__body">
      <div
        ref="mount"
        class="rich-input__editor"
      />
      <span
        v-if="empty && placeholder"
        class="rich-input__placeholder"
        aria-hidden="true"
      >{{ placeholder }}</span>
    </div>
    <p
      v-if="error"
      class="rich-input__error"
    >
      {{ error }}
    </p>
  </div>
</template>

<style scoped>
.rich-input {
  position: relative;
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-card);
}

.rich-input--focused {
  border-color: var(--cms-ring);
  box-shadow: var(--cms-focus-ring-field);
}

.rich-input--error {
  border-color: var(--cms-destructive);
}

.rich-input--disabled {
  border-color: var(--cms-border-disabled);
  background: var(--cms-surface-disabled);
  color: var(--cms-text-disabled);
}

.rich-input__label--hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.rich-input__label:not(.rich-input__label--hidden) {
  display: block;
  padding: var(--cms-space-1) var(--cms-space-2) 0;
  font-size: var(--cms-type-label-size);
  font-weight: var(--cms-type-label-weight);
}

.rich-input__toolbar {
  display: flex;
  align-items: center;
  gap: var(--cms-space-1);
  padding: 2px var(--cms-space-1);
  border-bottom: var(--cms-border-width) solid var(--cms-border-subtle);
}

.rich-input__count {
  margin-left: auto;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  font-variant-numeric: tabular-nums;
}

.rich-input__count--over {
  color: var(--cms-destructive-text);
}

.rich-input__link {
  display: flex;
  flex: 1;
  align-items: flex-start;
  gap: var(--cms-space-1);
}

.rich-input__link > :first-child {
  flex: 1;
}

.rich-input :deep(.rich-input__content) {
  padding: var(--cms-space-2) var(--cms-space-3);
  outline: none;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  overflow-wrap: anywhere;
}

.rich-input :deep(.rich-input__content p) {
  margin: 0;
}

.rich-input :deep(.rich-input__content p + p) {
  margin-top: var(--cms-space-2);
}

/* Text a white field would hide (a white or very light colour): a faint outline, here only. */
.rich-input :deep(.rich-input__content [data-cms-color-light]) {
  text-shadow: 0 0 1px rgb(0 0 0 / 60%);
}

.rich-input :deep(.rich-input__content a) {
  color: var(--cms-primary);
  text-decoration: underline;
}

.rich-input :deep(.rich-input__content:focus),
.rich-input :deep(.rich-input__content:focus-visible) {
  outline: none;
  box-shadow: none;
}

.rich-input__body {
  display: grid;
}

.rich-input__editor,
.rich-input__placeholder {
  grid-area: 1 / 1;
  min-width: 0;
}

.rich-input__placeholder {
  padding: var(--cms-space-2) var(--cms-space-3);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  white-space: pre-line;
  overflow-wrap: anywhere;
  pointer-events: none;
}

.rich-input__error {
  margin: 0;
  padding: 0 var(--cms-space-3) var(--cms-space-1);
  color: var(--cms-destructive-text);
  font-size: var(--cms-type-helper-size);
}
</style>
