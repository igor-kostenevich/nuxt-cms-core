// Site availability (025): a webhook of the site outside /api keeps working
// while the site is closed for visitors. /api/** passes without this.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('cms:maintenance:request', (context) => {
    if (context.path === '/hooks/payments' || context.path.startsWith('/hooks/payments/')) {
      context.decision = 'pass'
    }
  })
})
