<script setup lang="ts">
import { useAdminI18n } from '../../admin/useAdminI18n'

/**
 * A password field with «Show» (023). The value is never trimmed; pasting is
 * allowed. `name`, `autocomplete` and the other attributes reach the input, so
 * password managers recognise the field. The toggle keeps the focus in the
 * field and says its state to screen readers (`aria-pressed`).
 */
defineOptions({ inheritAttrs: false })

const model = defineModel<string>({ default: '' })

defineProps<{
  label: string
  disabled?: boolean
  error?: string
  hint?: string
}>()

const { t } = useAdminI18n()
const shown = ref(false)
</script>

<template>
  <AdminInput
    v-model="model"
    v-bind="$attrs"
    :label="label"
    :disabled="disabled"
    :error="error"
    :hint="hint"
    :type="shown ? 'text' : 'password'"
    autocapitalize="off"
    autocorrect="off"
    spellcheck="false"
  >
    <template #trailing>
      <AdminButton
        variant="ghost"
        size="xs"
        icon-only
        class="admin-password-input__toggle"
        :disabled="disabled"
        :aria-label="t('cms.common.showPassword')"
        :aria-pressed="shown"
        :title="t(shown ? 'cms.common.hidePassword' : 'cms.common.showPassword')"
        @mousedown.prevent
        @click="shown = !shown"
      >
        <Icon
          :name="shown ? 'lucide:eye-off' : 'lucide:eye'"
          aria-hidden="true"
        />
      </AdminButton>
    </template>
  </AdminInput>
</template>
