// A short confirmation replaces a long form. Browsers can otherwise leave
// the viewport at the footer and keyboard focus on the document body.
export function focusFormResult(element: HTMLElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'start', behavior: 'instant' })
}
