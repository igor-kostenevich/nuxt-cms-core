<script setup lang="ts">
import { computed } from 'vue'
import type { CmsTextValue } from '../../../data/repositories/texts-documents.repository'
import type { CmsRichTextValue } from '../../../types/primitives'
import { isRichTextDoc, renderRichText } from '../../../primitives/rich-text'
import { readableText, shortRichText } from '../../../admin/translation-file/review'

// One value in the Review of a translation file (010c-4): a plain text as
// words; a rich text through the site's renderer (the validated document, never
// HTML from the file), so a change of bold, italic, a link or a colour shows.
// Short as before (240 characters); links do not open (`inert`).
const props = defineProps<{ value: CmsTextValue }>()

const MAX = 240
const doc = computed(() => isRichTextDoc(props.value) ? shortRichText(props.value as unknown as CmsRichTextValue, MAX) : null)

const plain = computed(() => {
  const text = readableText(props.value)
  return text.length > MAX ? `${text.slice(0, MAX)}…` : text
})

function Rich() {
  return doc.value ? renderRichText(doc.value, { inline: true }) : []
}
</script>

<template>
  <span
    v-if="doc"
    class="review-value"
    inert
  ><Rich /></span>
  <template v-else>
    {{ plain }}
  </template>
</template>

<style scoped>
.review-value :deep(a) {
  color: var(--cms-primary);
  text-decoration: underline;
}
</style>
