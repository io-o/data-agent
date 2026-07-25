import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { fetchCurrentUser } from '../views/agent/common/api'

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
    await fetchCurrentUser(true)
    return true
  } catch {
    // 登录页会展示后续认证错误。
  }
  return { name: 'Login', query: { redirect: to.fullPath } }
})
