<template>
  <main class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <h1>Data Agent</h1>
      <p>{{ mode === 'login' ? '登录后继续对话' : '创建本地用户' }}</p>
      <label>
        用户名
        <input v-model.trim="username" autocomplete="username" required minlength="3" maxlength="32" />
      </label>
      <label>
        密码
        <input
          v-model="password"
          type="password"
          :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
          required
          minlength="8"
          maxlength="72"
        />
      </label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" :disabled="loading">
        {{ loading ? '请稍候…' : mode === 'login' ? '登录' : '注册并登录' }}
      </button>
      <button class="switch" type="button" @click="switchMode">
        {{ mode === 'login' ? '没有用户？注册' : '已有用户？登录' }}
      </button>
    </form>
  </main>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { authenticate } from '../agent/common/api'

const route = useRoute()
const router = useRouter()
const mode = ref<'login' | 'register'>('login')
const username = ref('')
const password = ref('')
const loading = ref(false)
const error = ref('')

function switchMode(): void {
  mode.value = mode.value === 'login' ? 'register' : 'login'
  error.value = ''
}

async function submit(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    await authenticate(mode.value, username.value, password.value)
    const redirect = typeof route.query.redirect === 'string'
      ? route.query.redirect
      : '/agent'
    await router.replace(redirect)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '认证失败'
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-page {
  display: grid;
  min-height: 100%;
  place-items: center;
  background: #f5f7fa;
}

.login-card {
  display: grid;
  width: min(360px, calc(100vw - 40px));
  box-sizing: border-box;
  gap: 16px;
  padding: 32px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  box-shadow: 0 12px 32px rgb(0 0 0 / 8%);
}

h1,
p {
  margin: 0;
}

.login-card > p {
  color: #6b7280;
}

label {
  display: grid;
  gap: 6px;
  color: #374151;
  font-size: 14px;
}

input,
button {
  box-sizing: border-box;
  height: 40px;
  border-radius: 8px;
  font: inherit;
}

input {
  padding: 0 12px;
  border: 1px solid #d1d5db;
}

button {
  border: 0;
  color: #fff;
  background: #2563eb;
  cursor: pointer;
}

button:disabled {
  cursor: wait;
  opacity: 0.6;
}

.switch {
  color: #2563eb;
  background: transparent;
}

.error {
  color: #dc2626 !important;
  font-size: 13px;
}
</style>
