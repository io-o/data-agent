# 使用可替换的会话 Checkpointer

Data Agent 通过 LangGraph checkpointer 持久化对话记忆，当前单机 Demo 使用 SQLite，后续可替换为 PostgreSQL。前端协议和对话标识不依赖具体数据库；切换时允许清空 Demo 用户、登录会话、对话和 checkpoints，不迁移旧数据，也不长期混用两套数据库。首期仅为 `Agent·流式` 接入对话记忆，其余 Chat 服务保持现状。
