import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { authResponseSchema } from '@data-agent/shared'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/agent',
  },
  {
    path: '/agent',
    component: () => import('../views/agent/index.vue'),
    name: 'Agent',
  },
  {
    path: '/login',
    component: () => import('../views/login/index.vue'),
    name: 'Login',
  },
]

export const router = createRouter({
  history: createWebHistory(),
  routes,
})

router.beforeEach(async (to) => {
  if (to.name === 'Login') return true
  try {
    const response = await fetch('/api/auth/me')
    const payload: unknown = await response.json()
    if (response.ok && authResponseSchema.safeParse(payload).success) return true
  } catch {
    // 登录页会展示后续认证错误。
  }
  return { name: 'Login', query: { redirect: to.fullPath } }
})
