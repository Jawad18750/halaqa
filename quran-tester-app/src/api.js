const PRODUCTION_API_BY_HOST = {
  'halaqa.abdeljawad.com': 'https://api.halaqa.abdeljawad.com',
}

function resolveApiUrl() {
  const fromEnv = import.meta.env.VITE_API_URL
  if (typeof window !== 'undefined') {
    const fromHost = PRODUCTION_API_BY_HOST[window.location.hostname]
    if (fromHost) return fromHost
  }
  return fromEnv || 'http://localhost:4000'
}

const API_URL = resolveApiUrl()
const DEBUG_API =
  (import.meta.env?.DEV ?? false) ||
  String(import.meta.env?.VITE_DEBUG_API || '') === '1'

let token = localStorage.getItem('token') || ''

export function setToken(next) {
  token = next || ''
  if (token) localStorage.setItem('token', token)
  else localStorage.removeItem('token')
}

async function request(path, options = {}, timeoutMs = 15000) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const url = `${API_URL}${path}`
  if (DEBUG_API) console.log('API request →', options.method || 'GET', url)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort('timeout'), timeoutMs)
  try {
    const res = await fetch(url, { ...options, headers, signal: controller.signal })
    const isJson = (res.headers.get('content-type') || '').includes('application/json')
    const body = isJson ? await res.json() : null
    if (!res.ok) {
      let msg = body?.error || body?.details || body?.message || null
      if (!msg) {
        if (res.status === 401) msg = 'غير مصرح — سجّل الدخول مرة أخرى'
        else if (res.status === 404) msg = 'المسار غير موجود على الخادم'
        else if (res.status === 504) msg = 'انتهت مهلة الخادم'
        else if (res.status >= 500) msg = 'خطأ في الخادم'
        else msg = res.statusText || 'تعذّر إتمام الطلب'
      }
      if (/Network timeout/i.test(String(msg))) msg = 'انتهت مهلة الشبكة'
      if (/session save timeout/i.test(String(msg))) msg = 'تعذّر حفظ المحاولة — حاول مرة أخرى'
      if (/Request failed/i.test(String(msg))) msg = 'تعذّر إتمام الطلب'
      const err = new Error(msg)
      err.status = res.status
      if (body?.existingGuardianId) err.existingGuardianId = body.existingGuardianId
      if (body?.existingGuardian) err.existingGuardian = body.existingGuardian
      throw err
    }
    return body
  } catch (e) {
    if (e?.name === 'AbortError' || e === 'timeout') {
      throw new Error('انتهت مهلة الشبكة')
    }
    const msg = String(e?.message || '')
    if (/load failed|failed to fetch|networkerror|network error/i.test(msg)) {
      throw new Error('تعذّر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى.')
    }
    throw e
  } finally {
    clearTimeout(timeout)
  }
}

// Auth
export const auth = {
  async register(username, password, email) {
    const data = await request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password, email }) })
    setToken(data.token)
    return data
  },
  async login(username, password) {
    const data = await request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) })
    setToken(data.token)
    return data
  },
  async me() {
    return await request('/auth/me')
  },
  async updateSettings(input) {
    return await request('/auth/settings', { method: 'PATCH', body: JSON.stringify(input) })
  },
  async forgot(email) {
    return await request('/auth/forgot', { method: 'POST', body: JSON.stringify({ email }) })
  },
  async reset(token, password) {
    return await request('/auth/reset', { method: 'POST', body: JSON.stringify({ token, password }) })
  },
  logout() { setToken('') }
}

// Students
export const students = {
  async list() { return await request('/students') },
  async create(input) { return await request('/students', { method: 'POST', body: JSON.stringify(input) }) },
  async update(id, input) { return await request(`/students/${id}`, { method: 'PATCH', body: JSON.stringify(input) }) },
  async remove(id) { return await request(`/students/${id}`, { method: 'DELETE' }) },
  async uploadPhoto(id, file) {
    const headers = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const form = new FormData()
    form.append('photo', file)
    const url = `${API_URL}/students/${id}/photo`
    const res = await fetch(url, { method: 'POST', headers, body: form })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body?.error || 'upload failed')
    return body
  }
}

// Sessions
export const sessions = {
  async create(input) { return await request('/sessions', { method: 'POST', body: JSON.stringify(input) }, 30000) },
  async forStudent(id) { return await request(`/sessions/student/${id}`) },
  async weekly() { return await request('/sessions/weekly') },
  async overview(from, to) {
    try {
      const params = new URLSearchParams()
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      const qs = params.toString() ? `?${params.toString()}` : ''
      return await request(`/sessions/overview${qs}`)
    } catch {
      // Fallback for older server without /overview
      const w = await request('/sessions/weekly')
      return { from: w.weekStartDate, to: w.weekStartDate, sessions: w.sessions || [] }
    }
  },
  async updateTime(id, attemptAt) {
    return await request(`/sessions/${id}/time`, { method: 'PATCH', body: JSON.stringify({ attemptAt }) })
  },
  async remove(id) { return await request(`/sessions/${id}`, { method: 'DELETE' }) }
}

// Attendance
export const attendance = {
  async today(date) {
    const qs = date ? `?${new URLSearchParams({ date }).toString()}` : ''
    return await request(`/attendance/today${qs}`)
  },
  async batchSave(date, scans) {
    return await request('/attendance/batch', {
      method: 'POST',
      body: JSON.stringify({ date, scans }),
    })
  },
  async remove(id) {
    return await request(`/attendance/${id}`, { method: 'DELETE' })
  },
  async stickers() {
    return await request('/attendance/stickers')
  },
  async overview(from, to) {
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return await request(`/attendance/overview${qs}`)
  },
}

export function getToken() { return token }
export function getApiUrl() { return API_URL }

// Guardians
export const guardians = {
  async list() { return await request('/guardians') },
  async create(input) { return await request('/guardians', { method: 'POST', body: JSON.stringify(input) }) },
  async update(id, input) { return await request(`/guardians/${id}`, { method: 'PATCH', body: JSON.stringify(input) }) },
  async remove(id) { return await request(`/guardians/${id}`, { method: 'DELETE' }) },
  async forStudent(studentId) { return await request(`/guardians/students/${studentId}/guardians`) },
  async linkToStudent(studentId, input) {
    return await request(`/guardians/students/${studentId}/guardians`, { method: 'POST', body: JSON.stringify(input) })
  },
  async updateLink(linkId, input) {
    return await request(`/guardians/links/${linkId}`, { method: 'PATCH', body: JSON.stringify(input) })
  },
  async removeLink(linkId) { return await request(`/guardians/links/${linkId}`, { method: 'DELETE' }) },
  async createLinkCode(guardianId) {
    return await request(`/guardians/${guardianId}/link-code`, { method: 'POST', body: '{}' })
  },
  async revokeTelegram(guardianId) {
    return await request(`/guardians/${guardianId}/telegram`, { method: 'DELETE' })
  },
}

// Notifications
export const notifications = {
  async broadcast(message, targetType, targetId, targetIds) {
    return await request('/notifications/broadcast', {
      method: 'POST',
      body: JSON.stringify({ message, targetType, targetId: targetId || null, targetIds: targetIds || null }),
    })
  },
  async sendToGuardians(message, guardianIds) {
    return await request('/notifications/broadcast', {
      method: 'POST',
      body: JSON.stringify({ message, targetType: 'guardians', targetIds: guardianIds }),
    })
  },
  async log(limitOrOptions = 50, studentId) {
    const opts = typeof limitOrOptions === 'object' && limitOrOptions !== null
      ? limitOrOptions
      : { limit: limitOrOptions, studentId }
    const params = new URLSearchParams()
    if (opts.limit) params.set('limit', String(opts.limit))
    if (opts.offset) params.set('offset', String(opts.offset))
    if (opts.studentId) params.set('studentId', opts.studentId)
    if (opts.guardianId) params.set('guardianId', opts.guardianId)
    if (opts.sessionId) params.set('sessionId', opts.sessionId)
    if (opts.broadcastId) params.set('broadcastId', opts.broadcastId)
    if (opts.type) params.set('type', opts.type)
    if (opts.status) params.set('status', opts.status)
    if (opts.from) params.set('from', opts.from)
    if (opts.to) params.set('to', opts.to)
    if (opts.search) params.set('search', opts.search)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return await request(`/notifications/log${qs}`)
  },
  async logStats(from, to) {
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return await request(`/notifications/log/stats${qs}`)
  },
  async logEntry(id) {
    return await request(`/notifications/log/${id}`)
  },
  async sendWeeklyAttendance(from, to) {
    return await request('/notifications/attendance-weekly', {
      method: 'POST',
      body: JSON.stringify({ from: from || null, to: to || null }),
    })
  },
  async sendAttendanceOverviewReport(from, to) {
    return await request('/notifications/attendance-overview-report', {
      method: 'POST',
      body: JSON.stringify({ from: from || null, to: to || null }),
    })
  },
  async resendSessionResult(sessionId) {
    return await request('/notifications/session-result', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    })
  },
  async todaySessions(date = null) {
    const qs = date ? `?date=${encodeURIComponent(date)}` : ''
    return await request(`/notifications/today-sessions${qs}`)
  },
  async sendTodayResults({ studentIds = null, date = null } = {}) {
    return await request('/notifications/today-results', {
      method: 'POST',
      body: JSON.stringify({ studentIds, date }),
    })
  },
  async listFamilies() { return await request('/notifications/families') },
  async createFamily(name, studentIds) {
    return await request('/notifications/families', {
      method: 'POST',
      body: JSON.stringify({ name, studentIds }),
    })
  },
  async removeFamily(id) {
    return await request(`/notifications/families/${id}`, { method: 'DELETE' })
  },
}

// Backup (export/import)
export const backup = {
  async exportWithPhotos() {
    const url = `${API_URL}/backup/export?photos=1`
    const headers = token ? { Authorization: `Bearer ${token}` } : {}
    const res = await fetch(url, { headers })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(text || 'فشل تنزيل النسخة الاحتياطية')
    }
    const disposition = res.headers.get('content-disposition') || ''
    const match = disposition.match(/filename="?([^";]+)"?/i)
    const filename = match ? match[1] : 'halaqa-backup.json'
    const blob = await res.blob()
    return { blob, filename }
  },
  async importBackup(data) {
    return await request('/backup/import', {
      method: 'POST',
      body: JSON.stringify(data)
    })
  }
}

/* WhatsApp from the sheikh's own number (server/src/routes/whatsapp.js). */
export const whatsapp = {
  async status() {
    return await request('/whatsapp')
  },
  async link(phone) {
    return await request('/whatsapp/link', { method: 'POST', body: JSON.stringify({ phone }) }, 45000)
  },
  async newCode() {
    return await request('/whatsapp/new-code', { method: 'POST' }, 45000)
  },
  async cancel() {
    return await request('/whatsapp/cancel', { method: 'POST' })
  },
  async unlink() {
    return await request('/whatsapp/unlink', { method: 'POST' }, 30000)
  },
  async pause(paused) {
    return await request('/whatsapp/pause', { method: 'POST', body: JSON.stringify({ paused }) })
  },
  async retry(logId) {
    return await request(`/whatsapp/retry/${logId}`, { method: 'POST' })
  },
  async setGuardianNotify(guardianId, on) {
    return await request(`/whatsapp/guardians/${guardianId}/notify`, { method: 'POST', body: JSON.stringify({ on }) })
  },
}

/* صحيفة تقييم الطالب (WEB-29, server/src/routes/reports.js). */
export const reports = {
  async preview({ preset, from, to, studentIds } = {}) {
    return await request('/reports/preview', { method: 'POST', body: JSON.stringify({ preset, from, to, studentIds }) }, 30000)
  },
  async send({ preset, from, to, items }) {
    return await request('/reports/send', { method: 'POST', body: JSON.stringify({ preset, from, to, items }) }, 60000)
  },
  async signature() {
    return await request('/reports/signature')
  },
  async saveSignature(signature) {
    return await request('/reports/signature', { method: 'POST', body: JSON.stringify({ signature }) })
  },
  async removeSignature() {
    return await request('/reports/signature', { method: 'DELETE' })
  },
}
