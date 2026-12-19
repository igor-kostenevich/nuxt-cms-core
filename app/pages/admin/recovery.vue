<script setup lang="ts">
import {
  passwordRecoveryEnabled,
  readRecoveryLink,
  RECOVERY_EMAIL_STATE,
  withoutRecoveryParams,
} from '../../admin/recovery'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminRecovery, type PasswordFailure, type SessionIdentity } from '../../admin/useAdminRecovery'
import { useAdminValidation } from '../../admin/useAdminValidation'
import { LOGIN_PATH, RECOVERY_PATH } from '../../auth/paths'
import { CMS_PASSWORD_MIN } from '../../types/users'

/**
 * Password recovery by email (023, C-138). Public: the link, not a session,
 * decides. Standard Supabase recovery with PKCE: the email carries a code, and
 * the SDK exchanges it with the verifier this browser kept when the email was
 * asked for. The page only reads the outcome; the form for a new password
 * opens only for a session made by that link, on this load. After the new
 * password is saved the browser signs out and the person signs in with it.
 *
 * Off (the default, no project email): the page explains who can help and
 * creates no auth client, so an old link's code is never exchanged.
 */
definePageMeta({
  layout: false,
})

type Stage = 'off' | 'loading' | 'request' | 'sent' | 'failed' | 'form'
type Failure = 'expired' | 'other_browser' | 'invalid' | 'changed'

const { t } = useAdminI18n()
const route = useRoute()
const router = useRouter()
const recovery = useAdminRecovery()
const { required, email: emailRule, confirmed } = useAdminValidation()
const enabled = passwordRecoveryEnabled()
const typedEmail = useState<string>(RECOVERY_EMAIL_STATE, () => '')

const stage = ref<Stage>(enabled ? 'loading' : 'off')
const failure = ref<Failure>('invalid')
const email = ref(typedEmail.value)
const emailError = ref('')
const requestError = ref('')
const busy = ref(false)
const resendIn = ref(0)
let resendTimer: ReturnType<typeof setInterval> | undefined

const identity = shallowRef<SessionIdentity | null>(null)
const next = ref('')
const repeat = ref('')
const passwordErrors = reactive<{ next?: string, repeat?: string }>({})
const passwordError = ref('')

const loginLink = LOGIN_PATH

// The address this page was opened with, as the router read it at start: the
// SDK may already have removed the code from the bar (a site that created the
// shared client earlier), which must not cut a valid flow short.
const link = readRecoveryLink(
  new URLSearchParams(Object.entries(route.query).flatMap(([key, value]) => (typeof value === 'string' ? [[key, value]] : []))).toString(),
  route.hash,
)

// The open form marks its session as in use (useAdminRecovery): a login in another tab leaves it alone.
let releaseForm: (() => void) | null = null

onMounted(async () => {
  if (!enabled) {
    return
  }

  if (!link.code && !link.error) {
    // No link on this load: a recovery session left in this browser (an
    // abandoned form, a reload after the code was removed) is ended — that
    // session only — and the page offers a new email (023, X-1).
    await recovery.endLeftover()
    stage.value = 'request'
    return
  }

  if (link.error) {
    // The server refused the link; a session already in this browser does not
    // count, and one left from an earlier link is ended.
    failure.value = link.error === 'otp_expired' ? 'expired' : 'invalid'
    stage.value = 'failed'
    await recovery.endLeftover()
  } else {
    // The SDK reads the address while it initialises: clean it only after that.
    const result = await recovery.result()

    if (result.ok) {
      identity.value = result.identity
      holdForm(result.identity)
      stage.value = 'form'
    } else {
      failure.value = result.reason === 'no_session' ? 'other_browser' : 'invalid'
      stage.value = 'failed'
    }
  }

  await cleanAddress()
})

function holdForm(form: SessionIdentity) {
  releaseForm = recovery.holdForm(form)
  // Leaving the page (another address in this tab, closing it) abandons the form.
  window.addEventListener('pagehide', () => releaseForm?.(), { once: true })
}

/**
 * Back from the back/forward cache: leaving released the form. It is held
 * again only if this browser still has its recovery session; otherwise the
 * session was ended meanwhile (a login in another tab) and the page says so.
 */
async function onPageShow(event: PageTransitionEvent) {
  if (!event.persisted || stage.value !== 'form' || !identity.value) {
    return
  }

  if (await recovery.stillCurrent(identity.value)) {
    holdForm(identity.value)
  } else {
    failure.value = 'changed'
    stage.value = 'failed'
  }
}

onMounted(() => window.addEventListener('pageshow', onPageShow))

onBeforeUnmount(() => {
  clearInterval(resendTimer)
  window.removeEventListener('pageshow', onPageShow)
  releaseForm?.()
})

/** Removes the code and the error from the address bar and from the router's history state. */
async function cleanAddress() {
  const clean = withoutRecoveryParams(window.location.pathname, window.location.search)
  await router.replace(clean).catch(() => undefined)
  if (window.location.hash || window.location.pathname + window.location.search !== clean) {
    const state = window.history.state ? { ...window.history.state, current: clean } : null
    window.history.replaceState(state, '', clean)
  }
}

function startCooldown() {
  resendIn.value = 60
  clearInterval(resendTimer)
  resendTimer = setInterval(() => {
    resendIn.value -= 1
    if (resendIn.value <= 0) {
      clearInterval(resendTimer)
    }
  }, 1000)
}

async function sendLink() {
  if (busy.value) {
    return
  }

  const check = required()(email.value)
  const shape = emailRule()(email.value)
  emailError.value = check === true ? (shape === true ? '' : shape) : check
  requestError.value = ''

  if (emailError.value) {
    return
  }

  busy.value = true

  try {
    const redirectTo = new URL(router.resolve(RECOVERY_PATH).href, window.location.origin).href
    const result = await recovery.request(email.value.trim(), redirectTo)

    if (!result.ok) {
      requestError.value = t(`cms.recovery.requestFailed.${result.reason}`)
      return
    }

    typedEmail.value = ''
    stage.value = 'sent'
    startCooldown()
  } finally {
    busy.value = false
  }
}

const FIELD_FAILURES: Partial<Record<PasswordFailure, true>> = {
  same_password: true,
  weak_password: true,
}

async function savePassword() {
  if (busy.value || !identity.value) {
    return
  }

  // Empty or short: the same message as the hint (023, one rule for new passwords).
  passwordErrors.next = next.value.length >= CMS_PASSWORD_MIN ? undefined : t('cms.validation.password', { min: CMS_PASSWORD_MIN })
  const match = confirmed(() => next.value)(repeat.value)
  passwordErrors.repeat = match === true ? undefined : match
  passwordError.value = ''

  if (passwordErrors.next || passwordErrors.repeat) {
    return
  }

  busy.value = true

  try {
    const result = await recovery.setPassword(identity.value, next.value)

    if (result.ok) {
      // The flow is over: a session left by a failed sign-out is abandoned from now on.
      releaseForm?.()
      releaseForm = null
      // Signed out (or the login page tries again): the person signs in with the new password.
      window.location.replace(router.resolve({ path: LOGIN_PATH, query: { reason: 'password_reset' } }).href)
      return
    }

    if (result.reason === 'account_changed') {
      releaseForm?.()
      releaseForm = null
      failure.value = 'changed'
      stage.value = 'failed'
      return
    }

    if (FIELD_FAILURES[result.reason]) {
      passwordErrors.next = t(`cms.account.password.failure.${result.reason}`)
    } else {
      passwordError.value = t(`cms.account.password.failure.${result.reason}`)
    }
  } finally {
    busy.value = false
  }
}

const title = computed(() => {
  switch (stage.value) {
    case 'off':
      return t('cms.recovery.off.title')
    case 'failed':
      return t(`cms.recovery.failed.${failure.value}.title`)
    case 'form':
      return t('cms.recovery.form.title')
    case 'sent':
      return t('cms.recovery.sent.title')
    default:
      return t('cms.recovery.title')
  }
})
</script>

<template>
  <AdminAuthLayout :title="title">
    <div class="recovery">
      <p
        v-if="stage === 'loading'"
        class="recovery__text"
        role="status"
      >
        {{ t('cms.recovery.loading') }}
      </p>

      <template v-else-if="stage === 'off'">
        <p class="recovery__text">
          {{ t('cms.recovery.off.body') }}
        </p>
        <AdminButton
          class="recovery__primary"
          :to="loginLink"
          variant="primary"
        >
          {{ t('cms.recovery.backToLogin') }}
        </AdminButton>
      </template>

      <template v-else-if="stage === 'sent'">
        <div
          class="recovery__sent"
          role="status"
        >
          <p class="recovery__text">
            {{ t('cms.recovery.sent.body') }}
          </p>
          <p class="recovery__text recovery__text--strong">
            {{ t('cms.recovery.sent.sameBrowser') }}
          </p>
          <p class="recovery__text recovery__text--small">
            {{ t('cms.recovery.sent.spam') }}
          </p>
        </div>
        <AdminButton
          class="recovery__primary"
          variant="secondary"
          :disabled="resendIn > 0"
          :loading="busy"
          @click="sendLink"
        >
          {{ resendIn > 0 ? t('cms.recovery.sent.resendIn', { seconds: resendIn }) : t('cms.recovery.sent.resend') }}
        </AdminButton>
        <AdminAlert
          v-if="requestError"
          tone="danger"
          :title="requestError"
        />
        <NuxtLink
          :to="loginLink"
          class="recovery__link"
        >
          {{ t('cms.recovery.backToLogin') }}
        </NuxtLink>
      </template>

      <form
        v-else-if="stage === 'request' || stage === 'failed'"
        class="recovery__form"
        novalidate
        @submit.prevent="sendLink"
      >
        <p class="recovery__text">
          {{ stage === 'failed' ? t(`cms.recovery.failed.${failure}.body`) : t('cms.recovery.request.body') }}
        </p>
        <AdminAlert
          v-if="requestError"
          tone="danger"
          :title="requestError"
        />
        <AdminInput
          v-model="email"
          :label="t('cms.login.email')"
          :placeholder="t('cms.common.emailPlaceholder')"
          :error="emailError"
          :disabled="busy"
          name="email"
          type="email"
          autocomplete="username"
          required
        />
        <AdminButton
          class="recovery__primary"
          type="submit"
          variant="primary"
          :loading="busy"
        >
          {{ t(stage === 'failed' ? 'cms.recovery.request.again' : 'cms.recovery.request.submit') }}
        </AdminButton>
        <NuxtLink
          :to="loginLink"
          class="recovery__link"
        >
          {{ t('cms.recovery.backToLogin') }}
        </NuxtLink>
      </form>

      <form
        v-else-if="stage === 'form' && identity"
        class="recovery__form"
        novalidate
        @submit.prevent="savePassword"
      >
        <p class="recovery__text">
          {{ t('cms.recovery.form.body', { email: identity.email }) }}
        </p>
        <AdminAlert
          v-if="passwordError"
          tone="danger"
          :title="passwordError"
        />
        <!-- For password managers: the account the new password belongs to. -->
        <input
          class="recovery__username"
          type="email"
          name="username"
          autocomplete="username"
          :value="identity.email"
          readonly
          tabindex="-1"
          aria-hidden="true"
        >
        <AdminPasswordInput
          v-model="next"
          :label="t('cms.account.password.new')"
          :hint="passwordErrors.next ? undefined : t('cms.validation.passwordHint', { min: CMS_PASSWORD_MIN })"
          :error="passwordErrors.next"
          :disabled="busy"
          name="new-password"
          autocomplete="new-password"
          required
        />
        <AdminPasswordInput
          v-model="repeat"
          :label="t('cms.account.password.repeat')"
          :error="passwordErrors.repeat"
          :disabled="busy"
          name="repeat-password"
          autocomplete="new-password"
          required
        />
        <AdminButton
          class="recovery__primary"
          type="submit"
          variant="primary"
          :loading="busy"
        >
          {{ t('cms.recovery.form.submit') }}
        </AdminButton>
      </form>
    </div>
  </AdminAuthLayout>
</template>

<style scoped>
.recovery,
.recovery__form {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.recovery__text {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.recovery__sent {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-2);
}

.recovery__text--strong {
  color: var(--cms-foreground);
  font-weight: var(--cms-type-label-large-weight);
}

.recovery__text--small {
  font-size: var(--cms-type-body-small-size);
  line-height: var(--cms-type-body-small-line);
}

.recovery :deep(.recovery__primary) {
  width: 100%;
}

.recovery__link {
  align-self: center;
  color: var(--cms-primary);
  font-size: var(--cms-type-body-small-size);
  font-weight: var(--cms-type-label-weight);
  line-height: var(--cms-type-body-small-line);
  text-decoration: none;
}

.recovery__link:hover {
  text-decoration: underline;
}

.recovery__link:focus-visible {
  outline: none;
  border-radius: var(--cms-radius-sm);
  box-shadow: var(--cms-focus-ring);
}

.recovery__username {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  opacity: 0;
  pointer-events: none;
}
</style>
