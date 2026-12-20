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

  return (
    <article className="rs">
      <div className="rs__frame">
        <header className="rs__head">
          <p className="rs__basmala">بسم الله الرحمن الرحيم</p>
          <div className="rs__headrow">
            <div className="rs__org">
              <b>{masjidName || 'حلقة تحفيظ القرآن الكريم'}</b>
              <span>{masjidName ? 'حلقة تحفيظ القرآن الكريم' : ''}</span>
            </div>
            <div className="rs__title">
              <h1>صحيفة تقييم الطالب</h1>
              <p>تقرير متابعة الحفظ والامتحانات والحضور</p>
            </div>
            <dl className="rs__meta">
              <dt>تاريخ الإصدار</dt><dd>{longDate(issuedOn || today)}</dd>
              <dt>رقم الطالب</dt><dd>{card.student.number}</dd>
            </dl>
          </div>
          <p className="rs__period"><span>الفترة الزمنية</span>{period.label}</p>
        </header>

        <section className="rs__student">
          <div className="rs__photo">
            {photoSrc ? <img src={photoSrc} alt="" /> : <span>{initials}</span>}
          </div>
          <div className="rs__who">
            <h2>{card.student.name}</h2>
            <ul>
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
            {ex.weeks > 0 && (
              <div className="rs__stack" aria-hidden="true">
                <span className="ok" style={{ flex: ex.first }} />
                <span className="mid" style={{ flex: ex.second }} />
                <span className="bad" style={{ flex: ex.failed }} />
              </div>
            )}
            <p className="rs__sub">
              نسبة النجاح {passRate}%
              {ex.avgScore !== null && ex.avgScore !== undefined ? ` · متوسط الدرجات ${ex.avgScore} من 100` : ''}
              {ex.tests ? ` · ${ex.tests} محاولة اختبار` : ''}
              {modes.length ? ` · ${modes.map(([m, n]) => `${MODE_LABELS[m] || m} ${n}`).join('، ')}` : ''}
            </p>
          </section>

          {ex.detail?.length > 0 && (
            <section className="rs__box rs__weeks">
              <h3>سجل الأسابيع</h3>
              <ol>
                {ex.detail.map(w => (
                  <li key={w.week} className={w.result} title={RESULT[w.result].label}>
                    <b>{RESULT[w.result].mark}</b>
                    <span>{dm(w.week)}</span>
                  </li>
                ))}
              </ol>
              <p className="rs__legend">
                <span className="first">✓ ناجح دور أول</span>
                <span className="second">② ناجح دور ثانٍ</span>
                <span className="failed">✗ راسب</span>
                <span>التاريخ: بداية أسبوع الحلقة</span>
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
            <span className="rs__sign-label">ختم الحلقة</span>
            <div className="rs__stamp" />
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
