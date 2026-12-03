<script setup lang="ts">
import { computed } from 'vue'
import type { CmsTextsSearchHit } from '../../../data/repositories/texts-screen.repository'
import type { CmsTextsTarget } from '../../../data/repositories/texts-documents.repository'
import { adminErrorKey } from '../../../admin/error-key'
import { useAdminI18n } from '../../../admin/useAdminI18n'

// Results of the search of every text (010c-3), grouped by document in the
// server's order. A hit opens its document at the text.
const props = defineProps<{
  hits: CmsTextsSearchHit[]
  total: number
  loading: boolean
  /** The last search failed: said above the results. */
  error?: unknown
  translating: boolean
  /** The query, to mark where it matches. */
  query: string
  /** What a person calls a document of a hit: a page, a group, an entry and its type. */
  documentName: (hit: CmsTextsSearchHit) => { name: string, kind: string }
}>()

const emit = defineEmits<{
  open: [target: CmsTextsTarget, address: string]
  more: []
  retry: []
}>()

const { t } = useAdminI18n()

/** The text split where the query matches (case-insensitive), for a plain mark. */
function parts(text: string | null): { text: string, hit: boolean }[] {
  const value = text ?? ''
  const needle = props.query.trim().toLocaleLowerCase()

  if (!needle) {
    return [{ text: value, hit: false }]
  }

  const lower = value.toLocaleLowerCase()
  const result: { text: string, hit: boolean }[] = []
  let from = 0

  // Lower-casing keeps the length for the scripts of the admin (Latin, Cyrillic).
  for (let at = lower.indexOf(needle); at >= 0 && lower.length === value.length; at = lower.indexOf(needle, from)) {
    if (at > from) {
      result.push({ text: value.slice(from, at), hit: false })
    }

    result.push({ text: value.slice(at, at + needle.length), hit: true })
    from = at + needle.length
  }

  if (from < value.length) {
    result.push({ text: value.slice(from), hit: false })
  }

  return result
}

const groups = computed(() => {
  const list: { key: string, hit: CmsTextsSearchHit, hits: CmsTextsSearchHit[] }[] = []

  for (const hit of props.hits) {
    const key = JSON.stringify(hit.target)
    const last = list.at(-1)

    if (last?.key === key) {
      last.hits.push(hit)
    } else {
      list.push({ key, hit, hits: [hit] })
    }
  }

  return list
})
</script>

<template>
  <div class="texts-search">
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

    <p
      class="texts-search__total"
      role="status"
    >
      {{ loading && hits.length === 0 ? t('cms.texts.searching') : t('cms.texts.searchTotal', { count: total }) }}
    </p>

    <section
      v-for="group in groups"
      :key="group.key"
      class="texts-search__group"
    >
      <h3 class="texts-search__document">
        {{ documentName(group.hit).name }}
        <span class="texts-search__kind">{{ documentName(group.hit).kind }}</span>
      </h3>
      <button
        v-for="hit in group.hits"
        :key="hit.address"
        type="button"
        class="texts-search__hit"
        @click="emit('open', hit.target, hit.address)"
      >
        <code class="texts-search__address">{{ hit.address }}</code>
        <span class="texts-search__text"><template
          v-for="(part, index) in parts(hit.originalText)"
          :key="index"
        ><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
        <span
          v-if="translating"
          class="texts-search__text"
          :class="{ 'texts-search__text--empty': !hit.translationText }"
        ><template v-if="hit.translationText"><template
          v-for="(part, index) in parts(hit.translationText)"
          :key="index"
        ><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></template><template v-else>{{ t('cms.texts.notTranslated') }}</template></span>
      </button>
    </section>

    <div
      v-if="hits.length < total"
      class="texts-search__more"
    >
      <AdminButton
        variant="secondary"
        size="sm"
        :loading="loading"
        @click="emit('more')"
      >
        {{ t('cms.texts.moreResults', { shown: hits.length, total }) }}
      </AdminButton>
    </div>
  </div>
</template>

<style scoped>
.texts-search {
  display: grid;
  gap: var(--cms-space-2);
}

.texts-search mark {
  border-radius: 2px;
  background: var(--cms-warning-subtle);
  box-shadow: 0 0 0 1px var(--cms-warning-border);
  color: inherit;
}

.texts-search__total {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.texts-search__group {
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-card);
}

.texts-search__document {
  display: flex;
  gap: var(--cms-space-2);
  align-items: baseline;
  margin: 0;
  padding: 4px var(--cms-space-3);
  background: var(--cms-surface-secondary);
  font-size: var(--cms-type-body-small-size);
  font-weight: 600;
}

.texts-search__kind {
  color: var(--cms-text-secondary);
  font-weight: 400;
}

.texts-search__hit {
  display: grid;
  grid-template-columns: 12rem minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--cms-space-4);
  width: 100%;
  padding: 4px var(--cms-space-3);
  border: 0;
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  background: none;
  color: inherit;
  font: inherit;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  text-align: left;
  cursor: pointer;
}

.texts-search__hit:hover {
  background: var(--cms-surface-hover);
}

.texts-search__address {
  overflow: hidden;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-micro-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.texts-search__text {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.texts-search__text--empty {
  color: var(--cms-text-secondary);
  font-style: italic;
}

.texts-search__more {
  display: flex;
  justify-content: center;
}
</style>
