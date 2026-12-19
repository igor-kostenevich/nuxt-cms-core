<script setup lang="ts">
import { useForm } from 'vee-validate'
import { adminErrorKey } from '../../admin/error-key'
import { passwordRecoveryEnabled, RECOVERY_EMAIL_STATE } from '../../admin/recovery'
import { useAdminRecovery } from '../../admin/useAdminRecovery'
import { ACCESS_PATH, RECOVERY_PATH } from '../../auth/paths'
import { safeRedirect } from '../../auth/redirect'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminValidation } from '../../admin/useAdminValidation'

definePageMeta({
  // The Client Project's layouts frame the site, not the admin.
  layout: false,
})

const { t } = useAdminI18n()
const route = useRoute()
const router = useRouter()
const recovery = useAdminRecovery()
const { all, required, email: emailRule } = useAdminValidation()
const submitting = ref(false)
const message = ref('')

const { user, authenticated, ensure, login, error } = useCmsAuth()

/**
 * Why the person is here (023): an allow-list, so the address cannot put any
 * other text on the page. `password_reset` comes from the recovery page.
 */
const REASONS = {
  signed_out: 'info',
  session_ended: 'warning',
  password_reset: 'success',
} as const

type Reason = keyof typeof REASONS

function readReason(value: unknown): Reason | null {
  return typeof value === 'string' && Object.hasOwn(REASONS, value) ? value as Reason : null
}

// Read once: the address loses the parameter after mount, the message stays.
// Only a message — never a command that changes the session (023, C-1).
const reason = ref<Reason | null>(readReason(route.query.reason))

const recoveryOn = passwordRecoveryEnabled()
const recoveryEmail = useState<string>(RECOVERY_EMAIL_STATE, () => '')

// The login form is the way out of a broken session, so a session read error
// must not fail the page. It is shown in the alert above the form instead.
await ensure().catch(() => undefined)

// A session left from a recovery link is no CMS session (023, X-1): it is
// neither `user` nor `authenticated` here, so it never leads into the admin.
if (user.value) {
  await navigateTo(safeRedirect(route.query.redirect))
} else if (authenticated.value) {
  // Signed in without active access (waiting, suspended, a site account): the
  // access screen says why; the login form would only loop (015).
  await navigateTo(ACCESS_PATH)
}

const { handleSubmit, defineField, errors, submitCount } = useForm({
  initialValues: {
    email: '',
    password: '',
  },
  validationSchema: {
    email: all(required(), emailRule()),
    // Only required: an older password may be shorter than today's rule (023).
    password: required(),
  },
})

const fieldOptions = () => ({
  validateOnBlur: submitCount.value > 0,
  validateOnChange: false,
  validateOnInput: false,
  validateOnModelUpdate: false,
})

const [email, emailProps] = defineField('email', fieldOptions)
const [password, passwordProps] = defineField('password', fieldOptions)

const FAILURES = {
  invalid_credentials: 'cms.login.invalid',
  no_cms_access: 'cms.login.invalid',
  rate_limited: 'cms.login.rateLimited',
  email_not_confirmed: 'cms.login.emailNotConfirmed',
} as const

const submit = handleSubmit(async (values) => {
  submitting.value = true
  message.value = ''

  try {
    const result = await login(values.email.trim(), values.password)

    if (!result.ok) {
      message.value = t(FAILURES[result.reason])
      return
    }

    await navigateTo(safeRedirect(route.query.redirect))
  } catch {
    // Network or server trouble: the auth server's own text never reaches the page.
    message.value = t('cms.login.unavailable')
  } finally {
    submitting.value = false
  }
})

onMounted(async () => {
  // The reason has been read; a later Back, Forward or reload of this address
  // does not show it again.
  if (route.query.reason !== undefined) {
    const query = { ...route.query }
    delete query.reason
    await router.replace({ query }).catch(() => undefined)
  }

  // A session left from a recovery link (abandoned, or its sign-out failed)
  // is ended here — that very session only, by its id (023, X-1, C-1).
  await recovery.endLeftover()
})

/** «Forgot password?» takes the typed email along, in memory, not in the address. */
function toRecovery() {
  recoveryEmail.value = email.value?.trim() ?? ''
}

function onSubmit(event: Event) {
  message.value = ''
  return submit(event)
}

const devLogins = import.meta.dev
  ? [
      { role: 'owner', email: 'owner@example.com' },
      { role: 'admin', email: 'admin@example.com' },
      { role: 'editor', email: 'editor@example.com' },
    ]
  : []

async function onDevLogin(accountEmail: string) {
  if (!import.meta.dev) {
    return
  }

  email.value = accountEmail
  password.value = 'local-dev-password'
  await submit()
}
</script>

<template>
  <AdminAuthLayout :title="t('cms.login.title')">
    <form
      class="login__form"
      method="post"
      novalidate
      @submit="onSubmit"
    >
      <AdminAlert
        v-if="reason && !message"
        :tone="REASONS[reason]"
        :title="t(`cms.login.reason.${reason}`)"
      />
      <AdminAlert
        v-if="error"
        tone="danger"
        :title="t(adminErrorKey(error))"
      />
      <AdminAlert
        v-if="message"
        tone="danger"
        :title="message"
      />

      <AdminInput
        v-model="email"
        v-bind="emailProps"
        :label="t('cms.login.email')"
        :placeholder="t('cms.common.emailPlaceholder')"
        :error="errors.email"
        :disabled="submitting"
        name="email"
        type="email"
        autocomplete="username"
        required
      >
        <template #leading>
          <Icon
            name="lucide:mail"
            aria-hidden="true"
          />
        </template>
      </AdminInput>

      <AdminPasswordInput
        v-model="password"
        v-bind="passwordProps"
        :label="t('cms.login.password')"
        :error="errors.password"
        :disabled="submitting"
        name="password"
        autocomplete="current-password"
        required
      />

      <AdminButton
        class="login__submit"
        type="submit"
        variant="primary"
        size="md"
        :loading="submitting"
      >
        {{ t('cms.login.submit') }}
      </AdminButton>

      <p
        v-if="recoveryOn"
        class="login__forgot"
      >
        <NuxtLink
          :to="RECOVERY_PATH"
          class="login__link"
          @click="toRecovery"
        >
          {{ t('cms.login.forgot') }}
        </NuxtLink>
      </p>
      <p
        v-else
        class="login__forgot login__forgot--help"
      >
        {{ t('cms.login.forgotHelp') }}
      </p>

      <div
        v-if="devLogins.length"
        class="login__dev"
      >
        <p class="login__dev-label">
          Dev
        </p>
        <div class="login__dev-actions">
          <AdminButton
            v-for="account in devLogins"
            :key="account.email"
            type="button"
            variant="secondary"
            size="sm"
            :disabled="submitting"
            @click="onDevLogin(account.email)"
          >
            {{ t(`cms.roles.${account.role}`) }}
          </AdminButton>
        </div>
      </div>
    </form>
  </AdminAuthLayout>
</template>

<style scoped>
.login__form {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-5);
}

.login__form :deep(.login__submit) {
  width: 100%;
  margin-top: var(--cms-space-1);
}

.login__forgot {
  margin: calc(var(--cms-space-2) * -1) 0 0;
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
  text-align: center;
}

.login__forgot--help {
  color: var(--cms-text-secondary);
  text-align: start;
}

.login__link {
  color: var(--cms-primary);
  font-weight: var(--cms-type-label-weight);
  text-decoration: none;
}

.login__link:hover {
  text-decoration: underline;
}

.login__link:focus-visible {
  outline: none;
  border-radius: var(--cms-radius-sm);
  box-shadow: var(--cms-focus-ring);
}

.login__dev {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-2);
  padding-top: var(--cms-space-4);
  border-top: var(--cms-border-width) solid var(--cms-border);
}

.login__dev-label {
  margin: 0;
  color: var(--cms-text-tertiary);
  font-size: var(--cms-type-helper-size);
  font-weight: var(--cms-type-helper-weight);
  line-height: var(--cms-type-helper-line);
}

.login__dev-actions {
  display: flex;
  gap: var(--cms-space-2);
}

.login__dev-actions :deep(.admin-button) {
  flex: 1;
}
</style>
