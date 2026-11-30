<script setup lang="ts">
import { ArcElement, Chart, DoughnutController, Tooltip, type ChartConfiguration } from 'chart.js'
import { chartToken } from '../../admin/chart-token'

/**
 * A donut of a few parts of a whole (013: devices), on Chart.js like
 * AdminLineChart: only the doughnut parts are registered, colors are admin
 * tokens (passed by name, so a part keeps its color whatever the order), no
 * animation. The total in the middle is the sum of the parts. The canvas is
 * hidden from screen readers: the same data is a table, and the page shows a
 * legend with names and numbers next to it, so color is never the only cue.
 *
 * Client only: load it as LazyAdminDonutChart inside <ClientOnly>, so Chart.js
 * stays in an admin chunk.
 */

Chart.register(DoughnutController, ArcElement, Tooltip)

export interface AdminDonutSegment {
  key: string
  label: string
  value: number
  /** A CSS custom property of the admin, e.g. `--cms-primary`. */
  color: string
}

const props = defineProps<{
  segments: AdminDonutSegment[]
  /** Under the total, e.g. "visits". */
  totalLabel: string
  /** Accessible name and the table caption. */
  label: string
  format?: (value: number) => string
}>()

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
let chart: Chart<'doughnut', number[], string> | null = null

const total = computed(() => props.segments.reduce((sum, segment) => sum + segment.value, 0))

function formatValue(value: number): string {
  return props.format ? props.format(value) : String(value)
}

function token(name: string): string | undefined {
  return chartToken(root.value, name)
}

function config(): ChartConfiguration<'doughnut', number[], string> {
  return {
    type: 'doughnut',
    data: {
      labels: props.segments.map(segment => segment.label),
      datasets: [{
        data: props.segments.map(segment => segment.value),
        backgroundColor: props.segments.map(segment => token(segment.color)),
        // A thin gap in the card's color between the parts.
        borderColor: token('--cms-card'),
        borderWidth: 2,
        hoverOffset: 0,
      }],
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      cutout: '72%',
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          // Opaque: the total under it must not show through.
          backgroundColor: token('--cms-neutral-900'),
          callbacks: {
            label: (item) => {
              const share = total.value > 0 ? Math.round((item.parsed / total.value) * 100) : 0
              return `${formatValue(item.parsed)} · ${share}%`
            },
          },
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

watch(() => props.segments, () => {
  if (!chart) {
    return
  }

  const next = config()
  chart.data = next.data
  chart.options = next.options ?? {}
  chart.update('none')
}, { deep: true })

onBeforeUnmount(() => {
  chart?.destroy()
  chart = null
})
</script>

<template>
  <div
    ref="root"
    class="admin-donut"
  >
    <canvas
      ref="canvas"
      aria-hidden="true"
    />
    <div
      class="admin-donut__center"
      aria-hidden="true"
    >
      <span class="admin-donut__total">{{ formatValue(total) }}</span>
      <span class="admin-donut__label">{{ totalLabel }}</span>
    </div>
    <table class="admin-donut__table">
      <caption>{{ label }}</caption>
      <tbody>
        <tr
          v-for="segment in segments"
          :key="segment.key"
        >
          <th scope="row">
            {{ segment.label }}
          </th>
          <td>{{ formatValue(segment.value) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
/* Fixed square: the donut keeps its size whatever the legend next to it does. */
.admin-donut {
  position: relative;
  flex: none;
  width: 168px;
  height: 168px;
}

/* The canvas sits above the total: the tooltip it draws covers the total,
   and the canvas is transparent elsewhere, so the total still shows. */
.admin-donut canvas {
  position: relative;
  z-index: 1;
}

.admin-donut__center {
  position: absolute;
  z-index: 0;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  pointer-events: none;
}

.admin-donut__total {
  font-size: var(--cms-type-h3-size);
  font-weight: var(--cms-type-h3-weight);
  line-height: var(--cms-type-h3-line);
  font-variant-numeric: tabular-nums;
}

.admin-donut__label {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.admin-donut__table {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
