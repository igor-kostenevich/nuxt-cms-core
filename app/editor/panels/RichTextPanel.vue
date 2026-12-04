<script setup lang="ts">
import { computed } from 'vue'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useEditor } from '../inject'
import type { FieldRegistration } from '../kinds'
import { useRichTextFormat } from '../rich-text-editor'
import RichTextColor from '../RichTextColor.vue'
import FieldCounter from './FieldCounter.vue'
import ResetButton from './ResetButton.vue'
import TranslationNote from './TranslationNote.vue'

// Formatting toolbar above a rich text field: only what the stored format
// supports (bold, italic, link, text colour; MASTER_PLAN C-49, 018). Format buttons keep the
// text selection: mousedown is prevented so the editor does not lose focus.
// The commands are shared with the Texts screen (rich-text-editor.ts).
const props = defineProps<{
  field: Extract<FieldRegistration, { kind: 'richText' }>
}>()

const { t } = useAdminI18n()
const { engine } = useEditor()
const editor = computed(() => props.field.api.editor)
const format = useRichTextFormat(editor)
const { active, length, toggleBold, toggleItalic, unlink, linkOpen, href, hrefError, linkForm: form, openLink, closeLink, applyLink } = format
const issue = computed(() => engine.issues.value.find(item => item.fieldId === props.field.id))
</script>

<template>
  <div class="ed-mini">
    <template v-if="!linkOpen">
      <AdminButton
        variant="ghost"
        size="xs"
        icon-only
        :aria-pressed="active('bold')"
        :title="t('cms.editor.richText.bold')"
        :aria-label="t('cms.editor.richText.bold')"
        @mousedown.prevent
        @click="toggleBold"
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
        :aria-pressed="active('italic')"
        :title="t('cms.editor.richText.italic')"
        :aria-label="t('cms.editor.richText.italic')"
        @mousedown.prevent
        @click="toggleItalic"
      >
        <Icon
          name="lucide:italic"
          aria-hidden="true"
        />
      </AdminButton>
      <RichTextColor :format="format" />
      <span
        class="ed-mini__divider"
        aria-hidden="true"
      />
      <AdminButton
        variant="ghost"
        size="xs"
        icon-only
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
        v-if="active('link')"
        variant="ghost"
        size="xs"
        icon-only
        :title="t('cms.editor.richText.unlink')"
        :aria-label="t('cms.editor.richText.unlink')"
        @mousedown.prevent
        @click="unlink"
      >
        <Icon
          name="lucide:unlink"
          aria-hidden="true"
        />
      </AdminButton>
      <span
        class="ed-mini__divider"
        aria-hidden="true"
      />
      <TranslationNote
        :field="field"
        compact
      />
      <FieldCounter
        v-if="field.maxLength"
        :length="length"
        :max="field.maxLength"
      />
      <span
        v-if="issue?.kind === 'required'"
        class="ed-mini__issue"
      >
        {{ t('cms.editor.field.required') }}
      </span>
      <ResetButton :field="field" />
    </template>

    <form
      v-else
      ref="form"
      class="ed-mini__link"
      @submit.prevent="applyLink"
      @keydown.esc.stop.prevent="closeLink"
    >
      <AdminInput
        v-model="href"
        :label="t('cms.editor.richText.linkPrompt')"
        :hint="t('cms.editor.link.destinationHint')"
        :error="hrefError"
        size="sm"
        name="cms-link-href"
        inputmode="url"
        autocomplete="off"
        spellcheck="false"
      />
      <div class="ed-actions">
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
      </div>
    </form>
  </div>
</template>
