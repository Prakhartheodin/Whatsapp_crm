import { sound } from './when.js'

// The three ways staff here write: English, Hindi (Devanagari) and Hinglish (Hindi in Roman letters).
// Matched by sound, since Roman Hindi has no fixed spelling: "kitna" also covers kitnaa and kitnna.
const HINDI = new Set(('kya hain nahi nahin haan kitna kitni kitne kab tak kal aaj parso kaise kahan kaun konsa kaunsa kyun mujhe mujhko mera meri mere '
  + 'humko hamara apna aapka aapko karna karo kardo karein dena dila dilana dilao bhejo bhejna bhejdo batao bataiye bata chahiye '
  + 'hoga hogi honge hua hogaya gaya gayi raha rahi rahe bacha bachi baaki baje subah savere shaam raat dopahar roz har ghanta baad abhi '
  + 'dhaga soot maal taiyar tayyar yaad jaldi bhai bhaiya bhaisahab wala wali waale theek thik accha acha shukriya dhanyavad namaste '
  + 'saade paune sava dhai dedh aayega aaega jayega milega mila kuch sab yeh woh isko usko lekin aur kaala safed laal').split(' ').map(sound))
// Hindi, but also English or too short to tell: they count only next to another Hindi word.
const MAYBE = new Set(['hai', 'he', 'h', 'ko', 'ki', 'ka', 'ke', 'se', 'me', 'mein', 'do', 'kar', 'par', 'to', 'na', 'ye', 'wo', 'kr', 'kl', 'ji'])
// English words that sound like one of the above.
const ENGLISH = new Set(('parse same keys our rate take day who save sub delay phone deny did mail huge shot kiss male mall bye shut bat die '
  + 'gay wall harry shame sad mile mill pun ray shade saw tear dell mere').split(' '))

/** 'hi', 'hinglish', 'en', or null when the text does not say (a number, "ok", an order id). */
export function languageOf(text) {
  if (/[\u0904-\u0939]/.test(text)) return 'hi'
  const words = text.toLowerCase().match(/[a-z]+/g) ?? []
  const sure = words.filter((w) => w.length > 2 && !ENGLISH.has(w) && !MAYBE.has(w) && HINDI.has(sound(w))).length
  const maybe = words.filter((w) => MAYBE.has(w)).length
  if (sure >= 2 || (sure && (maybe || words.length <= 4)) || (words.includes('hai') && words.length > 1)) return 'hinglish'
  return words.length >= 3 ? 'en' : null
}

const phrase = (text) => text.normalize('NFC').toLowerCase().replace(/['’]/g, '').replace(/[\s.!।]+$/, '').replace(/\s+/g, ' ')
const set = (list) => new Set(list.map(phrase))
// Whole messages only. "yes", "ok" and "haan" are not here: they may answer something else, and a sent message cannot be taken back.
const SEND = set(['send', 'send it', 'send karo', 'send kardo', 'send kar do', 'bhejo', 'bhej do', 'bhejdo', 'bhej de', 'bhej dijiye',
  'भेजो', 'भेज दो', 'भेजदो', 'भेज दें', 'भेज दीजिए', 'भेज दीजिये'])
const CANCEL = set(['cancel', 'cancel it', 'cancel karo', 'cancel kardo', 'cancel kar do', "don't send", "don't send it", 'do not send', 'mat bhejo',
  'mat bhejna', 'mat bhej', 'rehne do', 'rahne do', 'मत भेजो', 'मत भेजना', 'रहने दो', 'कैंसिल', 'कैंसल', 'कैंसिल करो', 'कैंसल करो', 'रद्द करो', 'रद्द कर दो'])
// With a draft waiting these get a clear "not sent yet": an AI's "Theek hai" would sound as if it had gone out.
const YES = set(['yes', 'yes please', 'y', 'ok', 'okay', 'k', 'sure', 'done', 'haan', 'han', 'ha', 'haa', 'haan ji', 'han ji', 'ji', 'ji haan', 'theek hai', 'thik hai',
  'theek h', 'thik h', 'sahi hai', 'हाँ', 'हां', 'हा', 'हाँ जी', 'हां जी', 'जी', 'जी हाँ', 'जी हां', 'ठीक है', 'सही है', 'ओके', '👍', '✅'])
export const isYes = (text) => YES.has(phrase(text))
// Stops a reminder that nudges until it is done. Only looked at while one is running.
const DONE = set(['done', 'its done', 'done hai', 'ho gaya', 'hogaya', 'ho gya', 'hogya', 'ho gaya hai', 'haan ho gaya', 'ho gayi', 'kar diya', 'kr diya', 'kardiya', 'kar liya',
  'kr liya', 'kar di', 'kar li', 'le li', 'le liya', 'ho gyi', 'ho gyi hai', 'ho gayi hai', 'ho gaya ji', 'ji ho gaya', 'kar diya hai', 'kr diya hai', 'kar liya hai', 'kha li', 'kha liya', 'done ji', 'हो गयी', 'हो गई है', 'कर दिया है', 'कर लिया है', 'खा ली', 'खा लिया', 'हो गया', 'हो गया है', 'हाँ हो गया', 'हां हो गया', 'हो गई', 'कर दिया', 'कर लिया', 'कर दी', 'कर ली', 'ले ली', 'ले लिया'])
export const isDone = (text) => DONE.has(phrase(text.replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '')))
export const isSend = (text) => SEND.has(phrase(text))
export const isCancel = (text) => CANCEL.has(phrase(text))

// What staff see every day. Admin commands, rare errors and delivery reports are in English only.
const SAY = {
  badTime: {
    en: 'I did not understand that time, or it has passed. Write for example 5pm, tomorrow 9am, 24 dec 6:30pm or in 20 minutes. I need to know morning or evening.',
    hinglish: 'Time samajh nahi aaya, ya nikal chuka hai. Aise likhiye: kal subah 9 baje, shaam saade 5 baje, 24 dec 6:30pm ya 20 minute baad. Subah ya shaam zaroor likhiye.',
    hi: 'समय समझ नहीं आया, या निकल चुका है। ऐसे लिखिए: कल सुबह 9 बजे, शाम साढ़े 5 बजे, 24 दिसंबर शाम 6 बजे या 20 मिनट बाद। सुबह या शाम ज़रूर लिखिए।',
  },
  badDay: {
    en: 'I did not understand that day, or it has passed. Write for example tomorrow, friday, 25 dec or in 3 days.',
    hinglish: 'Din samajh nahi aaya, ya nikal chuka hai. Aise likhiye: kal, friday, 25 dec, 25 tarikh ya 3 din mein.',
    hi: 'दिन समझ नहीं आया, या निकल चुका है। ऐसे लिखिए: कल, शुक्रवार, 25 दिसंबर, 25 तारीख या 3 दिन में।',
  },
  remind: {
    en: (when, text) => `⏰ I will remind you ${when}: ${text}`,
    hinglish: (when, text) => `⏰ Yaad dila dunga, ${when}: ${text}`,
    hi: (when, text) => `⏰ याद दिला दूँगा, ${when}: ${text}`,
  },
  remindNag: {
    en: (when, text) => `⏰ I will remind you ${when}, again and again until you write "done": ${text}`,
    hinglish: (when, text) => `⏰ Yaad dila dunga, ${when}, aur tab tak jab tak aap "ho gaya" na likhein: ${text}`,
    hi: (when, text) => `⏰ याद दिला दूँगा, ${when}, और तब तक जब तक आप "हो गया" न लिखें: ${text}`,
  },
  regular: {
    en: (when, text) => `🔄 I will look this up and send you the answer, ${when}: ${text}`,
    hinglish: (when, text) => `🔄 Main yeh dekh kar aapko bhejunga, ${when}: ${text}`,
    hi: (when, text) => `🔄 मैं यह देखकर आपको भेजूँगा, ${when}: ${text}`,
  },
  nag: {
    en: (text, last) => `⏰ ${text}\n\n${last ? 'This was the last nudge for now.' : 'Write *done* when it is done.'}`,
    hinglish: (text, last) => `⏰ ${text}\n\n${last ? 'Abhi ke liye yeh aakhri baar yaad dilaya.' : 'Ho jaye to *ho gaya* likhiye.'}`,
    hi: (text, last) => `⏰ ${text}\n\n${last ? 'अभी के लिए यह आख़िरी बार याद दिलाया।' : 'हो जाए तो *हो गया* लिखिए।'}`,
  },
  nextTime: {
    en: (when, text) => `👍 The next reminder stays: ${text}, ${when}`,
    hinglish: (when, text) => `👍 Agla reminder waise hi hai: ${text}, ${when}`,
    hi: (when, text) => `👍 अगला रिमाइंडर वैसे ही है: ${text}, ${when}`,
  },
  reminderGone: { en: (text) => `Reminder dropped: ${text}`, hinglish: (text) => `Reminder hata diya: ${text}`, hi: (text) => `रिमाइंडर हटा दिया: ${text}` },
  draft: {
    en: (name, when, text) => `Draft to ${name}${when ? `, to go out ${when}` : ''}:\n\n${text}\n\nReply *send* to ${when ? 'plan it' : 'send it'} or *cancel* to drop it.`,
    hinglish: (name, when, text) => `${name} ke liye draft${when ? `, jayega ${when}` : ''}:\n\n${text}\n\nBhejne ke liye *bhejo* likhiye, hatane ke liye *cancel*.`,
    hi: (name, when, text) => `${name} के लिए ड्राफ़्ट${when ? `, जाएगा ${when}` : ''}:\n\n${text}\n\nभेजने के लिए *भेजो* लिखिए, हटाने के लिए *रद्द करो*।`,
  },
  fromHere: {
    en: 'It comes from this number, so say who you are. I do not pass on replies.',
    hinglish: 'Yeh isi number se jayega, isliye apna naam likhiye. Unka jawab main aage nahi bhejta.',
    hi: 'यह इसी नंबर से जाएगा, इसलिए अपना नाम लिखिए। उनका जवाब मैं आगे नहीं भेजता।',
  },
  fromYou: {
    en: 'It goes out from your own number, as if you wrote it.',
    hinglish: 'Yeh aapke apne number se jayega, jaise aapne khud likha ho.',
    hi: 'यह आपके अपने नंबर से जाएगा, जैसे आपने खुद लिखा हो।',
  },
  noDraft: {
    en: 'There is no draft waiting. Drafts expire after 30 minutes and are lost on a restart. Write /message again.',
    hinglish: 'Koi draft baaki nahi hai. Draft 30 minute mein ya restart par hat jata hai. /message dobara likhiye.',
    hi: 'कोई ड्राफ़्ट बाकी नहीं है। ड्राफ़्ट 30 मिनट में या रीस्टार्ट पर हट जाता है। /message दोबारा लिखिए।',
  },
  notYet: {
    en: (name) => `Not sent yet. Reply *send* to send the draft to ${name}, or *cancel* to drop it.`,
    hinglish: (name) => `Abhi bheja nahi hai. ${name} ko bhejne ke liye *bhejo* likhiye, hatane ke liye *cancel*.`,
    hi: (name) => `अभी भेजा नहीं है। ${name} को भेजने के लिए *भेजो* लिखिए, हटाने के लिए *रद्द करो*।`,
  },
  dropped: { en: 'Draft dropped.', hinglish: 'Draft hata diya, kuch nahi bheja.', hi: 'ड्राफ़्ट हटा दिया, कुछ नहीं भेजा।' },
  nothingToDrop: { en: 'There is no draft waiting.', hinglish: 'Koi draft baaki nahi hai.', hi: 'कोई ड्राफ़्ट बाकी नहीं है।' },
  sent: { en: (name) => `Sent to ${name}.`, hinglish: (name) => `${name} ko bhej diya.`, hi: (name) => `${name} को भेज दिया।` },
  planned: {
    en: (name, when) => `Planned for ${name}, ${when}. /list shows it, /delete drops it.`,
    hinglish: (name, when) => `${name} ko jayega ${when}. /list se dekhiye, /delete se hataiye.`,
    hi: (name, when) => `${name} को जाएगा ${when}। /list से देखिए, /delete से हटाइए।`,
  },
  noAnswer: {
    en: 'I could not get an answer. Try again in a minute.',
    hinglish: 'Abhi jawab nahi mil paya. Ek minute baad phir poochiye.',
    hi: 'अभी जवाब नहीं मिल पाया। एक मिनट बाद फिर पूछिए।',
  },
  readable: {
    en: 'I can read text, voice notes, photos and PDFs, but not this kind of file.',
    hinglish: 'Main text, voice note, photo aur PDF padh sakta hoon, yeh file nahi.',
    hi: 'मैं टेक्स्ट, वॉइस नोट, फ़ोटो और PDF पढ़ सकता हूँ, यह फ़ाइल नहीं।',
  },
  tooBig: {
    en: 'That is too big for me. Voice notes up to 5 minutes, photos up to 5 MB, PDFs up to 10 MB.',
    hinglish: 'Yeh file bahut badi hai. Voice note 5 minute tak, photo 5 MB tak, PDF 10 MB tak bhejiye.',
    hi: 'यह फ़ाइल बहुत बड़ी है। वॉइस नोट 5 मिनट तक, फ़ोटो 5 MB तक, PDF 10 MB तक भेजिए।',
  },
  notHeard: {
    en: 'I could not make out any words. Say it again closer to the phone, or type it.',
    hinglish: 'Awaaz samajh nahi aayi. Phone ke paas bolkar dobara bhejiye, ya likh dijiye.',
    hi: 'आवाज़ समझ नहीं आई। फ़ोन के पास बोलकर दोबारा भेजिए, या लिख दीजिए।',
  },
  notOpened: {
    en: 'I could not open that. Send it again in a minute, or type your question.',
    hinglish: 'Yeh khul nahi paya. Ek minute baad dobara bhejiye, ya likhkar poochiye.',
    hi: 'यह खुल नहीं पाया। एक मिनट बाद दोबारा भेजिए, या लिखकर पूछिए।',
  },
  typeIt: {
    en: (name) => `Not sent yet. To send the draft to ${name} you must type *send*; a voice note is not enough.`,
    hinglish: (name) => `Abhi bheja nahi hai. ${name} ko bhejne ke liye *bhejo* likhna zaroori hai, bolna kaafi nahi.`,
    hi: (name) => `अभी भेजा नहीं है। ${name} को भेजने के लिए *भेजो* लिखना ज़रूरी है, बोलना काफ़ी नहीं।`,
  },
  taskAdded: {
    en: (text, day) => `📝 Noted: ${text}${day ? `, by ${day}` : ''}`,
    hinglish: (text, day) => `📝 Likh liya: ${text}${day ? `, ${day} tak` : ''}`,
    hi: (text, day) => `📝 लिख लिया: ${text}${day ? `, ${day} तक` : ''}`,
  },
  changed: {
    en: (old, text) => `✏️ Changed: ${old}\n→ ${text}`,
    hinglish: (old, text) => `✏️ Badal diya: ${old}\n→ ${text}`,
    hi: (old, text) => `✏️ बदल दिया: ${old}\n→ ${text}`,
  },
  summaryOn: {
    en: 'Every morning at 9 I will send you what is pending. /summary 8:30 am changes the time, /summary off stops it.',
    hinglish: 'Roz subah 9 baje pending kaam bhej dunga. Time badalne ke liye /summary 8:30 am, band karne ke liye /summary off.',
    hi: 'रोज़ सुबह 9 बजे बाकी काम भेज दूँगा। समय बदलने के लिए /summary 8:30 am, बंद करने के लिए /summary off।',
  },
  taskDone: { en: (text) => `✅ Done: ${text}`, hinglish: (text) => `✅ Ho gaya: ${text}`, hi: (text) => `✅ हो गया: ${text}` },
  tasksFull: {
    en: 'You already have 100 open tasks. Finish some first.',
    hinglish: 'Aapke 100 kaam pehle se pending hain. Pehle kuch poore kijiye.',
    hi: 'आपके 100 काम पहले से बाकी हैं। पहले कुछ पूरे कीजिए।',
  },
  noTasks: { en: 'Nothing pending. 👍', hinglish: 'Kuch pending nahi hai. 👍', hi: 'कुछ बाकी नहीं है। 👍' },
  tasks: {
    en: (lines) => `*Pending*\n${lines}\n\nDone with one? /done and its number.`,
    hinglish: (lines) => `*Pending kaam*\n${lines}\n\nHo jaye to /done aur number likhiye.`,
    hi: (lines) => `*बाकी काम*\n${lines}\n\nहो जाए तो /done और नंबर लिखिए।`,
  },
  noted: { en: (text) => `🧠 I will remember: ${text}`, hinglish: (text) => `🧠 Yaad rakhunga: ${text}`, hi: (text) => `🧠 याद रखूँगा: ${text}` },
  forgotten: { en: (text) => `Forgotten: ${text}`, hinglish: (text) => `Bhula diya: ${text}`, hi: (text) => `भुला दिया: ${text}` },
  notesFull: {
    en: 'I already remember 100 things for you. Drop some first with /notes and /forget.',
    hinglish: 'Main aapki 100 baatein yaad rakh chuka hoon. Pehle /notes aur /forget se kuch hataiye.',
    hi: 'मैं आपकी 100 बातें याद रख चुका हूँ। पहले /notes और /forget से कुछ हटाइए।',
  },
  noNotes: { en: 'I remember nothing for you yet.', hinglish: 'Abhi kuch yaad nahi rakha hai.', hi: 'अभी कुछ याद नहीं रखा है।' },
  notes: {
    en: (lines) => `*What I remember*\n${lines}\n\nDrop one with /forget and its number.`,
    hinglish: (lines) => `*Jo mujhe yaad hai*\n${lines}\n\nHatane ke liye /forget aur number likhiye.`,
    hi: (lines) => `*जो मुझे याद है*\n${lines}\n\nहटाने के लिए /forget और नंबर लिखिए।`,
  },
  secret: {
    en: 'That looks like a password, PIN or card number. I do not keep it or pass it on. Please delete it from this chat.',
    hinglish: 'Yeh password, PIN ya card number lagta hai. Main yeh na save karta hoon na aage bhejta hoon. Ise chat se delete kar dijiye.',
    hi: 'यह पासवर्ड, PIN या कार्ड नंबर लगता है। मैं इसे न सेव करता हूँ, न आगे भेजता हूँ। इसे चैट से हटा दीजिए।',
  },
  onlyLookups: {
    en: 'At a set time I can only look up company data or the internet, so I have no answer to this. Drop it with /list and /delete.',
    hinglish: 'Tay samay par main sirf company data ya internet dekh sakta hoon, isliye iska jawab nahi hai. /list aur /delete se hata dijiye.',
    hi: 'तय समय पर मैं सिर्फ़ कंपनी का डेटा या इंटरनेट देख सकता हूँ, इसलिए इसका जवाब नहीं है। /list और /delete से हटा दीजिए।',
  },
  noWeb: {
    en: 'I cannot search the web here.',
    hinglish: 'Yahan main internet par search nahi kar sakta.',
    hi: 'यहाँ मैं इंटरनेट पर खोज नहीं कर सकता।',
  },
  webFull: {
    en: 'That is a lot of web searches for one hour. Try again later.',
    hinglish: 'Ek ghante mein bahut search ho gaye. Thodi der baad try kijiye.',
    hi: 'एक घंटे में बहुत खोज हो गईं। थोड़ी देर बाद कोशिश कीजिए।',
  },
  late: { en: 'late', hinglish: 'late', hi: 'देर हो गई' },
  today: { en: 'today', hinglish: 'aaj', hi: 'आज' },
  morning: { en: '☀️ Good morning!', hinglish: '☀️ Good morning!', hi: '☀️ सुप्रभात!' },
  textOnly: {
    en: 'I can only read text messages.',
    hinglish: 'Main abhi sirf likhe hue message padh sakta hoon.',
    hi: 'मैं अभी सिर्फ़ लिखे हुए मैसेज पढ़ सकता हूँ।',
  },
}
/** say('hi', 'sent', 'Ravi') -> the text in that language; English when the language is not known yet. */
export function say(language, key, ...values) {
  const text = SAY[key][language ?? 'en']
  return typeof text === 'function' ? text(...values) : text
}
