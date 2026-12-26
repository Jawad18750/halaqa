/*
 * صحيفة تقييم الطالب (WEB-29): one sheet per student for a period, sent to the
 * guardians. Decisions (owner, 2026-12-20):
 *  - periods: this/last week, this/last month, last 6 months, this year,
 *    since the term start (users.term_start), or a custom range;
 *  - athman memorised in the period comes from the position history (end − start);
 *    the current level from the student's position
 *    (counted from the end of the Mushaf back, as this halaqa memorises) and the sheikh may
 *    edit both before sending;
 *  - exam rounds per week, by the order of that week's tests: the first test
 *    passed = دور أول; failed first, passed later that week = دور ثان; no pass
 *    = راسب. «عدد الامتحانات الأسبوعية» = the number of weeks tested.
 */
import { pool } from './db.js'
import { loadThumunData } from './thumunData.js'
import { formatMemorizationThumun, formatQalamOrdinal } from './memorizationContext.js'
import { getCalendarSettings, getCalendarStatus, todayInHalaqaTimeZone, HALAQA_TIME_ZONE } from './halaqaCalendar.js'
import { enumerateDates, getWeekStartSaturday, addDays } from './attendanceService.js'

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
const ISO = /^\d{4}-\d{2}-\d{2}$/

/* «التقدير العام», chosen by the sheikh (never computed). */
export const GRADES = ['ممتاز', 'جيد جدًا', 'جيد', 'مقبول', 'يحتاج متابعة']

export const MODE_LABELS = { naqza: 'نقزة', juz: 'جزء', five_hizb: 'خمسة أحزاب', quarter: 'ربع القرآن', half: 'نصف القرآن', full: 'القرآن كاملًا' }

export const PERIOD_PRESETS = ['this_week', 'last_week', 'this_month', 'last_month', 'last_6_months', 'this_year', 'term', 'custom']

const pad = (n) => String(n).padStart(2, '0')
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** «20 ديسمبر 2026» */
export function arabicDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number)
  return `${d} ${MONTHS[m - 1]} ${y}`
}

function rangeLabel(from, to) {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  if (fy === ty && fm === tm && fd === 1 && td === lastDay(ty, tm)) return `شهر ${MONTHS[fm - 1]} ${fy}`
  if (fy === ty && fm === tm) return `من ${fd} إلى ${td} ${MONTHS[fm - 1]} ${fy}`
  if (fy === ty) return `من ${fd} ${MONTHS[fm - 1]} إلى ${td} ${MONTHS[tm - 1]} ${ty}`
  return `من ${arabicDate(from)} إلى ${arabicDate(to)}`
}

/**
 * A period preset → { from, to, label, preset }. Pure (today and term start
 * passed in), so it is unit-tested. `to` never runs past today.
 */
export function resolvePeriod({ preset = 'this_month', from, to, termStart, today = todayInHalaqaTimeZone() } = {}) {
  const [y, m] = today.split('-').map(Number)
  let f
  let t = today
  switch (preset) {
    case 'this_week':
      f = getWeekStartSaturday(today)
      break
    case 'last_week':
      f = addDays(getWeekStartSaturday(today), -7)
      t = addDays(f, 6)
      break
    case 'this_month':
      f = ymd(y, m, 1)
      break
    case 'last_month': {
      const py = m === 1 ? y - 1 : y
      const pm = m === 1 ? 12 : m - 1
      f = ymd(py, pm, 1)
      t = ymd(py, pm, lastDay(py, pm))
      break
    }
    case 'last_6_months': {
      const d = new Date(`${today}T00:00:00Z`)
      d.setUTCMonth(d.getUTCMonth() - 6)
      f = addDays(d.toISOString().slice(0, 10), 1)
      break
    }
    case 'this_year':
      f = ymd(y, 1, 1)
      break
    case 'term':
      if (!termStart || !ISO.test(String(termStart).slice(0, 10))) {
        throw Object.assign(new Error('حدّد تاريخ بداية الفصل من «إعدادات الحلقة» أولًا'), { status: 400, code: 'no_term_start' })
      }
      f = String(termStart).slice(0, 10)
      break
    case 'custom':
      if (!ISO.test(String(from || '')) || !ISO.test(String(to || ''))) {
        throw Object.assign(new Error('اختر تاريخ البداية والنهاية'), { status: 400 })
      }
      f = from
      t = to
      break
    default:
      throw Object.assign(new Error('فترة غير معروفة'), { status: 400 })
  }
  if (t > today) t = today
  if (f > t) throw Object.assign(new Error('تاريخ البداية بعد تاريخ النهاية'), { status: 400 })
  if (addDays(f, 366) < t) throw Object.assign(new Error('الفترة أطول من سنة؛ اختر فترة أقصر'), { status: 400 })
  const labels = {
    this_week: `هذا الأسبوع (${rangeLabel(f, t)})`,
    last_week: `الأسبوع الماضي (${rangeLabel(f, t)})`,
  }
  return { preset, from: f, to: t, label: labels[preset] || rangeLabel(f, t) }
}

/**
 * Exam rounds from a student's tests in the period, grouped by halaqa week and
 * taken in order. Pure.
 */
export function examRounds(sessions = []) {
  const byWeek = new Map()
  for (const s of sessions) {
    const key = String(s.week_start_date instanceof Date ? s.week_start_date.toISOString().slice(0, 10) : s.week_start_date)
    if (!byWeek.has(key)) byWeek.set(key, [])
    byWeek.get(key).push(s)
  }
  let first = 0
  let second = 0
  let failed = 0
  const detail = []
  for (const [week, tests] of [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    tests.sort((a, b) => new Date(a.attempt_at) - new Date(b.attempt_at))
    let result
    if (tests[0].passed) { first++; result = 'first' }
    else if (tests.some(t => t.passed)) { second++; result = 'second' }
    else { failed++; result = 'failed' }
    detail.push({ week, result, tests: tests.length })
  }
  return { weeks: byWeek.size, first, second, failed, tests: sessions.length, detail }
}

/** Average score (out of 100) and the kinds of test, for the printed report. Pure. */
export function examDetails(sessions = []) {
  const scored = sessions.filter(s => Number.isFinite(Number(s.score)))
  const avgScore = scored.length ? Math.round(scored.reduce((n, s) => n + Number(s.score), 0) / scored.length) : null
  const modes = {}
  for (const s of sessions) if (s.mode) modes[s.mode] = (modes[s.mode] || 0) + 1
  return { avgScore, modes }
}

/**
 * Athman memorised in all, from a position and the student's direction.
 * from_nas (the default, about 95% of students; sheikh, 2026-12-21: one in
 * النساء has most of the Quran, one in الملك very little): الفاتحة, every ثمن
 * after the current surah, and the surah's own athman up to the current one.
 * from_baqara (Mushaf order, the few others): the ثمن number itself.
 * A surah with no ثمن is the start of that surah: the sheikh's «مبداه», and what
 * his own entries show (he set يوسف, then its first ثمن).
 */
export function athmanFromPosition(student, thumuns) {
  const list = thumuns || []
  const id = Number(student?.memorization_thumun_id)
  const surah = id
    ? list.find(t => Number(t.id) === id)?.surah
    : String(student?.memorization_surah || '').trim()
  if (!surah) return null
  const ids = list.filter(t => t.surah === surah).map(t => Number(t.id))
  if (!ids.length) return null
  const first = Math.min(...ids)
  const last = Math.max(...ids)
  if (first === 1 || student?.memorization_direction === 'from_baqara') return id || first
  const fatiha = 1
  return fatiha + (list.length - last) + ((id || first) - first + 1)
}

/**
 * Athman memorised during the period (sheikh, 2026-12-20): the position at the
 * end of the period minus the position at its start, from the position history.
 * `history` is one student's rows ({ thumun_id, surah, source, recorded_at }).
 * The start is the last position recorded before the period; a student first
 * given a position inside the period counts from that first position. When the
 * period begins before his history does, it counts from the first level known,
 * and `athmanSince` gives that day so the sheet can say so. Null («—») only
 * with no level at all by the end of the period.
 */
export function athmanInPeriod(history = [], { fromTs, toTs }, thumuns, direction = 'from_nas') {
  const at = (r) => new Date(r.recorded_at).getTime()
  const from = new Date(fromTs).getTime()
  const to = new Date(toTs).getTime()
  const rows = [...history].sort((a, b) => at(a) - at(b))
  let start = rows.filter(r => at(r) < from).at(-1)
  if (!start) {
    const first = rows[0]
    if (!first || at(first) >= to) return null
    start = first
  }
  const end = rows.filter(r => at(r) < to).at(-1)
  const pos = (r) => athmanFromPosition({ memorization_thumun_id: r.thumun_id, memorization_surah: r.surah, memorization_direction: direction }, thumuns)
  const a = pos(start)
  const b = pos(end)
  if (a === null || b === null) return null
  return Math.max(0, b - a)
}

/** The report card's week (Monday to Sunday, as the Sunday send has it) around a day. Pure. */
export function cardWeek(day) {
  const from = addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7))
  return { from, to: addDays(from, 6) }
}

/**
 * Athman a student memorised in the week of a test, for the result message
 * (WEB-35). The same week and count as Sunday's report card, so the two agree.
 */
export async function athmanInWeekOf(studentId, when) {
  const { from, to } = cardWeek(dayOf(when))
  const { rows } = await pool.query(
    `select s.memorization_direction as direction, h.thumun_id, h.surah, h.source, h.recorded_at,
            ($2::date::timestamp at time zone $4) as from_ts, (($3::date + 1)::timestamp at time zone $4) as to_ts
     from students s join student_position_history h on h.student_id = s.id
     where s.id = $1 order by h.recorded_at`,
    [studentId, from, to, HALAQA_TIME_ZONE]
  )
  if (!rows.length) return null
  const [{ direction, from_ts: fromTs, to_ts: toTs }] = rows
  return athmanInPeriod(rows, { fromTs, toTs }, loadThumunData().list || [], direction)
}

/** The day counting starts, when a level already existed but was not known at the period's start. */
export function athmanSince(history = [], { fromTs, toTs }) {
  const at = (r) => new Date(r.recorded_at).getTime()
  const first = [...history].sort((a, b) => at(a) - at(b))[0]
  if (!first || first.source !== 'seed') return null
  if (at(first) < new Date(fromTs).getTime() || at(first) >= new Date(toTs).getTime()) return null
  return arabicDate(dayOf(first.recorded_at))
}

export function levelFromPosition(student, thumuns) {
  const id = Number(student?.memorization_thumun_id)
  if (id) {
    const pos = formatMemorizationThumun(id, thumuns)
    if (pos) return pos
  }
  const surah = String(student?.memorization_surah || '').trim()
  return surah ? `سورة ${surah}` : ''
}

const dayOf = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: HALAQA_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts))

/**
 * The sheets for a sheikh's students (all, or `studentIds`) over [from, to].
 * Attendance counts only from the day a student joined (the earlier of his
 * record's creation and his first attendance), so a new student is not shown
 * absent for days before he came.
 */
export async function buildReportCards(userId, { from, to, studentIds = null }) {
  const thumuns = (() => {
    try { return loadThumunData().list || [] } catch { return [] }
  })()
  const today = todayInHalaqaTimeZone()
  const params = [userId]
  let filter = ''
  if (Array.isArray(studentIds) && studentIds.length) {
    params.push(studentIds)
    filter = ` and s.id = any($2::uuid[])`
  }
  const { rows: students } = await pool.query(
    `select s.id, s.number, s.name, s.current_naqza, s.qalam_count, s.memorization_thumun_id, s.memorization_surah, s.memorization_direction,
            s.photo_url, s.updated_at, s.date_of_birth::text as date_of_birth,
            s.created_at, (select min(attendance_date)::text from attendance_records a where a.student_id = s.id) as first_attendance,
            (select min((attempt_at at time zone '${HALAQA_TIME_ZONE}')::date)::text from sessions x where x.student_id = s.id) as first_test
     from students s where s.user_id = $1${filter} order by s.number asc`,
    params
  )
  if (!students.length) return []
  const ids = students.map(s => s.id)

  const [{ rows: sessions }, { rows: records }, calendar, { rows: [tracking] }, { rows: history }, { rows: [bounds] }] = await Promise.all([
    pool.query(
      `select student_id, week_start_date::text as week_start_date, attempt_at, passed, score, mode, thumun_id
       from sessions where student_id = any($1::uuid[])
         and (attempt_at at time zone $4)::date between $2::date and $3::date`,
      [ids, from, to, HALAQA_TIME_ZONE]
    ),
    pool.query(
      `select student_id, attendance_date::text as d from attendance_records
       where student_id = any($1::uuid[]) and attendance_date between $2::date and $3::date`,
      [ids, from, to]
    ),
    getCalendarSettings(userId),
    /* When the sheikh started taking attendance at all: no one is absent before that. */
    pool.query(
      `select min(a.attendance_date)::text as since from attendance_records a
       join students s on s.id = a.student_id where s.user_id = $1`,
      [userId]
    ),
    pool.query(
      `select student_id, thumun_id, surah, source, recorded_at from student_position_history
       where student_id = any($1::uuid[]) order by recorded_at`,
      [ids]
    ),
    /* The period's edges as instants in Tripoli: from 00:00 of the first day to 00:00 after the last. */
    pool.query(
      `select ($1::date::timestamp at time zone $3) as from_ts, (($2::date + 1)::timestamp at time zone $3) as to_ts`,
      [from, to, HALAQA_TIME_ZONE]
    ),
  ])
  const historyBy = new Map()
  for (const h of history) (historyBy.get(h.student_id) || historyBy.set(h.student_id, []).get(h.student_id)).push(h)

  const days = enumerateDates(from, to).map(date => ({ date, closed: getCalendarStatus(date, calendar).closed }))
  /* A week or a month gets day-by-day attendance and every exam attempt on the sheet. */
  const short = days.length <= 31
  const sessionsBy = new Map()
  for (const s of sessions) (sessionsBy.get(s.student_id) || sessionsBy.set(s.student_id, []).get(s.student_id)).push(s)
  const presentBy = new Map()
  for (const r of records) (presentBy.get(r.student_id) || presentBy.set(r.student_id, new Set()).get(r.student_id)).add(r.d)

  return students.map(st => {
    /* Joined: the earliest of his record, his first attendance and his first test (records may be imported later). */
    const joined = [dayOf(st.created_at), st.first_attendance, st.first_test].filter(Boolean).sort()[0] || from
    const counting = [joined, tracking?.since || today].sort()[1]
    const present = presentBy.get(st.id) || new Set()
    let studyDays = 0
    let absent = 0
    const months = new Map()
    for (const d of days) {
      if (d.closed || d.date < counting || d.date > today) continue
      studyDays++
      const m = d.date.slice(0, 7)
      if (!months.has(m)) months.set(m, { month: m, present: 0, absent: 0 })
      if (present.has(d.date)) months.get(m).present++
      else { absent++; months.get(m).absent++ }
    }
    const tests = sessionsBy.get(st.id) || []
    const detail = short
      ? {
          days: days.map(d => ({
            date: d.date,
            status: d.closed ? 'closed' : d.date < counting || d.date > today ? 'none' : present.has(d.date) ? 'present' : 'absent',
          })),
          attempts: attemptsOf(tests, thumuns),
        }
      : {}
    return {
      student: {
        id: st.id, number: st.number, name: st.name,
        dateOfBirth: st.date_of_birth || null,
        photoUrl: st.photo_url || null,
        updatedAt: st.updated_at,
        joined,
      },
      totalAthman: thumuns.length || 480,
      athman: athmanInPeriod(historyBy.get(st.id) || [], { fromTs: bounds.from_ts, toTs: bounds.to_ts }, thumuns, st.memorization_direction),
      athmanSince: athmanSince(historyBy.get(st.id) || [], { fromTs: bounds.from_ts, toTs: bounds.to_ts }),
      athmanTotal: athmanFromPosition(st, thumuns),
      level: levelFromPosition(st, thumuns),
      naqza: st.current_naqza ?? null,
      qalam: formatQalamOrdinal(st.qalam_count),
      exams: { ...examRounds(tests), ...examDetails(tests) },
      attendance: { present: present.size, absent, studyDays, byMonth: [...months.values()], days: detail.days },
      attempts: detail.attempts,
    }
  })
}

/**
 * Each exam attempt of a short period, in order: its day, kind, ثمن, score,
 * and its round within its week (the first attempt of a week is الدور الأول).
 */
export function attemptsOf(tests = [], thumuns = []) {
  const seen = new Map()
  return [...tests]
    .sort((a, b) => new Date(a.attempt_at) - new Date(b.attempt_at))
    .map(t => {
      const week = String(t.week_start_date)
      const n = (seen.get(week) || 0) + 1
      seen.set(week, n)
      const th = (thumuns || []).find(x => Number(x.id) === Number(t.thumun_id))
      return {
        date: dayOf(t.attempt_at),
        mode: t.mode,
        thumun: th ? `${th.name} (سورة ${th.surah})` : null,
        score: t.score,
        passed: Boolean(t.passed),
        round: n,
      }
    })
}

const num = (n) => (n === null || n === undefined || n === '' ? '—' : String(n))

/**
 * The WhatsApp text. `overrides` are the sheikh's edits ({ athman, level, note }).
 * Plain text: WhatsApp shows *bold* as bold.
 */
/* Owner/sheikh (2026-12-20): «مختصرة على ما طلبته وبدون مقدمات طويلة». */
const shortPeriod = (label) => (/\(([^)]+)\)$/.exec(String(label)) || [])[1] || String(label).replace(/^شهر /, '')
const shortLevel = (level) => String(level || '—').replace(/\s*\([^)]*\)\s*$/, '').replace(' — ', '، ')

export function buildReportCardMessage(card, period, { sheikh_name, masjid_name } = {}, overrides = {}) {
  const typed = overrides.athman !== undefined && overrides.athman !== null && overrides.athman !== ''
  const athman = typed ? overrides.athman : card.athman
  const since = !typed && card.athmanSince ? ` (منذ ${card.athmanSince})` : ''
  const level = String(overrides.level ?? '').trim() || card.level || '—'
  const note = String(overrides.note ?? '').trim()
  const grade = GRADES.includes(overrides.grade) ? overrides.grade : ''
  const lines = [
    `*صحيفة تقييم: ${card.student.name}*`,
    `الفترة الزمنية: ${shortPeriod(period.label)}`,
    `عدد الأثمان المحفوظة: ${num(athman)}${since}`,
    `مستوى الحفظ الحالي: ${shortLevel(level)}`,
    `عدد الامتحانات الأسبوعية: ${card.exams.weeks}`,
    `ناجح دور أول: ${card.exams.first}`,
    `ناجح دور ثانٍ: ${card.exams.second}`,
    `راسب: ${card.exams.failed}`,
    `عدد أيام الحضور: ${card.attendance.present}`,
    `عدد أيام الغياب: ${card.attendance.absent}`,
  ]
  if (grade) lines.push(`التقدير: ${grade}`)
  if (note) lines.push(`ملاحظة: ${note}`)
  if (sheikh_name) lines.push('', `الشيخ ${sheikh_name}`)
  return lines.join('\n')
}
