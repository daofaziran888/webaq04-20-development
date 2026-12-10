/**
 * 更正批次应用服务：UI 只调用这里，业务规则不落组件。
 *
 * 所有跨存储写入都经过 correction-store 的同步读改写；
 * 批次条目与杆塔待办通过幂等键 `TODO::{batchNo}::{markerId}` 关联，
 * 重复提交 / 再次提交不会重建或重置已领取的待办。
 */

import { listRows, saveRows } from '@/data/local-store'
import {
  loadBatches,
  loadEvidence,
  loadTodos,
  saveBatches,
  saveEvidence,
  saveTodos,
  updateBatches,
  updateEvidence,
  updateTodos,
} from '@/data/correction-store'
import {
  acceptItemEvidence,
  buildBatchFromPreview,
  buildTodoFromItem,
  findBatchByNo as findBatchByNoPure,
  isCorrectionPending,
  manualAttribution,
  mergeCredentials,
  nextBatchNo,
  previewSelection,
  resolveAttribution,
  todoIdFor,
  type BatchItem,
  type CorrectionBatch,
  type EvidenceCredential,
  type PoleTodo,
} from '@/domain/correction'
import type { EntryRow } from '@/data/types'

export interface ServiceResult<T = undefined> {
  ok: boolean
  message: string
  data?: T
}

function nowIso(): string {
  return new Date().toISOString()
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

// ============================================================
// 读取
// ============================================================

export function correctionContext() {
  return {
    posted: listRows('posted'),
    poles: listRows('pole'),
    photos: listRows('photo'),
    credentials: loadEvidence(),
  }
}

export function listPendingMarkers(): EntryRow[] {
  return listRows('posted').filter((row) => isCorrectionPending(row))
}

export function listAllMarkers(): EntryRow[] {
  return listRows('posted')
}

export function listBatches(): CorrectionBatch[] {
  return loadBatches().slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

export function getBatch(batchNo: string): CorrectionBatch | undefined {
  return loadBatches().find((batch) => batch.batchNo === batchNo)
}

export function findBatchByNo(input: string): CorrectionBatch | undefined {
  return findBatchByNoPure(loadBatches(), input)
}

export function listPoleTodos(): PoleTodo[] {
  return loadTodos().slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

export function getPoleTodo(id: string): PoleTodo | undefined {
  return loadTodos().find((todo) => todo.id === id)
}

export function listEvidenceCredentials(): EvidenceCredential[] {
  return loadEvidence()
}

/** 提交前的多选预览：已选汇总、冲突标识、归属都在这里算好。 */
export function previewSelected(markerIds: string[]) {
  const ctx = correctionContext()
  return previewSelection(markerIds, ctx.posted, {
    poleRows: ctx.poles,
    photoRows: ctx.photos,
    credentials: ctx.credentials,
    now: nowIso(),
  })
}

// ============================================================
// 台账行状态联动（只在条目被确认后推进 posted 行）
// ============================================================

function markPostedConfirmed(markerId: string): void {
  const rows = listRows('posted')
  const index = rows.findIndex((row) => String(row['标桩编号'] ?? '').trim() === markerId)
  if (index < 0) return
  const current = rows[index]
  // 已经是终态（已确认/已撤回）就不重复落盘
  if (current.status === '已确认' && current.abnormal === false) return
  const next = [...rows]
  next[index] = { ...current, status: '已确认', pending: false, abnormal: false }
  saveRows('posted', next)
}

// ============================================================
// 创建更正批次（一次提交，条目级分流）
// ============================================================

export function createCorrectionBatch(markerIds: string[]): ServiceResult<CorrectionBatch> {
  const ids = [...new Set(markerIds.map((id) => id.trim()).filter(Boolean))]
  if (ids.length === 0) return { ok: false, message: '请先在待更正清单里勾选标桩' }

  const preview = previewSelected(ids)
  if (preview.items.length === 0) return { ok: false, message: '所选标桩在标识台账中不存在' }

  // 把照片推导出来的冲突凭据按确定性 id 并入证据台账（已有效凭据不会被覆盖）
  const seededCredentials = preview.items.flatMap((item) => item.evidence)
  if (seededCredentials.length > 0) {
    updateEvidence((existing) => mergeCredentials(existing, seededCredentials))
  }

  const batchNo = nextBatchNo(loadBatches())
  const batch = buildBatchFromPreview(batchNo, preview, nowIso())

  updateBatches((batches) => [...batches, batch])

  const confirmable = batch.items.filter((item) => item.state === 'confirmable').map((item) => item.markerId)
  const review = batch.items.filter((item) => item.state === 'review').map((item) => item.markerId)
  return {
    ok: true,
    message: `更正批次 ${batchNo} 已提交：${confirmable.length} 个可逐条确认${
      review.length ? `，${review.join('、')} 存在证据冲突转待核` : ''
    }`,
    data: batch,
  }
}

// ============================================================
// 杆塔待办的幂等 upsert（保留领取/核对状态）
// ============================================================

function upsertPoleTodo(batch: CorrectionBatch, item: BatchItem, attributionOverride?: PoleTodo['attribution']): PoleTodo {
  const id = todoIdFor(batch.batchNo, item.markerId)
  let result: PoleTodo = buildTodoFromItem(batch, item)
  if (attributionOverride) result = { ...result, attribution: attributionOverride }

  updateTodos((todos) => {
    const index = todos.findIndex((todo) => todo.id === id)
    if (index < 0) {
      return [...todos, result]
    }
    const existing = todos[index]
    // 关键：再次提交/重复确认时，已领取、已核对的生命周期状态绝不回退
    const merged: PoleTodo = {
      ...result,
      state: existing.state,
      createdAt: existing.createdAt,
      claimedAt: existing.claimedAt,
      claimer: existing.claimer,
      verifiedAt: existing.verifiedAt,
      revision: existing.revision + 1,
      attribution: existing.state === 'verified' ? existing.attribution : result.attribution,
    }
    const next = [...todos]
    next[index] = merged
    result = merged
    return next
  })
  return result
}

function appendEvent(item: BatchItem, type: BatchItem['events'][number]['type'], message: string): void {
  item.events.push({ at: nowIso(), type, message })
  item.revision += 1
}

// ============================================================
// 逐条确认：为单个标桩生成杆塔工作台待办
// ============================================================

export function confirmBatchItem(
  batchNo: string,
  markerId: string,
  attributionPoleNo?: string,
): ServiceResult<{ batch: CorrectionBatch; todo: PoleTodo }> {
  const batch = getBatch(batchNo)
  if (!batch) return { ok: false, message: `找不到更正批次 ${batchNo}` }
  const item = batch.items.find((candidate) => candidate.markerId === markerId)
  if (!item) return { ok: false, message: `批次 ${batchNo} 中没有标桩 ${markerId}` }

  // 已领取/已核对的条目再次确认是幂等空操作，不能把待办打回 open
  if (item.state === 'claimed' || item.state === 'verified') {
    const todo = getPoleTodo(todoIdFor(batchNo, markerId))
    return {
      ok: true,
      message: `${markerId} 已在杆塔工作台领取${item.state === 'verified' ? '并核对归属' : ''}，保持原待办状态`,
      data: { batch, todo: todo as PoleTodo },
    }
  }
  if (item.state === 'review') {
    return { ok: false, message: `${markerId} 存在冲突证据，须先完成复核，不能直接确认` }
  }

  const poles = listRows('pole')
  let attribution = item.attribution
  if (attributionPoleNo && attributionPoleNo.trim()) {
    attribution = manualAttribution(attributionPoleNo, poles, item.attribution)
  }
  item.attribution = attribution

  const todo = upsertPoleTodo(batch, item, attribution)

  updateBatches((batches) => {
    const target = batches.find((candidate) => candidate.batchNo === batchNo)
    if (!target) return batches
    const targetItem = target.items.find((candidate) => candidate.markerId === markerId)
    if (!targetItem) return batches
    // 读改写期间可能已被其它标签页领取：只允许状态向前推进
    if (targetItem.state === 'claimed' || targetItem.state === 'verified') return batches
    targetItem.attribution = attribution
    targetItem.state = 'confirmed'
    targetItem.todoId = todo.id
    targetItem.receipt = { status: 'issued', at: nowIso() }
    appendEvent(targetItem, 'confirm', `逐条确认完成，已生成杆塔工作台待办 ${todo.id}，归属杆塔 ${attribution.poleNo || '待人工选择'}`)
    target.updatedAt = nowIso()
    target.revision += 1
    target.lastMessage = `${markerId} 已逐条确认，杆塔待办已生成（归属 ${attribution.poleNo || '未指定'}）`
    return batches
  })

  markPostedConfirmed(markerId)

  const updated = getBatch(batchNo) as CorrectionBatch
  return {
    ok: true,
    message: `${markerId} 已逐条确认，杆塔工作台已生成归属 ${attribution.poleNo || '待选择'} 的待办`,
    data: { batch: updated, todo },
  }
}

// ============================================================
// 现场补证：追加凭据（合并安全，不动已有凭据）
// ============================================================

export interface EvidenceInput {
  title?: string
  summary: string
  photoNo?: string
  validity?: EvidenceCredential['validity']
  provesOriginalValid?: boolean
}

export function addFieldEvidence(batchNo: string, markerId: string, input: EvidenceInput): ServiceResult<EvidenceCredential> {
  const summary = input.summary?.trim()
  if (!summary) return { ok: false, message: '请填写补证说明（照片情况/证据内容）' }

  const batch = getBatch(batchNo)
  if (!batch) return { ok: false, message: `找不到更正批次 ${batchNo}` }
  const item = batch.items.find((candidate) => candidate.markerId === markerId)
  if (!item) return { ok: false, message: `批次 ${batchNo} 中没有标桩 ${markerId}` }

  const credential: EvidenceCredential = {
    id: makeId('EV'),
    markerId,
    batchNo,
    kind: 'field-photo',
    refId: input.photoNo?.trim() || undefined,
    title: input.title?.trim() || input.photoNo?.trim() || `现场补证 ${markerId}`,
    summary,
    createdAt: nowIso(),
    revision: 1,
    validity: input.validity ?? 'pending',
    provesOriginalValid: input.provesOriginalValid ?? /仍有效|原位置|未移动|完好/.test(summary),
  }

  // 证据台账只做按 id 合并追加
  updateEvidence((existing) => mergeCredentials(existing, [credential]))

  updateBatches((batches) => {
    const target = batches.find((candidate) => candidate.batchNo === batchNo)
    if (!target) return batches
    const targetItem = target.items.find((candidate) => candidate.markerId === markerId)
    if (!targetItem) return batches
    if (!targetItem.evidenceIds.includes(credential.id)) targetItem.evidenceIds.push(credential.id)
    // 补证本身不掩盖冲突：条目仍停留在待核，直到复核显式通过
    if (targetItem.state === 'confirmable') targetItem.state = 'review'
    appendEvent(targetItem, 'evidence', `现场补证：${credential.title}（${summary}）`)
    target.updatedAt = nowIso()
    target.revision += 1
    return batches
  })

  return { ok: true, message: `已为 ${markerId} 追加现场补证凭据，已有有效凭据保持不变`, data: credential }
}

// ============================================================
// 复核提交：通过 → 确认并生成待办；维持 → 继续待核
// ============================================================

export function submitReview(
  batchNo: string,
  markerId: string,
  decision: 'confirm' | 'hold',
  note?: string,
): ServiceResult<{ batch: CorrectionBatch; todo?: PoleTodo }> {
  const batch = getBatch(batchNo)
  if (!batch) return { ok: false, message: `找不到更正批次 ${batchNo}` }
  const item = batch.items.find((candidate) => candidate.markerId === markerId)
  if (!item) return { ok: false, message: `批次 ${batchNo} 中没有标桩 ${markerId}` }

  if (decision === 'hold') {
    updateBatches((batches) => {
      const target = batches.find((candidate) => candidate.batchNo === batchNo)
      const targetItem = target?.items.find((candidate) => candidate.markerId === markerId)
      if (!target || !targetItem) return batches
      targetItem.state = 'review'
      appendEvent(targetItem, 'review', `复核结论：维持待核${note ? `（${note}）` : ''}`)
      target.updatedAt = nowIso()
      target.revision += 1
      return batches
    })
    return { ok: true, message: `${markerId} 维持待复核状态，可继续现场补证` }
  }

  // 复核通过：先把条目关联的待核凭据升级为有效（已有效凭据原样保留）
  updateEvidence((credentials) => acceptItemEvidence(credentials, item))

  // 归属以批次条目已解析的归属为准；若仍无归属，允许在界面选择后再调用
  if (!item.attribution.poleNo) {
    return { ok: false, message: `${markerId} 尚未确定归属杆塔，请先在条目上选择归属再复核通过` }
  }

  const todo = upsertPoleTodo(batch, item)

  updateBatches((batches) => {
    const target = batches.find((candidate) => candidate.batchNo === batchNo)
    if (!target) return batches
    const targetItem = target.items.find((candidate) => candidate.markerId === markerId)
    if (!targetItem) return batches
    if (targetItem.state === 'claimed' || targetItem.state === 'verified') return batches
    targetItem.state = 'confirmed'
    targetItem.todoId = todo.id
    targetItem.receipt = { status: 'issued', at: nowIso() }
    if (targetItem.conflict) {
      appendEvent(targetItem, 'review', `复核通过：证据已核验，${markerId} 由待核转为确认${note ? `（${note}）` : ''}`)
    } else {
      appendEvent(targetItem, 'review', `复核通过：${markerId} 确认${note ? `（${note}）` : ''}`)
    }
    appendEvent(targetItem, 'confirm', `已生成杆塔工作台待办 ${todo.id}，归属杆塔 ${targetItem.attribution.poleNo}`)
    target.updatedAt = nowIso()
    target.revision += 1
    target.lastMessage = `${markerId} 复核通过，杆塔待办已生成（归属 ${targetItem.attribution.poleNo}）`
    return batches
  })

  markPostedConfirmed(markerId)
  const updated = getBatch(batchNo) as CorrectionBatch
  return { ok: true, message: `${markerId} 复核通过，已生成归属 ${item.attribution.poleNo} 的杆塔待办`, data: { batch: updated, todo } }
}

/** 复核前为待核条目人工指定/修正归属。 */
export function setItemAttribution(batchNo: string, markerId: string, poleNo: string): ServiceResult {
  const poles = listRows('pole')
  const attribution = manualAttribution(poleNo, poles)
  updateBatches((batches) => {
    const target = batches.find((candidate) => candidate.batchNo === batchNo)
    const item = target?.items.find((candidate) => candidate.markerId === markerId)
    if (!target || !item) return batches
    item.attribution = attribution
    appendEvent(item, 'note', `归属改选为 ${poleNo}`)
    target.updatedAt = nowIso()
    target.revision += 1
    return batches
  })
  return { ok: true, message: `${markerId} 的归属已更新为 ${poleNo}` }
}

// ============================================================
// 杆塔工作台：领取 + 归属核对
// ============================================================

export function claimPoleTodo(todoId: string, claimer = '杆塔工作台接手人'): ServiceResult<{ todo: PoleTodo }> {
  const todo = getPoleTodo(todoId)
  if (!todo) return { ok: false, message: '没有找到这条杆塔待办' }

  let claimed: PoleTodo = todo
  updateTodos((todos) => {
    const index = todos.findIndex((candidate) => candidate.id === todoId)
    if (index < 0) return todos
    const current = todos[index]
    if (current.state === 'open') {
      claimed = { ...current, state: 'claimed', claimedAt: nowIso(), claimer, revision: current.revision + 1 }
      const next = [...todos]
      next[index] = claimed
      return next
    }
    claimed = current
    return todos
  })

  // 回执同步回原批次条目（即使原批次页面已关闭，落盘后下一班按批次号也能查到）
  updateBatches((batches) => {
    const target = batches.find((batch) => batch.batchNo === claimed.batchNo)
    const item = target?.items.find((candidate) => candidate.markerId === claimed.markerId)
    if (!target || !item) return batches
    if (item.state === 'confirmed' || item.state === 'confirmable' || item.state === 'review') {
      item.state = 'claimed'
      item.receipt = { status: 'claimed', at: claimed.claimedAt ?? nowIso(), claimer }
      appendEvent(item, 'claim', `杆塔工作台已领取 ${claimed.markerId}（${claimer}，${claimed.claimedAt ?? ''}），回执已写入批次`)
      target.updatedAt = nowIso()
      target.revision += 1
    }
    return batches
  })

  return { ok: true, message: `已领取 ${claimed.markerId} 的杆塔待办（归属 ${claimed.poleNo}），批次回执已同步`, data: { todo: claimed } }
}

export function verifyPoleAttribution(todoId: string): ServiceResult<{ todo: PoleTodo }> {
  const todo = getPoleTodo(todoId)
  if (!todo) return { ok: false, message: '没有找到这条杆塔待办' }

  let verified: PoleTodo = todo
  updateTodos((todos) => {
    const index = todos.findIndex((candidate) => candidate.id === todoId)
    if (index < 0) return todos
    const current = todos[index]
    verified = {
      ...current,
      state: 'verified',
      verifiedAt: nowIso(),
      attribution: { ...current.attribution, verified: true },
      revision: current.revision + 1,
    }
    const next = [...todos]
    next[index] = verified
    return next
  })

  updateBatches((batches) => {
    const target = batches.find((batch) => batch.batchNo === verified.batchNo)
    const item = target?.items.find((candidate) => candidate.markerId === verified.markerId)
    if (!target || !item) return batches
    item.attribution = { ...item.attribution, verified: true }
    if (item.receipt && item.receipt.status === 'claimed') {
      item.receipt = { ...item.receipt, status: 'verified' as const }
    } else if (!item.receipt) {
      item.receipt = { status: 'verified', at: verified.verifiedAt ?? nowIso() }
    }
    appendEvent(item, 'verify', `接手人已核对 ${verified.markerId} 的归属杆塔 ${verified.poleNo}`)
    target.updatedAt = nowIso()
    target.revision += 1
    return batches
  })

  return { ok: true, message: `${verified.markerId} 归属 ${verified.poleNo} 已核对无误`, data: { todo: verified } }
}

// ============================================================
// 再次提交原批次：幂等续办，已领取条目绝不回退
// ============================================================

export interface ResubmitSummary {
  batchNo: string
  created: string[]
  preservedClaimed: string[]
  alreadyConfirmed: string[]
  waitingReview: string[]
  changed: boolean
}

export function resubmitBatch(batchNo: string): ServiceResult<ResubmitSummary> {
  const batch = getBatch(batchNo)
  if (!batch) return { ok: false, message: `找不到更正批次 ${batchNo}` }

  const summary: ResubmitSummary = {
    batchNo,
    created: [],
    preservedClaimed: [],
    alreadyConfirmed: [],
    waitingReview: [],
    changed: false,
  }

  for (const item of batch.items) {
    const todoId = todoIdFor(batchNo, item.markerId)
    const existingTodo = getPoleTodo(todoId)

    if (item.state === 'claimed' || item.state === 'verified' || existingTodo?.state === 'claimed' || existingTodo?.state === 'verified') {
      // 已领取/已核对：只确保待办存在，状态原样保留
      if (!existingTodo) {
        upsertPoleTodo(batch, item)
      }
      summary.preservedClaimed.push(item.markerId)
      continue
    }
    if (item.state === 'confirmed' || existingTodo) {
      upsertPoleTodo(batch, item)
      summary.alreadyConfirmed.push(item.markerId)
      continue
    }
    if (item.state === 'review') {
      summary.waitingReview.push(item.markerId)
      continue
    }
    if (item.state === 'confirmable') {
      const result = confirmBatchItem(batchNo, item.markerId)
      if (result.ok) summary.created.push(item.markerId)
    }
  }

  updateBatches((batches) => {
    const target = batches.find((candidate) => candidate.batchNo === batchNo)
    if (!target) return batches
    target.status = 'reopened'
    target.updatedAt = nowIso()
    target.revision += 1
    target.lastMessage = `再次提交：新生成待办 ${summary.created.join('、') || '无'}；保留已领取 ${summary.preservedClaimed.join('、') || '无'}；续办待核 ${summary.waitingReview.join('、') || '无'}`
    const firstItem = target.items[0]
    firstItem?.events.push({ at: nowIso(), type: 'resubmit', message: target.lastMessage })
    return batches
  })

  summary.changed = summary.created.length > 0
  const message = `原批次 ${batchNo} 已再次提交：已领取的 ${summary.preservedClaimed.join('、') || '无'} 保持不变`
    + `${summary.created.length ? `；新确认 ${summary.created.join('、')}` : ''}`
    + `${summary.waitingReview.length ? `；仍待复核 ${summary.waitingReview.join('、')}` : ''}`
  return { ok: true, message, data: summary }
}

/** 仅供测试/调试：清空更正批次相关存储（不影响模块台账）。 */
export function resetCorrectionData(): void {
  saveBatches([])
  saveTodos([])
  saveEvidence([])
}

/** 供浏览器控制台 / 外部自动化在页面内调用的稳定入口。 */
export const correctionApi = {
  listPendingMarkers,
  listBatches,
  getBatch,
  findBatchByNo,
  listPoleTodos,
  previewSelected,
  createCorrectionBatch,
  confirmBatchItem,
  addFieldEvidence,
  submitReview,
  setItemAttribution,
  claimPoleTodo,
  verifyPoleAttribution,
  resubmitBatch,
  resetCorrectionData,
  resolveAttribution,
}
