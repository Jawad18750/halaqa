/*
 * The report card's WhatsApp text, as the sheikh will see it before sending.
 * A mirror of server/src/lib/reportCard.js buildReportCardMessage: the server
 * rebuilds the figures and the text itself when sending.
 */
const num = (n) => (n === null || n === undefined || n === '' ? '—' : String(n))

/* Owner/sheikh (2026-12-20): «مختصرة على ما طلبته وبدون مقدمات طويلة». */
const shortPeriod = (label) => (/\(([^)]+)\)$/.exec(String(label)) || [])[1] || String(label).replace(/^شهر /, '')
const shortLevel = (level) => String(level || '—').replace(/\s*\([^)]*\)\s*$/, '').replace(' — ', '، ')

export function reportCardText(card, period, { sheikhName, masjidName } = {}, edits = {}) {
  const typed = edits.athman !== undefined && edits.athman !== null && edits.athman !== ''
  const athman = typed ? edits.athman : card.athman
  const since = !typed && card.athmanSince ? ` (منذ ${card.athmanSince})` : ''
  const level = String(edits.level ?? '').trim() || card.level || '—'
  const note = String(edits.note ?? '').trim()
  const grade = GRADES.includes(edits.grade) ? edits.grade : ''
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
  if (sheikhName) lines.push('', `الشيخ ${sheikhName}`)
  return lines.join('\n')
}

export const GRADES = ['ممتاز', 'جيد جدًا', 'جيد', 'مقبول', 'يحتاج متابعة']

export const PERIODS = [
  { id: 'this_week', label: 'هذا الأسبوع' },
  { id: 'last_week', label: 'الأسبوع الماضي' },
  { id: 'this_month', label: 'هذا الشهر' },
  { id: 'last_month', label: 'الشهر الماضي' },
  { id: 'last_6_months', label: 'آخر 6 أشهر' },
  { id: 'this_year', label: 'هذا العام' },
  { id: 'term', label: 'منذ بداية الفصل' },
  { id: 'custom', label: 'فترة أخرى' },
]

/** «ناجح 3 من 4» style counts for the row summary. */
export function attendanceRate(att) {
  const total = (att?.present || 0) + (att?.absent || 0)
  return total ? Math.round((att.present / total) * 100) : null
}
