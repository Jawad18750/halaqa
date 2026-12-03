import { Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import { normalizePhoneE164 } from '../lib/phone.js'
import { pairablePhone } from '../lib/waPace.js'
import { pool } from '../lib/db.js'
import {
  linkStatus, link, newCode, cancelLink, unlink, setPaused, retryFailed, publicNumber, poke,
} from '../lib/waService.js'

const router = Router()
router.use(requireAuth)

/* What each refusal says to the sheikh: plain words, what to do next. */
const MESSAGES = {
  not_configured: 'خدمة واتساب غير مفعّلة على الخادم بعد.',
  bridge_down: 'تعذّر الوصول إلى خدمة واتساب الآن. حاول بعد دقيقة.',
  bad_phone: 'رقم الهاتف غير صحيح. اكتب رقمك كما هو في واتساب، مثل 0912345678.',
  wa_rate_limited: 'طلبت رموزًا كثيرة. انتظر عشر دقائق ثم حاول مرة أخرى.',
  pair_not_ready: 'لم تجهز خدمة الربط بعد. اضغط «رمز جديد» بعد قليل.',
  pair_failed: 'لم يعطِ واتساب رمزًا. تأكد من الرقم ثم حاول مرة أخرى.',
  not_pending: 'لا يوجد ربط جارٍ. ابدأ الربط من جديد.',
  not_linked: 'لا يوجد رقم مربوط.',
  too_many: 'محاولات كثيرة. انتظر عشر دقائق ثم حاول مرة أخرى.',
}

function fail(res, e) {
  const code = e?.waCode
  if (code) return res.status(e.status || 400).json({ error: MESSAGES[code] || e.message, code })
  console.error('[wa/route]', e)
  return res.status(e?.status || 500).json({ error: e?.status ? e.message : 'حدث خطأ، حاول مرة أخرى.' })
}

/* WhatsApp itself refuses a number that asks for codes too often, so we ask less: 5 in 10 minutes. */
const codeTimes = new Map()
function overLimit(userId) {
  const now = Date.now()
  const times = (codeTimes.get(userId) || []).filter(t => now - t < 10 * 60 * 1000)
  if (times.length >= 5) return true
  times.push(now)
  codeTimes.set(userId, times)
  return false
}

router.get('/', async (req, res) => {
  try { res.json(await linkStatus(req.user.id)) } catch (e) { fail(res, e) }
})

router.post('/link', async (req, res) => {
  try {
    const phone = normalizePhoneE164(req.body?.phone)
    if (!phone || !pairablePhone(phone)) return res.status(400).json({ error: MESSAGES.bad_phone, code: 'bad_phone' })
    if (overLimit(req.user.id)) return res.status(429).json({ error: MESSAGES.too_many, code: 'too_many' })
    res.json(await link(req.user.id, { phone }))
  } catch (e) { fail(res, e) }
})

router.post('/new-code', async (req, res) => {
  try {
    if (overLimit(req.user.id)) return res.status(429).json({ error: MESSAGES.too_many, code: 'too_many' })
    res.json(await newCode(req.user.id))
  } catch (e) { fail(res, e) }
})

router.post('/cancel', async (req, res) => {
  try { res.json(await cancelLink(req.user.id)) } catch (e) { fail(res, e) }
})

router.post('/unlink', async (req, res) => {
  try {
    const out = await unlink(req.user.id)
    res.json({ ...(await publicNumber(req.user.id)), ...out })
  } catch (e) { fail(res, e) }
})

router.post('/pause', async (req, res) => {
  try { res.json(await setPaused(req.user.id, Boolean(req.body?.paused))) } catch (e) { fail(res, e) }
})

/* «إعادة المحاولة» on a failed WhatsApp line of the log. */
router.post('/retry/:logId', async (req, res) => {
  try {
    const out = await retryFailed(req.user.id, req.params.logId)
    poke()
    res.json(out)
  } catch (e) { fail(res, e) }
})

/* The sheikh's switch on one guardian: no notices at all. */
router.post('/guardians/:id/notify', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'update guardians set notify_off=$3, updated_at=now() where id=$1 and user_id=$2 returning id, notify_off',
      [req.params.id, req.user.id, !req.body?.on]
    )
    if (!rows.length) return res.status(404).json({ error: 'ولي الأمر غير موجود' })
    res.json(rows[0])
  } catch (e) { fail(res, e) }
})

export default router
