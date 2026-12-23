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
const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
const dayName = (iso) => DAY_NAMES[new Date(`${iso}T12:00:00Z`).getUTCDay()]
const WEEK_NAMES = ['الأسبوع الأول', 'الأسبوع الثاني', 'الأسبوع الثالث', 'الأسبوع الرابع', 'الأسبوع الخامس']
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
  const since = athmanRaw === card.athman && card.athmanSince ? card.athmanSince : ''
  const total = card.totalAthman || 480
  const reached = Number.isFinite(Number(card.athmanTotal)) && card.athmanTotal !== null ? Number(card.athmanTotal) : null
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
  const short = Array.isArray(att.days)
  /* A week shows every study day; a month only the attempts (its attendance numbers are above). */
  const week = short && att.days.length <= 7
  const studyDays = short ? att.days.filter(d => d.status === 'present' || d.status === 'absent') : []
  const closedDays = short ? att.days.filter(d => d.status === 'closed').length : 0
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
            <div><dt>الفترة الزمنية</dt><dd>{(/\(([^)]+)\)$/.exec(period.label) || [])[1] || period.label}</dd></div>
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
              <span>{athman === null ? 'لم يُحدَّد' : since ? `ثمنًا حفظها منذ ${since}` : 'ثمنًا حفظها في هذه الفترة'}</span>
            </div>
            {reached !== null && (
              <>
                <div className="rs__bar"><span style={{ width: `${Math.min(100, pct(reached, total))}%` }} /></div>
                <p className="rs__sub">
                  مجموع ما بلغه: {reached} ثمنًا من {total} · {pct(reached, total)}% من القرآن الكريم
                  {reached >= 16 ? ` · نحو ${counted(Math.floor(reached / 16), 'جزء واحد', 'جزأين', 'أجزاء', 'جزءًا')}` : ''}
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

          {week && (
            <section className="rs__box rs__weeks">
              <h3>الحضور يومًا بيوم</h3>
              <ol className="rs__days" style={{ gridTemplateColumns: `repeat(${Math.min(11, Math.max(5, studyDays.length))}, 1fr)` }}>
                {studyDays.map(d => (
                  <li key={d.date} className={d.status}>
                    <span>{dayName(d.date)}</span>
                    <b>{d.status === 'present' ? '✓' : d.status === 'absent' ? '✗' : '—'}</b>
                    <span>{dm(d.date)}</span>
                  </li>
                ))}
              </ol>
              <p className="rs__legend">
                <span className="first">✓ حاضر</span>
                <span className="failed">✗ غائب</span>
                {closedDays > 0 && <span>أيام العطل في الفترة: {closedDays}</span>}
              </p>
            </section>
          )}

          {short && (
            <section className="rs__box rs__weeks">
              <h3>محاولات الامتحان في الفترة</h3>
              {card.attempts?.length ? (
                <table className="rs__att-tbl">
                  <thead>
                    <tr><th>اليوم</th><th>نوع الامتحان</th><th>الثُّمن المختبر</th><th>الدور</th><th>الدرجة</th><th>النتيجة</th></tr>
                  </thead>
                  <tbody>
                    {card.attempts.slice(0, 14).map((a, i) => (
                      <tr key={i}>
                        <td>{dayName(a.date)} {dm(a.date)}</td>
                        <td>{MODE_LABELS[a.mode] || a.mode || '—'}</td>
                        <td>{a.thumun || '—'}</td>
                        <td>{a.round === 1 ? 'الأول' : 'الثاني'}</td>
                        <td>{a.score ?? '—'}</td>
                        <td className={a.passed ? 'ok' : 'bad'}><b>{a.passed ? 'ناجح' : 'راسب'}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="rs__sub">لم يُمتحن الطالب في هذه الفترة.</p>
              )}
            </section>
          )}

          {!short && cal.months.length > 0 && (
            <section className="rs__box rs__weeks">
              <div className="rs__weeks-head">
                <h3>نتائج الامتحان الأسبوعي، أسبوعًا بأسبوع</h3>
                {ex.weeks > 0 && cal.longest > 1 && (
                  <p className="rs__streak">
                    أطول مدة نجاح متواصل: <b>{counted(cal.longest, 'أسبوع واحد', 'أسبوعان', 'أسابيع', 'أسبوعًا')}</b> دون رسوب
                  </p>
                )}
              </div>
              <p className="rs__explain">كل عمود شهر، وكل خانة أسبوع من أسابيع الحلقة فيه (للشهر 4 أو 5 أسابيع)، وفي الخانة نتيجة امتحان ذلك الأسبوع.</p>
              <table className="rs__wk">
                <thead>
                  <tr>
                    <th className="rs__wk-label" />
                    {cal.months.map(m => <th key={m.key}>{MONTHS[Number(m.key.slice(5, 7)) - 1]}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[0, 1, 2, 3, 4].filter(i => cal.months.some(m => m.weeks.length > i)).map(i => (
                    <tr key={i}>
                      <th className="rs__wk-label">{WEEK_NAMES[i]}</th>
                      {cal.months.map(m => {
                        const w = m.weeks[i]
                        if (!w) return <td key={m.key} />
                        return (
                          <td key={m.key}>
                            <span className={`rs__wk-cell ${w.result}`}>{w.result === 'none' ? '—' : RESULT[w.result].mark}</span>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th className="rs__wk-label">نجح في</th>
                    {cal.months.map(m => {
                      const tested = m.weeks.filter(w => w.result !== 'none').length
                      const passed = m.weeks.filter(w => w.result === 'first' || w.result === 'second').length
                      return <td key={m.key}>{tested ? `${passed} من ${tested}` : '—'}</td>
                    })}
                  </tr>
                </tfoot>
              </table>
              <p className="rs__legend">
                <span><i className="rs__wk-cell first">✓</i> ناجح من الدور الأول</span>
                <span><i className="rs__wk-cell second">②</i> ناجح في الدور الثاني</span>
                <span><i className="rs__wk-cell failed">✗</i> راسب</span>
                <span><i className="rs__wk-cell none">—</i> لم يُمتحن (عطلة أو غياب)</span>
              </p>
            </section>
          )}
        </div>

        <div className="rs__close">
          <div className="rs__close-main">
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
            <span className="rs__sign-label">الشيخ</span>
            <b>{sheikhName || ''}</b>
            <div className="rs__sign-ink">{signature ? <img src={signature} alt="" /> : null}</div>
            <span className="rs__sign-line">التوقيع</span>
          </footer>
        </div>
        <p className="rs__foot">صدرت هذه الصحيفة من تطبيق «حلقة» لمتابعة تحفيظ القرآن الكريم</p>
      </div>
    </article>
  )
}
