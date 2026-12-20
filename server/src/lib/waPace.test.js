import test from 'node:test'
import assert from 'node:assert/strict'
import { routeFor, pairablePhone, capsFor, underCaps, gapMs, typingMs, restAfter, pairErrorCode, retryDelayMs, dayKey } from './waPace.js'
import { cleanCode, phoneOfJid, sessionGone, waDigits } from './waBridge.js'

const connected = { linked_at: '2026-11-01T00:00:00Z', status: 'connected', paused: false }

test('routeFor: never linked keeps Halaqa as before (Telegram or nothing)', () => {
  assert.equal(routeFor(null, { hasPhone: true, hasTelegram: true }), 'telegram')
  assert.equal(routeFor(null, { hasPhone: true, hasTelegram: false }), 'none')
  assert.equal(routeFor({ status: 'pending', linked_at: null }, { hasPhone: true, hasTelegram: false }), 'none')
})

test('routeFor: linked and connected queues every guardian with a phone (no opt-in)', () => {
  assert.equal(routeFor(connected, { hasPhone: true, hasTelegram: false }), 'queue')
  assert.equal(routeFor(connected, { hasPhone: true, hasTelegram: true }), 'queue')
})

test('routeFor: linked means WhatsApp only; down or paused holds, never Telegram', () => {
  const down = { ...connected, status: 'disconnected' }
  assert.equal(routeFor(down, { hasPhone: true, hasTelegram: false }), 'hold')
  assert.equal(routeFor(down, { hasPhone: true, hasTelegram: true }), 'hold')
  assert.equal(routeFor(connected, { hasPhone: false, hasTelegram: true }), 'none')
  assert.equal(routeFor({ ...connected, paused: true }, { hasPhone: true, hasTelegram: false }), 'hold')
  assert.equal(routeFor({ ...connected, status: 'pending' }, { hasPhone: true, hasTelegram: false }), 'hold')
})

test('pairablePhone: Libyan mobiles only for +218', () => {
  assert.equal(pairablePhone('+218912345678'), true)
  assert.equal(pairablePhone('+218212345678'), false)
  assert.equal(pairablePhone('+21891234567'), false)
  assert.equal(pairablePhone('+201001234567'), true)
  assert.equal(pairablePhone('0912345678'), false)
})

test('capsFor: warm-up ceilings rise with the age of the link', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  assert.deepEqual(capsFor('2026-11-30T12:00:00Z', now), { day: 60, hour: 30 })
  assert.deepEqual(capsFor('2026-11-26T12:00:00Z', now), { day: 120, hour: 40 })
  assert.deepEqual(capsFor('2026-10-01T12:00:00Z', now), { day: 250, hour: 60 })
})

test('underCaps: counts reset with a new day and a new hour', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  const n = { linked_at: '2026-11-30T12:00:00Z', day_key: dayKey(now), day_sent: 60, hour_key: 'x', hour_sent: 0 }
  assert.equal(underCaps(n, now).ok, false)
  assert.equal(underCaps({ ...n, day_key: '2026-11-30' }, now).ok, true)
})

test('pacing stays human: 8–40 s gaps, 1.5–6 s typing, rests after a run', () => {
  assert.equal(gapMs(() => 0), 8000)
  assert.ok(gapMs(() => 0.999) <= 40000)
  assert.ok(typingMs('a', () => 0.5) >= 1500)
  assert.ok(typingMs('x'.repeat(1000), () => 0.5) <= 6000)
  assert.equal(restAfter(5, 10), 0)
  assert.ok(restAfter(10, 10, () => 0) >= 120000)
})

test('retry backoff and pairing error codes', () => {
  assert.equal(retryDelayMs(1), 120000)
  assert.equal(retryDelayMs(2), 240000)
  assert.equal(pairErrorCode(new Error('phone number is not in international format')), 'bad_phone')
  assert.equal(pairErrorCode(Object.assign(new Error('x'), { status: 429 })), 'wa_rate_limited')
  assert.equal(pairErrorCode(new Error('websocket not connected')), 'pair_not_ready')
  assert.equal(pairErrorCode(new Error('??')), 'pair_failed')
})

test('bridge helpers', () => {
  assert.equal(cleanCode('abcd-efgh'), 'ABCDEFGH')
  assert.equal(phoneOfJid('218912345678:12@s.whatsapp.net'), '+218912345678')
  assert.equal(phoneOfJid('nonsense'), '')
  assert.equal(waDigits('+218 91 234'), '21891234')
  assert.equal(sessionGone(new Error('not logged in')), true)
  assert.equal(sessionGone(Object.assign(new Error('x'), { status: 401 })), true)
  assert.equal(sessionGone(new Error('timeout')), false)
})
