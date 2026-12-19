<script setup lang="ts">
import type { AdminMenuItem } from '../../components/admin/AdminMenu.vue'
import { adminErrorKey } from '../../admin/error-key'
import { useAdminI18n } from '../../admin/useAdminI18n'
import { useAdminToast } from '../../admin/useAdminToast'
import { useAdminValidation } from '../../admin/useAdminValidation'
import { invitationUrl, isLastOwner, useAdminUsers } from '../../admin/useAdminUsers'
import { CMS_ROLES, type CmsRole } from '../../types/auth'
import type { CmsInvitationLink, CmsTeamRow } from '../../types/users'

/**
 * The team (015, MASTER_PLAN C-133): the owner invites people with a link,
 * opens access with the code the person reads out, changes roles, suspends
 * and removes access. Owner only; the database checks every action itself.
 */
definePageMeta({
  layout: false,
  middleware: ['cms-auth'],
})

const { t, locale } = useAdminI18n()
const { can } = usePermissions()
const { toast } = useAdminToast()
const { all, required, email: emailRule } = useAdminValidation()
const emailCheck = all(required(), emailRule())
const allowed = computed(() => can('users.manage'))
const team = useAdminUsers(allowed)
await team.ready

const roleOptions = computed(() => CMS_ROLES.map(role => ({ value: role, label: t(`cms.roles.${role}`) })))
const roleChoices = computed(() => CMS_ROLES.map(role => ({
  value: role,
  label: `${t(`cms.roles.${role}`)} — ${t(`cms.users.roleHint.${role}`)}`,
})))

/** «19 груд.»: invitations live 7 days, the year adds nothing. */
function formatDate(value: string | null, month: 'short' | 'long' = 'short'): string {
  return value
    ? new Intl.DateTimeFormat(locale.value, { day: 'numeric', month }).format(new Date(value))
    : ''
}

/** The line above the table; parts with zero are left out. */
const summaryLine = computed(() => {
  const { active, pending, invited } = team.summary.value
  return [
    t('cms.users.summary.active', { count: active }),
    pending ? t('cms.users.summary.pending', { count: pending }) : '',
    invited ? t('cms.users.summary.invited', { count: invited }) : '',
  ].filter(Boolean).join(' · ')
})

function nameOf(row: CmsTeamRow): string {
  return row.displayName ?? row.email
}

function statusText(row: CmsTeamRow): string {
  if (row.status === 'invited') {
    return t('cms.users.status.invited', { date: formatDate(row.expiresAt) })
  }
  return t(`cms.users.status.${row.status}`)
}

function fail(cause: unknown) {
  toast(t(adminErrorKey(cause)), { tone: 'error' })
}

// Invite and new link -------------------------------------------------------------------

const inviteOpen = ref(false)
const inviteEmail = ref('')
const inviteRole = ref<CmsRole | null>('editor')
const inviteError = ref('')
const inviting = ref(false)
/** The link just made; shown once, in the same dialog. */
const created = ref<(CmsInvitationLink & { email: string, renewed: boolean }) | null>(null)
const copied = ref(false)

function openInvite() {
  inviteEmail.value = ''
  inviteRole.value = 'editor'
  inviteError.value = ''
  created.value = null
  copied.value = false
  inviteOpen.value = true
}

async function submitInvite() {
  const email = inviteEmail.value.trim()
  const checked = emailCheck(email)
  inviteError.value = ''

  if (checked !== true) {
    inviteError.value = checked
    return
  }

  inviting.value = true
  try {
    const link = await team.invite(email, inviteRole.value ?? 'editor')
    created.value = { ...link, email: email.toLowerCase(), renewed: false }
  } catch (cause) {
    inviteError.value = t(adminErrorKey(cause))
  } finally {
    inviting.value = false
  }
}

const createdUrl = computed(() => (created.value && import.meta.client ? invitationUrl(window.location.origin, created.value.token) : ''))

async function copyLink() {
  try {
    await navigator.clipboard.writeText(createdUrl.value)
    copied.value = true
  } catch {
    // Clipboard refused (permissions): the field stays selectable for a manual copy.
    copied.value = false
    toast(t('cms.users.invite.copyFailed'), { tone: 'error' })
  }
}

function selectLink(event: FocusEvent) {
  (event.target as HTMLInputElement | null)?.select()
}

// Confirmations ---------------------------------------------------------------------------

type Confirmation = 'renew' | 'cancel' | 'reject' | 'disable' | 'remove' | 'owner'

const confirming = ref<{ kind: Confirmation, row: CmsTeamRow, role?: CmsRole } | null>(null)
const confirmBusy = ref(false)

const confirmText = computed(() => {
  const current = confirming.value
  if (!current) {
    return { title: '', body: '', action: '' }
  }
  const name = nameOf(current.row)
  return {
    title: t(`cms.users.confirm.${current.kind}.title`, { name }),
    body: t(`cms.users.confirm.${current.kind}.body`, {
      name,
      from: t(`cms.roles.${current.row.role}`),
      to: current.role ? t(`cms.roles.${current.role}`) : '',
    }),
    action: t(`cms.users.confirm.${current.kind}.action`),
  }
})

const confirmDanger = computed(() => ['cancel', 'reject', 'disable', 'remove'].includes(confirming.value?.kind ?? ''))

async function runConfirmed() {
  const current = confirming.value
  if (!current) {
    return
  }

  confirmBusy.value = true
  try {
    switch (current.kind) {
      case 'renew': {
        const link = await team.renewInvitation(current.row.id)
        confirming.value = null
        inviteError.value = ''
        copied.value = false
        created.value = { ...link, email: current.row.email, renewed: true }
        inviteOpen.value = true
        return
      }
      case 'cancel':
        await team.cancelInvitation(current.row.id)
        toast(t('cms.users.done.cancel'), { tone: 'success' })
        break
      case 'reject':
        await team.reject(current.row.id)
        toast(t('cms.users.done.reject'), { tone: 'success' })
        break
      case 'disable':
        await team.setStatus(current.row.id, 'disabled')
        toast(t('cms.users.done.disable', { name: nameOf(current.row) }), { tone: 'success' })
        break
      case 'remove':
        await team.remove(current.row.id)
        toast(t('cms.users.done.remove', { name: nameOf(current.row) }), { tone: 'success' })
        break
      case 'owner':
        await team.setRole(current.row.id, current.role ?? 'owner')
        toast(t('cms.users.done.role', { name: nameOf(current.row) }), { tone: 'success' })
        break
    }
    confirming.value = null
  } catch (cause) {
    confirming.value = null
    fail(cause)
  } finally {
    confirmBusy.value = false
  }
}

// Row actions -----------------------------------------------------------------------------

function menuItems(row: CmsTeamRow, rows: CmsTeamRow[]): AdminMenuItem[] {
  if (row.kind === 'invitation') {
    return [
      { key: 'renew', label: t('cms.users.menu.renew'), icon: 'lucide:link' },
      { key: 'cancel', label: t('cms.users.menu.cancel'), icon: 'lucide:x', danger: true },
    ]
  }
  if (row.status === 'pending') {
    return [{ key: 'reject', label: t('cms.users.menu.reject'), icon: 'lucide:x', danger: true }]
  }
  const last = isLastOwner(row, rows)
  return [
    row.status === 'disabled'
      ? { key: 'enable', label: t('cms.users.menu.enable'), icon: 'lucide:rotate-ccw' }
      : { key: 'disable', label: t('cms.users.menu.disable'), icon: 'lucide:pause', disabled: last },
    { key: 'remove', label: t('cms.users.menu.remove'), icon: 'lucide:user-minus', danger: true, disabled: last },
  ]
}

/** A new link: for an expired invitation at once — the old link already does not work (U-1). */
const renewingId = ref<string | null>(null)

async function renewNow(row: CmsTeamRow) {
  renewingId.value = row.id
  try {
    const link = await team.renewInvitation(row.id)
    inviteError.value = ''
    copied.value = false
    created.value = { ...link, email: row.email, renewed: false }
    inviteOpen.value = true
  } catch (cause) {
    fail(cause)
  } finally {
    renewingId.value = null
  }
}

async function onMenu(row: CmsTeamRow, key: string) {
  if (key === 'renew' && row.status === 'expired') {
    await renewNow(row)
    return
  }
  if (key === 'enable') {
    try {
      await team.setStatus(row.id, 'active')
      toast(t('cms.users.done.enable', { name: nameOf(row) }), { tone: 'success' })
    } catch (cause) {
      fail(cause)
    }
    return
  }
  confirming.value = { kind: key as Confirmation, row }
}

async function onRole(row: CmsTeamRow, next: CmsRole | null) {
  if (!next || next === row.role) {
    return
  }
  // Becoming or stopping to be an owner changes who manages the team: confirm.
  if (next === 'owner' || row.role === 'owner') {
    confirming.value = { kind: 'owner', row, role: next }
    return
  }
  try {
    await team.setRole(row.id, next)
    toast(t('cms.users.done.role', { name: nameOf(row) }), { tone: 'success' })
  } catch (cause) {
    fail(cause)
  }
}

// Open access -----------------------------------------------------------------------------

const approving = ref<CmsTeamRow | null>(null)
const approveRole = ref<CmsRole | null>('editor')
const approveCode = ref('')
const approveError = ref('')
const approveBusy = ref(false)

function openApprove(row: CmsTeamRow) {
  approving.value = row
  approveRole.value = row.role
  approveCode.value = ''
  approveError.value = ''
}

async function submitApprove() {
  const row = approving.value
  const code = approveCode.value.replace(/\D/g, '')
  approveError.value = ''

  if (!row) {
    return
  }
  if (code.length !== 6) {
    approveError.value = t('cms.users.approve.codeFormat')
    return
  }

  approveBusy.value = true
  try {
    const result = await team.approve(row.id, approveRole.value ?? row.role, code)
    if (result === 'approved') {
      approving.value = null
      toast(t('cms.users.done.approve', { name: nameOf(row) }), { tone: 'success' })
    } else {
      approveCode.value = ''
      approveError.value = t(result === 'code_changed' ? 'cms.users.approve.codeChanged' : 'cms.users.approve.codeWrong')
    }
  } catch (cause) {
    approveError.value = t(adminErrorKey(cause))
  } finally {
    approveBusy.value = false
  }
}
</script>

<template>
  <AdminShell :title="t('cms.users.title')">
    <AdminAlert
      v-if="!allowed"
      tone="info"
      :title="t('cms.users.ownerOnly')"
    />

    <template v-else>
      <div class="users__bar">
        <p class="users__summary">
          {{ summaryLine }}
        </p>
        <AdminButton
          variant="primary"
          size="sm"
          @click="openInvite"
        >
          <Icon
            name="lucide:user-plus"
            aria-hidden="true"
          />
          {{ t('cms.users.invite.open') }}
        </AdminButton>
      </div>

      <AdminAlert
        v-if="team.error.value"
        tone="danger"
        :title="t(adminErrorKey(team.error.value))"
      >
        <AdminButton
          variant="secondary"
          size="sm"
          @click="team.refresh()"
        >
          {{ t('cms.users.retry') }}
        </AdminButton>
      </AdminAlert>

      <div
        v-else
        class="users__table"
        role="table"
        :aria-label="t('cms.users.title')"
      >
        <div
          class="users__row users__row--head"
          role="row"
        >
          <span role="columnheader">{{ t('cms.users.columns.member') }}</span>
          <span role="columnheader">{{ t('cms.users.columns.role') }}</span>
          <span role="columnheader">{{ t('cms.users.columns.status') }}</span>
          <span
            role="columnheader"
            class="users__visually-hidden"
          >{{ t('cms.users.columns.actions') }}</span>
        </div>

        <div
          v-for="row in team.rows.value"
          :key="`${row.kind}:${row.id}`"
          class="users__row"
          :class="{ 'users__row--pending': row.status === 'pending' }"
          role="row"
        >
          <span
            class="users__member"
            role="cell"
          >
            <span class="users__name">
              {{ nameOf(row) }}
              <span
                v-if="row.isSelf"
                class="users__self"
              >{{ t('cms.users.you') }}</span>
            </span>
            <span
              v-if="row.displayName"
              class="users__email"
            >{{ row.email }}</span>
          </span>

          <span
            class="users__role"
            role="cell"
          >
            <AdminSelect
              v-if="row.kind === 'member' && row.status !== 'pending' && !row.isSelf && !isLastOwner(row, team.rows.value)"
              :model-value="row.role"
              :options="roleOptions"
              :label="t('cms.users.columns.role')"
              label-placement="hidden"
              size="sm"
              @update:model-value="value => onRole(row, value as CmsRole | null)"
            />
            <span v-else>{{ t(`cms.roles.${row.role}`) }}</span>
          </span>

          <span
            class="users__status"
            :class="`users__status--${row.status}`"
            role="cell"
          >{{ statusText(row) }}</span>

          <span
            class="users__actions"
            role="cell"
          >
            <AdminButton
              v-if="row.status === 'pending'"
              variant="primary"
              size="xs"
              @click="openApprove(row)"
            >
              {{ t('cms.users.approve.open') }}
            </AdminButton>
            <AdminButton
              v-else-if="row.status === 'expired'"
              variant="secondary"
              size="xs"
              :loading="renewingId === row.id"
              @click="renewNow(row)"
            >
              {{ t('cms.users.menu.renew') }}
            </AdminButton>
            <AdminMenu
              v-if="!row.isSelf"
              :label="t('cms.users.menu.label', { name: nameOf(row) })"
              :items="menuItems(row, team.rows.value)"
              @select="key => onMenu(row, key)"
            />
          </span>
        </div>

        <p
          v-if="team.rows.value.length <= 1"
          class="users__empty"
        >
          {{ t('cms.users.empty') }}
        </p>
      </div>
    </template>

    <!-- Invite; the new link is shown in the same dialog -->
    <AdminDialog
      v-model:open="inviteOpen"
      :title="created ? t(created.renewed ? 'cms.users.invite.renewedTitle' : 'cms.users.invite.createdTitle') : t('cms.users.invite.title')"
      :persistent="inviting"
    >
      <form
        v-if="!created"
        id="users-invite"
        class="users__form"
        novalidate
        @submit.prevent="submitInvite"
      >
        <AdminInput
          v-model="inviteEmail"
          :label="t('cms.users.invite.email')"
          :error="inviteError || undefined"
          :disabled="inviting"
          type="email"
          name="email"
          autocomplete="off"
          required
        />
        <fieldset class="users__roles">
          <legend>{{ t('cms.users.invite.role') }}</legend>
          <AdminRadioGroup
            v-model="inviteRole"
            :options="roleChoices"
            :label="t('cms.users.invite.role')"
            :disabled="inviting"
          />
        </fieldset>
        <AdminAlert
          v-if="inviteRole === 'owner'"
          tone="warning"
          :title="t('cms.users.ownerWarning')"
        />
        <p class="users__note">
          {{ t('cms.users.invite.how') }}
        </p>
      </form>

      <div
        v-else
        class="users__form"
      >
        <p class="users__for">
          {{ t('cms.users.invite.for', { email: created.email }) }}
        </p>
        <AdminAlert
          v-if="created.renewed"
          tone="warning"
          :title="t('cms.users.invite.oldLinkGone')"
        />
        <div class="users__link">
          <AdminInput
            :model-value="createdUrl"
            :label="t('cms.users.invite.link')"
            readonly
            name="invite-link"
            @focus="selectLink"
          />
          <AdminButton
            variant="primary"
            size="md"
            @click="copyLink"
          >
            <Icon
              :name="copied ? 'lucide:check' : 'lucide:copy'"
              aria-hidden="true"
            />
            {{ copied ? t('cms.users.invite.copied') : t('cms.users.invite.copy') }}
          </AdminButton>
        </div>
        <p class="users__note">
          {{ t('cms.users.invite.next', { date: formatDate(created.expiresAt, 'long') }) }}
        </p>
        <p class="users__note">
          {{ t('cms.users.invite.nextSteps') }}
        </p>
      </div>

      <template #footer>
        <template v-if="!created">
          <AdminButton
            variant="secondary"
            :disabled="inviting"
            @click="inviteOpen = false"
          >
            {{ t('cms.common.cancel') }}
          </AdminButton>
          <AdminButton
            variant="primary"
            type="submit"
            form="users-invite"
            :loading="inviting"
          >
            {{ t('cms.users.invite.create') }}
          </AdminButton>
        </template>
        <AdminButton
          v-else
          variant="secondary"
          @click="inviteOpen = false"
        >
          {{ t('cms.users.invite.done') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <!-- Open access with the code -->
    <AdminDialog
      :open="approving !== null"
      :title="t('cms.users.approve.title', { name: approving ? nameOf(approving) : '' })"
      :persistent="approveBusy"
      @update:open="value => { if (!value) approving = null }"
    >
      <form
        id="users-approve"
        class="users__form"
        novalidate
        @submit.prevent="submitApprove"
      >
        <p class="users__note">
          {{ t('cms.users.approve.how', { name: approving ? nameOf(approving) : '' }) }}
        </p>
        <AdminInput
          v-model="approveCode"
          :label="t('cms.users.approve.code')"
          :error="approveError || undefined"
          :disabled="approveBusy"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="7"
          required
        />
        <AdminSelect
          v-model="approveRole"
          :options="roleOptions"
          :label="t('cms.users.columns.role')"
          :disabled="approveBusy"
        />
        <AdminAlert
          v-if="approveRole === 'owner'"
          tone="warning"
          :title="t('cms.users.ownerWarning')"
        />
      </form>
      <template #footer>
        <AdminButton
          variant="secondary"
          :disabled="approveBusy"
          @click="approving = null"
        >
          {{ t('cms.common.cancel') }}
        </AdminButton>
        <AdminButton
          variant="primary"
          type="submit"
          form="users-approve"
          :loading="approveBusy"
        >
          {{ t('cms.users.approve.submit') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <!-- Confirmations -->
    <AdminDialog
      :open="confirming !== null"
      :title="confirmText.title"
      :persistent="confirmBusy"
      @update:open="value => { if (!value) confirming = null }"
    >
      <p class="users__note">
        {{ confirmText.body }}
      </p>
      <template #footer>
        <AdminButton
          variant="secondary"
          :disabled="confirmBusy"
          @click="confirming = null"
        >
          {{ t('cms.users.back') }}
        </AdminButton>
        <AdminButton
          :variant="confirmDanger ? 'destructive' : 'primary'"
          :loading="confirmBusy"
          @click="runConfirmed"
        >
          {{ confirmText.action }}
        </AdminButton>
      </template>
    </AdminDialog>
  </AdminShell>
</template>

<style scoped>
.users__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--cms-space-4);
  margin-bottom: var(--cms-space-4);
}

.users__summary {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.users__bar :deep(.admin-button) {
  gap: var(--cms-space-2);
}

.users__table {
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-md);
  background: var(--cms-card);
}

.users__row {
  display: grid;
  /* A fixed actions column: every row is its own grid, so columns line up only with fixed tracks. */
  grid-template-columns: minmax(0, 2fr) minmax(9rem, 1fr) minmax(9rem, 1.2fr) 11rem;
  align-items: center;
  gap: var(--cms-space-4);
  min-height: calc(var(--cms-control-md) + var(--cms-space-4));
  padding: var(--cms-space-2) var(--cms-space-4);
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  font-size: var(--cms-type-table-size);
  line-height: var(--cms-type-table-line);
}

.users__row--head {
  min-height: 0;
  border-top: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-label-small-size);
  font-weight: var(--cms-type-label-small-weight);
  line-height: var(--cms-type-label-small-line);
}

.users__row--pending {
  background: var(--cms-warning-subtle);
}

.users__member {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.users__name,
.users__email {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.users__name {
  font-weight: var(--cms-type-label-weight);
}

.users__self {
  margin-left: var(--cms-space-1);
  color: var(--cms-text-secondary);
  font-weight: var(--cms-type-body-weight);
}

.users__email {
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.users__status--pending {
  color: var(--cms-warning);
  font-weight: var(--cms-type-label-weight);
}

.users__status--disabled,
.users__status--invited {
  color: var(--cms-text-secondary);
}

.users__status--expired {
  color: var(--cms-destructive-text);
}

.users__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--cms-space-2);
  min-width: 2.5rem;
}

.users__empty {
  margin: 0;
  padding: var(--cms-space-4);
  border-top: var(--cms-border-width) solid var(--cms-border-subtle);
  color: var(--cms-text-secondary);
}

.users__form {
  display: flex;
  flex-direction: column;
  gap: var(--cms-space-4);
}

.users__roles {
  margin: 0;
  padding: 0;
  border: 0;
}

.users__roles legend {
  margin-bottom: var(--cms-space-2);
  font-size: var(--cms-type-label-size);
  font-weight: var(--cms-type-label-weight);
}

.users__link {
  display: flex;
  align-items: flex-end;
  gap: var(--cms-space-2);
}

.users__link > :first-child {
  flex: 1;
}

.users__note {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.users__for {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--cms-type-body-size);
  line-height: var(--cms-type-body-line);
}

.users__visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 720px) {
  .users__row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .users__row--head {
    display: none;
  }

  .users__role,
  .users__status {
    grid-column: 1;
  }
}
</style>
