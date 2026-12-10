/**
 * 更正批次 / 杆塔待办 / 证据凭据的本地持久化。
 *
 * 与模块台账同一个 localStorage 域（fiber-patrol-desk），但使用独立键，
 * 播种脚本写入的 fiber-patrol-desk:entries 不会被本模块覆盖。
 *
 * 所有写操作都是「同步读取最新值 → 修改 → 整体落盘」的读改写，
 * 因此同一页面的连续点击、以及两个标签页的并发提交都不会用旧快照覆盖新数据。
 */

import type { CorrectionBatch, EvidenceCredential, PoleTodo } from '@/domain/correction'

const BATCH_KEY = 'fiber-patrol-desk:correction-batches:v1'
const TODO_KEY = 'fiber-patrol-desk:pole-todos:v1'
const EVIDENCE_KEY = 'fiber-patrol-desk:correction-evidence:v1'

/** 同标签页内数据变更时派发的事件名。 */
export const CORRECTION_CHANGED_EVENT = 'fiber-patrol-desk:correction-changed'

type Listener = () => void

const memory: {
  batches: CorrectionBatch[]
  todos: PoleTodo[]
  evidence: EvidenceCredential[]
} = {
  batches: [],
  todos: [],
  evidence: [],
}

const listeners = new Set<Listener>()

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage
  } catch {
    return false
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readList<T>(key: string, memoryValue: T[]): T[] {
  if (!hasLocalStorage()) return clone(memoryValue)
  const raw = window.localStorage.getItem(key)
  if (!raw) return clone(memoryValue)
  try {
    const parsed = JSON.parse(raw) as T[]
    return Array.isArray(parsed) ? parsed : clone(memoryValue)
  } catch {
    return clone(memoryValue)
  }
}

function writeList<T>(key: string, memoryValue: T[], value: T[]): void {
  memoryValue.length = 0
  memoryValue.push(...clone(value))
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // 配额或隐私模式下退化为内存态，本次会话仍可用
    }
  }
  emitChange()
}

function emitChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CORRECTION_CHANGED_EVENT))
  }
  listeners.forEach((listener) => {
    try {
      listener()
    } catch {
      // 监听方异常不影响落盘
    }
  })
}

// 跨标签页：localStorage 写入会在其它文档触发 storage 事件。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === BATCH_KEY || event.key === TODO_KEY || event.key === EVIDENCE_KEY || event.key === null) {
      listeners.forEach((listener) => {
        try {
          listener()
        } catch {
          // ignore
        }
      })
    }
  })
}

export function loadBatches(): CorrectionBatch[] {
  return readList<CorrectionBatch>(BATCH_KEY, memory.batches)
}

export function loadTodos(): PoleTodo[] {
  return readList<PoleTodo>(TODO_KEY, memory.todos)
}

export function loadEvidence(): EvidenceCredential[] {
  return readList<EvidenceCredential>(EVIDENCE_KEY, memory.evidence)
}

export function saveBatches(batches: CorrectionBatch[]): void {
  writeList(BATCH_KEY, memory.batches, batches)
}

export function saveTodos(todos: PoleTodo[]): void {
  writeList(TODO_KEY, memory.todos, todos)
}

export function saveEvidence(evidence: EvidenceCredential[]): void {
  writeList(EVIDENCE_KEY, memory.evidence, evidence)
}

/**
 * 读改写批次：mutator 收到最新批次数组的克隆，返回新数组后落盘。
 * 这样即使调用方持有旧的页面状态，也只会在最新数据上修改自己的切片。
 */
export function updateBatches(mutator: (batches: CorrectionBatch[]) => CorrectionBatch[]): CorrectionBatch[] {
  const current = loadBatches()
  const next = mutator(clone(current))
  saveBatches(next)
  return next
}

export function updateTodos(mutator: (todos: PoleTodo[]) => PoleTodo[]): PoleTodo[] {
  const current = loadTodos()
  const next = mutator(clone(current))
  saveTodos(next)
  return next
}

export function updateEvidence(mutator: (evidence: EvidenceCredential[]) => EvidenceCredential[]): EvidenceCredential[] {
  const current = loadEvidence()
  const next = mutator(clone(current))
  saveEvidence(next)
  return next
}

/** 订阅更正数据变化（同标签自定义事件 + 跨标签 storage 事件）。返回取消订阅函数。 */
export function subscribeCorrectionChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function correctionStorageKeys(): { batches: string; todos: string; evidence: string } {
  return { batches: BATCH_KEY, todos: TODO_KEY, evidence: EVIDENCE_KEY }
}
