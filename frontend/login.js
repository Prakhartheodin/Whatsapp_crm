import { bindShow, minutesLeft } from './format.js'

const form = document.getElementById('login-form')
const note = document.getElementById('login-note')
const { username, password } = form
const button = form.querySelector('[type="submit"]')
bindShow(document.getElementById('show'), password)

// Only return to one of our own tabs; never follow an arbitrary `next`.
const next = new URLSearchParams(location.search).get('next') || ''
const target = /^#(review|raw|status|export|setup)?$/.test(next) ? `/${next}` : '/'

function fieldError(input, message) {
  document.getElementById(`${input.id}-error`).textContent = message
  input.toggleAttribute('aria-invalid', Boolean(message))
  if (message) { input.setAttribute('aria-invalid', 'true'); input.focus() }
}
function say(message) {
  note.textContent = message
  note.hidden = !message
}
function busy(on, label = 'Log in') {
  for (const x of form.elements) x.disabled = on
  button.textContent = label
}

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  say('')
  fieldError(password, password.value ? '' : 'Enter your password.')
  fieldError(username, username.value.trim() ? '' : 'Enter your username.')
  if (!username.value.trim() || !password.value) return
  busy(true, 'Logging in')
  try {
    const res = await fetch('/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.value.trim(), password: password.value }),
    })
    if (res.ok) {
      // A Secure cookie over plain HTTP is dropped silently: check the session actually stuck.
      const me = await fetch('/api/me', { credentials: 'same-origin' })
      if (me.ok) return location.assign(target)
      busy(false)
      return say('Login worked, but the browser did not keep the session cookie. Open the dashboard over HTTPS.')
    }
    const data = await res.json().catch(() => ({}))
    if (res.status === 429) {
      busy(true)
      say(`Too many wrong passwords. Try again in ${minutesLeft(data.retryAfterSec)}.`)
      setTimeout(() => { busy(false); say('') }, (data.retryAfterSec || 60) * 1000)
      return
    }
    busy(false)
    if (res.status === 401) {
      fieldError(password, 'Wrong username or password.')
      password.select()
    } else say(data.error || 'Could not log in. Try again.')
  } catch {
    busy(false)
    say('Could not reach the office computer. Check that it is on, then try again.')
  }
})
