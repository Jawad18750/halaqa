#!/usr/bin/env node
/**
 * The weekly صحيفة تقييم, sent automatically every Sunday evening (WEB-29).
 *
 * The sheikh (2026-12-20): «ترسل تلقائيا يوم الأحد لأن به استكمال الدور الثاني»;
 * monthly or custom sheets stay manual. Covers the last 7 days, Monday to
 * Sunday: this week's exam (first round Saturday, second round Sunday, both
 * settled) and the week's attendance. Only for accounts with WhatsApp linked,
 * only for students who were tested or attended that week, and only once per
 * week and guardian (a second run queues nothing).
 *
 * Cron on the VPS (UTC; Tripoli is UTC+2 all year): 0 19 * * 0  → Sunday 21:00.
 *   node scripts/send-weekly-report-cards.mjs [--dry-run] [--to=YYYY-MM-DD] [--username=…]
 */
import 'dotenv/config'
import { pool } from '../src/lib/db.js'
import { buildReportCards, buildReportCardMessage, resolvePeriod } from '../src/lib/reportCard.js'
import { sendReportCards } from '../src/lib/notificationService.js'
import { getUserSettings } from '../src/lib/userSettings.js'
import { addDays } from '../src/lib/attendanceService.js'
import { todayInHalaqaTimeZone } from '../src/lib/halaqaCalendar.js'

const arg = (name) => (process.argv.find(a => a.startsWith(`--${name}=`)) || '').split('=')[1] || ''
const dryRun = process.argv.includes('--dry-run')

async function main() {
  const to = arg('to') || todayInHalaqaTimeZone()
  if (!arg('to') && new Date(`${to}T12:00:00Z`).getUTCDay() !== 0) {
    console.log(`[report-weekly] ${to} is not a Sunday; nothing to do (pass --to=YYYY-MM-DD to force)`)
    return
  }
  const from = addDays(to, -6)
  const period = resolvePeriod({ preset: 'custom', from, to, today: to })
  const params = []
  let filter = ''
  if (arg('username')) {
    params.push(arg('username'))
    filter = ' and u.username = $1'
  }
  const { rows: users } = await pool.query(
    `select u.id, u.username from users u join wa_numbers w on w.user_id = u.id
     where w.linked_at is not null${filter} order by u.username`,
    params
  )
  console.log(`[report-weekly] ${new Date().toISOString()} ${from} → ${to}, ${users.length} account(s) on WhatsApp${dryRun ? ' (dry run)' : ''}`)
  for (const user of users) {
    const settings = await getUserSettings(user.id)
    const cards = (await buildReportCards(user.id, { from, to }))
      .filter(c => c.exams.tests > 0 || c.attendance.present > 0)
    const items = cards.map(card => ({ card, text: buildReportCardMessage(card, period, settings) }))
    if (dryRun) {
      console.log(`[report-weekly] ${user.username}: ${items.length} student(s) would get a sheet`)
      if (items[0]) console.log(items[0].text)
      continue
    }
    const stats = await sendReportCards({ userId: user.id, period, items, auto: true })
    console.log(`[report-weekly] ${user.username}:`, stats)
  }
}

main()
  .catch(e => {
    console.error('[report-weekly] failed', e)
    process.exitCode = 1
  })
  .finally(() => pool.end())
