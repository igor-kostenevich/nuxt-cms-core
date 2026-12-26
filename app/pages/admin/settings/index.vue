<script setup lang="ts">
import { adminErrorKey } from '../../../admin/error-key'
import { displayName } from '../../../admin/languages'
import {
  addUnconfirmed,
  afterConflict,
  fromEditState,
  fromSnapshot,
  hasUnsavedChanges,
  toSave,
  toSnapshot,
  type SettingsFormValues,
  type SettingsSnapshot,
} from '../../../admin/settings-form'
import { normalizeSocialUrl } from '../../../admin/social-links'
import { useAdminI18n } from '../../../admin/useAdminI18n'
import { useAdminLanguages } from '../../../admin/useAdminLanguages'
import { useAdminSettings } from '../../../admin/useAdminSettings'
import { useAdminSiteAccess } from '../../../admin/useAdminSiteAccess'
import { useAdminToast } from '../../../admin/useAdminToast'
import { useAdminUnsavedGuard } from '../../../admin/useAdminUnsavedGuard'
import { useAdminValidation } from '../../../admin/useAdminValidation'
import { CmsDataError } from '../../../data/errors'
import type { CmsMedia } from '../../../types/media'
import { CMS_SOCIAL_NETWORKS, type CmsSocialNetwork, type SiteSettingsEditState } from '../../../types/settings'

definePageMeta({
  // The Client Project's layouts frame the site, not the admin.
  layout: false,
  middleware: ['cms-auth'],
})

// Settings (024, C-130, C-135, C-139): one page, one Save for every field —
// the name, the logo, the contacts and the address with their translations,
// the social links. The owner's analytics switch applies at once, apart from
// the form. Saving never writes over settings changed elsewhere since the
// page loaded them (the revision); unsaved changes are not lost without a
// question (useAdminUnsavedGuard).
const { t, locale: adminLocale } = useAdminI18n()
const { can } = usePermissions()
const rules = useAdminValidation()
const toasts = useAdminToast()
const settings = useAdminSettings()
const { languages, ready: languagesReady, reload: reloadLanguages } = useAdminLanguages()

await Promise.all([settings.ready, languagesReady])

const allowed = computed(() => can('settings.update'))
const otherLanguages = computed(() => languages.value
  .filter(language => !language.isDefault)
  .map(language => ({ code: language.code, label: displayName(language.code, adminLocale.value) ?? language.nativeName })))
const otherLocales = () => otherLanguages.value.map(language => language.code)
/** The site's main language, named in the admin's language: its texts fill what a translation leaves empty. */
const defaultLanguage = computed(() => {
  const language = languages.value.find(item => item.isDefault)
  return language ? displayName(language.code, adminLocale.value) ?? language.nativeName : ''
})
/** A field that has translations says which language it is in (C-82). */
function inDefaultLanguage(label: string): string {
  return otherLanguages.value.length > 0 && defaultLanguage.value
    ? t('cms.settings.inLanguage', { field: label, language: defaultLanguage.value })
    : label
}

// ── Form state ───────────────────────────────────────────────────────────

const form = ref<SettingsFormValues | null>(null)
const loaded = shallowRef<SettingsSnapshot | null>(null)
const revision = ref(0)
/** Media of the logo choices made here, for the preview (the stored one comes with the state). */
const logoMedia = shallowRef<CmsMedia | null>(null)
const storedLogo = shallowRef<{ id: string | null, media: CmsMedia | null }>({ id: null, media: null })

function load(state: SiteSettingsEditState) {
  form.value = fromEditState(state, otherLocales())
  loaded.value = toSnapshot(form.value)
  revision.value = state.revision
  storedLogo.value = { id: state.logoMediaId, media: state.logo }
  logoMedia.value = null
  analyticsEnabled.value = state.analyticsEnabled
  unconfirmed.value = []
  logoError.value = ''
  clearErrors()
}

/**
 * What the saves sent whose answer never came (S8): any of them may be stored
 * already. Until a read or a save settles them, the loaded values may be
 * outdated: the form counts as unsaved, «Cancel» reads the stored settings,
 * and a refusal as «changed elsewhere» may be one of these saves.
 */
const unconfirmed = shallowRef<SettingsSnapshot[]>([])

const dirty = computed(() => Boolean(form.value && loaded.value && hasUnsavedChanges(form.value, loaded.value, unconfirmed.value)))

// ── Unsaved changes and the session (023) ────────────────────────────────

/** The session ended or changed: the form waits for the same account to sign in again. */
const paused = ref(false)

/** Back to the values loaded (leaving without saving). */
function discard() {
  if (loaded.value) {
    form.value = fromSnapshot(loaded.value)
    logoMedia.value = null
    logoError.value = ''
    clearErrors()
    stale.value = false
    failure.value = ''
  }
}

/**
 * «Cancel»: back to the values loaded, unless they are known to be outdated
 * (S7) or a save may have gone through unseen (S8). Then they would pass for
 * the stored ones, so the stored ones are read instead.
 */
async function cancel() {
  if (stale.value || unconfirmed.value.length > 0) {
    await loadFresh()
  } else {
    discard()
  }
}

const guard = useAdminUnsavedGuard({
  hasUnsavedWork: () => dirty.value,
  suspend: () => {
    paused.value = true
  },
  resume: () => {
    paused.value = false

    // A request the expired session lost before the tab paused: signed in again, it no longer applies.
    if (failureFromSession) {
      failure.value = ''
      failureFromSession = false
    }
  },
  discard,
})

// ── Errors ───────────────────────────────────────────────────────────────

const errors = reactive<Record<string, string | undefined>>({})
/** After the first Save, a field is checked again when it loses focus. */
const submitted = ref(false)
const failure = ref('')
/** The failure is the session's (refused token), not the form's. */
let failureFromSession = false
/** Saved elsewhere meanwhile (S7): nothing was written, the form keeps the changes. */
const stale = ref(false)
const translationsOpen = reactive({ siteName: false, address: false })

function clearErrors() {
  for (const key of Object.keys(errors)) {
    Reflect.deleteProperty(errors, key)
  }

  submitted.value = false
}

const ADDRESS_MAX = 1000

function check(field: 'siteName' | 'contactEmail' | 'contactPhone' | 'address') {
  const values = form.value

  if (!values) {
    return
  }

  const verdict = field === 'siteName'
    ? rules.required()(values.siteName)
    : field === 'contactEmail'
      ? rules.email()(values.contactEmail)
      : field === 'contactPhone'
        ? rules.phone()(values.contactPhone)
        : values.address.trim().length <= ADDRESS_MAX || t('cms.settings.addressTooLong', { max: ADDRESS_MAX })

  errors[field] = verdict === true ? undefined : verdict
}

function checkTranslation(code: string) {
  const row = form.value?.translations[code]
  errors[`address.${code}`] = row && row.address.trim().length > ADDRESS_MAX
    ? t('cms.settings.addressTooLong', { max: ADDRESS_MAX })
    : undefined
}

/**
 * A link is normalized when it loses focus: `instagram.com/x` becomes
 * `https://instagram.com/x`. An empty row is no link: nothing to save or fix.
 */
function checkSocial(network: CmsSocialNetwork) {
  const row = form.value?.social.find(item => item.network === network)

  if (!row) {
    return
  }

  const result = normalizeSocialUrl(network, row.url)

  if (result.ok) {
    row.url = result.url
  }

  errors[`social.${network}`] = result.ok || result.problem === 'empty'
    ? undefined
    : t(`cms.settings.social.errors.${result.problem}`, { network: t(`cms.settings.social.networks.${network}`) })
}

function blur(field: 'siteName' | 'contactEmail' | 'contactPhone' | 'address') {
  if (submitted.value) {
    check(field)
  }
}

function validate(): boolean {
  const values = form.value

  if (!values) {
    return false
  }

  submitted.value = true
  check('siteName')
  check('contactEmail')
  check('contactPhone')
  check('address')
  Object.keys(values.translations).forEach(checkTranslation)
  values.social.forEach(row => checkSocial(row.network))

  return !Object.values(errors).some(Boolean)
}

/** The first field with an error, in the order of the page; a folded translation opens first. */
async function focusFirstError() {
  const values = form.value

  if (!values) {
    return
  }

  const order = [
    ['siteName', 'siteName'],
    ['contactEmail', 'contactEmail'],
    ['contactPhone', 'contactPhone'],
    ['address', 'address'],
    ...Object.keys(values.translations).map(code => [`address.${code}`, `address-${code}`]),
    ...values.social.map(row => [`social.${row.network}`, `social-${row.network}`]),
  ]
  const first = order.find(([key]) => errors[key!])

  if (!first) {
    return
  }

  if (first[0]!.startsWith('address.')) {
    translationsOpen.address = true
  }

  await nextTick()
  document.querySelector<HTMLElement>(`.settings [name="${first[1]}"]`)?.focus()
}

// ── Logo ─────────────────────────────────────────────────────────────────

const pickerOpen = ref(false)
const logoError = ref('')

const currentLogo = computed(() => {
  const id = form.value?.logoMediaId ?? null

  if (!id) {
    return { id: null, media: null, gone: false }
  }

  if (logoMedia.value?.id === id) {
    return { id, media: logoMedia.value, gone: false }
  }

  // The stored id, its file deleted from the library meanwhile.
  const media = storedLogo.value.id === id ? storedLogo.value.media : null
  return { id, media, gone: media === null }
})

function onPickLogo(media: CmsMedia) {
  if (form.value) {
    form.value.logoMediaId = media.id
    logoMedia.value = media
    logoError.value = ''
  }
}

function removeLogo() {
  if (form.value) {
    form.value.logoMediaId = null
    logoError.value = ''
  }
}

// ── Social links ─────────────────────────────────────────────────────────

const usedNetworks = computed(() => new Set(form.value?.social.map(row => row.network) ?? []))
const networkItems = computed(() => CMS_SOCIAL_NETWORKS.map(network => ({
  key: network,
  label: t(`cms.settings.social.networks.${network}`),
  disabled: usedNetworks.value.has(network),
})))

async function addSocial(key: string) {
  const network = CMS_SOCIAL_NETWORKS.find(item => item === key)

  if (!form.value || !network || usedNetworks.value.has(network)) {
    return
  }

  form.value.social.push({ network, url: '' })
  await nextTick()
  document.querySelector<HTMLElement>(`.settings [name="social-${network}"]`)?.focus()
}

function removeSocial(network: CmsSocialNetwork) {
  if (form.value) {
    form.value.social = form.value.social.filter(row => row.network !== network)
    errors[`social.${network}`] = undefined
  }
}

// ── Save ─────────────────────────────────────────────────────────────────

const saving = ref(false)
/** The chosen logo is gone (not_found): its button takes the focus after the save. */
let focusLogoAfterSave = false

/** The form now shows what is stored: normalized values over the new revision. */
function settle(snapshot: SettingsSnapshot, nextRevision: number) {
  loaded.value = snapshot
  form.value = fromSnapshot(snapshot)
  revision.value = nextRevision
  storedLogo.value = {
    id: snapshot.logoMediaId,
    media: currentLogo.value.media,
  }
  stale.value = false
  failure.value = ''
  unconfirmed.value = []
}

async function onSubmit() {
  if (!form.value || !loaded.value || saving.value || paused.value) {
    return
  }

  failure.value = ''
  failureFromSession = false
  logoError.value = ''

  if (!validate()) {
    failure.value = t('cms.settings.invalid')
    await focusFirstError()
    return
  }

  saving.value = true

  try {
    await persist(toSnapshot(form.value))
  } finally {
    saving.value = false
  }

  if (focusLogoAfterSave) {
    focusLogoAfterSave = false
    await nextTick()
    document.querySelector<HTMLElement>('.settings__logo-change')?.focus()
  }
}

/** Saves the form (fields are locked meanwhile) over the loaded values and revision. */
async function persist(sent: SettingsSnapshot) {
  try {
    const saved = await settings.save(toSave(form.value!, loaded.value!, revision.value))
    settle(sent, saved)
    toasts.toast(t('cms.settings.savedToast'), { tone: 'success' })
    // The site name in the sidebar; best effort, not a failed save.
    void settings.refreshSite()
  } catch (cause) {
    await onSaveFailed(cause, sent)
  }
}

async function onSaveFailed(cause: unknown, sent: SettingsSnapshot) {
  const code = cause instanceof CmsDataError ? cause.code : 'unknown'

  // No answer: the save may be stored already (S8) — also while the tab is
  // paused, so the form still knows it after the person signs in again.
  if (code === 'unknown') {
    unconfirmed.value = addUnconfirmed(unconfirmed.value, sent)
  }

  // The tab waits for a sign-in (023): the dialog says what happened, the form keeps its changes.
  if (paused.value) {
    return
  }

  if (code === 'changed') {
    // Saved elsewhere, or already saved by this very form (a lost answer):
    // the stored settings decide (S7, S8).
    let fresh: SiteSettingsEditState

    try {
      fresh = await settings.reload()
    } catch {
      failure.value = t('cms.settings.offline')
      return
    }

    const stored = toSnapshot(fromEditState(fresh, otherLocales()))
    const outcome = afterConflict(stored, sent, unconfirmed.value)

    if (outcome === 'saved') {
      storedLogo.value = { id: fresh.logoMediaId, media: fresh.logo }
      settle(sent, fresh.revision)
      toasts.toast(t('cms.settings.savedToast'), { tone: 'success' })
      void settings.refreshSite()
    } else if (outcome === 'retry') {
      // An earlier save went through after all, its answer lost; nobody
      // else changed anything since. This save goes on from there, once
      // (the list is emptied, so a second refusal is S7).
      unconfirmed.value = []
      loaded.value = stored
      revision.value = fresh.revision
      storedLogo.value = { id: fresh.logoMediaId, media: fresh.logo }
      await persist(sent)
    } else {
      stale.value = true
    }

    return
  }

  if (code === 'not_found') {
    logoError.value = t('cms.settings.logo.gone')
    // The logo button is disabled while saving: focused once the save ends (onSubmit).
    focusLogoAfterSave = true
    return
  }

  if (code === 'permission_denied') {
    failure.value = t('cms.settings.noPermission')
  } else if (code === 'validation') {
    failure.value = t('cms.settings.invalid')
  } else if (code === 'unknown') {
    failure.value = t('cms.settings.offline')
  } else {
    failure.value = t(adminErrorKey(cause))
    failureFromSession = code === 'auth_rejected'
  }
}

// ── Load the latest (S7) ─────────────────────────────────────────────────

const reloadOpen = ref(false)
const reloading = ref(false)

async function loadLatest() {
  reloadOpen.value = false
  await loadFresh()
}

/** The stored settings replace the form; on failure the form stays as it is. */
async function loadFresh() {
  reloading.value = true

  try {
    // A language may have gone or come meanwhile.
    await reloadLanguages().catch(() => undefined)
    load(await settings.reload())
    stale.value = false
    failure.value = ''
    logoError.value = ''
  } catch {
    failure.value = t('cms.settings.offline')
  } finally {
    reloading.value = false
  }
}

// ── Analytics (013): the owner's, at once, apart from the form ───────────

const canManageAnalytics = computed(() => can('analytics.manage'))
// Visitor access (025): an action of its own, outside the form — it neither
// saves nor resets unsaved fields and does not move the revision.
const siteAccess = useAdminSiteAccess()
// Without a measurement ID nothing is collected anyway: no switch without an effect (C-132).
const trackingConfigured = Boolean((useRuntimeConfig().public.cms as { analyticsMeasurementId?: string } | undefined)?.analyticsMeasurementId)
const analyticsEnabled = ref(true)
const analyticsSaving = ref(false)
const analyticsFailure = ref('')

async function toggleAnalytics(next: boolean) {
  if (analyticsSaving.value) {
    return
  }

  const previous = analyticsEnabled.value
  analyticsEnabled.value = next
  analyticsSaving.value = true
  analyticsFailure.value = ''

  try {
    analyticsEnabled.value = await settings.saveAnalytics(next)
  } catch (cause) {
    analyticsEnabled.value = previous
    analyticsFailure.value = t(adminErrorKey(cause))
  } finally {
    analyticsSaving.value = false
  }
}

// ── Start ────────────────────────────────────────────────────────────────

if (settings.state.value) {
  load(settings.state.value)
}

// «Try again» after a failed load.
watch(settings.state, (state) => {
  if (state && !form.value) {
    load(state)
  }
})

const retrying = ref(false)

async function retryLoad() {
  retrying.value = true

  try {
    await settings.refresh()
  } finally {
    retrying.value = false
  }
}

// Paused (the session ended, 023): nothing changes until the same account signs in again.
const locked = computed(() => saving.value || reloading.value || paused.value)
</script>

<template>
  <AdminShell :title="t('cms.shell.nav.settings')">
    <AdminAlert
      v-if="!allowed"
      tone="info"
      :title="t('cms.settings.noAccess')"
    />

    <AdminAlert
      v-else-if="!form"
      tone="danger"
      :title="t(settings.error.value ? adminErrorKey(settings.error.value) : 'cms.settings.loadFailed')"
    >
      <template #action>
        <AdminButton
          variant="secondary"
          size="sm"
          :loading="retrying"
          @click="retryLoad"
        >
          {{ t('cms.settings.retry') }}
        </AdminButton>
      </template>
    </AdminAlert>

    <form
      v-else
      class="settings"
      novalidate
      @submit.prevent="onSubmit"
    >
      <AdminAlert
        v-if="stale"
        tone="warning"
        :title="t('cms.settings.stale.title')"
      >
        <template #action>
          <AdminButton
            variant="secondary"
            size="sm"
            :loading="reloading"
            @click="reloadOpen = true"
          >
            {{ t('cms.settings.stale.load') }}
          </AdminButton>
        </template>
      </AdminAlert>
      <AdminAlert
        v-if="failure"
        tone="danger"
        :title="failure"
        dismissible
        @dismiss="failure = ''"
      />

      <AdminSettingsSection
        id="general"
        :title="t('cms.settings.sections.general')"
      >
        <AdminInput
          v-model="form.siteName"
          :label="inDefaultLanguage(t('cms.settings.siteName'))"
          :error="errors.siteName"
          :disabled="locked"
          name="siteName"
          type="text"
          autocomplete="organization"
          required
          @blur="blur('siteName')"
        />
        <AdminSettingsTranslations
          v-if="otherLanguages.length > 0"
          id="siteName"
          v-model:open="translationsOpen.siteName"
          :languages="otherLanguages"
          :values="Object.fromEntries(Object.entries(form.translations).map(([code, row]) => [code, row.siteName]))"
          :placeholder="form.siteName"
          :note="t('cms.settings.fallbackNote')"
          :disabled="locked"
          @input="(code, value) => { if (form?.translations[code]) form.translations[code].siteName = value }"
        />

        <div
          id="logo"
          class="settings__logo"
        >
          <span class="settings__label">{{ t('cms.settings.logo.label') }}</span>
          <div
            v-if="currentLogo.id"
            class="settings__logo-row"
          >
            <span class="settings__logo-preview">
              <img
                v-if="currentLogo.media"
                :src="currentLogo.media.url"
                alt=""
              >
              <Icon
                v-else
                name="lucide:image-off"
                aria-hidden="true"
              />
            </span>
            <div class="settings__logo-info">
              <span
                class="settings__logo-name"
                :class="{ 'settings__logo-name--muted': !currentLogo.media }"
                :title="currentLogo.media?.name"
              >
                {{ currentLogo.media?.name ?? t('cms.settings.logo.deleted') }}
              </span>
              <div class="settings__logo-actions">
                <AdminButton
                  class="settings__logo-change"
                  variant="secondary"
                  size="sm"
                  aria-haspopup="dialog"
                  :disabled="locked"
                  @click="pickerOpen = true"
                >
                  {{ t('cms.settings.logo.change') }}
                </AdminButton>
                <AdminButton
                  variant="ghost"
                  size="sm"
                  :disabled="locked"
                  @click="removeLogo"
                >
                  {{ t('cms.settings.logo.remove') }}
                </AdminButton>
              </div>
            </div>
          </div>
          <AdminButton
            v-else
            class="settings__logo-change settings__logo-choose"
            variant="secondary"
            size="sm"
            aria-haspopup="dialog"
            :disabled="locked"
            @click="pickerOpen = true"
          >
            <Icon
              name="lucide:image-plus"
              aria-hidden="true"
            />
            {{ t('cms.settings.logo.choose') }}
          </AdminButton>
          <p
            v-if="logoError"
            class="settings__error"
            role="alert"
          >
            {{ logoError }}
          </p>
        </div>
      </AdminSettingsSection>

      <AdminSettingsSection
        id="contacts"
        :title="t('cms.settings.sections.contacts')"
      >
        <AdminInput
          v-model="form.contactEmail"
          :label="t('cms.settings.contactEmail')"
          :placeholder="t('cms.common.emailPlaceholder')"
          :error="errors.contactEmail"
          :disabled="locked"
          name="contactEmail"
          type="email"
          autocomplete="email"
          @blur="blur('contactEmail')"
        />
        <AdminInput
          v-model="form.contactPhone"
          :label="t('cms.settings.contactPhone')"
          :error="errors.contactPhone"
          :disabled="locked"
          name="contactPhone"
          type="tel"
          autocomplete="tel"
          @blur="blur('contactPhone')"
        />
        <AdminInput
          v-model="form.address"
          :label="inDefaultLanguage(t('cms.settings.address'))"
          :error="errors.address"
          :disabled="locked"
          name="address"
          multiline
          :rows="3"
          autocomplete="street-address"
          @blur="blur('address')"
        />
        <AdminSettingsTranslations
          v-if="otherLanguages.length > 0"
          id="address"
          v-model:open="translationsOpen.address"
          :languages="otherLanguages"
          :values="Object.fromEntries(Object.entries(form.translations).map(([code, row]) => [code, row.address]))"
          :placeholder="form.address"
          :note="t('cms.settings.fallbackNote')"
          :errors="Object.fromEntries(otherLanguages.map(language => [language.code, errors[`address.${language.code}`]]))"
          :disabled="locked"
          multiline
          @input="(code, value) => { if (form?.translations[code]) form.translations[code].address = value }"
          @blur="(code) => { if (submitted) checkTranslation(code) }"
        />
      </AdminSettingsSection>

      <AdminSettingsSection
        id="social"
        :title="t('cms.settings.sections.social')"
      >
        <div
          v-for="row in form.social"
          :key="row.network"
          class="settings__social"
        >
          <AdminInput
            v-model="row.url"
            :label="t(`cms.settings.social.networks.${row.network}`)"
            :error="errors[`social.${row.network}`]"
            :disabled="locked"
            :name="`social-${row.network}`"
            type="url"
            inputmode="url"
            autocomplete="url"
            :placeholder="t(`cms.settings.social.placeholders.${row.network}`)"
            @blur="checkSocial(row.network)"
          />
          <AdminButton
            class="settings__social-remove"
            variant="ghost"
            size="sm"
            icon-only
            :aria-label="t('cms.settings.social.remove', { network: t(`cms.settings.social.networks.${row.network}`) })"
            :title="t('cms.settings.social.remove', { network: t(`cms.settings.social.networks.${row.network}`) })"
            :disabled="locked"
            @click="removeSocial(row.network)"
          >
            <Icon
              name="lucide:x"
              aria-hidden="true"
            />
          </AdminButton>
        </div>
        <AdminMenu
          v-if="form.social.length < CMS_SOCIAL_NETWORKS.length"
          class="settings__social-add"
          :label="t('cms.settings.social.add')"
          :trigger-label="t('cms.settings.social.add')"
          :items="networkItems"
          :disabled="locked"
          @select="addSocial"
        />
      </AdminSettingsSection>

      <AdminSettingsSection
        v-if="canManageAnalytics && trackingConfigured"
        id="analytics"
        :title="t('cms.settings.sections.analytics')"
        :tip="t('cms.settings.analytics.hint')"
      >
        <AdminAlert
          v-if="analyticsFailure"
          tone="danger"
          :title="analyticsFailure"
          dismissible
          @dismiss="analyticsFailure = ''"
        />
        <AdminSwitch
          :model-value="analyticsEnabled"
          :label="t('cms.settings.analytics.enabled')"
          :hint="t('cms.settings.analytics.immediate')"
          :disabled="analyticsSaving || paused || reloading"
          @update:model-value="toggleAnalytics"
        />
      </AdminSettingsSection>

      <AdminSettingsSection
        id="visitor-access"
        :title="t('cms.maintenance.section')"
      >
        <div class="site-access">
          <p
            class="site-access__status"
            :class="{ 'site-access__status--closed': siteAccess.closed.value }"
          >
            <Icon
              :name="siteAccess.closed.value ? 'lucide:circle-pause' : 'lucide:circle-check'"
              aria-hidden="true"
            />
            <span>{{ t(siteAccess.closed.value ? 'cms.maintenance.status.closed' : 'cms.maintenance.status.open') }}</span>
            <AdminInfoTip
              :label="t('cms.maintenance.section')"
              :text="t('cms.maintenance.tip')"
            />
          </p>
          <div class="site-access__actions">
            <AdminButton
              :variant="siteAccess.closed.value ? 'primary' : 'secondary'"
              size="sm"
              @click="siteAccess.request(siteAccess.closed.value ? 'open' : 'close')"
            >
              {{ t(siteAccess.closed.value ? 'cms.maintenance.open' : 'cms.maintenance.close') }}
            </AdminButton>
            <a
              class="site-access__preview"
              href="/api/cms/maintenance/preview"
              target="_blank"
              rel="noopener"
            >
              {{ t('cms.maintenance.preview') }}
              <Icon
                name="lucide:external-link"
                aria-hidden="true"
              />
              <span class="site-access__hidden">{{ t('cms.maintenance.newTab') }}</span>
            </a>
          </div>
          <p
            v-if="dirty"
            class="site-access__saved"
          >
            {{ t('cms.maintenance.previewSaved') }}
          </p>
        </div>
      </AdminSettingsSection>

      <div
        v-if="dirty || saving"
        class="settings__bar cms-bottom-bar"
        role="region"
        :aria-label="t('cms.settings.unsaved.title')"
      >
        <span class="settings__bar-text">{{ t('cms.settings.unsaved.title') }}</span>
        <AdminButton
          variant="secondary"
          size="sm"
          :disabled="locked"
          @click="cancel"
        >
          {{ t('cms.settings.unsaved.cancel') }}
        </AdminButton>
        <AdminButton
          type="submit"
          variant="primary"
          size="sm"
          :loading="saving"
          :disabled="paused || reloading"
        >
          {{ t('cms.settings.save') }}
        </AdminButton>
      </div>
    </form>

    <AdminMediaPicker
      v-model:open="pickerOpen"
      :title="t('cms.settings.logo.label')"
      :selected-id="form?.logoMediaId ?? null"
      @pick="onPickLogo"
    />

    <AdminDialog
      v-model:open="reloadOpen"
      :title="t('cms.settings.stale.confirmTitle')"
    >
      <p class="settings__dialog-text">
        {{ t('cms.settings.stale.confirmBody') }}
      </p>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="reloadOpen = false"
        >
          {{ t('cms.common.cancel') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          size="md"
          @click="loadLatest"
        >
          {{ t('cms.settings.stale.confirm') }}
        </AdminButton>
      </template>
    </AdminDialog>

    <AdminDialog
      :open="guard.asking.value"
      :title="t('cms.settings.leave.title')"
      @update:open="(open: boolean) => { if (!open) guard.stay() }"
    >
      <p class="settings__dialog-text">
        {{ t('cms.settings.leave.body') }}
      </p>
      <template #footer>
        <AdminButton
          variant="secondary"
          size="md"
          @click="guard.stay()"
        >
          {{ t('cms.settings.leave.stay') }}
        </AdminButton>
        <AdminButton
          variant="destructive"
          size="md"
          @click="guard.leave()"
        >
          {{ t('cms.settings.leave.confirm') }}
        </AdminButton>
      </template>
    </AdminDialog>
  </AdminShell>
</template>

<style scoped>
.settings {
  display: flex;
  flex-direction: column;
  max-width: 52rem;
  /* The page's full height, so the bar below keeps its place at the bottom. */
  min-height: 100%;
}

.site-access {
  display: grid;
  gap: var(--cms-space-2);
}

.site-access__status {
  display: flex;
  align-items: center;
  gap: var(--cms-space-2);
  margin: 0;
  color: var(--cms-success-text);
  font-weight: 600;
}

.site-access__status--closed {
  color: var(--cms-warning);
}

.site-access__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--cms-space-2) var(--cms-space-4);
}

.site-access__preview {
  display: inline-flex;
  align-items: center;
  gap: var(--cms-space-1);
  color: var(--cms-primary);
  font-size: var(--cms-type-body-small-size);
}

.site-access__saved {
  margin: 0;
  color: var(--cms-text-secondary);
  font-size: var(--cms-type-body-small-size);
}

.site-access__hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.settings > :deep(.admin-alert) {
  margin-bottom: var(--cms-space-3);
}

/* Field labels: 14 px medium, a step below the section titles (16 px semibold). */
.settings__label,
.settings :deep(.admin-input__label:not(.admin-input__label--sm)) {
  display: block;
  margin: 0 0 var(--cms-space-2);
  color: var(--cms-foreground);
  font-size: var(--cms-type-label-large-size);
  font-weight: var(--cms-type-label-weight);
  line-height: var(--cms-type-label-large-line);
}

.settings__logo {
  display: grid;
  scroll-margin-top: var(--cms-space-4);
}

/* The preview, and beside it the file name over its actions. */
.settings__logo-row {
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
}

/* Wide enough for a horizontal logo; a checkerboard shows a white or transparent one. */
.settings__logo-preview {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 64px;
  padding: var(--cms-space-1);
  overflow: hidden;
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-sm);
  background-color: var(--cms-neutral-200);
  background-image: conic-gradient(var(--cms-neutral-300) 25%, transparent 0 50%, var(--cms-neutral-300) 0 75%, transparent 0);
  background-size: 12px 12px;
  color: var(--cms-text-tertiary);
}

.settings__logo-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.settings__logo-info {
  display: grid;
  gap: var(--cms-space-1);
  min-width: 0;
}

.settings__logo-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--cms-type-body-small-size);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings__logo-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--cms-space-2);
}

.settings__logo-choose {
  justify-self: start;
}

.settings__logo-name--muted {
  color: var(--cms-text-secondary);
}

.settings__error {
  margin: var(--cms-space-1) 0 0;
  color: var(--cms-destructive-text);
  font-size: var(--cms-type-helper-size);
}

/* A link per row: the field, and ✕ level with the input (below its label). */
.settings__social {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--cms-space-2);
}

.settings__social-remove {
  margin-top: calc(var(--cms-type-label-large-line) + var(--cms-space-2));
}

.settings__social-add {
  justify-self: start;
}

/*
 * Unsaved changes: a bar of one line pinned to the bottom of the screen while
 * they exist. It never follows the fields: an error that appears or goes on
 * blur does not move «Save» from under the pointer. Toasts rise above it
 * (AdminToasts, .cms-bottom-bar).
 */
.settings__bar {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: var(--cms-space-3);
  box-sizing: border-box;
  height: var(--cms-bottom-bar-height);
  margin-top: auto;
  padding: 0 var(--cms-space-4);
  border: var(--cms-border-width) solid var(--cms-border);
  border-radius: var(--cms-radius-md);
  background: var(--cms-card);
  box-shadow: var(--cms-shadow-overlay);
}

.settings__bar-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--cms-type-body-small-size);
  font-weight: var(--cms-type-label-weight);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings__bar > :deep(.admin-button) {
  flex: none;
}

.settings__dialog-text {
  margin: 0;
}

@media (max-width: 767px) {
  .settings__bar {
    margin-inline: calc(var(--cms-space-4) * -1);
    border-radius: 0;
    border-inline: 0;
  }
}

/* A narrow phone: a smaller preview leaves the actions on one line beside it. */
@media (max-width: 399px) {
  .settings__logo-preview {
    width: 96px;
    height: 56px;
  }
}

/* A phone: the message on its own line, both buttons whole and wide below it (height: the token's phone value). */
@media (max-width: 479px) {
  .settings__bar {
    flex-wrap: wrap;
    align-content: center;
    row-gap: var(--cms-space-2);
  }

  .settings__bar-text {
    flex: 1 0 100%;
    white-space: normal;
  }

  .settings__bar > :deep(.admin-button) {
    flex: 1 1 0;
  }
}
</style>
