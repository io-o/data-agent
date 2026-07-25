# 什么时候需要多个 Agent

访问日期：2026-07-25

适用仓库：`data-agent/packages/client`

核验版本：Deep Agents `1.11.1`

## 结论

默认从一个 Agent 开始。不要因为存在多个 Hono route，就创建相同数量的 Agent；HTTP 资源边界与 Agent 能力边界不是一回事。

但“一个 Agent”应理解为**一个主要对话与编排入口，按当前请求只装配最小必要工具**，而不是一个长期携带所有读写工具的全能实例。权限不同但 prompt、模型和会话行为相同的请求，可以继续复用同一个 Agent factory，只在服务端按鉴权结果动态装配 tools；不必仅为权限组合复制多个 Agent 定义。

只有当拆分能带来至少一项明确收益时，才创建多个 Agent：

1. **稳定的能力或权限边界**：不同产品角色长期允许访问不同凭据、数据或写操作，单纯动态装配已不够清楚。
2. **上下文隔离**：专属 prompt、知识和工具太多，放入同一上下文会干扰选择或增加 token。
3. **并行执行**：一个请求包含多个相互独立、可同时完成的子任务。
4. **独立会话行为**：某类专家需要持续直接与用户交互，拥有自己的状态、模型或审批流程。
5. **独立维护和评测**：不同团队需要独立发布、观测和回归各自能力。

LangChain 官方同样先强调：并非每个复杂任务都需要多 Agent，单 Agent 配合正确的、甚至动态加载的 tools 和 prompt，往往已经足够；多 Agent 主要解决上下文管理、分布式开发和并行化，并在单 Agent 工具过多、专业上下文很大或存在顺序约束时更有价值（[Multi-agent overview](https://github.com/langchain-ai/docs/blob/2aae1dfc98ee953a9a5185fb6fcdd9efb3f4d878/src/oss/langchain/multi-agent/index.mdx#L6-L23)）。

## 不要把四种方案混为一谈

| 方案 | 适用条件 | 代价 |
| --- | --- | --- |
| 单 Agent + 少量 tools | 同一权限、同一上下文、工具数量可控 | 最简单、调用次数最少 |
| 单 Agent factory + 动态 tools / skills | 专业差异主要是 prompt、知识或按请求授权的工具 | 仍由一个 Agent 保持对话，且每轮只获得最小必要能力 |
| 多个顶层 Agent + 确定性 dispatch | 用户模式、权限、资源绑定或副作用明显不同 | 需要分别测试和维护，但边界清楚 |
| 主 Agent + subagents | 单次请求需跨多个专业域、隔离大量上下文或并行研究，再由主 Agent 汇总 | 额外模型调用、延迟和编排复杂度 |

Skills 是比 subagent 更轻的选择。官方将它定义为“单 Agent 按需加载专业 prompt 和知识”，适用于很多可能的专业化、但不需要在专业之间强制约束的场景（[Skills pattern](https://github.com/langchain-ai/docs/blob/2aae1dfc98ee953a9a5185fb6fcdd9efb3f4d878/src/oss/langchain/multi-agent/skills.mdx#L29-L40)）。当前仓库已经使用这种方式加载 `SKILL.md`，不应把每个 Skill 都升级成 Agent。

## 什么时候保留一个 Agent

同时满足以下条件时，一个 Agent 更合适：

- 只有少量工具，模型能稳定选对；
- 工具属于同一信任边界，或能在服务端根据已验证的请求动态裁剪，没有“只读请求却顺便获得写权限”的问题；
- system prompt 不需要塞入互相冲突的角色和规则；
- 大部分请求确实需要跨工具协作，而不是每次只使用其中一个孤立能力；
- 失败、延迟、模型、记忆和审批策略相同；
- 可以通过动态 tool 或 middleware 只暴露当轮需要的能力；Skill 适合按需加载说明和知识，但不能代替工具授权。

官方明确建议：只有几个工具的简单情况使用单 Agent；subagents 更适合多个明显不同的领域、由主 Agent 集中控制且子 Agent 不直接和用户对话的场景（[Subagents: when to use](https://github.com/langchain-ai/docs/blob/2aae1dfc98ee953a9a5185fb6fcdd9efb3f4d878/src/oss/langchain/multi-agent/subagents.mdx#L27-L43)）。

## 什么时候拆多个顶层 Agent

顶层 Agent 是直接承接一段用户会话的产品角色。出现以下任一硬边界时应拆分，并由 Hono 或 `chat-runner` 确定性选择：

- 一个 Agent 只读，另一个 Agent 能修改数据或触发外部副作用；
- 不同 Agent 使用不同用户授权、租户资源或外部服务凭据；
- 不同 Agent 需要完全不同且可能冲突的系统规则；
- 不同 Agent 需要不同模型、超时、重试、HITL 或持久化策略；
- 用户明确选择“数据分析”“联网研究”等模式，并预期专家持续直接回应。

这些边界不应交给模型自由决定。服务端必须先做认证、资源授权和能力选择，再创建只包含允许工具的 Agent；若不同角色只差工具白名单，优先使用同一个 factory 动态装配，不必复制整个 Agent。Deep Agents 官方安全说明是：Agent 能做其 tools 允许的一切，安全边界必须落实在 tool/sandbox，而不能依赖 prompt 自律（[Deep Agents security](https://github.com/langchain-ai/deepagentsjs/blob/60e32118b0ba24ea7ef636476a9a96add9d1a99b/README.md#L150-L152)）。

## 什么时候使用 subagents

subagent 不是“另一个 HTTP 模式”，而是一次 Agent 运行内部的短期工作者。适合：

- 一个用户问题必须同时查询多个独立专业域；
- 子任务复杂、多步，但能独立完成并只返回结果；
- 子任务会产生大量中间上下文，不希望污染主会话；
- 多个子任务可以并行；
- 主 Agent 需要拿到各子结果后统一比较、审阅或汇总。

Deep Agents `task` 的官方实现把 subagent 描述为“短生命周期、隔离上下文、无状态、只返回一条最终结果”，并建议用于复杂独立任务、并行任务或重上下文任务；如果只是几个简单工具调用、拆分不能降低 token/复杂度、或只会平添延迟，则不应使用（[subagent task prompt](https://github.com/langchain-ai/deepagentsjs/blob/60e32118b0ba24ea7ef636476a9a96add9d1a99b/libs/deepagents/src/middleware/subagents.ts#L70-L87)、[when and when not to use](https://github.com/langchain-ai/deepagentsjs/blob/60e32118b0ba24ea7ef636476a9a96add9d1a99b/libs/deepagents/src/middleware/subagents.ts#L198-L225)）。

多 Agent 会增加模型调用、延迟和成本。官方性能说明明确把模型调用数和处理 token 数列为主要代价，并指出 subagents 因结果需要回到主 Agent 汇总，单任务通常比其他模式多一次调用（[performance comparison](https://github.com/langchain-ai/docs/blob/2aae1dfc98ee953a9a5185fb6fcdd9efb3f4d878/src/oss/langchain/multi-agent/index.mdx#L104-L159)）。

## Hono route 与 Agent 数量没有一一对应关系

推荐关系是：

```text
多个 Hono routes
  -> 一个确定性的 chat runner
  -> 选择一个顶层 Agent
  -> 顶层 Agent 必要时调用 subagents
```

- `/files`、`/skills` 等确定性 CRUD route 不需要 Agent；直接调用 service。
- `/chat` 与 `/chat/stream` 是同一聊天能力的两种 transport，不应因此创建两个 Agent。
- 用户已明确选择模式、上传文件或授权某能力时，Hono/runner 直接 dispatch；不必额外花一次 LLM 调用做路由。
- 只有自然语言请求可能同时属于多个专业域、需要并行分解和综合时，才考虑 LLM router 或 supervisor。

官方把 router 定义为分类后把输入发送给一个或多个专业 Agent，适用于明显不同的垂直领域、并行查询多个来源并综合结果（[Router pattern](https://github.com/langchain-ai/docs/blob/2aae1dfc98ee953a9a5185fb6fcdd9efb3f4d878/src/oss/langchain/multi-agent/router.mdx#L5-L37)）。已知 `agentKey`、附件类型或产品模式时，普通 `switch` 比 LLM router 更便宜也更确定。

## Deep Agents 1.11.1 的能力边界注意事项

本仓库当前锁定 Deep Agents `1.11.1`。该版本的 `createDeepAgent` 会默认加入 filesystem middleware 和 subagent middleware（[源码](https://github.com/langchain-ai/deepagentsjs/blob/60e32118b0ba24ea7ef636476a9a96add9d1a99b/libs/deepagents/src/agent.ts#L414-L439)）；默认 general-purpose subagent 还会继承传给主 Agent 的自定义 tools（[源码](https://github.com/langchain-ai/deepagentsjs/blob/60e32118b0ba24ea7ef636476a9a96add9d1a99b/libs/deepagents/src/agent.ts#L378-L406)）。因此：

- `createDeepAgent({ tools: [webSearchTool] })` 不能直接推导为“该 Agent 只有 `web_search`”；
- 在 system prompt 中写“不使用 task / 文件系统”只是行为建议，不是权限控制；
- 高风险 tool 不能因为位于独立 Agent 文件中就自动获得隔离，必须同时核对 middleware、backend、permissions，以及 subagent 是否继承该 tool；
- 如果现有 profile/API 无法真正移除不需要的内置能力，最小安全方案是改用只装配所需 middleware 的 LangChain Agent，或在 tool/service 边界再次做不可绕过的鉴权与资源绑定。

这不改变“Data / General / Web Research 可以作为不同产品角色”的判断，但说明**Agent 文件拆分本身不是安全边界**。

## 对当前仓库的判断

### Data Agent：应独立

Data Agent 拥有 `edit_xlsx_cell` 写工具，工具闭包绑定真实 `fileId` 和工作簿版本，并限制每轮一次修改。它还有专属工作簿上下文和严格写入规则（[`data-agent.ts`](../../packages/client/src/agents/data-agent.ts)）。这与通用问答不是同一能力或风险边界，因此应保留独立产品入口，不应把写工具永久暴露给通用 Agent。

不过，按 Deep Agents `1.11.1` 的上述默认行为，该自定义写 tool 也会传给默认 general-purpose subagent。当前闭包中的 `fileId`、版本校验和单轮 mutation 计数仍是重要的 service/tool 级防线，但若目标是“绝不允许 subagent 写工作簿”，还需显式移除或替换 subagent middleware，不能只依赖 Data Agent prompt。

### General Agent：应作为默认入口

General Agent 适合承接普通对话和按需加载的 Skills。若未来只是增加少量、同风险的只读工具，优先动态开放给它，不必立刻增加 Agent（[`general-agent.ts`](../../packages/client/src/agents/general-agent.ts)）。仍应审计 Deep Agents 默认注入的 filesystem 与 `task` 是否符合通用入口的预期能力。

### Web Research Agent：保留独立模式是合理的，但不是绝对必须

联网研究拥有外部搜索、实时信息、来源引用和不同失败/超时特征（[`web-research-agent.ts`](../../packages/client/src/agents/web-research-agent.ts)）。当前 UI 已显式提供 Web Research 模式，服务端也使用独立 `/chat/stream/v2` transport，因此保留独立顶层 Agent 有清楚的产品语义。

如果未来希望普通 Agent 自动回答偶发的最新信息请求，也可以把 `web_search` 作为动态只读工具开放给 General Agent；只有当联网研究需要长上下文、多轮搜索、独立预算或严格网络权限时，独立 Agent 的收益才足够明显。

当前 Web Research prompt 虽写明“不使用 write_todos、task、文件系统”，但这不是强制能力边界；应按上节核对并裁剪实际 middleware/tool 集合。

### 当前不需要 supervisor Agent

目前三类模式由用户选择和附件状态确定，服务端可以可靠 dispatch。再增加一个全能 supervisor 只会多一次模型路由，并让模型参与本应由服务端完成的权限选择。

当出现类似“联网查公司最新财报，同时对比我上传的工作簿并输出综合报告”的单次跨域任务时，才值得增加主 Agent，让 Web Research 与 Data Analysis 作为只读 subagents 并行返回结果，再由主 Agent 汇总。真正的工作簿写入仍应走独立 Data Agent 和明确授权，不应由研究 subagent 顺带完成。

## 决策检查表

每增加一个 Agent 前依次回答：

1. 只是多了几条专业说明？用 Skill。
2. 只是当轮多一个同风险工具？动态开放 tool。
3. 只是不同请求的工具白名单？同一个 Agent factory 按服务端授权动态装配。
4. 工具、凭据、数据或副作用形成稳定产品边界？拆顶层 Agent，并在 tool/service 层强制授权。
5. 用户需要和该专家持续直接对话？拆顶层 Agent 或 handoff。
6. 单次请求需要多个独立专业任务并行后汇总？用 subagents/router。
7. 服务器已经能根据显式字段确定选择？用 `switch`，不要 LLM router。
8. 拆分是否实际降低上下文、误调用或延迟？如果不能，保持单 Agent。

一句话标准：**先保留一个主入口并按请求最小化 tools；只有当稳定的产品边界、上下文隔离或并行收益，大于额外模型调用和编排成本时，才创建多个 Agent。**
