<script setup lang="ts">
/**
 * A small «i» after a short value that explains it in a sentence (023: what a
 * role may do). It opens on hover, on keyboard focus and on a tap, and closes
 * on Esc, on leaving it, on a second tap and on a tap elsewhere. The text is the button's
 * description for screen readers even while closed. Only for secondary
 * explanations: what a person must know to go on stays visible on the page.
 */
const props = defineProps<{
  /** The button's name, e.g. «What the role may do». */
  label: string
  text: string
}>()

const id = `${useId()}-tip`
const root = ref<HTMLElement | null>(null)
const bubble = ref<HTMLElement | null>(null)
const shift = ref(0)
const hovered = ref(false)
const pinned = ref(false)
const keyboard = ref(false)
const open = computed(() => hovered.value || pinned.value || keyboard.value)

function onPointerEnter(event: PointerEvent) {
  if (event.pointerType === 'mouse') {
    hovered.value = true
  }
}

function onFocus(event: FocusEvent) {
  keyboard.value = (event.target as HTMLElement).matches(':focus-visible')
}

// Kept inside the viewport: a value near the right edge (a phone) opens it leftwards.
watch(open, async (next) => {
  shift.value = 0

  if (!next) {
    return
  }

  await nextTick()
  const rect = bubble.value?.getBoundingClientRect()
  const margin = 16

  if (rect && rect.right > window.innerWidth - margin) {
    shift.value = -Math.min(rect.right - (window.innerWidth - margin), Math.max(rect.left - margin, 0))
  }
})

function close() {
  hovered.value = pinned.value = keyboard.value = false
}

// A tap outside closes a tip opened by a tap: on touch a button does not
// always take the focus (iOS Safari), so blur alone would not close it.
function onOutside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) {
    close()
  }
}

watch(pinned, (next) => {
  if (next) {
    document.addEventListener('pointerdown', onOutside)
  } else {
    document.removeEventListener('pointerdown', onOutside)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside)
})

function onBlur() {
  keyboard.value = pinned.value = false
}
</script>

<template>
  <span
    ref="root"
    class="admin-info-tip"
    @pointerenter="onPointerEnter"
    @pointerleave="hovered = false"
  >
    <button
      type="button"
      class="admin-info-tip__button"
      :aria-label="props.label"
      :aria-describedby="id"
      :aria-expanded="open"
      @click="pinned = !pinned"
      @focus="onFocus"
      @blur="onBlur"
      @keydown.esc="close"
    >
      <Icon
        name="lucide:info"
        aria-hidden="true"
      />
    </button>
    <span
      :id="id"
      ref="bubble"
      role="tooltip"
      class="admin-info-tip__bubble"
      :style="shift ? { transform: `translateX(${shift}px)` } : undefined"
      :hidden="!open"
    >{{ props.text }}</span>
  </span>
</template>

<style scoped>
.admin-info-tip {
  position: relative;
  display: inline-flex;
  vertical-align: middle;
}

.admin-info-tip__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--cms-control-xs);
  height: var(--cms-control-xs);
  padding: 0;
  border: 0;
  border-radius: var(--cms-radius-sm);
  background: transparent;
  color: var(--cms-text-secondary);
  cursor: help;
}

.admin-info-tip__button:hover,
.admin-info-tip__button[aria-expanded="true"] {
  background: var(--cms-surface-hover);
  color: var(--cms-foreground);
}

.admin-info-tip__button:focus-visible {
  outline: none;
  box-shadow: var(--cms-focus-ring);
}

.admin-info-tip__bubble {
  position: absolute;
  top: calc(100% + var(--cms-space-1));
  left: 0;
  z-index: 5;
  width: max-content;
  max-width: min(18rem, calc(100vw - 2 * var(--cms-space-4)));
  padding: var(--cms-space-2) var(--cms-space-3);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  background: var(--cms-card);
  box-shadow: var(--cms-shadow-overlay);
  color: var(--cms-foreground);
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  white-space: normal;
}

.admin-info-tip__bubble[hidden] {
  display: none;
}
</style>
