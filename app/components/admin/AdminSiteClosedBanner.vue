<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminSiteAccess } from '../../admin/useAdminSiteAccess'

// The constant reminder that the site is closed (025): every page of the
// admin, no close button. Owner and admin reopen it from here.
const { t } = useAdminI18n()
const access = useAdminSiteAccess()
const route = useRoute()

// Another admin may have changed it: read again when the tab comes back and
// on every route change. The Settings form is not touched (its own state).
useEventListener(() => window, 'focus', () => void access.reload())
useEventListener(() => document, 'visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void access.reload()
  }
})
watch(() => route.path, () => void access.reload())
</script>

<template>
  <div
    v-if="access.closed.value"
    class="site-closed"
    role="status"
  >
    <Icon
      name="lucide:triangle-alert"
      class="site-closed__icon"
      aria-hidden="true"
    />
    <span class="site-closed__text site-closed__text--long">{{ t('cms.maintenance.banner') }}</span>
    <span class="site-closed__text site-closed__text--short">{{ t('cms.maintenance.bannerShort') }}</span>
    <AdminButton
      v-if="access.canManage.value"
      class="site-closed__action"
      variant="secondary"
      size="sm"
      @click="access.request('open')"
    >
      <span class="site-closed__text--long">{{ t('cms.maintenance.bannerOpen') }}</span>
      <span class="site-closed__text--short">{{ t('cms.maintenance.bannerOpenShort') }}</span>
    </AdminButton>
  </div>
</template>

<style scoped>
.site-closed {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--cms-space-2);
  min-height: var(--cms-control-lg);
  padding: var(--cms-space-1) var(--cms-space-6);
  border-bottom: var(--cms-border-width) solid var(--cms-warning-border);
  background: var(--cms-warning-subtle);
  color: var(--cms-warning);
  font-size: var(--cms-type-body-small-size);
  font-weight: 600;
  line-height: var(--cms-type-body-small-line);
}

.site-closed__icon {
  flex: none;
  width: 1rem;
  height: 1rem;
}

.site-closed__action {
  margin-inline-start: auto;
}

.site-closed__text--short {
  display: none;
}

@media (max-width: 767px) {
  .site-closed {
    padding: var(--cms-space-1) var(--cms-space-3);
  }

  .site-closed__text--long {
    display: none;
  }

  .site-closed__text--short {
    display: inline;
  }
}
</style>
