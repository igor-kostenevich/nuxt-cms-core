<script setup lang="ts">
import { cmsConfig } from '#cms/config'
import {
  analyticsNotices,
  barWidth,
  clip,
  countryLabel,
  deviceColor,
  deviceLabel,
  formatCount,
  formatShare,
  itemLabel,
  metricDelta,
  shortDate,
  sourceLabel,
  type AnalyticsShareRow,
} from '../../../admin/analytics-view'
import { contentLabel } from '../../../admin/content-label'
import { safeEditPath } from '../../../admin/edit-path'
import { adminErrorKey } from '../../../admin/error-key'
import { loadPageNames, useAdminAnalytics } from '../../../admin/useAdminAnalytics'
import { useAdminI18n } from '../../../admin/useAdminI18n'
import type { CmsAnalyticsSelection } from '../../../data/repositories/analytics.repository'
import { CUSTOM_RANGE_MAX_DAYS, customRangeBounds, selectRange, todayIn } from '../../../primitives/analytics-range'
import { CMS_ANALYTICS_PERIODS, type CmsAnalyticsPeriod, type CmsAnalyticsShare } from '../../../types/analytics'
import type { CmsContentLabel } from '../../../../src/content'

definePageMeta({
  layout: false,
  middleware: ['cms-auth'],
})

// Analytics (013): GA4 numbers for the site owner, in plain words. Data loads
// after mount (Google can take a second). The choice is in the URL: a preset
// (`?period=`) or a custom range (`?from=&to=`), so reload and back / forward
// restore it.
const { t, locale } = useAdminI18n()
const { can } = usePermissions()
const route = useRoute()
const router = useRouter()

const canView = computed(() => can('analytics.view'))

const custom = computed(() => {
  const { from, to } = route.query
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null
})

const period = computed<CmsAnalyticsPeriod | 'custom'>(() => {
  if (custom.value) {
    return 'custom'
  }

  const value = Number(route.query.period)
  return (CMS_ANALYTICS_PERIODS as readonly number[]).includes(value) ? value as CmsAnalyticsPeriod : 30
})

const selection = computed<CmsAnalyticsSelection>(() =>
  custom.value ?? { period: period.value as CmsAnalyticsPeriod })

const { overview, pending, error } = useAdminAnalytics(selection, canView)

// The dates field shows the dates of the report on screen; choosing other
// dates in it and pressing the calendar's Apply makes a custom range. The
// calendar allows only valid ranges; the server checks them again. Today and
// the bounds are days of the site's time zone, not the browser's.
const bounds = computed(() => customRangeBounds(todayIn(cmsConfig.analytics.timeZone)))

const pickedRange = computed<[string, string] | null>({
  get: () => {
    const shown = custom.value ?? overview.value?.range
    return shown ? [shown.from, shown.to] as [string, string] : null
  },
  set: (value) => {
    const [from, to] = value ?? []

    if (!from || !to || (custom.value?.from === from && custom.value?.to === to)) {
      return
    }

    if (selectRange({ from, to }, todayIn(cmsConfig.analytics.timeZone)).ok) {
      void router.push({ query: { from, to } })
    }
  },
})

type ChartMetric = 'visitors' | 'visits' | 'pageViews'
const chartMetric = ref<ChartMetric>('visitors')

const pageNames = shallowRef(new Map<string, { label: CmsContentLabel | null, key: string }>())
onMounted(async () => {
  if (canView.value) {
    pageNames.value = await loadPageNames()
  }
})

// "Updated N min ago" moves on by itself.
const now = shallowRef(new Date())
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  clock = setInterval(() => {
    now.value = new Date()
  }, 60_000)
})
onBeforeUnmount(() => clearInterval(clock))

const notices = computed(() => (overview.value ? analyticsNotices(overview.value) : []))

const updated = computed(() => {
  const fetchedAt = overview.value?.provider.fetchedAt

  if (!fetchedAt) {
    return null
  }

  const minutes = Math.max(0, Math.round((now.value.getTime() - new Date(fetchedAt).getTime()) / 60_000))
  const format = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' })
  return minutes < 60 ? format.format(-minutes, 'minute') : format.format(-Math.round(minutes / 60), 'hour')
})

const cards = computed(() => {
  const metrics = overview.value?.metrics
  return (['visitors', 'visits', 'pageViews', 'formSubmissions'] as const).map(key => ({
    key,
    value: formatCount(metrics?.[key].current ?? null, locale.value),
    delta: metrics ? metricDelta(metrics[key], locale.value) : null,
    // The base of the change, so the percent has a number behind it.
    previous: metrics?.[key].previous ?? null,
    selectable: key !== 'formSubmissions',
  }))
})

const chart = computed(() => {
  const series = overview.value?.series

  if (!series || series.length === 0) {
    return null
  }

  return {
    labels: series.map(point => shortDate(point.date, locale.value)),
    values: series.map(point => point[chartMetric.value]),
  }
})

const formatNumber = (value: number) => formatCount(value, locale.value)

function pageRow(item: CmsAnalyticsShare) {
  const named = pageNames.value.get(item.key)
  const name = named ? (contentLabel(named.label ?? undefined, locale.value) || named.key) : null
  return {
    key: item.key,
    name: name ?? clip(item.key),
    path: name ? clip(item.key) : null,
    href: safeEditPath(item.key),
    value: formatCount(item.value, locale.value),
    width: barWidth(item, overview.value?.topPages ?? []),
  }
}

function shareRows(items: CmsAnalyticsShare[] | null, label: (key: string) => string): AnalyticsShareRow[] {
  return (items ?? []).map(item => ({
    key: item.key,
    name: clip(label(item.key)),
    count: formatCount(item.value, locale.value),
    share: formatShare(item.share, locale.value),
    width: Math.round((item.share ?? 0) * 100),
    // What the group is made of; bars relative to the group.
    children: item.children?.map(child => ({
      key: child.key,
      name: clip(itemLabel(child.key, t)),
      count: formatCount(child.value, locale.value),
      width: item.value > 0 ? Math.max(2, Math.round((child.value / item.value) * 100)) : 0,
    })) ?? null,
  }))
}

const topPages = computed(() => (overview.value?.topPages ?? []).map(pageRow))
const sources = computed(() => shareRows(overview.value?.sources ?? null, key => sourceLabel(key, t)))
// Devices: the legend of the donut, so each row carries its (stable) color.
const devices = computed(() => shareRows(overview.value?.devices ?? null, key => deviceLabel(key, t))
  .map(row => ({ ...row, color: deviceColor(row.key) })))
const deviceSegments = computed(() => (overview.value?.devices ?? []).map(item => ({
  key: item.key,
  label: deviceLabel(item.key, t),
  value: item.value,
  color: deviceColor(item.key),
})))
const countries = computed(() => shareRows(overview.value?.countries ?? null, key => countryLabel(key, t, locale.value)))

const breakdowns = computed(() => ({
  sources: sources.value,
  countries: countries.value,
}))
</script>

<template>
  <AdminShell :title="t('cms.analytics.title')">
    <AdminAlert
      v-if="!canView"
      tone="info"
      :title="t('cms.analytics.noAccess')"
    />

    <div
      v-else
      class="analytics"
      :aria-busy="pending"
    >
      <div class="analytics__toolbar">
        <div class="analytics__range">
          <nav
            class="analytics__periods"
            :aria-label="t('cms.analytics.periodLabel')"
          >
            <NuxtLink
              v-for="item in CMS_ANALYTICS_PERIODS"
              :key="item"
              :to="{ query: item === 30 ? {} : { period: String(item) } }"
              class="analytics__period"
              :aria-current="period === item ? 'page' : undefined"
            >
              {{ t('cms.analytics.lastDays', { count: item }) }}
            </NuxtLink>
          </nav>

          <AdminDatePicker
            v-model="pickedRange"
            mode="range"
            confirm
            class="analytics__dates"
            :class="{ 'analytics__dates--active': period === 'custom' }"
            :label="t('cms.analytics.range.label')"
            :locale="locale"
            :min="bounds.min"
            :max="bounds.max"
            :max-days="CUSTOM_RANGE_MAX_DAYS"
          />
        </div>

        <div class="analytics__meta">
          <span v-if="updated">{{ t('cms.analytics.updated', { time: updated }) }}</span>
          <a
            v-if="overview?.provider.reportUrl"
            :href="overview.provider.reportUrl"
            class="analytics__external"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ t('cms.analytics.openInGa') }}
            <Icon
              name="lucide:external-link"
              aria-hidden="true"
            />
          </a>
        </div>
      </div>

      <p class="analytics__delay">
        {{ t('cms.analytics.delay') }}
      </p>

      <AdminAlert
        v-if="error"
        tone="danger"
        :title="t(adminErrorKey(error))"
      />

      <p
        v-else-if="pending && !overview"
        class="analytics__status"
        role="status"
      >
        {{ t('cms.analytics.loading') }}
      </p>

      <template v-if="overview">
        <AdminAlert
          v-for="notice in notices"
          :key="notice.key"
          :tone="notice.tone"
          :title="t(`cms.analytics.notices.${notice.key}.title`)"
        >
          {{ t(`cms.analytics.notices.${notice.key}.body`, { zone: overview.provider.timeZoneMismatch ?? '', site: overview.timeZone }) }}
        </AdminAlert>

        <div class="analytics__cards">
          <component
            :is="card.selectable ? 'button' : 'div'"
            v-for="card in cards"
            :key="card.key"
            class="analytics-card"
            :class="{ 'analytics-card--selectable': card.selectable, 'analytics-card--active': card.selectable && chartMetric === card.key }"
            :type="card.selectable ? 'button' : undefined"
            :aria-pressed="card.selectable ? chartMetric === card.key : undefined"
            :title="t(`cms.analytics.metrics.${card.key}.hint`)"
            @click="card.selectable && (chartMetric = card.key as ChartMetric)"
          >
            <span class="analytics-card__label">{{ t(`cms.analytics.metrics.${card.key}.label`) }}</span>
            <span class="analytics-card__value">{{ card.value }}</span>
            <span
              v-if="card.delta"
              class="analytics-card__delta"
              :class="`analytics-card__delta--${card.delta.tone}`"
            >{{ t('cms.analytics.vsPrevious', { value: card.delta.text }) }}</span>
            <span
              v-else
              class="analytics-card__delta"
            >{{ t('cms.analytics.noComparison') }}</span>
            <span
              v-if="card.previous !== null"
              class="analytics-card__previous"
            >{{ t('cms.analytics.previousValue', { value: formatNumber(card.previous) }) }}</span>
          </component>
        </div>

        <section class="analytics-panel analytics-panel--chart">
          <h2 class="analytics-panel__title">
            {{ t(`cms.analytics.chart.${chartMetric}`) }}
          </h2>
          <div class="analytics-panel__chart">
            <ClientOnly v-if="chart">
              <LazyAdminLineChart
                :labels="chart.labels"
                :values="chart.values"
                :label="t(`cms.analytics.metrics.${chartMetric}.label`)"
                :format="formatNumber"
              />
            </ClientOnly>
            <p
              v-else
              class="analytics-panel__empty"
            >
              {{ t('cms.analytics.noData') }}
            </p>
          </div>
        </section>

        <!-- Two independent columns (a card is as tall as its own content), then Countries across both. -->
        <div class="analytics__grid">
          <div class="analytics__column">
            <section class="analytics-panel">
              <h2 class="analytics-panel__title">
                {{ t('cms.analytics.topPages') }}
              </h2>
              <ol
                v-if="topPages.length > 0"
                class="analytics-list"
              >
                <li
                  v-for="row in topPages"
                  :key="row.key"
                  class="analytics-list__row"
                >
                  <span class="analytics-list__name">
                    <a
                      v-if="row.href"
                      :href="row.href"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="analytics-list__link"
                    >{{ row.name }}</a>
                    <template v-else>{{ row.name }}</template>
                    <span
                      v-if="row.path"
                      class="analytics-list__path"
                    >{{ row.path }}</span>
                  </span>
                  <span class="analytics-list__value">{{ row.value }}</span>
                  <span
                    class="analytics-list__bar"
                    aria-hidden="true"
                  ><span :style="{ width: `${row.width}%` }" /></span>
                </li>
              </ol>
              <p
                v-else
                class="analytics-panel__empty"
              >
                {{ t('cms.analytics.noData') }}
              </p>
            </section>
          </div>
          <div class="analytics__column">
            <section class="analytics-panel">
              <h2 class="analytics-panel__title">
                {{ t('cms.analytics.sources') }}
                <span class="analytics-panel__unit">{{ t('cms.analytics.shareOfVisits') }}</span>
              </h2>
              <AdminAnalyticsList
                v-if="breakdowns.sources.length > 0"
                :rows="breakdowns.sources"
                id-prefix="analytics-sources"
              />
              <p
                v-else
                class="analytics-panel__empty"
              >
                {{ t('cms.analytics.noData') }}
              </p>
            </section>
            <section class="analytics-panel">
              <h2 class="analytics-panel__title">
                {{ t('cms.analytics.devices') }}
                <span class="analytics-panel__unit">{{ t('cms.analytics.shareOfVisits') }}</span>
              </h2>
              <div
                v-if="devices.length > 0"
                class="analytics-devices"
              >
                <ClientOnly>
                  <LazyAdminDonutChart
                    :segments="deviceSegments"
                    :total-label="t('cms.analytics.visitsTotal')"
                    :label="t('cms.analytics.devices')"
                    :format="formatNumber"
                  />
                  <template #fallback>
                    <span class="analytics-devices__placeholder" />
                  </template>
                </ClientOnly>
                <AdminAnalyticsList
                  :rows="devices"
                  id-prefix="analytics-devices"
                  class="analytics-devices__legend"
                />
              </div>
              <p
                v-else
                class="analytics-panel__empty"
              >
                {{ t('cms.analytics.noData') }}
              </p>
            </section>
          </div>
          <section class="analytics-panel analytics__wide">
            <h2 class="analytics-panel__title">
              {{ t('cms.analytics.countries') }}
              <span class="analytics-panel__unit">{{ t('cms.analytics.shareOfVisits') }}</span>
            </h2>
            <AdminAnalyticsList
              v-if="breakdowns.countries.length > 0"
              :rows="breakdowns.countries"
              id-prefix="analytics-countries"
              class="analytics-countries"
            />
            <p
              v-else
              class="analytics-panel__empty"
            >
              {{ t('cms.analytics.noData') }}
            </p>
          </section>
        </div>
      </template>
    </div>
  </AdminShell>
</template>

<style scoped>
.analytics {
  display: grid;
  /* Without it the column grows to the chart's canvas, which then never shrinks with the window. */
  grid-template-columns: minmax(0, 1fr);
  gap: var(--cms-space-4);
}

.analytics[aria-busy="true"] .analytics__cards,
.analytics[aria-busy="true"] .analytics-panel {
  opacity: 0.6;
}

.analytics__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
}

.analytics__periods {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-1);
}

.analytics__period {
  padding: var(--cms-space-2) var(--cms-space-3);
  border-radius: var(--cms-radius-md);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-size);
  font-weight: var(--cms-type-label-weight);
  line-height: var(--cms-type-label-line);
  text-decoration: none;
  white-space: nowrap;
}

.analytics__period {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-1);
  border: 0;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}

.analytics__range {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-2);
}

.analytics__dates {
  width: 250px;
  max-width: 100%;
}

.analytics__dates--active :deep(.dp--input) {
  border-color: var(--cms-primary);
}

.analytics__period:hover {
  background: var(--cms-surface-hover);
  color: var(--cms-foreground);
}

.analytics__period[aria-current="page"] {
  background: var(--cms-surface-selected);
  color: var(--cms-foreground);
}

.analytics__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-2);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
}

.analytics__external {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-1);
  border-radius: var(--cms-radius-sm);
  color: var(--cms-primary);
  text-decoration: none;
}

.analytics__external:hover {
  text-decoration: underline;
}

.analytics__delay,
.analytics__status {
  margin: 0;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.analytics__cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--cms-space-3);
}

.analytics-card {
  display: grid;
  align-content: start;
  gap: var(--cms-space-1);
  padding: var(--cms-space-4);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  background: var(--cms-card);
  color: inherit;
  font: inherit;
  text-align: left;
}

.analytics-card--selectable {
  cursor: pointer;
}

.analytics-card--selectable:hover {
  border-color: var(--cms-border-strong);
}

.analytics-card--active {
  border-color: var(--cms-primary);
  box-shadow: inset 0 0 0 1px var(--cms-primary);
}

.analytics-card:focus-visible,
.analytics__period:focus-visible,
.analytics__external:focus-visible,
.analytics-list__link:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.analytics-card__label {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-small-size);
  font-weight: var(--cms-type-label-small-weight);
  line-height: var(--cms-type-label-small-line);
  text-transform: uppercase;
}

.analytics-card__value {
  font-size: var(--cms-type-h2-size);
  font-weight: var(--cms-type-h2-weight);
  line-height: var(--cms-type-h2-line);
  font-variant-numeric: tabular-nums;
}

.analytics-card__delta {
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.analytics-card__previous {
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
  font-variant-numeric: tabular-nums;
}

.analytics-card__delta--up {
  color: var(--cms-success-text);
}

.analytics-card__delta--down {
  color: var(--cms-destructive-text);
}

.analytics-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--cms-space-3);
  min-width: 0;
  padding: var(--cms-space-4);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  background: var(--cms-card);
}

.analytics-panel__title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--cms-space-2);
  margin: 0;
  font-size: var(--cms-type-h4-size);
  font-weight: var(--cms-type-h4-weight);
  line-height: var(--cms-type-h4-line);
}

.analytics-panel__unit {
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  font-weight: normal;
}

.analytics-panel__chart {
  height: 280px;
}

.analytics-panel__empty {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.analytics__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--cms-space-3);
}

/* Countries: the full width, after the taller of the two columns; its rows in two columns. */
.analytics__wide {
  grid-column: 1 / -1;
}

.analytics__wide .analytics-countries {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: var(--cms-space-6);
}

/*
 * The two top columns end on one line: both take the height of the taller
 * one, and the last card of each column takes the free space (its content
 * stays at the top). Nothing is cut or scrolled.
 */
.analytics__column {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-3);
  min-width: 0;
}

.analytics__column > .analytics-panel:last-child {
  flex: 1;
}

/* Donut beside its legend when the card is wide enough, above it when not. */
.analytics-devices {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--cms-space-5);
  container-type: inline-size;
}

.analytics-devices__legend {
  flex: 1;
  min-width: 0;
}

.analytics-devices__placeholder {
  display: block;
  flex: none;
  width: 168px;
  height: 168px;
}

@container (max-width: 420px) {
  .analytics-devices__legend {
    flex-basis: 100%;
  }
}

.analytics-list {
  display: grid;
  gap: var(--cms-space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.analytics-list__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--cms-space-1) var(--cms-space-3);
}

.analytics-list__name {
  display: grid;
  min-width: 0;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  overflow-wrap: anywhere;
}

.analytics-list__link {
  border-radius: var(--cms-radius-sm);
  color: inherit;
  text-decoration: none;
}

.analytics-list__link:hover {
  text-decoration: underline;
}

.analytics-list__path {
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.analytics-list__value {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
  font-variant-numeric: tabular-nums;
}

.analytics-list__bar {
  grid-column: 1 / -1;
  height: 4px;
  overflow: hidden;
  border-radius: var(--cms-radius-full);
  background: var(--cms-surface-secondary);
}

.analytics-list__bar > span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--cms-primary);
}

@media (max-width: 1023px) {
  .analytics__cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  /* The three periods stay on one line on a narrow phone. */
  .analytics__period {
    padding-inline: var(--cms-space-2);
  }

  .analytics__grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .analytics__wide .analytics-countries {
    grid-template-columns: minmax(0, 1fr);
  }

  .analytics-panel__chart {
    height: 220px;
  }

  .analytics__dates {
    width: 100%;
  }
}
</style>
