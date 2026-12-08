<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useExpensesStore } from '../stores/expenses'
import { useFinanceStore } from '../stores/finance'
import { useSettlementsStore } from '../stores/settlements'
import { errorText } from '../composables/useToast'
import { useAsyncAction } from '../composables/useAsyncAction'
import { useLoader } from '../composables/useLoader'
import { useI18n } from 'vue-i18n'
import { formatRappen, parseAmountToRappen } from '../utils/money'
import { addMonths, formatDate, householdDateString, monthStart } from '../utils/dates'
import { useAuthStore } from '../stores/auth'
import { PhCheck, PhX } from '@phosphor-icons/vue'
import type { Expense, PendingBillInfo } from '../types'
import BalanceSummary from '../components/BalanceSummary.vue'
import ExpenseFormDialog from '../components/ExpenseFormDialog.vue'
import FinanceHistory from '../components/FinanceHistory.vue'
import RecurringBillsManager from '../components/RecurringBillsManager.vue'
import BaseCard from '../components/ui/BaseCard.vue'
import BaseDialog from '../components/ui/BaseDialog.vue'
import BaseButton from '../components/ui/BaseButton.vue'
import BaseAvatar from '../components/ui/BaseAvatar.vue'
import BaseSkeleton from '../components/ui/BaseSkeleton.vue'
import BaseErrorState from '../components/ui/BaseErrorState.vue'
import PageHeader from '../components/ui/PageHeader.vue'

const expensesStore = useExpensesStore()
const financeStore = useFinanceStore()
const settlementsStore = useSettlementsStore()
const { run, isPending } = useAsyncAction()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const authStore = useAuthStore()

// Haushaltsdatum (Zeitzone aus /me), sonst Gerätedatum (CASA-39)
function householdToday(): string {
  return householdDateString(authStore.currentHousehold?.timezone)
}

// ── Kategorie-Emoji-Mapping ──
const CATEGORY_EMOJI: Record<string, string> = {
  groceries: '🛒',
  housing: '🏠',
  cats: '🐈',
  leisure: '🎮',
  health: '💊',
  other: '📦',
}

function categoryEmoji(category: string | null): string {
  if (!category) return '💰'
  return CATEGORY_EMOJI[category] ?? '💰'
}

function categoryLabel(category: string | null): string {
  if (!category) return t('expenses.categories.uncategorized')
  return t(`expenses.categories.${category}`, category)
}

// ── User-Resolver ──
function resolveUserName(userId: string | null): string {
  if (!userId) return t('common.formerMember')
  const member = expensesStore.members.find(m => m.id === userId)
  return member?.display_name ?? t('common.formerMember')
}

// ── Budget ──
const budgetExists = computed(() => financeStore.summary?.budget_rappen != null)
const budgetRappen = computed(() => financeStore.summary?.budget_rappen ?? 0)
const totalSpent = computed(() => financeStore.summary?.total_spent_rappen ?? 0)
const remaining = computed(() => financeStore.summary?.remaining_rappen ?? 0)
const isOverspent = computed(() => remaining.value < 0)
const spentPercent = computed(() => {
  if (!budgetRappen.value) return 0
  return Math.min((totalSpent.value / budgetRappen.value) * 100, 100)
})
const daysElapsed = computed(() => financeStore.summary?.days_elapsed ?? 0)

// ── Budget Inline Edit ──
const editingBudget = ref(false)
const budgetInput = ref('')
const budgetError = ref('')
const savingBudget = ref(false)
const budgetInputRef = ref<HTMLInputElement | null>(null)

function startBudgetEdit() {
  if (budgetExists.value) {
    budgetInput.value = (budgetRappen.value / 100).toFixed(2)
  } else {
    budgetInput.value = ''
  }
  budgetError.value = ''
  editingBudget.value = true
  // Fokus direkt ins Betragsfeld
  nextTick(() => {
    budgetInputRef.value?.focus()
    budgetInputRef.value?.select()
  })
}

function cancelBudgetEdit() {
  editingBudget.value = false
  budgetInput.value = ''
  budgetError.value = ''
}

async function saveBudget() {
  // Doppelt-Senden (Enter + Klick) verhindern
  if (savingBudget.value) return
  const rappen = parseAmountToRappen(budgetInput.value)
  if (!rappen) {
    budgetError.value = t('expenses.invalidAmount')
    return
  }
  budgetError.value = ''
  savingBudget.value = true
  try {
    // Angezeigter Monat der Übersicht, sonst aktueller Haushaltsmonat
    const month = financeStore.summary?.month ?? monthStart(householdToday())
    await financeStore.upsertBudget({ month, amount_rappen: rappen })
    editingBudget.value = false
  } catch (e) {
    budgetError.value = errorText(t('finance.budgetSaveError'), e)
  } finally {
    savingBudget.value = false
  }
}

// ── Kategorie-Chips ──
const categoryChips = computed(() => {
  const cats = financeStore.summary?.by_category ?? []
  return cats.map(c => ({
    key: c.category,
    emoji: categoryEmoji(c.category),
    label: categoryLabel(c.category),
    total: c.total_rappen,
  }))
})

// ── Pending Bills ──
const pendingBills = computed(() => {
  return financeStore.summary?.pending_bills ?? []
})

const hasBills = computed(() => pendingBills.value.length > 0)

const nextBillId = computed(() => {
  const today = Number(householdToday().substring(8, 10))
  const unbooked = pendingBills.value.filter(b => !b.is_booked_this_month)
  if (unbooked.length === 0) return null
  // Nächste nach heute
  const upcoming = unbooked.filter(b => b.day_of_month >= today)
  if (upcoming.length > 0) {
    return upcoming.sort((a, b) => a.day_of_month - b.day_of_month)[0].id
  }
  // Alle schon vorbei → nächste im Monat
  return unbooked.sort((a, b) => a.day_of_month - b.day_of_month)[0].id
})

// Buchen-Dialog: Zahler bestätigen oder ändern (Standard-Zahler der Rechnung vorausgewählt).
// Ohne (gültigen) Standard-Zahler — z. B. nach dem Austritt des Zahlers — wird nichts
// still vorausgewählt: der Nutzer muss wählen, wer bezahlt hat (CASA-22).
const bookDialogId = ref<string | null>(null)
const bookDialogBill = computed(() => pendingBills.value.find(bill => bill.id === bookDialogId.value))
const bookPayerId = ref('')
const bookParticipantIds = ref<string[]>([])
const bookMonth = ref('')
const bookMissingPayer = ref(false)

// Aktueller Monat + die 12 Monate davor (Nachbuchen, PD-F4)
const bookMonthOptions = computed(() => {
  const current = financeStore.summary?.month ?? monthStart(householdToday())
  const fmt = new Intl.DateTimeFormat(locale.value === 'de' ? 'de-CH' : 'en-CH', { month: 'long', year: 'numeric' })
  return Array.from({ length: 13 }, (_, i) => {
    const value = addMonths(current, -i)
    const month = fmt.format(new Date(`${value}T12:00:00`))
    const label = i === 0 ? t('finance.bookMonthCurrent', { month }) : month
    const bill = bookDialogBill.value
    const booked = (i === 0 && !!bill?.is_booked_this_month) || !!bill?.booked_months?.includes(value)
    return { value, label: booked ? `${label} · ${t('finance.booked')}` : label, booked }
  })
})
const selectedParticipants = computed(() => expensesStore.members.filter(m => bookParticipantIds.value.includes(m.id)))
const canBook = computed(() =>
  expensesStore.members.some(m => m.id === bookPayerId.value)
  && selectedParticipants.value.length > 0
  && bookMonthOptions.value.some(opt => opt.value === bookMonth.value && !opt.booked),
)

function openBookDialog(bill: PendingBillInfo) {
  const isMember = (id: string | null) => !!id && expensesStore.members.some(m => m.id === id)
  bookMissingPayer.value = !isMember(bill.paid_by_user_id)
  bookPayerId.value = bookMissingPayer.value ? '' : bill.paid_by_user_id!
  bookParticipantIds.value = expensesStore.members.map(m => m.id)
  bookDialogId.value = bill.id
  bookMonth.value = bookMonthOptions.value.find(opt => !opt.booked)?.value ?? ''
}

async function confirmBookBill() {
  const bill = bookDialogBill.value
  if (!bill || !canBook.value) return
  const booking = {
    paid_by_user_id: bookPayerId.value,
    month: bookMonth.value,
    participant_ids: selectedParticipants.value.map(m => m.id),
  }
  const ok = await run(() => financeStore.bookBill(bill.id, booking), {
    key: `bill-${bill.id}`,
    success: t('finance.billBooked'),
    // Rückgängig = gebuchte Ausgabe löschen; das Backend leitet „gebucht“ aus der
    // Ausgabe ab, danach kann die Rechnung wieder gebucht werden
    undo: (expense: Expense | undefined) => expense ? expensesStore.removeExpense(expense.id) : undefined,
    error: t('finance.bookError'),
  })
  if (!ok) return
  bookDialogId.value = null
  // Neue Ausgabe in der Liste anzeigen
  expensesStore.fetchExpenses().catch(() => {})
}

// ── Expense Dialog ──
const showDialog = ref(false)
const editingExpense = ref<Expense | undefined>(undefined)
const autoOpen = computed(() => route.query.new === '1')

function openAddDialog() {
  editingExpense.value = undefined
  showDialog.value = true
}

function openEditDialog(expense: Expense) {
  editingExpense.value = expense
  showDialog.value = true
}

// ── Delete Expense ──
// Bereits ausgeglichene Ausgabe: erst bestätigen lassen (PD-F2)
const retroDeleteExpense = ref<Expense | null>(null)

async function handleDeleteExpense(expenseId: string, confirmed = false) {
  const expense = expensesStore.expenses.find(e => e.id === expenseId)
  if (!expense) return
  if (expense.before_last_settlement && !confirmed) {
    retroDeleteExpense.value = expense
    return
  }
  retroDeleteExpense.value = null

  // Gelöscht wird weich; Rückgängig stellt exakt wieder her — inkl. Rechnungsbezug,
  // gebuchtem Monat und Ex-Mitgliedern (CASA-03)
  await run(() => expensesStore.removeExpense(expenseId), {
    key: `expense-${expenseId}`,
    success: t('common.deleted'),
    undo: () => expensesStore.restoreExpense(expenseId),
    error: t('expenses.deleteError'),
  })
}

// ── Delete Settlement ──
async function handleDeleteSettlement(settlementId: string) {
  const settlement = settlementsStore.settlements.find(s => s.id === settlementId)
  if (!settlement) return

  await run(() => settlementsStore.remove(settlementId), {
    key: `settlement-${settlementId}`,
    success: t('common.deleted'),
    undo: () => settlementsStore.restore(settlementId),
    error: t('settlements.deleteError'),
  })
}

// ── Ältere Einträge nachladen (CASA-23) ──
async function loadMoreExpenses() {
  await run(() => expensesStore.loadMore(), { key: 'more-expenses', error: t('common.loadError') })
}

async function loadMoreSettlements() {
  await run(() => settlementsStore.loadMore(), { key: 'more-settlements', error: t('common.loadError') })
}

// ── Split-Type Label ──
function splitLabel(expense: Expense): string {
  return expense.split_type === 'even' ? t('expenses.splitEven') : t('expenses.splitCustom')
}

// ── Laden ──
// Salden (eigener Fehlerzustand in BalanceSummary) und Mitglieder laufen nebenher
const { loadError, reloading, reload } = useLoader(() => Promise.all([
  financeStore.fetchSummary(),
  expensesStore.fetchExpenses(),
  settlementsStore.fetchAll(),
]))

// ── Init ──
onMounted(() => {
  reload()
  financeStore.fetchBills()
  financeStore.fetchBudget()
  expensesStore.fetchBalances()
  expensesStore.fetchMembers()

  if (route.query.new === '1') {
    router.replace({ query: {} })
  }
  if (autoOpen.value) {
    openAddDialog()
  }
})
</script>

<template>
  <div class="view-page">
    <PageHeader :title="$t('nav.expenses')" />

    <!-- ══════════════ 1. Kopfkarte "Noch verfügbar" ══════════════ -->
    <BaseCard padding="lg">
      <div class="budget-card">
        <!-- Budget wird geladen -->
        <template v-if="(financeStore.loading || reloading) && !financeStore.summary">
          <BaseSkeleton width="50%" height="28px" />
          <BaseSkeleton width="100%" height="8px" style="margin-top: var(--space-3)" />
          <BaseSkeleton width="60%" height="14px" style="margin-top: var(--space-2)" />
        </template>

        <!-- Budget konnte nicht geladen werden -->
        <BaseErrorState
          v-else-if="loadError && !financeStore.summary"
          :retrying="reloading"
          @retry="reload"
        />

        <!-- Budget vorhanden -->
        <template v-else-if="budgetExists && !editingBudget">
          <span class="budget-card__label">
            {{ isOverspent ? $t('finance.overspent') : $t('finance.available') }}
          </span>
          <button
            class="budget-card__amount tap-target"
            :class="{ 'budget-card__amount--danger': isOverspent }"
            @click="startBudgetEdit"
            :title="$t('finance.editBudget')"
          >
            {{ formatRappen(Math.abs(remaining)) }}
          </button>

          <!-- Fortschrittsbalken -->
          <div class="progress-bar">
            <div
              class="progress-bar__fill"
              :class="{ 'progress-bar__fill--danger': totalSpent > budgetRappen }"
              :style="{ width: spentPercent + '%' }"
            />
          </div>

          <span class="budget-card__sub">
            {{ $t('finance.budgetLine', { amount: formatRappen(budgetRappen), days: daysElapsed }) }}
          </span>
        </template>

        <!-- Kein Budget -->
        <template v-else-if="!budgetExists && !editingBudget">
          <span class="budget-card__label">{{ $t('finance.spentThisMonth') }}</span>
          <span class="budget-card__amount budget-card__amount--muted">
            {{ formatRappen(totalSpent) }}
          </span>
          <span class="budget-card__sub">{{ $t('finance.noBudget') }}</span>
          <button class="budget-card__set-link" @click="startBudgetEdit">
            {{ $t('finance.setBudget') }}
          </button>
        </template>

        <!-- Budget Inline-Edit -->
        <template v-if="editingBudget">
          <span class="budget-card__label">{{ $t('finance.budgetAmount') }}</span>
          <div class="budget-edit">
            <input
              ref="budgetInputRef"
              v-model="budgetInput"
              type="text"
              inputmode="decimal"
              class="budget-edit__input"
              :class="{ 'budget-edit__input--error': !!budgetError }"
              :placeholder="$t('expenses.amountPlaceholder')"
              :aria-label="$t('finance.budgetAmount')"
              :aria-invalid="!!budgetError"
              @keyup.enter="saveBudget"
              @keyup.escape="cancelBudgetEdit"
            />
            <BaseButton variant="primary" size="sm" :loading="savingBudget" @click="saveBudget">
              {{ $t('common.save') }}
            </BaseButton>
            <BaseButton variant="ghost" size="sm" @click="cancelBudgetEdit">
              {{ $t('common.cancel') }}
            </BaseButton>
          </div>
          <p v-if="budgetError" class="budget-edit__error" role="alert">{{ budgetError }}</p>
        </template>
      </div>
    </BaseCard>

    <!-- ══════════════ 2. Kategorie-Chips ══════════════ -->
    <div v-if="categoryChips.length > 0" class="category-scroll">
      <div class="category-scroll__inner">
        <span
          v-for="chip in categoryChips"
          :key="chip.key ?? 'uncategorized'"
          class="cat-chip"
        >
          {{ chip.emoji }} {{ chip.label }} {{ formatRappen(chip.total) }}
        </span>
      </div>
    </div>

    <!-- ══════════════ 3. Anstehende Rechnungen ══════════════ -->
    <BaseCard v-if="hasBills" padding="md">
      <h2 class="section-title">{{ $t('finance.pendingBills') }}</h2>

      <ul class="bills-list">
        <li
          v-for="bill in pendingBills"
          :key="bill.id"
          class="bill-row"
          :class="{ 'bill-row--next': bill.id === nextBillId && !bill.is_booked_this_month }"
        >
          <div class="bill-row__info">
            <span class="bill-row__name">{{ bill.name }}</span>
            <span class="bill-row__meta">
              {{ formatRappen(bill.amount_rappen) }} · {{ bill.day_of_month }}.
            </span>
            <span v-if="bill.is_booked_this_month" class="bill-badge">
              {{ $t('finance.booked') }} <PhCheck :size="12" weight="bold" aria-hidden="true" />
            </span>
          </div>
          <div class="bill-row__action">
            <BaseButton
              :variant="bill.is_booked_this_month ? 'secondary' : 'primary'"
              size="sm"
              :disabled="expensesStore.members.length === 0"
              :loading="isPending(`bill-${bill.id}`)"
              @click="openBookDialog(bill)"
            >
              {{ $t(bill.is_booked_this_month ? 'finance.bookOtherMonth' : 'finance.book') }}
            </BaseButton>
          </div>
        </li>
      </ul>

      <p
        v-if="pendingBills.every(b => b.is_booked_this_month)"
        class="section-sub"
      >
        {{ $t('finance.allBooked') }}
      </p>
    </BaseCard>

    <!-- ══════════════ 3b. Rechnungen verwalten ══════════════ -->
    <RecurringBillsManager />

    <!-- ══════════════ 4. Letzte Ausgaben ══════════════ -->
    <BaseCard padding="md">
      <div class="expenses-header">
        <h2 class="section-title">{{ $t('finance.recentExpenses') }}</h2>
        <BaseButton variant="primary" size="sm" @click="openAddDialog">
          {{ $t('expenses.addExpense') }}
        </BaseButton>
      </div>

      <!-- Skeleton -->
      <div v-if="expensesStore.loading && expensesStore.expenses.length === 0" class="skeleton-list">
        <div class="skeleton-row" v-for="n in 3" :key="n">
          <BaseSkeleton width="32px" height="32px" rounded />
          <div style="flex: 1; display: flex; flex-direction: column; gap: var(--space-1);">
            <BaseSkeleton :width="['60%', '50%', '70%'][n - 1]" height="16px" />
            <BaseSkeleton width="45%" height="12px" />
          </div>
          <BaseSkeleton width="80px" height="16px" />
        </div>
      </div>

      <!-- Ladefehler: nicht fälschlich den Leerzustand zeigen -->
      <BaseErrorState
        v-else-if="loadError && expensesStore.expenses.length === 0"
        :retrying="reloading"
        @retry="reload"
      />

      <!-- Expense-Einträge -->
      <ul v-if="expensesStore.expenses.length > 0" class="expense-items">
        <li
          v-for="expense in expensesStore.expenses"
          :key="expense.id"
          class="expense-item"
        >
          <div
            class="expense-item__main"
            role="button"
            tabindex="0"
            @click="openEditDialog(expense)"
            @keydown.enter.prevent="openEditDialog(expense)"
            @keydown.space.prevent="openEditDialog(expense)"
          >
            <span class="expense-item__emoji">{{ categoryEmoji(expense.category) }}</span>
            <div class="expense-item__body">
              <div class="expense-item__title-line">
                <span class="expense-item__desc">{{ expense.description }}</span>
                <span class="expense-item__amount">{{ formatRappen(expense.amount_rappen) }}</span>
              </div>
              <div class="expense-item__meta">
                <BaseAvatar
                  v-if="expense.paid_by_user_id"
                  :name="resolveUserName(expense.paid_by_user_id)"
                  :user-id="expense.paid_by_user_id"
                  size="sm"
                />
                <span>{{ resolveUserName(expense.paid_by_user_id) }}</span>
                <span class="expense-item__split-badge">{{ splitLabel(expense) }}</span>
              </div>
            </div>
          </div>
          <button
            class="action-btn action-btn--danger tap-target"
            :disabled="isPending(`expense-${expense.id}`)"
            @click.stop="handleDeleteExpense(expense.id)"
            :title="$t('common.delete')"
            :aria-label="$t('expenses.deleteLabel', { name: expense.description })"
          >
            <PhX :size="16" />
          </button>
        </li>
      </ul>

      <BaseButton
        v-if="expensesStore.hasMore && expensesStore.expenses.length > 0"
        variant="ghost"
        size="sm"
        class="load-more"
        :loading="isPending('more-expenses')"
        @click="loadMoreExpenses"
      >
        {{ $t('expenses.loadMore') }}
      </BaseButton>

      <!-- Empty State -->
      <div
        v-if="!expensesStore.loading && !reloading && !loadError && expensesStore.expenses.length === 0"
        class="expenses-empty"
      >
        <p class="section-sub">{{ $t('expenses.emptyTitle') }}</p>
        <BaseButton variant="secondary" size="sm" @click="openAddDialog">
          {{ $t('expenses.addExpense') }}
        </BaseButton>
      </div>
    </BaseCard>

    <!-- ══════════════ 5. Salden & Ausgleich ══════════════ -->
    <BalanceSummary />

    <!-- ══════════════ 6. Settlements ══════════════ -->
    <BaseCard v-if="settlementsStore.loading && settlementsStore.settlements.length === 0">
      <div class="skeleton-list">
        <div class="skeleton-row" v-for="n in 2" :key="n">
          <BaseSkeleton width="22px" height="22px" rounded />
          <BaseSkeleton width="60%" height="14px" />
          <BaseSkeleton width="80px" height="14px" />
        </div>
      </div>
    </BaseCard>

    <BaseCard v-if="settlementsStore.settlements.length > 0">
      <h2 class="section-title">{{ $t('settlements.title') }}</h2>
      <ul class="settlement-list">
        <li
          v-for="s in settlementsStore.settlements"
          :key="s.id"
          class="settlement-item"
        >
          <div class="settlement-item__main">
            <div class="settlement-item__flow">
              <BaseAvatar :name="resolveUserName(s.from_user_id)" :user-id="s.from_user_id" size="sm" />
              <strong>{{ resolveUserName(s.from_user_id) }}</strong>
              →
              <BaseAvatar :name="resolveUserName(s.to_user_id)" :user-id="s.to_user_id" size="sm" />
              <strong>{{ resolveUserName(s.to_user_id) }}</strong>
            </div>
            <span class="settlement-item__amount">{{ formatRappen(s.amount_rappen) }}</span>
          </div>
          <div class="settlement-item__meta">
            <span>{{ formatDate(s.settled_date) }}</span>
            <span v-if="s.created_by_user_id">
              {{ $t('settlements.createdBy', { name: resolveUserName(s.created_by_user_id) }) }}
            </span>
            <span v-if="s.note" class="settlement-item__note">{{ s.note }}</span>
          </div>
          <button
            class="action-btn action-btn--danger tap-target"
            :disabled="isPending(`settlement-${s.id}`)"
            @click="handleDeleteSettlement(s.id)"
            :title="$t('common.delete')"
            :aria-label="$t('settlements.deleteLabel')"
          >
            <PhX :size="16" />
          </button>
        </li>
      </ul>
      <BaseButton
        v-if="settlementsStore.hasMore"
        variant="ghost"
        size="sm"
        class="load-more"
        :loading="isPending('more-settlements')"
        @click="loadMoreSettlements"
      >
        {{ $t('settlements.loadMore') }}
      </BaseButton>
    </BaseCard>

    <!-- ══════════════ 7. Verlauf gelöschter Einträge ══════════════ -->
    <FinanceHistory />

    <!-- ══════════════ Expense Dialog ══════════════ -->
    <ExpenseFormDialog
      v-model="showDialog"
      :expense="editingExpense"
    />
  
    <!-- Rechnung buchen: Zahler bestätigen -->
    <BaseDialog
      :open="!!bookDialogBill"
      :title="$t('finance.bookBillTitle', { name: bookDialogBill?.name ?? '' })"
      @close="bookDialogId = null"
    >
      <div class="form-field">
        <p v-if="bookMissingPayer" class="book-hint" role="note">{{ $t('finance.noDefaultPayerHint') }}</p>
        <label class="form-label" for="book-payer">{{ $t('finance.paidBy') }}</label>
        <select id="book-payer" v-model="bookPayerId" class="book-select" :aria-invalid="!bookPayerId">
          <option v-if="!bookPayerId" value="" disabled>{{ $t('finance.choosePayer') }}</option>
          <option v-for="m in expensesStore.members" :key="m.id" :value="m.id">
            {{ m.display_name }}
          </option>
        </select>
        <label class="form-label" for="book-month">{{ $t('finance.bookMonth') }}</label>
        <select id="book-month" v-model="bookMonth" class="book-select">
          <option v-if="!bookMonth" value="" disabled>{{ $t(bookMonthOptions.every(opt => opt.booked) ? 'finance.allMonthsBooked' : 'finance.chooseMonth') }}</option>
          <option v-for="opt in bookMonthOptions" :key="opt.value" :value="opt.value" :disabled="opt.booked">{{ opt.label }}</option>
        </select>
        <fieldset class="booking-participants">
          <legend class="form-label">{{ $t('finance.bookBillHint', { amount: bookDialogBill ? formatRappen(bookDialogBill.amount_rappen) : '' }) }}</legend>
          <label v-for="member in expensesStore.members" :key="member.id" class="booking-participant">
            <input v-model="bookParticipantIds" type="checkbox" :value="member.id" />
            {{ member.display_name }}
          </label>
        </fieldset>
      </div>
      <template #footer>
        <BaseButton variant="secondary" @click="bookDialogId = null">{{ $t('common.cancel') }}</BaseButton>
        <BaseButton
          :disabled="!canBook"
          :loading="!!bookDialogBill && isPending(`bill-${bookDialogBill.id}`)"
          @click="confirmBookBill"
        >
          {{ $t('finance.book') }}
        </BaseButton>
      </template>
    </BaseDialog>

    <!-- Bereits ausgeglichene Ausgabe löschen: Salden ändern sich nachträglich (PD-F2) -->
    <BaseDialog
      :open="!!retroDeleteExpense"
      :title="$t('expenses.deleteRetroTitle')"
      danger
      @close="retroDeleteExpense = null"
    >
      <p class="section-sub">{{ $t('expenses.retroWarning') }}</p>
      <template #footer>
        <BaseButton variant="secondary" @click="retroDeleteExpense = null">{{ $t('common.cancel') }}</BaseButton>
        <BaseButton variant="danger" @click="retroDeleteExpense && handleDeleteExpense(retroDeleteExpense.id, true)">
          {{ $t('expenses.deleteAnyway') }}
        </BaseButton>
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.view-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* ── Budget-Kopfkarte ── */
.budget-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.budget-card__label {
  font-size: var(--text-sm);
  color: var(--sub);
  font-weight: var(--font-weight-medium);
}

.budget-card__amount {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--font-weight-bold);
  color: var(--ok);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-align: left;
  line-height: var(--line-height-tight);
}

.budget-card__amount--danger {
  color: var(--color-danger);
}

.budget-card__amount--muted {
  color: var(--sub);
  cursor: default;
}

.budget-card__sub {
  font-size: var(--text-sm);
  color: var(--sub);
}

.budget-card__set-link {
  background: none;
  border: none;
  padding: 0;
  margin-top: var(--space-1);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--p1);
  cursor: pointer;
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.budget-card__set-link:hover {
  color: var(--acc);
}

/* Progress Bar */
.progress-bar {
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--chip);
  overflow: hidden;
  margin: var(--space-1) 0;
}

.progress-bar__fill {
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--ok);
  transition: width var(--transition-normal);
}

.progress-bar__fill--danger {
  background: var(--color-danger);
}

/* Budget Inline Edit */
.budget-edit {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.budget-edit__input {
  flex: 1;
  max-width: 160px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  font-family: var(--font-family);
  font-size: var(--text-base);
  color: var(--ink);
  background: var(--card);
}

.budget-edit__input--error {
  border-color: var(--color-danger);
}

.budget-edit__error {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-danger);
}

.budget-edit__input:focus {
  outline: none;
  border-color: var(--p1);
  box-shadow: 0 0 0 3px var(--chip);
}

/* ── Kategorie-Chips ── */
.category-scroll {
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}

.category-scroll::-webkit-scrollbar {
  display: none;
}

.category-scroll__inner {
  display: flex;
  gap: var(--space-2);
  padding: 0 var(--space-1);
}

.cat-chip {
  scroll-snap-align: start;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  background: var(--chip);
  border-radius: var(--radius-full);
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-xs);
  color: var(--ink);
  white-space: nowrap;
  font-weight: var(--font-weight-medium);
}

/* ── Section Title ── */
.section-title {
  margin: 0 0 var(--space-3) 0;
  font-family: var(--font-display);
  font-size: var(--text-title-card);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
}

.section-sub {
  margin: var(--space-2) 0 0 0;
  font-size: var(--text-sm);
  color: var(--sub);
}

/* Leerzustand mit Aktion */
.expenses-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.load-more {
  margin-top: var(--space-2);
}

.book-hint {
  margin: 0 0 var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--color-warning-soft);
  border-radius: var(--radius-sm);
  color: var(--color-warning-strong);
  font-size: var(--text-sm);
}

/* ── Bills ── */
.form-label {
  display: block;
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
}

.book-select {
  width: 100%;
  min-height: var(--touch-target);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  font-family: inherit;
  font-size: var(--text-base);
  color: var(--ink);
  background: var(--card);
  margin: var(--space-1) 0 var(--space-2);
}

.bills-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.bill-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--card);
  transition: background var(--transition-fast);
}

.bill-row--next {
  background: var(--acc-soft);
}

.bill-row__info {
  display: flex;
  flex-direction: column;
  gap: var(--space-0-5);
  min-width: 0;
}

.bill-row__name {
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bill-row__meta {
  font-size: var(--text-sm);
  color: var(--sub);
}

.bill-row__action {
  flex-shrink: 0;
}

.booking-participants {
  border: 0;
  margin: var(--space-2) 0 0;
  padding: 0;
}

.booking-participant {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 44px;
  overflow-wrap: anywhere;
}

.bill-badge {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--badge-padding);
  font-size: var(--text-badge);
  font-weight: var(--font-weight-semibold);
  color: var(--color-success-strong);
  background: var(--chip);
  border-radius: var(--radius-full);
  white-space: nowrap;
}

/* ── Expenses Header ── */
.expenses-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.expenses-header .section-title {
  margin: 0;
}

/* ── Expense Items ── */
.expense-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.expense-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--line);
}

.expense-item:last-child {
  border-bottom: none;
}

.expense-item__main {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  flex: 1;
  min-width: 0;
  cursor: pointer;
  -webkit-user-select: none;
  user-select: none;
}

.expense-item__emoji {
  font-size: var(--text-lg);
  line-height: var(--line-height-none);
  flex-shrink: 0;
  margin-top: var(--space-0-5);
}

.expense-item__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-0-5);
  flex: 1;
  min-width: 0;
}

.expense-item__title-line {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-2);
}

.expense-item__desc {
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.expense-item__amount {
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
  white-space: nowrap;
  flex-shrink: 0;
}

.expense-item__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-sm);
  color: var(--sub);
  margin-top: var(--space-0-5);
}

.expense-item__split-badge {
  display: inline-flex;
  align-items: center;
  padding: var(--badge-padding);
  font-size: var(--text-badge);
  background: var(--chip);
  border-radius: var(--radius-full);
  color: var(--sub);
  white-space: nowrap;
}

/* ── Settlements ── */
.settlement-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.settlement-item {
  /* Raster statt Flex-Zeile: lange Namen + Betrag + Meta passen sonst nicht auf 360 px */
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: var(--space-3);
  row-gap: var(--space-1);
  align-items: center;
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--chip);
  transition: background var(--transition-fast);
}

.settlement-item:hover {
  filter: brightness(0.97);
}

.settlement-item__main {
  grid-column: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-1) var(--space-2);
}

.settlement-item__flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  font-size: var(--text-sm);
  color: var(--ink);
  overflow-wrap: anywhere;
}

.settlement-item__amount {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--ok);
  white-space: nowrap;
}

.settlement-item__meta {
  grid-column: 1;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
  font-size: var(--text-xs);
  color: var(--sub);
}

.settlement-item > .action-btn {
  grid-column: 2;
  grid-row: 1 / span 2;
}

.settlement-item__note {
  font-style: italic;
}

/* ── Action Button ── */
.action-btn {
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: var(--text-sm);
  transition: background var(--transition-fast), color var(--transition-fast);
  background: transparent;
  color: var(--sub);
}

.action-btn--danger:hover {
  background: var(--color-danger);
  color: var(--color-on-danger);
}

/* ── Skeleton ── */
.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}

.skeleton-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
</style>
