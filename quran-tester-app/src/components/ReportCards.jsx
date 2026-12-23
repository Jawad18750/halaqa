import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { reports, getApiUrl } from '../api'
import ReportSheet from './ui/ReportSheet.jsx'
import PageHeader from './ui/PageHeader.jsx'
import Toast from './ui/Toast.jsx'
import { confirmDialog } from './ui/ConfirmDialog.jsx'
import { useMessageSettings } from '../lib/MessageSettingsContext.jsx'
import { PERIODS, GRADES, reportCardText, attendanceRate } from '../lib/reportCard.js'

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

function photoSrcOf(student) {
  if (!student?.photoUrl) return null
  const url = student.photoUrl
  if (url.startsWith('http')) return url
  const ver = student.updatedAt ? new Date(student.updatedAt).getTime() : 0
  return `${getApiUrl()}${url}${url.includes('?') ? '' : `?v=${ver}`}`
}

/*
 * صحائف التقييم (WEB-29). One sheet per student for a period: athman and the
 * level come from the student's position and the sheikh may correct them; the
 * exams (per week, by order) and attendance are counted by the server. Sent on
 * WhatsApp from the sheikh's number (one, or all at once through the paced
 * queue), or printed.
 */

function formatSendResult(stats) {
  const waiting = (stats.queued || 0) + (stats.held || 0)
  const parts = []
  if (stats.queued) parts.push(`${stats.queued} ستُرسل على واتساب خلال دقائق`)
  if (stats.held) parts.push(`${stats.held} تنتظر إعادة ربط واتساب`)
  if (stats.sent) parts.push(`${stats.sent} أُرسلت`)
  if (stats.duplicate) parts.push(`${stats.duplicate} أُرسلت قبل قليل فلم تُكرَّر`)
  if (stats.noRecipient) parts.push(`${stats.noRecipient} طالب بلا ولي أمر`)
  if (stats.noLink) parts.push(`${stats.noLink} بلا وسيلة إرسال`)
  if (stats.optOut) parts.push(`${stats.optOut} رسائلهم موقوفة`)
  if (stats.failed) parts.push(`${stats.failed} لم تُرسل`)
  if (!parts.length) return 'لم يُرسل شيء'
  return (waiting || stats.sent ? '✓ ' : '') + parts.join(' · ')
}

export default function ReportCards({ onBack, focusStudentId = null, onOpenMessageLog, onOpenSettings }) {
  const { sheikhName, masjidName } = useMessageSettings()
  const [preset, setPreset] = useState('this_month')
  const [custom, setCustom] = useState({ from: '', to: '' })
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [edits, setEdits] = useState({})
  const [selected, setSelected] = useState(() => new Set())
  const [open, setOpen] = useState(focusStudentId)
  const [onlyFocus, setOnlyFocus] = useState(Boolean(focusStudentId))
  const [busy, setBusy] = useState('')
  const [toast, setToast] = useState('')
  const [printIds, setPrintIds] = useState(null)
  const [previewId, setPreviewId] = useState(null)
  const [signature, setSignature] = useState(null)

  useEffect(() => {
    reports.signature().then(r => setSignature(r.signature || null)).catch(() => {})
  }, [])

  const load = useCallback(async () => {
    if (preset === 'custom' && (!custom.from || !custom.to)) {
      setData(null)
      return
    }
    setLoading(true)
    setError('')
    setErrorCode('')
    try {
      const r = await reports.preview({ preset, from: custom.from, to: custom.to })
      setData(r)
      setSelected(new Set((r.cards || []).map(c => c.student.id)))
    } catch (e) {
      setError(e.message)
      setErrorCode(e.body?.code || (/بداية الفصل/.test(e.message) ? 'no_term_start' : ''))
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [preset, custom.from, custom.to])

  useEffect(() => { load() }, [load])

  const cards = useMemo(() => {
    const all = data?.cards || []
    return onlyFocus && focusStudentId ? all.filter(c => c.student.id === focusStudentId) : all
  }, [data, onlyFocus, focusStudentId])

  const chosen = cards.filter(c => selected.has(c.student.id))
  const setEdit = (id, key, value) => setEdits(prev => ({ ...prev, [id]: { ...(prev[id] || {}), [key]: value } }))

  function sheetProps(card) {
    return {
      card,
      period: data.period,
      edits: edits[card.student.id] || {},
      sheikhName,
      masjidName,
      signature,
      photoSrc: photoSrcOf(card.student),
      today: todayIso(),
    }
  }

  async function send(list) {
    if (!list.length) return
    const ok = await confirmDialog(
      list.length === 1 ? 'إرسال الصحيفة' : 'إرسال الصحائف',
      list.length === 1
        ? `ستُرسل صحيفة «${list[0].student.name}» إلى ولي أمره على واتساب من رقمك.`
        : `ستُرسل ${list.length} صحيفة إلى أولياء الأمور على واتساب من رقمك، واحدة واحدة بفاصل نصف دقيقة تقريبًا.`,
      { confirmLabel: 'إرسال', cancelLabel: 'تراجع' }
    )
    if (!ok) return
    setBusy(list.length === 1 ? list[0].student.id : 'all')
    try {
      const r = await reports.send({
        preset,
        from: custom.from,
        to: custom.to,
        items: list.map(c => ({ studentId: c.student.id, ...(edits[c.student.id] || {}) })),
      })
      setToast(formatSendResult(r.stats))
    } catch (e) {
      setToast(e.message)
    } finally {
      setBusy('')
    }
  }

  function print(list) {
    setPrintIds(new Set(list.map(c => c.student.id)))
    setTimeout(() => {
      window.print()
      setPrintIds(null)
    }, 50)
  }

  return (
    <div className="stack rc-page">
      <PageHeader title="صحائف التقييم" subtitle="صحيفة لكل طالب تُرسل لولي أمره" onBack={onBack} />

      <section className="rc-card">
        <h2 className="rc-h">الفترة</h2>
        <div className="rc-periods" role="group" aria-label="الفترة">
          {PERIODS.map(p => (
            <button
              key={p.id}
              type="button"
              className={`rc-chip ${preset === p.id ? 'is-on' : ''}`}
              aria-pressed={preset === p.id}
              onClick={() => setPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="rc-custom">
            <label className="field">
              <span className="field__label">من</span>
              <input className="input" type="date" value={custom.from} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} />
            </label>
            <label className="field">
              <span className="field__label">إلى</span>
              <input className="input" type="date" value={custom.to} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} />
            </label>
          </div>
        )}
        {data?.period && <p className="rc-period-label"><i className="fa-regular fa-calendar" aria-hidden="true" /> {data.period.label}</p>}
        {error && (
          <div className="alert alert--warning">
            {error}
            {errorCode === 'no_term_start' && onOpenSettings && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onOpenSettings}>فتح الإعدادات</button>
            )}
          </div>
        )}
      </section>

      {loading && <p className="meta">جارٍ الحساب…</p>}

      {!loading && data && (
        <section className="rc-card">
          <div className="rc-list-head">
            <h2 className="rc-h">{onlyFocus ? 'صحيفة الطالب' : `الطلاب (${cards.length})`}</h2>
            {!onlyFocus && cards.length > 1 && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setSelected(selected.size === cards.length ? new Set() : new Set(cards.map(c => c.student.id)))}
              >
                {selected.size === cards.length ? 'إلغاء تحديد الكل' : 'تحديد الكل'}
              </button>
            )}
            {onlyFocus && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setOnlyFocus(false)}>كل الطلاب</button>
            )}
          </div>

          <ul className="rc-list">
            {cards.map(card => {
              const id = card.student.id
              const e = edits[id] || {}
              const isOpen = open === id || cards.length === 1
              const rate = attendanceRate(card.attendance)
              return (
                <li key={id} className={`rc-row ${isOpen ? 'is-open' : ''}`}>
                  <div className="rc-row__head">
                    {!onlyFocus && (
                      <input
                        type="checkbox"
                        className="rc-check"
                        checked={selected.has(id)}
                        onChange={() => setSelected(prev => {
                          const next = new Set(prev)
                          if (next.has(id)) next.delete(id)
                          else next.add(id)
                          return next
                        })}
                        aria-label={`تحديد ${card.student.name}`}
                      />
                    )}
                    <button type="button" className="rc-row__toggle" onClick={() => setOpen(isOpen ? null : id)} aria-expanded={isOpen}>
                      <span className="rc-row__num">{card.student.number}</span>
                      <span className="rc-row__name">{card.student.name}</span>
                      <span className="rc-row__mini">
                        <span title="الامتحانات"><i className="fa-solid fa-clipboard-check" aria-hidden="true" /> {card.exams.weeks}</span>
                        <span title="الحضور"><i className="fa-solid fa-calendar-check" aria-hidden="true" /> {rate === null ? '—' : `${rate}%`}</span>
                      </span>
                      <i className={`fa-solid ${isOpen ? 'fa-chevron-up' : 'fa-chevron-down'}`} aria-hidden="true" />
                    </button>
                  </div>

                  {isOpen && (
                    <div className="rc-row__body">
                      <div className="rc-facts">
                        <div><b>{card.exams.weeks}</b><span>امتحانات أسبوعية</span></div>
                        <div className="ok"><b>{card.exams.first}</b><span>ناجح دور أول</span></div>
                        <div className="mid"><b>{card.exams.second}</b><span>ناجح دور ثانٍ</span></div>
                        <div className="bad"><b>{card.exams.failed}</b><span>راسب</span></div>
                        <div className="ok"><b>{card.attendance.present}</b><span>أيام الحضور</span></div>
                        <div className="bad"><b>{card.attendance.absent}</b><span>أيام الغياب</span></div>
                      </div>

                      <div className="rc-edit">
                        <label className="field">
                          <span className="field__label">عدد الأثمان المحفوظة في الفترة</span>
                          <input
                            className="input"
                            type="number"
                            inputMode="numeric"
                            min="0"
                            max="480"
                            placeholder={card.athman === null ? 'غير محدد' : String(card.athman)}
                            value={e.athman ?? (card.athman ?? '')}
                            onChange={ev => setEdit(id, 'athman', ev.target.value)}
                          />
                          <span className="field__hint">
                            {card.athman === null
                              ? 'لا يوجد مستوى حفظ مسجّل له. حدّده في ملفه، أو اكتب العدد.'
                              : card.athmanSince
                                ? `محسوب منذ ${card.athmanSince}، أول مستوى مسجّل له. عدّله إن لزم.`
                                : 'الفرق بين مستوى حفظه في آخر الفترة وأولها. عدّله إن لزم.'}
                          </span>
                        </label>
                        <label className="field">
                          <span className="field__label">مستوى الحفظ الحالي</span>
                          <input
                            className="input"
                            placeholder="مثل: سورة البقرة"
                            value={e.level ?? card.level ?? ''}
                            onChange={ev => setEdit(id, 'level', ev.target.value)}
                          />
                        </label>
                        <label className="field rc-edit__note">
                          <span className="field__label">ملاحظة الشيخ (اختياري)</span>
                          <textarea
                            className="input"
                            rows={2}
                            placeholder="مثل: بارك الله فيه، مجتهد"
                            value={e.note ?? ''}
                            onChange={ev => setEdit(id, 'note', ev.target.value)}
                          />
                        </label>
                      </div>

                      <div className="rc-row__grade">
                        <span className="field__label">التقدير العام (اختياري)</span>
                        <div className="rc-grades" role="group" aria-label="التقدير العام">
                          {GRADES.map(g => (
                            <button
                              key={g}
                              type="button"
                              className={e.grade === g ? 'is-on' : ''}
                              aria-pressed={e.grade === g}
                              onClick={() => setEdit(id, 'grade', e.grade === g ? '' : g)}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                      </div>

                      <details className="rc-preview">
                        <summary>كما ستصل لولي الأمر</summary>
                        <pre>{reportCardText(card, data.period, { sheikhName, masjidName }, e)}</pre>
                      </details>

                      <div className="rc-row__actions">
                        <button type="button" className="btn btn--primary" onClick={() => send([card])} disabled={Boolean(busy)}>
                          <i className="fa-brands fa-whatsapp" aria-hidden="true" /> {busy === id ? 'جارٍ…' : 'إرسال لولي أمره'}
                        </button>
                        <button type="button" className="btn btn--ghost" onClick={() => setPreviewId(id)}>
                          <i className="fa-solid fa-file-lines" aria-hidden="true" /> الصحيفة
                        </button>
                        <button type="button" className="btn btn--ghost" onClick={() => print([card])}>
                          <i className="fa-solid fa-print" aria-hidden="true" /> طباعة
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          {!cards.length && <p className="meta">لا يوجد طلاب.</p>}
        </section>
      )}

      {!onlyFocus && chosen.length > 0 && (
        <div className="rc-bar">
          <button type="button" className="btn btn--primary rc-bar__send" onClick={() => send(chosen)} disabled={Boolean(busy)}>
            <i className="fa-brands fa-whatsapp" aria-hidden="true" />
            {busy === 'all' ? 'جارٍ الإرسال…' : `إرسال ${chosen.length} صحيفة`}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => print(chosen)}>
            <i className="fa-solid fa-print" aria-hidden="true" /> طباعة
          </button>
        </div>
      )}

      {onOpenMessageLog && (
        <button type="button" className="btn btn--ghost" onClick={onOpenMessageLog}>
          <i className="fa-solid fa-envelope-open-text" aria-hidden="true" /> سجل الرسائل
        </button>
      )}

      {previewId && data && (() => {
        const card = data.cards.find(c => c.student.id === previewId)
        if (!card) return null
        return createPortal(
          <div className="rc-modal" role="dialog" aria-label="معاينة الصحيفة">
            <div className="rc-modal__bar">
              <button type="button" className="btn btn--ghost" onClick={() => setPreviewId(null)}>
                <i className="fa-solid fa-xmark" aria-hidden="true" /> إغلاق
              </button>
              <button type="button" className="btn btn--primary" onClick={() => print([card])}>
                <i className="fa-solid fa-print" aria-hidden="true" /> طباعة
              </button>
            </div>
            <div className="rc-modal__scroll">
              <FitA4>
                <ReportSheet {...sheetProps(card)} />
              </FitA4>
            </div>
          </div>,
          document.body
        )
      })()}

      {printIds && data && createPortal(
        <div className="rc-print" aria-hidden="true">
          {data.cards.filter(c => printIds.has(c.student.id)).map(card => (
            <ReportSheet key={card.student.id} {...sheetProps(card)} />
          ))}
        </div>,
        document.body
      )}

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </div>
  )
}

/* The A4 page (210 mm) shrunk to the screen's width for the on-screen preview. */
function FitA4({ children }) {
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const fit = () => setScale(Math.min(1, (window.innerWidth - 16) / 794))
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return (
    <div style={{ position: 'relative', width: 794 * scale, height: 1123 * scale, margin: '0 auto' }}>
      <div style={{ position: 'absolute', top: 0, left: 0, width: 794, transformOrigin: 'top left', transform: `scale(${scale})` }}>
        <div className="rs-preview__page">{children}</div>
      </div>
    </div>
  )
}
