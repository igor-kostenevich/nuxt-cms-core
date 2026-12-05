<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import type { CmsRichTextValue } from '../../../types/primitives'
import type { CmsTextValue } from '../../../data/repositories/texts-documents.repository'
import type { CmsTextUnit } from '../../../data/repositories/texts-screen.repository'
import type { TextSaveState } from '../../../admin/texts-autosave'
import { countCharacters, hasText, originalOf, plainOf, richFromText, type TextRowMeta } from '../../../admin/texts-rows'
import { exceedsLimit } from '../../../admin/texts-status'
import { useAdminI18n } from '../../../admin/useAdminI18n'
import { isRichTextDoc, renderRichText } from '../../../primitives/rich-text'

// One text of the Texts screen (010c-3): the original (while translating),
// the field and its save state. No column for the name (019): it labels the
// field for assistive technology and the hover title, and shows as a small
// label only where the text alone may not say what it is (`labelled`). A rich
// text is edited with the editor of Edit Mode, loaded only when a rich text is
// on screen; its original shows formatted through the site's renderer.
const RichTextInput = defineAsyncComponent(() => import('../../../editor/RichTextInput.vue'))

const props = defineProps<{
  unit: CmsTextUnit
  meta: TextRowMeta
  translating: boolean
  value: CmsTextValue
  state?: TextSaveState
  disabled: boolean
  /** Name of the text, e.g. "Heading · item 2": the field's accessible name. */
  name: string
  /** The name also shows, as a small label above the text. */
  labelled?: boolean
  /** Next to the label, muted: the key of a site text. */
  sub?: string | null
}>()

const emit = defineEmits<{
  change: [value: CmsTextValue]
  flush: []
  accept: []
  overwrite: []
}>()

const { t } = useAdminI18n()
const rich = computed(() => props.unit.leaf === 'rich')
const original = computed(() => originalOf(props.unit))
const fromCode = computed(() => props.unit.original === null && props.unit.codeText !== null)
/** The original of a rich text, formatted (the validated document, never HTML; links do not open). */
const richOriginal = computed(() => isRichTextDoc(original.value) ? original.value : null)

function OriginalRich() {
  return richOriginal.value ? renderRichText(richOriginal.value) : []
}

/** An empty field says what goes there: the text from code, else its name. */
const placeholder = computed(() => props.translating
  ? t('cms.texts.enterTranslation')
  : (props.unit.codeText || props.name))
/** The whole name on hover, with the key of a site text. */
const hoverTitle = computed(() => (props.sub ? `${props.name} · ${props.sub}` : props.name))
const text = computed(() => (typeof props.value === 'string' ? props.value : ''))
// Characters as the database counts them (code points), not UTF-16 units: an emoji is one.
const tooLong = computed(() => !rich.value && props.unit.maxLength != null && countCharacters(text.value) > props.unit.maxLength)
const rows = computed(() => {
  const value = text.value || plainOf(original.value)
  return Math.min(6, Math.max(1, Math.ceil(value.length / 56) + (value.match(/\n/g)?.length ?? 0)))
})

/**
 * What a field writes when it is empty: no translation; in the original, the
 * text from code (null) where there is one to return to, else an empty text
 * (a collection the original stores has no text from code).
 */
function emptyValue(): null | '' {
  return props.translating || props.unit.returnable ? null : ''
}

function stored(value: string): CmsTextValue {
  return value.trim() !== '' ? value : emptyValue()
}

function onText(value: string) {
  emit('change', stored(value))
}

function onRich(value: CmsRichTextValue | null) {
  emit('change', value ?? (emptyValue() === null ? null : { type: 'doc', content: [{ type: 'paragraph' }] }))
}

// Copy original: at once into an empty field, after a confirmation over a translation.
const confirmCopy = ref(false)

function copyOriginal() {
  if (hasText(props.value) && !confirmCopy.value) {
    confirmCopy.value = true
    return
  }

  confirmCopy.value = false
  const value = original.value
  // The text from code of a rich field is a plain string: written as a rich text document.
  emit('change', isRichTextDoc(value) ? structuredClone(value) : rich.value && typeof value === 'string' ? richFromText(value) : value)
  emit('flush')
}

function resetToCode() {
  emit('change', null)
  emit('flush')
}

const showTheirs = ref(false)
const status = computed(() => props.state?.status)
/**
 * Not saved because it is too long: the reason sits at the field, with no
 * Retry — the same value would be refused again; shortening it saves it.
 */
const refusedTooLong = computed(() => status.value === 'error' && exceedsLimit(props.unit, props.value))
const fieldError = computed(() => refusedTooLong.value
  ? t('cms.texts.tooLongNotSaved', { max: props.unit.maxLength ?? 0 })
  : tooLong.value ? t('cms.texts.tooLong', { max: props.unit.maxLength ?? 0 }) : undefined)
/** Actions show while the row has focus; Copy original also under an empty translation (and errors always). */
const actionsAlways = computed(() => status.value === 'error' || confirmCopy.value
  || (props.translating && !hasText(props.value) && hasText(original.value)))
</script>

<template>
  <div
    class="text-row"
    :class="{ 'text-row--missing': translating && unit.counted && !hasText(value) }"
  >
    <p
      v-if="labelled && !translating"
      class="text-row__label"
      :title="hoverTitle"
    >
      <span class="text-row__name">{{ name }}</span>
      <span
        v-if="sub"
        class="text-row__sub"
      >{{ sub }}</span>
    </p>

    <div
      v-if="translating"
      class="text-row__original"
      :class="{ 'text-row__original--code': fromCode, 'text-row__original--empty': !hasText(original) }"
      :title="hoverTitle"
    >
      <!-- While translating the name sits over the original: the field beside it keeps its place. -->
      <p
        v-if="labelled"
        class="text-row__label"
      >
        <span class="text-row__name">{{ name }}</span>
        <span
          v-if="sub"
          class="text-row__sub"
        >{{ sub }}</span>
      </p>
      <div
        v-if="richOriginal"
        class="text-row__rich"
        inert
      >
        <OriginalRich />
      </div>
      <template v-else-if="hasText(original)">
        {{ plainOf(original) }}
      </template>
      <template v-else>
        {{ t('cms.texts.emptyText') }}
      </template>
    </div>

    <div class="text-row__value">
      <RichTextInput
        v-if="rich"
        :model-value="isRichTextDoc(value) ? (value as CmsRichTextValue) : null"
        :label="name"
        hide-label
        :disabled="disabled"
        :max-length="unit.maxLength"
        :placeholder="placeholder"
        @update:model-value="onRich"
        @blur="emit('flush')"
      />
      <AdminInput
        v-else
        :model-value="text"
        :label="name"
        hide-label
        multiline
        :rows="rows"
        size="sm"
        :disabled="disabled"
        :placeholder="placeholder"
        :error="fieldError"
        @update:model-value="onText(String($event))"
        @blur="emit('flush')"
      />

      <div
        v-if="status === 'conflict'"
        class="text-row__conflict"
        role="alert"
      >
        <span>{{ t('cms.texts.changedElsewhere') }}</span>
        <button
          type="button"
          class="text-row__action"
          @click="showTheirs = !showTheirs"
        >
          {{ t('cms.texts.showTheirs') }}
        </button>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          class="text-row__action"
          @click="emit('overwrite')"
        >
          {{ t('cms.texts.overwrite') }}
        </button>
        <div
          v-if="showTheirs"
          class="text-row__theirs"
        >
          <span>{{ plainOf(state?.server) || t('cms.texts.emptyText') }}</span>
          <button
            type="button"
            class="text-row__action"
            @click="emit('accept'); showTheirs = false"
          >
            {{ t('cms.texts.useTheirs') }}
          </button>
        </div>
      </div>

      <div
        v-else-if="!disabled"
        class="text-row__actions"
        :class="{ 'text-row__actions--focus': !actionsAlways }"
      >
        <template v-if="translating && hasText(original)">
          <template v-if="confirmCopy">
            <span>{{ t('cms.texts.replaceTranslation') }}</span>
            <button
              type="button"
              class="text-row__action"
              @click="copyOriginal"
            >
              {{ t('cms.texts.replace') }}
            </button>
            <button
              type="button"
              class="text-row__action text-row__action--quiet"
              @click="confirmCopy = false"
            >
              {{ t('cms.common.cancel') }}
            </button>
          </template>
          <button
            v-else
            type="button"
            class="text-row__action"
            @click="copyOriginal"
          >
            <Icon
              name="lucide:copy"
              aria-hidden="true"
            />
            {{ t('cms.texts.copyOriginal') }}
          </button>
        </template>
        <button
          v-if="!translating && unit.returnable && unit.original !== null"
          type="button"
          class="text-row__action"
          @click="resetToCode"
        >
          {{ t('cms.texts.resetToCode') }}
        </button>
        <span
          v-if="refusedTooLong && rich"
          class="text-row__error"
        >
          {{ fieldError }}
        </span>
        <span
          v-else-if="status === 'error' && !refusedTooLong"
          class="text-row__error"
        >
          {{ t('cms.texts.notSaved') }}
          <button
            type="button"
            class="text-row__action"
            @click="emit('flush')"
          >
            {{ t('cms.texts.retry') }}
          </button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Columns from the table (--texts-columns): the original and the field, or the field alone. */
.text-row {
  display: grid;
  grid-template-columns: var(--texts-columns);
  column-gap: var(--cms-space-4);
  row-gap: 2px;
  align-items: start;
  padding: var(--cms-space-2) var(--cms-space-3);
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
}

/* The name: above the field (the original), or above the original (a translation). */
.text-row__label {
  display: flex;
  align-items: baseline;
  gap: var(--cms-space-2);
  min-width: 0;
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-micro-size);
  line-height: var(--cms-type-helper-line);
}

.text-row__original .text-row__label {
  margin-bottom: 2px;
  white-space: normal;
}

.text-row__name {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.text-row__sub {
  overflow: hidden;
  color: var(--cms-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.text-row__original {
  min-width: 0;
  padding-top: 5px;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.text-row__original--code,
.text-row__original--empty {
  color: var(--cms-text-secondary);
}

.text-row__rich {
  white-space: normal;
}

.text-row__rich :deep(p) {
  margin: 0;
}

.text-row__rich :deep(p + p) {
  margin-top: var(--cms-space-1);
}

.text-row__rich :deep(a) {
  color: var(--cms-primary);
  text-decoration: underline;
}

.text-row__value {
  display: grid;
  gap: var(--cms-space-1);
  min-width: 0;
}

.text-row--missing .text-row__value :deep(.admin-input__control),
.text-row--missing .text-row__value :deep(.rich-input) {
  border-color: var(--cms-warning-border);
}

.text-row__actions,
.text-row__conflict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-1) var(--cms-space-3);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.text-row__actions:empty,
.text-row__actions--focus {
  display: none;
}

.text-row:focus-within .text-row__actions--focus:not(:empty) {
  display: flex;
}

/* A text field as high as its text: no handle, no empty lines. */
.text-row__value :deep(textarea) {
  field-sizing: content;
  min-height: var(--cms-control-sm);
  max-height: 16rem;
  resize: none;
}

.text-row__conflict {
  color: var(--cms-destructive-text);
}

.text-row__theirs {
  display: flex;
  flex-basis: 100%;
  flex-wrap: wrap;
  gap: var(--cms-space-2);
  padding: var(--cms-space-1) var(--cms-space-2);
  border-left: 2px solid var(--cms-border);
  color: var(--cms-foreground);
  white-space: pre-line;
}

.text-row__action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--cms-primary);
  font: inherit;
  cursor: pointer;
}

.text-row__action:hover {
  text-decoration: underline;
}

.text-row__action--quiet {
  color: var(--cms-text-secondary);
}

.text-row__error {
  display: inline-flex;
  gap: var(--cms-space-2);
  color: var(--cms-destructive-text);
}
</style>
