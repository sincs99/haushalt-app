import { describe, it, expect } from 'vitest'
import {
  adviceKey, adviceTasks, careTaskName, dueText, mergeCareNotes, plantCardCare, planAdvice, planItems, selectPlan,
} from '../plantCare'
import type { PlantCareStatusTask } from '../../types'

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key

const TODAY = '2024-03-10'

describe('plantCare utils', () => {
  it('dueText uses the household calendar day, including daylight saving boundaries', () => {
    expect(dueText('2024-03-01', t, TODAY)).toBe('plants.overdue')
    expect(dueText('2024-03-10', t, TODAY)).toBe('plants.dueToday')
    expect(dueText('2024-03-13', t, TODAY)).toBe('plants.dueIn:{"n":3}')
    expect(dueText('2024-04-01', t, '2024-03-30')).toBe('plants.dueIn:{"n":2}')
  })

  it('careTaskName prefers the label over the localized care type', () => {
    expect(careTaskName({ care_type: 'water', label: null }, t)).toBe('plants.careTypes.water')
    expect(careTaskName({ care_type: 'other', label: ' Blätter abwischen ' }, t)).toBe('Blätter abwischen')
    expect(careTaskName({ care_type: 'mist', label: '  ' }, t)).toBe('plants.careTypes.mist')
  })

  it('shows remaining care and the new due date for completed watering together', () => {
    const fertilize: PlantCareStatusTask = {
      task_id: 'f', care_type: 'fertilize', label: null, interval_days: 30,
      next_due_at: '2024-03-08', last_done_at: null, due_today: false, overdue: true,
    }
    const watered: PlantCareStatusTask = {
      ...fertilize, task_id: 'w', care_type: 'water', interval_days: 7,
      next_due_at: '2024-03-17', last_done_at: TODAY, overdue: false,
    }
    const repot: PlantCareStatusTask = { ...fertilize, task_id: 'r', care_type: 'repot', next_due_at: '2024-10-10', overdue: false }
    expect(plantCardCare([fertilize, watered, repot], TODAY)).toEqual({
      visibleTasks: [fertilize, watered], hasWater: true, openWaterCount: 0, waterDue: false, wateredToday: true,
    })
    // A second watering task has become due since the server calculated its flags.
    const secondWater = { ...watered, task_id: 'w2', last_done_at: null, next_due_at: TODAY }
    const care = plantCardCare([fertilize, secondWater, watered], TODAY)
    expect(care.waterDue).toBe(true)
    expect(care.wateredToday).toBe(false)
    expect(care.openWaterCount).toBe(1)
    // Both watering tasks are affected by the plant action even when neither is due.
    const early = plantCardCare([secondWater, watered], '2024-03-09')
    expect(early.visibleTasks).toEqual([secondWater, watered])
    expect(early.openWaterCount).toBe(2)
    expect(plantCardCare([watered, repot], '2024-03-11').visibleTasks).toEqual([watered])
    expect(plantCardCare([], TODAY)).toEqual({
      visibleTasks: [], hasWater: false, openWaterCount: 0, waterDue: false, wateredToday: false,
    })
  })
})

describe('KI-Pflegevorschlag → Pflegeaufgaben', () => {
  const advice = {
    watering_interval_days: 7,
    fertilizing_interval_days: 30,
    repotting_interval_months: 24,
  }

  it('adviceTasks maps intervals and converts repotting months to days', () => {
    expect(adviceTasks(advice)).toEqual([
      { care_type: 'water', interval_days: 7 },
      { care_type: 'fertilize', interval_days: 30 },
      { care_type: 'repot', interval_days: 720 },
    ])
  })

  it('adviceTasks skips null intervals', () => {
    expect(adviceTasks({ ...advice, fertilizing_interval_days: null, repotting_interval_months: null }))
      .toEqual([{ care_type: 'water', interval_days: 7 }])
  })

  it('adviceTasks drops out-of-range intervals instead of sending them', () => {
    expect(adviceTasks({ watering_interval_days: 0, fertilizing_interval_days: null, repotting_interval_months: 122 }))
      .toEqual([])
  })

  it('planAdvice creates missing tasks and updates changed intervals only', () => {
    const existing = [
      { id: 'w', care_type: 'water' as const, label: null, interval_days: 10 },
      { id: 'f', care_type: 'fertilize' as const, label: null, interval_days: 30 },
    ]
    expect(planAdvice(advice, existing)).toEqual({
      create: [{ care_type: 'repot', interval_days: 720 }],
      update: [{ id: 'w', care_type: 'water', from: 10, interval_days: 7 }],
    })
  })

  it('selectPlan übernimmt nur angehakte Einträge (PD-P5)', () => {
    const existing = [{ id: 'w', care_type: 'water' as const, label: null, interval_days: 10 }]
    const plan = planAdvice(advice, existing)
    expect(planItems(plan).map(adviceKey)).toEqual(['update:w', 'create:fertilize', 'create:repot'])
    expect(selectPlan(plan, null)).toEqual(plan)
    expect(selectPlan(plan, ['create:repot'])).toEqual({
      create: [{ care_type: 'repot', interval_days: 720 }],
      update: [],
    })
    // Alte Auswahl, Aufgabe inzwischen ersetzt → nichts Unerwartetes übernehmen
    expect(selectPlan(planAdvice(advice, [{ ...existing[0], id: 'neu' }]), ['update:w']).update).toEqual([])
  })

  it('planAdvice leaves labelled custom tasks alone', () => {
    const existing = [{ id: 'x', care_type: 'water' as const, label: 'Tauchbad', interval_days: 14 }]
    const plan = planAdvice({ ...advice, fertilizing_interval_days: null, repotting_interval_months: null }, existing)
    expect(plan.update).toEqual([])
    expect(plan.create).toEqual([{ care_type: 'water', interval_days: 7 }])
  })

  it('mergeCareNotes appends, never overwrites, and is idempotent', () => {
    expect(mergeCareNotes(null, ' Hell stellen. ')).toBe('Hell stellen.')
    expect(mergeCareNotes('Eigene Notiz', 'Hell stellen.')).toBe('Eigene Notiz\n\nHell stellen.')
    expect(mergeCareNotes('Eigene Notiz\n\nHell stellen.', 'Hell stellen.')).toBe('Eigene Notiz\n\nHell stellen.')
    expect(mergeCareNotes('Alt', '   ')).toBe('Alt')
    expect(mergeCareNotes('a'.repeat(1990), 'b'.repeat(100))).toHaveLength(2000)
  })
})
