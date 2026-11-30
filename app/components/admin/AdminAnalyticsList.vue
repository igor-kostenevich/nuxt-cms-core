<script setup lang="ts">
import type { AnalyticsShareRow } from '../../admin/analytics-view'

/**
 * A ranked list of the Analytics screen (013): name, visits and share, a bar
 * of the share, and — for a group that has one — what it is made of, opened
 * in place. With `color` a row starts with a dot: the legend of a chart next
 * to it (the color is never the only cue: the name and numbers are there).
 */

const props = defineProps<{
  rows: AnalyticsShareRow[]
  /** Unique per list on the page: ids of the opened groups. */
  idPrefix: string
}>()

const opened = ref(new Set<string>())

function toggle(key: string) {
  const next = new Set(opened.value)

  if (next.has(key)) {
    next.delete(key)
  }
  else {
    next.add(key)
  }

  opened.value = next
}

const listId = (index: number) => `${props.idPrefix}-${index}`
</script>

<template>
  <ol class="admin-analytics-list">
    <li
      v-for="(row, index) in rows"
      :key="row.key"
      class="admin-analytics-list__row"
    >
      <button
        v-if="row.children"
        type="button"
        class="admin-analytics-list__name admin-analytics-list__toggle"
        :aria-expanded="opened.has(row.key)"
        :aria-controls="listId(index)"
        @click="toggle(row.key)"
      >
        <span
          v-if="row.color"
          class="admin-analytics-list__dot"
          :style="{ background: `var(${row.color})` }"
          aria-hidden="true"
        />
        {{ row.name }}
        <Icon
          name="lucide:chevron-down"
          class="admin-analytics-list__chevron"
          aria-hidden="true"
        />
      </button>
      <span
        v-else
        class="admin-analytics-list__name"
      >
        <span
          v-if="row.color"
          class="admin-analytics-list__dot"
          :style="{ background: `var(${row.color})` }"
          aria-hidden="true"
        />
        {{ row.name }}
      </span>
      <span class="admin-analytics-list__value">
        {{ row.count }}
        <span class="admin-analytics-list__share">· {{ row.share }}</span>
      </span>
      <span
        class="admin-analytics-list__bar"
        aria-hidden="true"
      ><span :style="{ width: `${row.width}%`, ...(row.color ? { background: `var(${row.color})` } : {}) }" /></span>
      <ul
        v-if="row.children && opened.has(row.key)"
        :id="listId(index)"
        class="admin-analytics-list__inside"
      >
        <li
          v-for="child in row.children"
          :key="child.key"
          class="admin-analytics-list__item"
        >
          <span class="admin-analytics-list__item-name">{{ child.name }}</span>
          <span class="admin-analytics-list__item-value">{{ child.count }}</span>
          <span
            class="admin-analytics-list__item-bar"
            aria-hidden="true"
          ><span :style="{ width: `${child.width}%` }" /></span>
        </li>
      </ul>
    </li>
  </ol>
</template>

<style scoped>
.admin-analytics-list {
  display: grid;
  gap: var(--cms-space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.admin-analytics-list__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--cms-space-1) var(--cms-space-3);
}

.admin-analytics-list__name {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: var(--cms-space-2);
  min-width: 0;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  overflow-wrap: anywhere;
}

.admin-analytics-list__toggle {
  gap: var(--cms-space-1);
  padding: 0;
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: none;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.admin-analytics-list__toggle .admin-analytics-list__dot {
  margin-right: var(--cms-space-1);
}

.admin-analytics-list__toggle:hover {
  color: var(--cms-primary);
}

.admin-analytics-list__toggle:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.admin-analytics-list__chevron {
  flex: none;
  color: var(--cms-text-tertiary);
  transition: transform 120ms ease;
}

.admin-analytics-list__toggle[aria-expanded="true"] .admin-analytics-list__chevron {
  transform: rotate(180deg);
}

.admin-analytics-list__dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: var(--cms-radius-full);
}

.admin-analytics-list__value {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  font-variant-numeric: tabular-nums;
}

.admin-analytics-list__share {
  color: var(--cms-text-tertiary);
}

.admin-analytics-list__bar {
  grid-column: 1 / -1;
  height: 4px;
  overflow: hidden;
  border-radius: var(--cms-radius-full);
  background: var(--cms-surface-secondary);
}

.admin-analytics-list__bar > span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--cms-primary);
}

.admin-analytics-list__inside {
  display: grid;
  grid-column: 1 / -1;
  gap: var(--cms-space-2);
  margin: var(--cms-space-1) 0 var(--cms-space-1) var(--cms-space-5);
  padding: 0 0 0 var(--cms-space-3);
  border-left: var(--cms-border-width) solid var(--cms-border-subtle);
  list-style: none;
}

.admin-analytics-list__item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--cms-space-1) var(--cms-space-3);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
}

.admin-analytics-list__item-name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.admin-analytics-list__item-value {
  font-variant-numeric: tabular-nums;
}

.admin-analytics-list__item-bar {
  grid-column: 1 / -1;
  height: 3px;
  overflow: hidden;
  border-radius: var(--cms-radius-full);
  background: var(--cms-surface-secondary);
}

.admin-analytics-list__item-bar > span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--cms-text-tertiary);
}

@media (prefers-reduced-motion: reduce) {
  .admin-analytics-list__chevron {
    transition: none;
  }
}
</style>
