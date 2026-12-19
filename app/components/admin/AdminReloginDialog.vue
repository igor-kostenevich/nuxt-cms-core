<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'

/**
 * Sign in again where the work is (023, C-137): the session of this tab ended
 * while the page held unsaved changes. Persistent — Esc and the backdrop do
 * not close it, there is no close button; the work stays in the page's memory
 * behind an opaque backdrop (the previous account's content is not shown,
 * X-2 — only hidden: it is still in the tab until sign-in or leaving). The
 * only ways out are signing in as the same account or leaving without saving,
 * which the same dialog asks to confirm (no second dialog).
 */
const props = defineProps<{
  /** The account the work belongs to; only it can continue. */
  email: string
  /** Another account signed in in this browser meanwhile. */
  otherAccount: boolean
  /** An editor holds the changes and keeps them over the sign-in; otherwise the text promises nothing. */
  editorWork: boolean
  busy: boolean
  /** A translated error of the last attempt. */
  error: string | null
  /** The error is about the password (shown under the field), not the connection. */
  errorOnPassword: boolean
}>()

const emit = defineEmits<{
  signIn: [password: string]
  leave: []
}>()

const { t } = useAdminI18n()
const open = ref(true)
const password = ref('')
const confirmingLeave = ref(false)
const form = ref<HTMLFormElement | null>(null)
const backButton = ref<{ $el?: HTMLElement } | null>(null)

const text = computed(() => {
  if (props.otherAccount) {
    return t('cms.relogin.otherAccount')
  }
  return t(props.editorWork ? 'cms.relogin.ended' : 'cms.relogin.endedPage')
})

/** Leaving with another account active opens this page for it; otherwise it goes to the sign-in. */
const leaveLabel = computed(() => t(props.otherAccount ? 'cms.relogin.continueOther' : 'cms.relogin.leave'))

function submit() {
  if (!password.value || props.busy) {
    return
  }
  emit('signIn', password.value)
}

// The pressed button and the form leave the DOM: the focus goes to the safe
// choice, «Back», not to the destructive one (C-10).
async function askLeave() {
  confirmingLeave.value = true
  await nextTick()
  backButton.value?.$el?.focus()
}

async function back() {
  confirmingLeave.value = false
  await nextTick()
  form.value?.querySelector<HTMLInputElement>('input[name="password"]')?.focus()
}

// A failed attempt keeps the typed password out of the next one.
watch(() => props.error, (next) => {
  if (next) {
    password.value = ''
  }
})
</script>

<template>
  <AdminDialog
    v-model:open="open"
    :title="confirmingLeave ? t(otherAccount ? 'cms.relogin.continueOtherTitle' : 'cms.relogin.leaveTitle') : t('cms.relogin.title')"
    persistent
    :closable="false"
    opaque
  >
    <p
      v-if="confirmingLeave"
      class="relogin__text"
    >
      {{ t(otherAccount ? 'cms.relogin.continueOtherWarning' : 'cms.relogin.leaveWarning') }}
    </p>
    <form
      v-else
      id="cms-relogin-form"
      ref="form"
      class="relogin"
      novalidate
      @submit.prevent="submit"
    >
      <p class="relogin__text">
        {{ text }}
      </p>
      <AdminAlert
        v-if="error && !errorOnPassword"
        tone="danger"
        :title="error"
      />
      <!-- For password managers: the account the password belongs to. -->
      <input
        class="relogin__username"
        type="email"
        name="username"
        autocomplete="username"
        :value="email"
        readonly
        tabindex="-1"
        aria-hidden="true"
      >
      <p class="relogin__account">
        <span class="relogin__label">{{ t('cms.relogin.account') }}</span>
        <span class="relogin__email">{{ email }}</span>
      </p>
      <AdminPasswordInput
        v-model="password"
        :label="t('cms.login.password')"
        :disabled="busy"
        :error="error && errorOnPassword ? error : undefined"
        name="password"
        autocomplete="current-password"
        autofocus
        required
      />
    </form>

    <template #footer>
      <template v-if="confirmingLeave">
        <AdminButton
          ref="backButton"
          variant="secondary"
          @click="back"
        >
          {{ t('cms.relogin.back') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          @click="emit('leave')"
        >
          {{ leaveLabel }}
        </AdminButton>
      </template>
      <template v-else>
        <AdminButton
          variant="secondary"
          :disabled="busy"
          @click="askLeave"
        >
          {{ leaveLabel }}
        </AdminButton>
        <AdminButton
          type="submit"
          form="cms-relogin-form"
          variant="primary"
          :loading="busy"
          :disabled="!password"
        >
          {{ t('cms.relogin.submit') }}
        </AdminButton>
      </template>
    </template>
  </AdminDialog>
</template>

<style scoped>
.relogin {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.relogin__text {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.relogin__account {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-1);
  margin: 0;
}

.relogin__label {
  color: var(--cms-foreground);
  font-size: var(--cms-type-label-large-size);
  font-weight: var(--cms-type-label-large-weight);
  line-height: var(--cms-type-label-large-line);
}

.relogin__email {
  overflow-wrap: anywhere;
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.relogin__username {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  opacity: 0;
  pointer-events: none;
}
</style>
