import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePeriod, examRounds, examDetails, athmanFromPosition, levelFromPosition, buildReportCardMessage, arabicDate } from './reportCard.js'

const today = '2026-12-20' // a Sunday

test('periods: weeks start on Saturday; last week is the full previous week', () => {
  assert.deepEqual(resolvePeriod({ preset: 'this_week', today }).from, '2026-12-19')
  const lw = resolvePeriod({ preset: 'last_week', today })
  assert.equal(lw.from, '2026-12-12')
  assert.equal(lw.to, '2026-12-18')
})

test('periods: months, six months, year, never past today', () => {
  const tm = resolvePeriod({ preset: 'this_month', today })
  assert.equal(tm.from, '2026-12-01')
  assert.equal(tm.to, today)
  const lm = resolvePeriod({ preset: 'last_month', today })
  assert.deepEqual([lm.from, lm.to, lm.label], ['2026-11-01', '2026-11-30', 'شهر نوفمبر 2026'])
  assert.equal(resolvePeriod({ preset: 'last_month', today: '2026-01-05' }).from, '2025-12-01')
  assert.equal(resolvePeriod({ preset: 'last_6_months', today }).from, '2026-06-21')
  assert.equal(resolvePeriod({ preset: 'this_year', today }).from, '2026-01-01')
  assert.equal(resolvePeriod({ preset: 'custom', from: '2026-12-01', to: '2027-02-01', today }).to, today)
})

test('periods: term needs a start date; custom needs both; refuses over a year', () => {
  assert.throws(() => resolvePeriod({ preset: 'term', today }), /بداية الفصل/)
  assert.equal(resolvePeriod({ preset: 'term', termStart: '2026-09-15', today }).from, '2026-09-15')
  assert.throws(() => resolvePeriod({ preset: 'custom', from: '2026-12-01', today }), /البداية والنهاية/)
  assert.throws(() => resolvePeriod({ preset: 'custom', from: '2024-01-01', to: '2026-01-01', today }), /أطول من سنة/)
  assert.throws(() => resolvePeriod({ preset: 'custom', from: '2026-12-10', to: '2026-12-01', today }), /بعد تاريخ النهاية/)
})

test('rounds: per week, by order of tests', () => {
  const s = (week, at, passed) => ({ week_start_date: week, attempt_at: at, passed })
  const r = examRounds([
    s('2026-11-28', '2026-11-29T10:00:00Z', true),                                            // دور أول
    s('2026-12-05', '2026-12-06T10:00:00Z', false), s('2026-12-05', '2026-12-08T10:00:00Z', true), // دور ثان
    s('2026-12-12', '2026-12-14T10:00:00Z', true), s('2026-12-12', '2026-12-13T10:00:00Z', false), // out of order: still دور ثان
    s('2026-12-19', '2026-12-20T10:00:00Z', false), s('2026-12-19', '2026-12-20T11:00:00Z', false), // راسب
  ])
  const { detail, ...counts } = r
  assert.deepEqual(counts, { weeks: 4, first: 1, second: 2, failed: 1, tests: 7 })
  assert.deepEqual(detail.map(d => d.result), ['first', 'second', 'second', 'failed'])
  assert.deepEqual(detail.map(d => d.week), ['2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19'])
  assert.deepEqual(examRounds([]), { weeks: 0, first: 0, second: 0, failed: 0, tests: 0, detail: [] })
})

test('athman from the position, counted from the end of the Mushaf', () => {
  const thumuns = Array.from({ length: 480 }, (_, i) => ({ id: i + 1, surah: i + 1 >= 470 ? 'جزء' : 'أخرى', name: `ث${i + 1}` }))
  thumuns[477].surah = 'الملك'; thumuns[478].surah = 'الملك'
  assert.equal(athmanFromPosition({ memorization_thumun_id: 480 }, thumuns), 1)
  assert.equal(athmanFromPosition({ memorization_thumun_id: 241 }, thumuns), 240)
  assert.equal(athmanFromPosition({ memorization_surah: 'الملك' }, thumuns), 2)
  assert.equal(athmanFromPosition({}, thumuns), null)
  assert.equal(levelFromPosition({ memorization_surah: 'الملك' }, thumuns), 'سورة الملك')
})

test('message: the sheikh\'s edits win; empty figures show a dash', () => {
  const card = {
    student: { name: 'أحمد' }, athman: null, level: '',
    exams: { weeks: 3, first: 2, second: 1, failed: 0 }, attendance: { present: 12, absent: 2 },
  }
  const period = { label: 'شهر ديسمبر 2026' }
  const plain = buildReportCardMessage(card, period, { sheikh_name: 'عبد الرحمن', masjid_name: 'مسجد النور' })
  assert.match(plain, /عدد الأثمان المحفوظة: —/)
  assert.match(plain, /ناجح دور ثانٍ: 1/)
  assert.match(plain, /أيام الغياب: 2/)
  assert.match(plain, /\nالشيخ عبد الرحمن$/)
  assert.doesNotMatch(plain, /مسجد النور/)
  assert.ok(plain.split('\n').length <= 13)
  const edited = buildReportCardMessage(card, period, {}, { athman: 96, level: 'سورة الأعراف', note: 'ممتاز' })
  assert.match(edited, /عدد الأثمان المحفوظة: 96/)
  assert.match(edited, /مستوى الحفظ الحالي: سورة الأعراف/)
  assert.match(buildReportCardMessage({ ...card, level: 'سورة الجاثية — ثمن 400 (أفرايت من اتخذ إلهه)' }, { label: 'الأسبوع الماضي (من 12 إلى 18 ديسمبر 2026)' }), /الفترة الزمنية: من 12 إلى 18 ديسمبر 2026\n.*\nمستوى الحفظ الحالي: سورة الجاثية، ثمن 400$/m)
  assert.match(edited, /ملاحظة: ممتاز/)
  assert.doesNotMatch(edited, /التقدير/)
  assert.match(buildReportCardMessage(card, period, {}, { grade: 'جيد جدًا' }), /التقدير: جيد جدًا/)
  assert.doesNotMatch(buildReportCardMessage(card, period, {}, { grade: 'أي شيء' }), /التقدير/)
  assert.equal(arabicDate('2026-12-20'), '20 ديسمبر 2026')
})

test('exam details: average score and kinds of test', () => {
  const d = examDetails([{ score: 90, mode: 'naqza' }, { score: 70, mode: 'naqza' }, { score: 81, mode: 'juz' }])
  assert.deepEqual(d, { avgScore: 80, modes: { naqza: 2, juz: 1 } })
  assert.deepEqual(examDetails([]), { avgScore: null, modes: {} })
})
