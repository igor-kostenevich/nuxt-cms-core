import { createResolver } from '@nuxt/kit'
import { defineNuxtConfig } from 'nuxt/config'
import { CORE_ADMIN_REDIRECTS } from './src/admin-routes'

const { resolve } = createResolver(import.meta.url)

// Admin translations use useAdminI18n() over app/admin/locales/*.json, not @nuxtjs/i18n:
// a layer-level i18n module would merge its locales into the Client Project and
// put vue-i18n into the public entry (MASTER_PLAN C-36).
export default defineNuxtConfig({
  modules: ['@nuxt/icon', resolve('./src/module')],
  icon: {
    mode: 'svg',
    provider: 'server',
    fallbackToApi: false,
    serverBundle: {
      collections: ['lucide'],
    },
    clientBundle: {
      scan: false,
      // Icons that first appear after the page loaded (an error alert, «Show
      // password»): bundled, so they do not show empty while fetched (023).
      icons: [
        'lucide:eye',
        'lucide:eye-off',
        'lucide:info',
        'lucide:circle-alert',
        'lucide:circle-check',
        'lucide:triangle-alert',
      ],
    },
  },
  // Auth responses set session cookies, so they must not be cached and replayed
  // for a different visitor.
  routeRules: {
    '/admin': { headers: { 'cache-control': 'no-store' } },
    '/admin/**': { headers: { 'cache-control': 'no-store' } },
    // Edit Mode renders in the browser only: Draft and the Content Lock belong
    // to the editor's session, and a server render would load content twice.
    // 015: the invitation token is in the fragment; no referrer leaves the page either.
    '/admin/invite': { headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } },
    // 023: the recovery link brings a one-time code in the query; it never leaves in a Referer.
    '/admin/recovery': { headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } },
    '/admin/edit': { ssr: false, headers: { 'cache-control': 'no-store' } },
    '/admin/edit/**': { ssr: false, headers: { 'cache-control': 'no-store' } },
    // 024: old addresses of the settings section. Rules, not pages (the route
    // check knows them, src/admin-routes.ts); they apply to a full load and to
    // a client navigation alike, and without a session the target sends to
    // the login as any admin page.
    ...Object.fromEntries(Object.entries(CORE_ADMIN_REDIRECTS).map(([from, to]) => [from, { redirect: { to, statusCode: 307 } }])),
  },
})
