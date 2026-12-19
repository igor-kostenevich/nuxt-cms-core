<script setup lang="ts">
import { adminErrorKey } from '../../admin/error-key'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminMyAccess } from '../../admin/useAdminUsers'

/**
 * Access screen (015): a signed-in person without active CMS access learns
 * why and what to do — waiting for the owner (with the code to read out),
 * suspended, or an account without access. Never a login loop or a bare 403.
 * The gate sends here; an active member is sent on to the admin.
 */
definePageMeta({
  layout: false,
  middleware: ['cms-auth'],
})

const { t } = useAdminI18n()
const { logout } = useCmsAuth()
const { settings } = useSiteSettings()
const my = useAdminMyAccess()
await my.ready

if (my.access.value?.status === 'active') {
  await navigateTo('/admin')
}

const checking = ref(false)
const failure = ref(my.error.value ? t(adminErrorKey(my.error.value)) : '')
const stillWaiting = ref(false)

const state = computed(() => my.access.value?.status ?? 'none')
const code = computed(() => my.access.value?.approvalCode?.replace(/^(\d{3})(\d{3})$/, '$1 $2') ?? '')

// Opened on its own: a full load starts the admin with the new rights.
watch(() => my.access.value?.status, (status) => {
  if (status === 'active' && import.meta.client) {
    window.location.assign('/admin')
  }
})

async function check() {
  checking.value = true
  failure.value = ''
  try {
    const access = await my.check()
    stillWaiting.value = access?.status === 'pending'
  } catch (cause) {
    failure.value = t(adminErrorKey(cause))
  } finally {
    checking.value = false
  }
}

async function newCode() {
  failure.value = ''
  stillWaiting.value = false
  try {
    await my.newCode()
  } catch (cause) {
    failure.value = t(adminErrorKey(cause))
  }
}

async function signOut() {
  await logout()
  window.location.assign('/admin/login?reason=signed_out')
}
</script>

<template>
  <AdminAuthLayout
    :title="t(`cms.access.${state}.title`)"
    :caption="settings?.siteName"
  >
    <div class="access">
      <p class="access__text">
        {{ t(`cms.access.${state}.body`) }}
      </p>

      <template v-if="state === 'pending'">
        <p
          class="access__code"
          :aria-label="t('cms.access.pending.codeLabel', { code })"
        >
          {{ code }}
        </p>
        <p class="access__hint">
          {{ t('cms.access.pending.hint') }}
        </p>
        <AdminAlert
          v-if="stillWaiting && !checking"
          tone="info"
          :title="t('cms.access.pending.notYet')"
        />
      </template>

      <AdminAlert
        v-if="failure"
        tone="danger"
        :title="failure"
      />

      <div class="access__actions">
        <AdminButton
          v-if="state === 'pending'"
          variant="primary"
          :loading="checking"
          :disabled="my.renewing.value"
          @click="check"
        >
          {{ t('cms.access.pending.check') }}
        </AdminButton>
        <AdminButton
          v-if="state === 'pending'"
          variant="ghost"
          size="sm"
          :loading="my.renewing.value"
          @click="newCode"
        >
          {{ t('cms.access.pending.newCode') }}
        </AdminButton>
        <AdminButton
          v-if="state !== 'pending'"
          to="/"
          variant="secondary"
        >
          {{ t('cms.access.toSite') }}
        </AdminButton>
        <AdminButton
          variant="ghost"
          size="sm"
          @click="signOut"
        >
          {{ t('cms.common.logout') }}
        </AdminButton>
      </div>
    </div>
  </AdminAuthLayout>
</template>

<style scoped>
.access {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.access__text,
.access__hint {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.access__code {
  margin: 0;
  padding: var(--cms-space-3) 0;
  font-size: var(--cms-type-display-size);
  font-weight: var(--cms-type-display-weight);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
  line-height: var(--cms-type-display-line);
  text-align: center;
}

.access__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-2);
}
</style>
