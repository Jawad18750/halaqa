/*
 * Pure rules for WhatsApp sending (no database, no network), unit-tested in
 * waPace.test.js. The pacing follows Fatura's own-number lane (wa-variants.js):
 * a linked personal number must not look like a machine, or WhatsApp bans it.
 */

export const TZ = 'Africa/Tripoli'

export const randInt = (lo, hi, rnd = Math.random) => Math.floor(lo + rnd() * (hi - lo + 1))

export const dayKey = (d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d))

export const hourKey = (d = new Date()) =>
  `${dayKey(d)}T${new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date(d))}`

/** The gap between two sends from one number: 8 to 40 seconds. */
export function gapMs(rnd = Math.random, { minMs = 8000, maxMs = 40000 } = {}) {
  return randInt(minMs, maxMs, rnd)
}

/** «يكتب…» for about as long as a person would take to type the text, 1.5 to 6 s. */
export function typingMs(text, rnd = Math.random) {
  const len = String(text || '').length
  const base = Math.min(6000, Math.max(1500, len * 35))
  return Math.round(base * (0.8 + rnd() * 0.4))
}

/** After a run of 8 to 12 sends the number rests 2 to 5 minutes. */
export function restAfter(sentSinceRest, every, rnd = Math.random) {
  if (sentSinceRest < every) return 0
  return randInt(2 * 60 * 1000, 5 * 60 * 1000, rnd)
}

/*
 * Ceilings by how long the number has been linked. Higher than Fatura's
 * first-days ceilings (20 a day): the sheikh's number is an old personal
 * number, and a halaqa's day is 20 to 40 results plus the weekly report.
 */
export const WARMUP = [
  { untilDay: 3, day: 60, hour: 30 },
  { untilDay: 7, day: 120, hour: 40 },
  { untilDay: Infinity, day: 250, hour: 60 },
]

export function capsFor(linkedAt, now = Date.now()) {
  const age = linkedAt ? Math.max(0, (now - Date.parse(linkedAt)) / 86400000) : 0
  const stage = WARMUP.find(w => age < w.untilDay) || WARMUP[WARMUP.length - 1]
  return { day: stage.day, hour: stage.hour }
}

/** Whether the number may send one more now, from its counters. */
export function underCaps(number, now = Date.now()) {
  const caps = capsFor(number.linked_at, now)
  const day = dayKey(now)
  const hour = hourKey(now)
  const sentDay = number.day_key === day ? Number(number.day_sent || 0) : 0
  const sentHour = number.hour_key === hour ? Number(number.hour_sent || 0) : 0
  return {
    ok: sentDay < caps.day && sentHour < caps.hour,
    caps,
    next: { day_key: day, day_sent: sentDay + 1, hour_key: hour, hour_sent: sentHour + 1 },
  }
}

/**
 * Where a notice goes, from the sheikh's number and the guardian.
 *  - 'telegram': the number was never linked (Halaqa as before), or it is down
 *    and this guardian has Telegram (the agreed fallback);
 *  - 'queue': linked and sendable;
 *  - 'hold': linked but not sendable now, and no Telegram to fall back on;
 *  - 'none': nowhere to send.
 */
export function routeFor(number, { hasPhone, hasTelegram }) {
  const linked = Boolean(number && number.linked_at)
  if (!linked) return hasTelegram ? 'telegram' : 'none'
  if (!hasPhone) return hasTelegram ? 'telegram' : 'none'
  const sendable = number.status === 'connected' && !number.paused
  if (sendable) return 'queue'
  return hasTelegram ? 'telegram' : 'hold'
}

/** A Libyan mobile is +2189XXXXXXXX; anything else needs 8 to 15 digits and a country code. */
export function pairablePhone(e164) {
  const d = String(e164 || '').replace(/\D/g, '')
  if (d.length < 8 || d.length > 15 || d.startsWith('0')) return false
  if (d.startsWith('218')) return /^2189\d{8}$/.test(d)
  return true
}

/** What a pairing-code refusal from WhatsApp means, as a code the screen turns into Arabic. */
export function pairErrorCode(e) {
  const m = String(e?.message || '')
  if (/too short|not in international|international format|bad.?phone|invalid.*(phone|jid)/i.test(m)) return 'bad_phone'
  if (/rate|overlimit|429|too many/i.test(m) || e?.status === 429) return 'wa_rate_limited'
  if (/no session|not connected|websocket/i.test(m)) return 'pair_not_ready'
  return 'pair_failed'
}

/** Retry backoff after a failed send: 2, 4 minutes, then give up (3 attempts). */
export const MAX_ATTEMPTS = 3
export function retryDelayMs(attempts) {
  return 60 * 1000 * 2 ** attempts
}

/** A held message older than this is dropped as stale: a result from days ago helps nobody. */
export const HELD_MAX_MS = 3 * 24 * 60 * 60 * 1000
