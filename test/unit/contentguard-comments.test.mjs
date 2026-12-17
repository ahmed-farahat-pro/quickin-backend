// Unit tests for the stricter phone rules added for public listing comments
// (2026-12-16): letters standing in for digits inside a number, leet / Franco /
// compound number words, a 7-digit partial mobile, and a number split across
// the author's comments on one listing (`commentsSpellPhoneNumber`).
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { inspectContent, combinesIntoContact, commentsSpellPhoneNumber } from '../../src/lib/local/contentguard.ts'

const blocked = (t) => inspectContent(t, 'comment').blocked

describe('comment phone numbers — blocked', () => {
  const cases = {
    'lookalike letters in a number': 'O1O1234S678',
    'lone lookalike letters': 'O 1 O 1 2 3 4 S 6 7 8',
    'leet number words': 'z3r0 0ne z3r0 0ne tw0 thr33 f0ur f1v3 s1x s3v3n e1ght',
    'compound English words': 'ten ten twelve thirty four fifty six seventy eight',
    'Franco-Arabic words': 'sefr wa7ed sefr wa7ed etnen talata arba3a khamsa setta sab3a tamanya',
    'Arabic teens and compounds': 'صفر حداشر اتناشر اربعه وتلاتين خمسه وخمسين ستين',
    '7-digit partial mobile': 'whats 0101234',
    'Franco intent + short run': 'kalemny 0101234',
  }
  for (const [name, t] of Object.entries(cases)) test(name, () => assert.ok(blocked(t), `should block: ${t}`))
})

describe('comment text — allowed', () => {
  const cases = [
    'Is the pool heated in January? We are 2 adults, 3 kids',
    'Twenty minutes from the beach? thirty four people max?',
    'Is there phone signal and wifi? 4G?',
    'Can we check in at 2pm on 15 Aug for 7 nights?',
    'Price for 5 nights 12500?',
    'الشقة فيها كام اوضة؟ احنا خمسة وعشرين سنة؟',
    'عايزين نحجز من ١٥ لـ ٢٠ اغسطس لـ ٤ أفراد',
    'Do you have a 2nd floor unit? 100sqm or 120sqm?',
  ]
  for (const t of cases) test(t, () => assert.ok(!blocked(t), `should allow: ${t}`))
})

describe('number split across comments on one listing', () => {
  test('three comments spell a mobile', () => {
    assert.ok(commentsSpellPhoneNumber(['Is it near 010 beach?', 'Is the 1234 villa free?'], '5678 thanks'))
    assert.ok(combinesIntoContact(['Is it near 010 beach?', 'Is the 1234 villa free?'], '5678 thanks', 'comment').blocked)
  })
  test('trunk 0 dropped', () => assert.ok(commentsSpellPhoneNumber(['near 101 road?'], 'Villa 2345678 ok?')))
  test('country code in front', () => assert.ok(commentsSpellPhoneNumber(['+20 here', '101 234'], '5678')))
  test('dates and counts never add up', () => {
    assert.ok(!commentsSpellPhoneNumber(['dates 01/10 to 05/10?', '2 adults'], '3500 egp total?'))
    assert.ok(!commentsSpellPhoneNumber(['15/7 to 20/7', '4 adults 2 kids'], 'is 12000 ok?'))
  })
  test('a comment with no digits adds nothing', () => assert.ok(!commentsSpellPhoneNumber(['010 1234'], 'thanks!')))
  test('only the comment surface stitches this way', () =>
    assert.ok(!combinesIntoContact(['Is it near 010 beach?', 'Is the 1234 villa free?'], '5678 thanks', 'review').blocked))
})
