<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'

// The texts of a Settings field in the other languages (C-82, 024): folded
// away, since most of the time only the default value changes; the summary
// says how many are filled in. Empty shows the default language's value.
// Only on a multilingual site.
const props = defineProps<{
  /** Stable id prefix of the fields (`site-name`, `address`). */
  id: string
  languages: { code: string, label: string }[]
  /** Text of each language, by code (edited in place). */
  values: Record<string, string>
  /** The default value, shown as a placeholder. */
  placeholder?: string
  multiline?: boolean
  disabled?: boolean
  /** Field errors by language code. */
  errors?: Record<string, string | undefined>
  /** What an empty field shows on the site, above the fields. */
  note?: string
}>()

const emit = defineEmits<{ input: [code: string, value: string], blur: [code: string] }>()
const open = defineModel<boolean>('open', { default: false })
const { t } = useAdminI18n()

const filled = computed(() => props.languages.filter(language => props.values[language.code]?.trim()).length)
</script>

<template>
  <div class="settings-translations">
    <button
      type="button"
      class="settings-translations__toggle"
      :aria-expanded="open"
      :aria-controls="`${id}-translations`"
      @click="open = !open"
    >
      <Icon
        name="lucide:chevron-right"
        class="settings-translations__chevron"
        aria-hidden="true"
      />
      {{ t('cms.settings.otherLanguages', { filled, total: languages.length }) }}
    </button>
    <div
      v-show="open"
      :id="`${id}-translations`"
      class="settings-translations__list"
    >
      <p
        v-if="note"
        class="settings-translations__note"
      >
        {{ note }}
      </p>
      <AdminInput
        v-for="language in languages"
        :key="language.code"
        :model-value="values[language.code] ?? ''"
        :label="language.label"
        :placeholder="placeholder"
        :disabled="disabled"
        :error="errors?.[language.code]"
        :name="`${id}-${language.code}`"
        :lang="language.code"
        :multiline="multiline"
        :rows="multiline ? 2 : undefined"
        size="sm"
        type="text"
        @update:model-value="emit('input', language.code, $event)"
        @blur="emit('blur', language.code)"
      />
    </div>
  </div>
</template>

<style scoped>
.settings-translations {
  display: grid;
  gap: var(--cms-space-2);
  margin-top: calc(var(--cms-space-2) * -1);
}

.settings-translations__toggle {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: var(--cms-space-2);
  padding: var(--cms-space-1) 0;
  border: 0;
  background: transparent;
  color: var(--cms-primary);
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  font-weight: var(--cms-type-label-weight);
  cursor: pointer;
}

.settings-translations__toggle:focus-visible {
  outline: none;
  border-radius: var(--cms-radius-sm);
  box-shadow: var(--cms-focus-ring);
}

.settings-translations__chevron {
  transition: transform 120ms ease;
}

.settings-translations__toggle[aria-expanded="true"] .settings-translations__chevron {
  transform: rotate(90deg);
}

.settings-translations__list {
  display: grid;
  gap: var(--cms-space-2);
  padding-inline-start: var(--cms-space-6);
}

.settings-translations__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-label-line);
}

/* One row per language: the name on the left, the field on the right. */
.settings-translations__list :deep(.admin-input) {
  display: grid;
  grid-template-columns: minmax(7rem, 10rem) minmax(0, 1fr);
  align-items: start;
  gap: var(--cms-space-1) var(--cms-space-3);
}

.settings-translations__list :deep(.admin-input__label) {
  margin: 0;
  padding-top: var(--cms-space-1);
}

.settings-translations__list :deep(.admin-input__error),
.settings-translations__list :deep(.admin-input__hint) {
  grid-column: 2;
}

@media (prefers-reduced-motion: reduce) {
  .settings-translations__chevron {
    transition: none;
  }
}

@media (max-width: 600px) {
  .settings-translations__list {
    padding-inline-start: 0;
  }

  .settings-translations__list :deep(.admin-input) {
    grid-template-columns: minmax(0, 1fr);
  }

  .settings-translations__list :deep(.admin-input__error),
  .settings-translations__list :deep(.admin-input__hint) {
    grid-column: auto;
  }
}
</style>
