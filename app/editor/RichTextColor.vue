<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { useAdminI18n } from '../admin/useAdminI18n'
import type { useRichTextFormat } from './rich-text-editor'
import { normalizeHex, readRecentColors, rememberColor } from './text-color'

/**
 * Text colour of a rich text toolbar (018, C-49): Texts, Edit Mode and entry
 * forms. The picker is a preview only: dragging, the hue and a typed HEX
 * change nothing in the text. The colour is applied by Done or Enter; a
 * recent colour and the default one apply at once. Escape and a click
 * elsewhere close it without applying. The picker (vanilla-colorful) is a
 * web component, created by hand so the Client's Vue compiler options stay
 * untouched, and imported on demand: editor and admin chunks only.
 */
const props = defineProps<{
  format: ReturnType<typeof useRichTextFormat>
  disabled?: boolean
}>()

const { t } = useAdminI18n()
const { color, colorOpen, openColor, closeColor, applyColor } = props.format

const root = useTemplateRef<HTMLElement>('root')
const trigger = ref<{ $el: HTMLElement } | null>(null)
const pop = useTemplateRef<HTMLElement>('pop')
const pickerHost = useTemplateRef<HTMLElement>('pickerHost')
const hexField = useTemplateRef<HTMLElement>('hexField')

/** The colour shown in the picker, not yet applied. */
const draft = ref('#000000')
const hex = ref('#000000')
const recent = ref<string[]>([])
const popStyle = ref<Record<string, string>>({ visibility: 'hidden' })
const valid = computed(() => normalizeHex(hex.value) !== null)

type PickerElement = HTMLElement & { color: string }
let picker: PickerElement | null = null
let stopPosition: (() => void) | null = null

function onPicked(event: Event) {
  const value = (event as CustomEvent<{ value: string }>).detail.value
  draft.value = value
  hex.value = value
}

// A typed HEX moves the picker; one that is not a colour yet waits.
watch(hex, (value) => {
  const next = normalizeHex(value)

  if (next && next !== draft.value) {
    draft.value = next

    if (picker && picker.color !== next) {
      picker.color = next
    }
  }
})

async function mountPicker() {
  await import('vanilla-colorful/hex-color-picker.js')
  const host = pickerHost.value

  if (!host || !colorOpen.value) {
    return
  }

  picker = document.createElement('hex-color-picker') as PickerElement
  picker.color = draft.value
  picker.addEventListener('color-changed', onPicked)
  host.append(picker)
}

function unmountPicker() {
  picker?.removeEventListener('color-changed', onPicked)
  picker?.remove()
  picker = null
}

function place() {
  const anchor = trigger.value?.$el
  const floating = pop.value

  if (!anchor || !floating) {
    return
  }

  // Fixed: a scrolling container (the dialog of an entry form) does not clip it. Floating UI
  // measures from the containing block, so the transformed panel of Edit Mode works too.
  stopPosition = autoUpdate(anchor, floating, () => {
    void computePosition(anchor, floating, {
      strategy: 'fixed',
      placement: 'bottom-start',
      middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
    }).then(({ x, y }) => {
      popStyle.value = { left: `${Math.round(x)}px`, top: `${Math.round(y)}px` }
    })
  })
}

/** A press outside closes without applying and leaves focus where it went. */
function onPointerDown(event: PointerEvent) {
  if (root.value && !event.composedPath().includes(root.value)) {
    closeColor(false)
  }
}

watch(colorOpen, async (open) => {
  stopPosition?.()
  stopPosition = null
  unmountPicker()
  document.removeEventListener('pointerdown', onPointerDown, true)

  if (!open) {
    return
  }

  recent.value = readRecentColors()
  draft.value = color.value ?? recent.value[0] ?? '#000000'
  hex.value = draft.value
  popStyle.value = { visibility: 'hidden' }
  document.addEventListener('pointerdown', onPointerDown, true)
  await nextTick()
  place()
  hexField.value?.querySelector('input')?.focus()
  await mountPicker()
})

watch(() => props.disabled, (disabled) => {
  if (disabled) {
    closeColor(false)
  }
})

onBeforeUnmount(() => {
  stopPosition?.()
  unmountPicker()
  document.removeEventListener('pointerdown', onPointerDown, true)
  closeColor(false)
})

function toggle() {
  if (colorOpen.value) {
    closeColor()
  } else {
    openColor()
  }
}

function done() {
  const value = normalizeHex(hex.value)

  if (!value) {
    return
  }

  if (applyColor(value)) {
    recent.value = rememberColor(value)
  }
}

function useRecent(value: string) {
  if (applyColor(value)) {
    recent.value = rememberColor(value)
  }
}
</script>

<template>
  <span
    ref="root"
    class="rt-color"
  >
    <AdminButton
      ref="trigger"
      variant="ghost"
      size="xs"
      class="rt-color__trigger"
      :disabled="disabled"
      :title="t('cms.editor.richText.color')"
      :aria-label="t('cms.editor.richText.color')"
      :aria-expanded="colorOpen"
      aria-haspopup="dialog"
      @mousedown.prevent
      @click="toggle"
    >
      <span
        class="rt-color__glyph"
        aria-hidden="true"
      >
        A
        <span
          class="rt-color__bar"
          :style="{ background: color ?? 'currentColor' }"
        />
      </span>
      <Icon
        name="lucide:chevron-down"
        class="rt-color__chevron"
        aria-hidden="true"
      />
    </AdminButton>

    <div
      v-if="colorOpen"
      ref="pop"
      class="rt-color__pop"
      role="dialog"
      :aria-label="t('cms.editor.richText.colorPicker')"
      :style="popStyle"
      @keydown.esc.stop.prevent="closeColor()"
    >
      <div
        ref="pickerHost"
        class="rt-color__picker"
      />
      <div
        ref="hexField"
        class="rt-color__hex"
      >
        <span
          class="rt-color__swatch"
          :style="{ background: draft }"
          aria-hidden="true"
        />
        <AdminInput
          v-model="hex"
          :label="t('cms.editor.richText.colorHex')"
          hide-label
          size="sm"
          autocomplete="off"
          spellcheck="false"
          maxlength="7"
          :error="valid ? undefined : t('cms.editor.richText.colorInvalid')"
          @keydown.enter.prevent="done"
        />
      </div>
      <div
        v-if="recent.length > 0"
        class="rt-color__recent"
        role="group"
        :aria-label="t('cms.editor.richText.colorRecent')"
      >
        <button
          v-for="item in recent"
          :key="item"
          type="button"
          class="rt-color__chip"
          :style="{ background: item }"
          :title="item"
          :aria-label="item"
          @click="useRecent(item)"
        />
      </div>
      <div class="rt-color__actions">
        <AdminButton
          variant="ghost"
          size="xs"
          @click="applyColor(null)"
        >
          {{ t('cms.editor.richText.colorDefault') }}
        </AdminButton>
        <AdminButton
          variant="primary"
          size="xs"
          :disabled="!valid"
          @click="done"
        >
          {{ t('cms.editor.field.done') }}
        </AdminButton>
      </div>
    </div>
  </span>
</template>

<style scoped>
.rt-color {
  position: relative;
  display: inline-flex;
}

.rt-color__trigger {
  gap: 2px;
  padding-inline: var(--cms-space-1);
}

.rt-color__glyph {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  font-size: var(--cms-type-body-small-size);
  font-weight: 600;
  line-height: 1;
}

.rt-color__bar {
  width: 14px;
  height: 3px;
  margin-top: 2px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 var(--cms-border-width) rgb(0 0 0 / 15%);
}

.rt-color__chevron {
  width: 12px;
  height: 12px;
  color: var(--cms-text-secondary);
}

.rt-color__pop {
  position: fixed;
  z-index: 20;
  top: 0;
  left: 0;
  display: grid;
  gap: var(--cms-space-2);
  width: 13.5rem;
  padding: var(--cms-space-2);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-md);
  background: var(--cms-card);
  box-shadow: var(--cms-shadow-md);
  color: var(--cms-foreground);
}

.rt-color__picker {
  height: 8.5rem;
}

.rt-color__picker :deep(hex-color-picker) {
  width: 100%;
  height: 100%;
}

.rt-color__hex {
  display: flex;
  align-items: flex-start;
  gap: var(--cms-space-2);
}

.rt-color__hex > :last-child {
  flex: 1;
  min-width: 0;
}

.rt-color__swatch {
  flex: none;
  width: var(--cms-control-sm);
  height: var(--cms-control-sm);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
}

.rt-color__recent {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-1);
}

.rt-color__chip {
  width: 20px;
  height: 20px;
  padding: 0;
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  cursor: pointer;
}

.rt-color__chip:focus-visible {
  outline: 2px solid var(--cms-ring);
  outline-offset: 1px;
}

.rt-color__actions {
  display: flex;
  justify-content: space-between;
  gap: var(--cms-space-2);
}
</style>
