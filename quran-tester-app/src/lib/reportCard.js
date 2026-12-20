/*
 * The report card's WhatsApp text, as the sheikh will see it before sending.
 * A mirror of server/src/lib/reportCard.js buildReportCardMessage: the server
 * rebuilds the figures and the text itself when sending.
 */
const num = (n) => (n === null || n === undefined || n === '' ? '—' : String(n))

export function reportCardText(card, period, { sheikhName, masjidName } = {}, edits = {}) {
  const athman = edits.athman !== undefined && edits.athman !== null && edits.athman !== '' ? edits.athman : card.athman
  const level = String(edits.level ?? '').trim() || card.level || '—'
  const note = String(edits.note ?? '').trim()
  const grade = GRADES.includes(edits.grade) ? edits.grade : ''
  const lines = [
    `📋 *صحيفة تقييم الطالب: ${card.student.name}*`,
    `🗓️ الفترة: ${period.label}`,
    '',
    '📖 *الحفظ*',
    `• عدد الأثمان المحفوظة: ${num(athman)}`,
    `• مستوى الحفظ الحالي: ${level}`,
    '',
    `📝 *الامتحانات الأسبوعية: ${card.exams.weeks}*`,
    `• ناجح دور أول: ${card.exams.first}`,
    `• ناجح دور ثانٍ: ${card.exams.second}`,
    `• راسب: ${card.exams.failed}`,
    '',
    '🕌 *الحضور*',
    `• أيام الحضور: ${card.attendance.present}`,
    `• أيام الغياب: ${card.attendance.absent}`,
  ]
  if (grade) lines.push('', `🏅 *التقدير العام: ${grade}*`)
  if (note) lines.push('', `✍️ ملاحظة الشيخ: ${note}`)
  const footer = []
  if (masjidName) footer.push(`🕌 ${masjidName}`)
  if (sheikhName) footer.push(`بإشراف الشيخ ${sheikhName}`)
  if (footer.length) lines.push('', ...footer)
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
