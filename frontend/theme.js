// Light or dark. A plain blocking script in <head>, so a page never flashes in the wrong colours.
// Follows the device until the sun/moon button is pressed, then remembers that choice.
(() => {
  const root = document.documentElement
  const device = matchMedia('(prefers-color-scheme: dark)')
  let saved = null
  try { saved = localStorage.getItem('theme') } catch { /* not kept in private mode */ }
  const set = (theme) => { root.dataset.theme = theme }
  const follow = () => { if (saved !== 'dark' && saved !== 'light') set(device.matches ? 'dark' : 'light') }
  if (saved === 'dark' || saved === 'light') set(saved)
  follow()
  device.addEventListener('change', follow)
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('#theme')) return
    saved = root.dataset.theme === 'dark' ? 'light' : 'dark'
    try { localStorage.setItem('theme', saved) } catch { /* works until the page closes */ }
    // One fade of the whole page; browsers without it, and people who asked for less motion, get an instant switch.
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(() => set(saved))
    else set(saved)
  })
})()
