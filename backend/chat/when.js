// Times people type, in Indian time, in English, Hindi or Hinglish: "5pm", "tomorrow 9am", "24 dec 6:30pm",
// "in 20 minutes", "every day 9am", "kal subah saade 9 baje", "2 ghante baad", "हर सोमवार सुबह 10 बजे".
import { extract } from '../pipeline/extractor.js'
import { WEEKDAYS } from '../pipeline/rules.js'

const MIN = 60_000
const DAY = 86_400_000
const IST = 330 * MIN
const UNITS = { minute: MIN, hour: 60 * MIN, day: DAY }
export const PERIODS = { day: DAY, week: 7 * DAY } // no DST in India, so adding days keeps the hour
const MAX_AHEAD = 366 * DAY

// Meaning -> words, matched exactly: English, and Hindi words too short or too close to another one to match by sound.
const EXACT = {
  '': 'at on the ko ke ki ka hi th st nd rd par को के की का ही पर',
  today: 'today', tomorrow: 'tomorrow tmrw tmr tom tomm tommorow tommorrow tomorow 2moro 2morrow 2mrw', parso: 'dayaftertomorrow',
  morning: 'morning mrng mrg', afternoon: 'afternoon', evening: 'evening evng eve', night: 'night nite', tonight: 'tonight',
  every: 'every each', everyday: 'daily everyday',
  minute: 'minute minutes min mins m', hour: 'hour hours hr hrs h', day: 'day days', in: 'in me', after: 'after bd',
  am: 'am', pm: 'pm', baje: "oclock o'clock bje bj", half0: 'half', two5: 'adhai arhai adhaai arhaai',
  1: 'one an a', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve',
  15: 'fifteen', 20: 'twenty', 30: 'thirty', 45: 'fortyfive',
  sunday: 'sunday sun', monday: 'monday mon', tuesday: 'tuesday tue tues', wednesday: 'wednesday wed', thursday: 'thursday thu thur thurs',
  friday: 'friday fri', saturday: 'saturday sat',
  jan: 'jan january', feb: 'feb february', mar: 'mar march', apr: 'apr april', may: 'may', jun: 'jun june', jul: 'jul july',
  aug: 'aug august', sep: 'sep sept september', oct: 'oct october', nov: 'nov november', dec: 'dec december',
}
// Hindi in Roman letters has no fixed spelling, so these are matched by sound (see `sound`): "sava" also covers
// sawa, savaa, sawaa. A second word is listed only where the sound itself differs.
const BY_SOUND = {
  today: 'aaj', tomorrow: 'kal', parso: 'parso parson',
  morning: 'subah savere sawera sabere', afternoon: 'dopahar dopehar dophar duphar', evening: 'shaam shyam', night: 'raat',
  every: 'har', everyday: 'roz rozana rojana',
  tarikh: 'tarikh tareek', minute: 'minat minit mint', hour: 'ghanta ghnta ghanton', day: 'din', in: 'mein', after: 'baad', baje: 'baje',
  quarter: 'sava swa', half: 'saade sarhe', less: 'paune', half0: 'aadha aadhe', one5: 'dedh derh', two5: 'dhai',
  1: 'ek', 2: 'do', 3: 'teen', 4: 'chaar', 5: 'paanch paach', 6: 'chhe chhah', 7: 'saat', 8: 'aath', 9: 'nau', 10: 'das dus', 11: 'gyarah igyarah',
  12: 'baarah', 15: 'pandrah pundrah', 20: 'bees', 30: 'tees', 45: 'paintalis',
  sunday: 'ravivar itvar etvar', monday: 'somvar sombar', tuesday: 'mangalvar mangal', wednesday: 'budhvar budh', thursday: 'guruvar veervar brihaspativar',
  friday: 'shukravar shukrvar', saturday: 'shanivar shanichar',
}
const DEVANAGARI = {
  today: 'आज', tomorrow: 'कल', parso: 'परसों परसो', morning: 'सुबह सवेरे सुबे', afternoon: 'दोपहर', evening: 'शाम', night: 'रात',
  tarikh: 'तारीख', every: 'हर', everyday: 'रोज रोजाना प्रतिदिन', minute: 'मिनट मिनिट मिनटों', hour: 'घंटा घंटे घंटों', day: 'दिन', in: 'में मे', after: 'बाद', baje: 'बजे',
  quarter: 'सवा', half: 'साढे साडे', less: 'पौने पोने', half0: 'आधा आधे', one5: 'डेढ डेड', two5: 'ढाई अढाई',
  1: 'एक', 2: 'दो', 3: 'तीन', 4: 'चार', 5: 'पांच पाच', 6: 'छह छः छे छ', 7: 'सात', 8: 'आठ', 9: 'नौ', 10: 'दस', 11: 'ग्यारह', 12: 'बारह',
  15: 'पंद्रह पन्द्रह', 20: 'बीस', 30: 'तीस', 45: 'पैंतालीस',
  sunday: 'रविवार इतवार', monday: 'सोमवार', tuesday: 'मंगलवार मंगल', wednesday: 'बुधवार बुध', thursday: 'गुरुवार गुरूवार बृहस्पतिवार', friday: 'शुक्रवार', saturday: 'शनिवार',
  jan: 'जनवरी', feb: 'फरवरी', mar: 'मार्च', apr: 'अप्रैल', may: 'मई', jun: 'जून', jul: 'जुलाई', aug: 'अगस्त', sep: 'सितंबर सितम्बर',
  oct: 'अक्टूबर अक्तूबर', nov: 'नवंबर नवम्बर', dec: 'दिसंबर दिसम्बर',
}

/** Devanagari typed with or without its dots (साढ़े / साढे), and घण्टे as घंटे. */
const plain = (w) => w.normalize('NFC').replace(/\u093c/g, '').replace(/ँ/g, 'ं').replace(/ण्ट/g, 'ंट')

/** How a Hindi word in Roman letters sounds, roughly: saade, sade, sadhe, saadhey -> "sad"; paune, pone, pauney -> "pun". */
export function sound(word) {
  const s = word.toLowerCase().replace(/(?<!^)h/g, '').replace(/w/g, 'v').replace(/z/g, 'j')
    .replace(/a{2,}/g, 'a').replace(/(?:a[uo]|[ou])+/g, 'u').replace(/(?:a[iy]|[eiy])+/g, 'i').replace(/([^aiu])\1+/g, '$1')
  return s.length > 3 ? s.replace(/[aiu]$/, '') : s
}

const exact = new Map()
const sounds = new Map()
// English words that sound like a Hindi time word ("phone 5pm" is not paune 5): left unknown, so the phrase is refused.
const ENGLISH = new Set('same save phone delay huge did parse rate shame shade take'.split(' '))
function learn(map, table, key) {
  for (const [meaning, words] of Object.entries(table)) {
    for (const word of words.split(' ')) {
      // Two meanings for one key would be a silent wrong time: refuse to start instead.
      if ((map.get(key(word)) ?? meaning) !== meaning) throw new Error(`when.js: "${word}" can mean ${map.get(key(word))} or ${meaning}`)
      map.set(key(word), meaning)
    }
  }
}
learn(exact, EXACT, (w) => w)
learn(exact, DEVANAGARI, plain)
learn(sounds, BY_SOUND, sound)

/** The phrase in the few words the grammar below knows. Unknown words stay, and make it refuse the phrase. */
function canonical(text) {
  const words = plain(text.toLowerCase()).replace(/[०-९]/g, (d) => d.charCodeAt(0) - 0x966)
    .replace(/day\s+after\s+tomorrow/g, 'dayaftertomorrow').replace(/half\s+an?\s/g, 'half ')
    .replace(/(?<![a-z])([ap])\.\s?m\.?(?![a-z])/g, '$1m').replace(/[,।]/g, ' ')
    .replace(/(?<!\S)2m[a-z]+/g, 'tomorrow') // 2moro, before digits and letters are split
    .replace(/(\d)(?=\p{L})/gu, '$1 ').replace(/([\p{L}\p{M}])(?=\d)/gu, '$1 ').split(/\s+/)
  return words.map((w) => exact.get(w) ?? (/^[a-z]+$/.test(w) && !ENGLISH.has(w) ? sounds.get(sound(w)) : undefined) ?? w)
    .map((w) => (w === 'tonight' ? 'today night' : w === 'everyday' ? 'every day' : w))
    .filter((w, i, all) => w && w !== all[i - 1]) // "subah subah"
    .join(' ')
}

const PART = { quarter: 0.25, half: 0.5, less: -0.25 }
/** "in 20 minute", "2 hour after", "one5 hour in" (dedh ghante mein) -> ms, null when it is not a duration. */
function duration(s) {
  const m = /^(in )?(?:(half0|one5|two5)|(?:(quarter|half|less)(?= ))? ?(\d{1,4})?) ?(minute|hour|day)( in| after)?$/.exec(s)
  if (!m || !(m[1] || m[6])) return null
  const [, , whole, part, n, unit] = m
  const amount = whole ? { half0: 0.5, one5: 1.5, two5: 2.5 }[whole]
    : n ? Number(n) + (part ? PART[part] : 0) : part && part !== 'half' ? 1 + PART[part] : 0 // "sava ghanta" = 1 h 15
  if (!amount || (unit === 'minute' && !Number.isInteger(amount))) return null
  return Math.round(amount * UNITS[unit])
}

/** Clock time -> "9:30 am", or null when morning or evening is not clear. */
function clock(s) {
  const m = /^(?:(morning|afternoon|evening|night) )?(?:(one5|two5)|(?:(quarter|half|less) )?(\d{1,2})(?:[:.](\d{2}))?)(?: (am|pm))?( baje)?(?: (morning|afternoon|evening|night))?$/.exec(s)
  if (!m) return null
  const [, before, whole, part, hour, minute, suffix, baje, behind] = m
  if ((before && behind) || (part && minute)) return null
  let h = whole ? { one5: 1, two5: 2 }[whole] : Number(hour)
  let min = whole || part === 'half' ? 30 : part === 'quarter' ? 15 : part === 'less' ? 45 : Number(minute ?? 0)
  if (part === 'less') h = h === 1 ? 12 : h - 1 // paune 1 = 12:45
  if (min > 59 || h > 23) return null
  const period = before ?? behind
  if (!suffix && !period) {
    // A 24-hour time says it all; "9:30" and "9 baje" do not.
    if (part || whole || !(minute || baje) || !(h > 12 || hour.startsWith('0'))) return null
    return `${h % 12 || 12}:${String(min).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`
  }
  if (h < 1 || h > 12) return null
  // "raat 12 baje" and "raat 1 baje": which date is meant differs from person to person, so they are not guessed.
  const meant = period === 'morning' ? (h <= 11 ? 'am' : null)
    : period === 'afternoon' ? (h === 12 || h <= 5 ? 'pm' : h === 11 ? 'am' : null)
      : period === 'evening' ? (h >= 3 && h <= 11 ? 'pm' : null)
        : period === 'night' ? (h >= 6 && h <= 11 ? 'pm' : null) : suffix
  if (!meant || (suffix && suffix !== meant)) return null
  return `${h}:${String(min).padStart(2, '0')} ${meant}`
}

const WEEKDAY = '(?:sun|mon|tues|wednes|thurs|fri|satur)day'
const DATE = new RegExp(`(?<!\\S)(?:\\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\\d{1,2}/\\d{1,2}(?:/(?:\\d{4}|\\d{2}))?|today|tomorrow|parso|${WEEKDAY})(?!\\S)`)
const tidy = (s) => s.replace(/\s+/g, ' ').trim()

/** "25 tarikh" -> "25/12": this month, or the next one when that day has passed. */
function dated(s, now) {
  return s.replace(/(?<!\S)(\d{1,2}) tarikh(?!\S)/, (_, d) => {
    const today = new Date(now + IST)
    const month = today.getUTCMonth() + (Number(d) < today.getUTCDate() ? 1 : 0)
    return `${d}/${(month % 12) + 1}`
  })
}

/** -> { at: ms, repeat: null | 'day' | 'week' }, or null when it is unclear or not in the future: never a guess. */
export function parseWhen(text, now) {
  let s = dated(canonical(text), now)
  const ms = duration(s)
  if (ms) return future({ at: now + ms, repeat: null }, now)
  s = tidy(s.replace(/(?<!\S)in(?!\S)/g, ' ')) // "in the morning", "subah mein"

  let repeat = null
  let weekday = -1
  const every = new RegExp(`(?<!\\S)every (day(?!\\S)|${WEEKDAY}|(?=morning|afternoon|evening|night))`).exec(s)
  if (every) {
    s = tidy(s.replace(every[0], ' '))
    weekday = WEEKDAYS.findIndex((names) => names.includes(every[1]))
    repeat = weekday >= 0 ? 'week' : 'day'
  }
  const date = DATE.exec(s)?.[0] ?? ''
  if (date && repeat) return null
  const time = clock(tidy(s.replace(date, ' ')))
  if (!time) return null
  // The booking extractor works out the calendar: past dates, "kal" just after midnight, today's own weekday name.
  let at = extract(`${date} ${time}`, new Date(now)).tripDateTime?.getTime()
  if (!at) return null
  if (weekday >= 0) while (new Date(at + IST).getUTCDay() !== weekday) at += DAY
  return future({ at, repeat }, now)
}

const DIVIDED = new Set(['quarter', 'half', 'less', 'one5', 'two5'])
/**
 * A reminder time from the AI: `when` is its English version, `said` the person's own words, `message` all they wrote.
 * The AI is good at which day is meant (also from earlier messages) but has read "paune das" (9:45) as 9:30, so the
 * clock time comes from the person's words whenever the strict reader above understands them. null = ask.
 */
export function agreeWhen({ when, said }, message, now) {
  const ai = parseWhen(when, now)
  const own = parseWhen(said ?? '', now)
  if (!ai) return own
  const minutes = (w) => Math.floor((w.at + IST) / MIN) % 1440
  const date = (w) => Math.floor((w.at + IST) / DAY)
  if (own) {
    if (own.at === ai.at && own.repeat === ai.repeat) return own
    if (minutes(own) === minutes(ai)) return ai // "9 baje" with "kal" said earlier: the AI knows the day
    return date(own) === date(ai) && own.repeat === ai.repeat ? own : null
  }
  // Not readable as a whole, but it holds sava, saade, paune...: only accept a time that fits such a word.
  const words = canonical(message).split(' ')
  if (words.some((w) => DIVIDED.has(w)) && !words.includes('hour')) {
    const fits = { quarter: 15, half: 30, less: 45, one5: 30, two5: 30 }
    if (!words.some((w) => fits[w] === minutes(ai) % 60)) return null
  }
  return ai
}

/** A day to have something done by: "friday tak", "25 tarikh", "kal shaam 5 baje tak". -> { at: ms, dayOnly } or null. */
export function parseDay(text, now) {
  const s = text.replace(/(?<![\p{L}\p{M}])(?:by|until|till|before|tak|tk|tak|तक)(?![\p{L}\p{M}])/giu, ' ')
  const exactTime = parseWhen(s, now)
  if (exactTime?.repeat) return null
  if (exactTime) return /(?<!\S)day(?!\S)/.test(canonical(s)) ? { at: dayStart(exactTime.at) + DAY - MIN, dayOnly: true } : { at: exactTime.at, dayOnly: false } // "3 din mein"
  const day = dated(canonical(s), now)
  if (DATE.exec(day)?.[0] !== day) return null
  const at = extract(`${day} 11:59 pm`, new Date(now)).tripDateTime?.getTime()
  return at && future({ at }, now) ? { at, dayOnly: true } : null
}

/** The same check as agreeWhen, for a day. The AI knows today's date, so it may settle "next monday" or "month end". */
export function agreeDay({ when, said }, now) {
  const ai = parseDay(when ?? '', now)
  const own = parseDay(said ?? '', now)
  if (!ai || !own) return own ?? ai
  const date = (w) => Math.floor((w.at + IST) / DAY)
  return date(ai) === date(own) ? own : null
}

/** "Fri 25 Dec", with the time when there is one. */
export const showDay = ({ at, dayOnly }) => (dayOnly ? showWhen({ at }).split(',')[0] : showWhen({ at }))
/** The start of the day (India) that holds this moment. */
export const dayStart = (ms) => Math.floor((ms + IST) / DAY) * DAY - IST

const future = (w, now) => (w.at > now && w.at - now <= MAX_AHEAD ? w : null)

/** "Tue 23 Dec, 9:00 am", plus the repeat. */
export function showWhen({ at, repeat }) {
  const part = (options) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options }).format(new Date(at))
  const day = part({ weekday: 'short' })
  const time = part({ hour: 'numeric', minute: '2-digit', hour12: true })
  if (repeat === 'day') return `every day, ${time}`
  if (repeat === 'week') return `every ${part({ weekday: 'long' })}, ${time}`
  return `${day} ${part({ day: 'numeric' })} ${part({ month: 'short' })}, ${time}`
}
