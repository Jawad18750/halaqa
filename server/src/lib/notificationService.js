import { randomUUID } from 'crypto'
import { pool } from './db.js'
import { sendMessage, shouldRetry, isTelegramConfigured } from './telegramBot.js'
import { buildSessionResultMessage } from './sessionMessage.js'
import { getUserSettings } from './userSettings.js'
import {
  buildAttendanceOverview,
  buildAttendanceOverviewReportMessage,
  buildWeeklyAttendanceGuardianMessage,
} from './attendanceService.js'
import { normalizePhoneE164, phonesEquivalent } from './phone.js'
import { getNumber, enqueue, isWhatsAppConfigured } from './waService.js'
import { routeFor } from './waPace.js'
import { athmanInWeekOf } from './reportCard.js'

const RETRY_DELAY_MS = 2000
const PREVIEW_MAX = 120

function messagePreviewFromBody(body) {
  return String(body || '').slice(0, PREVIEW_MAX)
}

async function logNotification(row) {
  const body = row.messageBody ?? row.messagePreview ?? ''
  const { rows } = await pool.query(
    `insert into notification_log(
       user_id, guardian_id, student_id, session_id, broadcast_id,
       channel, status, message_preview, message_body, error_detail,
       attempt_count, notification_type, batch_id, recipient_label
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     returning id`,
    [
      row.userId,
      row.guardianId || null,
      row.studentId || null,
      row.sessionId || null,
      row.broadcastId || null,
      row.channel || 'telegram',
      row.status,
      messagePreviewFromBody(body),
      body || null,
      row.errorDetail || null,
      row.attemptCount || 1,
      row.notificationType || null,
      row.batchId || null,
      row.recipientLabel || null,
    ]
  )
  return rows[0]?.id || null
}

async function sendToGuardian({
  userId,
  guardianId,
  studentId,
  sessionId,
  broadcastId,
  chatId,
  text,
  notificationType,
  batchId,
  recipientLabel,
}) {
  const logBase = {
    userId,
    guardianId,
    studentId,
    sessionId,
    broadcastId,
    messageBody: text,
    notificationType,
    batchId,
    recipientLabel,
  }

  if (!isTelegramConfigured()) {
    await logNotification({
      ...logBase,
      status: 'failed',
      errorDetail: 'TELEGRAM_BOT_TOKEN not configured',
    })
    return 'failed'
  }

  let attemptCount = 1
  try {
    await sendMessage(chatId, text)
    await logNotification({
      ...logBase,
      status: 'sent',
      attemptCount,
    })
    return 'sent'
  } catch (e) {
    if (shouldRetry(e)) {
      await new Promise(r => setTimeout(r, RETRY_DELAY_MS))
      attemptCount = 2
      try {
        await sendMessage(chatId, text)
        await logNotification({
          ...logBase,
          status: 'sent',
          attemptCount,
        })
        return 'sent'
      } catch (e2) {
        await logNotification({
          ...logBase,
          status: 'failed',
          errorDetail: e2.message,
          attemptCount,
        })
        return 'failed'
      }
    }
    await logNotification({
      ...logBase,
      status: 'failed',
      errorDetail: e.message,
      attemptCount,
    })
    return 'failed'
  }
}

/** The WhatsApp number of a sheikh, read once per batch; null when WhatsApp is off on this server. */
async function numberFor(userId) {
  if (!isWhatsAppConfigured()) return null
  try {
    return await getNumber(userId)
  } catch (e) {
    console.error('[notification] wa number', e.message)
    return null
  }
}

/** A short-lived key part: the same manual action twice within 10 minutes is one action (a double tap). */
function tapBucket() {
  return Math.floor(Date.now() / (10 * 60 * 1000))
}

/**
 * One notice to one guardian, by the agreed route (waPace.routeFor):
 * WhatsApp from the sheikh's number when it is linked (queued, or held while
 * it is down), Telegram when it was never linked or as the fallback, and
 * nothing for a guardian the sheikh switched off or who sent «إيقاف».
 * Returns 'sent' | 'failed' | 'queued' | 'held' | 'noLink' | 'optOut' | 'duplicate'.
 */
async function deliver({
  userId, number, recipient, text, notificationType,
  studentId, sessionId, broadcastId, batchId, recipientLabel, dedupeKey,
}) {
  const logBase = {
    userId,
    guardianId: recipient.guardian_id,
    studentId,
    sessionId,
    broadcastId,
    messageBody: text,
    notificationType,
    batchId,
    recipientLabel,
  }
  if (recipient.notify_off || recipient.opt_out) {
    await logNotification({ ...logBase, status: 'opt_out' })
    return 'optOut'
  }
  const route = routeFor(number, {
    hasPhone: Boolean(recipient.phone_e164),
    hasTelegram: Boolean(recipient.telegram_chat_id),
  })
  if (route === 'telegram') {
    return sendToGuardian({ ...logBase, chatId: recipient.telegram_chat_id, text })
  }
  if (route === 'none') {
    await logNotification({ ...logBase, status: 'no_telegram_link' })
    return 'noLink'
  }
  const status = route === 'queue' ? 'queued' : 'held'
  const logId = await logNotification({ ...logBase, channel: 'whatsapp', status })
  const outboxId = await enqueue({
    userId,
    guardianId: recipient.guardian_id,
    toPhone: recipient.phone_e164,
    body: text,
    notificationType,
    dedupeKey,
    status,
    logId,
  })
  if (!outboxId) {
    /* Already sent or waiting: no second message, no second log line. */
    await pool.query('delete from notification_log where id=$1', [logId])
    return 'duplicate'
  }
  return status
}

function count(stats, status) {
  if (status === 'sent') stats.sent++
  else if (status === 'failed') stats.failed++
  else if (status === 'queued') stats.queued++
  else if (status === 'held') stats.held++
  else if (status === 'noLink') stats.noLink++
  else if (status === 'optOut') stats.optOut++
  else if (status === 'duplicate') stats.duplicate++
}

const emptyStats = () => ({ sent: 0, failed: 0, queued: 0, held: 0, noLink: 0, optOut: 0, duplicate: 0 })

export async function notifySessionResult({ userId, sessionRow, studentRow, manual = false }) {
  const stats = { ...emptyStats(), skippedNoRecipient: false, total: 0 }
  try {
    const studentId = sessionRow.student_id
    const studentName = studentRow?.name || 'الطالب'
    const { rows: recipients } = await pool.query(
      `select distinct g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from guardian_students gs
       join guardians g on g.id = gs.guardian_id and g.user_id = $1
       left join guardian_telegram gt on gt.guardian_id = g.id
       where gs.student_id = $2
         and (gs.is_primary = true or gs.notify_on_result = true)`,
      [userId, studentId]
    )

    const settings = await getUserSettings(userId)
    /* The count is an extra: if it fails, the result still goes out. */
    const athman = await athmanInWeekOf(studentId, sessionRow.attempt_at || sessionRow.created_at)
      .catch(e => { console.error('[notification] athman count failed', e.message); return null })
    const text = buildSessionResultMessage({
      studentName,
      student: studentRow,
      session: sessionRow,
      athman,
      sheikhName: settings?.sheikh_name,
      masjidName: settings?.masjid_name,
    })

    stats.total = recipients.length

    if (!recipients.length) {
      stats.skippedNoRecipient = true
      await logNotification({
        userId,
        studentId,
        sessionId: sessionRow.id,
        status: 'skipped_no_recipient',
        messageBody: text,
        notificationType: 'session_result',
      })
      return stats
    }

    const number = await numberFor(userId)
    for (const r of recipients) {
      const status = await deliver({
        userId,
        number,
        recipient: r,
        text,
        notificationType: 'session_result',
        studentId,
        sessionId: sessionRow.id,
        dedupeKey: `session:${sessionRow.id}:${r.guardian_id}${manual ? `:m${tapBucket()}` : ''}`,
      })
      count(stats, status)
    }
    return stats
  } catch (e) {
    console.error('[notification] notifySessionResult failed', e.message)
    return stats
  }
}

export async function resendSessionResultNotification(userId, sessionId) {
  const { rows: sessionRows } = await pool.query(
    `select s.*
     from sessions s
     join students st on st.id = s.student_id
     where s.id = $1 and st.user_id = $2`,
    [sessionId, userId]
  )
  if (!sessionRows.length) {
    throw Object.assign(new Error('المحاولة غير موجودة'), { status: 404 })
  }
  const sessionRow = sessionRows[0]
  const { rows: studentRows } = await pool.query(
    `select id, name, current_naqza, memorization_thumun_id, memorization_surah, qalam_count
     from students where id = $1 and user_id = $2`,
    [sessionRow.student_id, userId]
  )
  if (!studentRows.length) {
    throw Object.assign(new Error('الطالب غير موجود'), { status: 404 })
  }
  const stats = await notifySessionResult({
    userId,
    sessionRow,
    studentRow: studentRows[0],
    manual: true,
  })
  return { sessionId, stats }
}

function buildSessionAttendanceFooter({ sheikhName, masjidName }) {
  const parts = []
  if (masjidName) parts.push(`🕌 ${masjidName}`)
  if (sheikhName) parts.push(`بإشراف الشيخ ${sheikhName}`)
  return parts.join('\n')
}

// Weekly attendance messages are intended for Saturday evening in Africa/Tripoli,
// after the configured halaqa week has ended. This function is side-effectful and
// can be called by a scheduler or maintenance route; it never sends daily/per-scan pings.
export async function sendWeeklyAttendanceNotifications({ userId, from, to } = {}) {
  const settings = await getUserSettings(userId)
  const overview = await buildAttendanceOverview(userId, { from, to })
  const stats = { ...emptyStats(), skipped: 0, eligible: 0 }
  const number = await numberFor(userId)

  const { rows } = await pool.query(
    `select gs.student_id, gs.guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out,
            st.name as student_name, st.memorization_thumun_id, st.memorization_surah
     from guardian_students gs
     join guardians g on g.id = gs.guardian_id and g.user_id = $1
     join students st on st.id = gs.student_id and st.user_id = $1
     left join guardian_telegram gt on gt.guardian_id = g.id
     where gs.notify_weekly_attendance = true
     order by st.number asc`,
    [userId]
  )
  stats.eligible = rows.length
  const batchId = randomUUID()

  const byStudent = new Map(overview.students.map(student => [student.id, student]))
  for (const row of rows) {
    const student = byStudent.get(row.student_id)
    if (!student) {
      stats.skipped++
      continue
    }
    const summary = {
      from: overview.from,
      to: overview.to,
      presentCount: student.presentCount,
      absentCount: student.absentCount,
      studyDayCount: student.studyDayCount,
    }
    const text = buildWeeklyAttendanceGuardianMessage({
      studentName: row.student_name,
      student: { memorization_thumun_id: row.memorization_thumun_id, memorization_surah: row.memorization_surah },
      summary,
      statuses: student.statuses,
      sheikhName: settings?.sheikh_name,
      masjidName: settings?.masjid_name,
    })
    const status = await deliver({
      userId,
      number,
      recipient: row,
      text,
      notificationType: 'weekly_attendance',
      studentId: row.student_id,
      batchId,
      /* The cron run twice for one week sends once. */
      dedupeKey: `weekly:${overview.from}:${overview.to}:${row.guardian_id}:${row.student_id}`,
    })
    count(stats, status)
  }

  return { ...stats, from: overview.from, to: overview.to, batchId }
}

async function resolveSheikhReportChatId(userId) {
  const chatIdEnv = String(process.env.TELEGRAM_REPORT_CHAT_ID || '').trim()
  if (chatIdEnv) return { chatId: chatIdEnv, guardianId: null }

  const phoneRaw = String(process.env.TELEGRAM_REPORT_PHONE || '').trim()
  if (!phoneRaw) {
    throw Object.assign(
      new Error('اضبط TELEGRAM_REPORT_PHONE أو TELEGRAM_REPORT_CHAT_ID في server/.env'),
      { status: 400 }
    )
  }
  const phoneE164 = normalizePhoneE164(phoneRaw)
  if (!phoneE164) {
    throw Object.assign(new Error('رقم Telegram غير صالح في الإعدادات'), { status: 400 })
  }

  const { rows } = await pool.query(
    `select g.id as guardian_id, g.phone_e164, gt.telegram_chat_id
     from guardians g
     join guardian_telegram gt on gt.guardian_id = g.id
     where g.user_id = $1 and coalesce(gt.opt_out, false) = false`,
    [userId]
  )
  const linked = rows.find(row => phonesEquivalent(row.phone_e164, phoneE164))
  if (linked?.telegram_chat_id) {
    return { chatId: String(linked.telegram_chat_id), guardianId: linked.guardian_id }
  }

  throw Object.assign(
    new Error(
      'لم يتم العثور على ربط Telegram لهذا الرقم. أرسل /start للبوت ثم أضف الرقم كولي أمر مربوط، أو ضع TELEGRAM_REPORT_CHAT_ID في server/.env'
    ),
    { status: 400 }
  )
}

export async function sendAttendanceOverviewReport({ userId, from, to } = {}) {
  const number = await numberFor(userId)
  if (number?.status === 'connected' && !number.paused && number.phone) {
    /* To the sheikh himself, from his own number (WhatsApp's «أنا» chat). */
    const settings = await getUserSettings(userId)
    const overview = await buildAttendanceOverview(userId, { from, to })
    const text = buildAttendanceOverviewReportMessage(overview, settings)
    const logId = await logNotification({
      userId, channel: 'whatsapp', status: 'queued', messageBody: text,
      notificationType: 'attendance_overview_report', recipientLabel: 'إلى الشيخ',
    })
    const id = await enqueue({
      userId, toPhone: number.phone, body: text, notificationType: 'attendance_overview_report',
      dedupeKey: `report:${overview.from}:${overview.to}:${tapBucket()}`, logId,
    })
    if (!id) await pool.query('delete from notification_log where id=$1', [logId])
    return { ok: true, status: id ? 'queued' : 'duplicate', channel: 'whatsapp', from: overview.from, to: overview.to }
  }
  if (!isTelegramConfigured()) {
    throw Object.assign(new Error('Telegram غير مفعّل على الخادم'), { status: 503 })
  }
  const settings = await getUserSettings(userId)
  const overview = await buildAttendanceOverview(userId, { from, to })
  const text = buildAttendanceOverviewReportMessage(overview, settings)
  const { chatId, guardianId } = await resolveSheikhReportChatId(userId)
  const status = await sendToGuardian({
    userId,
    guardianId,
    chatId,
    text,
    notificationType: 'attendance_overview_report',
    recipientLabel: 'إلى الشيخ',
  })
  if (status !== 'sent') {
    throw Object.assign(new Error('تعذّر إرسال التقرير على Telegram'), { status: 502 })
  }
  return { ok: true, status, from: overview.from, to: overview.to }
}

export async function broadcastMessage({ userId, message, targetType, targetId, targetIds }) {
  const stats = emptyStats()

  const broadcastQ = await pool.query(
    `insert into broadcasts(user_id, message_text, target_type, target_id)
     values($1, $2, $3, $4) returning id`,
    [userId, message, targetType, targetId || null]
  )
  const broadcastId = broadcastQ.rows[0].id

  let guardians = []

  if (targetType === 'all') {
    const { rows } = await pool.query(
      `select distinct g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from guardians g
       left join guardian_telegram gt on gt.guardian_id = g.id
       where g.user_id = $1`,
      [userId]
    )
    guardians = rows
  } else if (targetType === 'student') {
    if (!targetId) throw Object.assign(new Error('targetId مطلوب'), { status: 400 })
    const owned = await pool.query(
      'select id from students where id=$1 and user_id=$2',
      [targetId, userId]
    )
    if (!owned.rows.length) throw Object.assign(new Error('الطالب غير موجود'), { status: 404 })

    const { rows } = await pool.query(
      `select distinct g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from guardian_students gs
       join guardians g on g.id = gs.guardian_id and g.user_id = $1
       left join guardian_telegram gt on gt.guardian_id = g.id
       where gs.student_id = $2`,
      [userId, targetId]
    )
    guardians = rows
  } else if (targetType === 'family') {
    if (!targetId) throw Object.assign(new Error('targetId مطلوب'), { status: 400 })
    const familyQ = await pool.query(
      'select id from families where id=$1 and user_id=$2',
      [targetId, userId]
    )
    if (!familyQ.rows.length) throw Object.assign(new Error('العائلة غير موجودة'), { status: 404 })

    const { rows } = await pool.query(
      `select distinct g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from family_students fs
       join guardian_students gs on gs.student_id = fs.student_id
       join guardians g on g.id = gs.guardian_id and g.user_id = $1
       left join guardian_telegram gt on gt.guardian_id = g.id
       where fs.family_id = $2`,
      [userId, targetId]
    )
    guardians = rows
  } else if (targetType === 'guardians') {
    const ids = Array.isArray(targetIds) ? targetIds.filter(Boolean) : []
    if (!ids.length) throw Object.assign(new Error('اختر ولياً واحداً على الأقل'), { status: 400 })

    const { rows } = await pool.query(
      `select g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from guardians g
       left join guardian_telegram gt on gt.guardian_id = g.id
       where g.user_id = $1 and g.id = any($2::uuid[])`,
      [userId, ids]
    )
    if (!rows.length) throw Object.assign(new Error('أولياء الأمور غير موجودين'), { status: 404 })
    guardians = rows
  } else {
    throw Object.assign(new Error('targetType غير صالح'), { status: 400 })
  }

  const number = await numberFor(userId)
  for (const g of guardians) {
    const status = await deliver({
      userId,
      number,
      recipient: g,
      text: message,
      notificationType: 'broadcast',
      broadcastId,
      dedupeKey: `broadcast:${broadcastId}:${g.guardian_id}`,
    })
    count(stats, status)
  }

  return { broadcastId, stats }
}

const LOG_SELECT = `
  select nl.id, nl.status, nl.message_preview, nl.message_body, nl.error_detail,
         nl.created_at, nl.student_id, nl.guardian_id, nl.session_id, nl.broadcast_id,
         nl.notification_type, nl.batch_id, nl.recipient_label, nl.channel,
         nl.attempt_count,
         coalesce(nl.message_body, nl.message_preview, b.message_text) as resolved_body,
         g.name as guardian_name,
         s.name as student_name,
         s.number as student_number
  from notification_log nl
  left join guardians g on g.id = nl.guardian_id
  left join students s on s.id = nl.student_id
  left join broadcasts b on b.id = nl.broadcast_id
`

function buildLogWhere(userId, filters = {}) {
  const params = [userId]
  let where = 'nl.user_id = $1'

  if (filters.studentId) {
    params.push(filters.studentId)
    where += ` and nl.student_id = $${params.length}`
  }
  if (filters.guardianId) {
    params.push(filters.guardianId)
    where += ` and nl.guardian_id = $${params.length}`
  }
  if (filters.sessionId) {
    params.push(filters.sessionId)
    where += ` and nl.session_id = $${params.length}`
  }
  if (filters.broadcastId) {
    params.push(filters.broadcastId)
    where += ` and nl.broadcast_id = $${params.length}`
  }
  if (filters.type && filters.type !== 'all') {
    if (filters.type === 'telegram_linked') {
      where += ` and (nl.notification_type = 'telegram_linked' or nl.status = 'telegram_linked')`
    } else {
      params.push(filters.type)
      where += ` and nl.notification_type = $${params.length}`
    }
  }
  if (filters.status && filters.status !== 'all') {
    params.push(filters.status)
    where += ` and nl.status = $${params.length}`
  }
  if (filters.from) {
    params.push(filters.from)
    where += ` and nl.created_at >= $${params.length}::date`
  }
  if (filters.to) {
    params.push(filters.to)
    where += ` and nl.created_at < ($${params.length}::date + interval '1 day')`
  }
  if (filters.search?.trim()) {
    params.push(`%${filters.search.trim()}%`)
    where += ` and (g.name ilike $${params.length} or s.name ilike $${params.length})`
  }

  return { where, params }
}

export async function getNotificationLog(userId, filters = {}) {
  const { where, params } = buildLogWhere(userId, filters)
  const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200)
  const offset = Math.max(Number(filters.offset) || 0, 0)
  params.push(limit)
  params.push(offset)

  const { rows } = await pool.query(
    `${LOG_SELECT}
     where ${where}
     order by nl.created_at desc
     limit $${params.length - 1} offset $${params.length}`,
    params
  )
  return rows.map(row => ({
    ...row,
    message_body: row.resolved_body || row.message_body || row.message_preview,
  }))
}

export async function getNotificationLogEntry(userId, entryId) {
  const { rows } = await pool.query(
    `select nl.id, nl.status, nl.message_preview, nl.message_body, nl.error_detail,
            nl.created_at, nl.student_id, nl.guardian_id, nl.session_id, nl.broadcast_id,
            nl.notification_type, nl.batch_id, nl.recipient_label, nl.channel,
            nl.attempt_count,
            coalesce(nl.message_body, nl.message_preview, b.message_text) as resolved_body,
            g.name as guardian_name,
            s.name as student_name,
            s.number as student_number,
            sess.passed as session_passed,
            sess.score as session_score,
            sess.attempt_at as session_attempt_at
     from notification_log nl
     left join guardians g on g.id = nl.guardian_id
     left join students s on s.id = nl.student_id
     left join broadcasts b on b.id = nl.broadcast_id
     left join sessions sess on sess.id = nl.session_id
     where nl.user_id = $1 and nl.id = $2
     limit 1`,
    [userId, entryId]
  )
  const row = rows[0]
  if (!row) return null
  return {
    ...row,
    message_body: row.resolved_body || row.message_body || row.message_preview,
  }
}

export async function getNotificationLogStats(userId, { from, to } = {}) {
  const { where, params } = buildLogWhere(userId, { from, to })
  const { rows } = await pool.query(
    `select
       count(*) filter (where nl.status = 'sent')::int as sent,
       count(*) filter (where nl.status = 'failed')::int as failed,
       count(*) filter (where nl.status = 'no_telegram_link')::int as no_link,
       count(*) filter (where nl.status in ('failed', 'no_telegram_link'))::int as needs_attention,
       count(*) filter (where nl.status in ('queued', 'held'))::int as waiting,
       count(*)::int as total
     from notification_log nl
     left join guardians g on g.id = nl.guardian_id
     left join students s on s.id = nl.student_id
     where ${where}`,
    params
  )
  return rows[0] || { sent: 0, failed: 0, no_link: 0, needs_attention: 0, total: 0 }
}

export async function logTelegramLinkActivity({
  userId,
  guardianId,
  studentName,
  telegramDisplayName,
  telegramUsername,
}) {
  const studentQ = await pool.query(
    `select gs.student_id, s.name
     from guardian_students gs
     join students s on s.id = gs.student_id
     where gs.guardian_id = $1
     order by gs.is_primary desc, s.number asc
     limit 1`,
    [guardianId]
  )
  const studentRow = studentQ.rows[0]
  const resolvedStudentName = studentName || studentRow?.name || 'الطالب'
  let preview = `تم ربط ولي أمر الطالب ${resolvedStudentName} بحساب Telegram.`
  const tgParts = []
  if (telegramDisplayName) tgParts.push(telegramDisplayName)
  if (telegramUsername) tgParts.push(`@${String(telegramUsername).replace(/^@/, '')}`)
  if (tgParts.length) preview += ` (${tgParts.join(' · ')})`

  await logNotification({
    userId,
    guardianId,
    studentId: studentRow?.student_id || null,
    channel: 'telegram',
    status: 'telegram_linked',
    messageBody: preview,
    notificationType: 'telegram_linked',
  })
}

function pad2(n) { return String(n).padStart(2, '0') }
function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export async function getTodaySessions(userId, date = null) {
  const targetDate = date || localDateStr()
  const { rows } = await pool.query(
    `select distinct on (s.student_id)
       s.id, s.student_id, s.passed, s.score, s.mode, s.attempt_at,
       st.name as student_name, st.number as student_number,
       st.memorization_thumun_id, st.memorization_surah, st.qalam_count
     from sessions s
     join students st on st.id = s.student_id
     where st.user_id = $1
       and s.attempt_at >= $2::date
       and s.attempt_at < ($2::date + interval '1 day')
     order by s.student_id, s.attempt_at desc`,
    [userId, targetDate]
  )
  return { date: targetDate, sessions: rows }
}

export async function sendTodayResultsNotifications(userId, { studentIds = null, date = null } = {}) {
  const targetDate = date || localDateStr()

  let query = `
    select distinct on (s.student_id)
      s.*,
      st.name as student_name,
      st.memorization_thumun_id, st.memorization_surah, st.qalam_count
    from sessions s
    join students st on st.id = s.student_id
    where st.user_id = $1
      and s.attempt_at >= $2::date
      and s.attempt_at < ($2::date + interval '1 day')`

  const params = [userId, targetDate]
  if (Array.isArray(studentIds) && studentIds.length) {
    query += ` and s.student_id = any($3::int[])`
    params.push(studentIds)
  }
  query += ` order by s.student_id, s.attempt_at desc`

  const { rows: sessionRows } = await pool.query(query, params)

  const results = []
  for (const row of sessionRows) {
    const studentRow = {
      id: row.student_id,
      name: row.student_name,
      memorization_thumun_id: row.memorization_thumun_id,
      memorization_surah: row.memorization_surah,
      qalam_count: row.qalam_count,
    }
    const stats = await notifySessionResult({ userId, sessionRow: row, studentRow, manual: true })
    results.push({ studentId: row.student_id, studentName: row.student_name, sessionId: row.id, stats })
  }

  const summary = { ...emptyStats(), skippedNoRecipient: 0, total: sessionRows.length }
  for (const r of results) {
    for (const k of Object.keys(emptyStats())) summary[k] += r.stats[k] || 0
    if (r.stats.skippedNoRecipient) summary.skippedNoRecipient++
  }

  return { date: targetDate, results, summary }
}

/**
 * صحيفة التقييم (WEB-29) to each student's guardians: the primary one and any
 * marked for results, like a test result. `items` are { card, text }. A tap
 * repeated within 10 minutes sends nothing twice; a later resend goes out.
 */
export async function sendReportCards({ userId, period, items, auto = false }) {
  const number = await numberFor(userId)
  const stats = { ...emptyStats(), noRecipient: 0, students: items.length }
  const batchId = randomUUID()
  for (const { card, text } of items) {
    const { rows: recipients } = await pool.query(
      `select distinct g.id as guardian_id, g.phone_e164, g.notify_off, gt.telegram_chat_id, gt.opt_out
       from guardian_students gs
       join guardians g on g.id = gs.guardian_id and g.user_id = $1
       left join guardian_telegram gt on gt.guardian_id = g.id
       where gs.student_id = $2 and (gs.is_primary = true or gs.notify_on_result = true)`,
      [userId, card.student.id]
    )
    if (!recipients.length) {
      stats.noRecipient++
      await logNotification({
        userId, studentId: card.student.id, status: 'skipped_no_recipient',
        messageBody: text, notificationType: 'report_card', batchId,
      })
      continue
    }
    for (const r of recipients) {
      const status = await deliver({
        userId,
        number,
        recipient: r,
        text,
        notificationType: 'report_card',
        studentId: card.student.id,
        batchId,
        /* The Sunday run goes once per week whatever happens; a manual send may be repeated after 10 minutes. */
        dedupeKey: auto
          ? `report_card:auto:${card.student.id}:${period.from}:${period.to}:${r.guardian_id}`
          : `report_card:${card.student.id}:${period.from}:${period.to}:${r.guardian_id}:m${tapBucket()}`,
      })
      count(stats, status)
    }
  }
  return { ...stats, batchId }
}
