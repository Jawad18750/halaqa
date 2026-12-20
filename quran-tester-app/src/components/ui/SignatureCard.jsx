import { useEffect, useRef, useState } from 'react'
import { reports } from '../../api'
import { cleanSignature } from '../../lib/signatureClean.js'

/*
 * «توقيعك»: the sheikh photographs his signature once; the app keeps only the
 * ink and prints it on every report sheet by itself.
 */
export default function SignatureCard() {
  const [saved, setSaved] = useState(null)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const input = useRef(null)

  useEffect(() => {
    reports.signature().then(r => setSaved(r.signature || null)).catch(() => {})
  }, [])

  async function onPick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy('clean')
    setError('')
    setDone('')
    try {
      setDraft(await cleanSignature(file))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  async function save() {
    setBusy('save')
    setError('')
    try {
      const r = await reports.saveSignature(draft)
      setSaved(r.signature)
      setDraft(null)
      setDone('حُفظ توقيعك. سيظهر في كل صحيفة تطبعها.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  async function remove() {
    setBusy('remove')
    try {
      await reports.removeSignature()
      setSaved(null)
      setDone('حُذف التوقيع.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  const shown = draft || saved
  return (
    <div className="sig">
      <ol className="sig__how">
        <li>وقّع بقلم أزرق أو أسود على ورقة بيضاء.</li>
        <li>اضغط «صوّر توقيعك» وصوّر التوقيع قريبًا وفي ضوء جيد.</li>
        <li>يُنظَّف التوقيع وحده، ثم تحفظه مرة واحدة.</li>
      </ol>

      {shown ? (
        <div className={`sig__paper ${draft ? 'sig__paper--draft' : ''}`}>
          <img src={shown} alt="التوقيع" />
          <span className="sig__line" />
          <span className="sig__caption">{draft ? 'هكذا سيظهر توقيعك في الصحيفة' : 'توقيعك المحفوظ'}</span>
        </div>
      ) : (
        <div className="sig__empty">
          <i className="fa-solid fa-signature" aria-hidden="true" />
          <span>لا يوجد توقيع محفوظ بعد</span>
        </div>
      )}

      {error && <div className="alert alert--error">{error}</div>}
      {done && <div className="alert alert--success">{done}</div>}

      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={onPick} />
      <div className="sig__actions">
        {draft ? (
          <>
            <button type="button" className="btn btn--primary" onClick={save} disabled={busy === 'save'}>
              <i className="fa-solid fa-check" aria-hidden="true" /> {busy === 'save' ? 'جارٍ الحفظ…' : 'حفظ التوقيع'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => input.current?.click()}>
              <i className="fa-solid fa-camera-rotate" aria-hidden="true" /> صوّر مرة أخرى
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--primary" onClick={() => input.current?.click()} disabled={busy === 'clean'}>
              <i className="fa-solid fa-camera" aria-hidden="true" /> {busy === 'clean' ? 'جارٍ تنظيف الصورة…' : saved ? 'تغيير التوقيع' : 'صوّر توقيعك'}
            </button>
            {saved && (
              <button type="button" className="btn btn--ghost sig__remove" onClick={remove} disabled={busy === 'remove'}>
                <i className="fa-solid fa-trash" aria-hidden="true" /> حذف
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
