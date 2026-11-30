/**
 * A date of the admin lists: "24.11.2026" (day, month, year as digits), the
 * same in every language of the admin; empty without one. The local date.
 */
export function adminDate(value: string | null | undefined): string {
  if (!value) {
    return ''
  }

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return ''
  }

  const day = String(date.getDate()).padStart(2, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${day}.${month}.${date.getFullYear()}`
}

/**
 * A `YYYY-MM-DD` day as the browser's local midnight of that day (calendar
 * bounds). `new Date('YYYY-MM-DD')` would be UTC midnight, which is the day
 * before in zones west of UTC.
 */
export function localDay(value: string | null | undefined): Date | undefined {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : undefined
}
