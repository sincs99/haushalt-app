import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { Plant, PlantCareLog, PlantCareStatus, PlantCareTask } from '../../types'
import { deferred } from './helpers'

const { repo, householdRepo, auth } = vi.hoisted(() => ({
  repo: {
    fetchAll: vi.fn(),
    fetchOne: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    fetchCareStatus: vi.fn(),
    waterAll: vi.fn(),
    fetchCareTasks: vi.fn(),
    createCareTask: vi.fn(),
    updateCareTask: vi.fn(),
    completeCareTask: vi.fn(),
    removeCareTask: vi.fn(),
    fetchCareLog: vi.fn(),
  },
  householdRepo: { fetchMembers: vi.fn() },
  auth: { currentHouseholdId: 'h1' as string | null, currentHousehold: { timezone: 'Europe/Zurich' }, user: { id: 'u1' } },
}))

vi.mock('../auth', () => ({ useAuthStore: () => auth }))
vi.mock('../../repositories/plantsRepository', () => ({
  createOnlinePlantsRepository: () => repo,
}))
vi.mock('../../repositories/householdsRepository', () => ({
  createOnlineHouseholdsRepository: () => householdRepo,
}))

import { usePlantsStore } from '../plants'

const TODAY = '2024-03-10'

function plant(over: Partial<Plant> = {}): Plant {
  return {
    id: 'p1',
    household_id: 'h1',
    name: 'Monstera',
    species: null,
    location: null,
    notes: null,
    care_notes: null,
    photo_file_id: null,
    created_at: '2024-01-01T00:00:00Z',
    ...over,
  }
}

function task(over: Partial<PlantCareTask> = {}): PlantCareTask {
  return {
    id: 't1',
    household_id: 'h1',
    plant_id: 'p1',
    care_type: 'water',
    label: null,
    interval_days: 7,
    next_due_at: '2024-03-08',
    last_done_at: null,
    notified_at: null,
    created_at: '2024-01-01T00:00:00Z',
    ...over,
  }
}

function log(over: Partial<PlantCareLog> = {}): PlantCareLog {
  return {
    id: 'l1',
    household_id: 'h1',
    plant_id: 'p1',
    care_task_id: 't1',
    care_type: 'water',
    label: null,
    done_at: '2024-03-10T08:00:00Z',
    done_by_user_id: 'u1',
    note: null,
    ...over,
  }
}

function status(over: Partial<PlantCareStatus> = {}): PlantCareStatus {
  return {
    plant_id: 'p1',
    plant_name: 'Monstera',
    species: null,
    location: null,
    photo_file_id: null,
    tasks: [{
      task_id: 't1', care_type: 'water', label: null, interval_days: 7,
      next_due_at: '2024-03-08', last_done_at: null, due_today: false, overdue: true,
    }],
    due_today: false,
    overdue: true,
    ...over,
  }
}

describe('plants store', () => {
  it.each(['switch', 'socket'])('care deletion rollback preserves a concurrent %s change', async change => {
    const store = usePlantsStore()
    repo.fetchCareTasks.mockResolvedValueOnce([task()])
    await store.fetchCareTasks('p1')
    store.careStatus = [status()]
    const response = deferred<void>()
    repo.removeCareTask.mockReturnValue(response.promise)
    const removal = store.removeCareTask('p1', 't1')
    if (change === 'switch') {
      store.reset()
      auth.currentHouseholdId = 'h2'
      repo.fetchCareTasks.mockResolvedValueOnce([task({ id: 'b', plant_id: 'p2', household_id: 'h2' })])
      await store.fetchCareTasks('p2')
    } else store.handleCareTaskCreated(task({ id: 'new' }))
    const rejected = expect(removal).rejects.toThrow('late failure')
    response.reject(new Error('late failure'))
    await rejected
    expect(store.careTasks.map(item => item.id)).toEqual(change === 'switch' ? ['b'] : ['new', 't1'])
    if (change === 'socket') expect(store.careStatus[0].tasks.map(item => item.task_id)).toEqual(['new', 't1'])
  })

  it('discards late plant lists after a household reset', async () => {
    const response = deferred<Plant[]>()
    repo.fetchAll.mockReturnValueOnce(response.promise)
    const store = usePlantsStore()
    const loading = store.fetchPlants()
    store.reset()
    auth.currentHouseholdId = 'h2'
    response.resolve([plant()])
    await loading
    expect(store.plants).toEqual([])
    expect(store.loading).toBe(false)
  })

  it('keeps a late care completion failure from restoring another plant over the current one', async () => {
    const store = usePlantsStore()
    repo.fetchCareTasks.mockResolvedValueOnce([task()])
    await store.fetchCareTasks('p1')
    const response = deferred<any>()
    repo.completeCareTask.mockReturnValueOnce(response.promise)
    const completing = store.completeCareTask('p1', 't1')
    repo.fetchCareTasks.mockResolvedValueOnce([task({ id: 'other-task', plant_id: 'p2' })])
    await store.fetchCareTasks('p2')
    const rejected = expect(completing).rejects.toThrow('late failure')
    response.reject(new Error('late failure'))
    await rejected
    expect(store.careTasks.map(task => task.id)).toEqual(['other-task'])
  })

  it('pins photo PATCH requests to their original household without altering the active one', async () => {
    const store = usePlantsStore()
    auth.currentHouseholdId = 'h2'
    store.plants = [plant({ household_id: 'h2', name: 'Current' })]
    repo.update.mockResolvedValueOnce(plant({ name: 'Original' }))
    await store.updatePlant('p1', { photo_file_id: 'photo' }, 'h1')
    expect(repo.update).toHaveBeenCalledWith('h1', 'p1', { photo_file_id: 'photo' })
    expect(store.plants[0].name).toBe('Current')
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-03-10T12:00:00Z'))
    setActivePinia(createPinia())
    Object.values(repo).forEach(fn => fn.mockReset())
    householdRepo.fetchMembers.mockReset()
    auth.currentHouseholdId = 'h1'
    auth.currentHousehold.timezone = 'Europe/Zurich'
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fetchPlants loads data and resets loading, also on failure', async () => {
    repo.fetchAll.mockResolvedValueOnce([plant()])
    const s = usePlantsStore()
    await s.fetchPlants()
    expect(s.plants).toHaveLength(1)
    expect(repo.fetchAll).toHaveBeenCalledWith('h1')
    expect(s.loading).toBe(false)

    repo.fetchAll.mockRejectedValueOnce(new Error('x'))
    await expect(s.fetchPlants()).rejects.toThrow()
    expect(s.loading).toBe(false)
  })

  it('does nothing without a household', async () => {
    auth.currentHouseholdId = null
    const s = usePlantsStore()
    await s.fetchPlants()
    await s.fetchCareStatus()
    expect(repo.fetchAll).not.toHaveBeenCalled()
    expect(repo.fetchCareStatus).not.toHaveBeenCalled()
  })

  it('fetchCareStatus swallows errors', async () => {
    repo.fetchCareStatus.mockRejectedValue(new Error('x'))
    const s = usePlantsStore()
    await expect(s.fetchCareStatus()).resolves.toBeUndefined()
    expect(s.careStatus).toEqual([])
  })

  it('fetchCareStatus keeps the previous status on failure and flags the error', async () => {
    repo.fetchCareStatus.mockResolvedValueOnce([status()])
    const s = usePlantsStore()
    await s.fetchCareStatus()
    expect(s.careStatusError).toBe(false)
    repo.fetchCareStatus.mockRejectedValueOnce(new Error('x'))
    await s.fetchCareStatus()
    expect(s.careStatus).toHaveLength(1)
    expect(s.careStatusError).toBe(true)
    repo.fetchCareStatus.mockResolvedValueOnce([status()])
    await s.fetchCareStatus()
    expect(s.careStatusError).toBe(false)
  })

  it('fetchCareTasks / fetchCareLog pass load errors on (for the error state)', async () => {
    repo.fetchCareTasks.mockRejectedValueOnce(new Error('tasks'))
    repo.fetchCareLog.mockRejectedValueOnce(new Error('log'))
    const s = usePlantsStore()
    await expect(s.fetchCareTasks('p1')).rejects.toThrow('tasks')
    await expect(s.fetchCareLog('p1')).rejects.toThrow('log')
  })

  it('createPlant dedupes when the socket event was faster and refreshes status', async () => {
    const created = plant({ id: 'p2', name: 'Aloe' })
    repo.create.mockResolvedValue(created)
    repo.fetchCareStatus.mockResolvedValue([])
    const s = usePlantsStore()
    s.handlePlantCreated(created)
    await s.createPlant({ name: 'Aloe' })
    expect(s.plants).toHaveLength(1)
    expect(repo.fetchCareStatus).toHaveBeenCalledWith('h1')
  })

  it('keeps plants sorted by name on create', async () => {
    const s = usePlantsStore()
    s.handlePlantCreated(plant({ id: 'p1', name: 'Monstera' }))
    s.handlePlantCreated(plant({ id: 'p2', name: 'Aloe' }))
    expect(s.plants.map(p => p.name)).toEqual(['Aloe', 'Monstera'])
  })

  it('updatePlant replaces the plant and syncs the status entry', async () => {
    repo.update.mockResolvedValue(plant({ name: 'Monstera XL', location: 'Büro', photo_file_id: 'f1' }))
    const s = usePlantsStore()
    s.plants = [plant()]
    s.careStatus = [status()]
    await s.updatePlant('p1', { name: 'Monstera XL' })
    expect(s.plants[0].name).toBe('Monstera XL')
    expect(s.careStatus[0]).toMatchObject({ plant_name: 'Monstera XL', location: 'Büro', photo_file_id: 'f1' })
  })

  it('removePlant is optimistic and rolls back on failure', async () => {
    const d = deferred<void>()
    repo.remove.mockReturnValue(d.promise)
    const s = usePlantsStore()
    s.plants = [plant(), plant({ id: 'p2', name: 'Zamie' })]
    s.careStatus = [status(), status({ plant_id: 'p2' })]

    const p = s.removePlant('p1')
    expect(s.plants.map(x => x.id)).toEqual(['p2'])
    expect(s.careStatus.map(x => x.plant_id)).toEqual(['p2'])

    d.reject(new Error('fail'))
    await expect(p).rejects.toThrow('fail')
    expect(s.plants.map(x => x.id)).toEqual(['p1', 'p2'])
    expect(s.careStatus.map(x => x.plant_id)).toEqual(['p1', 'p2'])
  })

  it('completeCareTask updates optimistically using the household date, then takes the server truth', async () => {
    vi.setSystemTime(new Date('2024-03-11T04:30:00Z'))
    auth.currentHousehold.timezone = 'America/Los_Angeles'
    const d = deferred<{ task: PlantCareTask; log: PlantCareLog }>()
    repo.completeCareTask.mockReturnValue(d.promise)
    const s = usePlantsStore()
    repo.fetchCareTasks.mockResolvedValue([task()])
    await s.fetchCareTasks('p1')
    s.careStatus = [status()]

    const p = s.completeCareTask('p1', 't1', 'viel')
    expect(s.careTasks[0].next_due_at).toBe('2024-03-17')
    expect(s.careTasks[0].last_done_at).toBe(TODAY)
    expect(s.careStatus[0].tasks[0]).toMatchObject({ next_due_at: '2024-03-17', overdue: false, due_today: false })
    expect(s.careStatus[0].overdue).toBe(false)

    d.resolve({ task: task({ next_due_at: '2024-03-17', last_done_at: TODAY }), log: log() })
    await p
    expect(repo.completeCareTask).toHaveBeenCalledWith('h1', 'p1', 't1', 'viel')
    expect(s.careStatus[0].tasks[0].next_due_at).toBe('2024-03-17')
  })

  it.each(['response', 'socket'])('keeps a confirmed completion from %s when earlier reads arrive late', async source => {
    const store = usePlantsStore()
    const staleStatus = deferred<PlantCareStatus[]>()
    const staleTasks = deferred<PlantCareTask[]>()
    const staleLog = deferred<PlantCareLog[]>()
    const completed = task({ next_due_at: '2024-03-17', last_done_at: TODAY })
    const freshStatus = status()
    Object.assign(freshStatus.tasks[0], { next_due_at: completed.next_due_at, last_done_at: TODAY, overdue: false })
    freshStatus.overdue = false
    repo.fetchCareStatus.mockReturnValueOnce(staleStatus.promise).mockResolvedValue([freshStatus, status({ plant_id: 'p2' })])
    repo.fetchCareTasks.mockReturnValueOnce(staleTasks.promise).mockResolvedValue([completed, task({ id: 't2' })])
    repo.fetchCareLog.mockReturnValueOnce(staleLog.promise).mockResolvedValue([log(), log({ id: 'older' })])
    const loading = Promise.all([store.fetchCareStatus(), store.fetchCareTasks('p1'), store.fetchCareLog('p1')])

    if (source === 'response') {
      repo.completeCareTask.mockResolvedValue({ task: completed, log: log(), changed: true })
      await store.completeCareTask('p1', 't1')
    } else {
      store.handleCareTaskUpdated(completed)
      store.handleCareLogged(log())
    }
    staleStatus.resolve([status(), status({ plant_id: 'p2' })])
    staleTasks.resolve([task(), task({ id: 't2' })])
    staleLog.resolve([log({ id: 'older' })])
    await loading

    expect(store.careStatus.map(p => p.plant_id)).toEqual(['p1', 'p2'])
    expect(store.careStatus[0].overdue).toBe(false)
    expect(store.careTasks.map(t => t.next_due_at)).toEqual(['2024-03-17', '2024-03-08'])
    expect(store.careLog.map(l => l.id)).toEqual(['l1', 'older'])
  })

  it('shows confirmed bulk watering for the matching tasks even if the following status refresh fails', async () => {
    const store = usePlantsStore()
    const water = task()
    const unwatered = task({ id: 't2', care_type: 'fertilize' })
    const plantStatus = status()
    plantStatus.tasks.push({ ...plantStatus.tasks[0], task_id: 't2', care_type: 'fertilize' })
    store.careStatus = [plantStatus]
    repo.fetchCareTasks.mockResolvedValueOnce([water, unwatered])
    await store.fetchCareTasks('p1')
    repo.waterAll.mockResolvedValueOnce([log()])
    repo.fetchCareStatus.mockRejectedValueOnce(new Error('offline'))
    await store.waterAll()
    expect(store.careStatusError).toBe(true)
    expect(store.careStatus[0].tasks.find(t => t.task_id === 't1')).toMatchObject({ overdue: false, last_done_at: TODAY })
    expect(store.careStatus[0].overdue).toBe(true)
    expect(store.careTasks[0].next_due_at).toBe('2024-03-17')
  })

  it('completeCareTask: heute schon erledigt → Server-Stand übernehmen, kein Log (CASA-29)', async () => {
    const s = usePlantsStore()
    repo.fetchCareLog.mockResolvedValue([log({ id: 'first' })])
    await s.fetchCareLog('p1')
    s.careStatus = [status()]
    const serverTask = task({ next_due_at: '2024-03-15', last_done_at: '2024-03-08' })
    repo.completeCareTask.mockResolvedValue({ task: serverTask, log: null, changed: false })

    await expect(s.completeCareTask('p1', 't1')).resolves.toBeNull()
    expect(s.careStatus[0].tasks[0].next_due_at).toBe('2024-03-15')
    expect(s.careLog.map(l => l.id)).toEqual(['first'])

    // waterPlant liefert nur tatsächlich neue Einträge
    await expect(s.waterPlant('p1')).resolves.toEqual([])
  })

  it('completeCareTask rolls back tasks and status on failure', async () => {
    repo.completeCareTask.mockRejectedValue(new Error('fail'))
    repo.fetchCareTasks.mockResolvedValue([task()])
    const s = usePlantsStore()
    await s.fetchCareTasks('p1')
    s.careStatus = [status()]

    await expect(s.completeCareTask('p1', 't1')).rejects.toThrow('fail')
    expect(s.careTasks[0].next_due_at).toBe('2024-03-08')
    expect(s.careStatus[0].tasks[0]).toMatchObject({ next_due_at: '2024-03-08', overdue: true })
    expect(s.careStatus[0].overdue).toBe(true)
  })

  it('completeCareTask ignores a second tap while the first is in flight', async () => {
    const d = deferred<{ task: PlantCareTask; log: PlantCareLog }>()
    repo.completeCareTask.mockReturnValue(d.promise)
    const s = usePlantsStore()
    s.careStatus = [status()]
    const first = s.completeCareTask('p1', 't1')
    await s.completeCareTask('p1', 't1')
    expect(repo.completeCareTask).toHaveBeenCalledTimes(1)
    d.resolve({ task: task({ next_due_at: '2024-03-17' }), log: log() })
    await first
    // danach wieder möglich
    repo.completeCareTask.mockResolvedValue({ task: task({ next_due_at: '2024-03-17' }), log: log({ id: 'l2' }) })
    await s.completeCareTask('p1', 't1')
    expect(repo.completeCareTask).toHaveBeenCalledTimes(2)
  })

  it('completeCareTask prepends the log for the open plant, deduping the socket echo', async () => {
    repo.fetchCareLog.mockResolvedValue([log({ id: 'old' })])
    repo.completeCareTask.mockResolvedValue({ task: task({ next_due_at: '2024-03-17' }), log: log({ id: 'new' }) })
    const s = usePlantsStore()
    await s.fetchCareLog('p1')
    s.careStatus = [status()]
    await s.completeCareTask('p1', 't1')
    s.handleCareLogged(log({ id: 'new' }))
    expect(s.careLog.map(l => l.id)).toEqual(['new', 'old'])
  })

  it('care log ignores entries of other plants and is capped', async () => {
    repo.fetchCareLog.mockResolvedValue([])
    const s = usePlantsStore()
    await s.fetchCareLog('p1')
    s.handleCareLogged(log({ id: 'x', plant_id: 'p2' }))
    expect(s.careLog).toEqual([])
    for (let i = 0; i < 60; i++) s.handleCareLogged(log({ id: `l${i}` }))
    expect(s.careLog).toHaveLength(50)
    expect(s.careLog[0].id).toBe('l59')
  })

  it('discards a late care-task response for a plant that is no longer open', async () => {
    const d = deferred<PlantCareTask[]>()
    repo.fetchCareTasks.mockReturnValueOnce(d.promise)
    repo.fetchCareTasks.mockResolvedValueOnce([task({ id: 't9', plant_id: 'p2' })])
    const s = usePlantsStore()
    const first = s.fetchCareTasks('p1')
    await s.fetchCareTasks('p2')
    d.resolve([task()])
    await first
    expect(s.careTasks.map(t => t.id)).toEqual(['t9'])
  })

  it('waterPlant completes every water task of the plant, not other care types', async () => {
    repo.completeCareTask.mockResolvedValue({ task: task({ next_due_at: '2024-03-17' }), log: log() })
    const s = usePlantsStore()
    s.careStatus = [status({
      tasks: [
        { task_id: 't1', care_type: 'water', label: null, interval_days: 7, next_due_at: '2024-03-08', last_done_at: null, due_today: false, overdue: true },
        { task_id: 't2', care_type: 'fertilize', label: null, interval_days: 30, next_due_at: '2024-03-08', last_done_at: null, due_today: false, overdue: true },
      ],
    })]
    await s.waterPlant('p1')
    expect(repo.completeCareTask).toHaveBeenCalledTimes(1)
    expect(repo.completeCareTask).toHaveBeenCalledWith('h1', 'p1', 't1', undefined)
  })

  it('waterAll refetches the status, also when the request fails', async () => {
    repo.waterAll.mockResolvedValueOnce([log()])
    repo.fetchCareStatus.mockResolvedValue([status({ overdue: false })])
    const s = usePlantsStore()
    await s.waterAll()
    expect(s.careStatus[0].overdue).toBe(false)

    repo.waterAll.mockRejectedValueOnce(new Error('fail'))
    await expect(s.waterAll()).rejects.toThrow('fail')
    expect(repo.fetchCareStatus).toHaveBeenCalledTimes(2)
  })

  it('createCareTask / updateCareTask keep tasks and status in sync', async () => {
    repo.fetchCareTasks.mockResolvedValue([])
    repo.createCareTask.mockResolvedValue(task({ id: 't2', care_type: 'fertilize', next_due_at: '2024-03-10' }))
    repo.updateCareTask.mockResolvedValue(task({ id: 't2', care_type: 'fertilize', next_due_at: '2024-04-01' }))
    const s = usePlantsStore()
    await s.fetchCareTasks('p1')
    s.careStatus = [status({ tasks: [], overdue: false })]

    await s.createCareTask('p1', { care_type: 'fertilize' })
    expect(s.careTasks.map(t => t.id)).toEqual(['t2'])
    expect(s.careStatus[0].tasks[0]).toMatchObject({ task_id: 't2', due_today: true, overdue: false })
    expect(s.careStatus[0].due_today).toBe(true)

    await s.updateCareTask('p1', 't2', { next_due_at: '2024-04-01' })
    expect(s.careStatus[0].tasks[0]).toMatchObject({ next_due_at: '2024-04-01', due_today: false })
    expect(s.careStatus[0].due_today).toBe(false)
  })

  it('removeCareTask is optimistic and rolls back on failure', async () => {
    repo.fetchCareTasks.mockResolvedValue([task()])
    repo.removeCareTask.mockRejectedValueOnce(new Error('fail'))
    const s = usePlantsStore()
    await s.fetchCareTasks('p1')
    s.careStatus = [status()]

    await expect(s.removeCareTask('p1', 't1')).rejects.toThrow('fail')
    expect(s.careTasks).toHaveLength(1)
    expect(s.careStatus[0].tasks).toHaveLength(1)

    repo.removeCareTask.mockResolvedValueOnce(undefined)
    await s.removeCareTask('p1', 't1')
    expect(s.careTasks).toHaveLength(0)
    expect(s.careStatus[0].tasks).toHaveLength(0)
    expect(s.careStatus[0].overdue).toBe(false)
  })

  it('socket handlers are idempotent and keep status flags in sync', async () => {
    repo.fetchCareTasks.mockResolvedValue([])
    const s = usePlantsStore()
    await s.fetchCareTasks('p1')
    s.careStatus = [status({ tasks: [], overdue: false })]

    const overdue = task({ id: 't5', next_due_at: '2024-03-01' })
    s.handleCareTaskCreated(overdue)
    s.handleCareTaskCreated(overdue)
    expect(s.careTasks).toHaveLength(1)
    expect(s.careStatus[0].tasks).toHaveLength(1)
    expect(s.careStatus[0].overdue).toBe(true)

    s.handleCareTaskUpdated(task({ id: 't5', next_due_at: '2024-03-17' }))
    expect(s.careStatus[0].overdue).toBe(false)

    s.handleCareTaskDeleted({ id: 't5', plant_id: 'p1' })
    expect(s.careTasks).toHaveLength(0)
    expect(s.careStatus[0].tasks).toHaveLength(0)
  })

  it('handlePlantDeleted clears plant, status and open detail data', async () => {
    repo.fetchCareTasks.mockResolvedValue([task()])
    repo.fetchCareLog.mockResolvedValue([log()])
    const s = usePlantsStore()
    s.plants = [plant()]
    s.careStatus = [status()]
    await s.fetchCareTasks('p1')
    await s.fetchCareLog('p1')

    s.handlePlantDeleted({ id: 'p1' })
    expect(s.plants).toEqual([])
    expect(s.careStatus).toEqual([])
    expect(s.careTasks).toEqual([])
    expect(s.careLog).toEqual([])
  })

  describe('applyCareAdvice', () => {
    const advice = {
      plant_name: 'Monstera', botanical_name: 'Monstera deliciosa',
      watering_interval_days: 7, fertilizing_interval_days: null, repotting_interval_months: 24,
      light: 'bright_indirect' as const, location_tip: 'x', care_notes: 'Hell stellen.',
      pet_toxicity: 'toxic' as const, pet_toxicity_note: null,
    }

    it('updates changed tasks, creates missing ones (null interval skipped) and merges notes', async () => {
      repo.fetchCareTasks.mockResolvedValue([task({ id: 'w', interval_days: 10 })])
      repo.updateCareTask.mockResolvedValue(task({ id: 'w', interval_days: 7 }))
      repo.createCareTask.mockResolvedValue(task({ id: 'r', care_type: 'repot', interval_days: 720 }))
      repo.update.mockResolvedValue(plant({ care_notes: 'Hell stellen.', species: 'Monstera deliciosa' }))
      const s = usePlantsStore()
      s.plants = [plant()]

      const result = await s.applyCareAdvice(plant(), advice)

      expect(result).toEqual({ created: 1, updated: 1 })
      expect(repo.updateCareTask).toHaveBeenCalledWith('h1', 'p1', 'w', { interval_days: 7 })
      expect(repo.createCareTask).toHaveBeenCalledTimes(1)
      expect(repo.createCareTask).toHaveBeenCalledWith('h1', 'p1', { care_type: 'repot', interval_days: 720 })
      expect(repo.update).toHaveBeenCalledWith('h1', 'p1', {
        care_notes: 'Hell stellen.', species: 'Monstera deliciosa',
      })
    })

    it('applies only the selected tasks (PD-P5)', async () => {
      repo.fetchCareTasks.mockResolvedValue([task({ id: 'w', interval_days: 10 })])
      repo.createCareTask.mockResolvedValue(task({ id: 'r', care_type: 'repot', interval_days: 720 }))
      repo.update.mockResolvedValue(plant({ care_notes: 'Hell stellen.' }))
      const s = usePlantsStore()
      s.plants = [plant()]

      // Gießintervall bewusst behalten (abgewählt), nur Umtopfen übernehmen
      const result = await s.applyCareAdvice(plant(), advice, ['create:repot'])

      expect(result).toEqual({ created: 1, updated: 0 })
      expect(repo.updateCareTask).not.toHaveBeenCalled()
      expect(repo.createCareTask).toHaveBeenCalledWith('h1', 'p1', { care_type: 'repot', interval_days: 720 })
    })

    it('keeps existing species and does not rewrite identical notes', async () => {
      repo.fetchCareTasks.mockResolvedValue([])
      repo.createCareTask.mockResolvedValue(task())
      const s = usePlantsStore()
      await s.applyCareAdvice(plant({ species: 'Fensterblatt', care_notes: 'Hell stellen.' }), advice)
      expect(repo.update).not.toHaveBeenCalled()
    })

    it('aborts without creating duplicates when the task list cannot be loaded', async () => {
      repo.fetchCareTasks.mockRejectedValue(new Error('offline'))
      const s = usePlantsStore()
      await expect(s.applyCareAdvice(plant(), advice)).rejects.toThrow('offline')
      expect(repo.createCareTask).not.toHaveBeenCalled()
    })
  })
})
