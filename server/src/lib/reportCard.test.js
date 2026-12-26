import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSessionResultMessage } from './sessionMessage.js'
import { cardWeek, resolvePeriod, examRounds, examDetails, athmanFromPosition, athmanInPeriod, athmanSince, levelFromPosition, buildReportCardMessage, arabicDate } from './reportCard.js'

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

/* The real Mushaf data, so the surah boundaries are the ones the app uses. */
const MUSHAF = JSON.parse(readFileSync(new URL('../data/quran-thumun-data.json', import.meta.url), 'utf8')).thumuns

test('athman from the position: surahs from the end of the Mushaf back, forward inside a surah', () => {
  const at = (id) => athmanFromPosition({ memorization_thumun_id: id }, MUSHAF)
  const surah = (name) => athmanFromPosition({ memorization_surah: name }, MUSHAF)
  assert.equal(at(65), 402)   /* النساء: most of the Quran */
  assert.equal(at(449), 32)   /* الملك: a little */
  assert.equal(at(69) - at(65), 4)
  assert.equal(at(61) - at(101), 1)   /* المائدة finished → النساء begun */
  assert.equal(at(39), 480)   /* البقرة finished: all of it */
  assert.equal(at(1), 1)
  assert.equal(at(480), 2)
  assert.equal(surah('الملك'), at(449))   /* no ثمن = the start of the surah */
  assert.equal(athmanFromPosition({}, MUSHAF), null)
  assert.equal(levelFromPosition({ memorization_surah: 'الملك' }, MUSHAF), 'سورة الملك')
  /* Every step along the way adds exactly one, 1 to 480. */
  assert.deepEqual(MUSHAF.map(t => at(Number(t.id))).sort((x, y) => x - y), MUSHAF.map((_, i) => i + 1))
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

test('athman memorised in the period = position at the end minus at the start', () => {
  const thumuns = MUSHAF
  const week = { fromTs: '2026-12-20T22:00:00Z', toTs: '2026-12-27T22:00:00Z' }
  const seed = { thumun_id: 65, source: 'seed', recorded_at: '2026-12-20T21:59:59Z' }
  /* No change in the week: 0. */
  assert.equal(athmanInPeriod([seed], week, thumuns), 0)
  /* 65 → 69 during the week: 4. A later change (after the week) is not counted. */
  assert.equal(athmanInPeriod([seed,
    { thumun_id: 67, source: 'change', recorded_at: '2026-12-23T10:00:00Z' },
    { thumun_id: 69, source: 'change', recorded_at: '2026-12-26T17:00:00Z' },
    { thumun_id: 75, source: 'change', recorded_at: '2026-12-29T17:00:00Z' }], week, thumuns), 4)
  /* Finishing المائدة (100 → 101) and reaching the 2nd ثمن of النساء: 3, though the ثمن number falls. */
  assert.equal(athmanInPeriod([{ ...seed, thumun_id: 100 },
    { thumun_id: 62, source: 'change', recorded_at: '2026-12-26T17:00:00Z' }], week, thumuns), 3)
  /* A period that starts before history was kept counts from the first known level, and says so. */
  assert.equal(athmanInPeriod([seed], { fromTs: '2026-11-30T22:00:00Z', toTs: '2026-12-27T22:00:00Z' }, thumuns), 0)
  assert.equal(athmanSince([seed], { fromTs: '2026-11-30T22:00:00Z', toTs: '2026-12-27T22:00:00Z' }), '20 ديسمبر 2026')
  assert.equal(athmanSince([seed], week), null)
  /* A new student first given a position inside the period counts from it. */
  assert.equal(athmanInPeriod([
    { thumun_id: 10, source: 'change', recorded_at: '2026-12-22T10:00:00Z' },
    { thumun_id: 12, source: 'change', recorded_at: '2026-12-26T10:00:00Z' }], week, thumuns), 2)
  /* A correction backwards is not negative. */
  assert.equal(athmanInPeriod([seed, { thumun_id: 62, source: 'change', recorded_at: '2026-12-23T10:00:00Z' }], week, thumuns), 0)
  /* No history at all. */
  assert.equal(athmanInPeriod([], week, thumuns), null)
})

test('a student who memorises in Mushaf order counts from البقرة', () => {
  const direction = 'from_baqara'
  const at = (o) => athmanFromPosition({ ...o, memorization_direction: direction }, MUSHAF)
  assert.equal(at({ memorization_thumun_id: 65 }), 65)
  assert.equal(at({ memorization_thumun_id: 480 }), 480)
  assert.equal(at({ memorization_surah: 'البقرة' }), 2)
  const week = { fromTs: '2026-12-20T22:00:00Z', toTs: '2026-12-27T22:00:00Z' }
  /* From the last ثمن of البقرة (39) to the 2nd of ءال عمران (41): 2 in this direction. */
  const rows = [
    { thumun_id: 39, source: 'seed', recorded_at: '2026-12-20T21:59:59Z' },
    { thumun_id: 41, source: 'change', recorded_at: '2026-12-26T17:00:00Z' }]
  assert.equal(athmanInPeriod(rows, week, MUSHAF, direction), 2)
  assert.equal(athmanInPeriod(rows, week, MUSHAF), 0)
})

test("the sheikh's example: from the start of عم to the start of القيامة is 4", () => {
  const week = { fromTs: '2026-12-20T22:00:00Z', toTs: '2026-12-27T22:00:00Z' }
  assert.equal(athmanInPeriod([
    { surah: 'النبأ', source: 'seed', recorded_at: '2026-12-19T17:00:00Z' },
    { surah: 'القيامة', source: 'change', recorded_at: '2026-12-26T17:00:00Z' }], week, MUSHAF), 4)
})

test('every ثمن has its surah number, in Mushaf order', () => {
  assert.ok(MUSHAF.every((t, i) => t.surahNumber >= (MUSHAF[i - 1]?.surahNumber || 1)))
  assert.equal(MUSHAF.find(t => t.surah === 'سبأ').surahNumber, 34)
})

test('the week of a test is the week of its Sunday report card', () => {
  const week = { from: '2026-12-21', to: '2026-12-27' }
  for (const day of ['2026-12-21', '2026-12-26', '2026-12-27']) assert.deepEqual(cardWeek(day), week)
  assert.equal(cardWeek('2026-12-28').from, '2026-12-28')
})

test('result message: says the athman of the week, and nothing at 0 or unknown', () => {
  const message = (athman) => buildSessionResultMessage({
    studentName: 'أحمد', student: { memorization_surah: 'القيامة' }, athman,
    session: { passed: true, score: 90, mode: 'naqza', thumun_id: 465, attempt_at: '2026-12-26T17:00:00Z' },
  })
  assert.match(message(4), /مستوى الحفظ الحالي: سورة القيامة\nعدد الأثمان المحفوظة خلال الأسبوع: 4\n/)
  for (const none of [0, null, undefined]) assert.doesNotMatch(message(none), /عدد الأثمان/)
})
