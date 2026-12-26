// An example webhook outside /api (025): stays reachable while the site is
// closed, through the cms:maintenance:request hook in server/plugins/maintenance.ts.
export default defineEventHandler(() => ({ received: true }))
