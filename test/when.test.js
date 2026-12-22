import test from 'node:test'
import assert from 'node:assert/strict'
import { agreeWhen, parseWhen, showWhen } from '../backend/chat/when.js'

const NOW = Date.parse('2026-12-22T14:00:00+05:30') // a Tuesday
const read = (text) => { const w = parseWhen(text, NOW); return w && showWhen(w) }
const expect = (cases) => { for (const [want, ...texts] of cases) for (const t of texts) assert.equal(read(t), want, t) }

test('English times', () => expect([
  ['Tue 22 Dec, 5:00 pm', '5pm', '5 p.m.', 'today 5 pm', '17:00', 'today at 5pm'],
  ['Wed 23 Dec, 9:00 am', 'tomorrow 9am', 'tom 9 am', 'tmrw 9am', '2moro 9am', 'tomorrow in the morning 9', '9am'],
  ['Wed 23 Dec, 9:00 pm', 'tom 9pm', 'tomorrow night 9'],
  ['Thu 24 Dec, 6:30 pm', '24 dec 6:30pm', '24th December 6:30 pm', '24/12 18:30', 'day after tomorrow 6:30 pm'],
  ['Tue 22 Dec, 2:20 pm', 'in 20 minutes', '20 mins after'],
  ['Tue 22 Dec, 2:30 pm', 'in half an hour'],
  ['every day, 9:00 am', 'every day 9am', 'daily 9 am', 'every morning 9'],
  ['every Tuesday, 10:00 am', 'every tuesday 10 am'],
]))

test('Hindi and Hinglish times, however they are spelled', () => expect([
  ['Wed 23 Dec, 9:00 am', 'kal subah 9 baje', 'kal subha 9 bje', 'kal subeh 9 bajey', 'kal savere nau baje', 'subah subah 9 baje kal', 'कल सुबह 9 बजे', 'कल सुबह ९ बजे', 'कल सुबह नौ बजे', 'kal morning 9 baje'],
  ['Tue 22 Dec, 5:15 pm', 'aaj shaam sava 5 baje', 'aj sham sawa paanch baje', 'shaam savaa 5 bje', 'sham ko swa panch baje', 'शाम सवा पाँच बजे', 'शाम सवा पांच बजे'],
  ['Wed 23 Dec, 9:30 am', 'kal subah saade 9 baje', 'kal subah sade nau baje', 'kal subah sadhe 9 baje', 'kal subah saadhey 9', 'kal subah sarhe 9 baje', 'kal subah saarhe nao baje', 'कल सुबह साढ़े 9 बजे', 'कल सुबह साढे नौ बजे'],
  ['Tue 22 Dec, 4:45 pm', 'shaam paune 5 baje', 'sham pone panch baje', 'shaam pauney 5 bje', 'shaam poune paach baje', 'शाम पौने पाँच बजे'],
  ['Wed 23 Dec, 1:30 pm', 'kal dopahar dedh baje', 'kal dopehar derh baje', 'कल दोपहर डेढ़ बजे'],
  ['Wed 23 Dec, 2:30 pm', 'kal dopahar dhai baje', 'kal dophar dhaai baje', 'कल दोपहर ढाई बजे'],
  ['Wed 23 Dec, 12:45 pm', 'kal dopahar paune 1 baje'],
  ['Tue 22 Dec, 9:00 pm', 'raat 9 baje', 'aaj rat ko 9 baje', 'रात 9 बजे'],
  ['Thu 24 Dec, 10:00 am', 'parso subah 10 baje', 'parson subah das baje', 'परसों सुबह 10 बजे'],
  ['Tue 22 Dec, 2:20 pm', '20 minute baad', '20 minat mein', 'bees minute ke baad', '20 मिनट बाद'],
  ['Tue 22 Dec, 4:00 pm', '2 ghante baad', 'do ghnte me', '2 ghanton ke baad', '2 घंटे बाद', '2 घण्टे में'],
  ['Tue 22 Dec, 2:30 pm', 'aadhe ghante mein', 'adhe ghante baad', 'आधे घंटे में'],
  ['Tue 22 Dec, 3:30 pm', 'dedh ghante baad', 'डेढ़ घंटे में'],
  ['Tue 22 Dec, 4:30 pm', 'dhai ghante baad', 'adhai ghante mein'],
  ['Tue 22 Dec, 5:30 pm', 'saade teen ghante baad'],
  ['every day, 9:00 am', 'roz subah 9 baje', 'roj subah 9 baje', 'har din subah 9 baje', 'subah 9 baje roz', 'रोज़ सुबह 9 बजे', 'रोज सुबह 9 बजे'],
  ['every Monday, 10:00 am', 'har somvar subah 10 baje', 'har somwar ko subah 10 baje', 'har monday 10am', 'हर सोमवार सुबह 10 बजे'],
  ['Fri 25 Dec, 9:00 am', '25 dec ko subah 9 baje', '25 दिसंबर को सुबह 9 बजे', 'friday 9 am', 'shukrawar subah 9 baje'],
]))

test('unclear, past or not understood: refused, never guessed', () => {
  for (const t of ['', '9:30', '9 baje', 'kal 9 baje', 'kal', 'tomorrow', 'today 11am', 'saade 9 baje', 'raat 12 baje', 'raat 1 baje', 'subah 12 baje',
    'subah 9 pm', 'shaam 17:30', 'kal tak 5pm', 'next monday 9am', 'agle somvar subah 9 baje', 'every blue 9am', 'kal parso subah 9 baje', 'roz kal 9am',
    'sava 5:30 pm', '25:00', '9:75 am', 'in 999 days', 'ghante baad', 'saade minute baad', 'banana 9am', 'phone 5pm', 'save 5 pm', 'same day 5pm', 'bad 5pm', '5pm 6pm', '31 feb 9am', 'kal subah 9 baje se pehle']) {
    assert.equal(read(t), null, t)
  }
})

test('a time from the AI: the clock comes from the person\'s own words, the day may come from the AI', () => {
  const agree = (when, said, message = said) => { const w = agreeWhen({ when, said }, message, NOW); return w && showWhen(w) }
  assert.equal(agree('tomorrow 9:30 am', 'कल सुबह पौने दस बजे'), 'Wed 23 Dec, 9:45 am', 'seen with the real AI')
  assert.equal(agree('tomorrow 9:45 am', 'kal subah paune das baje'), 'Wed 23 Dec, 9:45 am')
  assert.equal(agree('thursday 5 pm', 'shaam 5 baje'), 'Thu 24 Dec, 5:00 pm', 'the day was said earlier')
  assert.equal(agree('tomorrow 9 am', 'subah'), 'Wed 23 Dec, 9:00 am')
  assert.equal(agree('thursday 6 pm', 'shaam 5 baje'), null, 'neither day nor time agree')
  assert.equal(agree('tomorrow 9:30 am', 'garbled', 'kal subah paune das ke aaspaas'), null)
  assert.equal(agree('in 90 minutes', 'dedh ghante baad'), 'Tue 22 Dec, 3:30 pm')
  assert.equal(agree('sometime', 'kabhi'), null)
  assert.equal(agree('tomorrow 9 am', undefined, 'x'), 'Wed 23 Dec, 9:00 am')
})
