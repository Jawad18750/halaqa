import { useEffect, useMemo, useState, useCallback } from 'react'
import { sessions, students, guardians, notifications, attendance } from '../api'
import { formatNaqza, toDateOnly } from '../lib/labels.js'
import { guardianCoverageStats } from '../lib/guardianUi.js'
import { useMessageSettings } from '../lib/MessageSettingsContext.jsx'
import PageHeader from './ui/PageHeader.jsx'
import DashboardWidget from './ui/DashboardWidget.jsx'
import DashboardStudentRow from './ui/DashboardStudentRow.jsx'
import QuickAccessGrid from './ui/QuickAccessGrid.jsx'
import AnnouncementList from './ui/AnnouncementList.jsx'
import EmptyState from './ui/EmptyState.jsx'
import WhatsAppBanner from './ui/WhatsAppBanner.jsx'

const AT_RISK_RECENT_LIMIT = 5
const AT_RISK_MIN_AVG = 60
const AT_RISK_MIN_FAIL_RATIO = 0.5
const AT_RISK_MIN_SESSIONS = 3
const IMPROVER_WINDOW_SIZE = 3
const INITIAL_LIST_LIMIT = 3
const RANK_TONES = ['gold', 'silver', 'bronze']

export default function Dashboard({ onNavigate, onOpenStudent, onAddStudent, onStudentsWithoutGuardian }) {
  const { waMode } = useMessageSettings()
  const chanIcon = waMode ? 'fa-brands fa-whatsapp' : 'fa-brands fa-telegram'
  const [week, setWeek] = useState(null)
  const [list, setList] = useState([])
  const [remaining, setRemaining] = useState(0)
  const [thumunList, setThumunList] = useState([])
  const [overviewSessions, setOverviewSessions] = useState([])
  const [guardianList, setGuardianList] = useState([])
  const [attendanceWeek, setAttendanceWeek] = useState(null)
  const [telegramLinkActivity, setTelegramLinkActivity] = useState([])
  const [recentSentMessages, setRecentSentMessages] = useState([])
  const [messageLogAttention, setMessageLogAttention] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showAllNotTested, setShowAllNotTested] = useState(false)
  const [showAllAtRisk, setShowAllAtRisk] = useState(false)
  const [showAllImprovers, setShowAllImprovers] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [w, studentsRes, overview, guardiansRes, activityRes, sentRes, statsRes] = await Promise.all([
        sessions.weekly(),
        students.list(),
        sessions.overview().catch(() => ({ sessions: [] })),
        guardians.list().catch(() => ({ guardians: [] })),
        notifications.log(20).catch(() => ({ entries: [] })),
        notifications.log({ limit: 5, status: 'sent' }).catch(() => ({ entries: [] })),
        notifications.logStats().catch(() => ({ stats: null })),
      ])
      const weekStart = w?.weekStartDate
      let attendanceRes = null
      if (weekStart) {
        const end = new Date(`${weekStart}T12:00:00`)
        end.setDate(end.getDate() + 6)
        attendanceRes = await attendance.overview(weekStart, toDateOnly(end)).catch(() => null)
      } else {
        attendanceRes = await attendance.overview().catch(() => null)
      }
      const s = studentsRes?.students || []
      setWeek(w)
      setList(s)
      setGuardianList(guardiansRes?.guardians || [])
      setAttendanceWeek(attendanceRes)
      setTelegramLinkActivity(
        (activityRes?.entries || []).filter(e => e.status === 'telegram_linked').slice(0, 3)
      )
      setRecentSentMessages(sentRes?.entries || [])
      setMessageLogAttention(statsRes?.stats?.needs_attention || 0)
      setOverviewSessions(Array.isArray(overview?.sessions) ? overview.sessions : [])
      const testedIds = new Set(w?.sessions?.map(x => x.student_id))
      setRemaining(Math.max(0, (s?.length || 0) - testedIds.size))
    } catch (e) {
      setWeek(null)
      setList([])
      setOverviewSessions([])
      setGuardianList([])
      setAttendanceWeek(null)
      setTelegramLinkActivity([])
      setRecentSentMessages([])
      setMessageLogAttention(0)
      setRemaining(0)
      setError(e?.message || 'تعذر تحميل البيانات')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    fetch('/quran-thumun-data.json').then(r => r.json()).then(d => setThumunList(d.thumuns || [])).catch(() => {})
  }, [])

  const studentById = useCallback((id) => list.find(s => s.id === id), [list])

  function openProfile(id) {
    const s = studentById(id)
    if (s && onOpenStudent) onOpenStudent(s, 'students')
  }

  const naqzaLabels = useMemo(() => {
    const labels = []
    for (let n = 1; n <= 20; n++) {
      const first = thumunList.filter(t => t.naqza === n).sort((a, b) => a.id - b.id)[0]
      labels.push(first?.name || `النقزة ${n}`)
    }
    return labels
  }, [thumunList])

  const studentMeta = useMemo(() => {
    const map = new Map()
    for (const s of list) {
      map.set(s.id, { id: s.id, number: Number(s.number || 0), numberLabel: String(s.number ?? '—'), name: s.name || '—' })
    }
    return map
  }, [list])

  const testedStudentIds = useMemo(() => new Set((week?.sessions || []).map(s => s.student_id)), [week])

  const notTestedThisWeek = useMemo(() => {
    return list
      .filter(s => !testedStudentIds.has(s.id))
      .map(s => ({ id: s.id, number: Number(s.number || 0), numberLabel: String(s.number ?? '—'), name: s.name || '—' }))
      .sort((a, b) => a.number - b.number)
  }, [list, testedStudentIds])

  const studentHistoryMap = useMemo(() => {
    const grouped = new Map()
    for (const row of overviewSessions) {
      const id = row?.student_id
      if (!id) continue
      const at = parseTime(row.attempt_at || row.created_at)
      if (!grouped.has(id)) grouped.set(id, [])
      grouped.get(id).push({ score: Number(row.score || 0), passed: Boolean(row.passed), at })
    }
    for (const [, rows] of grouped) rows.sort((a, b) => a.at - b.at)
    return grouped
  }, [overviewSessions])

  const atRiskStudents = useMemo(() => {
    const results = []
    for (const [studentId, rows] of studentHistoryMap.entries()) {
      const recent = rows.slice(-AT_RISK_RECENT_LIMIT)
      if (recent.length < AT_RISK_MIN_SESSIONS) continue
      const avg = average(recent.map(r => r.score))
      const failRatio = recent.filter(r => !r.passed).length / recent.length
      if (avg >= AT_RISK_MIN_AVG && failRatio < AT_RISK_MIN_FAIL_RATIO) continue
      const meta = studentMeta.get(studentId) || { numberLabel: '—', name: '—', number: 999999 }
      results.push({ id: studentId, ...meta, avg, failRatio, recentCount: recent.length })
    }
    return results.sort((a, b) => a.avg - b.avg || b.failRatio - a.failRatio || a.number - b.number)
  }, [studentHistoryMap, studentMeta])

  const topImprovers = useMemo(() => {
    const results = []
    for (const [studentId, rows] of studentHistoryMap.entries()) {
      if (rows.length < IMPROVER_WINDOW_SIZE * 2) continue
      const beforeAvg = average(rows.slice(0, IMPROVER_WINDOW_SIZE).map(r => r.score))
      const afterAvg = average(rows.slice(-IMPROVER_WINDOW_SIZE).map(r => r.score))
      const delta = afterAvg - beforeAvg
      if (delta <= 0) continue
      const meta = studentMeta.get(studentId) || { numberLabel: '—', name: '—', number: 999999 }
      results.push({ id: studentId, ...meta, beforeAvg, afterAvg, delta })
    }
    return results.sort((a, b) => b.delta - a.delta || b.afterAvg - a.afterAvg)
  }, [studentHistoryMap, studentMeta])

  const weeklyGoal = useMemo(() => {
    const target = list.length
    const completed = testedStudentIds.size
    const percent = target > 0 ? Math.min(100, Math.round((completed / target) * 100)) : 0
    return { target, completed, percent }
  }, [list.length, testedStudentIds])

  const attendanceTotals = attendanceWeek?.totals || null
  const attendanceTodayStatus = useMemo(() => {
    const today = attendanceWeek?.today
    if (!today || !attendanceWeek?.days?.length) return { closed: false }
    const day = attendanceWeek.days.find(d => d.date === today)
    return { closed: Boolean(day?.closed), reason: day?.reasons?.[0] || day?.builtInHoliday?.name || '' }
  }, [attendanceWeek])

  const attendanceWeekRate = Math.min(100, Math.max(0, Number(attendanceTotals?.weekRate ?? 0)))
  const presentToday = Number(attendanceTotals?.presentToday ?? 0)
  const presentTodayTotal = Number(attendanceTotals?.presentTodayTotal ?? list.length)
  const studyDayCount = Number(attendanceTotals?.studyDayCount ?? 0)
  const absentToday = attendanceTodayStatus.closed
    ? 0
    : Math.max(0, presentTodayTotal - presentToday)

  const guardianMetrics = useMemo(
    () => guardianCoverageStats(guardianList, list),
    [guardianList, list]
  )

  const quickAccessItems = useMemo(() => [
    {
      id: 'attendance',
      label: 'الحضور',
      hint: 'مسح QR سريع',
      icon: 'fa-solid fa-clipboard-check',
      tone: 'accent',
      featured: true,
      onClick: () => onNavigate?.('attendance'),
    },
    {
      id: 'students',
      label: 'الطلاب',
      hint: `${list.length.toLocaleString('ar-EG-u-nu-latn')} طالب`,
      icon: 'fa-solid fa-users',
      tone: 'default',
      onClick: () => onNavigate?.('students'),
    },
    {
      id: 'add-student',
      label: 'إضافة طالب',
      hint: 'مع أولياء الأمور',
      icon: 'fa-solid fa-user-plus',
      tone: 'accent',
      featured: true,
      onClick: () => onAddStudent?.(),
    },
    {
      id: 'guardians',
      label: 'أولياء الأمور',
      hint: guardianMetrics.needsInvite
        ? `${guardianMetrics.needsInvite.toLocaleString('ar-EG-u-nu-latn')} ${waMode ? 'ليس على واتساب' : 'بحاجة دعوة'}`
        : `${guardianMetrics.linked.toLocaleString('ar-EG-u-nu-latn')} ${waMode ? 'تصلهم الرسائل' : 'مربوط Telegram'}`,
      icon: 'fa-solid fa-user-group',
      tone: 'telegram',
      badge: guardianMetrics.needsInvite || null,
      featured: guardianMetrics.needsInvite > 0,
      onClick: () => onNavigate?.('guardians'),
    },
    {
      id: 'broadcast',
      label: waMode ? 'رسائل لأولياء الأمور' : 'رسائل Telegram',
      hint: 'بث جماعي',
      icon: chanIcon,
      tone: 'telegram-soft',
      onClick: () => onNavigate?.('broadcast'),
    },
    {
      id: 'today-results',
      label: 'نتائج اليوم',
      hint: 'إرسال للأولياء',
      icon: 'fa-paper-plane',
      tone: 'telegram',
      featured: true,
      onClick: () => onNavigate?.('todayResults'),
    },
    {
      id: 'qrcodes',
      label: 'رموز الطلاب',
      hint: 'طباعة ملصقات',
      icon: 'fa-solid fa-qrcode',
      tone: 'default',
      onClick: () => onNavigate?.('qrcodes'),
    },
    {
      id: 'attendance-log',
      label: 'سجل الحضور',
      hint: `${attendanceWeekRate}% هذا الأسبوع`,
      icon: 'fa-solid fa-clipboard-list',
      tone: 'default',
      onClick: () => onNavigate?.('attendanceLog'),
    },
    {
      id: 'message-log',
      label: 'سجل الرسائل',
      hint: messageLogAttention > 0
        ? `${messageLogAttention.toLocaleString('ar-EG-u-nu-latn')} تحتاج انتباه`
        : 'ما أُرسل لأولياء الأمور',
      icon: 'fa-solid fa-envelope-open-text',
      tone: messageLogAttention > 0 ? 'warn' : 'telegram-soft',
      badge: messageLogAttention || null,
      featured: messageLogAttention > 0,
      onClick: () => onNavigate?.('messageLog', messageLogAttention > 0 ? { status: 'failed' } : null),
    },
    {
      id: 'weekly',
      label: 'نظرة زمنية',
      hint: 'جلسات وجداول',
      icon: 'fa-solid fa-chart-column',
      tone: 'default',
      onClick: () => onNavigate?.('weekly'),
    },
    {
      id: 'leaderboard',
      label: 'لوحة الصدارة',
      hint: 'ترتيب الأسبوع',
      icon: 'fa-solid fa-trophy',
      tone: 'gold',
      onClick: () => onNavigate?.('leaderboard'),
    },
  ], [list.length, guardianMetrics.needsInvite, guardianMetrics.linked, attendanceWeekRate, messageLogAttention, onNavigate, onAddStudent, waMode, chanIcon])

  const announcements = useMemo(() => {
    const items = []
    if (waMode && guardianMetrics.needsInvite > 0) {
      items.push({
        id: 'not-on-whatsapp',
        tone: 'warn',
        icon: 'fa-solid fa-phone-slash',
        title: `${guardianMetrics.needsInvite} من أرقام أولياء الأمور ليست على واتساب`,
        body: 'لن تصلهم الرسائل. صحّح أرقامهم من صفحة أولياء الأمور.',
        action: 'guardians',
        actionLabel: 'أولياء الأمور',
      })
    }
    if (!waMode && guardianMetrics.needsInvite > 0) {
      items.push({
        id: 'invite-guardians',
        tone: 'warn',
        icon: 'fa-brands fa-telegram',
        title: `${guardianMetrics.needsInvite} من أولياء الأمور لم يتم ربطهم بعد`,
        body: 'أرسل رابط الربط عبر واتساب أو Telegram أو رسالة نصية، حتى يتمكن ولي الأمر من استلام نتائج الطالب تلقائيًا.',
        action: 'guardians',
        actionLabel: 'إدارة الدعوات',
      })
    }
    if (guardianMetrics.studentsWithoutGuardian > 0) {
      items.push({
        id: 'students-no-guardian',
        tone: 'info',
        icon: 'fa-solid fa-user-shield',
        title: `${guardianMetrics.studentsWithoutGuardian} طالب دون ولي أمر مسجّل`,
        body: `افتح ملف كل طالب وأضف بيانات ولي الأمر لتفعيل متابعة النتائج والإشعارات عبر ${waMode ? 'واتساب' : 'Telegram'}.`,
        action: 'studentsWithoutGuardian',
        actionLabel: 'عرض الطلاب وإكمال البيانات',
      })
    }
    if (!waMode) items.push({
      id: 'feature-telegram',
      tone: 'telegram',
      icon: 'fa-solid fa-bell',
      title: 'ميزة جديدة: إشعارات أولياء الأمور',
      body: 'يمكن الآن إرسال نتائج الاختبارات تلقائيًا إلى أولياء الأمور المرتبطين عبر Telegram.',
      action: 'guardians',
      actionLabel: 'تعرّف على الميزة',
    })
    return items
  }, [guardianMetrics, waMode])

  function handleAnnouncementAction(action) {
    if (action === 'studentsWithoutGuardian') onStudentsWithoutGuardian?.()
    else if (action === 'addStudent') onAddStudent?.()
    else onNavigate?.(action)
  }

  const passCount = countPass(week)
  const failCount = countFail(week)
  const weekSessions = week?.sessions?.length ?? 0
  const passRate = weekSessions ? Math.round((passCount / weekSessions) * 100) : 0
  const top = topStudents(week)
  const weekRange = formatWeekRange(attendanceWeek?.from || week?.weekStartDate, attendanceWeek?.to)

  if (loading && !week && !error) return <div className="loading">جاري التحميل…</div>

  return (
    <div className="stack dash-page">
      <PageHeader
        title="الرئيسية"
        actions={(
          <button type="button" className="btn btn--ghost btn--sm" onClick={load} disabled={loading}>
            <i className="fa-solid fa-rotate" /> تحديث
          </button>
        )}
      />

      {error && (
        <div className="alert alert--error cluster" style={{ justifyContent: 'space-between' }}>
          <span>{error}</span>
          <button type="button" className="btn btn--sm" onClick={load}>إعادة المحاولة</button>
        </div>
      )}

      <WhatsAppBanner onOpen={() => onNavigate?.('whatsapp')} />

      <section className="dash-summary appear">
        <div className="dash-summary__top">
          <div className="dash-summary__intro">
            <span className="dash-summary__eyebrow">
              <i className="fa-solid fa-calendar-week" aria-hidden="true" />
              ملخص الأسبوع الحالي
            </span>
            {weekRange && <p className="dash-summary__range">{weekRange}</p>}
          </div>
          <div className="dash-summary__rings">
            <div className="dash-summary__ring" title="تقدم الاختبار" aria-hidden="true">
              <svg viewBox="0 0 44 44" className="dash-summary__ring-svg">
                <circle className="dash-summary__ring-track" cx="22" cy="22" r="18" />
                <circle
                  className="dash-summary__ring-fill"
                  cx="22"
                  cy="22"
                  r="18"
                  style={{ strokeDashoffset: `${113 - (113 * weeklyGoal.percent) / 100}` }}
                />
              </svg>
              <span className="dash-summary__ring-label">{weeklyGoal.percent}%</span>
              <span className="dash-summary__ring-caption">اختبار</span>
            </div>
            <div className="dash-summary__ring dash-summary__ring--attendance" title="حضور أيام الدراسة" aria-hidden="true">
              <svg viewBox="0 0 44 44" className="dash-summary__ring-svg">
                <circle className="dash-summary__ring-track" cx="22" cy="22" r="18" />
                <circle
                  className="dash-summary__ring-fill dash-summary__ring-fill--success"
                  cx="22"
                  cy="22"
                  r="18"
                  style={{ strokeDashoffset: `${113 - (113 * attendanceWeekRate) / 100}` }}
                />
              </svg>
              <span className="dash-summary__ring-label">{attendanceWeekRate}%</span>
              <span className="dash-summary__ring-caption">حضور</span>
            </div>
          </div>
        </div>

        <div className="dash-summary__kpis">
          <div className="dash-kpi">
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-users" /></span>
            <div>
              <div className="dash-kpi__value">{list.length.toLocaleString('ar-EG-u-nu-latn')}</div>
              <div className="dash-kpi__label">عدد الطلاب</div>
            </div>
          </div>
          <div className="dash-kpi dash-kpi--warn">
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-hourglass-half" /></span>
            <div>
              <div className="dash-kpi__value">{remaining.toLocaleString('ar-EG-u-nu-latn')}</div>
              <div className="dash-kpi__label">متبقون هذا الأسبوع</div>
            </div>
          </div>
          <div className="dash-kpi">
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-clipboard-check" /></span>
            <div>
              <div className="dash-kpi__value">{weekSessions.toLocaleString('ar-EG-u-nu-latn')}</div>
              <div className="dash-kpi__label">اختبارات الأسبوع</div>
            </div>
          </div>
          <button
            type="button"
            className="dash-kpi dash-kpi--success dash-kpi--action"
            onClick={() => onNavigate?.('attendance')}
            title="فتح تسجيل الحضور"
          >
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-calendar-check" /></span>
            <div>
              <div className="dash-kpi__value">
                {attendanceTodayStatus.closed
                  ? 'عطلة'
                  : `${presentToday.toLocaleString('ar-EG-u-nu-latn')}/${presentTodayTotal.toLocaleString('ar-EG-u-nu-latn')}`}
              </div>
              <div className="dash-kpi__label">الحضور اليوم</div>
            </div>
          </button>
          <button
            type="button"
            className="dash-kpi dash-kpi--success dash-kpi--action"
            onClick={() => onNavigate?.('attendanceLog')}
            title="فتح سجل الحضور"
          >
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-clipboard-list" /></span>
            <div>
              <div className="dash-kpi__value">{attendanceWeekRate}%</div>
              <div className="dash-kpi__label">حضور الأسبوع</div>
            </div>
          </button>
          <div className="dash-kpi dash-kpi--success">
            <span className="dash-kpi__icon" aria-hidden="true"><i className="fa-solid fa-chart-line" /></span>
            <div>
              <div className="dash-kpi__value">{passRate}%</div>
              <div className="dash-kpi__label">نسبة النجاح</div>
            </div>
          </div>
        </div>

        <div className="dash-summary__goals">
          <div className="dash-summary__goal">
            <div className="dash-summary__goal-text">
              <span>تقدم الاختبار</span>
              <strong>
                {weeklyGoal.completed.toLocaleString('ar-EG-u-nu-latn')}
                {' / '}
                {weeklyGoal.target.toLocaleString('ar-EG-u-nu-latn')}
              </strong>
            </div>
            <div
              className="dash-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={weeklyGoal.percent}
              aria-label="تقدم الاختبار"
            >
              <span className="dash-progress__fill" style={{ width: `${weeklyGoal.percent}%` }} />
            </div>
          </div>
          <div className="dash-summary__goal">
            <div className="dash-summary__goal-text">
              <span>حضور أيام الدراسة</span>
              <strong>
                {attendanceWeekRate}%
                {studyDayCount > 0 && (
                  <span className="dash-summary__goal-sub">
                    {' · '}
                    {studyDayCount.toLocaleString('ar-EG-u-nu-latn')}
                    {' يوم'}
                  </span>
                )}
              </strong>
            </div>
            <div
              className="dash-progress dash-progress--attendance"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={attendanceWeekRate}
              aria-label="حضور أيام الدراسة"
            >
              <span className="dash-progress__fill dash-progress__fill--success" style={{ width: `${attendanceWeekRate}%` }} />
            </div>
            {!attendanceTodayStatus.closed && absentToday > 0 && (
              <p className="dash-summary__goal-hint meta">
                {absentToday.toLocaleString('ar-EG-u-nu-latn')}
                {' غائب اليوم'}
              </p>
            )}
          </div>
        </div>
      </section>

      <div className="dash-panels-row">
        {announcements.length > 0 && (
          <section className="dash-announcements appear">
            <div className="dash-section-head">
              <h2 className="dash-section-head__title">
                <i className="fa-solid fa-bullhorn" aria-hidden />
                إعلانات
              </h2>
            </div>
            <AnnouncementList items={announcements} onAction={handleAnnouncementAction} />
          </section>
        )}

        <section className={`dash-quick appear ${announcements.length === 0 ? 'dash-quick--solo' : ''}`}>
          <div className="dash-section-head">
            <h2 className="dash-section-head__title">
              <i className="fa-solid fa-bolt" aria-hidden />
              وصول سريع
            </h2>
          </div>
          <QuickAccessGrid items={quickAccessItems} />
        </section>
      </div>

      <div className="dash-grid">
        <DashboardWidget title="نظرة عامة" icon="fa-gauge-high" variant="default">
          <div className="dash-overview">
            <div className="dash-overview__item">
              <span className="dash-overview__label">بداية الأسبوع</span>
              <span className="dash-overview__value">
                {week?.weekStartDate ? new Date(week.weekStartDate).toLocaleDateString('ar-EG-u-nu-latn') : '—'}
              </span>
            </div>
            <div className="dash-overview__item dash-overview__item--pass">
              <span className="dash-overview__label">نجاحات</span>
              <span className="dash-overview__value">{passCount.toLocaleString('ar-EG-u-nu-latn')}</span>
            </div>
            <div className="dash-overview__item dash-overview__item--fail">
              <span className="dash-overview__label">إخفاقات</span>
              <span className="dash-overview__value">{failCount.toLocaleString('ar-EG-u-nu-latn')}</span>
            </div>
            <div className="dash-overview__item dash-overview__item--accent">
              <span className="dash-overview__label">النقزة الأكثر</span>
              <span className="dash-overview__value dash-overview__value--sm">
                {formatNaqza(mostTestedNaqza(week), thumunList, naqzaLabels)}
              </span>
            </div>
          </div>
        </DashboardWidget>

        <DashboardWidget
          title={waMode ? 'أولياء الأمور وواتساب' : 'أولياء الأمور و Telegram'}
          icon="fa-user-group"
          variant="default"
          badge={guardianMetrics.needsInvite || null}
          className="dash-grid__full dash-widget--telegram"
          actions={(
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate?.('guardians')}>
              إدارة
            </button>
          )}
        >
          <div className="dash-guardians">
            <div className="dash-guardians__stats">
              <div className="dash-guardians__stat">
                <span className="dash-guardians__stat-value">{guardianMetrics.total.toLocaleString('ar-EG-u-nu-latn')}</span>
                <span className="dash-guardians__stat-label">أولياء</span>
              </div>
              <div className={`dash-guardians__stat ${guardianMetrics.linked > 0 ? 'dash-guardians__stat--ok' : ''}`}>
                <span className="dash-guardians__stat-value">{guardianMetrics.linked.toLocaleString('ar-EG-u-nu-latn')}</span>
                <span className="dash-guardians__stat-label">{waMode ? 'تصلهم الرسائل' : 'مربوط Telegram'}</span>
              </div>
              <div className={`dash-guardians__stat ${guardianMetrics.needsInvite > 0 ? 'dash-guardians__stat--warn' : ''}`}>
                <span className="dash-guardians__stat-value">{guardianMetrics.needsInvite.toLocaleString('ar-EG-u-nu-latn')}</span>
                <span className="dash-guardians__stat-label">{waMode ? 'ليس على واتساب' : 'بحاجة دعوة'}</span>
              </div>
              {guardianMetrics.studentsWithoutGuardian > 0 && (
                <div className="dash-guardians__stat dash-guardians__stat--info">
                  <span className="dash-guardians__stat-value">{guardianMetrics.studentsWithoutGuardian.toLocaleString('ar-EG-u-nu-latn')}</span>
                  <span className="dash-guardians__stat-label">بدون ولي</span>
                </div>
              )}
            </div>

            {(telegramLinkActivity.length > 0 || recentSentMessages.length > 0) && (
              <div className="dash-guardians__recent">
                {[...telegramLinkActivity.slice(0, 1), ...recentSentMessages.slice(0, 2)].map(entry => (
                  <div key={entry.id} className="dash-guardians__recent-item">
                    <i className={entry.channel === 'whatsapp' ? 'fa-brands fa-whatsapp' : 'fa-brands fa-telegram'} aria-hidden />
                    <span>
                      {entry.student_name ? `${entry.student_name} · ` : ''}
                      {entry.message_preview || entry.message_body || '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="dash-guardians__actions">
              <button type="button" className="btn btn--primary dash-guardians__action" onClick={() => onNavigate?.('todayResults')}>
                <i className="fa-solid fa-paper-plane" />
                إرسال نتائج اليوم
              </button>
              {!waMode && guardianMetrics.needsInvite > 0 ? (
                <button type="button" className="btn btn--ghost dash-guardians__action" onClick={() => onNavigate?.('guardians')}>
                  <i className="fa-brands fa-telegram" />
                  دعوات ({guardianMetrics.needsInvite.toLocaleString('ar-EG-u-nu-latn')})
                </button>
              ) : (
                <button type="button" className="btn btn--ghost dash-guardians__action" onClick={() => onNavigate?.('guardians')}>
                  <i className="fa-solid fa-user-group" />
                  أولياء الأمور
                </button>
              )}
              <button type="button" className="btn btn--ghost dash-guardians__action" onClick={() => onNavigate?.('broadcast')}>
                <i className={chanIcon} />
                بث جماعي
              </button>
              {guardianMetrics.studentsWithoutGuardian > 0 && (
                <button type="button" className="btn btn--ghost dash-guardians__action dash-guardians__action--wide" onClick={() => onStudentsWithoutGuardian?.()}>
                  <i className="fa-solid fa-user-shield" />
                  إكمال بيانات الأولياء ({guardianMetrics.studentsWithoutGuardian.toLocaleString('ar-EG-u-nu-latn')})
                </button>
              )}
            </div>
          </div>
        </DashboardWidget>

        <DashboardWidget
          title="أفضل الطلاب هذا الأسبوع"
          icon="fa-trophy"
          variant="success"
          badge={top.length ? top.length : null}
        >
          {top.length === 0 ? (
            <EmptyState
              title="لا بيانات هذا الأسبوع"
              icon="fa-trophy"
              action={onNavigate && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate('weekly')}>
                  عرض النظرة الزمنية
                </button>
              )}
            />
          ) : (
            <div className="dash-list">
              {top.map((s, i) => (
                <DashboardStudentRow
                  key={s.id}
                  id={s.id}
                  rank={i + 1}
                  rankTone={RANK_TONES[i] || 'default'}
                  name={s.name}
                  meta={`متوسط ${s.avg.toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 1 })} • ${s.passes} نجاح`}
                  onOpen={openProfile}
                />
              ))}
            </div>
          )}
        </DashboardWidget>

        <DashboardWidget
          title="طلاب غير مختبرين هذا الأسبوع"
          icon="fa-user-clock"
          variant="warning"
          badge={notTestedThisWeek.length || null}
          actions={(
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate?.('students')}>
              فتح القائمة
            </button>
          )}
        >
          <WidgetList
            items={notTestedThisWeek}
            showAll={showAllNotTested}
            setShowAll={setShowAllNotTested}
            emptyText="جميع الطلاب اُختبروا"
            emptyIcon="fa-check-circle"
            onOpen={openProfile}
          />
        </DashboardWidget>

        <DashboardWidget
          title="طلاب بحاجة تدخل"
          icon="fa-triangle-exclamation"
          variant="danger"
          badge={atRiskStudents.length || null}
          actions={(
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate?.('leaderboard')}>
              لوحة الصدارة
            </button>
          )}
        >
          <WidgetList
            items={atRiskStudents}
            showAll={showAllAtRisk}
            setShowAll={setShowAllAtRisk}
            emptyText="لا يوجد طلاب بحاجة تدخل"
            emptyIcon="fa-shield-heart"
            onOpen={openProfile}
            renderMeta={s => `متوسط ${s.avg.toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 1 })} • إخفاق ${Math.round(s.failRatio * 100)}%`}
          />
        </DashboardWidget>

        <DashboardWidget
          title="الأكثر تحسناً"
          icon="fa-arrow-trend-up"
          variant="improve"
          badge={topImprovers.length || null}
        >
          <WidgetList
            items={topImprovers}
            showAll={showAllImprovers}
            setShowAll={setShowAllImprovers}
            emptyText="لا بيانات كافية"
            emptyIcon="fa-chart-line"
            onOpen={openProfile}
            renderMeta={s => `+${s.delta.toFixed(1)} (${s.beforeAvg.toFixed(1)} → ${s.afterAvg.toFixed(1)})`}
          />
        </DashboardWidget>

        <DashboardWidget title="تقدم هدف الأسبوع" icon="fa-bullseye" variant="goal" className="dash-grid__full">
          <div className="dash-goal">
            <div className="dash-goal__layout">
              <div className="dash-goal__ring" aria-hidden="true">
                <svg viewBox="0 0 44 44" className="dash-goal__ring-svg">
                  <circle className="dash-goal__ring-track" cx="22" cy="22" r="18" />
                  <circle
                    className="dash-goal__ring-fill"
                    cx="22"
                    cy="22"
                    r="18"
                    style={{ strokeDashoffset: `${113 - (113 * weeklyGoal.percent) / 100}` }}
                  />
                </svg>
                <span className="dash-goal__ring-label">{weeklyGoal.percent}%</span>
              </div>

              <div className="dash-goal__body">
                <div className="dash-goal__headline">
                  <strong>
                    {weeklyGoal.completed.toLocaleString('ar-EG-u-nu-latn')}
                    <span className="dash-goal__headline-sep">/</span>
                    {weeklyGoal.target.toLocaleString('ar-EG-u-nu-latn')}
                  </strong>
                  <span className="meta">طالب اُختبر هذا الأسبوع</span>
                </div>

                <div className="dash-goal__metrics">
                  <div className="dash-goal__metric">
                    <span className="dash-goal__metric-value">{weeklyGoal.target.toLocaleString('ar-EG-u-nu-latn')}</span>
                    <span className="dash-goal__metric-label">الهدف</span>
                  </div>
                  <div className="dash-goal__metric dash-goal__metric--ok">
                    <span className="dash-goal__metric-value">{weeklyGoal.completed.toLocaleString('ar-EG-u-nu-latn')}</span>
                    <span className="dash-goal__metric-label">المكتمل</span>
                  </div>
                  <div className="dash-goal__metric dash-goal__metric--accent">
                    <span className="dash-goal__metric-value">{remaining.toLocaleString('ar-EG-u-nu-latn')}</span>
                    <span className="dash-goal__metric-label">متبقٍ</span>
                  </div>
                </div>
              </div>
            </div>

            <div
              className="dash-progress dash-progress--lg dash-goal__bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={weeklyGoal.percent}
              aria-label="تقدم هدف الأسبوع"
            >
              <span className="dash-progress__fill" style={{ width: `${weeklyGoal.percent}%` }} />
            </div>

            <p className="dash-goal__hint">
              {weeklyGoal.percent >= 100
                ? 'تم اختبار جميع الطلاب هذا الأسبوع — أحسنت!'
                : `متبقٍ ${remaining.toLocaleString('ar-EG-u-nu-latn')} طالب لإكمال الهدف`}
            </p>
          </div>
        </DashboardWidget>
      </div>
    </div>
  )
}

function WidgetList({ items, showAll, setShowAll, emptyText, emptyIcon, onOpen, renderMeta }) {
  const visible = showAll ? items : items.slice(0, INITIAL_LIST_LIMIT)
  return (
    <>
      <div className="dash-list">
        {visible.map(s => (
          <DashboardStudentRow
            key={s.id}
            id={s.id}
            numberLabel={s.numberLabel}
            name={s.name}
            meta={renderMeta?.(s)}
            onOpen={onOpen}
          />
        ))}
        {visible.length === 0 && <EmptyState title={emptyText} icon={emptyIcon || 'fa-inbox'} />}
      </div>
      {items.length > INITIAL_LIST_LIMIT && (
        <button type="button" className="btn btn--ghost dash-list-toggle" onClick={() => setShowAll(v => !v)}>
          {showAll ? 'عرض أقل' : `عرض الكل (${items.length})`}
        </button>
      )}
    </>
  )
}

function formatWeekRange(weekStartDate, weekEndDate) {
  if (!weekStartDate) return ''
  const start = new Date(`${weekStartDate}T12:00:00`)
  if (Number.isNaN(start.getTime())) return ''
  const end = weekEndDate
    ? new Date(`${weekEndDate}T12:00:00`)
    : (() => { const d = new Date(start); d.setDate(d.getDate() + 6); return d })()
  const fmt = d => d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' })
  return `${fmt(start)} — ${fmt(end)}`
}

function average(values) {
  if (!values.length) return 0
  return values.reduce((sum, n) => sum + Number(n || 0), 0) / values.length
}

function parseTime(value) {
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : 0
}

function mostTestedNaqza(week) {
  const map = new Map()
  for (const s of week?.sessions || []) {
    if (s.selected_naqza) map.set(s.selected_naqza, (map.get(s.selected_naqza) || 0) + 1)
  }
  const arr = [...map.entries()].sort((a, b) => b[1] - a[1])
  return arr.length ? arr[0][0] : null
}

function countPass(week) { return (week?.sessions || []).filter(s => s.passed).length }
function countFail(week) { return (week?.sessions || []).filter(s => !s.passed).length }

function topStudents(week) {
  const byStudent = new Map()
  for (const s of week?.sessions || []) {
    if (!byStudent.has(s.student_id)) byStudent.set(s.student_id, { id: s.student_id, number: s.student_number, name: s.student_name, sum: 0, cnt: 0, passes: 0 })
    const agg = byStudent.get(s.student_id)
    agg.sum += Number(s.score || 0)
    agg.cnt += 1
    if (s.passed) agg.passes += 1
  }
  return [...byStudent.values()].map(x => ({ ...x, avg: x.cnt ? x.sum / x.cnt : 0 })).sort((a, b) => b.avg - a.avg || b.passes - a.passes).slice(0, 3)
}
