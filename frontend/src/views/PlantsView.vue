<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlantsStore } from '../stores/plants'
import { useAuthStore } from '../stores/auth'
import { useSocket } from '../composables/useSocket'
import { useToast } from '../composables/useToast'
import { useAsyncAction } from '../composables/useAsyncAction'
import { useLoader } from '../composables/useLoader'
import { useHouseholdToday } from '../composables/useHouseholdToday'
import { formatDate } from '../utils/dates'
import { careTaskName, dueText, mergeCareNotes, plantCardCare } from '../utils/plantCare'
import type { AiPlantCareAdvice, Plant, PlantCareLog } from '../types'
import { PhCaretRight, PhCheck, PhPlant, PhPlus, PhDrop } from '@phosphor-icons/vue'
import AiPlantCareCard from '../components/AiPlantCareCard.vue'
import PlantPhotoAvatar from '../components/PlantPhotoAvatar.vue'
import BaseCard from '../components/ui/BaseCard.vue'
import BaseButton from '../components/ui/BaseButton.vue'
import BaseDialog from '../components/ui/BaseDialog.vue'
import BaseInput from '../components/ui/BaseInput.vue'
import BaseSkeleton from '../components/ui/BaseSkeleton.vue'
import BaseEmptyState from '../components/ui/BaseEmptyState.vue'
import BaseErrorState from '../components/ui/BaseErrorState.vue'
import PageHeader from '../components/ui/PageHeader.vue'

const plantsStore = usePlantsStore()
const authStore = useAuthStore()
const today = useHouseholdToday()
const { on, off, onReconnect, offReconnect } = useSocket()
const { notifyError } = useToast()
const { run, isPending } = useAsyncAction()
const { t } = useI18n()

// Pflanzen + Pflegestatus; scheitert das Laden der Pflanzen → Fehlerzustand statt Leerzustand
const { loadError, reloading, reload } = useLoader(() => Promise.all([
  plantsStore.fetchPlants(),
  plantsStore.fetchCareStatus(),
]))

// ── Lifecycle ──
onMounted(() => {
  reload()

  on('plant_created', handleSocketPlantCreated)
  on('plant_updated', handleSocketPlantUpdated)
  on('plant_deleted', handleSocketPlantDeleted)
  on('plant_care_logged', handleSocketCareLogged)
  onReconnect(handleReconnect)
})

onUnmounted(() => {
  off('plant_created', handleSocketPlantCreated)
  off('plant_updated', handleSocketPlantUpdated)
  off('plant_deleted', handleSocketPlantDeleted)
  off('plant_care_logged', handleSocketCareLogged)
  offReconnect(handleReconnect)
})

// ── Socket-Handlers ──
// (Pflegeaufgaben-Events werden global in App.vue verarbeitet)
function handleSocketPlantCreated(data: Plant) {
  plantsStore.handlePlantCreated(data)
  plantsStore.fetchCareStatus()
}

function handleSocketPlantUpdated(data: Plant) {
  plantsStore.handlePlantUpdated(data)
}

function handleSocketPlantDeleted(data: { id: string }) {
  plantsStore.handlePlantDeleted(data)
}

function handleSocketCareLogged(_data: PlantCareLog) {
  // Fälligkeiten haben sich verschoben → Server-Status neu laden
  plantsStore.fetchCareStatus()
}

function handleReconnect() {
  reload()
}

// Pflegestatus gescheitert: alter Status bleibt, Hinweis mit „Erneut versuchen“
const statusRetrying = ref(false)
async function retryCareStatus() {
  if (statusRetrying.value) return
  statusRetrying.value = true
  try {
    await plantsStore.fetchCareStatus()
  } finally {
    statusRetrying.value = false
  }
}

// Haushaltswechsel: Daten des neuen Haushalts laden (App.vue hat den Store geleert)
watch(() => authStore.currentHouseholdId, (id) => {
  if (!id) return
  reload()
})

const plantCards = computed(() => {
  const byId = new Map(plantsStore.careStatus.map(s => [s.plant_id, plantCardCare(s.tasks, today.value)]))
  return plantsStore.plants.map(plant => ({ plant, care: byId.get(plant.id) }))
})
const anyWaterDue = computed(() => plantCards.value.some(({ care }) => care?.waterDue))
const wateringOne = computed(() => plantCards.value.some(({ plant }) => isPending(`water-${plant.id}`)))

// ── Aktionen ──
// Kein Undo: das Backend kann Pflege-Log-Einträge nicht löschen.
function handleWater(plant: Plant) {
  return run(() => plantsStore.waterPlant(plant.id), {
    key: `water-${plant.id}`,
    // Heute schon gegossen (auch von jemand anderem) → kein zweiter Eintrag (CASA-29)
    success: (logs) => (logs.length > 0
      ? t('plants.wateredToast', { name: plant.name })
      : t('plants.alreadyDoneToday')),
    error: t('plants.careError'),
  })
}

function handleWaterAll() {
  return run<PlantCareLog[] | undefined>(() => plantsStore.waterAll(), {
    key: 'water-all',
    success: (logs) => (logs && logs.length > 0 ? t('plants.waterAllDone') : t('plants.waterAllNone')),
    error: t('plants.careError'),
  })
}

// ── Add Plant Dialog ──
const showAddDialog = ref(false)
const formName = ref('')
const formSpecies = ref('')
const formLocation = ref('')
const formNotes = ref('')
const formAddWaterTask = ref(true)
const formSaving = computed(() => isPending('create'))
// Übernommener KI-Vorschlag: wird erst beim Speichern der Pflanze angelegt
const formAdvice = ref<AiPlantCareAdvice | null>(null)
// In der Vorschau angehakte Aufgaben (PD-P5)
const formAdviceSelected = ref<string[] | null>(null)

function openAddDialog() {
  formName.value = ''
  formSpecies.value = ''
  formLocation.value = ''
  formNotes.value = ''
  formAddWaterTask.value = true
  formAdvice.value = null
  formAdviceSelected.value = null
  showAddDialog.value = true
}

function adoptAdvice(advice: AiPlantCareAdvice, selected: string[]) {
  formAdvice.value = advice
  formAdviceSelected.value = selected
  if (!formSpecies.value.trim() && advice.botanical_name) formSpecies.value = advice.botanical_name.slice(0, 80)
}

function closeAddDialog() {
  showAddDialog.value = false
}

async function handleCreatePlant() {
  const name = formName.value.trim()
  if (!name) return

  const ok = await run(async () => {
    const created = await plantsStore.createPlant({
      name,
      species: formSpecies.value.trim() || undefined,
      location: formLocation.value.trim() || undefined,
      notes: formNotes.value.trim() || undefined,
      care_notes: formAdvice.value ? mergeCareNotes(null, formAdvice.value.care_notes) || undefined : undefined,
    })
    // Folgeschritte: Pflanze ist angelegt, Fehler hier nur melden
    if (created && formAdvice.value) {
      try {
        await plantsStore.applyAdviceTasks(created.id, formAdvice.value, formAdviceSelected.value)
      } catch (err) {
        notifyError(t('ai.plant.applyError'), err)
      }
    } else if (created && formAddWaterTask.value) {
      try {
        await plantsStore.createCareTask(created.id, { care_type: 'water' })
      } catch (err) {
        notifyError(t('plants.careError'), err)
      }
    }
  }, { key: 'create', success: t('plants.created'), error: t('plants.createError') })
  if (ok) showAddDialog.value = false
}

// ── Delete Plant ──
const deletingPlantId = ref<string | null>(null)

async function handleDelete() {
  const id = deletingPlantId.value
  if (!id) return
  const ok = await run(() => plantsStore.removePlant(id), {
    key: 'delete',
    success: t('plants.deleted'),
    error: t('plants.deleteError'),
  })
  if (ok) deletingPlantId.value = null
}

</script>

<template>
  <div class="view-page view-page--fab">
    <PageHeader :title="$t('plants.title')" />

    <!-- Loading -->
    <div v-if="plantsStore.loading && plantsStore.plants.length === 0" class="skeleton-list">
      <div class="skeleton-row" v-for="n in 3" :key="n">
        <BaseSkeleton width="40px" height="40px" rounded />
        <div style="flex: 1; display: flex; flex-direction: column; gap: var(--space-1);">
          <BaseSkeleton :width="['75%', '60%', '85%'][n - 1]" height="16px" />
          <BaseSkeleton width="40%" height="12px" />
        </div>
      </div>
    </div>

    <!-- Ladefehler (vor dem Leerzustand, sonst wirkt es wie Datenverlust) -->
    <BaseErrorState
      v-else-if="loadError && plantsStore.plants.length === 0"
      :retrying="reloading"
      @retry="reload"
    />

    <!-- Empty State -->
    <BaseEmptyState
      v-else-if="plantsStore.plants.length === 0"
      :icon="PhPlant"
      :title="$t('plants.emptyState')"
      :subtitle="$t('plants.emptyStateHint')"
    >
      <template #action>
        <BaseButton variant="primary" size="sm" @click="openAddDialog">
          {{ $t('plants.addPlant') }}
        </BaseButton>
      </template>
    </BaseEmptyState>

    <template v-else>
      <!-- Pflegestatus nicht geladen: bisherigen Stand behalten, Hinweis zeigen -->
      <BaseErrorState
        v-if="plantsStore.careStatusError"
        :message="$t('plants.statusLoadError')"
        :retrying="statusRetrying"
        @retry="retryCareStatus"
      />

      <!-- ═══ Alle fälligen giessen ═══ -->
      <section v-if="anyWaterDue || isPending('water-all')" class="section">
        <BaseCard>
          <h2 class="card-title">{{ $t('plants.overviewToday') }}</h2>
          <BaseButton
            variant="primary"
            size="sm"
            class="water-all-btn"
            :loading="isPending('water-all')"
            :disabled="wateringOne"
            @click="handleWaterAll"
          >
            <PhDrop :size="20" weight="bold" />
            {{ $t('plants.waterAll') }}
          </BaseButton>
        </BaseCard>
      </section>

      <!-- ═══ Pflanzen-Karten ═══ -->
      <section class="section">
        <article
          v-for="{ plant, care } in plantCards"
          :key="plant.id"
          class="plant-card"
          :aria-label="plant.name"
        >
          <RouterLink :to="`/plants/${plant.id}`" class="plant-card__header" :aria-label="plant.name">
            <PlantPhotoAvatar :photo-file-id="plant.photo_file_id" :plant-name="plant.name" size="sm" />
            <div class="plant-card__title">
              <h2 class="plant-card__name">{{ plant.name }}</h2>
              <span v-if="plant.species || plant.location" class="plant-card__details">
                {{ [plant.species, plant.location].filter(Boolean).join(' · ') }}
              </span>
            </div>
            <PhCaretRight :size="18" aria-hidden="true" />
          </RouterLink>

          <ul v-if="care?.visibleTasks.length" class="plant-card__tasks">
            <li v-for="task in care.visibleTasks" :key="task.task_id" class="plant-card__task">
              <span>{{ careTaskName(task, t) }}</span>
              <span v-if="task.last_done_at === today" class="plant-card__done">{{ $t('plants.doneToday') }}</span>
              <span v-else-if="task.next_due_at <= today" class="due-badge"
                :class="task.next_due_at < today ? 'due-badge--overdue' : 'due-badge--today'">
                {{ dueText(task.next_due_at, t, today) }}
              </span>
              <time v-if="task.next_due_at > today || task.last_done_at === today" :datetime="task.next_due_at">
                {{ $t('plants.nextCareDate', { date: formatDate(task.next_due_at) }) }}
              </time>
            </li>
          </ul>
          <div v-else-if="care" class="plant-card__next--empty">
            {{ $t('plants.noTasksShort') }}
          </div>

          <div class="plant-card__actions">
            <button
              class="plant-card__delete tap-target"
              @click="deletingPlantId = plant.id"
              :aria-label="$t('plants.deleteNamed', { name: plant.name })"
            >
              {{ $t('common.delete') }}
            </button>
            <BaseButton
              v-if="care?.hasWater"
              :variant="care.waterDue ? 'primary' : 'secondary'"
              size="sm"
              :loading="isPending(`water-${plant.id}`)"
              :disabled="care.wateredToday || isPending('water-all')"
              @click="handleWater(plant)"
            >
              <PhCheck v-if="care.wateredToday" :size="20" weight="bold" aria-hidden="true" />
              <PhDrop v-else :size="20" weight="bold" aria-hidden="true" />
              <template v-if="care.wateredToday">{{ $t('plants.wateredToday') }}</template>
              <template v-else-if="care.openWaterCount > 1">{{ $t('plants.recordWaterTasks', { n: care.openWaterCount }) }}</template>
              <template v-else>{{ $t('plants.watered') }}</template>
            </BaseButton>
          </div>
        </article>
      </section>
    </template>

    <!-- FAB: Add Plant -->
    <button class="fab" @click="openAddDialog" :aria-label="$t('plants.addPlant')">
      <PhPlus :size="24" weight="bold" />
    </button>

    <!-- Add Plant Dialog -->
    <BaseDialog :open="showAddDialog" :title="$t('plants.addPlant')" @close="closeAddDialog">
      <form id="plant-add-form" class="dialog-form" @submit.prevent="handleCreatePlant">
        <BaseInput v-model="formName" :label="$t('plants.name')" :placeholder="$t('plants.name')" />
        <BaseInput v-model="formSpecies" :label="$t('plants.species')" :placeholder="$t('plants.speciesPlaceholder')" />
        <BaseInput v-model="formLocation" :label="$t('plants.location')" :placeholder="$t('plants.locationPlaceholder')" />
        <BaseInput v-model="formNotes" :label="$t('plants.notes')" :placeholder="$t('plants.notes')" />
        <label v-if="!formAdvice" class="checkbox-row">
          <input v-model="formAddWaterTask" type="checkbox" />
          <span>{{ $t('plants.addWaterTask') }}</span>
        </label>
        <AiPlantCareCard
          v-if="showAddDialog"
          :plant-name="formSpecies.trim() || formName.trim()"
          :location="formLocation"
          :apply-label="$t('ai.plant.applyToForm')"
          :done="!!formAdvice"
          @apply="adoptAdvice"
        />
        <p v-if="formAdvice" class="form-hint">{{ $t('ai.plant.adoptedForm') }}</p>
      </form>
      <template #footer>
        <div class="dialog-actions">
          <BaseButton variant="ghost" @click="closeAddDialog">
            {{ $t('common.cancel') }}
          </BaseButton>
          <BaseButton
            variant="primary"
            type="submit"
            form="plant-add-form"
            :disabled="!formName.trim() || formSaving"
            :loading="formSaving"
          >
            {{ $t('common.save') }}
          </BaseButton>
        </div>
      </template>
    </BaseDialog>

    <!-- Delete Confirm Dialog -->
    <BaseDialog :open="!!deletingPlantId" :title="$t('plants.deleteConfirm')" danger @close="deletingPlantId = null">
      <p class="delete-hint">{{ $t('plants.deleteHint') }}</p>
      <template #footer>
        <div class="dialog-actions">
          <BaseButton variant="ghost" @click="deletingPlantId = null">
            {{ $t('common.cancel') }}
          </BaseButton>
          <BaseButton
            variant="danger"
            :loading="isPending('delete')"
            :disabled="isPending('delete')"
            @click="handleDelete"
          >
            {{ $t('common.delete') }}
          </BaseButton>
        </div>
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.section {
  margin-bottom: var(--space-4);
}

.card-title {
  font-family: var(--font-display);
  font-size: var(--text-title-card);
  font-weight: var(--font-weight-semibold);
  margin: 0 0 var(--space-3) 0;
  color: var(--ink);
}

.water-all-btn {
  width: 100%;
}

/* ── Plant Cards ── */
.plant-card {
  background: var(--card);
  border-radius: var(--radius-card);
  padding: var(--space-4);
  margin-bottom: var(--space-3);
  box-shadow: var(--shadow-card);
}

.plant-card__header:focus-visible {
  outline: 2px solid var(--acc);
  outline-offset: 2px;
}

.plant-card__header:hover .plant-card__name {
  text-decoration: underline;
}

.plant-card__header {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 44px;
  color: var(--sub);
  text-decoration: none;
  border-radius: var(--radius-sm);
}

.plant-card__title {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.plant-card__name {
  margin: 0;
  font-size: var(--text-title-card);
  font-weight: var(--font-weight-semibold);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-display);
}

.plant-card__details {
  font-size: var(--text-sm);
  color: var(--sub);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plant-card__tasks, .plant-card__next--empty {
  margin: var(--space-2) 0 0;
  padding: 0;
  font-size: var(--text-sm);
  color: var(--sub);
}

.plant-card__tasks {
  display: grid;
  gap: var(--space-2);
  list-style: none;
}

.plant-card__task {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  overflow-wrap: anywhere;
}

.plant-card__task > :first-child {
  color: var(--ink);
  font-weight: var(--font-weight-semibold);
}

.plant-card__done {
  color: var(--color-success-strong);
}

.plant-card__next--empty {
  font-style: italic;
}

.plant-card__actions {
  margin-top: var(--space-3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.plant-card__delete {
  font-size: var(--text-xs);
  color: var(--color-danger);
  background: none;
  border: none;
  cursor: pointer;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
}

.plant-card__delete:hover {
  background: var(--chip);
}

/* ── Due Badges ── */
.due-badge {
  flex-shrink: 0;
  font-size: var(--text-badge);
  font-weight: var(--font-weight-semibold);
  padding: var(--badge-padding);
  border-radius: var(--radius-full);
}

.due-badge--overdue {
  background: var(--color-danger);
  color: var(--color-on-danger);
}

.due-badge--today {
  background: var(--color-warning-soft);
  color: var(--color-warning-strong);
}

/* ── FAB ── */
.view-page--fab {
  /* Platz, damit der FAB die letzte Karte (Löschen-Button) nicht verdeckt */
  padding-bottom: calc(var(--fab-size) + var(--space-6));
}

.fab {
  position: fixed;
  bottom: var(--fab-bottom);
  right: var(--space-4);
  width: var(--fab-size);
  height: var(--fab-size);
  border-radius: var(--radius-full);
  background: var(--acc);
  color: var(--color-on-accent);
  border: none;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-overlay);
  cursor: pointer;
  z-index: var(--z-fab);
  transition: transform var(--transition-fast);
}

.fab:active {
  transform: scale(0.92);
}

/* ── Dialog Form ── */
.dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.form-hint {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.checkbox-row {
  display: flex;
  align-items: center;
  min-height: var(--touch-target); /* ganze Zeile ist Tap-Ziel der Checkbox */
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--ink);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.delete-hint {
  font-size: var(--text-sm);
  color: var(--sub);
  margin: 0;
}

/* ── Skeleton ── */
.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.skeleton-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
</style>
