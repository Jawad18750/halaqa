/*
 * Pictures of WhatsApp's own screens, drawn in CSS, for the linking guide.
 * WhatsApp does not always push its «enter the code» notification (seen on
 * 2026-12-02), so the guide walks the sheikh to the code screen by hand:
 * menu → الأجهزة المرتبطة → ربط جهاز → الربط برقم الهاتف بدلًا من ذلك → the code.
 * The tap target on each picture pulses, with a hand on it.
 */

export const GUIDE_STEPS = 4

export function detectPlatform() {
  if (typeof navigator === 'undefined') return 'android'
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || '') ? 'ios' : 'android'
}

const TEXT = {
  android: [
    { title: 'افتح واتساب', body: 'ثم اضغط على النقاط الثلاث ⋮ في أعلى الشاشة.' },
    { title: 'اضغط «الأجهزة المرتبطة»', body: 'من القائمة التي تظهر.' },
    { title: 'اضغط «ربط جهاز»', body: 'الزر الأخضر. قد يطلب الهاتف بصمتك أو رمز القفل، وهذا طبيعي.' },
    { title: 'اضغط «الربط برقم الهاتف بدلًا من ذلك»', body: 'ستفتح الكاميرا. لا تمسح شيئًا، واضغط على العبارة في أسفل الشاشة.' },
  ],
  ios: [
    { title: 'افتح واتساب', body: 'ثم اضغط على «الإعدادات» في أسفل الشاشة.' },
    { title: 'اضغط «الأجهزة المرتبطة»', body: 'من قائمة الإعدادات.' },
    { title: 'اضغط «ربط جهاز»', body: 'قد يطلب الهاتف بصمة الوجه أو رمز القفل، وهذا طبيعي.' },
    { title: 'اضغط «الربط برقم الهاتف بدلًا من ذلك»', body: 'ستفتح الكاميرا. لا تمسح شيئًا، واضغط على العبارة في أسفل الشاشة.' },
  ],
}

export function guideText(platform, step) {
  return TEXT[platform === 'ios' ? 'ios' : 'android'][step - 1]
}

function Tap({ children, className = '' }) {
  return (
    <span className={`mock-tap ${className}`}>
      {children}
      <i className="fa-solid fa-hand-pointer mock-tap__hand" aria-hidden="true" />
    </span>
  )
}

function TapRow({ children }) {
  return (
    <li className="mock-tap mock-tap--row">
      {children}
      <i className="fa-solid fa-hand-pointer mock-tap__hand" aria-hidden="true" />
    </li>
  )
}

/*
 * A phone at real proportions: 9 : 19.5, the shape of current iPhones and most
 * Androids. iPhone: Dynamic Island and home bar; Android: a camera hole.
 */
function Phone({ children, dark = false, platform = 'android' }) {
  const ios = platform === 'ios'
  return (
    <div className={`mock-device ${ios ? 'mock-device--ios' : 'mock-device--android'}`} aria-hidden="true">
      <div className={`mock-device__screen ${dark ? 'mock-device__screen--dark' : ''}`}>
        <div className="mock-status">
          <span>9:41</span>
          <span className={ios ? 'mock-island' : 'mock-hole'} />
          <span><i className="fa-solid fa-signal" /> <i className="fa-solid fa-battery-three-quarters" /></span>
        </div>
        <div className="mock-device__body">{children}</div>
        {ios && <span className="mock-homebar" />}
      </div>
    </div>
  )
}

const CHATS = [
  { n: 'أبو محمد', m: 'جزاك الله خيرًا يا شيخ' },
  { n: 'مجموعة الحلقة', m: 'موعدنا بعد المغرب' },
  { n: 'أحمد', m: 'تمام، إن شاء الله' },
  { n: 'أبو عبد الله', m: 'السلام عليكم ورحمة الله' },
  { n: 'إدارة المسجد', m: 'صلاة الجمعة في موعدها' },
  { n: 'خالد', m: 'بارك الله فيك' },
  { n: 'العائلة', m: 'صورة' },
  { n: 'يوسف', m: 'وصلت، الحمد لله' },
]

function ChatList() {
  return (
    <ul className="mock-chats">
      {CHATS.map(c => (
        <li key={c.n}><span className="mock-avatar" /><span><b>{c.n}</b><small>{c.m}</small></span></li>
      ))}
    </ul>
  )
}

function AndroidTop({ menuTap = false }) {
  return (
    <div className="mock-top">
      <b className="mock-top__brand">واتساب</b>
      <span className="mock-top__icons">
        <i className="fa-solid fa-camera" />
        {menuTap ? <Tap className="mock-tap--round"><i className="fa-solid fa-ellipsis-vertical" /></Tap> : <i className="fa-solid fa-ellipsis-vertical" />}
      </span>
    </div>
  )
}

function IosTabs({ settingsTap = false }) {
  const tabs = [
    ['fa-message', 'الدردشات'],
    ['fa-circle-notch', 'التحديثات'],
    ['fa-users', 'المجتمعات'],
    ['fa-phone', 'المكالمات'],
  ]
  return (
    <div className="mock-tabs">
      {tabs.map(([i, l]) => <span key={l}><i className={`fa-solid ${i}`} />{l}</span>)}
      {settingsTap
        ? <Tap><span className="mock-tabs__on"><i className="fa-solid fa-gear" />الإعدادات</span></Tap>
        : <span><i className="fa-solid fa-gear" />الإعدادات</span>}
    </div>
  )
}

function LinkedDevices() {
  return (
    <>
      <div className="mock-bar"><i className="fa-solid fa-arrow-right" /> الأجهزة المرتبطة</div>
      <div className="mock-linked">
        <div className="mock-linked__art"><i className="fa-solid fa-laptop" /><i className="fa-solid fa-mobile-screen" /></div>
        <p>استخدم واتساب على أجهزة أخرى.</p>
        <Tap><span className="mock-green-btn">ربط جهاز</span></Tap>
      </div>
    </>
  )
}

function Scanner() {
  return (
    <div className="mock-scan">
      <div className="mock-bar mock-bar--dark"><i className="fa-solid fa-arrow-right" /> امسح رمز QR</div>
      <div className="mock-scan__frame" />
      <Tap><span className="mock-scan__link">الربط برقم الهاتف بدلًا من ذلك</span></Tap>
    </div>
  )
}

export function CodeScreen({ code, platform }) {
  const chars = String(code || '').padEnd(8, ' ').slice(0, 8).split('')
  return (
    <Phone platform={platform}>
      <div className="mock-bar"><i className="fa-solid fa-arrow-right" /> ربط برقم الهاتف</div>
      <div className="mock-code">
        <p>أدخل الرمز المعروض على الجهاز الآخر</p>
        <div className="mock-code__boxes" dir="ltr">
          {chars.slice(0, 4).map((c, i) => <span key={`a${i}`}>{c.trim()}</span>)}
          <em>-</em>
          {chars.slice(4).map((c, i) => <span key={`b${i}`}>{c.trim()}</span>)}
        </div>
      </div>
      <div className="mock-keyboard" dir="ltr">
        {['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].map(row => (
          <div key={row}>{row.split('').map(k => <span key={k}>{k}</span>)}</div>
        ))}
        <div><span className="mock-keyboard__wide">123</span><span className="mock-keyboard__space" /><span className="mock-keyboard__wide">↵</span></div>
      </div>
    </Phone>
  )
}

/** The picture for guide step 1–4 on `platform`. */
export function GuidePicture({ step, platform }) {
  const ios = platform === 'ios'
  if (step === 1) {
    return ios ? (
      <Phone platform={platform}>
        <div className="mock-bar mock-bar--big">الدردشات</div>
        <ChatList />
        <IosTabs settingsTap />
      </Phone>
    ) : (
      <Phone platform={platform}>
        <AndroidTop menuTap />
        <ChatList />
      </Phone>
    )
  }
  if (step === 2) {
    return ios ? (
      <Phone platform={platform}>
        <div className="mock-bar mock-bar--big">الإعدادات</div>
        <ul className="mock-list">
          <li><i className="fa-solid fa-star" /> الرسائل المميزة بنجمة</li>
          <TapRow><i className="fa-solid fa-laptop" /> الأجهزة المرتبطة</TapRow>
          <li><i className="fa-solid fa-key" /> الحساب</li>
          <li><i className="fa-solid fa-lock" /> الخصوصية</li>
          <li><i className="fa-solid fa-comment" /> الدردشات</li>
          <li><i className="fa-solid fa-bell" /> الإشعارات</li>
          <li><i className="fa-solid fa-database" /> التخزين والبيانات</li>
          <li><i className="fa-solid fa-circle-question" /> المساعدة</li>
        </ul>
        <IosTabs />
      </Phone>
    ) : (
      <Phone platform={platform}>
        <AndroidTop />
        <ChatList />
        <ul className="mock-menu">
          <li>مجموعة جديدة</li>
          <li>مجتمع جديد</li>
          <li>قائمة بث جديدة</li>
          <TapRow>الأجهزة المرتبطة</TapRow>
          <li>الرسائل المميزة بنجمة</li>
          <li>الإعدادات</li>
        </ul>
      </Phone>
    )
  }
  if (step === 3) return <Phone platform={platform}><LinkedDevices /></Phone>
  return <Phone dark platform={platform}><Scanner /></Phone>
}
