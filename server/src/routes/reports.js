import { Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import { getUserSettings } from '../lib/userSettings.js'
import { resolvePeriod, buildReportCards, buildReportCardMessage, PERIOD_PRESETS } from '../lib/reportCard.js'
import { sendReportCards } from '../lib/notificationService.js'

/* صحيفة تقييم الطالب (WEB-29). */
const router = Router()
router.use(requireAuth)

function fail(res, e) {
  if (!e?.status) console.error('[reports]', e)
  res.status(e?.status || 500).json({ error: e?.status ? e.message : 'حدث خطأ، حاول مرة أخرى.', code: e?.code })
}

function periodOf(input, settings) {
  const preset = PERIOD_PRESETS.includes(input?.preset) ? input.preset : 'this_month'
  return resolvePeriod({ preset, from: input?.from, to: input?.to, termStart: settings?.term_start })
}

const idsOf = (v) => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) : null)

/* The sheets for a period, with each message as it would go (before the sheikh's edits). */
router.post('/preview', async (req, res) => {
  try {
    const settings = await getUserSettings(req.user.id)
    const period = periodOf(req.body, settings)
    const cards = await buildReportCards(req.user.id, { from: period.from, to: period.to, studentIds: idsOf(req.body?.studentIds) })
    res.json({
      period,
      termStart: settings?.term_start || null,
      cards: cards.map(card => ({ ...card, text: buildReportCardMessage(card, period, settings) })),
    })
  } catch (e) { fail(res, e) }
})

/*
 * Send: the figures are rebuilt here, never taken from the browser; only the
 * sheikh's own edits (athman, level, note) come with the request.
 */
router.post('/send', async (req, res) => {
  try {
    const settings = await getUserSettings(req.user.id)
    const period = periodOf(req.body, settings)
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : []
    const ids = idsOf(items.map(i => i?.studentId))
    if (!ids?.length) return res.status(400).json({ error: 'اختر طالبًا واحدًا على الأقل' })
    const edits = new Map(items.map(i => [i.studentId, {
      athman: i.athman === '' || i.athman === null || i.athman === undefined ? undefined : Math.max(0, Math.min(480, Math.round(Number(i.athman)) || 0)),
      level: typeof i.level === 'string' ? i.level.slice(0, 120) : undefined,
      note: typeof i.note === 'string' ? i.note.slice(0, 500) : undefined,
    }]))
    const cards = await buildReportCards(req.user.id, { from: period.from, to: period.to, studentIds: ids })
    const out = await sendReportCards({
      userId: req.user.id,
      period,
      items: cards.map(card => ({ card, text: buildReportCardMessage(card, period, settings, edits.get(card.student.id) || {}) })),
    })
    res.json({ period, stats: out })
  } catch (e) { fail(res, e) }
})

export default router
