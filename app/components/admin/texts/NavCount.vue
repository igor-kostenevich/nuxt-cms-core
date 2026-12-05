<script setup lang="ts">
import { computed } from 'vue'
import { formatCount } from '../../../admin/texts-rows'
import type { TextsNavCounter } from '../../../admin/texts-status'
import { useAdminI18n } from '../../../admin/useAdminI18n'

// The translation counter of a navigation item on the Texts screen (019): a
// check once everything is translated — its exact count in a tooltip shown on
// hover and while the item has keyboard focus, and read by assistive
// technology — the count while not, "…" while counting.
const props = defineProps<{ counter: TextsNavCounter }>()

const { t } = useAdminI18n()

const tip = computed(() => props.counter.kind === 'done'
  ? t('cms.texts.translatedTip', { translated: formatCount(props.counter.translated), total: formatCount(props.counter.total) })
  : '')
</script>

<template>
  <span
    v-if="counter.kind === 'done'"
    class="nav-count nav-count--done"
  >
    <Icon
      name="lucide:check"
      aria-hidden="true"
    />
    <span class="nav-count__tip">{{ tip }}</span>
  </span>
  <span
    v-else-if="counter.kind === 'count'"
    class="nav-count nav-count--open"
  >{{ formatCount(counter.translated) }} / {{ formatCount(counter.total) }}</span>
  <span
    v-else-if="counter.kind === 'loading'"
    class="nav-count"
  >…</span>
</template>

<style scoped>
.nav-count {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  font-variant-numeric: tabular-nums;
}

.nav-count--open {
  color: var(--cms-foreground);
}

.nav-count--done {
  color: var(--cms-success-text);
}

/* The exact count: read by assistive technology always, shown on hover and keyboard focus. */
.nav-count__tip {
  position: absolute;
  inset-block-end: calc(100% + 6px);
  inset-inline-end: -4px;
  z-index: 3;
  padding: 3px var(--cms-space-2);
  border-radius: var(--cms-radius-sm);
  background: var(--cms-neutral-900);
  color: var(--cms-neutral-0);
  font-size: var(--cms-type-helper-size);
  font-weight: 400;
  line-height: var(--cms-type-helper-line);
  white-space: nowrap;
  pointer-events: none;
  clip-path: inset(50%);
  opacity: 0;
}

.nav-count--done:hover .nav-count__tip,
:global(.texts-nav__item:focus-visible) .nav-count__tip {
  clip-path: none;
  opacity: 1;
}
</style>
