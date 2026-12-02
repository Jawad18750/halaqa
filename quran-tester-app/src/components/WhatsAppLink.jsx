import { useCallback, useEffect, useRef, useState } from 'react'
import { whatsapp } from '../api'
import PageHeader from './ui/PageHeader.jsx'

/*
 * «واتساب»: the sheikh links his own number, once, by a pairing code.
 * Written for a sheikh in his fifties or sixties: one thing on the screen at a
 * time, big type, plain words, numbered steps, a picture of what his phone will
 * show, and the screen moves on by itself when the link is done.
 */

function formatPhone(e164) {
  const d = String(e164 || '').replace(/\D/g, '')
  if (d.startsWith('218') && d.length === 12) return `0${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}`
  return e164 || ''
}

function formatCode(code) {
  const c = String(code || '')
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c
}

function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export default function WhatsAppLink({ onBack, onOpenMessageLog }) {
  const [state, setState] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [justLinked, setJustLinked] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [relinking, setRelinking] = useState(false)
  const expiresAt = useRef(0)
  const [, setTick] = useState(0)
  const lastStatus = useRef(null)

  const apply = useCallback((s) => {
    if (!s) return
    if (lastStatus.current === 'pending' && s.status === 'connected') setJustLinked(true)
    /* A new state is a new screen: show it from its top (the success line, the warning). */
    if (lastStatus.current && lastStatus.current !== s.status) {
      try { window.scrollTo({ top: 0, behavior: 'smooth' }) } catch { /* old browsers */ }
    }
    lastStatus.current = s.status
    if (s.pairing) expiresAt.current = Date.now() + (s.pairing.ttlMs || 0)
    setState(s)
    if (s.status === 'connected') setRelinking(false)
  }, [])

  const refresh = useCallback(async () => {
    try {
      apply(await whatsapp.status())
      setLoadError('')
    } catch (e) {
      setLoadError(e.message || 'تعذّر التحميل')
    }
  }, [apply])

  useEffect(() => { refresh() }, [refresh])

  /* While a code is on the screen: ask every 3 s whether he typed it; otherwise every 30 s. */
  useEffect(() => {
    const every = state?.status === 'pending' ? 3000 : 30000
    const t = setInterval(refresh, every)
    return () => clearInterval(t)
  }, [state?.status, refresh])

  /* The countdown, once a second. */
  useEffect(() => {
    if (state?.status !== 'pending') return undefined
    const t = setInterval(() => setTick(x => x + 1), 1000)
    return () => clearInterval(t)
  }, [state?.status])

  useEffect(() => {
    if (!phone && (state?.phone)) setPhone(formatPhone(state.phone))
  }, [state?.phone, phone])

  async function run(kind, fn) {
    setBusy(kind)
    setError('')
    try {
      const r = await fn()
      if (r?.linked) {
        setJustLinked(true)
        await refresh()
      } else if (r?.pairing) {
        lastStatus.current = 'pending'
        expiresAt.current = Date.now() + (r.pairing.ttlMs || 0)
        setState(prev => ({ ...(prev || {}), status: 'pending', pairing: r.pairing }))
      } else if (r) {
        apply(r)
      }
    } catch (e) {
      setError(e.message || 'حدث خطأ، حاول مرة أخرى.')
    } finally {
      setBusy('')
    }
  }

  if (!state) {
    return (
      <div className="stack wa-page">
        <PageHeader title="واتساب" onBack={onBack} />
        {loadError ? <div className="alert alert--error">{loadError}</div> : <p className="meta">جارٍ التحميل…</p>}
      </div>
    )
  }

  const status = state.status
  const showStart = status === 'unlinked' || relinking

  return (
    <div className="stack wa-page">
      <PageHeader title="واتساب" subtitle="رسائل أولياء الأمور من رقمك" onBack={onBack} />

      {!state.configured && (
        <div className="alert alert--warning">خدمة واتساب غير مفعّلة على الخادم بعد.</div>
      )}
      {error && <div className="alert alert--error" role="alert">{error}</div>}

      {status === 'pending' && state.pairing && (
        <CodeStep
          pairing={state.pairing}
          leftMs={Math.max(0, expiresAt.current - Date.now())}
          busy={busy}
          onNewCode={() => run('code', () => whatsapp.newCode())}
          onCancel={() => run('cancel', () => whatsapp.cancel())}
        />
      )}

      {status === 'connected' && !relinking && (
        <Linked
          state={state}
          justLinked={justLinked}
          busy={busy}
          confirmUnlink={confirmUnlink}
          setConfirmUnlink={setConfirmUnlink}
          onPause={(p) => run('pause', () => whatsapp.pause(p))}
          onUnlink={() => run('unlink', () => whatsapp.unlink()).then(() => setConfirmUnlink(false))}
          onRelink={() => { setRelinking(true); setPhone('') }}
          onOpenMessageLog={onOpenMessageLog}
        />
      )}

      {status === 'disconnected' && !relinking && (
        <Disconnected
          state={state}
          busy={busy}
          onRelink={() => run('link', () => whatsapp.link(state.phone))}
          onOther={() => { setRelinking(true); setPhone('') }}
          onUnlink={() => run('unlink', () => whatsapp.unlink())}
        />
      )}

      {showStart && status !== 'pending' && (
        <Start
          phone={phone}
          setPhone={setPhone}
          busy={busy}
          disabled={!state.configured}
          relinking={relinking}
          onCancelRelink={relinking ? () => setRelinking(false) : null}
          onSubmit={() => run('link', () => whatsapp.link(phone))}
        />
      )}
    </div>
  )
}

/* ── step 1: the number ─────────────────────────────────────────────── */

function Start({ phone, setPhone, busy, disabled, relinking, onCancelRelink, onSubmit }) {
  return (
    <section className="wa-card appear">
      {!relinking && (
        <div className="wa-hero">
          <span className="wa-hero__icon" aria-hidden="true"><i className="fa-brands fa-whatsapp" /></span>
          <h2 className="wa-hero__title">أرسل النتائج لأولياء الأمور من رقمك على واتساب</h2>
          <ul className="wa-points">
            <li><i className="fa-solid fa-check" aria-hidden="true" /> تصل الرسائل من رقمك أنت، باسمك.</li>
            <li><i className="fa-solid fa-check" aria-hidden="true" /> لا يحتاج ولي الأمر إلى أي تسجيل أو تطبيق آخر.</li>
            <li><i className="fa-solid fa-check" aria-hidden="true" /> الربط مرة واحدة فقط، ويبقى هاتفك كما هو.</li>
            <li><i className="fa-solid fa-lock" aria-hidden="true" /> لا يقرأ التطبيق محادثاتك الخاصة أبدًا.</li>
          </ul>
        </div>
      )}

      <form
        className="stack wa-form"
        onSubmit={(e) => { e.preventDefault(); if (phone.trim()) onSubmit() }}
      >
        <label className="field">
          <span className="wa-label">{relinking ? 'رقم واتساب الجديد' : 'اكتب رقمك على واتساب'}</span>
          <input
            className="input wa-phone-input"
            type="tel"
            inputMode="tel"
            dir="ltr"
            autoComplete="tel"
            placeholder="091 234 5678"
            value={phone}
            onChange={e => setPhone(e.target.value)}
            disabled={busy === 'link'}
            autoFocus
          />
          <span className="field__hint">الرقم الموجود على هاتفك الذي فيه واتساب.</span>
        </label>
        <button type="submit" className="btn btn--primary wa-big-btn" disabled={disabled || !phone.trim() || busy === 'link'}>
          {busy === 'link'
            ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> جارٍ طلب الرمز… (قد يأخذ عشر ثوانٍ)</>
            : <>التالي: احصل على رمز الربط</>}
        </button>
        {onCancelRelink && (
          <button type="button" className="btn btn--ghost" onClick={onCancelRelink}>رجوع</button>
        )}
      </form>
    </section>
  )
}

/* ── step 2: the code ───────────────────────────────────────────────── */

function CodeStep({ pairing, leftMs, busy, onNewCode, onCancel }) {
  const [copied, setCopied] = useState(false)
  const [help, setHelp] = useState(false)
  const alive = pairing.code && leftMs > 0
  /* WhatsApp does not always push its notification: after 20 s, show the way that always works. */
  useEffect(() => {
    const t = setTimeout(() => setHelp(true), 20000)
    return () => clearTimeout(t)
  }, [])
  const renewing = !alive && pairing.renews

  async function copy() {
    try {
      await navigator.clipboard.writeText(pairing.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch { /* the code stays readable on the screen */ }
  }

  return (
    <section className="wa-card appear" aria-live="polite">
      <p className="wa-step-tag">الخطوة الأخيرة</p>
      <h2 className="wa-title">اكتب هذا الرمز في واتساب على هاتفك</h2>

      {alive ? (
        <>
          <div className="wa-code" dir="ltr" aria-label={`رمز الربط ${pairing.code.split('').join(' ')}`}>
            {formatCode(pairing.code)}
          </div>
          <div className="wa-code-row">
            <button type="button" className="btn btn--ghost wa-copy" onClick={copy}>
              <i className={`fa-solid ${copied ? 'fa-check' : 'fa-copy'}`} aria-hidden="true" />
              {copied ? 'تم النسخ' : 'نسخ الرمز'}
            </button>
            <span className={`wa-timer ${leftMs < 30000 ? 'wa-timer--low' : ''}`}>
              <i className="fa-regular fa-clock" aria-hidden="true" /> صالح لمدة {mmss(leftMs)}
            </span>
          </div>
          <div className="wa-timer-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(100, (leftMs / (pairing.lifeMs || 148000)) * 100)}%` }} />
          </div>
        </>
      ) : renewing ? (
        <div className="wa-code wa-code--wait"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> نجهّز رمزًا جديدًا…</div>
      ) : (
        <div className="stack">
          <p className="wa-expired">انتهت صلاحية الرمز. لا بأس، اطلب رمزًا جديدًا.</p>
          <button type="button" className="btn btn--primary wa-big-btn" onClick={onNewCode} disabled={busy === 'code'}>
            {busy === 'code' ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> جارٍ الطلب…</> : 'رمز جديد'}
          </button>
        </div>
      )}

      <ol className="wa-steps">
        <li>
          <span className="wa-steps__num">1</span>
          <div>
            <strong>انظر إلى هاتفك.</strong> سيصلك إشعار من واتساب يشبه هذا:
            <div className="wa-notif" aria-hidden="true">
              <i className="fa-brands fa-whatsapp" />
              <div>
                <b>WhatsApp</b>
                <span>أدخل الرمز لربط جهاز جديد</span>
              </div>
            </div>
          </div>
        </li>
        <li>
          <span className="wa-steps__num">2</span>
          <div><strong>اضغط على الإشعار</strong>، ثم اكتب الرمز الظاهر هنا بالأعلى.</div>
        </li>
        <li>
          <span className="wa-steps__num">3</span>
          <div><strong>انتظر قليلًا.</strong> ستتغيّر هذه الصفحة وحدها إلى «تم الربط».</div>
        </li>
      </ol>

      <p className="wa-tip">
        <i className="fa-solid fa-lightbulb" aria-hidden="true" />
        إن كنت تفتح هذه الصفحة على نفس الهاتف: اضغط «نسخ الرمز» أولًا، ثم افتح الإشعار والصق الرمز.
      </p>

      <button type="button" className="wa-help-toggle" onClick={() => setHelp(h => !h)} aria-expanded={help}>
        <i className={`fa-solid ${help ? 'fa-chevron-up' : 'fa-chevron-down'}`} aria-hidden="true" />
        لم يصلني إشعار
      </button>
      {help && (
        <ol className="wa-help wa-help--open">
          <li className="wa-help__lead">لا بأس، أحيانًا لا يظهر الإشعار. اكتب الرمز بهذه الطريقة:</li>
          <li>افتح واتساب على هاتفك.</li>
          <li>اضغط على <b>⋮</b> (أندرويد) أو <b>الإعدادات</b> (آيفون).</li>
          <li>اختر <b>الأجهزة المرتبطة</b>، ثم <b>ربط جهاز</b>.</li>
          <li>في الأسفل اختر <b>الربط برقم الهاتف بدلًا من ذلك</b>.</li>
          <li>اكتب الرمز الظاهر هنا.</li>
        </ol>
      )}

      <button type="button" className="btn btn--ghost wa-cancel" onClick={onCancel} disabled={busy === 'cancel'}>
        إلغاء
      </button>
    </section>
  )
}

/* ── linked ─────────────────────────────────────────────────────────── */

function Linked({ state, justLinked, busy, confirmUnlink, setConfirmUnlink, onPause, onUnlink, onRelink, onOpenMessageLog }) {
  return (
    <>
      <section className={`wa-card wa-card--ok appear ${justLinked ? 'wa-card--celebrate' : ''}`}>
        <div className="wa-ok">
          <span className="wa-ok__icon" aria-hidden="true"><i className="fa-solid fa-check" /></span>
          <div>
            <h2 className="wa-title">{justLinked ? 'تم الربط بنجاح' : 'رقمك مربوط'}</h2>
            <p className="wa-ok__phone" dir="ltr">{formatPhone(state.phone)}</p>
          </div>
        </div>
        <p className="wa-lead">
          {state.paused
            ? 'الإرسال متوقف مؤقتًا. الرسائل تنتظر حتى تعيد تشغيله.'
            : 'نتائج الاختبارات والحضور تُرسل الآن لأولياء الأمور على واتساب من رقمك.'}
        </p>
        <div className="wa-stats">
          <div><b>{state.sent_day || 0}</b><span>أُرسلت اليوم</span></div>
          <div><b>{(state.queued || 0) + (state.held || 0)}</b><span>تنتظر الإرسال</span></div>
          <div className={state.failed_day ? 'wa-stats--bad' : ''}><b>{state.failed_day || 0}</b><span>لم تُرسل</span></div>
        </div>
        {onOpenMessageLog && (
          <button type="button" className="btn btn--ghost" onClick={onOpenMessageLog}>
            <i className="fa-solid fa-envelope-open-text" aria-hidden="true" /> سجل الرسائل
          </button>
        )}
      </section>

      <section className="wa-card wa-card--note">
        <p>
          <i className="fa-solid fa-circle-info" aria-hidden="true" /> في واتساب على هاتفك، ستجد «حلقة» تحت <b>الأجهزة المرتبطة</b>.
          اتركه كما هو. إن حذفته، يتوقف الإرسال حتى تربط من جديد.
        </p>
        <p>
          <i className="fa-solid fa-gauge" aria-hidden="true" /> تُرسل الرسائل واحدة واحدة بفاصل نصف دقيقة تقريبًا، كما يرسلها إنسان، حفاظًا على رقمك.
        </p>
      </section>

      <section className="wa-card">
        <div className="wa-actions">
          <button type="button" className="btn btn--ghost" onClick={() => onPause(!state.paused)} disabled={busy === 'pause'}>
            <i className={`fa-solid ${state.paused ? 'fa-play' : 'fa-pause'}`} aria-hidden="true" />
            {state.paused ? 'تشغيل الإرسال' : 'إيقاف الإرسال مؤقتًا'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={onRelink}>
            <i className="fa-solid fa-right-left" aria-hidden="true" /> ربط رقم آخر
          </button>
          {!confirmUnlink ? (
            <button type="button" className="btn btn--ghost wa-danger" onClick={() => setConfirmUnlink(true)}>
              <i className="fa-solid fa-link-slash" aria-hidden="true" /> فصل الرقم
            </button>
          ) : (
            <div className="wa-confirm" role="alertdialog" aria-label="تأكيد فصل الرقم">
              <p>هل تريد فصل رقمك؟ لن تُرسل رسائل من واتساب، وتُلغى الرسائل التي تنتظر.</p>
              <div className="wa-confirm__btns">
                <button type="button" className="btn btn--danger" onClick={onUnlink} disabled={busy === 'unlink'}>نعم، افصل الرقم</button>
                <button type="button" className="btn btn--ghost" onClick={() => setConfirmUnlink(false)}>لا، تراجع</button>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  )
}

/* ── disconnected ───────────────────────────────────────────────────── */

function Disconnected({ state, busy, onRelink, onOther, onUnlink }) {
  const waiting = (state.held || 0) + (state.queued || 0)
  return (
    <section className="wa-card wa-card--warn appear" role="alert">
      <div className="wa-ok">
        <span className="wa-ok__icon wa-ok__icon--warn" aria-hidden="true"><i className="fa-solid fa-triangle-exclamation" /></span>
        <div>
          <h2 className="wa-title">رقمك غير متصل</h2>
          <p className="wa-ok__phone" dir="ltr">{formatPhone(state.phone)}</p>
        </div>
      </div>
      <p className="wa-lead">
        {waiting > 0
          ? `${waiting} رسالة تنتظر. أعد ربط رقمك لتُرسل، ولن يضيع شيء.`
          : 'أعد ربط رقمك ليعود الإرسال على واتساب.'}
        {' '}يحدث هذا إن حُذف «حلقة» من الأجهزة المرتبطة، أو بقي الهاتف بلا إنترنت مدة طويلة.
      </p>
      <button type="button" className="btn btn--primary wa-big-btn" onClick={onRelink} disabled={busy === 'link'}>
        {busy === 'link' ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> جارٍ طلب الرمز…</> : 'إعادة الربط'}
      </button>
      <div className="wa-actions">
        <button type="button" className="btn btn--ghost" onClick={onOther}>ربط رقم آخر</button>
        <button
          type="button"
          className="btn btn--ghost wa-danger"
          onClick={() => {
            if (window.confirm('إلغاء واتساب يلغي الرسائل التي تنتظر، ويعود الإرسال إلى Telegram لمن عنده. هل تريد المتابعة؟')) onUnlink()
          }}
          disabled={busy === 'unlink'}
        >
          إلغاء واتساب
        </button>
      </div>
    </section>
  )
}
