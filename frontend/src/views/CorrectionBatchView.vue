<template>
  <section class="page correction-page" data-testid="correction-page">
    <!-- ================= 批次详情 / 凭批次号续办 ================= -->
    <template v-if="activeBatchNo">
      <header class="page-head detail-head">
        <div>
          <h2>更正批次</h2>
          <p class="page-desc">逐条确认标桩归属；证据变化的标桩分流「待核」；杆塔工作台领取后回执写入本批次。</p>
        </div>
        <div class="page-actions">
          <RouterLink class="btn" to="/correction" data-testid="back-to-new">新建批次</RouterLink>
          <button class="btn primary" type="button" data-testid="resubmit-batch" :disabled="resubmitting" @click="onResubmit">
            {{ resubmitting ? '提交中…' : '再次提交原批次' }}
          </button>
        </div>
      </header>

      <article class="batch-meta-card" data-testid="batch-meta">
        <div class="batch-no-line">
          <span class="meta-label">批次号</span>
          <strong class="batch-no" data-testid="batch-no">{{ batch?.batchNo ?? activeBatchNo }}</strong>
          <button class="btn ghost small" type="button" data-testid="copy-batch-no" @click="copyBatchNo">复制批次号</button>
          <span class="batch-status" :data-status="batch?.status">{{ batch?.status === 'reopened' ? '已续办' : '已提交' }}</span>
        </div>
        <p v-if="message" class="batch-message" role="status" data-testid="batch-message">{{ message }}</p>
        <p class="page-desc meta-times">
          创建于 {{ formatTime(batch?.createdAt) }} · 最近更新 {{ formatTime(batch?.updatedAt) }}
        </p>
        <RouterLink class="inline-link" to="/pole" data-testid="goto-pole-workbench">前往杆塔工作台核对 / 领取待办 →</RouterLink>
      </article>

      <div class="batch-items" data-testid="batch-items">
        <article
          v-for="item in batch?.items ?? []"
          :key="item.markerId"
          class="batch-item-card"
          :data-testid="`batch-item-${item.markerId}`"
          :data-state="item.state"
        >
          <header class="item-head">
            <h3>标桩 {{ item.markerId }}</h3>
            <span class="state-badge" :class="`state-${item.state}`" :data-testid="`item-state-${item.markerId}`">
              {{ stateLabel(item.state) }}
            </span>
          </header>

          <div class="attribution-box" :data-testid="`attribution-${item.markerId}`">
            <span class="box-label">归属杆塔（须分别核对）</span>
            <strong class="pole-no">{{ item.attribution.poleNo || '未确定归属' }}</strong>
            <span class="match-reason">{{ item.attribution.reason }}</span>
            <span v-if="item.attribution.verified" class="verified-tag" :data-testid="`attribution-verified-${item.markerId}`">归属已核对无误</span>
            <label v-if="item.state === 'confirmable' || item.state === 'review'" class="attr-select">
              <span>归属改选</span>
              <select
                :value="item.attribution.poleNo"
                :data-testid="`attribution-select-${item.markerId}`"
                @change="onChooseAttribution(item, $event)"
              >
                <option value="">请选择归属杆塔</option>
                <option v-for="poleNo in poleOptions" :key="poleNo" :value="poleNo">{{ poleNo }}</option>
              </select>
            </label>
          </div>

          <div v-if="item.conflict" class="conflict-box" :data-testid="`conflict-${item.markerId}`">
            <span class="conflict-title">冲突标识：{{ item.markerId }}</span>
            <p>{{ item.conflict.reason }}</p>
          </div>

          <div class="evidence-list" :data-testid="`evidence-${item.markerId}`">
            <h4>证据凭据（{{ itemEvidence(item).length }}）</h4>
            <ul>
              <li v-for="cred in itemEvidence(item)" :key="cred.id" :data-validity="cred.validity" :data-testid="`credential-${cred.id}`">
                <div class="cred-head">
                  <span class="cred-title">{{ cred.title }}</span>
                  <span class="cred-badge" :class="`cred-${cred.validity}`">{{ validityLabel(cred.validity) }}</span>
                </div>
                <p class="cred-summary">{{ cred.summary }}</p>
                <span class="cred-meta">{{ cred.kind === 'seed-photo' ? '台账已有照片' : cred.kind === 'field-photo' ? '现场补证' : cred.kind === 'marker-evidence' ? '标识台账记载' : '复核记录' }} · {{ formatTime(cred.createdAt) }}</span>
              </li>
              <li v-if="!itemEvidence(item).length" class="muted">暂无证据凭据</li>
            </ul>
          </div>

          <div v-if="item.receipt" class="receipt-box" :data-testid="`receipt-${item.markerId}`">
            <span class="receipt-label">批次回执</span>
            <strong>{{ receiptLabel(item.receipt.status) }}</strong>
            <span v-if="item.receipt.claimer"> · 领取人：{{ item.receipt.claimer }}</span>
            <span v-if="item.receipt.at"> · {{ formatTime(item.receipt.at) }}</span>
          </div>

          <div class="item-actions">
            <button
              v-if="item.state === 'confirmable'"
              class="btn primary"
              type="button"
              :data-testid="`confirm-item-${item.markerId}`"
              @click="onConfirm(item)"
            >
              逐条确认 {{ item.markerId }}
            </button>
            <template v-if="item.state === 'review'">
              <button class="btn" type="button" :data-testid="`supplement-open-${item.markerId}`" @click="toggleSupplement(item.markerId)">
                现场补证
              </button>
              <button class="btn primary" type="button" :data-testid="`review-confirm-${item.markerId}`" @click="onReviewConfirm(item)">
                复核通过并确认 {{ item.markerId }}
              </button>
              <button class="btn ghost" type="button" :data-testid="`review-hold-${item.markerId}`" @click="onReviewHold(item)">
                维持待核
              </button>
            </template>
            <RouterLink v-if="item.state === 'confirmed'" class="btn" to="/pole" :data-testid="`goto-pole-${item.markerId}`">
              前往杆塔工作台领取
            </RouterLink>
            <RouterLink v-if="item.state === 'claimed' || item.state === 'verified'" class="btn ghost" to="/pole">
              查看杆塔待办 / 核对归属
            </RouterLink>
          </div>

          <form
            v-if="supplementing === item.markerId"
            class="supplement-form"
            :data-testid="`supplement-form-${item.markerId}`"
            @submit.prevent="onAddEvidence(item)"
          >
            <label class="form-field">
              <span>照片编号（可选）</span>
              <input v-model="evidencePhotoNo[item.markerId]" :data-testid="`evidence-photo-${item.markerId}`" placeholder="如 PHOT-M3-02" />
            </label>
            <label class="form-field">
              <span>补证说明</span>
              <textarea
                v-model="evidenceNote[item.markerId]"
                rows="2"
                :data-testid="`evidence-note-${item.markerId}`"
                placeholder="照片内容、拍摄位置、是否证明原位置仍有效…"
              ></textarea>
            </label>
            <div class="page-actions">
              <button class="btn" type="button" @click="supplementing = ''">取消</button>
              <button class="btn primary" type="submit" :data-testid="`evidence-submit-${item.markerId}`">提交补证</button>
            </div>
          </form>

          <details class="event-trail">
            <summary>办理记录（{{ item.events.length }}）</summary>
            <ul>
              <li v-for="(event, index) in item.events" :key="index">{{ formatTime(event.at) }} — {{ event.message }}</li>
            </ul>
          </details>
        </article>
      </div>
    </template>

    <!-- ================= 新建批次：待更正清单多选 ================= -->
    <template v-else>
      <header class="page-head">
        <div>
          <h2>更正批次</h2>
          <p class="page-desc">在待更正清单里多选标桩，一次提交；系统逐条核对归属与证据，生成杆塔工作台待办。</p>
        </div>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="focus-lookup" @click="focusLookup">按批次号打开台账</button>
        </div>
      </header>

      <form class="lookup-bar" data-testid="batch-lookup" @submit.prevent="onLookup">
        <label class="lookup-field">
          <span>原批次号</span>
          <input
            ref="lookupInputEl"
            v-model="lookupNo"
            type="text"
            data-testid="batch-lookup-input"
            placeholder="输入批次号，如 GZPC-20261210-001"
            autocomplete="off"
          />
        </label>
        <button class="btn primary" type="submit" data-testid="batch-lookup-btn">按批次号打开</button>
      </form>
      <p v-if="lookupError" class="error-text lookup-error" data-testid="lookup-error">{{ lookupError }}</p>

      <!-- 已选汇总 / 冲突标识 / 提交：紧凑置顶，390×844 下页首 960px 内可读可提交 -->
      <div class="batch-summary-bar" data-testid="selection-summary">
        <div class="summary-head">
          <span class="summary-title">已选汇总</span>
          <span class="summary-count" data-testid="selected-count">已选 {{ selectedIds.length }} 项</span>
          <button class="link clear-link" type="button" data-testid="clear-selection" @click="clearSelection">清空选择</button>
        </div>
        <div class="selected-chips" data-testid="selected-chips">
          <span v-for="id in selectedIds" :key="id" class="chip" :data-testid="`selected-chip-${id}`">{{ id }}</span>
          <span v-if="!selectedIds.length" class="muted">尚未勾选标桩</span>
        </div>
        <div class="conflict-summary" data-testid="conflict-summary">
          <span class="conflict-title">冲突标识</span>
          <template v-if="preview.conflictMarkerIds.length">
            <div
              v-for="item in previewItemsWithConflict"
              :key="item.markerId"
              class="conflict-line"
              :data-testid="`preview-conflict-${item.markerId}`"
            >
              <strong>{{ item.markerId }}</strong>
              <span>{{ item.conflict?.reason }}</span>
            </div>
          </template>
          <span v-else class="muted" data-testid="conflict-none">暂无冲突标识（选中带新证据的标桩后在此提示）</span>
        </div>
        <div class="summary-actions">
          <button
            class="btn primary submit-batch-btn"
            type="button"
            data-testid="batch-submit"
            :disabled="!selectedIds.length || submitting"
            @click="onSubmit"
          >
            {{ submitting ? '提交中…' : `提交更正批次（${selectedIds.length} 个标桩）` }}
          </button>
          <p class="submit-hint">未勾选的标桩（如 M-2）不会进入本次批次，保持原待更正状态</p>
        </div>
        <p v-if="formMessage" class="error-text form-message" role="alert" data-testid="form-message">{{ formMessage }}</p>
      </div>

      <div class="pending-list-card" data-testid="pending-list">
        <div class="list-head">
          <h3>待更正清单（{{ pendingRows.length }}）</h3>
          <label class="select-all">
            <input type="checkbox" :checked="allSelected" data-testid="select-all-pending" @change="toggleAll" />
            <span>全选清单</span>
          </label>
        </div>
        <ul class="pending-rows">
          <li
            v-for="row in pendingRows"
            :key="String(row.id)"
            class="pending-row"
            :data-testid="`pending-row-${markerIdOf(row)}`"
          >
            <label class="pending-label">
              <input
                type="checkbox"
                class="pending-checkbox"
                :data-testid="`pending-check-${markerIdOf(row)}`"
                :checked="selectedIds.includes(markerIdOf(row))"
                @change="toggleSelect(markerIdOf(row), $event)"
              />
              <span class="pending-main">
                <span class="pending-id-line">
                  <strong class="pending-id">{{ markerIdOf(row) }}</strong>
                  <span class="pending-type">{{ String(row['标桩类型'] ?? '—') }}</span>
                  <span class="pending-state-badge">待更正</span>
                </span>
                <span class="pending-meta">{{ String(row['位置描述'] ?? '—') }}</span>
                <span class="pending-attr" :data-testid="`pending-attr-${markerIdOf(row)}`">
                  归属预判：{{ previewAttribution(markerIdOf(row)) }}
                </span>
              </span>
            </label>
          </li>
          <li v-if="!pendingRows.length" class="empty-state">
            当前没有待更正标桩。可在「标识标记」台账登记新记录，或用上方批次号打开历史批次。
          </li>
        </ul>
      </div>

      <div class="batch-list-card" data-testid="batch-list-card">
        <h3>更正批次记录（{{ batches.length }}）</h3>
        <ul class="batch-list">
          <li v-for="batch in batches" :key="batch.batchNo">
            <RouterLink
              class="batch-list-link"
              :to="`/correction/${encodeURIComponent(batch.batchNo)}`"
              :data-testid="`batch-link-${batch.batchNo}`"
            >
              <strong data-testid="batch-list-no">{{ batch.batchNo }}</strong>
              <span class="batch-list-meta">
                {{ batch.markerIds.join('、') }} · {{ batch.status === 'reopened' ? '已续办' : '已提交' }} · {{ formatTime(batch.updatedAt) }}
              </span>
            </RouterLink>
          </li>
          <li v-if="!batches.length" class="empty-state">还没有更正批次，勾选上方待更正标桩后提交即可创建。</li>
        </ul>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import {
  addFieldEvidence,
  confirmBatchItem,
  createCorrectionBatch,
  findBatchByNo,
  listBatches,
  listEvidenceCredentials,
  listPendingMarkers,
  resubmitBatch,
  submitReview,
  setItemAttribution,
  previewSelected,
} from '@/api/correction-service'
import { listRows } from '@/data/local-store'
import { subscribeCorrectionChanges } from '@/data/correction-store'
import {
  markerIdOf,
  type BatchItem,
  type CorrectionBatch,
  type EvidenceCredential,
  type SelectionPreview,
} from '@/domain/correction'
import type { EntryRow } from '@/data/types'

const route = useRoute()
const router = useRouter()

const routeBatchNo = computed(() => {
  const param = route.params.batchNo
  const query = route.query.batch
  return String(param ?? query ?? '').trim()
})
const activeBatchNo = ref(routeBatchNo.value)

const pendingRows = ref<EntryRow[]>([])
const poleRows = ref<EntryRow[]>([])
const batches = ref<CorrectionBatch[]>([])
const evidence = ref<EvidenceCredential[]>([])
const selectedIds = ref<string[]>([])
const preview = ref<SelectionPreview>({ items: [], conflictMarkerIds: [] })
const lookupNo = ref('')
const lookupError = ref('')
const lookupInputEl = ref<HTMLInputElement | null>(null)
const formMessage = ref('')
const message = ref('')
const submitting = ref(false)
const resubmitting = ref(false)
const batch = ref<CorrectionBatch | null>(null)
const supplementing = ref<string>('')
const evidenceNote = ref<Record<string, string>>({})
const evidencePhotoNo = ref<Record<string, string>>({})
const storeTick = ref(0)

let unsubscribe: (() => void) | null = null

const poleOptions = computed(() => poleRows.value.map((row) => String(row['杆塔编号'] ?? '').trim()).filter(Boolean))
const allSelected = computed(
  () => pendingRows.value.length > 0 && pendingRows.value.every((row) => selectedIds.value.includes(markerIdOf(row))),
)
const previewItemsWithConflict = computed(() => preview.value.items.filter((item) => item.conflict))

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function stateLabel(state: BatchItem['state']): string {
  switch (state) {
    case 'confirmable':
      return '可确认'
    case 'review':
      return '待核 · 待复核'
    case 'confirmed':
      return '已确认 · 待领取'
    case 'claimed':
      return '已领取'
    case 'verified':
      return '已领取 · 归属已核对'
    default:
      return state
  }
}

function validityLabel(validity: EvidenceCredential['validity']): string {
  return validity === 'valid' ? '有效凭据' : validity === 'pending' ? '待核凭据' : '无效凭据'
}

function receiptLabel(status: NonNullable<BatchItem['receipt']>['status']): string {
  if (status === 'claimed') return '杆塔工作台已领取（回执）'
  if (status === 'verified') return '归属已核对（回执）'
  return '杆塔待办已生成（待领取）'
}

function itemEvidence(item: BatchItem): EvidenceCredential[] {
  void storeTick.value
  return item.evidenceIds
    .map((id) => evidence.value.find((cred) => cred.id === id))
    .filter((cred): cred is EvidenceCredential => !!cred)
}

function previewAttribution(markerId: string): string {
  const item = preview.value.items.find((candidate) => candidate.markerId === markerId)
  if (!item) {
    // 未勾选时给一个轻量预判
    const row = pendingRows.value.find((candidate) => markerIdOf(candidate) === markerId)
    if (!row) return '—'
    return '勾选后解析归属杆塔'
  }
  return item.attribution.poleNo ? `${item.attribution.poleNo}（${item.attribution.reason}）` : '未匹配到杆塔，需人工选择'
}

function refreshNewMode(): void {
  pendingRows.value = listPendingMarkers()
  poleRows.value = listRows('pole')
  batches.value = listBatches()
  evidence.value = listEvidenceCredentials()
  refreshPreview()
}

function refreshPreview(): void {
  preview.value = previewSelected(selectedIds.value)
}

function reloadBatch(): void {
  evidence.value = listEvidenceCredentials()
  poleRows.value = listRows('pole')
  if (activeBatchNo.value) {
    batch.value = findBatchByNo(activeBatchNo.value) ?? null
    if (batch.value && batch.value.batchNo !== activeBatchNo.value) {
      activeBatchNo.value = batch.value.batchNo
    }
  }
}

function refreshAll(): void {
  storeTick.value += 1
  refreshNewMode()
  reloadBatch()
}

function toggleSelect(markerId: string, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  if (checked) {
    if (!selectedIds.value.includes(markerId)) selectedIds.value = [...selectedIds.value, markerId]
  } else {
    selectedIds.value = selectedIds.value.filter((id) => id !== markerId)
  }
  formMessage.value = ''
  refreshPreview()
}

function toggleAll(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked
  if (checked) {
    selectedIds.value = pendingRows.value.map((row) => markerIdOf(row))
  } else {
    selectedIds.value = []
  }
  refreshPreview()
}

function clearSelection(): void {
  selectedIds.value = []
  refreshPreview()
}

function focusLookup(): void {
  lookupInputEl.value?.focus()
}

function onLookup(): void {
  lookupError.value = ''
  const no = lookupNo.value.trim()
  if (!no) {
    lookupError.value = '请输入批次号'
    return
  }
  const found = findBatchByNo(no)
  if (!found) {
    lookupError.value = `没有查到批次号「${no}」，请核对原批次号`
    return
  }
  router.push(`/correction/${encodeURIComponent(found.batchNo)}`)
}

async function onSubmit(): Promise<void> {
  if (!selectedIds.value.length) return
  submitting.value = true
  formMessage.value = ''
  try {
    const result = createCorrectionBatch(selectedIds.value)
    if (!result.ok || !result.data) {
      formMessage.value = result.message
      return
    }
    router.replace(`/correction/${encodeURIComponent(result.data.batchNo)}`)
  } finally {
    submitting.value = false
  }
}

async function onConfirm(item: BatchItem): Promise<void> {
  message.value = ''
  const result = confirmBatchItem(activeBatchNo.value, item.markerId)
  message.value = result.message
  if (!result.ok) {
    window.alert(result.message)
  }
  reloadBatch()
}

async function onReviewConfirm(item: BatchItem): Promise<void> {
  message.value = ''
  const result = submitReview(activeBatchNo.value, item.markerId, 'confirm')
  message.value = result.message
  if (!result.ok) window.alert(result.message)
  reloadBatch()
}

function onReviewHold(item: BatchItem): void {
  const result = submitReview(activeBatchNo.value, item.markerId, 'hold', '现场证据仍需补充')
  message.value = result.message
  reloadBatch()
}

function toggleSupplement(markerId: string): void {
  supplementing.value = supplementing.value === markerId ? '' : markerId
  if (evidenceNote.value[markerId] === undefined) evidenceNote.value[markerId] = ''
  if (evidencePhotoNo.value[markerId] === undefined) evidencePhotoNo.value[markerId] = ''
}

function onAddEvidence(item: BatchItem): void {
  const summary = evidenceNote.value[item.markerId] ?? ''
  const photoNo = evidencePhotoNo.value[item.markerId] ?? ''
  const result = addFieldEvidence(activeBatchNo.value, item.markerId, { summary, photoNo })
  message.value = result.message
  if (!result.ok) {
    window.alert(result.message)
    return
  }
  supplementing.value = ''
  evidenceNote.value[item.markerId] = ''
  evidencePhotoNo.value[item.markerId] = ''
  reloadBatch()
}

function onChooseAttribution(item: BatchItem, event: Event): void {
  const poleNo = (event.target as HTMLSelectElement).value
  if (!poleNo) return
  const result = setItemAttribution(activeBatchNo.value, item.markerId, poleNo)
  message.value = result.message
  reloadBatch()
}

async function onResubmit(): Promise<void> {
  resubmitting.value = true
  message.value = ''
  try {
    const result = resubmitBatch(activeBatchNo.value)
    message.value = result.message
    if (!result.ok) window.alert(result.message)
    reloadBatch()
    refreshNewMode()
  } finally {
    resubmitting.value = false
  }
}

async function copyBatchNo(): Promise<void> {
  const no = batch.value?.batchNo ?? activeBatchNo.value
  try {
    await navigator.clipboard.writeText(no)
    message.value = `批次号 ${no} 已复制`
  } catch {
    message.value = `批次号：${no}`
  }
}

onMounted(() => {
  activeBatchNo.value = routeBatchNo.value
  refreshAll()
  unsubscribe = subscribeCorrectionChanges(() => {
    storeTick.value += 1
    refreshAll()
  })
  window.addEventListener('focus', refreshAll)
})

onUnmounted(() => {
  unsubscribe?.()
  window.removeEventListener('focus', refreshAll)
})
</script>

<style scoped>
.correction-page {
  --batch-brand: #175849;
}
.detail-head {
  flex-wrap: wrap;
}
.batch-meta-card,
.pending-list-card,
.batch-list-card,
.batch-item-card,
.lookup-bar {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  margin-bottom: 14px;
}
.lookup-bar {
  display: flex;
  gap: 10px;
  align-items: flex-end;
  padding: 12px 14px;
}
.lookup-field {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.lookup-field input {
  width: 100%;
  border: 1px solid #9eafa4;
  border-radius: 8px;
  padding: 10px;
  font: inherit;
  font-size: 14px;
}
.lookup-error {
  margin: -6px 0 10px;
  font-size: 13px;
}
/* 置顶汇总条：紧凑、吸顶，保证 390×844 下页首 960px 内可读可提交 */
.batch-summary-bar {
  position: sticky;
  top: 0;
  z-index: 30;
  background: #ffffff;
  border: 1px solid #b9cfc4;
  border-left: 5px solid var(--batch-brand);
  border-radius: 12px;
  padding: 12px 14px;
  margin: 4px 0 14px;
  box-shadow: 0 8px 24px rgb(23 60 50 / 12%);
}
.summary-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.summary-title {
  font-size: 15px;
  font-weight: 800;
  color: var(--batch-brand);
}
.summary-count {
  font-size: 13px;
  font-weight: 700;
  background: #dce9cc;
  color: #163e32;
  border-radius: 999px;
  padding: 2px 10px;
}
.clear-link {
  margin-left: auto;
  font-size: 13px;
}
.selected-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
  min-height: 24px;
}
.chip {
  background: #e6ede7;
  border: 1px solid #b9cfc4;
  color: #163e32;
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 13px;
  font-weight: 700;
}
.conflict-summary {
  border-top: 1px dashed var(--border);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.conflict-title {
  font-size: 13px;
  font-weight: 800;
  color: #b42318;
}
.conflict-line {
  background: #fef3f2;
  border: 1px solid #fecdca;
  color: #7a271a;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12.5px;
  line-height: 1.55;
  display: flex;
  gap: 6px;
}
.conflict-line strong {
  flex: none;
}
.summary-actions {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.submit-batch-btn {
  width: 100%;
  min-height: 46px;
  font-size: 15px;
  font-weight: 800;
}
.submit-hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  text-align: center;
}
.form-message {
  margin: 8px 0 0;
  font-size: 13px;
}
.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.list-head h3,
.batch-list-card h3,
.item-head h3 {
  margin: 0;
  font-size: 16px;
}
.select-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--muted);
  white-space: nowrap;
}
.pending-rows,
.batch-list,
.event-trail ul,
.evidence-list ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.pending-row {
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-bottom: 8px;
  overflow: hidden;
}
.pending-label {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 12px;
  cursor: pointer;
  min-height: 48px;
}
.pending-checkbox {
  width: 20px;
  height: 20px;
  margin-top: 2px;
  flex: none;
  accent-color: var(--batch-brand);
}
.pending-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pending-id-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pending-id {
  font-size: 15px;
  color: #163e32;
}
.pending-type {
  font-size: 12px;
  color: var(--muted);
}
.pending-state-badge,
.state-badge,
.cred-badge {
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.pending-state-badge {
  background: #fff3cd;
  color: #8a5a00;
  border: 1px solid #f0d98c;
  margin-left: auto;
}
.pending-meta {
  font-size: 12.5px;
  color: #3f554b;
  line-height: 1.5;
}
.pending-attr {
  font-size: 12px;
  color: var(--batch-brand);
}
.batch-list li {
  border-bottom: 1px solid #eef2f7;
}
.batch-list li:last-child {
  border-bottom: 0;
}
.batch-list-link {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 4px;
  text-decoration: none;
  color: #163e32;
}
.batch-list-link:hover {
  background: #f6f9f4;
}
.batch-list-meta {
  font-size: 12px;
  color: var(--muted);
}
.muted {
  color: var(--muted);
  font-size: 13px;
}
/* 详情卡片 */
.batch-meta-card {
  border-left: 5px solid var(--batch-brand);
}
.batch-no-line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.meta-label {
  font-size: 12px;
  color: var(--muted);
}
.batch-no {
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
  font-size: 18px;
  letter-spacing: 0.02em;
  color: #163e32;
  word-break: break-all;
}
.btn.small {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 12px;
}
.batch-status {
  margin-left: auto;
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 12px;
  font-weight: 700;
  background: #e6ede7;
  color: #163e32;
}
.batch-message {
  margin: 10px 0 4px;
  padding: 8px 12px;
  background: #f0f7f2;
  border: 1px solid #cfe0d6;
  border-radius: 8px;
  font-size: 13px;
  color: #163e32;
}
.meta-times {
  margin: 4px 0 8px;
  font-size: 12px;
}
.inline-link {
  color: var(--brand);
  font-size: 13px;
  font-weight: 700;
  text-decoration: none;
}
.batch-item-card {
  border-left: 4px solid #cfdbd5;
}
.batch-item-card[data-state='review'] {
  border-left-color: #d9822b;
  background: #fffdf8;
}
.batch-item-card[data-state='confirmed'] {
  border-left-color: #1f6feb;
}
.batch-item-card[data-state='claimed'],
.batch-item-card[data-state='verified'] {
  border-left-color: #22a06b;
  background: #f7fcf9;
}
.item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.state-confirmable {
  background: #e8f1ff;
  color: #1856c4;
  border: 1px solid #b6d2ff;
}
.state-review {
  background: #fff3cd;
  color: #8a5a00;
  border: 1px solid #f0d98c;
}
.state-confirmed {
  background: #e8f1ff;
  color: #1856c4;
  border: 1px solid #b6d2ff;
}
.state-claimed,
.state-verified {
  background: #dcfce7;
  color: #166534;
  border: 1px solid #a7f3d0;
}
.attribution-box,
.conflict-box,
.receipt-box {
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
}
.attribution-box {
  background: #f6f9f4;
  border: 1px solid #d7e2d9;
}
.box-label {
  font-size: 12px;
  color: var(--muted);
}
.pole-no {
  font-size: 17px;
  color: #163e32;
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
}
.match-reason {
  color: #42564c;
  line-height: 1.55;
}
.verified-tag {
  align-self: flex-start;
  background: #dcfce7;
  color: #166534;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 700;
}
.attr-select {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted);
  flex-wrap: wrap;
}
.attr-select select {
  flex: 1;
  min-width: 160px;
  padding: 8px;
  border: 1px solid #9eafa4;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
}
.conflict-box {
  background: #fef3f2;
  border: 1px solid #fecdca;
}
.conflict-box .conflict-title {
  font-size: 13.5px;
}
.conflict-box p {
  margin: 0;
  color: #7a271a;
  line-height: 1.6;
}
.evidence-list h4 {
  margin: 0 0 6px;
  font-size: 13px;
  color: #344e40;
}
.evidence-list li {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 6px;
  background: #fbfcfb;
}
.cred-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cred-title {
  font-weight: 700;
  font-size: 13px;
}
.cred-valid {
  background: #dcfce7;
  color: #166534;
}
.cred-pending {
  background: #fff3cd;
  color: #8a5a00;
}
.cred-rejected {
  background: #fee4e2;
  color: #b42318;
}
.cred-summary {
  margin: 4px 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: #3f554b;
}
.cred-meta {
  font-size: 11.5px;
  color: var(--muted);
}
.receipt-box {
  background: #ecfdf3;
  border: 1px solid #abefc6;
  color: #166534;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}
.receipt-label {
  font-size: 12px;
  color: #067647;
  font-weight: 700;
}
.item-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 6px 0 10px;
}
.supplement-form {
  background: #f8faf7;
  border: 1px dashed #9eafa4;
  border-radius: 10px;
  padding: 12px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.form-field input,
.form-field textarea {
  border: 1px solid #9eafa4;
  border-radius: 8px;
  padding: 8px;
  font: inherit;
  font-size: 13px;
  width: 100%;
}
.event-trail {
  border-top: 1px solid #eef2f7;
  padding-top: 8px;
  font-size: 12px;
  color: var(--muted);
}
.event-trail summary {
  cursor: pointer;
  font-weight: 700;
  color: #344e40;
}
.event-trail ul {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
@media (max-width: 720px) {
  .batch-meta-card,
  .pending-list-card,
  .batch-list-card,
  .batch-item-card {
    padding: 12px;
  }
  .batch-summary-bar {
    padding: 10px 12px;
  }
  .batch-no {
    font-size: 16px;
  }
  .pending-state-badge {
    margin-left: 0;
  }
}
</style>
