<template>
  <section class="pole-workbench" data-testid="pole-workbench">
    <header class="pw-head">
      <div>
        <h2 class="pw-title">杆塔工作台 · 标识更正待办</h2>
        <p class="pw-desc">
          更正批次逐条确认后在此生成待办；接手人须逐个核对标桩各自的杆塔归属，再实际领取。
        </p>
      </div>
      <span class="pw-count" data-testid="pole-todo-count">{{ todos.length }} 条待办</span>
    </header>

    <div v-if="todos.length" class="pw-list">
      <article
        v-for="todo in todos"
        :key="todo.id"
        class="pw-card"
        :data-testid="`pole-todo-${todo.markerId}`"
        :data-state="todo.state"
      >
        <div class="pw-card-main">
          <div class="pw-card-title-row">
            <span class="pw-marker">标桩 {{ todo.markerId }}</span>
            <span class="pw-state" :class="`pw-state-${todo.state}`" :data-testid="`pole-todo-state-${todo.markerId}`">
              {{ todoStateLabel(todo.state) }}
            </span>
          </div>
          <p class="pw-attribution" :data-testid="`pole-attribution-${todo.markerId}`">
            归属杆塔：<strong class="pw-pole-no">{{ todo.poleNo || '未确定' }}</strong>
            <span class="pw-match">{{ todo.attribution.reason }}</span>
          </p>
          <p class="pw-meta">
            来源批次：
            <RouterLink :to="`/correction/${encodeURIComponent(todo.batchNo)}`" class="pw-batch-link" :data-testid="`pole-batch-link-${todo.markerId}`">
              {{ todo.batchNo }}
            </RouterLink>
            <span v-if="todo.claimer"> · 领取人 {{ todo.claimer }} · {{ formatTime(todo.claimedAt) }}</span>
            <span v-if="todo.state === 'verified'"> · 归属已于 {{ formatTime(todo.verifiedAt) }} 核对</span>
          </p>
        </div>
        <div class="pw-card-actions">
          <button
            v-if="todo.state === 'open'"
            class="btn primary"
            type="button"
            :data-testid="`claim-${todo.markerId}`"
            @click="onClaim(todo)"
          >
            领取 {{ todo.markerId }} 待办
          </button>
          <span v-else class="pw-claimed-text" :data-testid="`claimed-text-${todo.markerId}`">
            ✓ {{ todo.markerId }} 已领取
          </span>
          <button
            class="btn"
            type="button"
            :data-testid="`verify-attribution-${todo.markerId}`"
            @click="openVerify(todo)"
          >
            核对归属
          </button>
        </div>
      </article>
    </div>

    <div v-else class="pw-empty" data-testid="pole-todo-empty">
      暂无标识更正待办。在「标识标记 → 新增更正批次」中逐条确认后，对应标桩的归属待办会出现在这里。
    </div>

    <!-- 归属核对弹窗：两个标桩分别核对，互不影响 -->
    <div v-if="activeTodo" class="modal-backdrop" data-testid="attribution-modal" @click.self="closeVerify">
      <div class="modal pw-modal" role="dialog" aria-modal="true" aria-label="核对标桩归属">
        <h3>核对 {{ activeTodo.markerId }} 的归属</h3>
        <div class="verify-section">
          <h4>标桩记录</h4>
          <dl class="verify-grid">
            <template v-for="field in postedFields" :key="field">
              <dt>{{ field }}</dt>
              <dd>{{ markerRow(activeTodo.markerId)?.[field] ?? '—' }}</dd>
            </template>
          </dl>
        </div>
        <div class="verify-section">
          <h4>归属杆塔记录</h4>
          <dl class="verify-grid" v-if="poleRecord">
            <template v-for="field in poleFields" :key="field">
              <dt>{{ field }}</dt>
              <dd>{{ poleRecord[field] ?? '—' }}</dd>
            </template>
          </dl>
          <p v-else class="error-text">杆塔台账中未找到编号 {{ activeTodo.poleNo }} 的记录，请在批次条目上改选归属。</p>
        </div>
        <p class="verify-reason" data-testid="attribution-reason">{{ activeTodo.attribution.reason }}</p>
        <p v-if="activeTodo.attribution.ambiguous" class="error-text">存在多个相近候选，请确认编号对应关系。</p>
        <p v-if="feedback" class="pw-feedback" role="status" data-testid="verify-feedback">{{ feedback }}</p>
        <div class="page-actions pw-modal-actions">
          <button class="btn" type="button" data-testid="attribution-modal-close" @click="closeVerify">关闭</button>
          <button
            class="btn primary"
            type="button"
            :data-testid="`attribution-confirm-${activeTodo.markerId}`"
            :disabled="activeTodo.state === 'verified'"
            @click="onConfirmVerify"
          >
            {{ activeTodo.state === 'verified' ? '归属已核对无误' : '归属核对无误' }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import { claimPoleTodo, listPoleTodos, verifyPoleAttribution } from '@/api/correction-service'
import { subscribeCorrectionChanges } from '@/data/correction-store'
import { listRows } from '@/data/local-store'
import { moduleMeta } from '@/data/modules'
import type { PoleTodo } from '@/domain/correction'
import type { EntryRow } from '@/data/types'

const todos = ref<PoleTodo[]>([])
const poles = ref<EntryRow[]>([])
const posted = ref<EntryRow[]>([])
const activeTodo = ref<PoleTodo | null>(null)
const feedback = ref('')
let unsubscribe: (() => void) | null = null

const poleFields = moduleMeta('pole').fields
const postedFields = moduleMeta('posted').fields

function formatTime(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function todoStateLabel(state: PoleTodo['state']): string {
  if (state === 'open') return '待领取'
  if (state === 'claimed') return '已领取'
  return '已领取 · 归属已核对'
}

function refresh(): void {
  todos.value = listPoleTodos()
  poles.value = listRows('pole')
  posted.value = listRows('posted')
  if (activeTodo.value) {
    activeTodo.value = todos.value.find((todo) => todo.id === activeTodo.value?.id) ?? null
  }
}

function markerRow(markerId: string): EntryRow | undefined {
  return posted.value.find((row) => String(row['标桩编号'] ?? '').trim() === markerId)
}

const poleRecord = computed<EntryRow | undefined>(() => {
  if (!activeTodo.value) return undefined
  const target = activeTodo.value.poleNo.trim()
  return poles.value.find(
    (row) =>
      String(row['杆塔编号'] ?? '').trim() === target ||
      String(row.id) === String(activeTodo.value?.poleRowId),
  )
})

function onClaim(todo: PoleTodo): void {
  const result = claimPoleTodo(todo.id)
  feedback.value = result.message
  refresh()
  if (!result.ok) window.alert(result.message)
}

function openVerify(todo: PoleTodo): void {
  feedback.value = ''
  activeTodo.value = todo
  refresh()
  activeTodo.value = todos.value.find((candidate) => candidate.id === todo.id) ?? todo
}

function closeVerify(): void {
  activeTodo.value = null
  feedback.value = ''
}

function onConfirmVerify(): void {
  if (!activeTodo.value) return
  const result = verifyPoleAttribution(activeTodo.value.id)
  feedback.value = result.message
  refresh()
  if (result.ok) {
    // 核对完成即关闭弹窗，方便接手人继续核对下一个标桩的归属（两条归属分别核对）
    activeTodo.value = null
    feedback.value = ''
  } else {
    window.alert(result.message)
  }
}

onMounted(() => {
  refresh()
  unsubscribe = subscribeCorrectionChanges(refresh)
  window.addEventListener('focus', refresh)
})

onUnmounted(() => {
  unsubscribe?.()
  window.removeEventListener('focus', refresh)
})
</script>

<style scoped>
.pole-workbench {
  background: #fff;
  border: 1px solid var(--border);
  border-top: 4px solid #175849;
  border-radius: 12px;
  padding: 16px;
  margin: 18px 0 22px;
}
.pw-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.pw-title {
  font-size: clamp(18px, 2.4vw, 24px);
  margin: 0 0 4px;
  color: #163e32;
  letter-spacing: -0.02em;
}
.pw-desc {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.pw-count {
  flex: none;
  background: #dce9cc;
  color: #163e32;
  font-weight: 800;
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 13px;
}
.pw-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 12px;
}
.pw-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
  background: #fbfcfb;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pw-card[data-state='claimed'],
.pw-card[data-state='verified'] {
  border-color: #abefc6;
  background: #f7fcf9;
}
.pw-card-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pw-marker {
  font-size: 17px;
  font-weight: 800;
  color: #163e32;
}
.pw-state {
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.pw-state-open {
  background: #fff3cd;
  color: #8a5a00;
  border: 1px solid #f0d98c;
}
.pw-state-claimed,
.pw-state-verified {
  background: #dcfce7;
  color: #166534;
  border: 1px solid #a7f3d0;
}
.pw-attribution {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
}
.pw-pole-no {
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
  font-size: 15px;
  color: #1856c4;
}
.pw-match {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.pw-meta {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
}
.pw-batch-link {
  color: var(--brand);
  font-family: 'IBM Plex Mono', ui-monospace, monospace;
  text-decoration: none;
  font-size: 12px;
}
.pw-card-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: auto;
}
.pw-claimed-text {
  color: #166534;
  font-weight: 800;
  font-size: 14px;
}
.pw-empty {
  border: 1px dashed var(--border);
  border-radius: 10px;
  padding: 18px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
  background: #fafbfc;
}
.pw-modal {
  width: min(640px, 100%);
}
.verify-section {
  margin-bottom: 12px;
}
.verify-section h4 {
  margin: 0 0 6px;
  font-size: 13px;
  color: #344e40;
  border-left: 3px solid #175849;
  padding-left: 8px;
}
.verify-grid {
  display: grid;
  grid-template-columns: 9em 1fr;
  gap: 4px 10px;
  margin: 0;
}
.verify-grid dt {
  font-size: 12px;
  color: var(--muted);
}
.verify-grid dd {
  margin: 0;
  font-size: 13px;
  word-break: break-all;
}
.verify-reason {
  background: #f0f7f2;
  border: 1px solid #cfe0d6;
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
  line-height: 1.6;
  color: #163e32;
}
.pw-feedback {
  color: #166534;
  font-size: 13px;
  font-weight: 700;
}
.pw-modal-actions {
  justify-content: flex-end;
}
@media (max-width: 720px) {
  .pole-workbench {
    padding: 12px;
  }
  .pw-head {
    flex-direction: column;
  }
  .verify-grid {
    grid-template-columns: 7em 1fr;
  }
  .pw-card-actions .btn {
    flex: 1;
  }
}
</style>
