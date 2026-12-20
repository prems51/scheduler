import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  DEFAULT_TIMING,
  computePeriods,
  timingFromTimetable
} from '@timing/timing.js'

const STORAGE_KEY = 'timetable-manager:active-timetable-id'

const ActiveTimetableContext = createContext(null)

const DEFAULT_TABLE = computePeriods(DEFAULT_TIMING)

export function ActiveTimetableProvider({ children }) {
  const [timetables, setTimetables] = useState([])
  const [activeId, setActiveId] = useState(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    const parsed = Number(stored)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refreshTimetables = useCallback(async () => {
    try {
      const response = await window.api.timetables.list()
      if (!response.ok) {
        setError(response.error)
        return response
      }
      setError('')
      setTimetables(response.data)
      setActiveId((previous) => {
        if (response.data.some((timetable) => timetable.id === previous)) return previous
        return response.data[0]?.id ?? null
      })
      return response
    } catch (error) {
      setError(error.message)
      return { ok: false, error: error.message }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refreshTimetables()
  }, [refreshTimetables])

  useEffect(() => {
    if (activeId) window.localStorage.setItem(STORAGE_KEY, String(activeId))
    else window.localStorage.removeItem(STORAGE_KEY)
  }, [activeId])

  const activeTimetable = timetables.find((timetable) => timetable.id === activeId) || null

  const activeTiming = useMemo(
    () => (activeTimetable ? timingFromTimetable(activeTimetable.timing ?? activeTimetable) : { ...DEFAULT_TIMING }),
    [activeTimetable]
  )

  const activePeriods = useMemo(() => {
    if (!activeTimetable?.periods || !activeTimetable?.lunch) {
      const computed = computePeriods(activeTiming)
      return { periods: computed.periods, lunch: computed.lunch }
    }
    return { periods: activeTimetable.periods, lunch: activeTimetable.lunch }
  }, [activeTimetable, activeTiming])

  const value = {
    timetables,
    activeTimetable,
    activeId,
    setActiveId,
    refreshTimetables,
    loading,
    error,
    timing: activeTiming,
    periods: activePeriods.periods,
    lunch: activePeriods.lunch
  }

  return <ActiveTimetableContext.Provider value={value}>{children}</ActiveTimetableContext.Provider>
}

export function useActiveTimetable() {
  const context = useContext(ActiveTimetableContext)
  if (!context) {
    throw new Error('useActiveTimetable must be used inside ActiveTimetableProvider')
  }
  return context
}

/** Timing, periods and lunch of the ACTIVE timetable (defaults when none). */
export function useTimetablePeriods() {
  // Tolerate a component rendered outside the provider (render tests): it gets
  // the classic default timing instead of throwing.
  const context = useContext(ActiveTimetableContext)
  if (!context) {
    return {
      timing: { ...DEFAULT_TIMING },
      periods: DEFAULT_TABLE.periods,
      lunch: DEFAULT_TABLE.lunch
    }
  }
  return {
    timing: context.timing ?? { ...DEFAULT_TIMING },
    periods: context.periods ?? DEFAULT_TABLE.periods,
    lunch: context.lunch ?? DEFAULT_TABLE.lunch
  }
}
