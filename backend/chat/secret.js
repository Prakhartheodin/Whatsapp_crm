// Passwords, PINs and card numbers: never kept, and never passed on to an AI.
const word = (list) => `(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{M}\\p{N}])`
const PASSWORD = new RegExp(word('pass?\\s?words?|passwd|passcode|pwd|पासवर्ड'), 'iu')
const PIN = new RegExp(word('[mt]?-?pin|otp|cvv|पिन|ओटीपी|सीवीवी'), 'giu')
// A postal code, or real pins being sold: not a secret.
const HARMLESS = new RegExp(`${word('pin\\s?code|पिन\\s?कोड')}\\D{0,12}\\d{3}\\s?\\d{3}(?!\\d)|${word('(?:safety|hair|tag|paper|drawing)\\s?pins?')}`, 'giu')
// "Panipat, PIN 132103" is an address; the same after ATM, UPI, "my"... is not.
const POSTAL = new RegExp(`${word('pin|पिन')}[\\s:.-]*\\d{6}(?!\\d)`, 'giu')
const OWN = new RegExp(word('atm|upi|bank|card|login|gpay|phonepe|paytm|my|mera|meri|mere|मेरा|मेरी|एटीएम|यूपीआई|बैंक|कार्ड'), 'iu')
const COUNTED = /^\s*(?:pcs|pieces?|pairs?|kg|rs|rupees|box|boxes|packets?|dozen|number|no)(?![a-z])/i
const CARD = /(?<!\d)(?:\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}|\d{4}([ -]?)\d{6}\2\d{5})(?!\d)/g
const NEAR = 30 // characters between "pin" and its number, on either side
const FILLER = /^(?:[\s:=,-]|(?:is|hai|h|ka|ki|for|mera|naya|new|no|number|है|का|मेरा|नया)(?![\p{L}\p{M}]))*/iu
const STATE = /^(?:is|=|:)\s*(?:expired?|wrong|not|correct|same|required|reset|changed?|galat|sahi|weak|too|needed|being|now|still|working)(?![a-z])/i

/** The check digit every real card number has; a phone number next to an order number passes only by chance. */
function luhn(digits) {
  let sum = 0
  ;[...digits].reverse().forEach((d, i) => { const n = Number(d) * (i % 2 ? 2 : 1); sum += n > 9 ? n - 9 : n })
  return sum % 10 === 0
}

/** Letters and digits mixed, as in "Abc123"; an order number (ORD-1001) is not. */
const mixed = (words) => (words.match(/[^\s,;"']+/g) ?? []).some((w) => w.length >= 5 && /\p{L}/u.test(w) && /\d/.test(w) && !/^[A-Z]{2,5}-?\d+$/.test(w))

export function hasSecret(message) {
  const plain = message.normalize('NFC').replace(/[०-९]/g, (d) => d.charCodeAt(0) - 0x966).replace(HARMLESS, ' ')
  const text = OWN.test(plain) ? plain : plain.replace(POSTAL, ' ')
  if ([...text.matchAll(CARD)].some((m) => luhn(m[0].replace(/\D/g, '')))) return true
  const at = PASSWORD.exec(text)
  if (at) {
    const after = text.slice(at.index + at[0].length)
    const value = after.replace(FILLER, '')
    if (mixed(after.slice(0, 40)) || /^[a-z]+\d+/i.test(value) || /^\d{4,}/.test(value)) return true
    if (/^\s*(?:is|=|:)\s*\S{4,}/iu.test(after) && !STATE.test(after.trim())) return true // "password is sunshine"
    if (/(?<!\S)(\S*\d\S*)\s+(?:is|hai|h|है)\s+\D{0,20}$/iu.test(text.slice(0, at.index))) return true // "Abc123 is the password"
  }
  for (const m of text.matchAll(PIN)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + NEAR).replace(/^[\s:=.-]+/, ' ').replace(/(?<=\b(?:no|is|number|hai))\s*[.:=-]+/gi, ' ')
    const before = text.slice(Math.max(0, m.index - NEAR), m.index)
    const number = /cvv|सीवीवी/i.test(m[0]) ? /(?<![\p{L}\p{N}:/.-])\d{3,4}(?![\p{L}\p{N}/])/gu : /(?<![\p{L}\p{N}:/.-])\d{4,8}(?![\p{L}\p{N}/])/gu
    if ([after, before].some((side) => [...side.matchAll(number)].some((n) => !COUNTED.test(side.slice(n.index + n[0].length))))) return true
  }
  return false
}
