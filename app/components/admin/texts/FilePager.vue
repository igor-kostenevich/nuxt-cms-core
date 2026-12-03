<script setup lang="ts">
import { computed } from 'vue'
import { formatCount } from '../../../admin/texts-rows'
import { useAdminI18n } from '../../../admin/useAdminI18n'

// Previous / next for a long list of rows (the file's Review and report): only
// one page of rows is ever on the screen, never all 50 000.
const props = defineProps<{
  total: number
  size: number
}>()

const page = defineModel<number>('page', { required: true })
const { t } = useAdminI18n()

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.size)))
const from = computed(() => (props.total === 0 ? 0 : page.value * props.size + 1))
const to = computed(() => Math.min(props.total, (page.value + 1) * props.size))
</script>

<template>
  <div
    v-if="total > size"
    class="file-pager"
  >
    <span class="file-pager__range">{{ t('cms.texts.file.range', { from: formatCount(from), to: formatCount(to), total: formatCount(total) }) }}</span>
    <AdminButton
      variant="ghost"
      size="xs"
      icon-only
      :disabled="page <= 0"
      :aria-label="t('cms.texts.file.previousPage')"
      @click="page--"
    >
      <Icon
        name="lucide:chevron-left"
        aria-hidden="true"
      />
    </AdminButton>
    <AdminButton
      variant="ghost"
      size="xs"
      icon-only
      :disabled="page >= pages - 1"
      :aria-label="t('cms.texts.file.nextPage')"
      @click="page++"
    >
      <Icon
        name="lucide:chevron-right"
        aria-hidden="true"
      />
    </AdminButton>
  </div>
</template>

<style scoped>
.file-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--cms-space-1);
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  font-variant-numeric: tabular-nums;
}

.file-pager__range {
  margin-right: var(--cms-space-2);
}
</style>
