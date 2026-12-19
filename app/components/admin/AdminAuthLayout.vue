<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'

/**
 * The frame of the screens a person sees before the admin itself: login,
 * accepting an invitation, waiting for access (015), password recovery (023).
 * One card under the CMS mark; the page puts its title and content into it.
 * The line under the mark is the site's name (public settings), so the person
 * knows which site this is; the CMS caption while it is not there.
 */
defineProps<{
  title: string
  /** Overrides the site name under the mark. */
  caption?: string
}>()

const { t } = useAdminI18n()
// Public data: the same anonymous read the site uses. A failed read never
// blocks the screen.
const { settings } = useSiteSettings()
</script>

<template>
  <AdminRoot class="auth">
    <div class="auth__panel">
      <div class="auth__brand">
        <div
          class="auth__mark"
          aria-hidden="true"
        >
          {{ t('cms.common.mark') }}
        </div>
        <p class="auth__caption">
          {{ caption || settings?.siteName || t('cms.common.caption') }}
        </p>
      </div>

      <section class="auth__card">
        <h1 class="auth__title">
          {{ title }}
        </h1>
        <slot />
      </section>
    </div>
  </AdminRoot>
</template>

<style scoped>
.auth {
  position: relative;
  display: flex;
  justify-content: center;
  min-height: 100vh;
  padding: calc(var(--cms-space-16) * 2) var(--cms-space-4) var(--cms-space-12);
  overflow: hidden;
}

/* Decorative background shapes. Their geometry belongs to these screens only, so it is not tokenised. */
.auth::before,
.auth::after {
  content: "";
  position: absolute;
  border-radius: var(--cms-radius-full);
  filter: blur(var(--cms-space-16));
  pointer-events: none;
}

.auth::before {
  top: 270px;
  left: -96px;
  width: 288px;
  height: 288px;
  background: var(--cms-primary-subtle);
  opacity: 0.7;
}

.auth::after {
  top: 552px;
  right: -80px;
  width: 256px;
  height: 256px;
  background: var(--cms-neutral-100);
  opacity: 0.9;
}

.auth__panel {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--cms-space-6);
  width: min(100%, 28rem);
}

.auth__brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--cms-space-3);
}

.auth__mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: var(--cms-radius-lg);
  background: var(--cms-primary);
  box-shadow: var(--cms-shadow-sm);
  color: var(--cms-primary-foreground);
  font-size: var(--cms-type-h3-size);
  font-weight: var(--cms-type-h3-weight);
  line-height: var(--cms-type-h3-line);
}

.auth__caption {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  font-weight: var(--cms-type-helper-weight);
  line-height: var(--cms-type-helper-line);
  text-align: center;
}

.auth__card {
  width: 100%;
  padding: var(--cms-space-6);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-lg);
  background: var(--cms-card);
  box-shadow: var(--cms-shadow-md);
}

.auth__title {
  margin: 0 0 var(--cms-space-5);
  font-size: var(--cms-type-h1-size);
  font-weight: var(--cms-type-h1-weight);
  line-height: var(--cms-type-h1-line);
}
</style>
