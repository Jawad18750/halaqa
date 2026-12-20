/*
 * WhatsApp notices from the sheikh's own number (docs/WHATSAPP.md).
 *
 * LINKING. Code only, as in Fatura: the sheikh types his number, Halaqa asks
 * WhatsApp (through the bridge) for an 8-character pairing code and shows it,
 * WhatsApp notifies his phone, he types the code there. A pairing code lives
 * on one pairing socket that whatsmeow closes 160 s after connecting, so the
 * screen is told how long it has left and a socket near its end is replaced
 * (PAIR_ROUNDS times while the screen watches, then «رمز جديد»).
 *
 * SENDING. Every message is a wa_outbox row (survives restarts; the weekly
 * cron, a separate process, only inserts). This API process drains it: one
 * message at a time per number, 8 to 40 s apart, a rest every 8 to 12, and
 * hourly and daily ceilings. The device never goes «متصل» and never sends
 * «يكتب…» or a read receipt (see PRIVACY in docs/WHATSAPP.md). A failed send is
 * retried twice (2 and 4 minutes later). A number that is down holds its rows
 * («بانتظار إعادة الربط»); they go out when it is back, or are dropped after
 * three days. Nothing is sent twice: each row has a dedupe key, and a row is
 * claimed (queued → sending) before it is sent.
 *
 * Every row mirrors its state onto its notification_log row, which is what the
 * sheikh sees in سجل الرسائل.
 */
import crypto from 'crypto'
import { pool } from './db.js'
import { wuzapi, fakeBridge, sessionGone, cleanCode } from './waBridge.js'
import {
  gapMs, typingMs, restAfter, randInt, underCaps, pairErrorCode,
  MAX_ATTEMPTS, retryDelayMs, HELD_MAX_MS,
} from './waPace.js'

const PAIR_LIFE_MS = 160 * 1000
const PAIR_MARGIN_MS = 12 * 1000
const PAIR_FRESH_MS = 60 * 1000
const PAIR_ROUNDS = 3
const READY_WAIT_MS = 15 * 1000
const READY_EVERY_MS = 400
const SETTLE_MS = 1500
const PENDING_MAX_MS = 15 * 60 * 1000
const DOWN_GRACE_MS = 10 * 60 * 1000
const DRAIN_EVERY_MS = 5 * 1000
const SWEEP_EVERY_MS = 2 * 60 * 1000
const RECHECK_WA_MS = 30 * 24 * 60 * 60 * 1000

let sleep = (ms) => new Promise(r => setTimeout(r, ms))
let rnd = Math.random
let bridge = null

/* Linking milestones, for diagnosing a link that did not take. Never a code or a token; the number masked. */
const mask = (phone) => (phone ? `…${String(phone).slice(-4)}` : '?')
function note(userId, what, extra = '') {
  console.log(`[wa] ${new Date().toISOString()} user=${String(userId).slice(0, 8)} ${what}${extra ? ` ${extra}` : ''}`)
}

function coded(code, detail) {
  return Object.assign(new Error(detail || code), { waCode: code, status: 400 })
}

export function getBridge() {
  if (bridge) return bridge
  if (process.env.HALAQA_WA_PROVIDER === 'fake') {
    bridge = fakeBridge({ autoLinkMs: Number(process.env.HALAQA_WA_FAKE_AUTOLINK_MS ?? 3000) })
  } else if (process.env.HALAQA_WA_URL && process.env.HALAQA_WA_ADMIN_TOKEN) {
    bridge = wuzapi({ baseUrl: process.env.HALAQA_WA_URL, adminToken: process.env.HALAQA_WA_ADMIN_TOKEN })
  }
  return bridge
}

/** Tests only: a bridge, an instant sleep, a fixed random. */
export function _setTestHooks({ bridge: b, sleep: s, rnd: r } = {}) {
  if (b !== undefined) bridge = b
  if (s) sleep = s
  if (r) rnd = r
  pairings.clear()
  pace.clear()
}

export function isWhatsAppConfigured() {
  return Boolean(getBridge())
}

/* ── the number ─────────────────────────────────────────────────────────── */

export async function getNumber(userId) {
  const { rows } = await pool.query('select * from wa_numbers where user_id = $1', [userId])
  return rows[0] || null
}

async function patchNumber(userId, patch) {
  const keys = Object.keys(patch)
  if (!keys.length) return
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ')
  await pool.query(`update wa_numbers set ${sets}, updated_at = now() where user_id = $1`, [userId, ...keys.map(k => patch[k])])
}

async function countHeld(userId) {
  const { rows } = await pool.query(`select count(*)::int as n from wa_outbox where user_id=$1 and status='held'`, [userId])
  return rows[0].n
}

/** What the sheikh's screen may know: never the token, never the bridge user. */
export async function publicNumber(userId) {
  const n = await getNumber(userId)
  const configured = isWhatsAppConfigured()
  if (!n || n.status === 'unlinked') return { configured, status: 'unlinked', held: n ? await countHeld(userId) : 0 }
  const { rows } = await pool.query(
    `select count(*) filter (where status='held')::int as held,
            count(*) filter (where status in ('queued','sending'))::int as queued,
            count(*) filter (where status='sent' and sent_at > now() - interval '24 hours')::int as sent_day,
            count(*) filter (where status='failed' and updated_at > now() - interval '24 hours')::int as failed_day
     from wa_outbox where user_id=$1`,
    [userId]
  )
  return {
    configured,
    status: n.status,
    phone: n.phone || n.wanted_phone || '',
    linkedAt: n.linked_at,
    everLinked: Boolean(n.linked_at),
    lastSeen: n.last_seen,
    disconnectedAt: n.disconnected_at,
    downReason: n.down_reason,
    paused: n.paused,
    ...rows[0],
  }
}

/* ── state changes ──────────────────────────────────────────────────────── */

async function setLog(logId, fields) {
  if (!logId) return
  const keys = Object.keys(fields)
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ')
  await pool.query(`update notification_log set ${sets} where id = $1`, [logId, ...keys.map(k => fields[k])])
}

/** Every queued row of a number waits («بانتظار إعادة الربط»). */
async function holdAll(userId, reason) {
  const { rows } = await pool.query(
    `update wa_outbox set status='held', held_reason=$2, updated_at=now()
     where user_id=$1 and status='queued' returning log_id`,
    [userId, reason]
  )
  for (const r of rows) await setLog(r.log_id, { status: 'held' })
  return rows.length
}

/** The number is back: held rows go to the queue, oldest first; stale ones are dropped. */
async function resume(userId) {
  await dropStale(userId)
  const { rows } = await pool.query(
    `update wa_outbox set status='queued', held_reason=null, next_at=null, updated_at=now()
     where user_id=$1 and status='held' returning log_id`,
    [userId]
  )
  for (const r of rows) await setLog(r.log_id, { status: 'queued' })
  return rows.length
}

async function dropStale(userId) {
  const { rows } = await pool.query(
    `update wa_outbox set status='dropped', error='انتهت مدة الانتظار (3 أيام) قبل إعادة ربط الرقم', updated_at=now()
     where status='held' and created_at < now() - ($2::bigint * interval '1 millisecond')
       and ($1::uuid is null or user_id=$1)
     returning log_id, error`,
    [userId || null, HELD_MAX_MS]
  )
  for (const r of rows) await setLog(r.log_id, { status: 'failed', error_detail: r.error })
  return rows.length
}

async function markConnected(userId, number, phone) {
  const firstTime = !number.linked_at || (phone && number.phone && phone !== number.phone)
  await pool.query(
    `update wa_numbers set status='connected', last_seen=now(),
       phone = coalesce($2, phone),
       linked_at = case when $3 then now() else linked_at end,
       disconnected_at=null, down_since=null, down_reason=null, pending_since=null, updated_at=now()
     where user_id=$1`,
    [userId, phone || null, Boolean(firstTime)]
  )
  pairings.delete(userId)
  note(userId, 'linked', `phone=${mask(phone || number.phone)}${firstTime ? ' first' : ''}`)
  if (!number.paused) await resume(userId)
  /* The sheikh saw nothing after linking and was not sure it worked (2026-12-20): tell him, in his own chat. */
  if (number.status === 'pending' && (phone || number.phone)) await confirmToSheikh(userId, phone || number.phone)
}

export const LINKED_TEXT = [
  '✅ تم ربط رقمك بتطبيق «حلقة».',
  'من الآن تصل نتائج الامتحانات وصحائف التقييم لأولياء الأمور على واتساب من رقمك، ولا يحتاجون إلى أي خطوة.',
  'هذه رسالة تأكيد فقط.',
].join('\n')

async function confirmToSheikh(userId, phone) {
  try {
    const { rows } = await pool.query(
      `insert into notification_log(user_id, channel, status, message_preview, message_body, notification_type, recipient_label)
       values ($1, 'whatsapp', 'queued', $2, $3, 'wa_linked', 'إلى الشيخ') returning id`,
      [userId, LINKED_TEXT.slice(0, 120), LINKED_TEXT]
    )
    await enqueue({ userId, toPhone: phone, body: LINKED_TEXT, notificationType: 'wa_linked', logId: rows[0].id })
  } catch (e) {
    console.error('[wa] confirm to sheikh', e.message)
  }
}

async function markDisconnected(userId, number, why) {
  note(userId, 'disconnected', `reason=${why}`)
  await pool.query(
    `update wa_numbers set status='disconnected', disconnected_at=coalesce(disconnected_at, now()),
       down_reason=$2, pending_since=null, updated_at=now() where user_id=$1`,
    [userId, why]
  )
  pace.delete(userId)
  await holdAll(userId, 'disconnected')
}

/**
 * One number against the bridge: connected, logged out, or still pairing.
 * Run by the sweep every two minutes and by the status route while the
 * sheikh watches the screen.
 */
export async function check(userId, known) {
  const number = known ?? (await getNumber(userId))
  const b = getBridge()
  if (!number || !b || number.status === 'unlinked') return number
  let s
  try {
    s = await b.status(number.bridge_token)
  } catch (e) {
    /* The bridge itself is down: nobody's fault but ours; rows simply wait. */
    if (e?.status !== 401) return number
    s = { connected: false, loggedIn: false, phone: '' }
  }
  if (s.loggedIn && s.connected) {
    if (number.status !== 'connected' || (s.phone && s.phone !== number.phone) || number.down_since ||
        !number.last_seen || Date.now() - Date.parse(number.last_seen) > 5 * 60 * 1000) {
      await markConnected(userId, number, s.phone)
    }
    return getNumber(userId)
  }
  if (number.status === 'pending') {
    if (number.pending_since && Date.now() - Date.parse(number.pending_since) > PENDING_MAX_MS) {
      note(userId, 'pairing expired (15 min, code never accepted)')
      pairings.delete(userId)
      await b.disconnect(number.bridge_token).catch(() => {})
      if (number.linked_at) await markDisconnected(userId, number, 'pairing_expired')
      else await patchNumber(userId, { status: 'unlinked', pending_since: null })
      return getNumber(userId)
    }
    return number
  }
  if (number.status !== 'connected') return number
  if (!s.loggedIn) {
    await markDisconnected(userId, number, 'logged_out')
    return getNumber(userId)
  }
  /* Logged in but the socket is down: ask it back; call it down only if it stays down. */
  await b.connect(number.bridge_token).catch(() => {})
  const since = number.down_since || new Date().toISOString()
  if (!number.down_since) await patchNumber(userId, { down_since: since })
  if (Date.now() - Date.parse(since) > DOWN_GRACE_MS) await markDisconnected(userId, number, 'unreachable')
  return getNumber(userId)
}

let sweeping = false
export async function sweep() {
  if (sweeping || !getBridge()) return { skipped: true }
  sweeping = true
  try {
    const { rows } = await pool.query(`select * from wa_numbers where status in ('connected','pending','disconnected')`)
    for (const n of rows) {
      try { await check(n.user_id, n) } catch (e) { console.error('[wa/sweep]', n.user_id, e.message) }
    }
    await dropStale(null)
    return { checked: rows.length }
  } finally {
    sweeping = false
  }
}

/* ── linking ────────────────────────────────────────────────────────────── */

/** In memory: userId → { phone, code, sessionAt, round, expired }. */
const pairings = new Map()
const renewing = new Map()

async function waitFor(fn, ms, every) {
  for (let i = Math.max(1, Math.ceil(ms / every)); i > 0; i--) {
    const v = await fn().catch(() => null)
    if (v) return v
    if (i > 1) await sleep(every)
  }
  return null
}

/** The sheikh's bridge user, made on first use. Its token never leaves the server. */
async function ensureUser(userId, { fresh = false } = {}) {
  const b = getBridge()
  const existing = fresh ? null : await getNumber(userId)
  if (existing?.bridge_token) return existing
  const token = crypto.randomBytes(32).toString('hex')
  const name = `halaqa-${userId}`
  const { id } = await b.createUser({ name, token })
  await pool.query(
    `insert into wa_numbers(user_id, bridge_user, bridge_token, status) values ($1,$2,$3,'unlinked')
     on conflict (user_id) do update set bridge_user=excluded.bridge_user, bridge_token=excluded.bridge_token, updated_at=now()`,
    [userId, id || name, token]
  )
  return getNumber(userId)
}

/** A pairing socket ready for a code (connected, first QR shown), reused while young. */
async function openSession(userId, token, { freshMs }) {
  const b = getBridge()
  const s = await b.status(token)
  if (s.loggedIn) return { loggedIn: true }
  const p = pairings.get(userId)
  if (s.connected) {
    const age = p?.sessionAt ? Date.now() - p.sessionAt : Infinity
    if (age < freshMs) return { sessionAt: p.sessionAt, reused: true }
    await b.disconnect(token).catch(() => {})
    await waitFor(async () => !(await b.status(token)).connected, 5000, 250)
    await sleep(SETTLE_MS)
  }
  const at = Date.now()
  try {
    await b.connect(token)
  } catch (e) {
    if (!/already connected|session is active/i.test(String(e?.message || ''))) throw e
    await b.disconnect(token).catch(() => {})
    await sleep(SETTLE_MS)
    await b.connect(token)
  }
  /* whatsmeow: the first QR is the sign the socket is up; a code is asked only after it. */
  const qr = await waitFor(() => b.qr(token), READY_WAIT_MS, READY_EVERY_MS)
  if (!qr) {
    await b.disconnect(token).catch(() => {})
    throw coded('pair_not_ready')
  }
  return { sessionAt: at }
}

async function askCode(token, phone) {
  let code
  try {
    code = cleanCode(await getBridge().pairPhone(token, phone))
  } catch (e) {
    throw coded(pairErrorCode(e), e?.message)
  }
  if (code.length !== 8) throw coded('pair_failed', 'no code')
  return code
}

async function issue(userId, token, { phone, round = 0, freshMs = PAIR_FRESH_MS }) {
  const sess = await openSession(userId, token, { freshMs })
  if (sess.loggedIn) return { loggedIn: true }
  const p = pairings.get(userId)
  const code = sess.reused && p?.code && p.phone === phone ? p.code : await askCode(token, phone)
  const next = { phone, code, sessionAt: sess.sessionAt, round, expired: false }
  pairings.set(userId, next)
  note(userId, 'code issued', `phone=${mask(phone)} round=${round} socket=${sess.reused ? 'reused' : 'new'}`)
  return next
}

function pairingView(p) {
  if (!p) return null
  const expiresAt = p.sessionAt + PAIR_LIFE_MS - PAIR_MARGIN_MS
  const ttlMs = p.expired ? 0 : Math.max(0, expiresAt - Date.now())
  return {
    code: ttlMs > 0 ? p.code : '',
    phone: p.phone,
    ttlMs,
    lifeMs: PAIR_LIFE_MS - PAIR_MARGIN_MS,
    round: p.round,
    expired: ttlMs === 0,
    renews: !p.expired && p.round < PAIR_ROUNDS,
  }
}

async function livePairing(userId, number) {
  if (number?.status !== 'pending') return null
  const p = pairings.get(userId)
  if (!p) return { code: '', phone: number.wanted_phone || '', expired: true, ttlMs: 0, lifeMs: PAIR_LIFE_MS - PAIR_MARGIN_MS, round: 0, renews: false }
  if (!p.expired) {
    const age = Date.now() - p.sessionAt
    let alive = age < PAIR_LIFE_MS - PAIR_MARGIN_MS
    if (alive && age > 20 * 1000) {
      alive = Boolean((await getBridge().status(number.bridge_token).catch(() => ({ connected: true }))).connected)
    }
    if (!alive) {
      if (p.round < PAIR_ROUNDS) {
        if (!renewing.has(userId)) {
          renewing.set(userId,
            issue(userId, number.bridge_token, { phone: p.phone, round: p.round + 1, freshMs: 0 })
              .catch(e => {
                note(userId, 'renew failed', e.waCode || e.message)
                const cur = pairings.get(userId)
                if (cur) cur.expired = true
              })
              .finally(() => renewing.delete(userId)))
        }
        await renewing.get(userId)
      } else {
        p.expired = true
      }
    }
  }
  return pairingView(pairings.get(userId))
}

/** Start (or restart) linking with a pairing code for `phone` (E.164). */
export async function link(userId, { phone }) {
  const b = getBridge()
  if (!b) throw Object.assign(new Error('واتساب غير مفعّل على الخادم'), { status: 503, waCode: 'not_configured' })
  note(userId, 'link start', `phone=${mask(phone)}`)
  let number = await ensureUser(userId)
  let s
  try {
    s = await b.status(number.bridge_token)
  } catch (e) {
    if (e?.status !== 401) throw coded('bridge_down', e.message)
    /* The bridge no longer knows this sheikh (its users were reset): a new user, a clean start. */
    number = await ensureUser(userId, { fresh: true })
    s = await b.status(number.bridge_token)
  }
  if (s.loggedIn && number.status !== 'connected' && (!s.phone || s.phone === phone)) {
    await markConnected(userId, number, s.phone)
    return { linked: true }
  }
  if (s.loggedIn) {
    /* Linking another number (or again): the old session ends first. */
    await b.logout(number.bridge_token).catch(() => {})
    await waitFor(async () => !(await b.status(number.bridge_token)).loggedIn, 5000, 250)
    await sleep(SETTLE_MS)
    if (number.linked_at) await holdAll(userId, 'disconnected')
  }
  let p
  try {
    p = await issue(userId, number.bridge_token, { phone })
  } catch (e) {
    note(userId, 'link failed', e.waCode || e.message)
    pairings.delete(userId)
    if (number.linked_at) await patchNumber(userId, { status: 'disconnected', disconnected_at: number.disconnected_at || new Date(), pending_since: null })
    else await patchNumber(userId, { status: 'unlinked', pending_since: null })
    throw e
  }
  if (p.loggedIn) {
    await markConnected(userId, number, (await b.status(number.bridge_token)).phone)
    return { linked: true }
  }
  await patchNumber(userId, { status: 'pending', method: 'code', wanted_phone: phone, pending_since: new Date() })
  return { pairing: pairingView(p) }
}

/** What the linking screen polls every 3 s: linked yet? The code and its time left. */
export async function linkStatus(userId) {
  let number = await getNumber(userId)
  if (number && ['pending', 'connected'].includes(number.status)) number = await check(userId, number)
  const pub = await publicNumber(userId)
  const pairing = number?.status === 'pending' ? await livePairing(userId, number) : null
  return { ...pub, ...(pairing ? { pairing } : {}) }
}

/** A new code now («رمز جديد»), on a new socket. */
export async function newCode(userId) {
  const number = await getNumber(userId)
  if (number?.status !== 'pending') throw coded('not_pending')
  const p = pairings.get(userId)
  const phone = p?.phone || number.wanted_phone
  if (!phone) throw coded('bad_phone')
  const n = await issue(userId, number.bridge_token, { phone, round: 0, freshMs: 0 })
  if (n.loggedIn) {
    await markConnected(userId, number, (await getBridge().status(number.bridge_token)).phone)
    return { linked: true }
  }
  await patchNumber(userId, { pending_since: new Date() })
  return { pairing: pairingView(n) }
}

/** «إلغاء» on the linking screen: the pairing ends; a number linked before goes back to as it was. */
export async function cancelLink(userId) {
  const number = await getNumber(userId)
  if (number?.status !== 'pending') return publicNumber(userId)
  note(userId, 'pairing cancelled by the sheikh')
  pairings.delete(userId)
  await getBridge()?.disconnect(number.bridge_token).catch(() => {})
  if (number.linked_at) await markDisconnected(userId, number, 'pairing_cancelled')
  else await patchNumber(userId, { status: 'unlinked', pending_since: null })
  return publicNumber(userId)
}

/** «فصل الرقم»: logged out, removed from the bridge. Waiting messages are cancelled. */
export async function unlink(userId) {
  const number = await getNumber(userId)
  if (!number) return { dropped: 0 }
  const b = getBridge()
  if (b) {
    await b.logout(number.bridge_token).catch(() => b.disconnect(number.bridge_token).catch(() => {}))
    if (number.bridge_user) await b.deleteUser(number.bridge_user).catch(e => console.error('[wa/unlink]', e.message))
  }
  pairings.delete(userId)
  pace.delete(userId)
  const { rows } = await pool.query(
    `update wa_outbox set status='dropped', error='فُصل رقم واتساب قبل الإرسال', updated_at=now()
     where user_id=$1 and status in ('queued','held') returning log_id, error`,
    [userId]
  )
  for (const r of rows) await setLog(r.log_id, { status: 'failed', error_detail: r.error })
  await pool.query('delete from wa_numbers where user_id=$1', [userId])
  return { dropped: rows.length }
}

export async function setPaused(userId, paused) {
  const number = await getNumber(userId)
  if (!number) throw coded('not_linked')
  await patchNumber(userId, { paused: Boolean(paused) })
  if (paused) await holdAll(userId, 'paused')
  else if (number.status === 'connected') await resume(userId)
  return publicNumber(userId)
}

/* ── the queue ──────────────────────────────────────────────────────────── */

/**
 * One message into the queue, or nothing when its dedupe key was used before
 * (returns null then). `status` is 'queued' or 'held'.
 */
export async function enqueue({ userId, guardianId, toPhone, body, notificationType, dedupeKey, status = 'queued', logId }) {
  const { rows } = await pool.query(
    `insert into wa_outbox(user_id, guardian_id, to_phone, body, notification_type, dedupe_key, status, held_reason, log_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
     returning id`,
    [userId, guardianId || null, toPhone, body, notificationType || null, dedupeKey || null, status, status === 'held' ? 'disconnected' : null, logId || null]
  )
  if (rows[0]) poke()
  return rows[0]?.id || null
}

export async function attachLog(outboxId, logId) {
  await pool.query('update wa_outbox set log_id=$2 where id=$1', [outboxId, logId])
}

/** Whether a dedupe key was already used for this sheikh. */
export async function isDuplicate(userId, dedupeKey) {
  if (!dedupeKey) return false
  const { rows } = await pool.query('select 1 from wa_outbox where user_id=$1 and dedupe_key=$2', [userId, dedupeKey])
  return rows.length > 0
}

/** «إعادة المحاولة» on a failed row: a fresh row for the same message (the old one stays as history). */
export async function retryFailed(userId, logId) {
  const { rows } = await pool.query(
    `select o.* from wa_outbox o where o.user_id=$1 and o.log_id=$2 and o.status in ('failed','dropped')
     order by o.created_at desc limit 1`,
    [userId, logId]
  )
  const row = rows[0]
  if (!row) throw Object.assign(new Error('لا توجد رسالة فاشلة بهذا الرقم'), { status: 404 })
  const number = await getNumber(userId)
  const sendable = number?.status === 'connected' && !number.paused
  await pool.query(
    `update wa_outbox set status=$2, attempts=0, next_at=null, error=null, held_reason=$3, dedupe_key=null, updated_at=now() where id=$1`,
    [row.id, sendable ? 'queued' : 'held', sendable ? null : 'disconnected']
  )
  await setLog(logId, { status: sendable ? 'queued' : 'held', error_detail: null })
  poke()
  return { status: sendable ? 'queued' : 'held' }
}

/** In memory, per number: when it may send next, and how many since its last rest. */
const pace = new Map()
let dirty = true
let lastLook = 0
export function poke() { dirty = true }

/** Is the guardian's phone on WhatsApp? Asked once, then trusted for 30 days. */
async function guardianOnWhatsApp(token, row) {
  if (!row.guardian_id) return true
  const { rows } = await pool.query('select wa_exists, wa_checked_at from guardians where id=$1', [row.guardian_id])
  const g = rows[0]
  if (g && g.wa_checked_at && Date.now() - Date.parse(g.wa_checked_at) < RECHECK_WA_MS && g.wa_exists !== null) return g.wa_exists
  try {
    const m = await getBridge().onWhatsApp(token, [row.to_phone])
    const exists = m.has(row.to_phone) ? m.get(row.to_phone) : true
    await pool.query('update guardians set wa_exists=$2, wa_checked_at=now() where id=$1', [row.guardian_id, exists])
    return exists
  } catch (e) {
    if (sessionGone(e)) throw e
    /* The check itself failed: try the send rather than drop the message. */
    return true
  }
}

async function finish(row, fields, logFields) {
  const keys = Object.keys(fields)
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ')
  await pool.query(`update wa_outbox set ${sets}, updated_at=now() where id=$1`, [row.id, ...keys.map(k => fields[k])])
  await setLog(row.log_id, logFields)
}

/** One row from one number. */
async function sendOne(number, row) {
  const b = getBridge()
  const token = number.bridge_token
  const room = underCaps(number)
  if (!room.ok) return { waited: 'cap' }

  /* Claim it: a row is sent by one drain only, once. */
  const claim = await pool.query(`update wa_outbox set status='sending', updated_at=now() where id=$1 and status='queued' returning id`, [row.id])
  if (!claim.rows.length) return { skipped: true }

  try {
    if (!(await guardianOnWhatsApp(token, row))) {
      /* WhatsApp only once linked (the sheikh, 2026-12-20): no Telegram fallback. */
      await finish(row, { status: 'failed', error: 'not_on_whatsapp' },
        { status: 'failed', error_detail: 'هذا الرقم غير مسجّل في واتساب. تأكد من رقم ولي الأمر.' })
      return { failed: true }
    }
  } catch (e) {
    if (sessionGone(e)) {
      await pool.query(`update wa_outbox set status='queued', updated_at=now() where id=$1`, [row.id])
      await markDisconnected(number.user_id, number, 'send_refused')
      return { held: true }
    }
    throw e
  }

  let r
  try {
    /*
     * Privacy (owner, 2026-12-02): no «متصل» and no «يكتب…». The linked device
     * stays unavailable, so the sheikh never shows as online to anyone because
     * of Halaqa. A short pause stands in for the typing time.
     */
    await sleep(typingMs(row.body, rnd))
    const out = await b.sendText(token, row.to_phone, row.body)
    r = { ok: true, id: out?.id || null }
  } catch (e) {
    if (sessionGone(e)) {
      await pool.query(`update wa_outbox set status='queued', updated_at=now() where id=$1`, [row.id])
      await markDisconnected(number.user_id, number, 'send_refused')
      return { held: true }
    }
    r = { ok: false, error: String(e?.message || e).slice(0, 300) }
  }

  const attempts = (row.attempts || 0) + 1
  if (r.ok) {
    await finish(row, { status: 'sent', sent_at: new Date(), provider_id: r.id, from_phone: number.phone, attempts, error: null },
      { status: 'sent', attempt_count: attempts, error_detail: null })
    await patchNumber(number.user_id, { ...room.next, last_seen: new Date(), last_sent_at: new Date() })
    return { sent: true }
  }
  if (attempts >= MAX_ATTEMPTS) {
    await finish(row, { status: 'failed', attempts, error: r.error }, { status: 'failed', attempt_count: attempts, error_detail: r.error })
  } else {
    await finish(row, { status: 'queued', attempts, error: r.error, next_at: new Date(Date.now() + retryDelayMs(attempts)) },
      { status: 'queued', attempt_count: attempts, error_detail: r.error })
  }
  return { failed: true }
}

let draining = false
export async function drain({ force = false } = {}) {
  if (draining || !getBridge()) return { skipped: true }
  if (!force && !dirty && Date.now() - lastLook < 60 * 1000) return { skipped: 'idle' }
  draining = true
  try {
    lastLook = Date.now()
    const { rows } = await pool.query(
      `select distinct on (o.user_id) o.*
       from wa_outbox o
       where o.status='queued' and (o.next_at is null or o.next_at <= now())
       order by o.user_id, o.created_at asc`
    )
    if (!rows.length) {
      const { rows: later } = await pool.query(`select 1 from wa_outbox where status='queued' limit 1`)
      if (!later.length) dirty = false
      return { sent: 0 }
    }
    let sent = 0
    await Promise.all(rows.map(async (row) => {
      const p = pace.get(row.user_id)
      if (p && p.nextAt > Date.now()) return
      try {
        const number = await getNumber(row.user_id)
        if (!number || number.status !== 'connected' || number.paused) {
          await holdAll(row.user_id, number?.paused ? 'paused' : 'disconnected')
          return
        }
        const out = await sendOne(number, row)
        if (out.waited === 'cap') {
          pace.set(row.user_id, { nextAt: Date.now() + 5 * 60 * 1000, since: p?.since || 0 })
          return
        }
        if (out.skipped) return
        if (out.sent) sent++
        const since = (p?.since || 0) + 1
        const rest = restAfter(since, randInt(8, 12, rnd), rnd)
        pace.set(row.user_id, { nextAt: Date.now() + gapMs(rnd) + rest, since: rest ? 0 : since })
      } catch (e) {
        console.error('[wa/drain]', row.user_id, e.message)
      }
    }))
    return { sent }
  } finally {
    draining = false
  }
}

let timers = []
export async function startWhatsAppWorker() {
  if (!getBridge()) {
    console.log('[wa] not configured (HALAQA_WA_URL / HALAQA_WA_ADMIN_TOKEN): WhatsApp off')
    return
  }
  /* A row left 'sending' by a crash may or may not have gone out: never send it twice, show it as failed. */
  const { rows } = await pool.query(
    `update wa_outbox set status='failed', error='انقطع الخادم أثناء الإرسال؛ قد تكون وصلت. أعد الإرسال إن لزم.', updated_at=now()
     where status='sending' returning log_id, error`
  )
  for (const r of rows) await setLog(r.log_id, { status: 'failed', error_detail: r.error })
  const tick = () => drain().catch(e => console.error('[wa/drain]', e.message))
  const tock = () => sweep().catch(e => console.error('[wa/sweep]', e.message))
  timers.push(setTimeout(tock, 10 * 1000))
  timers.push(setInterval(tick, DRAIN_EVERY_MS))
  timers.push(setInterval(tock, SWEEP_EVERY_MS))
  console.log(`[wa] worker on (${getBridge().name})`)
}

export function stopWhatsAppWorker() {
  for (const t of timers) clearInterval(t)
  timers = []
}
