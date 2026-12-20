import './ReportSheet.css'
/*
 * صحيفة تقييم الطالب, printed on A4 (WEB-29). A formal progress record for a
 * period (often the year), not a certificate: who the student is, how far he
 * has memorised, his weekly exams week by week, his attendance month by month,
 * the sheikh's grade and note, and three signatures.
 */

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
const GRADES = ['ممتاز', 'جيد جدًا', 'جيد', 'مقبول', 'يحتاج متابعة']
const MODE_LABELS = { naqza: 'نقزة', juz: 'جزء', five_hizb: 'خمسة أحزاب', quarter: 'ربع القرآن', half: 'نصف القرآن', full: 'القرآن كاملًا' }
const RESULT = {
  first: { mark: '✓', label: 'ناجح دور أول' },
  second: { mark: '②', label: 'ناجح دور ثانٍ' },
  failed: { mark: '✗', label: 'راسب' },
}

const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0)
const dm = (iso) => { const [, m, d] = String(iso).split('-'); return `${Number(d)}/${Number(m)}` }
const longDate = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}` }

function ageOf(dob, today) {
  if (!dob) return null
  const [y, m, d] = dob.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  let age = ty - y
  if (tm < m || (tm === m && td < d)) age--
  return age > 0 && age < 100 ? age : null
}

function ageLabel(n) {
  if (n === 1) return 'سنة واحدة'
  if (n === 2) return 'سنتان'
  return n <= 10 ? `${n} سنوات` : `${n} سنة`
}

/* «حزب واحد / حزبان / 5 أحزاب / 12 حزبًا» and the same for جزء. */
function counted(n, one, two, few, many) {
  if (n === 0) return `0 ${many}`
  if (n === 1) return one
  if (n === 2) return two
  return n <= 10 ? `${n} ${few}` : `${n} ${many}`
}

const addDaysIso = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/* The halaqa week starts on Saturday. */
const saturdayOf = (iso) => addDaysIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 1) % 7))

/**
 * Every halaqa week of the period (from the later of its start and the day the
 * student joined), grouped by month, each with its result or 'none' (no exam:
 * a holiday or an absence); and the passing streaks over the weeks he was
 * tested. Pure.
 */
export function weekCalendar(detail = [], { from, to, joined }) {
  const result = new Map(detail.map(w => [w.week, w.result]))
  const begin = saturdayOf([from, joined].filter(Boolean).sort().pop())
  const weeks = []
  for (let w = begin; w <= to; w = addDaysIso(w, 7)) weeks.push(w)
  for (const w of detail.map(d => d.week)) if (!weeks.includes(w)) weeks.push(w)
  weeks.sort()
  const months = []
  for (const w of weeks) {
    /* A week that began before the period (e.g. Sat 27 Dec for a year from 1 Jan) belongs to its first month. */
    const key = (w < from ? from : w).slice(0, 7)
    if (!months.length || months[months.length - 1].key !== key) months.push({ key, weeks: [] })
    months[months.length - 1].weeks.push({ week: w, result: result.get(w) || 'none' })
  }
  let longest = 0
  let run = 0
  for (const w of weeks) {
    const r = result.get(w)
    if (!r) continue
    run = r === 'failed' ? 0 : run + 1
    longest = Math.max(longest, run)
  }
  return { months, longest, current: run }
}

function Ring({ value, label }) {
  const r = 30
  const c = 2 * Math.PI * r
  return (
    <svg className="rs__ring" viewBox="0 0 80 80" role="img" aria-label={label}>
      <circle cx="40" cy="40" r={r} className="rs__ring-track" />
      <circle cx="40" cy="40" r={r} className="rs__ring-fill" strokeDasharray={`${(c * value) / 100} ${c}`} transform="rotate(-90 40 40)" />
      <text x="40" y="45" textAnchor="middle">{value}%</text>
    </svg>
  )
}

export default function ReportSheet({ card, period, edits = {}, sheikhName, masjidName, signature, photoSrc, today, issuedOn }) {
  const athmanRaw = edits.athman !== undefined && edits.athman !== '' ? Number(edits.athman) : card.athman
  const athman = Number.isFinite(athmanRaw) ? athmanRaw : null
  const total = card.totalAthman || 480
  const level = String(edits.level ?? '').trim() || card.level || '—'
  const note = String(edits.note ?? '').trim()
  const grade = GRADES.includes(edits.grade) ? edits.grade : ''
  const ex = card.exams
  const att = card.attendance
  const attRate = pct(att.present, att.present + att.absent)
  const passRate = pct(ex.first + ex.second, ex.weeks)
  const age = ageOf(card.student.dateOfBirth, today)
  const modes = Object.entries(ex.modes || {}).sort((a, b) => b[1] - a[1])
  const months = att.byMonth || []
  const initials = card.student.name.split(/\s+/).slice(0, 2).map(w => w[0]).join(' ')
  const cal = weekCalendar(ex.detail || [], { from: period.from, to: period.to, joined: card.student.joined })

  return (
    <article className="rs">
      <div className="rs__frame">
        <header className="rs__head">
          <p className="rs__basmala">بسم الله الرحمن الرحيم</p>
          <h1 className="rs__title">صحيفة تقييم الطالب</h1>
          <p className="rs__subtitle">تقرير متابعة الحفظ والامتحانات والحضور</p>
          <div className="rs__ornament" aria-hidden="true"><span /><i /><span /></div>
          <dl className="rs__info">
            <div><dt>الحلقة</dt><dd>{masjidName || 'حلقة تحفيظ القرآن الكريم'}</dd></div>
            <div><dt>الفترة الزمنية</dt><dd>{period.label}</dd></div>
            <div><dt>تاريخ الإصدار</dt><dd>{longDate(issuedOn || today)}</dd></div>
          </dl>
        </header>

        <section className="rs__student">
          <div className="rs__photo">
            {photoSrc ? <img src={photoSrc} alt="" /> : <span>{initials}</span>}
          </div>
          <div className="rs__who">
            <h2>{card.student.name}</h2>
            <ul>
              <li><span>رقم الطالب</span>{card.student.number}</li>
              {age !== null && <li><span>العمر</span>{ageLabel(age)}</li>}
              {card.qalam && <li><span>القلم</span>{card.qalam}</li>}
              {card.naqza && <li><span>النقزة الحالية</span>{card.naqza} من 20</li>}
              {card.student.joined && <li><span>في الحلقة منذ</span>{longDate(card.student.joined)}</li>}
            </ul>
          </div>
        </section>

        <div className="rs__grid">
          <section className="rs__box rs__mem">
            <h3>الحفظ</h3>
            <div className="rs__big">
              <b>{athman ?? '—'}</b>
              <span>{athman === null ? 'لم يُحدَّد' : `ثمنًا محفوظًا من ${total}`}</span>
            </div>
            {athman !== null && (
              <>
                <div className="rs__bar"><span style={{ width: `${Math.min(100, pct(athman, total))}%` }} /></div>
                <p className="rs__sub">
                  {pct(athman, total)}% من القرآن الكريم · نحو {counted(Math.floor(athman / 8), 'حزب واحد', 'حزبين', 'أحزاب', 'حزبًا')}
                  {athman >= 16 ? ` · ${counted(Math.floor(athman / 16), 'جزء واحد', 'جزأين', 'أجزاء', 'جزءًا')}` : ''}
                </p>
              </>
            )}
            <p className="rs__line"><span>مستوى الحفظ الحالي</span><b>{level}</b></p>
          </section>

          <section className="rs__box rs__att">
            <h3>الحضور</h3>
            <div className="rs__att-row">
              <Ring value={attRate} label={`نسبة الحضور ${attRate}%`} />
              <dl>
                <dt>أيام الحضور</dt><dd className="ok">{att.present}</dd>
                <dt>أيام الغياب</dt><dd className="bad">{att.absent}</dd>
                <dt>أيام الدراسة</dt><dd>{att.studyDays}</dd>
              </dl>
            </div>
            {months.length > 1 && (
              <ol className="rs__months" aria-label="الحضور شهرًا بشهر">
                {months.slice(-12).map(m => {
                  const r = pct(m.present, m.present + m.absent)
                  return (
                    <li key={m.month}>
                      <span className="rs__mbar"><i style={{ height: `${r}%` }} /></span>
                      <b>{r}%</b>
                      <span>{MONTHS[Number(m.month.slice(5, 7)) - 1]}</span>
                    </li>
                  )
                })}
              </ol>
            )}
          </section>

          <section className="rs__box rs__exam">
            <h3>الامتحانات الأسبوعية</h3>
            <div className="rs__tiles">
              <div><b>{ex.weeks}</b><span>عدد الامتحانات الأسبوعية</span></div>
              <div className="ok"><b>{ex.first}</b><span>ناجح دور أول{ex.weeks ? ` · ${pct(ex.first, ex.weeks)}%` : ''}</span></div>
              <div className="mid"><b>{ex.second}</b><span>ناجح دور ثانٍ{ex.weeks ? ` · ${pct(ex.second, ex.weeks)}%` : ''}</span></div>
              <div className="bad"><b>{ex.failed}</b><span>راسب{ex.weeks ? ` · ${pct(ex.failed, ex.weeks)}%` : ''}</span></div>
            </div>
            <p className="rs__sub">
              نسبة النجاح {passRate}%
              {ex.avgScore !== null && ex.avgScore !== undefined ? ` · متوسط الدرجات ${ex.avgScore} من 100` : ''}
              {ex.tests ? ` · ${ex.tests} محاولة اختبار` : ''}
              {modes.length ? ` · ${modes.map(([m, n]) => `${MODE_LABELS[m] || m} ${n}`).join('، ')}` : ''}
            </p>
          </section>

          {cal.months.length > 0 && (
            <section className="rs__box rs__weeks">
              <div className="rs__weeks-head">
                <h3>سجل الأسابيع</h3>
                {ex.weeks > 0 && (
                  <p className="rs__streaks">
                    <span>أطول سلسلة نجاح متتالية <b>{counted(cal.longest, 'أسبوع واحد', 'أسبوعان', 'أسابيع', 'أسبوعًا')}</b></span>
                    <span>السلسلة الحالية <b>{counted(cal.current, 'أسبوع واحد', 'أسبوعان', 'أسابيع', 'أسبوعًا')}</b></span>
                  </p>
                )}
              </div>
              <div className="rs__cal" style={{ gridTemplateColumns: `repeat(${cal.months.length}, 1fr)` }}>
                {cal.months.map(m => (
                  <div key={m.key} className="rs__cal-col">
                    <span className="rs__cal-m">{MONTHS[Number(m.key.slice(5, 7)) - 1]}</span>
                    {m.weeks.map(w => (
                      <i key={w.week} className={`rs__cal-w ${w.result}`} title={`${dm(w.week)} · ${w.result === 'none' ? 'لا امتحان' : RESULT[w.result].label}`}>
                        {w.result === 'none' ? '' : RESULT[w.result].mark}
                      </i>
                    ))}
                  </div>
                ))}
              </div>
              <p className="rs__legend">
                <span><i className="rs__cal-w first">✓</i> ناجح دور أول</span>
                <span><i className="rs__cal-w second">②</i> ناجح دور ثانٍ</span>
                <span><i className="rs__cal-w failed">✗</i> راسب</span>
                <span><i className="rs__cal-w none" /> لا امتحان (عطلة أو غياب)</span>
              </p>
            </section>
          )}
        </div>

        <div className="rs__close">
          <section className="rs__notes">
            <h3>ملاحظات الشيخ</h3>
            {note ? <p>{note}</p> : <div className="rs__ruled"><span /><span /></div>}
          </section>
          <section className="rs__grade">
            <h3>التقدير العام</h3>
            <ul>
              {GRADES.map(g => (
                <li key={g} className={g === grade ? 'on' : ''}><i>{g === grade ? '☑' : '☐'}</i>{g}</li>
              ))}
            </ul>
          </section>
        </div>

        <footer className="rs__sign">
          <div>
            <span className="rs__sign-label">الشيخ</span>
            <b>{sheikhName || ''}</b>
            <div className="rs__sign-ink">{signature ? <img src={signature} alt="" /> : null}</div>
            <span className="rs__sign-line">التوقيع</span>
          </div>
          <div>
            <span className="rs__sign-label">ولي الأمر</span>
            <b>&nbsp;</b>
            <div className="rs__sign-ink" />
            <span className="rs__sign-line">الاطلاع والتوقيع</span>
          </div>
        </footer>
        <p className="rs__foot">صدرت هذه الصحيفة من تطبيق «حلقة» لمتابعة تحفيظ القرآن الكريم</p>
      </div>
    </article>
  )
}
