<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminInvitation } from '../../admin/useAdminUsers'
import { displayNameProblem, type DisplayNameProblem } from '../../auth/display-name'
import { ACCESS_PATH, LOGIN_PATH } from '../../auth/paths'
import { CmsInvitationError } from '../../data/repositories/invitations.repository'
import type { CmsAuthIdentity } from '../../types/auth'
import { CMS_DISPLAY_NAME_MAX, CMS_PASSWORD_MIN, type CmsInvitationFailure, type CmsInvitationInfo } from '../../types/users'

/**
 * Accepting an invitation (015, MASTER_PLAN C-133, C-134). Public: the token,
 * not a session, decides. It lives in the fragment (`#t=…`): read once in the
 * browser, then removed from the address and from the router's history state,
 * and kept only in this page's memory — never in storage. Opening the page
 * changes nothing (a messenger preview of the link cannot use it up);
 * accepting is a button.
 *
 * No dead end: without the token (a reload) or with a used link, a person who
 * already accepted is sent to their access screen, anyone else is told to open
 * the link again or to sign in; an uncertain outcome offers a retry.
 */
definePageMeta({
  layout: false,
})

const { t, locale } = useAdminI18n()
const { settings } = useSiteSettings()
const route = useRoute()
const router = useRouter()
const invitation = useAdminInvitation()

type Stage =
  | 'loading'
  | 'no_token'
  | 'invalid'
  | 'expired'
  | 'unavailable'
  | 'uncertain'
  | 'other_account'
  | 'site_accounts'
  | 'form'
  | 'done'

const stage = ref<Stage>('loading')
const token = ref('')
const info = ref<CmsInvitationInfo | null>(null)
const account = ref<CmsAuthIdentity | null>(null)
const name = ref('')
const password = ref('')
// A new account types its password twice (023): a typo would lock the person out.
const repeat = ref('')
const errors = reactive<{ name?: string, password?: string, repeat?: string, form?: string }>({})
const busy = ref(false)

const signInLink = `${LOGIN_PATH}?redirect=${encodeURIComponent(ACCESS_PATH)}`

/** The person signs in with their own account (it exists), or creates one here. */
const mode = computed<'session' | 'existing' | 'new'>(() => {
  if (account.value) {
    return 'session'
  }
  return info.value?.accountExists ? 'existing' : 'new'
})

const NAME_PROBLEMS: Record<DisplayNameProblem, string> = {
  required: 'cms.validation.nameRequired',
  too_long: 'cms.validation.nameTooLong',
  invalid: 'cms.validation.nameInvalid',
}

function nameMessage(problem: DisplayNameProblem): string {
  return t(NAME_PROBLEMS[problem], { max: CMS_DISPLAY_NAME_MAX })
}

function stageOf(reason: CmsInvitationFailure): Stage {
  switch (reason) {
    case 'invitation_invalid':
      return 'invalid'
    case 'other_account':
    case 'site_accounts':
      return reason
    case 'accept_uncertain':
      return 'uncertain'
    default:
      return 'unavailable'
  }
}

/** A person who already accepted (pending or active) belongs on the access screen. */
async function toAccessIfMember(): Promise<boolean> {
  account.value = await invitation.account().catch(() => null)
  if (!account.value) {
    return false
  }
  const access = await invitation.myAccess()
  if (access) {
    window.location.assign(ACCESS_PATH)
    return true
  }
  return false
}

/** Reads the invitation (again: the retry of a failed read uses the token in memory). */
async function load() {
  stage.value = 'loading'

  if (!token.value) {
    if (!(await toAccessIfMember())) {
      stage.value = 'no_token'
    }
    return
  }

  try {
    info.value = await invitation.inspect(token.value)
  } catch (error) {
    const reason = error instanceof CmsInvitationError ? error.reason : 'unavailable'
    if (reason === 'invitation_invalid' && (await toAccessIfMember())) {
      return
    }
    stage.value = stageOf(reason)
    return
  }

  account.value = await invitation.account().catch(() => null)

  if (info.value.expired) {
    stage.value = 'expired'
  } else if (account.value && account.value.email.toLowerCase() !== info.value.email) {
    stage.value = 'other_account'
  } else if (!account.value && !info.value.accountExists && info.value.siteAccounts) {
    stage.value = 'site_accounts'
  } else {
    stage.value = 'form'
  }
}

/**
 * Reads the token from the fragment, then removes it from the address bar and
 * the router's history state (which would otherwise keep the full path).
 */
async function takeToken() {
  const match = /(?:^#|&)t=([A-Za-z0-9_-]+)/.exec(window.location.hash)
  if (window.location.hash) {
    await router.replace({ path: route.path, query: route.query, hash: '' }).catch(() => undefined)
    // On a fragment change in an open tab the router records the new address
    // after this listener ran: clean what is left once it is done.
    await new Promise(resolve => setTimeout(resolve, 0))
    if (window.location.hash) {
      const clean = window.location.pathname + window.location.search
      const state = window.history.state ? { ...window.history.state, current: clean } : null
      window.history.replaceState(state, '', clean)
    }
  }
  return match?.[1] ?? ''
}

// The link opened again in this same tab changes only the fragment: the page
// does not reload, so it reads the token and the state again.
async function onHashChange() {
  const next = await takeToken()
  if (next) {
    token.value = next
    errors.name = errors.password = errors.repeat = errors.form = undefined
    await load()
  }
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  token.value = await takeToken()
  await load()
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
})

async function accept() {
  errors.name = errors.password = errors.repeat = errors.form = undefined
  const trimmed = name.value.trim()
  const problem = displayNameProblem(name.value)

  if (problem) {
    errors.name = nameMessage(problem)
  }
  if (mode.value === 'new' && password.value.length < CMS_PASSWORD_MIN) {
    errors.password = t('cms.validation.password', { min: CMS_PASSWORD_MIN })
  }
  if (mode.value === 'new' && repeat.value !== password.value) {
    errors.repeat = t('cms.validation.confirmed')
  }
  if (mode.value === 'existing' && !password.value) {
    errors.password = t('cms.invite.passwordRequired')
  }
  if (errors.name || errors.password || errors.repeat || !info.value) {
    return
  }

  busy.value = true
  try {
    if (mode.value === 'existing') {
      const signedIn = await invitation.signIn(info.value.email, password.value).catch(() => false)
      if (!signedIn) {
        errors.password = t('cms.invite.signInFailed')
        return
      }
      account.value = await invitation.account().catch(() => null)
    }

    await invitation.accept(token.value, trimmed, mode.value === 'new' ? password.value : undefined)
    await finish()
  } catch (error) {
    await onAcceptError(error instanceof CmsInvitationError ? error.reason : 'unavailable', trimmed)
  } finally {
    busy.value = false
  }
}

/** After acceptance: signed in → the access screen; a new account signs in with its password first. */
async function finish() {
  stage.value = 'done'
  if (mode.value === 'new' && info.value) {
    const signedIn = await invitation.signIn(info.value.email, password.value).catch(() => false)
    if (!signedIn) {
      // Accepted, but the sign-in did not go through: the login page leads to the code.
      window.location.assign(signInLink)
      return
    }
  }
  window.location.assign(ACCESS_PATH)
}

async function onAcceptError(reason: CmsInvitationFailure, trimmed: string) {
  if (reason === 'weak_password') {
    errors.password = t('cms.validation.password', { min: CMS_PASSWORD_MIN })
    return
  }
  if (reason === 'name_required') {
    // The server's rule is the page's: what it refuses has a reason here.
    errors.name = nameMessage(displayNameProblem(name.value) ?? 'invalid')
    return
  }
  if (reason === 'account_exists' && info.value) {
    // The account exists now — made by an earlier attempt of this person (a
    // lost answer) or by someone meanwhile. With the password just typed,
    // try it as the person's own account; otherwise ask for the password
    // (also when the session seen at load is gone: the password field returns).
    info.value = { ...info.value, accountExists: true }
    account.value = null
    if (password.value && (await invitation.signIn(info.value.email, password.value).catch(() => false))) {
      account.value = await invitation.account().catch(() => null)
      try {
        await invitation.accept(token.value, trimmed)
        await finish()
        return
      } catch (error) {
        reason = error instanceof CmsInvitationError ? error.reason : 'unavailable'
        if (reason === 'invitation_invalid' && (await toAccessIfMember())) {
          return
        }
        stage.value = stageOf(reason)
        return
      }
    }
    errors.form = t('cms.invite.accountAppeared')
    return
  }
  if (reason === 'invitation_invalid' && (await toAccessIfMember())) {
    return
  }
  stage.value = stageOf(reason)
}

/** «Спробувати ще раз»: an uncertain acceptance is repeated, a failed read is read again. */
async function retry() {
  if (stage.value === 'uncertain' && info.value) {
    stage.value = 'form'
    await accept()
    return
  }
  await load()
}

async function switchAccount() {
  await invitation.signOut().catch(() => undefined)
  account.value = null
  stage.value = info.value && !info.value.accountExists && info.value.siteAccounts ? 'site_accounts' : 'form'
}

const expiresOn = computed(() => info.value
  ? new Intl.DateTimeFormat(locale.value, { day: 'numeric', month: 'long' }).format(new Date(info.value.expiresAt))
  : '')
</script>

<template>
  <AdminAuthLayout
    :title="t(stage === 'form' || stage === 'done' || stage === 'loading' ? 'cms.invite.title' : `cms.invite.${stage}.title`)"
    :caption="settings?.siteName"
  >
    <div class="invite">
      <p
        v-if="stage === 'loading'"
        class="invite__text"
        role="status"
      >
        {{ t('cms.invite.loading') }}
      </p>

      <template v-else-if="stage === 'form' || stage === 'done'">
        <p
          v-if="info"
          class="invite__text invite__role"
        >
          {{ t('cms.invite.role', { role: t(`cms.roles.${info.role}`) }) }}
          <AdminInfoTip
            :label="t('cms.common.roleInfo')"
            :text="t(`cms.roles.about.${info.role}`)"
          />
        </p>
        <form
          class="invite__form"
          novalidate
          @submit.prevent="accept"
        >
          <AdminAlert
            v-if="errors.form"
            tone="info"
            :title="errors.form"
          />
          <AdminInput
            :model-value="info?.email ?? ''"
            :label="t('cms.invite.email')"
            name="email"
            type="email"
            autocomplete="username"
            readonly
          />
          <AdminInput
            v-model="name"
            :label="t('cms.invite.name')"
            :error="errors.name"
            :disabled="busy"
            name="name"
            autocomplete="name"
            :maxlength="CMS_DISPLAY_NAME_MAX"
            required
          />
          <AdminPasswordInput
            v-if="mode !== 'session'"
            v-model="password"
            :label="t(mode === 'new' ? 'cms.invite.newPassword' : 'cms.invite.ownPassword')"
            :hint="errors.password ? undefined : mode === 'new' ? t('cms.validation.passwordHint', { min: CMS_PASSWORD_MIN }) : t('cms.invite.ownPasswordHint')"
            :error="errors.password"
            :disabled="busy"
            name="password"
            :autocomplete="mode === 'new' ? 'new-password' : 'current-password'"
            required
          />
          <AdminPasswordInput
            v-if="mode === 'new'"
            v-model="repeat"
            :label="t('cms.invite.repeatPassword')"
            :error="errors.repeat"
            :disabled="busy"
            name="repeat-password"
            autocomplete="new-password"
            required
          />
          <AdminButton
            class="invite__submit"
            type="submit"
            variant="primary"
            :loading="busy || stage === 'done'"
          >
            {{ t('cms.invite.accept') }}
          </AdminButton>
          <p class="invite__note">
            {{ t('cms.invite.next', { date: expiresOn }) }}
          </p>
        </form>
      </template>

      <template v-else>
        <p class="invite__text">
          {{ t(`cms.invite.${stage}.body`, { email: info?.email ?? '', account: account?.email ?? '' }) }}
        </p>
        <div class="invite__actions">
          <AdminButton
            v-if="stage === 'other_account'"
            variant="primary"
            @click="switchAccount"
          >
            {{ t('cms.invite.other_account.switch') }}
          </AdminButton>
          <AdminButton
            v-if="stage === 'unavailable' || stage === 'uncertain'"
            variant="primary"
            :loading="busy"
            @click="retry"
          >
            {{ t('cms.invite.retry') }}
          </AdminButton>
          <AdminButton
            v-if="(stage === 'no_token' || stage === 'invalid' || stage === 'uncertain') && !account"
            :to="signInLink"
            :variant="stage === 'uncertain' ? 'secondary' : 'primary'"
          >
            {{ t('cms.invite.signIn') }}
          </AdminButton>
          <AdminButton
            to="/"
            variant="secondary"
          >
            {{ t('cms.access.toSite') }}
          </AdminButton>
        </div>
      </template>
    </div>
  </AdminAuthLayout>
</template>

<style scoped>
.invite,
.invite__form {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.invite__text,
.invite__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.invite__role {
  display: flex;
  align-items: center;
  gap: var(--cms-space-1);
}

.invite__form :deep(.invite__submit) {
  width: 100%;
}

.invite__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-2);
}
</style>
