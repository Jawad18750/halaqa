import { createContext, useContext, useMemo } from 'react'
import { setWhatsAppMode } from './guardianUi.js'

const MessageSettingsContext = createContext({
  sheikhName: '',
  masjidName: '',
  waMode: false,
})

export function MessageSettingsProvider({ user, waMode = false, children }) {
  /* Before the children render, so the guardian helpers already speak WhatsApp. */
  setWhatsAppMode(waMode)
  const value = useMemo(() => ({
    sheikhName: user?.sheikh_name || '',
    masjidName: user?.masjid_name || '',
    waMode,
  }), [user?.sheikh_name, user?.masjid_name, waMode])

  return (
    <MessageSettingsContext.Provider value={value}>
      {children}
    </MessageSettingsContext.Provider>
  )
}

export function useMessageSettings() {
  return useContext(MessageSettingsContext)
}
