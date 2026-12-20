#!/usr/bin/env node
/**
 * WhatsApp flow against a real (local) database and the fake bridge: linking by
 * code, queueing, pacing claims, duplicates, a dropped number holding and
 * resuming, a guardian not on WhatsApp (Telegram fallback / failed), retries,
 * the sheikh's switch, and unlinking. Creates its own throwaway user and deletes it.
 *
 *   DATABASE_URL=postgres:///halaqa_wa_dev node scripts/smoke-whatsapp-flow.mjs
 *
 * Never run against production: it writes rows (in its own user, removed at the end).
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

process.env.HALAQA_WA_PROVIDER = 'fake'
process.env.TELEGRAM_DRY_RUN = '1'
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || 'dry-run'

const { pool } = await import('../src/lib/db.js')
const { fakeBridge } = await import('../src/lib/waBridge.js')
const wa = await import('../src/lib/waService.js')
const ns = await import('../src/lib/notificationService.js')

if (/prod/i.test(process.env.DATABASE_URL || '')) {
  console.error('Refusing: DATABASE_URL looks like production.')
  process.exit(2)
}

let clock = Date.now()
const bridge = fakeBridge({ autoLinkMs: 1000, now: () => clock })
wa._setTestHooks({ bridge, sleep: async () => {}, rnd: () => 0 })
const clearPace = () => wa._setTestHooks({})

let passed = 0
async function step(name, fn) {
  try {
    await fn()
    passed++
    console.log(`✓ ${name}`)
  } catch (e) {
    console.error(`✗ ${name}\n  ${e.stack || e.message}`)
    await cleanup()
    process.exit(1)
  }
}

const userId = randomUUID()
const uname = `wa-smoke-${userId.slice(0, 8)}`
async function cleanup() {
  await pool.query('delete from users where id=$1', [userId])
}

async function drainAll() {
  for (let i = 0; i < 20; i++) {
    clearPace()
    const r = await wa.drain({ force: true })
    const { rows } = await pool.query(`select count(*)::int n from wa_outbox where user_id=$1 and status='queued' and (next_at is null or next_at <= now())`, [userId])
    if (!rows[0].n && !r.sent) break
  }
}
const outbox = async () => (await pool.query('select o.*, l.status as log_status, l.channel from wa_outbox o left join notification_log l on l.id=o.log_id where o.user_id=$1 order by o.created_at', [userId])).rows

await pool.query(`insert into users(id, username, password_hash) values ($1,$2,'x')`, [userId, uname])
const { rows: [student] } = await pool.query(
  `insert into students(user_id, number, name, current_naqza) values ($1, 1, 'أحمد', 1) returning *`, [userId])
const g = async (name, phone) => (await pool.query(
  `insert into guardians(user_id, name, phone_e164) values ($1,$2,$3) returning id`, [userId, name, phone])).rows[0].id
const gA = await g('أبو أحمد', '+218911111111')
const gB = await g('أم أحمد', '+218922000000')      // not on WhatsApp (fake: ends 000000)
const gC = await g('عم أحمد', '+218933999999')      // sends fail (fake: ends 999999)
for (const [gid, primary] of [[gA, true], [gB, false], [gC, false]]) {
  await pool.query(`insert into guardian_students(guardian_id, student_id, is_primary, notify_on_result) values ($1,$2,$3,true)`, [gid, student.id, primary])
}
await pool.query(`insert into guardian_telegram(guardian_id, telegram_chat_id) values ($1, 555001)`, [gB])

const { rows: [session] } = await pool.query(
  `insert into sessions(student_id, week_start_date, attempt_day, thumun_id, passed, score, mode)
   values ($1, current_date, 'sun', 1, true, 95, 'naqza') returning *`, [student.id])

await step('never linked: notices go to Telegram as before', async () => {
  const stats = await ns.notifySessionResult({ userId, sessionRow: session, studentRow: student })
  assert.equal(stats.sent, 1)       // gB has Telegram
  assert.equal(stats.noLink, 2)     // gA, gC: no Telegram, no WhatsApp yet
  assert.equal((await outbox()).length, 0)
})

await step('link by code: pending, a code, then connected', async () => {
  const r = await wa.link(userId, { phone: '+218910000999' })
  assert.match(r.pairing.code, /^[A-Z0-9]{8}$/)
  assert.ok(r.pairing.ttlMs > 100000)
  let s = await wa.linkStatus(userId)
  assert.equal(s.status, 'pending')
  assert.equal(s.pairing.code, r.pairing.code)
  clock += 1500 // the sheikh typed the code on his phone
  s = await wa.linkStatus(userId)
  assert.equal(s.status, 'connected')
  assert.equal(s.phone, '+218910000999')
  assert.equal(s.everLinked, true)
  const conf = (await outbox()).filter(r => r.notification_type === 'wa_linked')
  assert.equal(conf.length, 1)
  assert.equal(conf[0].to_phone, '+218910000999')
  await pool.query(`delete from wa_outbox where user_id=$1 and notification_type='wa_linked'`, [userId])
})

await step('the status never shows the bridge token', async () => {
  const s = await wa.linkStatus(userId)
  assert.ok(!JSON.stringify(s).includes((await wa.getNumber(userId)).bridge_token))
})

await step('linked: every guardian with a phone is queued on WhatsApp (no opt-in)', async () => {
  const stats = await ns.resendSessionResultNotification(userId, session.id).then(r => r.stats)
  assert.equal(stats.queued, 3)
  const rows = await outbox()
  assert.equal(rows.length, 3)
  assert.ok(rows.every(r => r.status === 'queued' && r.log_status === 'queued' && r.channel === 'whatsapp'))
})

await step('a double tap within 10 minutes sends nothing twice', async () => {
  const stats = await ns.resendSessionResultNotification(userId, session.id).then(r => r.stats)
  assert.equal(stats.duplicate, 3)
  assert.equal((await outbox()).length, 3)
})

await step('drain: sent from the sheikh\'s number; not on WhatsApp fails clearly (no Telegram); failures retry', async () => {
  await drainAll()
  const rows = await outbox()
  const byG = Object.fromEntries(rows.map(r => [r.guardian_id, r]))
  assert.equal(byG[gA].status, 'sent')
  assert.equal(byG[gA].from_phone, '+218910000999')
  assert.equal(byG[gB].status, 'failed')
  assert.equal(byG[gB].channel, 'whatsapp')
  assert.equal(byG[gB].error, 'not_on_whatsapp')
  assert.equal(byG[gC].status, 'queued')         // retry scheduled
  assert.equal(byG[gC].attempts, 1)
  assert.equal(bridge.sent.length, 1)
  assert.equal(bridge.sent[0].to, '+218911111111')
})

await step('after 3 attempts a failing send is marked failed, with the reason in the log', async () => {
  for (let i = 0; i < 3; i++) {
    await pool.query(`update wa_outbox set next_at=now() - interval '1 second' where user_id=$1 and status='queued'`, [userId])
    await drainAll()
  }
  const row = (await outbox()).find(r => r.guardian_id === gC)
  assert.equal(row.status, 'failed')
  assert.equal(row.attempts, 3)
  assert.equal(row.log_status, 'failed')
})

await step('«إعادة المحاولة» queues the failed one again', async () => {
  const row = (await outbox()).find(r => r.guardian_id === gC)
  const r = await wa.retryFailed(userId, row.log_id)
  assert.equal(r.status, 'queued')
})

await step('the number drops: the queue holds, nothing is lost', async () => {
  bridge.drop((await wa.getNumber(userId)).bridge_token)
  await wa.sweep()
  const s = await wa.publicNumber(userId)
  assert.equal(s.status, 'disconnected')
  const row = (await outbox()).find(r => r.guardian_id === gC)
  assert.equal(row.status, 'held')
  assert.equal(row.log_status, 'held')
})

await step('while down: new notices are held for everyone, Telegram included (WhatsApp only once linked)', async () => {
  const stats = await ns.broadcastMessage({ userId, message: 'غدًا عطلة', targetType: 'all' })
  assert.equal(stats.stats.held, 3)
  assert.equal(stats.stats.sent, 0)
})

await step('relink: held notices go out', async () => {
  const r = await wa.link(userId, { phone: '+218910000999' })
  assert.ok(r.pairing.code)
  clock += 1500
  await wa.linkStatus(userId)
  const before = bridge.sent.length
  await drainAll()
  assert.ok(bridge.sent.length >= before + 1)
  const rows = await outbox()
  assert.ok(!rows.some(r => r.status === 'held'))
})

await step('the sheikh\'s switch on a guardian stops all notices to him', async () => {
  await pool.query('update guardians set notify_off=true where id=$1', [gA])
  const stats = (await ns.broadcastMessage({ userId, message: 'اختبار', targetType: 'guardians', targetIds: [gA] })).stats
  assert.equal(stats.optOut, 1)
  assert.equal(stats.queued, 0)
})

await step('weekly attendance run twice for the same week queues once', async () => {
  await pool.query('update guardians set notify_off=false where id=$1', [gA])
  await pool.query('update guardian_students set notify_weekly_attendance=true where guardian_id=$1', [gA])
  const a = await ns.sendWeeklyAttendanceNotifications({ userId })
  const b = await ns.sendWeeklyAttendanceNotifications({ userId })
  assert.ok(a.queued >= 1)
  assert.equal(a.queued, a.eligible)   /* weekly is on for every guardian by default (migration 017) */
  assert.equal(b.duplicate, a.queued)
  assert.equal(b.queued, 0)
})

await step('pause holds the queue; unpause resumes it', async () => {
  await wa.setPaused(userId, true)
  assert.ok((await outbox()).some(r => r.status === 'held'))
  await wa.setPaused(userId, false)
  assert.ok(!(await outbox()).some(r => r.status === 'held'))
})

await step('the sheikh\'s report goes to his own number', async () => {
  const r = await ns.sendAttendanceOverviewReport({ userId })
  assert.equal(r.channel, 'whatsapp')
  const row = (await outbox()).find(x => x.notification_type === 'attendance_overview_report')
  assert.equal(row.to_phone, '+218910000999')
})

await step('a crash mid-send is shown as failed, never sent twice', async () => {
  const row = (await outbox()).find(r => r.status === 'queued')
  await pool.query(`update wa_outbox set status='sending' where id=$1`, [row.id])
  await wa.startWhatsAppWorker()
  wa.stopWhatsAppWorker()
  const after = (await outbox()).find(r => r.id === row.id)
  assert.equal(after.status, 'failed')
})

await step('unlink: the session is removed and waiting notices are cancelled', async () => {
  await wa.setPaused(userId, true)
  const r = await wa.unlink(userId)
  assert.ok(r.dropped >= 1)
  assert.equal((await wa.publicNumber(userId)).status, 'unlinked')
  assert.equal(bridge.users.size, 0)
  assert.ok(!(await outbox()).some(r => ['queued', 'held'].includes(r.status)))
})

await cleanup()
await pool.end()
console.log(`\n${passed} steps passed`)
