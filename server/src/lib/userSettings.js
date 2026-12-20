import { pool } from './db.js'
import { DEFAULT_STUDY_DAYS, calendarSettingsFromRow, normalizeHolidayOverrides } from './halaqaCalendar.js'

const COLUMNS = 'id, username, email, sheikh_name, masjid_name, study_days, holiday_country, holiday_overrides, term_start::text as term_start'

function toSettings(row) {
  const calendar = calendarSettingsFromRow(row)
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    sheikh_name: row.sheikh_name || '',
    masjid_name: row.masjid_name || '',
    /* The term's first day, for the report card's «منذ بداية الفصل» (WEB-29). */
    term_start: row.term_start || null,
    ...calendar,
  }
}

export async function getUserSettings(userId) {
  const { rows } = await pool.query(`select ${COLUMNS} from users where id = $1`, [userId])
  if (!rows.length) return null
  return toSettings(rows[0])
}

function normalizeStudyDaysInput(days) {
  if (!Array.isArray(days)) return null
  const valid = new Set(['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri'])
  const clean = [...new Set(days.map(String).filter(day => valid.has(day)))]
  return clean.length ? clean : DEFAULT_STUDY_DAYS
}

export async function updateUserSettings(userId, { sheikh_name, masjid_name, study_days, holiday_country, holiday_overrides, term_start }) {
  const fields = []
  const vals = []
  let idx = 1

  if (sheikh_name !== undefined) {
    fields.push(`sheikh_name=$${idx++}`)
    vals.push(String(sheikh_name || '').trim() || null)
  }
  if (masjid_name !== undefined) {
    fields.push(`masjid_name=$${idx++}`)
    vals.push(String(masjid_name || '').trim() || null)
  }
  if (study_days !== undefined) {
    fields.push(`study_days=$${idx++}`)
    vals.push(normalizeStudyDaysInput(study_days))
  }
  if (holiday_country !== undefined) {
    const country = String(holiday_country || '').trim()
    fields.push(`holiday_country=$${idx++}`)
    vals.push(country || null)
  }
  if (holiday_overrides !== undefined) {
    fields.push(`holiday_overrides=$${idx++}::jsonb`)
    vals.push(JSON.stringify(normalizeHolidayOverrides(holiday_overrides)))
  }
  if (term_start !== undefined) {
    const value = String(term_start || '').slice(0, 10)
    fields.push(`term_start=$${idx++}::date`)
    vals.push(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null)
  }
  if (!fields.length) throw Object.assign(new Error('لا توجد حقول للتحديث'), { status: 400 })

  vals.push(userId)
  const { rows } = await pool.query(
    `update users set ${fields.join(', ')} where id = $${idx} returning ${COLUMNS}`,
    vals
  )
  if (!rows.length) throw Object.assign(new Error('غير موجود'), { status: 404 })
  return toSettings(rows[0])
}
