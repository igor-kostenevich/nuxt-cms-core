<script setup lang="ts">
// One section of the Settings page (024, C-139): its name on the left, its
// fields on the right, a divider between sections; one column on phones.
// Explanations stay out of the way in a tip, not under the heading.
defineProps<{
  /** Anchor of the section (`/admin/settings#contacts`). */
  id: string
  title: string
  /** Optional explanation behind an «i». */
  tip?: string
}>()
</script>

<template>
  <section
    :id="id"
    class="settings-section"
    :aria-labelledby="`${id}-title`"
  >
    <div class="settings-section__head">
      <h2
        :id="`${id}-title`"
        class="settings-section__title"
      >
        {{ title }}
      </h2>
      <AdminInfoTip
        v-if="tip"
        :label="title"
        :text="tip"
      />
    </div>
    <div class="settings-section__body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.settings-section {
  display: grid;
  grid-template-columns: 12rem minmax(0, 1fr);
  gap: var(--cms-space-6);
  padding: var(--cms-space-5) 0;
  scroll-margin-top: var(--cms-space-4);
}

.settings-section + .settings-section {
  border-top: var(--cms-border-width) solid var(--cms-border);
}

.settings-section__head {
  display: flex;
  align-items: center;
  align-self: start;
  gap: var(--cms-space-1);
  min-height: var(--cms-control-md);
}

/* 16 px semibold: a step above the field labels (14 px medium). */
.settings-section__title {
  margin: 0;
  font-size: var(--cms-type-h3-size);
  font-weight: var(--cms-type-h3-weight);
  line-height: var(--cms-type-h3-line);
}

.settings-section__body {
  display: grid;
  gap: var(--cms-space-4);
  min-width: 0;
}

@media (max-width: 767px) {
  .settings-section {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cms-space-3);
    padding: var(--cms-space-4) 0;
  }

  .settings-section__head {
    min-height: 0;
  }
}
</style>
