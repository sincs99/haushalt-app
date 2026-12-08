import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useAuthStore } from '../stores/auth'
import { householdDateString } from '../utils/dates'

/** Keep date-only deadlines current while the view is open or resumes after midnight. */
export function useHouseholdToday() {
  const auth = useAuthStore()
  const today = ref(householdDateString(auth.currentHousehold?.timezone))
  function refresh() {
    today.value = householdDateString(auth.currentHousehold?.timezone)
  }
  watch(() => auth.currentHousehold?.timezone, refresh)
  let timer: ReturnType<typeof setInterval>
  onMounted(() => {
    timer = setInterval(refresh, 30_000)
    document.addEventListener('visibilitychange', refresh)
  })
  onUnmounted(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', refresh)
  })
  return today
}
