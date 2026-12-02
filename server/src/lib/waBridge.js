/*
 * The WhatsApp bridge: wuzapi (whatsmeow underneath), patched send-only, on
 * 127.0.0.1 of the same box (server/wa/README.md). One bridge user per sheikh.
 * Ported from Fatura's server/auth/wa-own.js, which has run it since Oct 2026.
 *
 * Admin calls carry HALAQA_WA_ADMIN_TOKEN in `Authorization`; a sheikh's calls
 * carry his own session token in `token`. Answers are `{ code, data, success }`.
 */

/** Digits only, as the bridge wants a phone: 218910000000. */
export function waDigits(e164) {
  return String(e164 || '').replace(/\D/g, '')
}

/** «218912345678@s.whatsapp.net» or «218912345678:12@s.whatsapp.net» → «+218912345678». */
export function phoneOfJid(jid) {
  const m = /^(\d{8,15})(?::\d+)?@/.exec(String(jid || ''))
  return m ? `+${m[1]}` : ''
}

/** «ABCD-EFGH» from whatever the bridge answered: letters and digits only, upper case. */
export function cleanCode(code) {
  return String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
}

/** A send refused because the sheikh's session is gone (logged out, unlinked, banned). */
export function sessionGone(e) {
  return Boolean(e?.loggedOut) || e?.status === 401 ||
    /not logged in|no session|not connected|logged out|unauthori[sz]ed/i.test(String(e?.message || ''))
}

export function wuzapi({ baseUrl, adminToken, fetchImpl = fetch, timeoutMs = 20000 }) {
  const base = String(baseUrl || '').replace(/\/$/, '')
  async function call(path, { method = 'GET', token, admin = false, body } = {}) {
    if (!base) throw new Error('not_configured')
    const headers = { 'Content-Type': 'application/json', ...(admin ? { Authorization: adminToken } : { token }) }
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    let json = null
    try { json = await res.json() } catch { /* not JSON */ }
    if (!res.ok || (json && json.success === false)) {
      const err = new Error(String(json?.error || json?.data?.error || `http ${res.status}`).slice(0, 300))
      err.status = res.status
      throw err
    }
    return json?.data ?? json
  }
  return {
    name: 'wuzapi',
    async createUser({ name, token }) {
      /* No webhook and no events: nothing the sheikh receives is forwarded anywhere. */
      const d = await call('/admin/users', { method: 'POST', admin: true, body: { name, token, webhook: '', events: '', expiration: 0, history: 0 } })
      return { id: String(d?.id ?? d?.Id ?? '') }
    },
    async deleteUser(id) {
      await call(`/admin/users/${encodeURIComponent(id)}/full`, { method: 'DELETE', admin: true })
    },
    async connect(token) {
      return call('/session/connect', { method: 'POST', token, body: { Subscribe: [], Immediate: true } })
    },
    async status(token) {
      const d = await call('/session/status', { token })
      return {
        connected: Boolean(d?.Connected ?? d?.connected),
        loggedIn: Boolean(d?.LoggedIn ?? d?.loggedIn),
        phone: phoneOfJid(d?.Jid ?? d?.jid ?? ''),
      }
    },
    async qr(token) {
      const d = await call('/session/qr', { token })
      return String(d?.QRCode ?? d?.qrcode ?? '')
    },
    async pairPhone(token, phone) {
      const d = await call('/session/pairphone', { method: 'POST', token, body: { Phone: waDigits(phone) } })
      return String(d?.LinkingCode ?? d?.linkingCode ?? d?.Code ?? '')
    },
    async logout(token) {
      await call('/session/logout', { method: 'POST', token })
    },
    async disconnect(token) {
      await call('/session/disconnect', { method: 'POST', token })
    },
    async presence(token, phone, state) {
      await call('/chat/presence', { method: 'POST', token, body: { Phone: waDigits(phone), State: state, Media: '' } })
    },
    /* The linked device's own «متصل», on only while it types and sends: left on, it silences the sheikh's phone. */
    async available(token, on) {
      await call('/user/presence', { method: 'POST', token, body: { type: on ? 'available' : 'unavailable' } })
    },
    /** Whether each phone has WhatsApp: Map(e164 → true|false). */
    async onWhatsApp(token, phones) {
      const d = await call('/user/check', { method: 'POST', token, body: { Phone: phones.map(p => `+${waDigits(p)}`) } })
      const out = new Map()
      for (const u of d?.Users || d?.users || []) {
        const q = `+${waDigits(u.Query ?? u.query)}`
        out.set(q, Boolean(u.IsInWhatsapp ?? u.isInWhatsapp))
      }
      return out
    },
    async sendText(token, phone, text) {
      const d = await call('/chat/send/text', { method: 'POST', token, body: { Phone: waDigits(phone), Body: text } })
      return { id: String(d?.Id ?? d?.id ?? '') || null }
    },
  }
}

/**
 * A bridge that sends nothing and remembers everything (HALAQA_WA_PROVIDER=fake),
 * for tests and the smoke script. Like wuzapi where linking goes wrong: a
 * pairing socket dies `qrLifeMs` after connecting, a code asked of a dead socket
 * is refused, a leading 0 is «not international». A live pairing links itself
 * `autoLinkMs` after a code was asked (never, when 0). A recipient ending 999999
 * fails to send; one ending 000000 is not on WhatsApp.
 */
export function fakeBridge({ autoLinkMs = 3000, qrLifeMs = 160 * 1000, now = () => Date.now() } = {}) {
  const users = new Map()
  const refused = (msg, status = 500) => Object.assign(new Error(msg), { status })
  const userOf = (token) => {
    const u = users.get(token)
    if (!u) throw refused('unauthorized', 401)
    return u
  }
  const settle = (u) => {
    const s = u.session
    if (!s || u.loggedIn) return
    if (s.linkAt && now() >= s.linkAt && now() - s.at < qrLifeMs) {
      u.loggedIn = true
      u.phone = s.wanted || '+218910000001'
      return
    }
    if (now() - s.at >= qrLifeMs) u.session = null
  }
  const bridge = {
    name: 'fake',
    sent: [],
    users,
    async createUser({ name, token }) {
      const id = `u${users.size + 1}`
      users.set(token, { id, name, loggedIn: false, phone: '', session: null, codes: 0 })
      return { id }
    },
    async deleteUser(id) { for (const [t, u] of users) if (u.id === id) users.delete(t) },
    async connect(token) {
      const u = userOf(token)
      settle(u)
      if (u.session) throw refused('already connected', 409)
      u.session = { at: now(), linkAt: 0, wanted: '' }
      return { ok: true }
    },
    async status(token) {
      const u = userOf(token)
      settle(u)
      return { connected: Boolean(u.session) || u.loggedIn, loggedIn: u.loggedIn, phone: u.loggedIn ? u.phone : '' }
    },
    async qr(token) {
      const u = userOf(token)
      settle(u)
      if (!u.session) throw refused('no session')
      if (u.loggedIn) throw refused('already logged in')
      return 'data:image/png;base64,fake'
    },
    async pairPhone(token, phone) {
      const u = userOf(token)
      settle(u)
      if (!u.session) throw refused('no session')
      const digits = waDigits(phone)
      if (digits.startsWith('0')) throw refused('phone number is not in international format', 400)
      u.session.wanted = `+${digits}`
      if (autoLinkMs) u.session.linkAt = now() + autoLinkMs
      u.codes++
      return `HLQA${String(u.codes).padStart(2, '0')}KX`
    },
    async logout(token) { const u = userOf(token); u.loggedIn = false; u.session = null },
    async disconnect(token) { const u = userOf(token); if (!u.loggedIn) u.session = null },
    async presence() {},
    async available() {},
    async onWhatsApp(token, phones) {
      userOf(token)
      return new Map(phones.map(p => [`+${waDigits(p)}`, !waDigits(p).endsWith('000000')]))
    },
    async sendText(token, phone, text) {
      const u = userOf(token)
      if (!u.loggedIn) throw refused('not logged in', 500)
      if (waDigits(phone).endsWith('999999')) throw refused('send failed (fake)')
      bridge.sent.push({ from: u.phone, to: phone, text, at: now() })
      return { id: `fake-${bridge.sent.length}` }
    },
    /* Test hooks. */
    drop(token) { const u = userOf(token); u.loggedIn = false; u.session = null },
  }
  return bridge
}
