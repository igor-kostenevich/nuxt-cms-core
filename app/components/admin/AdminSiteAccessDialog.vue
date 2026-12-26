<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminSiteAccess } from '../../admin/useAdminSiteAccess'

// The confirmation of closing or opening the site (025): one for the banner
// and the Settings section, mounted once in the shell.
const { t } = useAdminI18n()
const access = useAdminSiteAccess()

const open = computed({
  get: () => access.dialog.value !== null,
  set: (value) => {
    if (!value) {
      access.dismiss()
    }
  },
})
// Keeps the texts while the dialog closes.
const shown = ref<'close' | 'open'>('close')

watch(access.dialog, (action) => {
  if (action) {
    shown.value = action
  }
}, { immediate: true })
</script>

<template>
  <AdminDialog
    v-model:open="open"
    :title="t(`cms.maintenance.dialog.${shown}.title`)"
    :persistent="access.pending.value"
  >
    <div class="site-access-dialog">
      <p>{{ t(`cms.maintenance.dialog.${shown}.body`) }}</p>
      <p v-if="shown === 'close'">
        {{ t('cms.maintenance.dialog.close.seo') }}
      </p>
      <AdminAlert
        v-if="access.error.value"
        tone="danger"
        :title="t(access.error.value)"
      />
    </div>
    <template #footer>
      <AdminButton
        variant="secondary"
        size="md"
        :disabled="access.pending.value"
        @click="access.dismiss()"
      >
        {{ t('cms.common.cancel') }}
      </AdminButton>
      <AdminButton
        :variant="shown === 'close' ? 'destructive' : 'primary'"
        size="md"
        :loading="access.pending.value"
        @click="access.confirm()"
      >
        {{ t(`cms.maintenance.dialog.${shown}.confirm`) }}
      </AdminButton>
    </template>
  </AdminDialog>
</template>

<style scoped>
.site-access-dialog {
  display: grid;
  gap: var(--cms-space-3);
}

.site-access-dialog p {
  margin: 0;
}
</style>
