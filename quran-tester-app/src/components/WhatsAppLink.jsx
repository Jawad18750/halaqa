import { useCallback, useEffect, useRef, useState } from 'react'
import { whatsapp } from '../api'
import PageHeader from './ui/PageHeader.jsx'
import { GUIDE_STEPS, detectPlatform, guideText, GuidePicture, CodeScreen } from './ui/WhatsAppGuide.jsx'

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

export default function WhatsAppLink({ onBack, onOpenMessageLog, onStatus }) {
  const [state, setState] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [justLinked, setJustLinked] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [relinking, setRelinking] = useState(false)
  /* The guide to WhatsApp's code screen: steps 1–4 before the code is asked for (so it does not expire on the way). */
  const [guide, setGuide] = useState(0)
  const [review, setReview] = useState(0)
  const [platform, setPlatform] = useState(detectPlatform)
  const expiresAt = useRef(0)
  const [, setTick] = useState(0)
  const lastStatus = useRef(null)

  const apply = useCallback((s) => {
    if (!s) return
    /* Only a link that just finished closes the guide; a routine refresh while relinking must not. */
    const finished = lastStatus.current !== 'connected' && s.status === 'connected'
    if (lastStatus.current === 'pending' && s.status === 'connected') setJustLinked(true)
    /* A new state is a new screen: show it from its top (the success line, the warning). */
    if (lastStatus.current && lastStatus.current !== s.status) {
      try { window.scrollTo({ top: 0, behavior: 'smooth' }) } catch { /* old browsers */ }
    }
    lastStatus.current = s.status
    if (s.pairing) expiresAt.current = Date.now() + (s.pairing.ttlMs || 0)
    setState(s)
    onStatus?.(s)
    if (finished) { setRelinking(false); setGuide(0); setReview(0) }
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
        setGuide(0)
        try { window.scrollTo({ top: 0, behavior: 'smooth' }) } catch { /* old browsers */ }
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
  const showStart = (status === 'unlinked' || relinking) && !guide
  const goStep = (n) => {
    setGuide(n)
    try { window.scrollTo({ top: 0, behavior: 'smooth' }) } catch { /* old browsers */ }
  }

  return (
    <div className="stack wa-page">
      <PageHeader title="واتساب" subtitle="رسائل أولياء الأمور من رقمك" onBack={onBack} />

      {!state.configured && (
        <div className="alert alert--warning">خدمة واتساب غير مفعّلة على الخادم بعد.</div>
      )}
      {error && <div className="alert alert--error" role="alert">{error}</div>}

      {guide > 0 && status !== 'pending' && (
        <Guide
          step={guide}
          platform={platform}
          setPlatform={setPlatform}
          busy={busy === 'link'}
          onPrev={() => goStep(guide - 1)}
          onNext={() => goStep(guide + 1)}
          onReady={() => run('link', () => whatsapp.link(phone))}
          readyLabel="أنا على هذه الشاشة، أظهر الرمز"
        />
      )}

      {status === 'pending' && review > 0 && (
        <Guide
          step={review}
          platform={platform}
          setPlatform={setPlatform}
          onPrev={() => setReview(review - 1)}
          onNext={() => setReview(review + 1)}
          onReady={() => setReview(0)}
          readyLabel="رجوع إلى الرمز"
        />
      )}

      {status === 'pending' && state.pairing && !review && (
        <CodeStep
          onReview={() => setReview(1)}
          platform={platform}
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
          onRelink={() => { setPhone(formatPhone(state.phone)); goStep(1) }}
          onOther={() => { setRelinking(true); setPhone('') }}
          onUnlink={() => run('unlink', () => whatsapp.unlink())}
        />
      )}

      {showStart && status !== 'pending' && !guide && (
        <Start
          phone={phone}
          setPhone={setPhone}
          busy={busy}
          disabled={!state.configured}
          relinking={relinking}
          onCancelRelink={relinking ? () => setRelinking(false) : null}
          onSubmit={() => {
            const digits = phone.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '')
            if (digits.length < 9) { setError('رقم الهاتف غير مكتمل. اكتبه كاملًا، مثل 0912345678.'); return }
            setError('')
            goStep(1)
          }}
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
            ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> لحظة…</>
            : <>التالي</>}
        </button>
        <p className="wa-under">بعدها نريك خطوة بخطوة، بالصور، أين تضغط في واتساب.</p>
        {onCancelRelink && (
          <button type="button" className="btn btn--ghost" onClick={onCancelRelink}>رجوع</button>
        )}
      </form>
    </section>
  )
}

/* ── steps 1–4: to WhatsApp's code screen, with pictures ─────────────── */

function Guide({ step, platform, setPlatform, busy, onPrev, onNext, onReady, readyLabel }) {
  const t = guideText(platform, step)
  const last = step === GUIDE_STEPS
  return (
    <section className="wa-card appear" aria-live="polite">
      <div className="wa-guide-head">
        <p className="wa-step-tag">الخطوة {step} من {GUIDE_STEPS + 1}</p>
        <div className="wa-platform" role="group" aria-label="نوع الهاتف">
          <button type="button" className={platform === 'android' ? 'is-on' : ''} onClick={() => setPlatform('android')} aria-pressed={platform === 'android'}>
            <i className="fa-brands fa-android" aria-hidden="true" /> أندرويد
          </button>
          <button type="button" className={platform === 'ios' ? 'is-on' : ''} onClick={() => setPlatform('ios')} aria-pressed={platform === 'ios'}>
            <i className="fa-brands fa-apple" aria-hidden="true" /> آيفون
          </button>
        </div>
      </div>
      <div className="wa-dots" aria-hidden="true">
        {Array.from({ length: GUIDE_STEPS + 1 }, (_, i) => <span key={i} className={i < step ? 'is-done' : ''} />)}
      </div>

      <h2 className="wa-title">{t.title}</h2>
      <p className="wa-lead">{t.body}</p>

      <GuidePicture step={step} platform={platform} />
      <p className="wa-mock-note">الصورة للتوضيح، وقد يختلف شكلها قليلًا في هاتفك.</p>

      {last && <p className="wa-lead wa-lead--strong">عندما تظهر لك شاشة «أدخل الرمز» على هاتفك، اضغط الزر في الأسفل.</p>}
      <div className="wa-sticky-actions">
      {last ? (
        <>
          <button type="button" className="btn btn--primary wa-big-btn" onClick={onReady} disabled={busy}>
            {busy ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> جارٍ طلب الرمز… (قد يأخذ عشر ثوانٍ)</> : readyLabel}
          </button>
        </>
      ) : (
        <button type="button" className="btn btn--primary wa-big-btn" onClick={onNext}>
          تم، التالي
        </button>
      )}
      </div>
      {step > 1 && (
        <button type="button" className="btn btn--ghost wa-cancel" onClick={onPrev}>
          <i className="fa-solid fa-arrow-right" aria-hidden="true" /> الخطوة السابقة
        </button>
      )}
    </section>
  )
}

/* ── step 5: the code ───────────────────────────────────────────────── */

function CodeStep({ pairing, leftMs, busy, onNewCode, onCancel, onReview, platform }) {
  const [copied, setCopied] = useState(false)
  const alive = pairing.code && leftMs > 0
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
      <p className="wa-step-tag">الخطوة {GUIDE_STEPS + 1} من {GUIDE_STEPS + 1}، الأخيرة</p>
      <div className="wa-dots" aria-hidden="true">
        {Array.from({ length: GUIDE_STEPS + 1 }, (_, i) => <span key={i} className="is-done" />)}
      </div>
      <h2 className="wa-title">اكتب هذا الرمز في هاتفك</h2>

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
          <CodeScreen code={pairing.code} platform={platform} />
          <p className="wa-wait">
            <i className="fa-solid fa-spinner fa-spin" aria-hidden="true" />
            ننتظر أن تكتب الرمز… ستتغيّر هذه الصفحة وحدها إلى «تم الربط».
          </p>
          <button type="button" className="btn btn--ghost" onClick={onNewCode} disabled={busy === 'code'}>
            <i className="fa-solid fa-rotate-right" aria-hidden="true" /> {busy === 'code' ? 'جارٍ الطلب…' : 'رمز جديد'}
          </button>
        </>
      ) : renewing ? (
        <div className="wa-code wa-code--wait"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> نجهّز رمزًا جديدًا… اكتب الرمز الجديد عندما يظهر.</div>
      ) : (
        <div className="stack">
          <p className="wa-expired">انتهت صلاحية الرمز. لا بأس، اطلب رمزًا جديدًا واكتبه في نفس الشاشة على هاتفك.</p>
          <button type="button" className="btn btn--primary wa-big-btn" onClick={onNewCode} disabled={busy === 'code'}>
            {busy === 'code' ? <><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> جارٍ الطلب…</> : 'رمز جديد'}
          </button>
        </div>
      )}

      <p className="wa-tip">
        <i className="fa-solid fa-lightbulb" aria-hidden="true" />
        إن كنت تفتح هذه الصفحة على نفس الهاتف: اضغط «نسخ الرمز» أولًا، ثم ارجع إلى واتساب والصق الرمز.
        وإن ظهر لك إشعار من واتساب يطلب الرمز، فاضغط عليه واكتب الرمز فيه.
      </p>

      <p className="wa-tip wa-tip--warn">
        <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />
        إن ظهر لك في واتساب «تعذّر ربط الجهاز»: فالغالب أن هاتفك مربوط بأربعة أجهزة، وهو الحد. احذف جهازًا قديمًا من
        «الأجهزة المرتبطة» (اضغط عليه ثم «تسجيل الخروج»)، ثم اضغط «رمز جديد» هنا.
      </p>

      <button type="button" className="wa-help-toggle" onClick={onReview}>
        <i className="fa-solid fa-route" aria-hidden="true" /> كيف أصل إلى شاشة الرمز في هاتفي؟
      </button>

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
