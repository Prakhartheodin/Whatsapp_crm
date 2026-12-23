// The Setup screen: link WhatsApp, choose groups, numbers and the Excel file.
// The server checks everything and says when it needs the password; nothing here protects anything.
import { api } from './api.js'
import { fmtWhen, phoneLabel, numberDigits, minutesLeft, setupChanges, qrPath, bindShow } from './format.js'

const LINK_POLL_MS = 3000 // only while a code is on screen or a connection is starting
const MAX_NUMBERS = 5
const SEARCH_FROM = 10
const STEPS = ['Open WhatsApp on the spare phone', 'Open Linked devices, from Settings or the three-dot menu']
const SECRET = 'Anyone with this code can link the account. Do not share it.'
const EXCEL_PROBLEMS = {
  locked: 'Not updated: the file is open in Excel. Close it and it updates within a minute.',
  notOurs: 'Not updated: this file already exists and is not a bookings file. Choose another name.',
  failed: 'Not updated: the file could not be written. Trying again every minute.',
}

export function createSetup({ $, el, showToast, onLinkChange }) {
  const at = (id) => $(`#setup-${id}`)
  const btn = (text, onclick, cls) => el('button', { type: 'button', class: cls, text, onclick })
  const row = (...buttons) => el('div', { class: 'button-row' }, ...buttons)
  const p = (text, cls) => el('p', { class: cls, text })
  const phoneScreen = matchMedia('(max-width: 767.98px)')

  let view = null
  let draft = null
  let groups = null // null: not loaded, else [{ id, name }]
  let groupsState = '' // '' | loading | failed | fresh
  let typing = null // the phone number form is open: what was typed
  let typingError = ''
  let lastPhone // for "Get a new code"
  let waKey = ''
  let shown = false
  let timer

  const changes = () => (view && draft ? setupChanges(view.settings, draft) : [])
  const reset = () => {
    const s = view.settings
    draft = { ...s, targetGroupIds: [...s.targetGroupIds], targetNumbers: s.targetNumbers.map(phoneLabel) }
  }
  const isOpen = () => view.whatsapp.status === 'open'
  const linking = () => ['getting', 'qr', 'code', 'linking'].includes(view.link?.phase)

  // ---------- Password box and leave warning ----------
  /** action(password) is tried until it works or is cancelled. Errors that are not about the password go to onError. */
  function askPassword({ title, text, list = [], label, action, onError }) {
    const input = el('input', { id: 'pw', type: 'password', autocomplete: 'current-password', 'aria-describedby': 'pw-error', maxlength: 200 })
    const show = el('button', { type: 'button', 'aria-label': 'Show password', text: 'Show' })
    const error = el('p', { id: 'pw-error', class: 'field-error', role: 'alert' })
    const ok = el('button', { type: 'submit', class: 'primary', text: label })
    const cancel = btn('Cancel', () => dialog.close())
    const kept = list.length ? ' Your changes are still here.' : ''
    const fail = (message) => { error.textContent = message; input.setAttribute('aria-invalid', 'true') }
    bindShow(show, input)
    const form = el('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault()
      if (!input.value) { fail('Enter your password.'); input.focus(); return }
      for (const x of [input, ok, cancel]) x.disabled = true
      ok.textContent = label === 'Continue' ? 'Connecting' : 'Saving'
      try {
        await action(input.value)
        dialog.close()
        return
      } catch (err) {
        if (err.data?.reason === 'wrongPassword') {
          fail(`Wrong password.${kept}`)
          input.disabled = ok.disabled = false
          input.select()
        } else if (err.status === 429) {
          fail(`Too many wrong passwords. Try again in ${minutesLeft(err.data.retryAfterSec)}.${kept}`)
        } else {
          dialog.close()
          onError(err)
        }
      }
      ok.textContent = label
      cancel.disabled = false
    } },
    el('h2', { id: 'dialog-title', text: title }),
    text ? p(text) : null,
    list.length ? el('ul', {}, ...list.map((c) => el('li', { text: c.value ? `${c.text} ` : c.text }, c.value ? el('strong', { text: c.value }) : null))) : null,
    el('div', { class: 'field' }, el('label', { for: 'pw', text: 'Password' }), el('div', { class: 'with-button' }, input, show), error),
    el('div', { class: 'button-row end' }, cancel, ok))
    const dialog = openDialog(form)
    // Esc must not hide the box while the answer is on its way.
    dialog.addEventListener('cancel', (e) => { if (cancel.disabled) e.preventDefault() })
    input.focus()
  }

  function openDialog(content) {
    const dialog = el('dialog', { 'aria-labelledby': 'dialog-title', onclose: () => dialog.remove() }, content)
    document.body.append(dialog)
    dialog.showModal()
    return dialog
  }

  /** Runs `leave` at once, or after the person agrees to lose the unsaved changes. True when it asked. */
  function confirmLeave(leave) {
    const n = changes().length
    if (!n) return false
    const dialog = openDialog(el('div', {},
      el('h2', { id: 'dialog-title', text: 'Leave without saving?' }),
      p(n === 1 ? '1 change is not saved yet.' : `${n} changes are not saved yet.`),
      el('div', { class: 'button-row end' },
        btn('Discard changes', () => { dialog.close(); discard(); leave() }),
        btn('Keep editing', () => dialog.close(), 'primary'))))
    $('.primary', dialog).focus()
    return true
  }
  window.addEventListener('beforeunload', (e) => { if (changes().length) e.preventDefault() })

  // ---------- WhatsApp ----------
  async function connect(phone) {
    lastPhone = phone
    typingError = ''
    const send = async (password) => {
      const v = await api('/api/whatsapp/link', { method: 'POST', body: { phone, password } })
      typing = null
      update(v)
      onLinkChange()
    }
    const onError = (err) => {
      if (err.data?.field === 'number' && typing !== null) { typingError = err.message; renderWa(true); at('wa').querySelector('input')?.focus() }
      else showToast(err.status ? err.message : 'The office computer did not answer. Try again.')
    }
    try {
      await send()
    } catch (err) {
      if (err.data?.reason !== 'passwordNeeded') return onError(err)
      askPassword({ title: 'Enter your password to connect', text: 'Linking WhatsApp gives this dashboard access to that number.', label: 'Continue', action: send, onError })
    }
  }
  async function cancel() {
    typing = null
    typingError = ''
    try { update(await api('/api/whatsapp/cancel', { method: 'POST', body: {} })) } catch { await load() } // already over
    renderWa(true)
    onLinkChange()
  }
  const typeNumber = () => { typing = ''; renderWa(true); at('wa').querySelector('input').focus() }
  const steps = (...more) => el('ol', {}, ...[...STEPS, ...more].map((text) => el('li', { text })))
  const again = (text) => row(btn(text, () => connect(), 'primary'))

  /** [heading, tone, ...content] for what WhatsApp is doing now. */
  function waContent() {
    const { status, since, number } = view.whatsapp
    const link = view.link
    if (typing !== null) {
      const input = el('input', { id: 'link-number', type: 'tel', autocomplete: 'off', placeholder: 'Example: +91 90000 00001', 'aria-describedby': 'link-number-error',
        'aria-invalid': typingError ? 'true' : null, oninput: () => { typing = input.value } })
      input.value = typing
      return ['Link with an 8-letter code', '',
        el('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); connect(typing.trim() || '-') } },
          el('div', { class: 'field' }, el('label', { for: 'link-number', text: 'WhatsApp number of the spare phone' }), input,
            el('p', { id: 'link-number-error', class: 'field-error', role: 'alert', text: typingError })),
          row(el('button', { type: 'submit', class: 'primary', text: 'Get code' }),
            btn('Cancel', linking() ? cancel : () => { typing = null; typingError = ''; renderWa(true) })))]
    }
    switch (link?.phase) {
      case 'getting': return ['Getting a code', '', p('This takes a few seconds.'), row(btn('Cancel', cancel))]
      case 'qr': return ['Scan this QR code', '', el('div', { class: 'qr-row' }, qrImage(link.qr),
        el('div', {}, steps('Tap Link a device and scan this QR code'), p('The QR code changes by itself.', 'hint'), p(SECRET))),
      row(btn('Use an 8-letter code instead', typeNumber), btn('Cancel', cancel))]
      case 'code': {
        const code = `${link.code.slice(0, 4)}-${link.code.slice(4)}`
        const copy = btn('Copy code', () => navigator.clipboard.writeText(code).then(() => { copy.textContent = 'Copied' }, () => { copy.textContent = 'Could not copy' }))
        return ['Type this 8-letter code in WhatsApp', '',
          el('p', { class: 'link-code' }, el('span', { 'aria-hidden': 'true', text: code }), el('span', { class: 'sr-only', text: [...link.code].join(' ') })),
          navigator.clipboard ? row(copy) : null, // not offered by browsers over plain HTTP
          steps('Tap Link a device, then Link with phone number instead', 'Type the code'),
          p(`For ${phoneLabel(link.phone)}. ${SECRET}`),
          row(btn('Show QR code instead', () => connect()), btn('Cancel', cancel))]
      }
      case 'linking': return ['Linking', '', p('Almost done. Keep WhatsApp open on the phone until this says Connected.')]
      case 'expired': return ['The code ran out', 'warn', p('Nobody used it in time. Nothing was linked.'), row(btn('Get a new code', () => connect(lastPhone), 'primary'))]
      case 'failed': return ['Could not get a code', 'danger', p('WhatsApp did not answer. Check the internet connection of the office computer, then try again.'),
        row(btn('Try again', () => connect(lastPhone), 'primary'))]
    }
    switch (status) {
      case 'open': return ['Connected', 'ok', p([number && phoneLabel(number), `since ${fmtWhen(since)}`].filter(Boolean).join(', ')),
        view.settings.targetGroupIds.length ? p('To change the number, open Linked devices in WhatsApp on that phone and remove this link.', 'hint')
          : p('One step left: tick the groups to read, then save.', 'strong')]
      case 'connecting': return ['Connecting', 'warn', p('This takes a few seconds.')]
      case 'reconnecting': return ['Reconnecting', 'warn', p(`The connection dropped at ${fmtWhen(since)}. It is coming back by itself, you do not need to do anything.`)]
      case 'logged_out': return ['WhatsApp unlinked', 'danger', p('This link was removed on the phone, so no new messages are read. Bookings already collected are safe.'), again('Connect again')]
      case 'replaced': return ['Taken over', 'danger', p('Another copy of this program is using this WhatsApp link. Close that copy first, or the two will keep stopping each other.'), again('Connect here')]
      case 'blocked': return ['Restricted by WhatsApp', 'danger', p('WhatsApp refused this number. Open WhatsApp on that phone and follow what it says. When it works there again, press Try again.'),
        row(btn('Try again', () => connect())), p('Bookings already collected are safe.', 'hint')]
      default: return ['Not connected', 'danger', p('Use a spare number that is already in your taxi groups. Keep its phone with you.'),
        ...(phoneScreen.matches
          ? [row(btn('Use an 8-letter code', typeNumber, 'primary'), btn('Show QR code', () => connect())),
            p('Is that WhatsApp on this phone? Use the 8-letter code: a phone cannot scan its own screen.', 'hint')]
          : [row(btn('Connect WhatsApp', () => connect(), 'primary'))])]
    }
  }

  function qrImage(rows) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    const path = document.createElementNS(NS, 'path')
    const quiet = 4 // white border the scanner needs
    svg.setAttribute('viewBox', `${-quiet} ${-quiet} ${rows.length + 2 * quiet} ${rows.length + 2 * quiet}`)
    svg.setAttribute('class', 'qr')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'QR code to link WhatsApp')
    path.setAttribute('d', qrPath(rows))
    svg.append(path)
    return svg
  }

  // Redrawn only when something changed, so a poll never takes the focus or a half-typed number.
  function renderWa(force) {
    const key = JSON.stringify([view.whatsapp, view.link, view.settings.targetGroupIds.length > 0])
    if (!force && (key === waKey || typing !== null)) return
    waKey = key
    const [title, tone, ...content] = waContent()
    const line = at('wa-line')
    if (line.textContent !== title) line.textContent = title // role=status: announced once per change
    line.dataset.tone = tone
    const hadFocus = at('wa').contains(document.activeElement)
    at('wa').replaceChildren(...content.filter(Boolean))
    if (hadFocus) line.focus()
  }

  // ---------- Groups ----------
  async function loadGroups(pressed) {
    groupsState = 'loading'
    renderGroups()
    try {
      groups = (await api('/api/whatsapp/groups')).groups
      groupsState = pressed ? 'fresh' : ''
    } catch {
      groupsState = 'failed'
    }
    renderGroups()
    if (pressed) $('button', at('groups'))?.focus()
  }

  function renderGroups() {
    const box = at('groups')
    const ticked = new Set(draft.targetGroupIds)
    // A ticked group that WhatsApp no longer lists (the number left it) stays visible, so it can be unticked.
    const byId = new Map([...view.groups, ...(isOpen() && groups ? groups : [])].map((g) => [g.id, g]))
    for (const id of ticked) if (!byId.has(id)) byId.set(id, groups?.find((g) => g.id === id) ?? { id, name: id })
    const list = [...byId.values()].sort((a, b) => ticked.has(b.id) - ticked.has(a.id) || a.name.localeCompare(b.name))
    const legend = el('legend', {})
    const warning = el('p', { class: 'notice', 'data-tone': 'warn', role: 'status', text: 'No groups ticked. If you save, no bookings are collected.' })
    const count = () => {
      const n = draft.targetGroupIds.length
      legend.textContent = isOpen() ? `${n} of ${list.length} groups ticked` : `${n} group${n === 1 ? '' : 's'} ticked. Reading is paused until WhatsApp is connected.`
      warning.hidden = n > 0 || !view.settings.targetGroupIds.length
    }
    count()
    const rows = list.map((g) => {
      const input = el('input', { type: 'checkbox', onchange: () => {
        draft.targetGroupIds = input.checked ? [...draft.targetGroupIds, g.id] : draft.targetGroupIds.filter((id) => id !== g.id)
        count()
        renderBar()
      } })
      input.checked = ticked.has(g.id)
      return el('label', { class: 'check' }, input, el('span', { text: g.name }))
    })
    const search = el('input', { id: 'group-search', type: 'search', autocomplete: 'off', oninput: () => {
      const q = search.value.trim().toLowerCase()
      list.forEach((g, i) => { rows[i].hidden = !g.name.toLowerCase().includes(q) })
    } })
    const loading = groupsState === 'loading'
    const refresh = (text) => row(btn(text, () => loadGroups(true)))
    box.replaceChildren(...[
      list.length > SEARCH_FROM ? el('div', { class: 'field' }, el('label', { for: 'group-search', text: 'Find a group' }), search) : null,
      list.length ? el('fieldset', { class: 'checks' }, legend, ...rows) : null,
      warning,
      loading ? el('p', { role: 'status', text: 'Loading groups' }) : null,
      !list.length && isOpen() && groups && !loading ? p('This number is not in any group yet. Add it to your taxi groups from WhatsApp, then refresh.') : null,
      !list.length && !isOpen() ? p('Connect WhatsApp first. Its groups then appear here.', 'hint') : null,
      groupsState === 'failed' ? el('p', { class: 'notice', 'data-tone': 'danger', role: 'alert', text: 'Could not load the groups.' }) : null,
      isOpen() && !loading ? refresh(groupsState === 'failed' ? 'Try again' : 'Refresh list') : null,
      groupsState === 'fresh' ? el('p', { class: 'hint', role: 'status', text: 'List is up to date.' }) : null,
    ].filter(Boolean))
  }

  // ---------- Numbers ----------
  function setError(id, message) {
    const input = $(`#${id}`)
    const error = $(`#${id}-error`)
    if (!input || !error) return
    error.textContent = message
    if (message) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
  }

  function renderNumbers() {
    if (!draft.targetNumbers.length) draft.targetNumbers.push('')
    const rows = draft.targetNumbers.map((value, i) => {
      const id = `number-${i}`
      const remove = btn('Remove', () => {
        draft.targetNumbers.splice(i, 1)
        renderNumbers()
        renderBar()
        ;($(`#number-${Math.min(i, draft.targetNumbers.length - 1)}`)).focus()
      })
      const name = () => { remove.hidden = !input.value && draft.targetNumbers.length === 1; remove.setAttribute('aria-label', `Remove ${input.value || `number ${i + 1}`}`) }
      const input = el('input', { id, type: 'tel', autocomplete: 'off', 'aria-label': `WhatsApp number ${i + 1}`, 'aria-describedby': `${id}-error ${id}-note`, placeholder: 'Example: +91 98765 43210',
        oninput: () => { draft.targetNumbers[i] = input.value; setError(id, ''); setError('forward', ''); name(); renderBar() },
        // Shows the added +91 before anything is saved.
        onchange: () => { input.value = draft.targetNumbers[i] = phoneLabel(input.value.trim()); name(); renderBar() } })
      input.value = value
      name()
      return el('div', { class: 'field' }, el('div', { class: 'with-button' }, input, remove),
        el('p', { id: `${id}-error`, class: 'field-error', role: 'alert' }), el('p', { id: `${id}-note`, class: 'hint' }))
    })
    const add = btn('Add number', () => {
      draft.targetNumbers.push('')
      renderNumbers()
      $(`#number-${draft.targetNumbers.length - 1}`).focus()
    })
    at('numbers').replaceChildren(...rows, rows.length < MAX_NUMBERS ? row(add) : p('5 of 5 numbers. Remove one to add another.', 'hint'))
    renderNotes()
  }

  // The small lines that change by themselves: no input is redrawn for them.
  function renderNotes() {
    draft.targetNumbers.forEach((value, i) => {
      const note = $(`#number-${i}-note`)
      const digits = numberDigits(value)
      const sent = view.sent[digits]
      const saved = view.settings.targetNumbers.includes(digits)
      if (!note) return
      note.dataset.tone = !value.trim() ? '' : !saved ? 'warn' : sent && !sent.ok ? 'danger' : ''
      note.textContent = !value.trim() ? '' : !saved ? 'Not saved yet' : !sent ? '' : sent.ok ? `Last message sent ${fmtWhen(sent.at)}` : 'Last message not delivered. Trying again.'
    })
    const x = view.excel
    const state = $('#excel-state')
    if (!state) return
    const current = view.settings.excelFile && draft.excelFile.trim() === view.settings.excelFile
    const text = !current || !x ? '' : x.problem ? EXCEL_PROBLEMS[x.problem] ?? EXCEL_PROBLEMS.failed
      : x.updatedAt ? `Updated ${fmtWhen(x.updatedAt)}, ${x.count} booking${x.count === 1 ? '' : 's'}` : 'Writing the file'
    state.dataset.tone = x?.problem ? 'danger' : 'ok'
    if (state.textContent !== text) state.textContent = text
  }

  // ---------- Excel ----------
  function renderExcel(offerExample = !draft.excelFile.trim()) {
    const set = (value) => () => { draft.excelFile = value; renderExcel(); renderBar(); $('#excel').focus() }
    const input = el('input', { id: 'excel', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'excel-error excel-state',
      oninput: () => { draft.excelFile = input.value; setError('excel', ''); renderBar() } })
    input.value = draft.excelFile
    at('excel').replaceChildren(
      el('div', { class: 'field' }, el('label', { for: 'excel', text: 'Where to save it on the office computer' }), input,
        el('p', { id: 'excel-error', class: 'field-error', role: 'alert' })),
      row(offerExample ? btn(`Use ${view.excelExample}`, set(view.excelExample), 'path') : btn('Stop updating this file', set(''))),
      el('p', { id: 'excel-state', class: 'state', role: 'status' }),
      p('Your own edits in this file are overwritten.', 'hint'))
    renderNotes()
  }

  // ---------- Save bar ----------
  let saving = false
  function renderBar(message) {
    const n = changes().length
    at('bar').hidden = !n
    const text = $('p', at('bar'))
    text.dataset.tone = message ? 'danger' : ''
    text.textContent = message ?? (saving ? `Saving ${n} change${n === 1 ? '' : 's'}` : `Not saved yet: ${n} change${n === 1 ? '' : 's'}`)
    at('save').disabled = saving
    at('save').textContent = saving ? 'Saving' : 'Save changes'
    at('discard').hidden = saving
    renderNotes()
  }

  function discard() {
    reset()
    renderForm()
  }

  async function save() {
    if (saving || !changes().length) return
    // The server gets the filled-in numbers only; `at` finds the box again when it refuses one.
    const filled = draft.targetNumbers.map((value, i) => ({ value: value.trim(), i })).filter((x) => x.value)
    if (draft.forwardAll && !filled.length) return refuse({ status: 400, message: 'Add at least one WhatsApp number first.', data: { field: 'forward' } })
    const body = { ...draft, targetNumbers: filled.map((x) => x.value) }
    const list = changes()
    const send = async (password) => {
      const v = await api('/api/setup', { method: 'POST', body: { ...body, password } })
      view = v
      reset()
      saving = false
      renderForm()
      renderWa()
      renderChanged()
      onLinkChange()
      showToast('Saved. The changes work from now on.')
    }
    function refuse(err) {
      saving = false
      const { field, index } = err.data ?? {}
      const box = field === 'number' ? `number-${filled[index]?.i ?? 0}` : field
      if (field) {
        if (field === 'excel') renderExcel(true) // offers a path that works
        setError(box, err.message)
        $(`#${box}`)?.focus()
      }
      const what = { number: `WhatsApp number ${(filled[index]?.i ?? 0) + 1}`, excel: 'the Excel file', forward: 'forwarding' }[field]
      renderBar(what ? `Not saved. Fix ${what} first.` : err.status ? `Not saved: ${err.message}`
        : 'Not saved: the office computer did not answer. Your changes are still here. Try again.')
    }
    saving = true
    renderBar()
    try {
      await send()
    } catch (err) {
      if (err.data?.reason !== 'passwordNeeded') return refuse(err)
      saving = false
      renderBar()
      askPassword({ title: 'Enter your password to save', list, label: 'Save changes', action: send, onError: refuse })
    }
  }

  // ---------- Whole screen ----------
  // First visit: only the Connect step.
  function showForm() {
    const s = view.settings
    at('form').hidden = !(isOpen() || s.targetGroupIds.length || s.targetNumbers.length || s.excelFile || changes().length)
  }
  function renderForm() {
    showForm()
    renderGroups()
    renderNumbers()
    renderExcel()
    $('#forward').checked = draft.forwardAll
    setError('forward', '')
    renderBar()
  }
  function renderChanged() {
    at('changed').textContent = view.updatedAt ? `Last changed ${fmtWhen(view.updatedAt)}` : ''
  }

  function update(v) {
    const before = view
    const clean = !changes().length
    view = v
    // Saved elsewhere (another tab): shown here too, unless something is being edited.
    const fresh = !before || (clean && JSON.stringify(before.settings) !== JSON.stringify(v.settings))
    const flipped = (before?.whatsapp.status === 'open') !== isOpen()
    if (fresh) reset()
    renderWa()
    renderChanged()
    if (fresh) renderForm()
    else if (flipped) { showForm(); renderGroups() } else renderNotes()
    if (flipped && isOpen()) loadGroups()
    schedule()
  }

  async function load() {
    try {
      update(await api('/api/setup'))
      at('error').hidden = true
    } catch (err) {
      if (err.message === 'Session expired') return
      at('error').hidden = false
      $('span', at('error')).textContent = view ? 'The office computer does not answer. Trying again.' : 'Could not load the setup.'
      schedule()
    }
  }
  function schedule() {
    clearTimeout(timer)
    if (shown && view && (linking() || view.whatsapp.status === 'connecting')) timer = setTimeout(() => (document.hidden ? schedule() : load()), LINK_POLL_MS)
  }

  at('form').addEventListener('submit', (e) => { e.preventDefault(); save() })
  at('discard').addEventListener('click', () => { discard(); $('#h-setup').focus() })
  $('button', at('error')).addEventListener('click', load)
  $('#forward').addEventListener('change', (e) => { draft.forwardAll = e.target.checked; setError('forward', ''); renderBar() })

  return {
    async show() {
      shown = true
      const again = view && isOpen()
      await load()
      if (again && isOpen()) loadGroups()
    },
    hide() { shown = false; clearTimeout(timer) },
    refresh: load,
    confirmLeave,
  }
}
