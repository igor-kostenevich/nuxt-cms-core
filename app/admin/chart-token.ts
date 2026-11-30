/**
 * Reads an admin design token (`--cms-*`) for a canvas chart, which cannot use
 * CSS variables itself. Charts render inside `.cms-admin`, where the tokens
 * are always defined; if one is missing anyway (an unknown name, an element not
 * yet in the DOM) the result is `undefined`, so Chart.js uses its own default
 * instead of a color duplicated here.
 */
export function chartToken(element: HTMLElement | null, name: string): string | undefined {
  if (!element) {
    return undefined
  }

  const value = getComputedStyle(element).getPropertyValue(name).trim()
  return value || undefined
}
