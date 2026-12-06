# dsh-bailian-api

阿里云百炼（Model Studio）模型的 DeepSeek Harness 供应商插件。

本插件自带一个 **chat-completions 转换引擎**，直接与百炼通信。百炼虽然提供
OpenAI 兼容接口，但在几个关键位置与 OpenAI 的请求/响应形状不同，通用适配器
只能按 OpenAI 的假设发送和解析：

| 差异点 | OpenAI 兼容接口的假设 | 百炼实际行为 | 本引擎的处理 |
| --- | --- | --- | --- |
| 思考开关 | `reasoning_effort` | `enable_thinking` + `thinking_budget`（`reasoning_effort` 不被接受） | 把 DSH 的推理档位映射为预算：low 2048 / medium 8192 / high 16384 |
| 输出上限字段 | `max_tokens` | 当前聊天模型使用 `max_completion_tokens` | 固定发送 `max_completion_tokens` |
| 流式用量 | 需要 `stream_options.include_usage` | 不回传用量，除非显式要求 | 固定发送 `stream_options.include_usage` |
| 缓存 / 推理 token | 顶层字段 | 位于 `prompt_tokens_details.cached_tokens` / `completion_tokens_details.reasoning_tokens` | 拆分后写入 DSH 的 `cacheReadTokens` / `reasoningTokens`（输入 token 不含缓存） |
| 推理内容 | `reasoning` 字段 | `delta.reasoning_content` | 转成 DSH 的 reasoning 块；历史是否回放由 `thinking.replay` 决定 |
| 工具声明 | 可带 `strict` | 只接受 `type/function/name/description/parameters` | 只发送这四个字段 |
| `parallel_tool_calls` | 可选字段 | 部分模型不接受 | 从不发送 |
| system 消息 | 可出现在任意位置、可多条 | 必须是一条位于开头的 system | 合并全部 system 文本为一条首条消息 |
| 温度范围 | 任意 | `[0, 2)` | 固定夹到 `[0, 1.99]` |
| 空 assistant 消息 | 允许 | 会被拒绝 | 没有文本也没有工具调用时丢弃该轮 |

## 架构

```
index.js          Host 插件：导出 Config、注册 provider 路由、目录条目与模型发现
src/adapter.js    适配器：解析凭据、发起 /chat/completions 流式请求
src/wire.js       DSH 消息/工具 → 百炼请求体
src/stream.js     SSE 解码 + 百炼增量 → DSH StreamChunk
src/config.js     配置 Schema、思考档位
src/discovery.js  从百炼原生接口读取模型列表
src/errors.js     HTTP/传输错误 → DSH 失败码（AUTH、RATE_LIMIT…）
client.js         Settings > Models 卡片：接口地址、思考模式、模型列表、API Key
```

它实现的是 DSH 的 `LlmAdapter` 接口（`stream`、`prepareCall`、`resolveModel`、
`listModels`、`providerInfo`），不导入 `@deepseek-ai/dsh-llm`：失败通过带
`code` + `failure` 快照的 `Error` 上报，归属头按 Harness 约定单独构造。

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
| 模型列表 | 从百炼原生接口实时返回的聊天模型中选择，或输入任意模型 ID；每个模型保留 ID、显示名称、上下文窗口、最大输出、输入类型与思考开关 |
| API Key 输入框 | 通过凭据服务保存到 `BAILIAN_API_KEY` |

保存后，`baseURL`、`thinking.mode` 与 `models` 写入 profile patch 中该行的设置段；
API Key 只进凭据存储，不写入配置文件。

### 模型列表从哪里来

插件不内置任何模型 ID。点击卡片里的 **刷新模型列表** 时，Host 端请求百炼原生目录：

```
GET https://{endpoint-origin}/api/v1/models?page_no=1&page_size=100&language=zh-CN
```

- 读取 `capabilities`、`model_info`、`inference_metadata`，只保留能用于 chat
  completions 的模型（文本生成、深度思考、视觉理解、全模态等）；
- 按响应里的 `total` 自动翻页；
- 请求优先使用卡片里刚输入但尚未保存的 Key；没有输入时读取该路由已保存的凭据；
- 探测 Key 只用于本次请求，不会被写入配置或凭据存储；
- 仅支持阿里云百炼域名；自定义网关没有原生目录，需手动输入模型 ID。

模型条目里的“思考”开关决定 `thinking.mode: auto` 时是否发送
`enable_thinking`。从接口添加的模型默认关闭，可按模型打开，或把思考模式切到
“始终开启”。

### 为什么这些字段是 volatile

DSH 的设置服务只为「至少有一个可热更新字段」的 entry 发布命名空间，而
Settings > Models 又只渲染有命名空间的供应商行。因此本插件的 `displayName`、
`baseURL`、`apiKeyEnv`、`thinking.mode` 和 `models` 标记为 volatile：没有它们，
路由仍然能用，但整行会从设置页消失。其余字段（`provider`、`thinking` 的预算/
回放/保留开关）只在重启后生效，属于 patch 级配置。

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
`defaultEffort` 指定默认档位。

### 固定请求行为

- 输出上限字段：`max_completion_tokens`
- 流式用量：始终发送 `stream_options.include_usage`
- 温度：始终夹到 `[0, 1.99]`
- `parallel_tool_calls`：从不发送
- 请求超时：300 秒
- 不发送自定义请求体或请求头

## 验证

```bash
node tests/engine.test.mjs
node tests/plugin.test.mjs
node tests/discovery.test.mjs
```

测试覆盖：

- 本地 HTTP 服务模拟百炼流：推理/正文/工具调用/用量的分块顺序、
  `enable_thinking` 与预算、`max_completion_tokens`、温度夹取、401 → `AUTH`、
  缺少凭据 → `MISSING_CREDENTIAL`；
- 插件接线：路由、目录条目、设置命名空间所需的 volatile 字段、热更新后的引用值；
- 模型发现：原生目录分页与聊天模型过滤、草稿 Key 优先于已保存凭据、
  缺少凭据时不发请求、401 不重试；
- 卡片已经过渲染演练：自动获取、手动刷新、选择模型、思考开关与保存流程。

真实百炼接口的“获取模型列表”已由用户手动确认可用。

## 隐私

插件文件里没有任何账号、业务空间或密钥。接口地址默认是公共北京域名；
API Key 只存在于 DSH 的凭据存储（或你显式设置的环境变量）中。
