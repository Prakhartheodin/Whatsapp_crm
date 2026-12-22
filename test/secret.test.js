import test from 'node:test'
import assert from 'node:assert/strict'
import { hasSecret } from '../backend/chat/secret.js'

test('passwords, PINs, OTPs and card numbers are recognised in all three ways of writing', () => {
  for (const t of ['ATM pin 4821', 'pin: 4821', 'pin number is 4821', 'pin code is 4821', 'pin is : 4821', 'UPI pin hai 4821', 'mera ATM pin 4821 yaad rakhna', 'ATM pin mera 4821',
    '4821 is my ATM pin', '4821 mera pin hai', 'mpin 482100', 'OTP is 552211', 'OTP aaya 552211', '552211 OTP hai', 'cvv 123', 'OTP:552211', 'atm pin no.4821', 'OTP is:482913', 'pin:4821', 'PIN-4821', 'pin=4821', 'cvv:123', 'mera pin 482100', 'UPI PIN 482100', 'password change kar diya, naya Abc@1234', 'password mera 4821', 'पिन 4821', 'पिन ४८२१', 'मेरा पिन है 4821', 'ओटीपी 552211',
    'password: Abc123', 'password Abc123', 'bank password hai Abc@123', 'password for gmail is Abc123', 'Abc123 is the password', 'password is sunshine', 'pasword 1234', 'pass word: qwerty', 'wifi password = guest2026', 'पासवर्ड है abc12',
    'card 4111 1111 1111 1111', '4111111111111111', '4111-1111-1111-1111 exp 12/27', 'amex 3782 822463 10005']) assert.equal(hasSecret(t), true, t)
})

test('ordinary work messages are not', () => {
  for (const t of ['Delhi pin code 110001 wala godown', 'pincode 400001', 'pin code 110 001', 'पिन कोड 110001', 'ring spin 30s yarn', 'open-end spin 40s', 'hairpin 500 pieces', 'safety pin 500 pieces', 'pin 500 pcs',
    'Panipat, PIN 132103', 'tag pin ka rate 120', 'password reset karwana hai order 4521 ka', 'password reset karwana hai ORD-4521 ka', 'password is expired', 'password is not working', 'order 240931 9876543210', 'Ravi phone 9800000003', '+91 98000 00003', 'ORD-1001 ka status', 'password change karna hai', 'Ravi ko password reset karwana hai', 'password bhool gaya', 'naya pin banwana hai bank se',
    'shipping needs 1250 pairs', 'black yarn 40 kg', 'kal subah 9 baje yaad dilana', '25 tarikh tak 5000 lene hain', 'invoice 2026122200014521', 'GST 07AAACH7409R1ZZ', 'pinning machine 4821', 'shopping 5000', '']) assert.equal(hasSecret(t), false, t)
})
