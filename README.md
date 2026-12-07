# dsh-bailian-api

阿里云百炼（Model Studio）模型的 DeepSeek Harness 供应商插件。

本插件自带一个 **chat-completions 转换引擎**，直接与百炼通信。百炼虽然提供
OpenAI 兼容接口，但在几个关键位置与 OpenAI 的请求/响应形状不同，通用适配器
只能按 OpenAI 的假设发送和解析：

| 差异点 | OpenAI 兼容接口的假设 | 百炼实际行为 | 本引擎的处理 |
| --- | --- | --- | --- |
| 思考开关 | `reasoning_effort` | `enable_thinking` + `thinking_budget`（`reasoning_effort` 不被接受）；混合思考模型默认开启 | 关闭时显式发送 `enable_thinking: false`；模型拒绝时自动回退为跟随默认并记忆；档位预算按 `max_reasoning_tokens` 夹取 |
| 输出上限字段 | `max_tokens` | 当前聊天模型使用 `max_completion_tokens` | 固定发送 `max_completion_tokens` |
| 流式用量 | 需要 `stream_options.include_usage` | 不回传用量，除非显式要求 | 固定发送 `stream_options.include_usage` |
| 缓存 / 推理 token | 顶层字段 | 位于 `prompt_tokens_details.cached_tokens` / `completion_tokens_details.reasoning_tokens` | 拆分后写入 DSH 的 `cacheReadTokens` / `reasoningTokens`（输入 token 不含缓存） |
| 推理内容 | `reasoning` 字段 | `delta.reasoning_content` | 转成 DSH 的 reasoning 块；历史是否回放由 `thinking.replay` 决定 |
| 工具声明 | 可带 `strict` | 只接受 `type/function/name/description/parameters` | 只发送这四个字段 |
| `parallel_tool_calls` | 可选字段 | 部分模型不接受 | 从不发送 |
| system 消息 | 可出现在任意位置、可多条 | 必须是一条位于开头的 system | 合并全部 system 文本为一条首条消息 |
| 温度范围 | 任意 | `[0, 2)` | 固定夹到 `[0, 1.99]` |
| 空 assistant 消息 | 允许 | 会被拒绝 | 没有文本也没有工具调用时丢弃该轮 |
| 空回复 | 正常 `stop` | 可能返回零内容 | 抛 `EMPTY_RESPONSE`，由 DSH 的重试策略处理 |
| 内容审核 | 无 | `finish_reason: content_filter` | 抛 `CONTENT_REFUSED`，提示改写请求或换模型 |

## 架构

```
index.js          Host 插件：导出 Config、注册 provider 路由、目录条目与模型发现
src/adapter.js    适配器：解析凭据、发起 /chat/completions 流式请求
src/wire.js       DSH 消息/工具 → 百炼请求体
src/stream.js     SSE 解码 + 百炼增量 → DSH StreamChunk
src/config.js     配置 Schema、思考档位
src/discovery.js  从百炼原生接口读取模型列表
src/errors.js     HTTP/传输错误 → DSH 失败码（AUTH、RATE_LIMIT…）
src/thinking-caps.js  思考能力覆盖的内部接缝（当前为空、不联网）
client.js         Settings > Models 卡片：接口地址、思考模式、模型列表、API Key
```

它实现的是 DSH 的 `LlmAdapter` 接口（`stream`、`prepareCall`、`resolveModel`、
`listModels`、`providerInfo`，以及可选的 `imageRequestPricing` /
`imageRequestTarget`），不导入 `@deepseek-ai/dsh-llm`：失败通过带 `code` +
`failure` 快照的 `Error` 上报；归属头从已安装的 harness 版本和
`DSH_USER_AGENT_SUFFIX` 构造。

## 安装

```bash
dsh plugin install link:C:\path\to\dsh-bailian-api
```

插件依赖 `@deepseek-ai/schemastery`（Config Schema）和 `@deepseek-ai/cosmokit`
（读取可热更新的字段引用），并使用 Node 内置 `fetch`。首次安装后在该目录执行一次
`pnpm install`（或 `npm install`）即可。

启用后，Settings > Models 会出现 **Aliyun Bailian** 卡片，路由 id 为 `bailian`。
安装时 `models` 为空，打开卡片后从接口获取。

## 配置

卡片提供：

| 控件 | 作用 |
| --- | --- |
| Endpoint 下拉框 | 北京/新加坡公共域名、6 个业务空间地域、自定义地址 |
| Workspace ID 输入框 | 选择业务空间地域时拼出 `https://{id}.{region}.maas.aliyuncs.com/compatible-mode/v1` |
| Base URL 输入框 | 自定义地址模式；自定义网关可正常聊天，但无法使用模型列表获取 |
| 思考模式 | `auto`（跟随每个模型的 `thinking` 标志）/ `on` / `off` |
| 模型列表 | 可搜索下拉：聚焦拉取目录，按名称/ID 过滤，↑↓ 选择、Enter 添加；自定义 ID 走“添加”按钮。每行可编辑 ID、显示名称、上下文窗口、最大输出、输入类型、思考与高级项 |
| 测试连接 | 用目录接口验证地址与 Key，显示聊天模型数量与耗时；不写入模型列表 |
| 思考高级 | 默认预算、历史推理回放、跨轮次保留；与模型列表一起保存 |
| API Key 输入框 | 通过凭据服务保存到 `BAILIAN_API_KEY` |
| 清除已保存 Key | 删除凭据存储中的 Key（保留配置中的引用名） |

保存后，`baseURL`、`thinking`（模式、预算、回放、保留）与 `models` 写入 profile
patch 中该行的设置段；API Key 只进凭据存储，不写入配置文件。

### 模型列表从哪里来

插件不内置任何模型 ID。聚焦模型搜索框或点击 **刷新模型列表** 时，Host 端请求百炼原生目录：

```
GET https://{endpoint-origin}/api/v1/models?page_no=1&page_size=100&language=zh-CN
```

- 读取 `capabilities`、`model_info`、`inference_metadata`，只保留 `capabilities`
  含 `TG` 的模型；实时/全模态专用模型不进入聊天列表，手输 ID 仍是绕过口；
- 按响应里的 `total` 自动翻页；
- 请求优先使用卡片里刚输入但尚未保存的 Key；没有输入时读取该路由已保存的凭据；
- 探测 Key 只用于本次请求，不会被写入配置或凭据存储；
- 仅支持 `dashscope*.aliyuncs.com` 与 `*.maas.aliyuncs.com`；自定义网关没有原生目录，
  卡片只提示手输 ID，不发起目录请求；
- 容量（上下文窗口/最大输出）优先用接口声明值，未声明时按 131072 / 8192 估算并在卡片
  标注来源；保存要求最大输出不超过上下文窗口，极端值只警告。

模型条目里的“思考”开关决定 `thinking.mode: auto` 时是否启用思考。从接口添加的
模型默认关闭；关闭时会显式发送 `enable_thinking: false`，若模型拒绝则自动回退为
跟随默认。也可以按模型打开，或把思考模式切到“始终开启”。

### 为什么这些字段是 volatile

DSH 的设置服务只为「至少有一个可热更新字段」的 entry 发布命名空间，而
Settings > Models 又只渲染有命名空间的供应商行；设置服务也只接受对 volatile
路径的写入。因此本插件的 `displayName`、`baseURL`、`apiKeyEnv`、`thinking.mode`、
`thinking.budget`、`thinking.replay`、`thinking.preserve` 和 `models` 标记为
volatile：没有它们，路由仍然能用，但整行会从设置页消失，卡片也无法保存这些字段。
只有 `provider` 需要重启。

### 配置参考（`cordis.patch.yml` 或 profile patch）

```yaml
- id: bailian
  name: '@cdmking/dsh-bailian-api'
  config:
    provider: bailian
    displayName: Aliyun Bailian
    baseURL: https://dashscope.aliyuncs.com/compatible-mode/v1
    apiKeyEnv: BAILIAN_API_KEY
    models: []
    thinking:
      mode: auto        # auto | on | off
      budget: 8192
      replay: false     # 把历史 reasoning 作为 reasoning_content 回放
      preserve: false   # 发送 preserve_thinking
```

`models` 由卡片写入，通常不需要手改。模型条目支持
`reasoningEfforts: [{ id, name }]` 覆盖默认的 low/medium/high 三档；
`defaultEffort` 指定默认档位。接口声明的 `maxReasoningTokens` 会限制预算；
`thinkingOffUnsupported` 表示该模型拒绝关闭思考（卡片可标注）；`custom` 标记手输
模型，目录刷新时不会提示“已下架”。

### 固定请求行为

- 输出上限字段：`max_completion_tokens`（不超过模型条目的 `maxTokens`）
- 流式用量：始终发送 `stream_options.include_usage`
- 温度：始终夹到 `[0, 1.99]`
- `parallel_tool_calls`：从不发送
- 请求超时：300 秒
- 图片：单图不超过 4 MiB、整请求不超过 8 MiB，超出抛 `IMAGE_OFFLOAD_REQUIRED`；
  模型未声明图片输入时抛 `UNSUPPORTED_CONTENT`，不静默替换为占位文本
- 关闭思考：发送 `enable_thinking: false`；400/422 且响应提到思考开关时，去掉该字段
  重发一次，并在本进程内记住
- 错误分类：401 `AUTH`、403 按 body code 分 `AUTH`/`ACCOUNT_QUOTA`/`INVALID_REQUEST`、
  目录 404 `HTTP_404`、模型不存在 `UNKNOWN_MODEL`、5xx `SERVER`
- 不发送自定义请求体或请求头

## 验证

```bash
node tests/engine.test.mjs
node tests/plugin.test.mjs
node tests/discovery.test.mjs
node tests/errors.test.mjs
node tests/card.test.mjs
node tests/card-render.test.mjs
```

测试覆盖：

- 本地 HTTP 服务模拟百炼流：推理/正文/工具调用/用量的分块顺序、
  `enable_thinking`/预算与上限夹取、`max_completion_tokens`、温度夹取、
  零内容 `EMPTY_RESPONSE`、内容审核 `CONTENT_REFUSED`、图片预算、
  401 → `AUTH`、缺少凭据 → `MISSING_CREDENTIAL`；
- 插件接线：路由、目录条目、设置命名空间所需的 volatile 字段、热更新后的引用值；
- 模型发现：原生目录分页、只保留 `TG`、原生域名判定、草稿 Key 优先于已保存凭据、
  缺少凭据时不发请求、401 不重试；
- 错误分类：403 权限/欠费/Key、目录与模型 404、5xx、过期 `Retry-After`；
- 卡片：容量校验、目录过滤/键盘移动、原生域名判定、脏标记与编辑检测；
- 卡片渲染冒烟：宿主读取、校验阻止保存、保存思考字段、搜索并 Enter 添加模型。

真实百炼接口的“获取模型列表”已由用户手动确认可用。

## 隐私

插件文件里没有任何账号、业务空间或密钥。接口地址默认是公共北京域名；
API Key 只存在于 DSH 的凭据存储（或你显式设置的环境变量）中。
