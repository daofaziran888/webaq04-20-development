/**
 * 标识标记「更正批次」领域逻辑
 *
 * 业务链路：
 *   待更正标桩(posted) --多选一次提交--> 更正批次(CorrectionBatch)
 *     --逐条确认 + 归属核对--> 杆塔工作台待办(PoleTodo)
 *     --杆塔工作台领取/核对--> 批次回执
 *
 * 证据变化（新现场照片证明原位置仍有效）会让单个标桩分流为「待核」，
 * 整批提交永远不会掩盖条目的证据差异；证据凭据按 id 合并、只增不毁。
 */

import type { EntryRow } from '@/data/types'

// ============================================================
// 类型定义
// ============================================================

/** 批次条目状态：可确认 → 已确认(生成待办) → 已领取 → 归属已核对 */
export type BatchItemState =
  | 'confirmable' // 无冲突证据，可逐条确认
  | 'review' // 存在冲突证据，须待复核
  | 'confirmed' // 已逐条确认，杆塔待办已生成
  | 'claimed' // 杆塔工作台已领取（回执已回写批次）
  | 'verified' // 接手人已核对归属

export type TodoState = 'open' | 'claimed' | 'verified'

export type EvidenceValidity = 'valid' | 'pending' | 'rejected'

export interface Attribution {
  /** 归属杆塔编号 */
  poleNo: string
  poleRowId?: number
  /** 归属是如何确定的 */
  match: 'explicit' | 'photo-link' | 'location' | 'coordinate' | 'convention' | 'manual' | 'none'
  /** 给现场人员看的核对说明 */
  reason: string
  /** 所有候选杆塔编号（歧义时供逐条确认时改选） */
  candidates: string[]
  /** 是否存在多个相近候选 */
  ambiguous: boolean
  /** 接手人是否已在杆塔工作台核对无误 */
  verified?: boolean
}

export interface EvidenceCredential {
  id: string
  markerId: string
  batchNo?: string
  /** seed-photo=台账里已有照片；field-photo=现场补证；marker-evidence=标识记录自身记载；review-note=复核记录 */
  kind: 'seed-photo' | 'field-photo' | 'marker-evidence' | 'review-note'
  /** 照片编号 / 来源行 id 等 */
  refId?: string
  title: string
  summary: string
  createdAt: string
  revision: number
  /** 凭据效力：已有效 / 待核 / 无效 */
  validity: EvidenceValidity
  /** 是否证明标桩原位置仍有效（构成更正冲突） */
  provesOriginalValid: boolean
}

export interface BatchEvent {
  at: string
  type: 'create' | 'confirm' | 'review' | 'evidence' | 'claim' | 'verify' | 'resubmit' | 'note'
  message: string
}

export interface BatchReceipt {
  status: 'issued' | 'claimed' | 'verified'
  at: string
  claimer?: string
}

export interface BatchItem {
  markerId: string
  rowId: number
  selectedAt: string
  state: BatchItemState
  attribution: Attribution
  evidenceIds: string[]
  /** 冲突标识：存在证明原位置仍有效的新证据时填写 */
  conflict: { reason: string; evidenceId: string; at: string } | null
  todoId?: string
  receipt?: BatchReceipt
  revision: number
  events: BatchEvent[]
}

export interface CorrectionBatch {
  batchNo: string
  createdAt: string
  updatedAt: string
  status: 'submitted' | 'reopened'
  markerIds: string[]
  items: BatchItem[]
  revision: number
  /** 最近一次办理说明（提交/续办/重提结果） */
  lastMessage?: string
}

export interface PoleTodo {
  id: string
  batchNo: string
  markerId: string
  markerRowId: number
  poleNo: string
  poleRowId?: number
  attribution: Attribution
  state: TodoState
  createdAt: string
  claimedAt?: string
  claimer?: string
  verifiedAt?: string
  revision: number
}

export interface SelectionPreviewItem {
  markerId: string
  row: EntryRow
  attribution: Attribution
  conflict: { reason: string; evidenceId: string; summary: string } | null
  evidence: EvidenceCredential[]
}

export interface SelectionPreview {
  items: SelectionPreviewItem[]
  conflictMarkerIds: string[]
}

// ============================================================
// 待更正识别（兼容多种播种编码）
// ============================================================

export const PENDING_STATUS_KEYWORD = '待更正'

const PENDING_FIELD_KEYS = [
  '更正状态',
  '是否待更正',
  '待更正',
  '更正标记',
  'correctionStatus',
  'correction_status',
  'correction',
  'pendingCorrection',
]

const TRUTHY_VALUES = new Set(['是', '待更正', '真', 'true', '1', 'yes', 'y', 'pending'])

export function markerIdOf(row: EntryRow): string {
  return String(row['标桩编号'] ?? '').trim()
}

export function poleNoOf(row: EntryRow): string {
  return String(row['杆塔编号'] ?? '').trim()
}

/** 判断一条标识记录是否属于「待更正清单」。 */
export function isCorrectionPending(row: EntryRow): boolean {
  const status = String(row.status ?? '').trim()
  if (status.includes(PENDING_STATUS_KEYWORD)) return true

  for (const key of PENDING_FIELD_KEYS) {
    if (!(key in row)) continue
    const value = row[key]
    if (value === true) return true
    if (value === false || value === null || value === undefined || value === '') continue
    if (TRUTHY_VALUES.has(String(value).trim().toLowerCase())) return true
  }

  // 约定兜底：M-1 / M-2 / M-3 这类编号且尚未确认/撤回的异常标记视为待更正。
  const marker = markerIdOf(row)
  if (/^M-\d+$/i.test(marker)) {
    if (row.abnormal === true) return true
    if (status && status !== '已确认' && status !== '已撤回') return true
  }
  return false
}

/** 从标识台账中取出待更正标桩，保持台账原有顺序。 */
export function listPendingMarkerRows(postedRows: EntryRow[]): EntryRow[] {
  return postedRows.filter(isCorrectionPending)
}

// ============================================================
// 编号 / 匹配工具
// ============================================================

/** 去掉分隔符与大小写差异，便于 M-1 ↔ POLE-M1 这类约定匹配。 */
export function normalizeCode(code: string): string {
  return String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9一-龥]/g, '')
}

interface CodeToken {
  letters: string
  number: string
  raw: string
}

function codeTokens(code: string): CodeToken[] {
  const tokens: CodeToken[] = []
  const re = /([A-Za-z一-龥]+)?[-_ ]?0*(\d+)/g
  let match: RegExpExecArray | null
  const text = String(code ?? '')
  while ((match = re.exec(text)) !== null) {
    if (!match[2]) continue
    tokens.push({ letters: (match[1] ?? '').toUpperCase(), number: match[2], raw: match[0] })
  }
  return tokens
}

/**
 * 标桩编号与杆塔编号是否指向同一编号体系，例如 M-1 ↔ POLE-M1 / M01 / 杆塔M-1。
 * 带边界，避免 M-1 误匹配 M-10。
 */
export function conventionCodeMatch(markerId: string, poleNo: string): boolean {
  if (!markerId || !poleNo) return false
  if (normalizeCode(markerId) === normalizeCode(poleNo)) return true
  const markerTokens = codeTokens(markerId)
  const poleTokens = codeTokens(poleNo)
  return markerTokens.some((mt) =>
    poleTokens.some((pt) => pt.number === mt.number && (!mt.letters || !pt.letters || pt.letters.includes(mt.letters) || mt.letters.includes(pt.letters))),
  )
}

// ============================================================
// 归属解析：每个标桩独立核对自己的杆塔归属
// ============================================================

const EXPLICIT_POLE_KEYS = [
  '归属杆塔编号',
  '归属杆塔',
  '关联杆塔编号',
  '关联杆塔',
  '对应杆塔编号',
  '对应杆塔',
  '杆塔编号',
  'poleNo',
  'pole_number',
  'poleId',
]

function rowText(row: EntryRow, keys: string[]): string {
  return keys.map((key) => String(row[key] ?? '')).join(' ')
}

interface ScoredAttribution {
  poleNo: string
  poleRowId?: number
  score: number
  match: Attribution['match']
  reason: string
}

/**
 * 解析标桩的归属杆塔。优先级：
 * 显式归属字段 > 现场照片登记的杆塔编号 > 位置描述包含杆塔编号/坐标 > 编号约定。
 */
export function resolveAttribution(
  markerRow: EntryRow,
  poleRows: EntryRow[],
  photoRows: EntryRow[] = [],
): Attribution {
  const marker = markerIdOf(markerRow)
  const scored = new Map<string, ScoredAttribution>()

  const put = (
    poleNo: string,
    poleRowId: number | undefined,
    score: number,
    match: Attribution['match'],
    reason: string,
  ) => {
    const no = poleNo.trim()
    if (!no) return
    const existing = scored.get(no)
    if (!existing || score > existing.score) {
      scored.set(no, { poleNo: no, poleRowId, score, match, reason })
    }
  }

  const findPole = (no: string): EntryRow | undefined =>
    poleRows.find((pole) => poleNoOf(pole) === no.trim() || normalizeCode(poleNoOf(pole)) === normalizeCode(no))

  // 1. 标识记录上的显式归属字段（播种数据可能带扩展字段）
  for (const key of EXPLICIT_POLE_KEYS) {
    const value = String(markerRow[key] ?? '').trim()
    if (!value) continue
    const pole = findPole(value)
    if (pole) {
      put(poleNoOf(pole), Number(pole.id), 100, 'explicit', `标识记录字段「${key}」明确登记归属 ${poleNoOf(pole)}`)
    } else {
      put(value, undefined, 90, 'explicit', `标识记录字段「${key}」登记归属 ${value}，杆塔台账中暂未查到同编号记录`)
    }
  }

  // 2. 引用该标桩的现场照片所登记的杆塔编号
  for (const photo of photoRows) {
    const haystack = rowText(photo, ['照片编号', '拍摄对象', '位置描述', '附注', '杆塔编号'])
    if (marker && !haystack.includes(marker)) continue
    const linkedPole = poleNoOf(photo)
    if (linkedPole) {
      const pole = findPole(linkedPole)
      put(
        linkedPole,
        pole ? Number(pole.id) : undefined,
        80,
        'photo-link',
        `现场照片 ${String(photo['照片编号'] ?? photo.id)} 登记杆塔 ${linkedPole}，且照片指向 ${marker}`,
      )
    }
  }

  // 3. 位置描述里直接出现杆塔编号或坐标
  const location = String(markerRow['位置描述'] ?? '')
  for (const pole of poleRows) {
    const pno = poleNoOf(pole)
    if (pno && location.includes(pno)) {
      put(pno, Number(pole.id), 70, 'location', `位置描述包含杆塔编号 ${pno}，判定 ${marker} 归属该杆塔`)
    }
    const coord = String(pole['经纬坐标'] ?? '').trim()
    if (coord && coord.length >= 4 && location.includes(coord)) {
      put(pno, Number(pole.id), 60, 'coordinate', `位置描述包含 ${pno} 的经纬坐标 ${coord}`)
    }
  }

  // 4. 编号约定 M-1 ↔ POLE-M1 / M01
  for (const pole of poleRows) {
    const pno = poleNoOf(pole)
    if (pno && conventionCodeMatch(marker, pno)) {
      put(pno, Number(pole.id), 45, 'convention', `编号体系对应：标桩 ${marker} 与杆塔 ${pno} 编号一致`)
    }
  }

  const ranked = [...scored.values()].sort((a, b) => b.score - a.score)
  const candidates = ranked.map((item) => item.poleNo)

  if (ranked.length === 0) {
    return {
      poleNo: '',
      match: 'none',
      reason: `未在杆塔台账中找到 ${marker} 的归属线索，请在逐条确认时人工选择归属杆塔`,
      candidates: poleRows.map(poleNoOf).filter(Boolean),
      ambiguous: poleRows.length > 1,
    }
  }

  const best = ranked[0]
  // 高分候选与次高分接近（或同分时多个约定匹配）→ 标记歧义，要求逐条核对
  const tied = ranked.filter((item) => item.poleNo !== best.poleNo && Math.abs(item.score - best.score) <= 10)
  const ambiguous = tied.length > 0 || (best.match === 'convention' && ranked.filter((i) => i.match === 'convention').length > 1)

  return {
    poleNo: best.poleNo,
    poleRowId: best.poleRowId,
    match: best.match,
    reason: best.reason,
    candidates,
    ambiguous,
  }
}

/** 人工在逐条确认时改选归属。 */
export function manualAttribution(poleNo: string, poleRows: EntryRow[], previous?: Attribution): Attribution {
  const pole = poleRows.find((p) => poleNoOf(p) === poleNo.trim() || normalizeCode(poleNoOf(p)) === normalizeCode(poleNo))
  return {
    poleNo: pole ? poleNoOf(pole) : poleNo.trim(),
    poleRowId: pole ? Number(pole.id) : undefined,
    match: 'manual',
    reason: `逐条确认时由现场人员人工核对归属 ${poleNo.trim()}`,
    candidates: previous?.candidates?.length ? previous.candidates : poleRows.map(poleNoOf).filter(Boolean),
    ambiguous: false,
  }
}

// ============================================================
// 冲突证据检测：新照片证明原位置仍有效 → 分流「待核」
// ============================================================

/** 表明「原位置仍然有效」的强信号文案。 */
export const ORIGINAL_VALID_PATTERNS: RegExp[] = [
  /仍有效/,
  /依然有效/,
  /仍然有效/,
  /原位置[^，。；;]{0,8}有效/,
  /位置(仍|依然|仍然|一直)?有效/,
  /原(始|来)?位置(仍|依然|仍然)?在/,
  /未移动/,
  /未移位/,
  /没有移动/,
  /标桩完好/,
  /位置无误/,
  /仍然在位/,
  /仍在原位/,
  /现场照片证明/,
]

const EVIDENCE_VALIDITY_KEYS = ['证据状态', '凭证状态', '有效性', '证据效力', 'validity', 'valid']
const VALID_WORDS = new Set(['有效', '已有效', '属实', 'true', '1', 'yes', 'valid'])

export function textProvesOriginalValid(text: string): boolean {
  return ORIGINAL_VALID_PATTERNS.some((re) => re.test(text))
}

function rowHasValidityFlag(row: EntryRow): boolean {
  for (const key of EVIDENCE_VALIDITY_KEYS) {
    if (!(key in row)) continue
    const value = row[key]
    if (value === true) return true
    if (typeof value === 'string' && VALID_WORDS.has(value.trim().toLowerCase())) return true
  }
  return false
}

export interface ConflictHit {
  reason: string
  evidenceId: string
  summary: string
  credential?: EvidenceCredential
  photoRow?: EntryRow
  markerRow?: EntryRow
}

/**
 * 查找提交前已存在的冲突证据：
 * 台账 photo 模块里指向该标桩、且说明原位置仍有效的新照片，
 * 或证据台账中已登记的有效凭据。
 */
export function findConflictEvidence(
  markerRow: EntryRow,
  photoRows: EntryRow[],
  credentials: EvidenceCredential[] = [],
): ConflictHit | null {
  const marker = markerIdOf(markerRow)

  for (const cred of credentials) {
    if (cred.markerId !== marker) continue
    if (cred.validity === 'rejected') continue
    if (cred.provesOriginalValid || textProvesOriginalValid(`${cred.title} ${cred.summary}`)) {
      return {
        reason: `已有${cred.kind === 'seed-photo' ? '现场照片' : '补证凭据'}「${cred.title}」证明 ${marker} 原位置仍有效，更正前提存在变化，须转待核`,
        evidenceId: cred.id,
        summary: cred.summary,
        credential: cred,
      }
    }
  }

  for (const photo of photoRows) {
    const haystack = rowText(photo, ['照片编号', '拍摄对象', '位置描述', '附注', '标桩编号', '杆塔编号'])
    if (!haystack.includes(marker)) continue
    const proves = textProvesOriginalValid(haystack) || rowHasValidityFlag(photo)
    if (!proves) continue
    const photoNo = String(photo['照片编号'] ?? photo.id)
    const detail = String(photo['附注'] ?? photo['拍摄对象'] ?? '').trim()
    return {
      reason: `提交前的新现场照片 ${photoNo} 证明 ${marker} 原位置仍有效，不能按原更正结论整批确认，须区分待核`,
      evidenceId: `seed-photo:${String(photo.id)}`,
      summary: detail || `照片 ${photoNo} 显示 ${marker} 原位置仍有效`,
      photoRow: photo,
    }
  }

  // 3. 证据直接记载在标识记录自身的文本/扩展字段里（播种夹具可能这样表达新照片结论）
  const selfText = rowText(markerRow, Object.keys(markerRow))
  if (marker && selfText.includes(marker) && textProvesOriginalValid(selfText)) {
    const detail = String(markerRow['附注'] ?? markerRow['位置描述'] ?? '').trim()
    return {
      reason: `标识台账中 ${marker} 的记录已附新照片结论：原位置仍有效，更正前提存在变化，须转待核`,
      evidenceId: `posted-evidence:${String(markerRow.id)}`,
      summary: detail || '标识记录记载新现场照片证明原位置仍有效',
      markerRow,
    }
  }

  return null
}

/** 把标识记录自身记载的有效性说明转换成证据凭据（确定性 id，便于按 id 合并）。 */
export function credentialFromMarkerNote(row: EntryRow, markerId: string, at: string): EvidenceCredential {
  const summary = String(row['附注'] ?? row['位置描述'] ?? '标识记录中的证据说明').trim()
  return {
    id: `posted-evidence:${String(row.id)}`,
    markerId,
    kind: 'marker-evidence',
    refId: String(row.id),
    title: `标识记录 ${markerId} 附带证据`,
    summary,
    createdAt: at,
    revision: 1,
    validity: 'valid',
    provesOriginalValid: true,
  }
}

/** 把台账照片行转换成证据凭据（确定性 id，便于按 id 合并）。 */
export function credentialFromPhoto(photo: EntryRow, markerId: string, at: string): EvidenceCredential {
  const photoNo = String(photo['照片编号'] ?? photo.id)
  const summary = String(photo['附注'] ?? photo['拍摄对象'] ?? `现场照片 ${photoNo}`).trim()
  return {
    id: `seed-photo:${String(photo.id)}`,
    markerId,
    kind: 'seed-photo',
    refId: String(photo.id),
    title: `现场照片 ${photoNo}`,
    summary,
    createdAt: at,
    revision: 1,
    validity: 'valid',
    provesOriginalValid: textProvesOriginalValid(summary) || rowHasValidityFlag(photo),
  }
}

// ============================================================
// 批次号 / 待办 id
// ============================================================

function pad3(value: number): string {
  return String(value).padStart(3, '0')
}

export function formatBatchDate(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
}

/** 生成可读批次号，如 GZPC-20261210-001；同一天按已有批次递增。 */
export function nextBatchNo(existing: CorrectionBatch[], now: Date = new Date()): string {
  const prefix = `GZPC-${formatBatchDate(now)}-`
  const used = new Set(existing.map((batch) => batch.batchNo))
  let seq = existing.filter((batch) => batch.batchNo.startsWith(prefix)).length + 1
  let candidate = `${prefix}${pad3(seq)}`
  while (used.has(candidate)) {
    seq += 1
    candidate = `${prefix}${pad3(seq)}`
  }
  return candidate
}

/** 批次内标桩对应的杆塔待办 id（幂等键：重复提交不会产生第二条）。 */
export function todoIdFor(batchNo: string, markerId: string): string {
  return `TODO::${batchNo}::${markerId}`
}

/** 批次号宽松查找：忽略大小写、空格与连字符差异。 */
export function normalizeBatchNo(no: string): string {
  return String(no ?? '').trim().toUpperCase().replace(/[\s-]/g, '')
}

export function findBatchByNo(batches: CorrectionBatch[], input: string): CorrectionBatch | undefined {
  const target = normalizeBatchNo(input)
  if (!target) return undefined
  return (
    batches.find((batch) => normalizeBatchNo(batch.batchNo) === target) ||
    batches.find((batch) => normalizeBatchNo(batch.batchNo).includes(target) || target.includes(normalizeBatchNo(batch.batchNo)))
  )
}

// ============================================================
// 选择预览 / 批次构建
// ============================================================

export interface ResolveContext {
  poleRows: EntryRow[]
  photoRows: EntryRow[]
  credentials: EvidenceCredential[]
  now?: string
}

/** 根据当前多选计算每条目的归属与冲突（提交前即可读）。 */
export function previewSelection(markerIds: string[], postedRows: EntryRow[], ctx: ResolveContext): SelectionPreview {
  const items: SelectionPreviewItem[] = []
  for (const markerId of markerIds) {
    const row = postedRows.find((r) => markerIdOf(r) === markerId)
    if (!row) continue
    const attribution = resolveAttribution(row, ctx.poleRows, ctx.photoRows)
    const conflict = findConflictEvidence(row, ctx.photoRows, ctx.credentials)
    const evidence = conflict?.credential
      ? [conflict.credential]
      : conflict?.photoRow
        ? [credentialFromPhoto(conflict.photoRow, markerId, ctx.now ?? new Date().toISOString())]
        : conflict?.markerRow
          ? [credentialFromMarkerNote(conflict.markerRow, markerId, ctx.now ?? new Date().toISOString())]
          : []
    items.push({
      markerId,
      row,
      attribution,
      conflict: conflict ? { reason: conflict.reason, evidenceId: conflict.evidenceId, summary: conflict.summary } : null,
      evidence,
    })
  }
  return { items, conflictMarkerIds: items.filter((item) => item.conflict).map((item) => item.markerId) }
}

/** 由预览结果构建一个新批次（每条目独立分流，绝不整批同态）。 */
export function buildBatchFromPreview(batchNo: string, preview: SelectionPreview, now: string): CorrectionBatch {
  const items: BatchItem[] = preview.items.map((item) => {
    const hasConflict = !!item.conflict
    return {
      markerId: item.markerId,
      rowId: Number(item.row.id),
      selectedAt: now,
      state: hasConflict ? 'review' : 'confirmable',
      attribution: item.attribution,
      evidenceIds: item.evidence.map((cred) => cred.id),
      conflict: item.conflict ? { reason: item.conflict.reason, evidenceId: item.conflict.evidenceId, at: now } : null,
      revision: 1,
      events: [
        {
          at: now,
          type: 'create',
          message: hasConflict
            ? `选入批次；检测到冲突证据，分流为「待核」：${item.conflict?.reason ?? ''}`
            : '选入批次；未发现证据冲突，状态「可确认」',
        },
      ],
    }
  })
  const conflictCount = items.filter((item) => item.state === 'review').length
  return {
    batchNo,
    createdAt: now,
    updatedAt: now,
    status: 'submitted',
    markerIds: items.map((item) => item.markerId),
    items,
    revision: 1,
    lastMessage: `批次已提交：共 ${items.length} 个标桩，${items.length - conflictCount} 个可逐条确认，${conflictCount} 个待核`,
  }
}

/** 由批次条目生成杆塔工作台待办（幂等）。 */
export function buildTodoFromItem(batch: CorrectionBatch, item: BatchItem): PoleTodo {
  const now = new Date().toISOString()
  return {
    id: todoIdFor(batch.batchNo, item.markerId),
    batchNo: batch.batchNo,
    markerId: item.markerId,
    markerRowId: item.rowId,
    poleNo: item.attribution.poleNo,
    poleRowId: item.attribution.poleRowId,
    attribution: item.attribution,
    state: 'open',
    createdAt: now,
    revision: 1,
  }
}

// ============================================================
// 凭据合并：并发补证 / 复核不得覆盖已有效凭据
// ============================================================

/**
 * 按 id 合并凭据。规则：
 * - 新 id 追加；
 * - 已存在的「有效」凭据永远不会被低版本/待核写入覆盖内容与效力；
 * - 其余情况仅在 revision 不回退时更新。
 */
export function mergeCredentials(existing: EvidenceCredential[], incoming: EvidenceCredential[]): EvidenceCredential[] {
  const byId = new Map<string, EvidenceCredential>()
  for (const cred of existing) byId.set(cred.id, cloneCredential(cred))
  for (const next of incoming) {
    const current = byId.get(next.id)
    if (!current) {
      byId.set(next.id, cloneCredential(next))
      continue
    }
    if (current.validity === 'valid' && next.validity !== 'valid') {
      // 已有效的凭据不允许被并发的待核/无效提交降级或覆盖
      continue
    }
    if (next.revision < current.revision) continue
    if (next.revision === current.revision && next.createdAt < current.createdAt) continue
    byId.set(next.id, mergeCredentialFields(current, next))
  }
  return [...byId.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
}

function mergeCredentialFields(current: EvidenceCredential, next: EvidenceCredential): EvidenceCredential {
  return {
    ...current,
    ...next,
    // 效力升级只能前进（pending/rejected → valid 由复核动作显式触发）
    validity: validityRank(next.validity) >= validityRank(current.validity) ? next.validity : current.validity,
    revision: Math.max(current.revision, next.revision),
  }
}

function validityRank(v: EvidenceValidity): number {
  return v === 'rejected' ? 0 : v === 'pending' ? 1 : 2
}

function cloneCredential(cred: EvidenceCredential): EvidenceCredential {
  return { ...cred }
}

/** 复核通过时，把条目关联的待核凭据升级为有效；已有效凭据保持不动。 */
export function acceptItemEvidence(credentials: EvidenceCredential[], item: BatchItem): EvidenceCredential[] {
  return credentials.map((cred) =>
    item.evidenceIds.includes(cred.id) && cred.validity === 'pending'
      ? { ...cred, validity: 'valid' as EvidenceValidity, revision: cred.revision + 1 }
      : cred,
  )
}
