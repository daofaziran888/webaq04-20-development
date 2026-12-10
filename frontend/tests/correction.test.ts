// @ts-nocheck
/**
 * 更正批次领域与服务测试：
 * - 待更正识别 / 归属解析 / 冲突证据分流
 * - 一次提交 M-1、M-3（M-2 不选）
 * - 逐条确认生成杆塔待办、领取回执
 * - 补证 + 复核并发合并不覆盖有效凭据
 * - 再次提交不回退已领取的 M-1，两条归属分别核对
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { saveRows } from '@/data/local-store'
import {
  claimPoleTodo,
  confirmBatchItem,
  createCorrectionBatch,
  getBatch,
  listEvidenceCredentials,
  listPendingMarkers,
  listPoleTodos,
  resubmitBatch,
  addFieldEvidence,
  submitReview,
  verifyPoleAttribution,
  findBatchByNo,
  resetCorrectionData,
} from '@/api/correction-service'
import {
  conventionCodeMatch,
  isCorrectionPending,
  mergeCredentials,
  resolveAttribution,
  findConflictEvidence,
  nextBatchNo,
  type EvidenceCredential,
} from '@/domain/correction'

function postedRow(overrides) {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '待更正',
    pending: true,
    abnormal: true,
    标桩编号: overrides.marker ?? 'M-1',
    标桩类型: '水泥标桩',
    位置描述: overrides.location ?? 'M-1 标桩位于 POLE-M1 杆塔基础旁',
    登记编号: overrides.marker ?? 'M-1',
    负责人: '现场班组',
    生效版本: 'v0',
    附注: overrides.note ?? '位置待更正',
    ...overrides.extra,
  }
}

function poleRow(id, no) {
  return {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    杆塔编号: no,
    杆塔类型: '角钢塔',
    经纬坐标: `114.${id}0E,30.${id}N`,
    登记编号: no,
    负责人: '巡线员',
    生效版本: 'v1',
    附注: '',
  }
}

function seedScenario() {
  const posted = [
    postedRow({ id: 59, marker: 'M-1', location: 'M-1 标桩位于 POLE-M1 杆塔基础旁' }),
    postedRow({ id: 60, marker: 'M-2', location: 'M-2 标桩位于 POLE-M2 杆塔旁' }),
    postedRow({
      id: 61,
      marker: 'M-3',
      location: 'M-3 标桩原位置在 POLE-M3 杆塔旁，台账登记为移位更正',
      note: '待更正',
    }),
  ]
  // 58 条普通台账记录，凑成 61 条标识记录
  for (let i = 1; i <= 58; i += 1) {
    posted.push({
      id: i,
      status: '已确认',
      pending: false,
      abnormal: false,
      标桩编号: `POST-${String(i).padStart(4, '0')}`,
      标桩类型: '警示桩',
      位置描述: `北岭线路第 ${i} 号标桩`,
      登记编号: `POST-${String(i).padStart(4, '0')}`,
      负责人: '巡线员',
      生效版本: 'v1',
      附注: '',
    })
  }
  const poles = [poleRow(1, 'POLE-M1'), poleRow(2, 'POLE-M2'), poleRow(3, 'POLE-M3')]
  const photos = [
    {
      id: 101,
      status: '已确认',
      pending: false,
      abnormal: false,
      照片编号: 'PHOT-M3-NEW',
      拍摄对象: 'M-3 标桩原位置',
      杆塔编号: 'POLE-M3',
      登记编号: 'PHOT-M3-NEW',
      负责人: '现场班组',
      生效版本: 'v1',
      附注: '2026-12-09 新的现场照片证明 M-3 原位置仍有效，标桩未移动、完好',
    },
  ]
  saveRows('posted', posted)
  saveRows('pole', poles)
  saveRows('photo', photos)
  resetCorrectionData()
  return { posted, poles, photos }
}

beforeEach(() => {
  resetCorrectionData()
})

describe('待更正识别', () => {
  it('识别 status=待更正 与扩展字段标记', () => {
    expect(isCorrectionPending({ id: 1, status: '待更正', pending: true, abnormal: true })).toBe(true)
    expect(isCorrectionPending({ id: 2, status: '待确认', pending: true, abnormal: false, 更正状态: '待更正' })).toBe(true)
    expect(isCorrectionPending({ id: 3, status: '待确认', pending: true, abnormal: false, 待更正: true })).toBe(true)
    expect(isCorrectionPending({ id: 4, status: '已确认', pending: false, abnormal: false, 标桩编号: 'POST-1' })).toBe(false)
  })

  it('M-n 约定兜底：未确认的 M 编号视为待更正', () => {
    expect(isCorrectionPending({ id: 9, status: '草稿', pending: true, abnormal: false, 标桩编号: 'M-9' })).toBe(true)
    expect(isCorrectionPending({ id: 9, status: '已确认', pending: false, abnormal: false, 标桩编号: 'M-9' })).toBe(false)
  })
})

describe('归属解析', () => {
  it('位置描述包含杆塔编号时解析到对应杆塔', () => {
    const row = postedRow({ marker: 'M-1', location: 'M-1 在 POLE-M1 旁' })
    const attr = resolveAttribution(row, [poleRow(1, 'POLE-M1'), poleRow(2, 'POLE-M2')])
    expect(attr.poleNo).toBe('POLE-M1')
    expect(attr.match).toBe('location')
    expect(attr.ambiguous).toBe(false)
  })

  it('编号约定 M-1 匹配 POLE-M1 且不误匹配 M-10', () => {
    expect(conventionCodeMatch('M-1', 'POLE-M1')).toBe(true)
    expect(conventionCodeMatch('M-1', 'POLE-M10')).toBe(false)
    expect(conventionCodeMatch('M-10', 'POLE-M10')).toBe(true)
    const row = postedRow({ marker: 'M-1', location: '北岭步道某处' })
    const attr = resolveAttribution(row, [poleRow(1, 'POLE-M1'), poleRow(10, 'POLE-M10')])
    expect(attr.poleNo).toBe('POLE-M1')
  })

  it('显式归属字段优先级最高', () => {
    const row = postedRow({ marker: 'M-3', location: '某处', extra: { 归属杆塔编号: 'POLE-M3' } })
    const attr = resolveAttribution(row, [poleRow(3, 'POLE-M3'), poleRow(1, 'POLE-M1')])
    expect(attr.poleNo).toBe('POLE-M3')
    expect(attr.match).toBe('explicit')
  })

  it('无任何线索时返回空归属与候选列表', () => {
    const row = postedRow({ marker: 'M-X', location: '不知名位置' })
    const attr = resolveAttribution(row, [poleRow(1, 'POLE-M1')])
    expect(attr.poleNo).toBe('')
    expect(attr.match).toBe('none')
    expect(attr.candidates).toContain('POLE-M1')
  })
})

describe('冲突证据检测', () => {
  it('新照片文案证明原位置仍有效时命中冲突', () => {
    seedScenario()
    const row = postedRow({ id: 61, marker: 'M-3' })
    const photos = [
      { id: 101, 照片编号: 'PHOT-M3-NEW', 拍摄对象: 'M-3', 附注: '照片证明 M-3 原位置仍有效' },
    ]
    const hit = findConflictEvidence(row, photos, [])
    expect(hit).not.toBeNull()
    expect(hit?.evidenceId).toBe('seed-photo:101')
    expect(hit?.reason).toContain('M-3')
  })

  it('冲突证据直接写在 M-3 标识记录文本里时同样分流待核', () => {
    saveRows('posted', [
      postedRow({ id: 61, marker: 'M-3', location: 'M-3 位于 POLE-M3 旁', note: '新现场照片证明 M-3 原位置仍有效，标桩未移动' }),
      postedRow({ id: 59, marker: 'M-1', location: 'M-1 位于 POLE-M1 旁', note: '位置待更正' }),
    ])
    saveRows('pole', [poleRow(3, 'POLE-M3'), poleRow(1, 'POLE-M1')])
    saveRows('photo', [])
    resetCorrectionData()
    const result = createCorrectionBatch(['M-1', 'M-3'])
    expect(result.ok).toBe(true)
    const m3 = result.data.items.find((i) => i.markerId === 'M-3')
    const m1 = result.data.items.find((i) => i.markerId === 'M-1')
    expect(m3.state).toBe('review')
    expect(m3.conflict.evidenceId).toBe('posted-evidence:61')
    expect(m1.state).toBe('confirmable')
    const creds = listEvidenceCredentials()
    expect(creds.find((c) => c.id === 'posted-evidence:61')?.validity).toBe('valid')
  })
})

describe('更正批次端到端生命周期', () => {
  it('M-1 与 M-3 一次提交后分流：M-1 可确认、M-3 待核，M-2 不进批次', () => {
    seedScenario()
    const result = createCorrectionBatch(['M-1', 'M-3'])
    expect(result.ok).toBe(true)
    const batch = result.data
    expect(batch.markerIds).toEqual(['M-1', 'M-3'])
    expect(batch.batchNo).toMatch(/^GZPC-\d{8}-\d{3}$/)
    const m1 = batch.items.find((i) => i.markerId === 'M-1')
    const m3 = batch.items.find((i) => i.markerId === 'M-3')
    expect(m1.state).toBe('confirmable')
    expect(m1.attribution.poleNo).toBe('POLE-M1')
    expect(m3.state).toBe('review')
    expect(m3.conflict).not.toBeNull()
    expect(m3.attribution.poleNo).toBe('POLE-M3')

    // M-2 仍在待更正清单（台账里仍是待更正）
    const pendingIds = listPendingMarkers().map((r) => r['标桩编号'])
    expect(pendingIds).toContain('M-2')
    expect(pendingIds).toContain('M-1')
    expect(pendingIds).toContain('M-3')
  })

  it('逐条确认 M-1 生成杆塔待办；领取回写批次回执；M-3 复核后生成各自待办', () => {
    seedScenario()
    const batch = createCorrectionBatch(['M-1', 'M-3']).data
    const batchNo = batch.batchNo

    const confirm1 = confirmBatchItem(batchNo, 'M-1')
    expect(confirm1.ok).toBe(true)
    let todos = listPoleTodos()
    expect(todos).toHaveLength(1)
    expect(todos[0].markerId).toBe('M-1')
    expect(todos[0].poleNo).toBe('POLE-M1')
    expect(todos[0].state).toBe('open')

    // 领取 M-1
    const claim = claimPoleTodo(todos[0].id, '夜班接手人')
    expect(claim.ok).toBe(true)
    todos = listPoleTodos()
    expect(todos[0].state).toBe('claimed')
    expect(todos[0].claimer).toBe('夜班接手人')

    const reopened = getBatch(batchNo)
    const item1 = reopened.items.find((i) => i.markerId === 'M-1')
    expect(item1.state).toBe('claimed')
    expect(item1.receipt.status).toBe('claimed')

    // M-3 先补证（并发式追加），再复核通过
    const ev = addFieldEvidence(batchNo, 'M-3', {
      summary: '现场补拍 M-3 原位照片两张，标桩基础完好，坐标与原台账一致',
      photoNo: 'PHOT-M3-SUP-01',
    })
    expect(ev.ok).toBe(true)
    const review = submitReview(batchNo, 'M-3', 'confirm', '证据充分')
    expect(review.ok).toBe(true)
    todos = listPoleTodos()
    expect(todos.map((t) => t.markerId).sort()).toEqual(['M-1', 'M-3'])
    const m3Todo = todos.find((t) => t.markerId === 'M-3')
    expect(m3Todo.poleNo).toBe('POLE-M3')

    // 两条归属分别核对
    expect(verifyPoleAttribution(todos.find((t) => t.markerId === 'M-1').id).ok).toBe(true)
    expect(verifyPoleAttribution(m3Todo.id).ok).toBe(true)
    const afterVerify = listPoleTodos()
    expect(afterVerify.map((t) => t.state).sort()).toEqual(['verified', 'verified'])
  })

  it('再次提交原批次不重置已领取的 M-1，也不产生重复待办', () => {
    seedScenario()
    const batchNo = createCorrectionBatch(['M-1', 'M-3']).data.batchNo
    confirmBatchItem(batchNo, 'M-1')
    const m1TodoId = listPoleTodos()[0].id
    claimPoleTodo(m1TodoId)

    // 模拟下一班凭原批次号打开后再次提交
    const resub = resubmitBatch(batchNo)
    expect(resub.ok).toBe(true)
    expect(resub.data.preservedClaimed).toContain('M-1')
    expect(resub.data.waitingReview).toContain('M-3')
    expect(listPoleTodos()).toHaveLength(1)
    const m1 = listPoleTodos().find((t) => t.markerId === 'M-1')
    expect(m1.state).toBe('claimed')
    expect(m1.id).toBe(m1TodoId)

    // 对已领取条目重复确认也是幂等空操作
    const again = confirmBatchItem(batchNo, 'M-1')
    expect(again.ok).toBe(true)
    expect(listPoleTodos()).toHaveLength(1)
    expect(listPoleTodos().find((t) => t.markerId === 'M-1').state).toBe('claimed')

    // M-3 续办：补证 + 复核 + 再次提交，生成第二条归属待办
    addFieldEvidence(batchNo, 'M-3', { summary: '继续补证：M-3 原位置照片有效' })
    submitReview(batchNo, 'M-3', 'confirm')
    const resub2 = resubmitBatch(batchNo)
    expect(resub2.data.alreadyConfirmed).toContain('M-3')
    expect(listPoleTodos()).toHaveLength(2)
  })

  it('批次号支持宽松查找', () => {
    seedScenario()
    const no = createCorrectionBatch(['M-1']).data.batchNo
    expect(findBatchByNo(no.replace(/-/g, ' '))?.batchNo).toBe(no)
    expect(findBatchByNo(no.toLowerCase())?.batchNo).toBe(no)
    expect(findBatchByNo('GZPC-NOPE')).toBeUndefined()
  })

  it('批次号按日期递增且格式稳定', () => {
    const base = []
    const no1 = nextBatchNo(base, new Date('2026-12-10T08:00:00Z'))
    expect(no1).toBe('GZPC-20261210-001')
    const no2 = nextBatchNo([{ batchNo: no1 }], new Date('2026-12-10T09:00:00Z'))
    expect(no2).toBe('GZPC-20261210-002')
  })
})

describe('凭据并发合并', () => {
  it('已有效的凭据不会被并发的待核写入覆盖或降级', () => {
    const validPhoto: EvidenceCredential = {
      id: 'seed-photo:101',
      markerId: 'M-3',
      kind: 'seed-photo',
      title: '现场照片 PHOT-M3-NEW',
      summary: '照片证明 M-3 原位置仍有效',
      createdAt: '2026-12-09T10:00:00Z',
      revision: 1,
      validity: 'valid',
      provesOriginalValid: true,
    }
    // 并发的复核/补证快照尝试用旧版本把它写成 pending
    const staleWrite: EvidenceCredential = { ...validPhoto, validity: 'pending', revision: 1 }
    const merged = mergeCredentials([validPhoto], [staleWrite])
    const kept = merged.find((c) => c.id === 'seed-photo:101')
    expect(kept.validity).toBe('valid')
    expect(kept.summary).toContain('仍有效')

    // 新补证凭据追加保留
    const supplement: EvidenceCredential = {
      id: 'EV-1',
      markerId: 'M-3',
      kind: 'field-photo',
      title: '现场补证',
      summary: '补拍照片',
      createdAt: '2026-12-10T12:00:00Z',
      revision: 1,
      validity: 'pending',
      provesOriginalValid: false,
    }
    const merged2 = mergeCredentials(merged, [supplement])
    expect(merged2).toHaveLength(2)
    expect(merged2.find((c) => c.id === 'seed-photo:101').validity).toBe('valid')
    expect(merged2.find((c) => c.id === 'EV-1').validity).toBe('pending')
  })

  it('两次连续补证（模拟两个标签页并发提交）都不丢凭据', () => {
    seedScenario()
    const batchNo = createCorrectionBatch(['M-3']).data.batchNo
    const r1 = addFieldEvidence(batchNo, 'M-3', { summary: '补证 A：第一张' })
    const r2 = addFieldEvidence(batchNo, 'M-3', { summary: '补证 B：第二张' })
    expect(r1.ok && r2.ok).toBe(true)
    const creds = listEvidenceCredentials()
    const summaries = creds.map((c) => c.summary)
    expect(summaries).toContain('补证 A：第一张')
    expect(summaries).toContain('补证 B：第二张')
    // 种子有效照片凭据仍在
    expect(creds.find((c) => c.id === 'seed-photo:101')?.validity).toBe('valid')
  })
})
