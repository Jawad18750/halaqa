# WhatsApp notices from the sheikh's own number

Guardians (أولياء الأمور) get test results, weekly attendance and the sheikh's
messages on WhatsApp, sent **from the sheikh's own number**. Guardians do
nothing: no bot, no opt-in. A phone number on the guardian is enough.

## How it works

```
web (WhatsAppLink.jsx) ──> halaqa-api /whatsapp/*            (link, status, pause, unlink, retry)
every send point ──> deliver() ──> wa_outbox (Postgres) ──> worker in halaqa-api ──> halaqa-wa bridge ──> WhatsApp
                                    │                                                  (wuzapi, 127.0.0.1:8096)
                                    └─ notification_log row (what the sheikh sees in «سجل الرسائل»)
```

- **Bridge:** `halaqa-wa`, a second instance of the same patched, send-only
  wuzapi that Fatura runs (`server/wa/`). It has its own user, port, token and
  data dir, and shows as «حلقة» in the sheikh's linked devices.
- **Linking (code only, no QR):** the sheikh types his number, then follows 4
  illustrated steps to WhatsApp's code screen (Android or iPhone):
  ⋮ / الإعدادات, then الأجهزة المرتبطة, then ربط جهاز, then
  الربط برقم الهاتف بدلًا من ذلك. Only then does Halaqa ask WhatsApp for the
  8-character code, so it can't expire while he's looking. He types it, and the
  page turns to «تم الربط» by itself. WhatsApp's own "enter code" notification
  is unreliable (it didn't come in our real test), so the guide doesn't depend
  on it. A code lasts about 2.5 minutes and renews itself 3 times.
- **Telegram off once WhatsApp is linked** (the sheikh, 20 Dec 2026): an account
  that has linked WhatsApp never uses Telegram again: no Telegram sending or
  fallback, and the screens drop «مربوط / غير مربوط», invites and Telegram
  wording (guardians show «واتساب ✓», «ليس على واتساب» or «الرسائل موقوفة»).
  Accounts that never linked keep Telegram exactly as before. The table below
  is the original routing; the «Telegram (fallback)» rows no longer apply.
- **After linking**, a short confirmation («تم ربط رقمك بتطبيق حلقة…») goes to the
  sheikh's own number, so he sees it worked.
- **Routing** (`waPace.routeFor`), per guardian:
  | Sheikh's number | Guardian | Goes |
  |---|---|---|
  | never linked | has Telegram | Telegram (as before) |
  | never linked | no Telegram | nowhere (`no_telegram_link`, as before) |
  | linked, connected | has a phone | WhatsApp queue |
  | linked but down / paused | has Telegram | Telegram (fallback) |
  | linked but down / paused | no Telegram | held, sent after relink |
  | any | sheikh switched him off, or he sent /stop to the bot | nothing (`opt_out`) |
- **Queue (`wa_outbox`):**
  - One message at a time per number, 8–40 s apart, with a 2–5 minute rest
    every 8–12 messages.
  - Daily and hourly ceilings by link age: 60/30 for the first 3 days, 120/40
    up to day 7, then 250/60.
  - A failed send is retried 3 times in all (after 2 and 4 minutes).
  - A row is claimed before it is sent. A row left `sending` by a crash is
    marked failed, never re-sent.
  - Dedupe keys stop double sends:
    - an automatic result goes once per session and guardian;
    - a manual resend counts once per 10 minutes;
    - the weekly report goes once per week, guardian and student;
    - a broadcast goes once per guardian.
  - Held messages wait up to 3 days, then are dropped and shown as failed.
- **Not on WhatsApp:** a guardian's number is checked once (cached 30 days,
  reset when the number is edited). If it isn't on WhatsApp, the message goes
  by Telegram when he has it. Otherwise it shows as failed with a clear reason.
- **Health:** a sweep every 2 minutes. When the number is logged out (removed
  from linked devices, banned), it is marked disconnected and the queue holds.
  The dashboard shows «رقم واتساب غير متصل — N رسالة تنتظر» with a relink
  button. A socket that is down but still logged in gets 10 minutes to come
  back before it is marked disconnected.

## Weekly report card (Sunday)

`scripts/send-weekly-report-cards.mjs` (WEB-29): every Sunday 21:00 Tripoli, for
accounts with WhatsApp linked, the صحيفة تقييم of the last 7 days (Monday →
Sunday: this week's exam with both rounds settled, the week's attendance) goes
to each student's guardians, only for students tested or present that week,
once per week and guardian (dedupe key `report_card:auto:…`). Those accounts no
longer get the Saturday attendance message (`send-weekly-attendance.mjs` skips
them). Monthly and custom sheets stay manual («صحائف التقييم»).

Cron (VPS in UTC; Tripoli UTC+2, no DST):
```
0 19 * * 0 cd /home/deploy/halaqa_src_current/server && /usr/bin/node scripts/send-weekly-report-cards.mjs >> /var/log/halaqa-report-weekly.log 2>&1
```
Dry run: `node scripts/send-weekly-report-cards.mjs --dry-run --to=YYYY-MM-DD`.

## Privacy

The bridge build is `no-inbound.patch` (shared with Fatura):
- Every incoming message, receipt, presence, call and history event is
  dropped before anything stores, logs or forwards it.
- The pairing history sync is never downloaded (`ManualHistorySyncDownload`),
  and `-skipmedia` means no media is ever downloaded.
- Halaqa's client has **no** presence, typing or mark-read calls
  (`waBridge.js`). The sheikh never shows as online or typing because of
  Halaqa, and nothing is ever marked read (no blue ticks).
- The session token for each sheikh stays on the server (`wa_numbers.bridge_token`).
  No route returns it.

What can't be avoided: like any linked device, WhatsApp syncs contact names
and some settings to it, and whatsmeow keeps them in
`/var/lib/halaqa-wa` (0700, user `halaqa-wa`). Whoever holds that directory can
send as every linked sheikh, so treat it like a private key and back it up.
Also like any linked device, received messages are acknowledged as
*delivered* (grey ticks). Never *read*.

## Deploy (only after the owner says go)

Production today runs an **older front end than GitHub `main`**: the dist was
built 14 Jun from `/home/deploy/halaqa_src_current`, and `main` has newer
screens (today's results, the redesigned dashboard). This branch includes
`main` plus the uncommitted VPS edits (commit `b403b0a`), so deploying it also
ships those.

```bash
ssh Abdeljawad
# 0. Back up
sudo -u postgres pg_dump halaqa_prod | gzip > /root/backups/halaqa_prod-$(date +%F-%H%M).sql.gz
cp -a /home/deploy/halaqa_src_current /root/backups/halaqa_src_current-$(date +%F-%H%M)

# 1. Code. /home/deploy/halaqa_git has uncommitted edits to StudentProfile.jsx, SessionCard.jsx and
#    index.css; they are already in this branch (commit b403b0a), so discard them there first.
cd /home/deploy/halaqa_git && git diff --stat && git checkout -- . && git fetch origin && git checkout <branch> && git pull
#    Then copy into the live source (its own git is unusable). Keeps .env, uploads, node_modules, lockfiles.
rsync -a --delete --exclude node_modules --exclude .env --exclude 'src/uploads' --exclude package-lock.json \
  /home/deploy/halaqa_git/server/ /home/deploy/halaqa_src_current/server/
rsync -a --delete --exclude node_modules --exclude dist --exclude '.env*' --exclude package-lock.json \
  /home/deploy/halaqa_git/quran-tester-app/ /home/deploy/halaqa_src_current/quran-tester-app/

# 2. The bridge (reuses Fatura's verified build; never prints secrets; writes HALAQA_WA_* into server/.env)
sudo bash /home/deploy/halaqa_git/server/wa/install.sh

# 3. Database and API
cd /home/deploy/halaqa_src_current/server && npm install --omit=dev && npm run migrate
pm2 restart halaqa-api --update-env && sleep 2 && curl -s localhost:4000/status | head -c 300
pm2 logs halaqa-api --lines 20 | grep '\[wa\]'      # expect: [wa] worker on (wuzapi)

# 4. Front end
cd /home/deploy/halaqa_src_current/quran-tester-app
VITE_API_URL=https://api.halaqa.abdeljawad.com VITE_BUILD_TAG=$(date -u +%FT%H-%MZ) npm install
VITE_API_URL=https://api.halaqa.abdeljawad.com VITE_BUILD_TAG=$(date -u +%FT%H-%MZ) npm run build
```

Until the sheikh links his number, nothing changes for him: Telegram works
exactly as before. Migration 022 only adds tables and columns.

**Rollback:** `pm2 stop halaqa-api`, restore the source copy from step 0,
`pm2 restart halaqa-api`. The new tables can stay. `systemctl disable --now
halaqa-wa` stops the bridge.

## Watch

- `psql halaqa_prod -c "select status, count(*) from wa_outbox group by 1"`
- `pm2 logs halaqa-api | grep '\[wa'`
- `journalctl --namespace=halaqa-wa -u halaqa-wa -n 50` (warnings only)

## Tests

- `cd server && npm test`: routing, pacing, ceilings, pairing errors.
- `DATABASE_URL=postgres:///<local db> node scripts/smoke-whatsapp-flow.mjs`
  runs 17 steps against a local DB and the fake bridge (refuses a production
  URL): linking, queue, duplicates, drop/hold/resume, not on WhatsApp,
  retries, the guardian switch, weekly dedupe, pause, the sheikh's report,
  crash recovery, unlink.
- Real-number test (2 Dec 2026, local bridge on a Mac): linked
  +218910170735 by code. A test result and a broadcast reached
  +218924020026 from it, 40 s apart.
