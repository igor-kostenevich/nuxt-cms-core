<script setup lang="ts">
import type { CmsTextsEntryRow } from '../../../data/repositories/texts-screen.repository'
import { adminErrorKey } from '../../../admin/error-key'
import { formatCount } from '../../../admin/texts-rows'
import { useAdminI18n } from '../../../admin/useAdminI18n'

// The entries of a type on the Texts screen (010c-3): 50 at a time, with
// their translation counters; the archive only when asked. An entry not yet
// published is listed too: it is translated before its first publication.
const props = defineProps<{
  rows: CmsTextsEntryRow[]
  total: number
  loading: boolean
  /** The last read failed: said above the list (the rows shown are the last that loaded). */
  error?: unknown
  translating: boolean
  search: string
  archived: boolean
}>()

const emit = defineEmits<{
  'open': [id: string]
  'more': []
  'retry': []
  'update:search': [value: string]
  'update:archived': [value: boolean]
}>()

const { t } = useAdminI18n()

function statusOf(row: CmsTextsEntryRow) {
  return t(`cms.texts.entryStatus.${row.archivedAt ? 'archived' : row.status}`)
}

function counter(row: CmsTextsEntryRow) {
  return props.translating ? `${formatCount(row.translated)} / ${formatCount(row.total)}` : formatCount(row.total)
}
</script>

<template>
  <div class="texts-entries">
    <div class="texts-entries__bar">
      <AdminInput
        :model-value="search"
        :label="t('cms.texts.findEntry')"
        hide-label
        size="sm"
        :placeholder="t('cms.texts.findEntry')"
        class="texts-entries__search"
        @update:model-value="emit('update:search', String($event))"
      />
      <AdminCheckbox
        :model-value="archived"
        :label="t('cms.texts.showArchived')"
        @update:model-value="emit('update:archived', Boolean($event))"
      />
      <span class="texts-entries__total">{{ t('cms.texts.entriesTotal', { count: formatCount(total) }) }}</span>
    </div>

    <AdminAlert
      v-if="error"
      tone="danger"
      :title="t(adminErrorKey(error))"
    >
      <template #action>
        <AdminButton
          variant="secondary"
          size="sm"
          @click="emit('retry')"
        >
          {{ t('cms.texts.retry') }}
        </AdminButton>
      </template>
    </AdminAlert>

    <div
      class="texts-entries__table"
      role="table"
      :aria-busy="loading || undefined"
    >
      <div
        class="texts-entries__row texts-entries__row--head"
        role="row"
      >
        <span role="columnheader">{{ t('cms.texts.entryColumn') }}</span>
        <span role="columnheader">{{ t('cms.texts.statusColumn') }}</span>
        <span
          role="columnheader"
          class="texts-entries__num"
        >{{ translating ? t('cms.texts.translatedColumn') : t('cms.texts.textsColumn') }}</span>
      </div>
      <button
        v-for="row in rows"
        :key="row.id"
        type="button"
        class="texts-entries__row"
        role="row"
        @click="emit('open', row.id)"
      >
        <span
          role="cell"
          class="texts-entries__title"
        >{{ row.title || t('cms.texts.untitled') }}</span>
        <span
          role="cell"
          class="texts-entries__status"
        >{{ statusOf(row) }}</span>
        <span
          role="cell"
          class="texts-entries__num"
          :class="{ 'texts-entries__num--open': translating && row.translated < row.total }"
        >{{ counter(row) }}</span>
      </button>
      <p
        v-if="!loading && rows.length === 0"
        class="texts-entries__empty"
      >
        {{ t('cms.texts.noEntries') }}
      </p>
    </div>

    <div
      v-if="rows.length < total || loading"
      class="texts-entries__more"
    >
      <AdminButton
        variant="secondary"
        size="sm"
        :loading="loading"
        @click="emit('more')"
      >
        {{ t('cms.texts.moreEntries', { shown: formatCount(rows.length), total: formatCount(total) }) }}
      </AdminButton>
    </div>
  </div>
</template>

<style scoped>
.texts-entries {
  display: grid;
  gap: var(--cms-space-3);
}

.texts-entries__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-3);
}

.texts-entries__search {
  flex: 0 1 18rem;
}

.texts-entries__total {
  margin-left: auto;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-entries__table {
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-card);
}

.texts-entries__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 10rem 6rem;
  gap: var(--cms-space-4);
  align-items: center;
  width: 100%;
  padding: var(--cms-space-2) var(--cms-space-3);
  border: 0;
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  text-align: left;
  cursor: pointer;
}

.texts-entries__row:hover {
  background: var(--cms-surface-hover);
}

.texts-entries__row--head {
  border-top: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-size);
  font-weight: var(--cms-type-label-weight);
  cursor: default;
}

.texts-entries__row--head:hover {
  background: none;
}

.texts-entries__title {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.texts-entries__status {
  color: var(--cms-text-secondary);
}

.texts-entries__num {
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.texts-entries__num--open {
  color: var(--cms-foreground);
}

.texts-entries__empty {
  margin: 0;
  padding: var(--cms-space-4) var(--cms-space-3);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-entries__more {
  display: flex;
  justify-content: center;
}
</style>
