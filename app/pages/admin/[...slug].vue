<script setup lang="ts">
// Any other address under /admin belongs to Core too (C-98, 025): without this
// route, a page of the site such as `[[locale]]/about` would answer
// `/admin/about` (locale = "admin") — past the admin gate and, while the site
// is closed, past the maintenance gate. A static `admin` segment outranks an
// optional parameter, so only Core routes match under /admin.
definePageMeta({
  layout: false,
  middleware: ['cms-auth'],
})

throw createError({ statusCode: 404, statusMessage: 'Page Not Found', fatal: true })
</script>

<template>
  <div />
</template>
