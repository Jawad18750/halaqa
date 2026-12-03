import { useEffect, useState } from 'react'
import { whatsapp } from '../../api'

/*
 * One line that says where WhatsApp stands and opens its page.
 * `always`: also show it when all is well (the settings page); the dashboard
 * shows it only when the sheikh has something to do.
 */
export default function WhatsAppBanner({ onOpen, always = false }) {
  const [s, setS] = useState(null)

  useEffect(() => {
    let live = true
    whatsapp.status().then(r => { if (live) setS(r) }).catch(() => {})
    return () => { live = false }
  }, [])

  if (!s || !s.configured) return null
  const waiting = (s.held || 0) + (s.queued || 0)

  let tone = ''
  let title = ''
  let sub = ''
  if (s.status === 'unlinked') {
    title = 'أرسل النتائج لأولياء الأمور على واتساب'
    sub = 'من رقمك أنت. الربط مرة واحدة ويأخذ دقيقة.'
  } else if (s.status === 'disconnected') {
    tone = 'warn'
    title = 'رقم واتساب غير متصل'
    sub = waiting ? `${waiting} رسالة تنتظر. اضغط هنا لإعادة الربط.` : 'اضغط هنا لإعادة الربط.'
  } else if (s.status === 'pending') {
    tone = 'warn'
    title = 'لم يكتمل ربط واتساب'
    sub = 'اضغط هنا لإكمال الربط.'
  } else if (s.paused) {
    tone = 'warn'
    title = 'الإرسال على واتساب متوقف مؤقتًا'
    sub = waiting ? `${waiting} رسالة تنتظر.` : 'اضغط هنا لتشغيله.'
  } else {
    if (!always) return null
    title = 'واتساب مربوط'
    sub = 'الرسائل تُرسل لأولياء الأمور من رقمك.'
  }

  return (
    <button type="button" className={`wa-banner ${tone ? `wa-banner--${tone}` : ''}`} onClick={onOpen}>
      <i className={`wa-banner__icon ${tone ? 'fa-solid fa-triangle-exclamation' : 'fa-brands fa-whatsapp'}`} aria-hidden="true" />
      <span className="wa-banner__text">
        <strong>{title}</strong>
        <span>{sub}</span>
      </span>
      <i className="wa-banner__go fa-solid fa-chevron-left" aria-hidden="true" />
    </button>
  )
}
