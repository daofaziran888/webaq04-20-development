import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { correctionApi } from './api/correction-service'
import './styles/global.css'

const app = createApp(App)
app.use(router)
app.mount('#app')

// 供浏览器内自动化 / 复核脚本调用的稳定入口（只读与办理动作均走同一服务层）。
;(window as unknown as Record<string, unknown>).__fiberCorrection = correctionApi
