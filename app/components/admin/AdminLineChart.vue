<script setup lang="ts">
import {
  CategoryScale,
  Chart,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartConfiguration,
} from 'chart.js'
import { chartToken } from '../../admin/chart-token'

/**
 * A line chart of one series (013): Chart.js without a Vue wrapper. Only the
 * line parts are registered, so the rest of Chart.js is tree-shaken. Colors
 * come from the admin tokens; no animation. A `null` value is a gap, not a
 * zero. The canvas is hidden from screen readers: the same data is a table.
 *
 * Client only and heavy: use it as `LazyAdminLineChart` inside <ClientOnly>,
 * so Chart.js stays in its own admin chunk.
 */

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Filler)

const props = defineProps<{
  labels: string[]
  values: (number | null)[]
  /** Name of the series: the table caption and the tooltip. */
  label: string
  /** Formats a value for the axis and the tooltip. */
  format?: (value: number) => string
}>()

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
let chart: Chart<'line', (number | null)[], string> | null = null

function token(name: string): string | undefined {
  return chartToken(root.value, name)
}

function formatValue(value: number): string {
  return props.format ? props.format(value) : String(value)
}

function config(): ChartConfiguration<'line', (number | null)[], string> {
  const line = token('--cms-primary')
  const grid = token('--cms-border-subtle')
  const text = token('--cms-text-secondary')
  const font = token('--cms-font')

  return {
    type: 'line',
    data: {
      labels: props.labels,
      datasets: [{
        label: props.label,
        data: props.values,
        borderColor: line,
        backgroundColor: token('--cms-primary-subtle'),
        borderWidth: 2,
        fill: true,
        pointRadius: props.values.length > 31 ? 0 : 2,
        pointHoverRadius: 4,
        pointBackgroundColor: line,
        tension: 0.25,
        spanGaps: false,
      }],
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            label: item => `${props.label}: ${item.parsed.y === null ? '—' : formatValue(item.parsed.y)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: grid },
          ticks: { color: text, font: { family: font, size: 11 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
        },
        y: {
          beginAtZero: true,
          grid: { color: grid },
          border: { display: false },
          ticks: { color: text, font: { family: font, size: 11 }, precision: 0, maxTicksLimit: 6, callback: value => formatValue(Number(value)) },
        },
      },
    },
  }
}

onMounted(() => {
  if (canvas.value) {
    chart = new Chart(canvas.value, config())
  }
})

watch(() => [props.labels, props.values, props.label], () => {
  if (!chart) {
    return
  }

  const next = config()
  chart.data = next.data
  chart.options = next.options ?? {}
  chart.update('none')
})

onBeforeUnmount(() => {
  chart?.destroy()
  chart = null
})
</script>

<template>
  <div
    ref="root"
    class="admin-line-chart"
  >
    <canvas
      ref="canvas"
      aria-hidden="true"
    />
    <table class="admin-line-chart__table">
      <caption>{{ label }}</caption>
      <tbody>
        <tr
          v-for="(item, index) in labels"
          :key="item"
        >
          <th scope="row">
            {{ item }}
          </th>
          <td>{{ values[index] === null || values[index] === undefined ? '—' : formatValue(values[index]!) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.admin-line-chart {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.admin-line-chart__table {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
