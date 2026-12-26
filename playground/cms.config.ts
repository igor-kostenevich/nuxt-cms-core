import { defineCmsConfig } from 'nuxt-cms-core/config'

export default defineCmsConfig({
  debug: true,
  defaultLocale: 'en',
  // Analytics (013): the playground has no cookie banner, so tracking does not
  // wait for consent. Tracking runs only in a production build with a test
  // measurement ID (NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID).
  analytics: {
    consent: 'not-required',
    // The same time zone as the GA4 test property (Admin → Property details).
    timeZone: 'Europe/Kyiv',
  },
  // Site availability (025): the maintenance page in a language Core has no
  // texts for. Server-only; Ukrainian and English come from Core.
  maintenance: {
    texts: {
      de: {
        title: 'Die Website ist vorübergehend nicht erreichbar',
        description: 'Wir aktualisieren die Website. Bitte schauen Sie später wieder vorbei.',
        teamLogin: 'Anmeldung für das Team',
      },
    },
  },
})
