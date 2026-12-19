<script setup lang="ts">
import { cmsConfig } from '#cms/config'
import { useAdminAccount } from '../../admin/useAdminAccount'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { displayNameProblem, type DisplayNameProblem } from '../../auth/display-name'
import type { PasswordFailure } from '../../data/supabase-auth'
import { CMS_DISPLAY_NAME_MAX, CMS_PASSWORD_MIN } from '../../types/users'

/**
 * «My account» (023, C-137): any active member sees who they are signed in as,
 * changes their name and their password. Email and role are read only (the
 * owner manages roles). Two sections, no cards: a short page.
 */
definePageMeta({
  layout: false,
  middleware: ['cms-auth'],
})

const { t } = useAdminI18n()
const { user } = useCmsAuth()
const account = useAdminAccount()

// The account this page was opened for: every action checks it is still the one signed in.
const openedFor = user.value?.id ?? ''
const email = user.value?.email ?? ''
const siteAccounts = cmsConfig.auth.siteAccounts

// ── Name ─────────────────────────────────────────────────────────────────

const savedName = ref(user.value?.displayName ?? '')
const name = ref(savedName.value)
const nameError = ref('')
const nameNotice = ref<'saved' | null>(null)
const nameFailure = ref('')
const savingName = ref(false)
const nameChanged = computed(() => name.value.trim() !== savedName.value)

watch(name, () => {
  nameNotice.value = null
  nameError.value = ''
})

const NAME_PROBLEMS: Record<DisplayNameProblem, string> = {
  required: 'cms.validation.nameRequired',
  too_long: 'cms.validation.nameTooLong',
  invalid: 'cms.validation.nameInvalid',
}

function nameMessage(problem: DisplayNameProblem): string {
  return t(NAME_PROBLEMS[problem], { max: CMS_DISPLAY_NAME_MAX })
}

async function saveName() {
  if (!nameChanged.value || savingName.value) {
    return
  }

  nameError.value = ''
  nameFailure.value = ''
  nameNotice.value = null

  const problem = displayNameProblem(name.value)

  if (problem) {
    nameError.value = nameMessage(problem)
    focusField('name')
    return
  }

  savingName.value = true

  try {
    const result = await account.saveName(openedFor, name.value)

    if (result.ok) {
      savedName.value = result.name
      name.value = result.name
      // After the watcher on `name` cleared it.
      await nextTick()
      nameNotice.value = 'saved'
      return
    }

    if (result.reason === 'invalid') {
      // The database refused what the page let through: the same rule, so
      // this is about the characters.
      nameError.value = nameMessage(displayNameProblem(name.value) ?? 'invalid')
      focusField('name')
    } else {
      nameFailure.value = t(`cms.account.failure.${result.reason}`)
    }
  } finally {
    savingName.value = false
  }
}

// ── Password ─────────────────────────────────────────────────────────────

const passwordOpen = ref(false)
const current = ref('')
const next = ref('')
const repeat = ref('')
const passwordErrors = reactive<{ current?: string, next?: string, repeat?: string }>({})
const passwordFailure = ref('')
const passwordNotice = ref(false)
const changingPassword = ref(false)
const form = useTemplateRef<HTMLFormElement>('passwordForm')
const toggle = useTemplateRef<{ $el?: HTMLElement }>('passwordToggle')

function focusField(fieldName: string) {
  nextTick(() => {
    const scope = fieldName === 'name' ? document : form.value
    scope?.querySelector<HTMLInputElement>(`input[name="${fieldName}"]`)?.focus()
  })
}

function clearPassword() {
  current.value = next.value = repeat.value = ''
  passwordErrors.current = passwordErrors.next = passwordErrors.repeat = undefined
  passwordFailure.value = ''
}

function openPassword() {
  // A new task on the page: the result of the last one is no longer news.
  nameNotice.value = null
  passwordNotice.value = false
  clearPassword()
  passwordOpen.value = true
  focusField('current-password')
}

function closePassword() {
  clearPassword()
  passwordOpen.value = false
  nextTick(() => toggle.value?.$el?.focus())
}

const FIELD_FAILURES: Partial<Record<PasswordFailure, 'current' | 'next'>> = {
  wrong_current: 'current',
  same_password: 'next',
  weak_password: 'next',
}

async function changePassword() {
  if (changingPassword.value) {
    return
  }

  passwordErrors.current = current.value ? undefined : t('cms.account.currentRequired')
  passwordErrors.next = next.value.length >= CMS_PASSWORD_MIN ? undefined : t('cms.validation.password', { min: CMS_PASSWORD_MIN })
  passwordErrors.repeat = repeat.value === next.value ? undefined : t('cms.validation.confirmed')
  passwordFailure.value = ''
  passwordNotice.value = false

  const firstError = passwordErrors.current ? 'current-password' : passwordErrors.next ? 'new-password' : passwordErrors.repeat ? 'repeat-password' : null

  if (firstError) {
    focusField(firstError)
    return
  }

  changingPassword.value = true

  try {
    const result = await account.changePassword(openedFor, email, current.value, next.value)

    if (result.ok) {
      closePassword()
      passwordNotice.value = true
      return
    }

    const field = FIELD_FAILURES[result.reason]

    if (field) {
      passwordErrors[field] = t(`cms.account.password.failure.${result.reason}`)
      focusField(field === 'current' ? 'current-password' : 'new-password')
    } else {
      passwordFailure.value = t(`cms.account.password.failure.${result.reason}`)
    }
  } finally {
    changingPassword.value = false
  }
}

const role = computed(() => user.value?.role ?? null)
</script>

<template>
  <AdminShell :title="t('cms.account.title')">
    <div class="account">
      <section
        class="account__section"
        aria-labelledby="account-profile"
      >
        <h2
          id="account-profile"
          class="account__heading"
        >
          {{ t('cms.account.profile') }}
        </h2>
        <AdminAlert
          v-if="nameNotice === 'saved'"
          tone="success"
          :title="t('cms.account.nameSaved')"
          dismissible
          @dismiss="nameNotice = null"
        />
        <AdminAlert
          v-if="nameFailure"
          tone="danger"
          :title="nameFailure"
        />
        <form
          class="account__form"
          novalidate
          @submit.prevent="saveName"
        >
          <AdminInput
            v-model="name"
            :label="t('cms.account.name')"
            :error="nameError"
            :disabled="savingName"
            name="name"
            autocomplete="name"
            :maxlength="CMS_DISPLAY_NAME_MAX"
            required
          />
          <dl class="account__facts">
            <div class="account__fact">
              <dt>{{ t('cms.account.email') }}</dt>
              <dd>{{ email }}</dd>
            </div>
            <div class="account__fact">
              <dt>{{ t('cms.account.role') }}</dt>
              <dd
                v-if="role"
                class="account__role"
              >
                {{ t(`cms.roles.${role}`) }}
                <AdminInfoTip
                  :label="t('cms.common.roleInfo')"
                  :text="t(`cms.roles.about.${role}`)"
                />
              </dd>
            </div>
          </dl>
          <AdminButton
            class="account__submit"
            type="submit"
            variant="primary"
            :disabled="!nameChanged"
            :loading="savingName"
          >
            {{ t('cms.account.saveName') }}
          </AdminButton>
        </form>
      </section>

      <section
        class="account__section"
        aria-labelledby="account-security"
      >
        <h2
          id="account-security"
          class="account__heading"
        >
          {{ t('cms.account.security') }}
        </h2>
        <AdminAlert
          v-if="passwordNotice"
          tone="success"
          :title="t('cms.account.password.changed')"
          dismissible
          @dismiss="passwordNotice = false"
        />

        <div
          v-if="!passwordOpen"
          class="account__row"
        >
          <span class="account__row-label">{{ t('cms.account.password.label') }}</span>
          <AdminButton
            ref="passwordToggle"
            variant="secondary"
            size="sm"
            aria-controls="account-password-form"
            :aria-expanded="false"
            @click="openPassword"
          >
            {{ t('cms.account.password.change') }}
          </AdminButton>
        </div>

        <form
          v-else
          id="account-password-form"
          ref="passwordForm"
          class="account__form"
          novalidate
          @submit.prevent="changePassword"
        >
          <AdminAlert
            v-if="passwordFailure"
            tone="danger"
            :title="passwordFailure"
          />
          <!-- For password managers: the account this password belongs to. -->
          <input
            class="account__username"
            type="email"
            name="username"
            autocomplete="username"
            :value="email"
            readonly
            tabindex="-1"
            aria-hidden="true"
          >
          <AdminPasswordInput
            v-model="current"
            :label="t('cms.account.password.current')"
            :error="passwordErrors.current"
            :disabled="changingPassword"
            name="current-password"
            autocomplete="current-password"
            required
          />
          <AdminPasswordInput
            v-model="next"
            :label="t('cms.account.password.new')"
            :hint="passwordErrors.next ? undefined : t('cms.validation.passwordHint', { min: CMS_PASSWORD_MIN })"
            :error="passwordErrors.next"
            :disabled="changingPassword"
            name="new-password"
            autocomplete="new-password"
            required
          />
          <AdminPasswordInput
            v-model="repeat"
            :label="t('cms.account.password.repeat')"
            :error="passwordErrors.repeat"
            :disabled="changingPassword"
            name="repeat-password"
            autocomplete="new-password"
            required
          />
          <p
            v-if="siteAccounts"
            class="account__note"
          >
            {{ t('cms.account.password.siteNote') }}
          </p>
          <div class="account__actions">
            <AdminButton
              type="submit"
              variant="primary"
              :loading="changingPassword"
            >
              {{ t('cms.account.password.submit') }}
            </AdminButton>
            <AdminButton
              variant="secondary"
              :disabled="changingPassword"
              @click="closePassword"
            >
              {{ t('cms.common.cancel') }}
            </AdminButton>
          </div>
        </form>
      </section>
    </div>
  </AdminShell>
</template>

<style scoped>
.account {
  display: flex;
  flex-direction: column;
  max-width: 36rem;
}

.account__section {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
  padding-block: var(--cms-space-5);
}

.account__section:first-child {
  padding-top: 0;
}

.account__section + .account__section {
  border-top: var(--cms-border-width) solid var(--cms-border);
}

.account__heading {
  margin: 0;
  font-size: var(--cms-type-h3-size);
  font-weight: var(--cms-type-h3-weight);
  line-height: var(--cms-type-h3-line);
}

.account__form {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.account__facts {
  display: grid;
  gap: var(--cms-space-2);
  margin: 0;
}

.account__fact {
  display: grid;
  grid-template-columns: minmax(7rem, 9rem) minmax(0, 1fr);
  gap: var(--cms-space-3);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.account__fact dt {
  color: var(--cms-text-secondary);
}

.account__fact dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.account__role {
  display: flex;
  align-items: center;
  gap: var(--cms-space-1);
}

.account__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-3);
}

.account__row-label {
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.account__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-helper-size);
  line-height: var(--cms-type-helper-line);
}

.account__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-2);
}

.account__form :deep(.account__submit) {
  align-self: flex-start;
}

.account__username {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  opacity: 0;
  pointer-events: none;
}

@media (max-width: 600px) {
  .account__fact {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
}
</style>
