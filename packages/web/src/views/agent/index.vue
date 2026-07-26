<!--
 * @Author: Andrew Q
 * @Date: 2026-07-17 18:36:06
 * @LastEditors: Andrew Q
 * @LastEditTime: 2026-07-22 11:17:21
 * @Description: ai-agent
-->
<template>
  <div class="agent">
    <el-splitter class="agent-content">
      <!-- 对话列表 -->
      <el-splitter-panel size="160" :max="'30%'">
        <ConversationList
          :list="list"
          :active-id="activeId"
          @create-conversation="createConversation"
          @select="selectConversation"
          @delete="removeConversation"
        />
      </el-splitter-panel>
      <!-- 中间聊天区域 -->
      <el-splitter-panel :min="400">
        <div class="chat-main">
          <div class="chat-header">
            <span class="chat-header__spacer"></span>
            <span v-if="user" class="current-user">{{ user.username }}</span>
            <button class="logout-button" type="button" @click="signOut">退出</button>
          </div>

          <p v-if="pageError" class="page-error" role="alert">{{ pageError }}</p>

          <ChatPanel
            :key="activeId"
            service="ag-ui"
            class="chat-service-panel"
            :skills="skills"
            :conversation-id="activeId || undefined"
            :conversation="activeConversation"
            @conversation-change="handleConversationChange"
            @conversation-updated="refreshConversationList"
          />
        </div>
      </el-splitter-panel>
      <!-- 右侧渲染区域 默认隐藏 -->
      <el-splitter-panel v-if="showRenderArea" :max="300">
        <RenderPanel />
      </el-splitter-panel>
    </el-splitter>
  </div>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import type {
  AgentSkill,
  AuthUser,
  ConversationDetailResponse,
  ConversationSummary,
} from '@data-agent/shared'

import {
  createConversation as createConversationRequest,
  deleteConversation,
  fetchAgentSkills,
  fetchConversation,
  fetchConversations,
  fetchCurrentUser,
  logout,
} from './common/api'

const ConversationList = defineAsyncComponent(() => import('./list/index.vue'))
const ChatPanel = defineAsyncComponent(() => import('./chat/index.vue'))
const RenderPanel = defineAsyncComponent(() => import('./render/index.vue'))

const showRenderArea = ref(false)
const router = useRouter()
const list = ref<ConversationSummary[]>([])
const activeId = ref('')
const activeConversation = shallowRef<ConversationDetailResponse>()
const user = shallowRef<AuthUser>()
const skills = shallowRef<AgentSkill[]>([])
const pageError = ref('')

const loadSkills = async () => {
  try {
    skills.value = await fetchAgentSkills()
  } catch (error) {
    console.error('加载 Skills 失败', error)
  }
}

async function refreshConversationList(): Promise<void> {
  list.value = await fetchConversations()
}

async function selectConversation(id: string): Promise<void> {
  pageError.value = ''
  try {
    activeConversation.value = await fetchConversation(id)
    activeId.value = id
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : '对话加载失败'
  }
}

async function createConversation(): Promise<void> {
  pageError.value = ''
  try {
    const conversation = await createConversationRequest()
    await refreshConversationList()
    await selectConversation(conversation.id)
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : '新建对话失败'
  }
}

async function removeConversation(id: string): Promise<void> {
  pageError.value = ''
  try {
    await deleteConversation(id)
    await refreshConversationList()
    const next = list.value[0]
    if (next) await selectConversation(next.id)
    else await createConversation()
  } catch (error) {
    pageError.value = error instanceof Error ? error.message : '删除对话失败'
  }
}

async function handleConversationChange(id: string): Promise<void> {
  await refreshConversationList()
  await selectConversation(id)
}

async function signOut(): Promise<void> {
  await logout()
  await router.replace('/login')
}

onMounted(() => {
  void (async () => {
    try {
      const [currentUser] = await Promise.all([fetchCurrentUser(), loadSkills()])
      user.value = currentUser
      await refreshConversationList()
      const first = list.value[0]
      if (first) await selectConversation(first.id)
      else await createConversation()
    } catch (error) {
      pageError.value = error instanceof Error ? error.message : '页面加载失败'
    }
  })()
})

</script>

<style scoped>
.agent {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border: 1px solid #e7e7e7;
  border-radius: 8px;
}

.chat-main {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.chat-header {
  display: flex;
  gap: 4px;
  padding: 8px 12px;
  border-bottom: 1px solid #e7e7e7;
}

.chat-header__spacer {
  flex: 1;
}

.current-user {
  align-self: center;
  color: #606266;
  font-size: 12px;
}

.logout-button {
  padding: 0 4px;
  border: 0;
  color: #409eff;
  background: transparent;
  cursor: pointer;
}

.page-error {
  margin: 8px 12px 0;
  color: #d54941;
  font-size: 12px;
}

.agent-content {
  height: 100%;
  min-height: 0;
}

.chat-service-panel {
  flex: 1;
  min-height: 0;
}
</style>
