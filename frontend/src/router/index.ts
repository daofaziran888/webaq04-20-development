import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import CrossModulePanel from '@/views/CrossModulePanel.vue'
import CorrectionBatchView from '@/views/CorrectionBatchView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/cross-module', name: 'cross-module', component: CrossModulePanel },
    // 标识标记「更正批次」：新建/多选办理与按批次号续办
    { path: '/correction', name: 'correction', component: CorrectionBatchView },
    { path: '/correction/:batchNo', name: 'correction-detail', component: CorrectionBatchView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
