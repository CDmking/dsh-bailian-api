/**
 * Client half of @cdmking/dsh-bailian-api.
 *
 * The Models page gives an unknown adapter family no generated form, so this
 * card is the whole configuration surface for the native engine: endpoint
 * (public region, business workspace, or custom), thinking mode and its
 * advanced fields, the model list, and the API key. The model list is read from
 * the endpoint at runtime; the card stores only the rows the user picks.
 *
 * Settings writes go through the Host settings service into the profile patch;
 * the key is stored through the credentials service under the reference the
 * profile names (`BAILIAN_API_KEY` by default). The card keeps two independent
 * save states (settings and key), marks unsaved edits, and re-reads itself when
 * another surface writes the same namespace.
 */

window.__ModuleLoader__.load({
  id: '@cdmking/dsh-bailian-api',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'settings.bailian'
    /** Route key served by the native engine. */
    const PROVIDER = 'bailian'
    /** Settings namespace of that route (its Loader entry id). */
    const ROW_NS = 'bailian'
    const DEFAULT_KEY_REF = 'BAILIAN_API_KEY'
    /** `https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1` */
    const WORKSPACE_RE = /^https:\/\/([A-Za-z0-9][A-Za-z0-9_-]*)\.(cn-beijing|ap-southeast-1|us-east-1|eu-central-1|ap-northeast-1|cn-hongkong)\.maas\.aliyuncs\.com\/compatible-mode\/v1\/?$/
    const DEFAULT_CONTEXT_WINDOW = 131072
    const DEFAULT_MAX_TOKENS = 8192
    const DEFAULT_EFFORTS = [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ]
    /** Keep an undo offer available this long after a removal. */
    const UNDO_WINDOW_MS = 5000
    /** A write by this card also emits an update event; ignore it this long. */
    const SELF_WRITE_GRACE_MS = 2000

    const MODES = [
      { id: 'public-cn-beijing', kind: 'fixed', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', labelKey: 'modePublicBeijing' },
      { id: 'public-ap-southeast-1', kind: 'fixed', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', labelKey: 'modePublicSingapore' },
      { id: 'cn-beijing', kind: 'workspace', labelKey: 'modeCnBeijing' },
      { id: 'ap-southeast-1', kind: 'workspace', labelKey: 'modeApSoutheast1' },
      { id: 'us-east-1', kind: 'workspace', labelKey: 'modeUsEast1' },
      { id: 'eu-central-1', kind: 'workspace', labelKey: 'modeEuCentral1' },
      { id: 'ap-northeast-1', kind: 'workspace', labelKey: 'modeApNortheast1' },
      { id: 'cn-hongkong', kind: 'workspace', labelKey: 'modeCnHongkong' },
      { id: 'custom', kind: 'custom', labelKey: 'modeCustom' },
    ]
    const MODE_BY_ID = Object.fromEntries(MODES.map(mode => [mode.id, mode]))
    const FIXED_BY_URL = Object.fromEntries(MODES.flatMap(mode => mode.url === undefined ? [] : [[mode.url, mode.id]]))
    const THINKING_MODES = ['auto', 'on', 'off']

    // #region card-logic
    /**
     * Pure card logic, kept free of React and outer constants so
     * `tests/card.test.mjs` can evaluate exactly this block from the shipped
     * file (capacity checks, selector filtering, dirty tracking, editing
     * detection). Nothing here reads or writes the DOM.
     */
    const CARD_CONTEXT_DEFAULT = 131072
    const CARD_MAX_TOKENS_DEFAULT = 8192
    const CARD_EFFORT_BUDGETS = { low: 2048, medium: 8192, high: 16384 }
    const CARD_EXTREME_CONTEXT_MIN = 1024
    const CARD_EXTREME_CONTEXT_MAX = 2000000

    /** A positive whole number from a text or number field, or undefined. */
    function positiveInteger(value) {
      const number = typeof value === 'number' ? value : Number(String(value ?? '').trim())
      return Number.isInteger(number) && number > 0 ? number : undefined
    }

    /** A capacity draft as a positive whole number, or undefined (field is invalid). */
    function capacityNumber(value) {
      return positiveInteger(value)
    }

    /** Narrow one input-modality list to the two kinds the engine knows. */
    function normalizeInput(input) {
      const values = Array.isArray(input) ? input.filter(value => value === 'text' || value === 'image') : []
      return values.length > 0 ? values : ['text']
    }

    /** Map one persisted capacity provenance string onto the closed set. */
    function sourceOf(value) {
      return value === 'declared' || value === 'default' ? value : 'manual'
    }

    /**
     * Validate every model draft.
     * @returns {{models: object[]|null, errors: Record<number, object>, warnings: object[], top?: object}}
     *   `models` is set only when the whole list is valid; errors are i18n keys
     *   with optional interpolation params so the card owns the wording.
     */
    function validateModels(drafts) {
      const errors = {}
      const warnings = []
      const normalized = []
      const seen = new Set()
      if (!Array.isArray(drafts) || drafts.length === 0) {
        return { models: null, errors, warnings, top: { key: 'modelsEmpty' } }
      }
      for (let index = 0; index < drafts.length; index += 1) {
        const draft = drafts[index] ?? {}
        const fields = {}
        const id = typeof draft.id === 'string' ? draft.id.trim() : ''
        if (id.length === 0) fields.id = { key: 'modelIdEmpty' }
        else if (seen.has(id)) fields.id = { key: 'modelIdDuplicate', params: { id } }
        else seen.add(id)

        const contextWindow = capacityNumber(draft.contextWindow)
        const maxTokens = capacityNumber(draft.maxTokens)
        if (contextWindow === undefined) fields.contextWindow = { key: 'capacityPositive' }
        if (maxTokens === undefined) fields.maxTokens = { key: 'capacityPositive' }
        else if (contextWindow !== undefined && maxTokens > contextWindow) {
          fields.maxTokens = { key: 'maxExceedsContext', params: { max: maxTokens, context: contextWindow } }
        }
        if (contextWindow !== undefined
          && (contextWindow < CARD_EXTREME_CONTEXT_MIN || contextWindow > CARD_EXTREME_CONTEXT_MAX)) {
          warnings.push({ index, key: 'capacityExtreme', params: { value: contextWindow } })
        }

        const efforts = Array.isArray(draft.reasoningEfforts) ? draft.reasoningEfforts : []
        const effortIds = new Set()
        let effortError
        for (const effort of efforts) {
          const effortId = typeof effort?.id === 'string' ? effort.id.trim() : ''
          if (effortId.length === 0) {
            effortError = { key: 'effortIdEmpty' }
            break
          }
          if (effortIds.has(effortId)) {
            effortError = { key: 'effortIdDuplicate', params: { id: effortId } }
            break
          }
          effortIds.add(effortId)
        }
        const defaultEffort = typeof draft.defaultEffort === 'string' && draft.defaultEffort.length > 0
          ? draft.defaultEffort
          : undefined
        if (effortError === undefined && defaultEffort !== undefined && effortIds.size > 0 && !effortIds.has(defaultEffort)) {
          effortError = { key: 'defaultEffortMissing', params: { id: defaultEffort } }
        }
        if (effortError !== undefined) fields.reasoningEfforts = effortError
        if (Object.keys(fields).length > 0) errors[index] = fields

        const maxReasoningTokens = positiveInteger(draft.maxReasoningTokens)
        normalized.push({
          id,
          name: typeof draft.name === 'string' && draft.name.trim().length > 0 ? draft.name.trim() : id,
          contextWindow,
          maxTokens,
          input: normalizeInput(draft.input),
          thinking: draft.thinking === true,
          reasoningEfforts: efforts.map(effort => {
            const effortId = typeof effort?.id === 'string' ? effort.id.trim() : ''
            return {
              id: effortId,
              name: typeof effort?.name === 'string' && effort.name.trim().length > 0 ? effort.name.trim() : effortId,
            }
          }).filter(effort => effort.id.length > 0),
          ...(defaultEffort === undefined ? {} : { defaultEffort }),
          ...(maxReasoningTokens === undefined ? {} : { maxReasoningTokens }),
          thinkingOffUnsupported: draft.thinkingOffUnsupported === true,
          custom: draft.custom === true,
          contextSource: sourceOf(draft.contextSource),
          maxSource: sourceOf(draft.maxSource),
        })
      }
      const valid = Object.keys(errors).length === 0
      return { models: valid ? normalized : null, errors, warnings, top: undefined }
    }

    /** The default thinking budget as a positive whole number, or undefined. */
    function validateThinkingBudget(text) {
      return positiveInteger(text)
    }

    /**
     * Filter catalog rows by id and display name, case-insensitively, keeping
     * already-added rows visible (greyed) and tagging each with `added`.
     */
    function filterCatalog(catalog, query, addedIds) {
      const needle = String(query ?? '').trim().toLowerCase()
      const added = addedIds instanceof Set ? addedIds : new Set(Array.isArray(addedIds) ? addedIds : [])
      return (Array.isArray(catalog) ? catalog : [])
        .filter(entry => needle.length === 0
          || String(entry?.id ?? '').toLowerCase().includes(needle)
          || String(entry?.name ?? '').toLowerCase().includes(needle))
        .map(entry => ({ ...entry, added: added.has(entry.id) }))
    }

    /** Split one label into plain and matched runs for query highlighting. */
    function highlightParts(text, query) {
      const source = String(text ?? '')
      const needle = String(query ?? '').trim()
      if (needle.length === 0) return [{ text: source, match: false }]
      const lowerSource = source.toLowerCase()
      const lowerNeedle = needle.toLowerCase()
      const parts = []
      let from = 0
      for (;;) {
        const at = lowerSource.indexOf(lowerNeedle, from)
        if (at < 0) break
        if (at > from) parts.push({ text: source.slice(from, at), match: false })
        parts.push({ text: source.slice(at, at + needle.length), match: true })
        from = at + needle.length
      }
      if (from < source.length) parts.push({ text: source.slice(from), match: false })
      return parts.length > 0 ? parts : [{ text: source, match: false }]
    }

    /** Move a listbox highlight, wrapping at both ends; -1 when the list is empty. */
    function moveHighlight(index, delta, length) {
      if (length <= 0) return -1
      if (index < 0) return delta > 0 ? 0 : length - 1
      return (index + delta + length) % length
    }

    /**
     * Whether an endpoint exposes the native Bailian model catalog. Kept in
     * step with `src/discovery.js`: only dashscope public hosts and
     * `*.maas.aliyuncs.com` workspace hosts answer `/api/v1/models`.
     */
    function isNativeCatalogHost(baseURL) {
      let hostname
      try {
        hostname = new URL(String(baseURL ?? '')).hostname
      } catch (_invalidEndpoint) {
        return false
      }
      return /^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(hostname)
        || /^(?:[a-z0-9][a-z0-9_-]*\.)+maas\.aliyuncs\.com$/i.test(hostname)
    }

    /** Stable cache key for one endpoint plus credential, without storing the key. */
    function catalogFingerprint(endpoint, key) {
      const raw = `${String(endpoint ?? '')}\u0000${String(key ?? '')}`
      let hash = 2166136261
      for (let index = 0; index < raw.length; index += 1) {
        hash ^= raw.charCodeAt(index)
        hash = Math.imul(hash, 16777619)
      }
      return `${String(endpoint ?? '')}\u0000${(hash >>> 0).toString(36)}`
    }

    /** One draft's user-editable facts, in a stable serialization. */
    function modelComparable(model) {
      const value = model ?? {}
      return JSON.stringify({
        id: String(value.id ?? '').trim(),
        name: String(value.name ?? '').trim(),
        contextWindow: String(value.contextWindow ?? ''),
        maxTokens: String(value.maxTokens ?? ''),
        input: [...normalizeInput(value.input)].sort(),
        thinking: value.thinking === true,
        reasoningEfforts: (Array.isArray(value.reasoningEfforts) ? value.reasoningEfforts : [])
          .map(effort => ({ id: String(effort?.id ?? '').trim(), name: String(effort?.name ?? '').trim() })),
        defaultEffort: String(value.defaultEffort ?? ''),
        thinkingOffUnsupported: value.thinkingOffUnsupported === true,
        custom: value.custom === true,
      })
    }

    /** Whether a draft no longer matches the row it was added from. */
    function isModelEdited(draft, origin) {
      return modelComparable(draft) !== modelComparable(origin)
    }

    /** How many drafts carry an invalid capacity pair. */
    function capacityProblems(drafts) {
      let count = 0
      for (const draft of Array.isArray(drafts) ? drafts : []) {
        const contextWindow = capacityNumber(draft?.contextWindow)
        const maxTokens = capacityNumber(draft?.maxTokens)
        if (contextWindow === undefined || maxTokens === undefined || maxTokens > contextWindow) count += 1
      }
      return count
    }

    /** The whole editable form as one string, for dirty tracking. */
    function formSignature(form) {
      const value = form ?? {}
      return JSON.stringify({
        mode: String(value.mode ?? ''),
        workspace: String(value.workspace ?? ''),
        customUrl: String(value.customUrl ?? ''),
        thinkingMode: String(value.thinkingMode ?? ''),
        budget: String(value.budget ?? ''),
        replay: value.replay === true,
        preserve: value.preserve === true,
        models: (Array.isArray(value.models) ? value.models : []).map(model => JSON.parse(modelComparable(model))),
        key: String(value.apiKey ?? ''),
      })
    }

    /** Interpolate `{name}` placeholders in translated copy. */
    function formatParams(text, params) {
      let output = String(text ?? '')
      for (const [name, value] of Object.entries(params ?? {})) {
        output = output.split(`{${name}}`).join(String(value))
      }
      return output
    }

    /** Default budget for one reasoning level id, when the plugin knows it. */
    function effortBudget(effortId) {
      return CARD_EFFORT_BUDGETS[effortId]
    }
    // #endregion card-logic

    const DICTS = {
      en: {
        title: 'Aliyun Bailian engine',
        desc: 'This provider is served by the plugin\'s own chat-completions engine. Choose the endpoint, the thinking mode, the models to offer, and the API key; nothing here is shared with other providers.',
        mode: 'Endpoint',
        workspace: 'Workspace ID',
        workspacePlaceholder: 'llm-xxxxxxxxxxxx',
        customUrl: 'Base URL',
        customPlaceholder: 'https://gateway.example/v1',
        thinking: 'Thinking mode',
        thinkingAuto: 'Follow each model',
        thinkingOn: 'Always on',
        thinkingOff: 'Off',
        apiKey: 'API key',
        apiKeyPlaceholder: 'Paste a new key to replace the stored one',
        keyConfigured: 'A key is saved',
        keyMissing: 'No key saved',
        clearKey: 'Clear saved key',
        clearingKey: 'Clearing…',
        keyCleared: 'The saved key was removed.',
        keyClearFailed: 'Could not clear the key: ',
        models: 'Models',
        modelsDesc: 'The list is fetched from the endpoint. Search and press Enter to add a listed model, or type any model ID and use Add. The rows below stay editable so every model can be renamed or tuned.',
        addCatalogModel: 'Add a listed model',
        selectorPlaceholder: 'Search by name or ID…',
        selectorNeedEndpoint: 'Choose a valid endpoint first.',
        selectorNeedKey: 'Enter an API key or save one first; the catalog is fetched with it.',
        selectorCustomGateway: 'A custom gateway has no native model catalog. Type a model ID and use Add.',
        selectorLoading: 'Loading models from the endpoint…',
        selectorRetry: 'Retry',
        selectorNoMatch: 'No listed model matches "{query}". Use Add to add it by hand.',
        selectorAdded: 'Added',
        selectorCount: '{count} models',
        selectorStale: 'Catalog is stale; refresh to update.',
        selectorRefresh: 'Refresh',
        selectorEmpty: 'The endpoint returned no chat models. If it discloses no capability information, type a model ID by hand.',
        catalogEmpty: 'No chat models were returned. Check the key and endpoint, or enter a model ID by hand.',
        customModel: 'Custom model ID',
        customModelPlaceholder: 'e.g. qwen3.5-plus',
        addCustom: 'Add',
        addCustomEstimate: 'Not in the catalog: created with 131072 / 8192 estimates, editable.',
        refreshModels: 'Refresh model list',
        discovering: 'Loading models from the endpoint…',
        discovered: '{count} models available',
        discoveryFailed: 'Could not load the model list: ',
        remove: 'Remove',
        modelId: 'Model ID',
        modelName: 'Display name',
        contextWindow: 'Context window',
        maxTokens: 'Max output tokens',
        inputTypes: 'Input types',
        inputText: 'Text',
        inputImage: 'Image',
        thinkingPerModel: 'Thinking',
        newModel: 'New model',
        modelsEmpty: 'Add at least one model.',
        modelIdEmpty: 'Every model needs an ID.',
        modelIdDuplicate: 'That model ID is already listed: {id}',
        capacityInvalid: 'Context window and max output tokens must be positive whole numbers.',
        capacityPositive: 'Enter a positive whole number.',
        maxExceedsContext: 'Max output tokens ({max}) must not exceed the context window ({context}).',
        capacityExtreme: 'Context window {value} is unusual; check the endpoint listing.',
        capacitySource: 'Source: {source}',
        sourceDeclared: 'endpoint',
        sourceDefault: 'default (not disclosed)',
        sourceManual: 'entered',
        modelCount: '{count} listed',
        save: 'Save',
        saving: 'Saving…',
        loading: 'Reading the current settings…',
        saved: 'Saved. The engine uses these settings from the next request.',
        savedSettings: 'Settings saved.',
        savedAll: 'Saved. Applies from the next request.',
        keySaveFailed: 'Settings saved, but the key was not: {message}',
        retryKey: 'Retry key',
        fixErrors: 'Some fields need attention before saving.',
        invalidWorkspace: 'Use letters, digits, hyphen, or underscore for the Workspace ID.',
        invalidUrl: 'Enter a complete http:// or https:// URL.',
        loadFailed: 'Could not read the current settings: ',
        saveFailed: 'Save failed: ',
        keyHint: 'The key is stored as {ref}. The engine also falls back to that environment variable.',
        modePublicBeijing: 'Beijing (public endpoint)',
        modePublicSingapore: 'Singapore (public endpoint)',
        modeCnBeijing: 'Beijing (business workspace)',
        modeApSoutheast1: 'Singapore (business workspace)',
        modeUsEast1: 'US Virginia (business workspace)',
        modeEuCentral1: 'Germany Frankfurt (business workspace)',
        modeApNortheast1: 'Japan Tokyo (business workspace)',
        modeCnHongkong: 'China Hong Kong (business workspace)',
        modeCustom: 'Custom endpoint',
        advanced: 'Advanced',
        hideAdvanced: 'Hide advanced',
        reasoningEfforts: 'Reasoning levels',
        reasoningEffortsEmpty: 'Empty means the default low / medium / high levels.',
        effortId: 'Level ID',
        effortName: 'Display name',
        addEffort: 'Add level',
        defaultEffort: 'Default level',
        defaultEffortNone: 'None',
        effortIdEmpty: 'Every level needs an ID.',
        effortIdDuplicate: 'That level ID is already listed: {id}',
        defaultEffortMissing: 'The default level "{id}" is not in the list.',
        reasoningCap: 'Reasoning cap: {value} tokens (from the endpoint).',
        reasoningClampHint: 'The model caps reasoning at {cap}; level "{effort}" will be sent as {cap}.',
        effortBudgetsTitle: 'Level budgets',
        effortBudgetsHint: 'Level → thinking_budget',
        thinkingAdvanced: 'Advanced thinking',
        thinkingBudget: 'Default thinking budget',
        thinkingReplay: 'Replay reasoning history',
        thinkingPreserve: 'Preserve thinking across turns',
        thinkingAdvancedHint: 'Saved with the model list; applies from the next request.',
        budgetInvalid: 'The default thinking budget must be a positive whole number.',
        thinkingOffUnsupported: 'Rejects enable_thinking:false',
        thinkingOffUnsupportedHint: 'Mark this when the model refuses to disable thinking (HTTP 400). Requests then follow the model default.',
        thinkingOffUnsupportedBadge: 'Thinking-off unsupported',
        thinkingLocked: 'The global thinking mode decides this. Switch to "Follow each model" to edit.',
        imageHint: 'Controls whether the chat box accepts images.',
        imageDefaultHint: 'No input type declared: treated as text only.',
        testConnection: 'Test connection',
        testing: 'Testing…',
        testOk: 'Connected: {count} chat models in {ms} ms.',
        testFailed: 'Connection test failed: ',
        testUnavailable: 'A custom gateway has no native catalog to test. Send a message to verify it.',
        testHint: 'Sends one catalog request to the endpoint.',
        dirty: 'Unsaved changes',
        externalUpdate: 'These settings changed elsewhere.',
        reloadDiscard: 'Reload (discard my changes)',
        conflictReload: 'The settings changed elsewhere, so this save was refused. Reload and try again.',
        reload: 'Reload',
        restorePrompt: 'An unsaved edit from earlier is available.',
        restore: 'Continue editing',
        discard: 'Discard',
        confirmRemove: 'This model has edits. Remove it?',
        confirm: 'Remove',
        cancel: 'Cancel',
        removedToast: 'Removed {id}',
        undo: 'Undo',
        missingModel: 'Not in the latest catalog. Kept for old sessions; new requests may fail.',
        keepModel: 'Keep',
        removeModel: 'Remove',
        invalidLegacy: '{count} model(s) have invalid capacities. Nothing was rewritten; fix them before saving.',
      },
      zh: {
        title: '阿里云百炼原生引擎',
        desc: '该供应商由本插件自带的 chat-completions 转换引擎直接服务。在这里选择接口地址、思考模式、要提供的百炼模型并填写 API Key，这些设置只影响这一个供应商。',
        mode: '接口地址',
        workspace: '业务空间 ID',
        workspacePlaceholder: 'llm-xxxxxxxxxxxx',
        customUrl: '接口地址',
        customPlaceholder: 'https://gateway.example/v1',
        thinking: '思考模式',
        thinkingAuto: '跟随每个模型',
        thinkingOn: '始终开启',
        thinkingOff: '关闭',
        apiKey: 'API Key',
        apiKeyPlaceholder: '粘贴新的 Key 以替换已保存的 Key',
        keyConfigured: '已保存 Key',
        keyMissing: '尚未保存 Key',
        clearKey: '清除已保存 Key',
        clearingKey: '清除中…',
        keyCleared: '已清除保存的 Key。',
        keyClearFailed: '清除 Key 失败：',
        models: '模型',
        modelsDesc: '模型列表由接口实时返回。搜索后按 Enter 加入列表中的模型，或输入任意模型 ID 后点“添加”。下方每一行仍可改名和调整参数。',
        addCatalogModel: '添加接口返回的模型',
        selectorPlaceholder: '按名称或 ID 搜索…',
        selectorNeedEndpoint: '请先选择有效的接口地址。',
        selectorNeedKey: '请先填写或保存 API Key，目录需要用它拉取。',
        selectorCustomGateway: '自定义网关没有原生模型目录。请直接输入模型 ID 并点“添加”。',
        selectorLoading: '正在从接口获取模型列表…',
        selectorRetry: '重试',
        selectorNoMatch: '目录中没有匹配“{query}”的模型。可用“添加”按手输 ID 加入。',
        selectorAdded: '已添加',
        selectorCount: '共 {count} 个',
        selectorStale: '目录已过期，可刷新更新。',
        selectorRefresh: '刷新',
        selectorEmpty: '接口没有返回可用的聊天模型。若接口不披露能力信息，请手动输入模型 ID。',
        catalogEmpty: '接口没有返回可用的聊天模型。请检查 Key 和接口地址，或手动输入模型 ID。',
        customModel: '自定义模型 ID',
        customModelPlaceholder: '例如 qwen3.5-plus',
        addCustom: '添加',
        addCustomEstimate: '不在目录中：按 131072 / 8192 估算创建，可修改。',
        refreshModels: '刷新模型列表',
        discovering: '正在从接口获取模型列表…',
        discovered: '已获取 {count} 个模型',
        discoveryFailed: '获取模型列表失败：',
        remove: '移除',
        modelId: '模型 ID',
        modelName: '显示名称',
        contextWindow: '上下文窗口',
        maxTokens: '最大输出 Token',
        inputTypes: '输入类型',
        inputText: '文本',
        inputImage: '图片',
        thinkingPerModel: '思考',
        newModel: '新模型',
        modelsEmpty: '请至少添加一个模型。',
        modelIdEmpty: '每个模型都需要填写模型 ID。',
        modelIdDuplicate: '模型 ID 重复：{id}',
        capacityInvalid: '上下文窗口与最大输出必须是正整数。',
        capacityPositive: '请填写正整数。',
        maxExceedsContext: '最大输出（{max}）不能超过上下文窗口（{context}）。',
        capacityExtreme: '上下文窗口 {value} 不太常见，请核对接口声明。',
        capacitySource: '来源：{source}',
        sourceDeclared: '接口声明',
        sourceDefault: '默认值（未声明）',
        sourceManual: '手动输入',
        modelCount: '共 {count} 个',
        save: '保存',
        saving: '保存中…',
        loading: '正在读取当前设置…',
        saved: '已保存，下一次请求起生效。',
        savedSettings: '设置已保存。',
        savedAll: '已保存，下一次请求起生效。',
        keySaveFailed: '设置已保存，但 Key 保存失败：{message}',
        retryKey: '重试保存 Key',
        fixErrors: '有字段需要修正后才能保存。',
        invalidWorkspace: '业务空间 ID 只能包含字母、数字、短划线或下划线。',
        invalidUrl: '请输入完整的 http:// 或 https:// 地址。',
        loadFailed: '读取当前设置失败：',
        saveFailed: '保存失败：',
        keyHint: 'Key 会保存为 {ref}；引擎在该变量存在时也会直接读取它。',
        modePublicBeijing: '北京（公共域名）',
        modePublicSingapore: '新加坡（公共域名）',
        modeCnBeijing: '华北2 北京（业务空间）',
        modeApSoutheast1: '新加坡（业务空间）',
        modeUsEast1: '美国 弗吉尼亚（业务空间）',
        modeEuCentral1: '德国 法兰克福（业务空间）',
        modeApNortheast1: '日本 东京（业务空间）',
        modeCnHongkong: '中国香港（业务空间）',
        modeCustom: '自定义地址',
        advanced: '高级',
        hideAdvanced: '收起高级',
        reasoningEfforts: '推理档位',
        reasoningEffortsEmpty: '留空表示使用默认的 low / medium / high 三档。',
        effortId: '档位 ID',
        effortName: '显示名称',
        addEffort: '添加档位',
        defaultEffort: '默认档位',
        defaultEffortNone: '不指定',
        effortIdEmpty: '每个档位都需要 ID。',
        effortIdDuplicate: '档位 ID 重复：{id}',
        defaultEffortMissing: '默认档位“{id}”不在列表中。',
        reasoningCap: '推理上限：{value} token（接口声明）。',
        reasoningClampHint: '该模型推理上限 {cap}，档位“{effort}”将按 {cap} 发送。',
        effortBudgetsTitle: '档位预算',
        effortBudgetsHint: '档位 → thinking_budget',
        thinkingAdvanced: '思考高级',
        thinkingBudget: '默认思考预算',
        thinkingReplay: '回放历史推理内容',
        thinkingPreserve: '跨轮次保留思考',
        thinkingAdvancedHint: '随模型列表一起保存，下一次请求起生效。',
        budgetInvalid: '默认思考预算必须是正整数。',
        thinkingOffUnsupported: '不支持关闭思考',
        thinkingOffUnsupportedHint: '当模型拒绝关闭思考（HTTP 400）时勾选。之后请求将跟随模型默认值。',
        thinkingOffUnsupportedBadge: '不支持关闭思考',
        thinkingLocked: '当前由全局思考模式决定；切到“跟随每个模型”后可编辑。',
        imageHint: '决定聊天框能否贴图。',
        imageDefaultHint: '未声明输入类型：按仅文本处理。',
        testConnection: '测试连接',
        testing: '测试中…',
        testOk: '连接成功：{count} 个聊天模型，耗时 {ms} ms。',
        testFailed: '连接测试失败：',
        testUnavailable: '自定义网关没有原生目录可测。请发送一条消息验证。',
        testHint: '会向接口发送一次目录请求。',
        dirty: '有未保存的更改',
        externalUpdate: '设置已在别处更新。',
        reloadDiscard: '重新载入（丢弃我的修改）',
        conflictReload: '设置已在别处更新，本次保存被拒绝。请重新载入后再试。',
        reload: '重新载入',
        restorePrompt: '检测到上次未保存的编辑。',
        restore: '继续上次编辑',
        discard: '丢弃',
        confirmRemove: '该模型已被修改，确认移除？',
        confirm: '确认移除',
        cancel: '取消',
        removedToast: '已移除 {id}',
        undo: '撤销',
        missingModel: '已不在最新目录中。仍可用于旧会话，但新请求可能失败。',
        keepModel: '仍保留',
        removeModel: '移除',
        invalidLegacy: '有 {count} 个模型的容量不合法。没有自动改写；请修正后再保存。',
      },
    }

    /** Read the baseURL a profile currently resolves and map it back to editor state. */
    function detect(url) {
      const trimmed = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : ''
      const fixed = FIXED_BY_URL[trimmed]
      if (fixed !== undefined) return { mode: fixed, workspace: '', customUrl: '' }
      const match = WORKSPACE_RE.exec(trimmed)
      if (match !== null) return { mode: match[2], workspace: match[1], customUrl: '' }
      if (trimmed !== '') return { mode: 'custom', workspace: '', customUrl: trimmed }
      return { mode: 'public-cn-beijing', workspace: '', customUrl: '' }
    }

    /** One stored/discovered model entry as an editable card row. */
    function toDraft(entry) {
      const id = typeof entry?.id === 'string' ? entry.id : ''
      const input = Array.isArray(entry?.input)
        ? entry.input.filter(value => typeof value === 'string' && value.length > 0)
        : []
      // Preserve an invalid stored value as text instead of silently rewriting
      // it: UX-4 requires the card to show, not fix, a legacy bad capacity.
      const contextText = entry?.contextWindow === undefined || entry?.contextWindow === null
        ? String(DEFAULT_CONTEXT_WINDOW)
        : String(entry.contextWindow)
      const maxText = entry?.maxTokens === undefined || entry?.maxTokens === null
        ? String(DEFAULT_MAX_TOKENS)
        : String(entry.maxTokens)
      return {
        id,
        name: typeof entry?.name === 'string' ? entry.name : '',
        contextWindow: contextText,
        maxTokens: maxText,
        input: input.length > 0 ? input : ['text'],
        thinking: entry?.thinking === true,
        thinkingOffUnsupported: entry?.thinkingOffUnsupported === true,
        ...(Number.isFinite(entry?.maxReasoningTokens) && entry.maxReasoningTokens > 0
          ? { maxReasoningTokens: entry.maxReasoningTokens }
          : {}),
        ...(Array.isArray(entry?.reasoningEfforts) && entry.reasoningEfforts.length > 0
          ? { reasoningEfforts: entry.reasoningEfforts.map(effort => ({ id: effort.id, name: effort.name ?? effort.id })) }
          : {}),
        ...(typeof entry?.defaultEffort === 'string' && entry.defaultEffort.length > 0
          ? { defaultEffort: entry.defaultEffort }
          : {}),
        custom: entry?.custom === true,
        contextSource: sourceOf(entry?.contextSource ?? (entry?.contextWindow === undefined ? 'default' : 'manual')),
        maxSource: sourceOf(entry?.maxSource ?? (entry?.maxTokens === undefined ? 'default' : 'manual')),
        missing: false,
      }
    }

    /** One discovered candidate as an editable row; undisclosed capacities keep the estimate source. */
    function fromDiscovered(candidate) {
      return {
        ...toDraft({
          id: candidate?.id,
          name: candidate?.name,
          contextWindow: candidate?.contextWindow,
          maxTokens: candidate?.maxTokens,
          input: Array.isArray(candidate?.inputModalities) ? candidate.inputModalities : ['text'],
          thinking: false,
        }),
        contextSource: Number.isFinite(candidate?.contextWindow) && candidate.contextWindow > 0 ? 'declared' : 'default',
        maxSource: Number.isFinite(candidate?.maxTokens) && candidate.maxTokens > 0 ? 'declared' : 'default',
      }
    }

    /** Deep clone a plain draft/model object. */
    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    /** Module-level catalog cache: endpoint+key fingerprint -> rows and time. */
    const catalogCache = new Map()
    /** In-flight discovery calls, deduplicated by fingerprint. */
    const catalogInFlight = new Map()
    /** Unsaved non-secret draft, kept across card remounts in this page session. */
    let cardDraftCache = null

    const styles = {
      card: {
        marginTop: '14px',
        padding: '12px 14px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '10px',
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      head: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      title: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      badge: {
        fontSize: '10px',
        padding: '1px 6px',
        borderRadius: '999px',
        color: 'var(--dsw-alias-label-secondary)',
        border: '1px solid var(--dsw-alias-border-l2)',
        whiteSpace: 'nowrap',
      },
      desc: { margin: '4px 0 10px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      row: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' },
      field: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '150px', flex: '1 1 150px' },
      label: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' },
      control: {
        width: '100%',
        boxSizing: 'border-box',
        height: '30px',
        padding: '0 8px',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '7px',
        outline: 'none',
      },
      invalidControl: { borderColor: 'var(--dsw-alias-state-error-primary)' },
      button: {
        height: '30px',
        padding: '0 14px',
        fontSize: '13px',
        fontWeight: 500,
        color: 'var(--dsw-alias-bg-base)',
        background: 'var(--dsw-alias-brand-primary)',
        border: 'none',
        borderRadius: '7px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      buttonDisabled: { opacity: 0.55, cursor: 'default' },
      secondaryButton: {
        height: '28px',
        padding: '0 10px',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-primary)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '7px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flex: '0 0 auto',
      },
      smallButton: {
        height: '24px',
        padding: '0 8px',
        fontSize: '11px',
        color: 'var(--dsw-alias-label-primary)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '6px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      removeButton: {
        height: '26px',
        padding: '0 8px',
        fontSize: '12px',
        color: 'var(--dsw-alias-state-error-primary)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '7px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      actions: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '12px', flexWrap: 'wrap' },
      section: { marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--dsw-alias-border-l1)' },
      sectionHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
      sectionTitle: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      sectionCount: { marginLeft: '6px', fontSize: '11px', fontWeight: 400, color: 'var(--dsw-alias-label-secondary)' },
      sectionDesc: { margin: '4px 0 10px', fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      addRow: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' },
      inline: { display: 'flex', gap: '6px', alignItems: 'center' },
      relative: { position: 'relative', flex: '1 1 260px', minWidth: '200px' },
      dropdown: {
        position: 'absolute',
        top: '100%',
        left: 0,
        right: 0,
        zIndex: 30,
        marginTop: '4px',
        maxHeight: '260px',
        overflowY: 'auto',
        padding: '4px',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '8px',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
      },
      dropdownRow: {
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: '8px',
        padding: '6px 8px',
        borderRadius: '6px',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
      },
      dropdownActive: { background: 'var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-base))' },
      dropdownAdded: { opacity: 0.55, cursor: 'default' },
      dropdownMeta: { fontSize: '10px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' },
      dropdownNote: { margin: 0, padding: '8px', fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      mark: { background: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-bg-base)', borderRadius: '3px', padding: '0 1px' },
      modelList: { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '10px' },
      modelCard: {
        padding: '10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-base)',
      },
      modelHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
      modelTitle: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      modelGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px', marginTop: '8px' },
      checkRow: { display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', marginTop: '8px' },
      check: {
        display: 'inline-flex',
        gap: '5px',
        alignItems: 'center',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
      },
      hint: { margin: '4px 0 0', fontSize: '10px', lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)' },
      empty: { margin: '10px 0 0', fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-state-warn-primary)' },
      status: { margin: '8px 0 0', fontSize: '12px', lineHeight: 1.4 },
      keyState: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' },
      errorText: { fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-state-error-primary)' },
      warnText: { margin: '6px 0 0', fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-state-warn-primary)' },
      banner: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
        margin: '8px 0 0',
        padding: '8px 10px',
        borderRadius: '8px',
        fontSize: '12px',
        lineHeight: 1.4,
        background: 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base))',
        border: '1px solid var(--dsw-alias-border-l2)',
      },
      bannerWarn: { borderColor: 'var(--dsw-alias-state-warn-primary)' },
      bannerError: { borderColor: 'var(--dsw-alias-state-error-primary)' },
      bannerOk: { borderColor: 'var(--dsw-alias-state-success-primary)' },
      advanced: { marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed var(--dsw-alias-border-l1)' },
      advancedGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', marginTop: '6px' },
      effortRow: { display: 'grid', gridTemplateColumns: 'minmax(90px, 1fr) minmax(90px, 1fr) auto', gap: '6px', alignItems: 'center', marginTop: '6px' },
      toastWrap: { position: 'sticky', bottom: 0, display: 'flex', justifyContent: 'flex-end', marginTop: '10px' },
      toast: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '6px 10px',
        fontSize: '12px',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)',
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.16)',
      },
    }

    function BailianEngineCard(props) {
      const settings = props.settings
      const credentials = props.credentials
      const llm = props.llm
      const t = props.t
      const subscribe = props.subscribe
      /**
       * Route id this card's discovery request names. The slot is already keyed
       * by the adapter's settings namespace, so a renamed `provider` must not
       * hide the card; fall back to the shipped route only when none is passed.
       */
      const routeProvider = props.provider !== undefined
        && typeof props.provider.provider === 'string'
        && props.provider.provider.length > 0
        ? props.provider.provider
        : PROVIDER

      const [state, setState] = React.useState({
        loading: true,
        mode: 'public-cn-beijing',
        workspace: '',
        customUrl: '',
        thinkingMode: 'auto',
        budget: String(DEFAULT_MAX_TOKENS),
        replay: false,
        preserve: false,
        keyRef: DEFAULT_KEY_REF,
        keyConfigured: false,
        apiKey: '',
        models: [],
        catalog: [],
        catalogBusy: false,
        catalogError: null,
        customModelId: '',
        catalogLoaded: false,
        catalogStale: false,
        catalogFingerprint: undefined,
        selectorOpen: false,
        selectorQuery: '',
        selectorHighlight: -1,
        revision: undefined,
        busy: false,
        testing: false,
        notice: null,
        errors: {},
        errorOrder: [],
        warnings: [],
        settingsSaved: false,
        keyError: null,
        dirty: false,
        savedSignature: undefined,
        externalChange: false,
        restorePrompt: false,
        legacyCapacityCount: 0,
        pendingRemove: null,
        undo: null,
        advancedOpen: {},
      })
      const stateRef = React.useRef(state)
      stateRef.current = state
      const selfWriteUntil = React.useRef(0)
      const autoFetched = React.useRef(false)
      const undoTimer = React.useRef(null)
      const selectorInputRef = React.useRef(null)
      const focusRefs = React.useRef({})
      const readHostRef = React.useRef(null)
      const fieldRef = key => node => {
        if (node === null) delete focusRefs.current[key]
        else focusRefs.current[key] = node
      }

      const modeFieldId = React.useId()
      const workspaceFieldId = React.useId()
      const customFieldId = React.useId()
      const thinkingFieldId = React.useId()
      const keyFieldId = React.useId()
      const selectorFieldId = React.useId()
      const selectorListId = React.useId()
      const customModelFieldId = React.useId()
      const budgetFieldId = React.useId()

      /** One error entry as localized text. */
      const errorText = error => error === undefined ? '' : formatParams(t(error.key), error.params)

      /** Read the host's current settings and credential state into the form. */
      const readHost = (silent = false) => {
        return Promise.resolve(settings.describe()).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            setState(current => ({
              ...current,
              loading: false,
              notice: { kind: 'error', text: String(t('loadFailed')) + String(message) },
            }))
            return undefined
          }
          const namespaces = Array.isArray(result.value.namespaces) ? result.value.namespaces : []
          const row = namespaces.find(candidate => candidate.ns === ROW_NS)
          const value = row !== undefined && row.value !== null && typeof row.value === 'object' ? row.value : {}
          const url = typeof value.baseURL === 'string' ? value.baseURL : ''
          const thinking = value.thinking !== null && typeof value.thinking === 'object' ? value.thinking : {}
          const thinkingMode = THINKING_MODES.includes(thinking.mode) ? thinking.mode : 'auto'
          const budget = Number.isFinite(thinking.budget) && thinking.budget > 0 ? thinking.budget : DEFAULT_MAX_TOKENS
          const keyRef = typeof value.apiKeyEnv === 'string' && value.apiKeyEnv.length > 0 ? value.apiKeyEnv : DEFAULT_KEY_REF
          const models = Array.isArray(value.models) ? value.models.map(entry => {
            const draft = toDraft(entry)
            return { ...draft, origin: clone(draft) }
          }) : []
          const revision = row !== undefined && typeof row.revision === 'number' ? row.revision : undefined
          const legacyCapacityCount = capacityProblems(models)
          return Promise.resolve(credentials.describe([keyRef])).then(described => {
            const info = described !== undefined && described.ok === true && described.value !== null && typeof described.value === 'object'
              ? described.value[keyRef]
              : undefined
            setState(current => {
              const detected = detect(url)
              // Recompute the fingerprint of the endpoint the host now names so
              // a reload after an endpoint change flags the old catalog stale
              // instead of silently presenting rows from another host.
              const detectedURL = detected.mode === 'custom'
                ? detected.customUrl
                : detected.mode === 'public-cn-beijing'
                  ? MODE_BY_ID['public-cn-beijing'].url
                  : detected.mode === 'public-ap-southeast-1'
                    ? MODE_BY_ID['public-ap-southeast-1'].url
                    : `https://${detected.workspace}.${detected.mode}.maas.aliyuncs.com/compatible-mode/v1`
              const expectedKey = current.apiKey.trim().length > 0 ? current.apiKey.trim() : `stored:${keyRef}`
              const next = {
                ...current,
                loading: false,
                ...detected,
                thinkingMode,
                budget: String(budget),
                replay: thinking.replay === true,
                preserve: thinking.preserve === true,
                keyRef,
                keyConfigured: info !== undefined && info.configured === true,
                models,
                revision,
                legacyCapacityCount,
                errors: {},
                errorOrder: [],
                warnings: [],
                pendingRemove: null,
                undo: null,
                catalogStale: current.catalogLoaded && current.catalogFingerprint !== catalogFingerprint(detectedURL, expectedKey),
                ...silent ? {} : { notice: null },
              }
              return {
                ...next,
                savedSignature: formSignature({ ...next, apiKey: '' }),
                dirty: legacyCapacityCount > 0,
                restorePrompt: cardDraftCache !== null,
              }
            })
          })
        }).catch(error => {
          setState(current => ({
            ...current,
            loading: false,
            notice: {
              kind: 'error',
              text: String(t('loadFailed')) + String(error && error.message ? error.message : error),
            },
          }))
        })
      }
      readHostRef.current = readHost

      React.useEffect(() => {
        let live = true
        setState(current => ({ ...current, loading: true }))
        Promise.resolve(readHost(false)).then(() => {
          if (!live) return
        })
        return () => {
          live = false
          // Keep non-secret edits for the next mount in this page session.
          const current = stateRef.current
          if (current.dirty && !current.busy && !current.loading) {
            cardDraftCache = {
              mode: current.mode,
              workspace: current.workspace,
              customUrl: current.customUrl,
              thinkingMode: current.thinkingMode,
              budget: current.budget,
              replay: current.replay,
              preserve: current.preserve,
              models: clone(current.models),
            }
          }
        }
      }, [settings, credentials, t])

      // Dirty tracking: compare the whole editable form with the last save/load.
      React.useEffect(() => {
        if (state.loading || state.savedSignature === undefined) return
        const signature = formSignature(state)
        const dirty = signature !== state.savedSignature || state.legacyCapacityCount > 0
        if (dirty !== state.dirty) {
          setState(current => current.loading ? current : { ...current, dirty })
        }
      }, [
        state.loading,
        state.savedSignature,
        state.mode,
        state.workspace,
        state.customUrl,
        state.thinkingMode,
        state.budget,
        state.replay,
        state.preserve,
        state.models,
        state.apiKey,
        state.dirty,
        state.legacyCapacityCount,
      ])

      // External writes: silently re-read when clean, otherwise offer a reload.
      React.useEffect(() => {
        if (typeof subscribe !== 'function') return undefined
        const refresh = () => {
          if (Date.now() < selfWriteUntil.current) return
          if (stateRef.current.dirty) {
            setState(current => ({ ...current, externalChange: true }))
            return
          }
          readHostRef.current?.(true)
        }
        const offs = [
          subscribe('settings/document-updated', ns => {
            if (ns === undefined || ns === ROW_NS) refresh()
          }),
          subscribe('credentials/record-updated', refresh),
          subscribe('credentials/reference-updated', refresh),
        ]
        return () => {
          for (const off of offs) {
            if (typeof off === 'function') off()
          }
        }
      }, [subscribe])

      // Warn before a page unload drops unsaved edits.
      React.useEffect(() => {
        if (!state.dirty || typeof window === 'undefined') return undefined
        const handler = event => {
          event.preventDefault()
          event.returnValue = ''
        }
        window.addEventListener('beforeunload', handler)
        return () => window.removeEventListener('beforeunload', handler)
      }, [state.dirty])

      React.useEffect(() => () => {
        if (undoTimer.current !== null) clearTimeout(undoTimer.current)
      }, [])

      const mode = MODE_BY_ID[state.mode] === undefined ? MODE_BY_ID['public-cn-beijing'] : MODE_BY_ID[state.mode]
      const disabled = state.busy || state.loading
      const typedKey = state.apiKey.trim()
      const hasKey = typedKey.length > 0 || state.keyConfigured

      /** The endpoint the draft endpoint fields name, or an i18n key naming what is wrong. */
      const draftEndpoint = () => {
        const selected = MODE_BY_ID[state.mode] === undefined ? MODE_BY_ID['public-cn-beijing'] : MODE_BY_ID[state.mode]
        if (selected.kind === 'fixed') return { url: selected.url }
        if (selected.kind === 'workspace') {
          const workspace = state.workspace.trim()
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(workspace)) return { error: 'invalidWorkspace' }
          return { url: `https://${workspace}.${selected.id}.maas.aliyuncs.com/compatible-mode/v1` }
        }
        const custom = state.customUrl.trim().replace(/\/+$/, '')
        if (!/^https?:\/\/\S+$/.test(custom)) return { error: 'invalidUrl' }
        return { url: custom }
      }

      const endpointURL = draftEndpoint()
      const nativeEndpoint = endpointURL.error === undefined ? isNativeCatalogHost(endpointURL.url) : false
      const addedIds = new Set(state.models.map(model => String(model.id ?? '').trim()))
      const filtered = filterCatalog(state.catalog, state.selectorQuery, addedIds)

      /** Turn a state write into a dirty-aware form update, invalidating a fetched catalog. */
      const update = patch => setState(current => {
        const invalidatesCatalog = ['mode', 'workspace', 'customUrl', 'apiKey'].some(key => key in patch)
        return {
          ...current,
          ...patch,
          notice: null,
          ...invalidatesCatalog && current.catalogLoaded ? { catalogStale: true } : {},
        }
      })

      const updateModel = (index, patch) => setState(current => ({
        ...current,
        notice: null,
        models: current.models.map((model, at) => at === index ? { ...model, ...patch } : model),
      }))

      const updateCapacity = (index, field, value) => setState(current => ({
        ...current,
        notice: null,
        errors: {},
        errorOrder: [],
        models: current.models.map((model, at) => at === index
          ? { ...model, [field]: value, [field === 'contextWindow' ? 'contextSource' : 'maxSource']: 'manual' }
          : model),
      }))

      const addEffort = index => updateModel(index, {
        reasoningEfforts: [...(state.models[index]?.reasoningEfforts ?? []), { id: '', name: '' }],
      })

      const updateEffort = (index, effortIndex, patch) => setState(current => ({
        ...current,
        notice: null,
        models: current.models.map((model, at) => {
          if (at !== index) return model
          const efforts = (model.reasoningEfforts ?? []).map((effort, position) => position === effortIndex ? { ...effort, ...patch } : effort)
          return { ...model, reasoningEfforts: efforts }
        }),
      }))

      const removeEffort = (index, effortIndex) => setState(current => ({
        ...current,
        notice: null,
        models: current.models.map((model, at) => {
          if (at !== index) return model
          const efforts = (model.reasoningEfforts ?? []).filter((_, position) => position !== effortIndex)
          const removed = (model.reasoningEfforts ?? [])[effortIndex]
          const defaultEffort = model.defaultEffort === removed?.id ? undefined : model.defaultEffort
          return { ...model, reasoningEfforts: efforts, ...defaultEffort === undefined ? { defaultEffort: undefined } : { defaultEffort } }
        }),
      }))

      const toggleInput = (index, kind) => setState(current => ({
        ...current,
        notice: null,
        models: current.models.map((model, at) => {
          if (at !== index) return model
          const enabled = model.input.includes(kind)
          const input = enabled ? model.input.filter(value => value !== kind) : [...model.input, kind]
          // At least one input type must stay selected.
          return { ...model, input: input.length > 0 ? input : model.input }
        }),
      }))

      /** Add one draft row, closing the selector and keeping focus for the next add. */
      const addDraft = draft => {
        setState(current => {
          const id = String(draft.id ?? '').trim()
          if (id.length === 0) return current
          if (current.models.some(model => String(model.id ?? '').trim() === id)) {
            return {
              ...current,
              notice: { kind: 'error', text: String(t('modelIdDuplicate')).replace('{id}', id) },
              selectorOpen: true,
            }
          }
          return {
            ...current,
            models: [...current.models, { ...clone(draft), origin: clone(draft) }],
            selectorOpen: false,
            selectorQuery: '',
            selectorHighlight: -1,
            notice: null,
          }
        })
        setTimeout(() => selectorInputRef.current?.focus(), 0)
      }

      const addCatalogModel = entry => {
        if (entry === undefined || entry.added === true) return
        addDraft(fromDiscovered(entry))
      }

      const addCustomModel = () => {
        const id = state.customModelId === undefined ? '' : state.customModelId
        const trimmed = String(id).trim()
        if (trimmed.length === 0) return
        const listed = state.catalog.find(model => model.id === trimmed)
        const draft = listed === undefined
          ? {
              ...toDraft({ id: trimmed }),
              custom: true,
              contextSource: 'default',
              maxSource: 'default',
            }
          : fromDiscovered(listed)
        delete state.customModelId
        setState(current => ({ ...current, customModelId: '' }))
        addDraft(draft)
      }

      /** Fetch or reuse the catalog; deduplicates in-flight calls by fingerprint. */
      const loadCatalog = (options = {}) => {
        const endpoint = draftEndpoint()
        if (endpoint.error !== undefined) {
          setState(current => ({ ...current, selectorOpen: true, catalogError: String(t(endpoint.error)) }))
          return
        }
        if (!isNativeCatalogHost(endpoint.url)) {
          setState(current => ({ ...current, selectorOpen: true, catalogError: null }))
          return
        }
        if (!hasKey) {
          setState(current => ({ ...current, selectorOpen: true, catalogError: String(t('selectorNeedKey')) }))
          return
        }
        if (llm === undefined || typeof llm.discoverModels !== 'function') {
          setState(current => ({
            ...current,
            selectorOpen: true,
            catalogError: String(t('discoveryFailed')) + 'model discovery is unavailable in this build',
          }))
          return
        }
        const fingerprint = catalogFingerprint(endpoint.url, typedKey.length > 0 ? typedKey : `stored:${state.keyRef}`)
        if (options.force !== true) {
          const cached = catalogCache.get(fingerprint)
          if (cached !== undefined) {
            applyCatalog(cached.catalog, fingerprint)
            return
          }
        }
        const pending = catalogInFlight.get(fingerprint)
        if (pending !== undefined) {
          pending.catch(() => {})
          return
        }
        const request = { provider: routeProvider, baseURL: endpoint.url }
        if (typedKey.length > 0) request.apiKey = typedKey
        setState(current => ({ ...current, catalogBusy: true, catalogError: null, selectorOpen: true }))
        const promise = Promise.resolve(llm.discoverModels(ROW_NS, request)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            throw new Error(message)
          }
          const catalog = Array.isArray(result.value) ? result.value : []
          catalogCache.set(fingerprint, { catalog, at: Date.now() })
          applyCatalog(catalog, fingerprint)
        }).catch(error => {
          setState(current => ({
            ...current,
            catalogBusy: false,
            catalogError: String(t('discoveryFailed')) + String(error && error.message ? error.message : error),
          }))
        }).finally(() => {
          catalogInFlight.delete(fingerprint)
        })
        catalogInFlight.set(fingerprint, promise)
      }

      /** Adopt one fetched catalog, flagging rows the endpoint no longer lists (UX-15). */
      const applyCatalog = (catalog, fingerprint) => {
        setState(current => {
          const models = current.models.map(model => {
            const listed = catalog.some(entry => entry.id === model.id)
            if (listed) return { ...model, missing: false }
            // A hand-typed id is not expected in the catalog; do not nag.
            if (model.custom === true) return { ...model, missing: false }
            return catalog.length > 0 ? { ...model, missing: true } : model
          })
          return {
            ...current,
            catalog,
            catalogBusy: false,
            catalogLoaded: true,
            catalogStale: false,
            catalogFingerprint: fingerprint,
            catalogError: null,
            selectorHighlight: catalog.length > 0 ? 0 : -1,
            models,
          }
        })
      }

      /** Focus and open the selector, fetching only when needed. */
      const openSelector = () => {
        setState(current => ({ ...current, selectorOpen: true }))
        if (!state.catalogLoaded) loadCatalog()
        else if (state.catalogStale) loadCatalog({ force: true })
      }

      // First-run help: a saved key with no stored models fills the picker once.
      React.useEffect(() => {
        if (state.loading || autoFetched.current) return
        if (state.models.length > 0 || !state.keyConfigured) return
        if (llm === undefined || typeof llm.discoverModels !== 'function') return
        if (!nativeEndpoint) return
        autoFetched.current = true
        loadCatalog()
      }, [state.loading, state.keyConfigured, state.models.length, nativeEndpoint])

      /** Remove one row, confirming first when the user edited it (UX-14). */
      const requestRemove = index => {
        const model = state.models[index]
        if (model === undefined) return
        if (isModelEdited(model, model.origin)) {
          setState(current => ({ ...current, pendingRemove: index }))
          return
        }
        performRemove(index)
      }

      const performRemove = index => {
        setState(current => {
          const model = current.models[index]
          if (model === undefined) return current
          return {
            ...current,
            models: current.models.filter((_, at) => at !== index),
            pendingRemove: null,
            undo: { model, index },
            notice: { kind: 'info', text: String(t('removedToast')).replace('{id}', model.name || model.id) },
          }
        })
        if (undoTimer.current !== null) clearTimeout(undoTimer.current)
        undoTimer.current = setTimeout(() => {
          undoTimer.current = null
          setState(current => ({ ...current, undo: null }))
        }, UNDO_WINDOW_MS)
      }

      const undoRemove = () => {
        setState(current => {
          if (current.undo === null) return current
          const models = [...current.models]
          models.splice(Math.min(current.undo.index, models.length), 0, current.undo.model)
          return { ...current, models, undo: null, notice: null }
        })
        if (undoTimer.current !== null) {
          clearTimeout(undoTimer.current)
          undoTimer.current = null
        }
      }

      /** Scroll to and focus the first invalid control. */
      const focusFirstError = (order, errors) => {
        const first = order[0]
        if (first === undefined) return
        const focus = () => {
          const node = focusRefs.current[first]
          if (node === undefined || node === null) return
          node.scrollIntoView?.({ block: 'center' })
          node.focus?.()
        }
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(focus)
        } else {
          setTimeout(focus, 0)
        }
      }

      /** Validate the whole form and return the settings ops when it is valid. */
      const buildSaveOps = () => {
        const errors = {}
        const order = []
        const endpoint = draftEndpoint()
        if (endpoint.error !== undefined) {
          const field = endpoint.error === 'invalidWorkspace' ? 'workspace' : 'customUrl'
          errors[field] = { key: endpoint.error }
          order.push(field)
        }
        const budget = validateThinkingBudget(state.budget)
        if (budget === undefined) {
          errors.budget = { key: 'budgetInvalid' }
          order.push('budget')
        }
        const validation = validateModels(state.models)
        if (validation.top !== undefined) {
          errors.top = validation.top
          order.push('top')
        }
        const warnings = validation.warnings
        for (const [index, fields] of Object.entries(validation.errors)) {
          for (const [field, error] of Object.entries(fields)) {
            const key = `models.${index}.${field}`
            errors[key] = error
            order.push(key)
          }
        }
        if (order.length > 0) {
          // Open the advanced area of every row whose reasoning levels failed,
          // otherwise the error would sit on a collapsed control.
          const advancedOpen = { ...state.advancedOpen }
          for (const [index, fields] of Object.entries(validation.errors)) {
            if (fields.reasoningEfforts !== undefined) advancedOpen[index] = true
          }
          setState(current => ({
            ...current,
            errors,
            errorOrder: order,
            warnings,
            advancedOpen,
            notice: { kind: 'error', text: String(t('fixErrors')) },
            settingsSaved: false,
            keyError: null,
          }))
          focusFirstError(order)
          return undefined
        }
        const ops = [{
          op: 'set',
          path: ['baseURL'],
          value: endpoint.url,
        }, {
          op: 'set',
          path: ['thinking', 'mode'],
          value: state.thinkingMode,
        }, {
          op: 'set',
          path: ['thinking', 'budget'],
          value: budget,
        }, {
          op: 'set',
          path: ['thinking', 'replay'],
          value: state.replay === true,
        }, {
          op: 'set',
          path: ['thinking', 'preserve'],
          value: state.preserve === true,
        }, {
          op: 'set',
          path: ['models'],
          value: validation.models,
        }]
        setState(current => ({ ...current, errors: {}, errorOrder: [], warnings }))
        return { ops, models: validation.models }
      }

      const save = () => {
        if (disabled) return
        const built = buildSaveOps()
        if (built === undefined) return
        selfWriteUntil.current = Date.now() + SELF_WRITE_GRACE_MS
        setState(current => ({
          ...current,
          busy: true,
          notice: null,
          settingsSaved: false,
          keyError: null,
          externalChange: false,
        }))
        Promise.resolve(settings.mutate(ROW_NS, built.ops, state.revision)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            const conflict = result !== undefined && result.error !== undefined && result.error.code === 'settings/conflict'
            setState(current => ({
              ...current,
              busy: false,
              externalChange: conflict,
              notice: {
                kind: 'error',
                text: conflict ? String(t('conflictReload')) : String(t('saveFailed')) + String(message),
              },
            }))
            return undefined
          }
          const revision = result.value !== null && typeof result.value === 'object' && typeof result.value.revision === 'number'
            ? result.value.revision
            : state.revision
          const savedModels = state.models.map(model => ({ ...model, origin: clone(model) }))
          const typed = state.apiKey.trim()
          if (typed.length === 0) {
            const signature = formSignature({ ...state, models: savedModels, apiKey: '', revision })
            setState(current => ({
              ...current,
              busy: false,
              revision,
              models: savedModels,
              settingsSaved: true,
              keyError: null,
              dirty: false,
              savedSignature: signature,
              legacyCapacityCount: 0,
              notice: { kind: 'success', text: String(t('savedAll')) },
            }))
            return undefined
          }
          return Promise.resolve(credentials.set(state.keyRef, typed)).then(stored => {
            if (stored === undefined || stored.ok !== true) {
              const message = stored !== undefined && stored.error !== undefined ? stored.error.message : ''
              setState(current => ({
                ...current,
                busy: false,
                revision,
                models: savedModels,
                settingsSaved: true,
                keyError: String(message),
                notice: {
                  kind: 'error',
                  text: formatParams(t('keySaveFailed'), { message: String(message) }),
                },
              }))
              return undefined
            }
            const signature = formSignature({ ...state, models: savedModels, apiKey: '', revision })
            setState(current => ({
              ...current,
              busy: false,
              revision,
              models: savedModels,
              apiKey: '',
              keyConfigured: true,
              keyError: null,
              settingsSaved: true,
              dirty: false,
              savedSignature: signature,
              legacyCapacityCount: 0,
              notice: { kind: 'success', text: String(t('savedAll')) },
            }))
            return undefined
          })
        }).catch(error => {
          setState(current => ({
            ...current,
            busy: false,
            notice: {
              kind: 'error',
              text: String(t('saveFailed')) + String(error && error.message ? error.message : error),
            },
          }))
        })
      }

      /** Retry only the key write after settings already succeeded (UX-10). */
      const retryKeySave = () => {
        const typed = state.apiKey.trim()
        if (typed.length === 0 || state.busy) return
        setState(current => ({ ...current, busy: true }))
        Promise.resolve(credentials.set(state.keyRef, typed)).then(stored => {
          if (stored === undefined || stored.ok !== true) {
            const message = stored !== undefined && stored.error !== undefined ? stored.error.message : ''
            setState(current => ({
              ...current,
              busy: false,
              keyError: String(message),
              notice: { kind: 'error', text: formatParams(t('keySaveFailed'), { message: String(message) }) },
            }))
            return
          }
          setState(current => {
            const signature = formSignature({ ...current, apiKey: '' })
            return {
              ...current,
              busy: false,
              apiKey: '',
              keyConfigured: true,
              keyError: null,
              dirty: false,
              savedSignature: signature,
              notice: { kind: 'success', text: String(t('savedAll')) },
            }
          })
        })
      }

      /** Remove the stored credential literal; the profile keeps its reference. */
      const clearKey = () => {
        if (disabled || typeof credentials.unset !== 'function') return
        setState(current => ({ ...current, busy: true, notice: null }))
        Promise.resolve(credentials.unset(state.keyRef)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            setState(current => ({
              ...current,
              busy: false,
              notice: { kind: 'error', text: String(t('keyClearFailed')) + String(message) },
            }))
            return
          }
          setState(current => ({
            ...current,
            busy: false,
            keyConfigured: false,
            keyError: null,
            notice: { kind: 'success', text: String(t('keyCleared')) },
          }))
        }).catch(error => {
          setState(current => ({
            ...current,
            busy: false,
            notice: {
              kind: 'error',
              text: String(t('keyClearFailed')) + String(error && error.message ? error.message : error),
            },
          }))
        })
      }

      /** Re-read the host, discarding local edits. */
      const reload = () => {
        setState(current => ({
          ...current,
          loading: true,
          apiKey: '',
          customModelId: '',
          selectorOpen: false,
          selectorQuery: '',
          selectorHighlight: -1,
          pendingRemove: null,
          externalChange: false,
          restorePrompt: false,
        }))
        readHostRef.current?.(false)
      }

      /** Restore the module-level draft kept from an earlier mount. */
      const restoreDraft = () => {
        const cache = cardDraftCache
        cardDraftCache = null
        if (cache === null) return
        setState(current => ({
          ...current,
          mode: cache.mode,
          workspace: cache.workspace,
          customUrl: cache.customUrl,
          thinkingMode: cache.thinkingMode,
          budget: cache.budget,
          replay: cache.replay,
          preserve: cache.preserve,
          models: clone(cache.models),
          restorePrompt: false,
          notice: { kind: 'info', text: String(t('dirty')) },
        }))
      }

      const discardDraft = () => {
        cardDraftCache = null
        setState(current => ({ ...current, restorePrompt: false }))
      }

      /** Native catalog probe for "Test connection"; writes no model list (UX-9). */
      const testConnection = () => {
        if (disabled || state.testing) return
        const endpoint = draftEndpoint()
        if (endpoint.error !== undefined) {
          setState(current => ({ ...current, notice: { kind: 'error', text: String(t(endpoint.error)) } }))
          return
        }
        if (!isNativeCatalogHost(endpoint.url)) {
          setState(current => ({ ...current, notice: { kind: 'info', text: String(t('testUnavailable')) } }))
          return
        }
        if (!hasKey) {
          setState(current => ({ ...current, notice: { kind: 'error', text: String(t('selectorNeedKey')) } }))
          return
        }
        if (llm === undefined || typeof llm.discoverModels !== 'function') {
          setState(current => ({ ...current, notice: { kind: 'error', text: String(t('discoveryFailed')) } }))
          return
        }
        const started = Date.now()
        setState(current => ({ ...current, testing: true, notice: null }))
        const request = { provider: routeProvider, baseURL: endpoint.url }
        if (typedKey.length > 0) request.apiKey = typedKey
        Promise.resolve(llm.discoverModels(ROW_NS, request)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            throw new Error(message)
          }
          const models = Array.isArray(result.value) ? result.value : []
          setState(current => ({
            ...current,
            testing: false,
            notice: {
              kind: 'success',
              text: formatParams(t('testOk'), { count: models.length, ms: Date.now() - started }),
            },
          }))
        }).catch(error => {
          setState(current => ({
            ...current,
            testing: false,
            notice: {
              kind: 'error',
              text: String(t('testFailed')) + String(error && error.message ? error.message : error),
            },
          }))
        })
      }

      const invalid = key => state.errors[key] !== undefined
      const controlStyle = key => invalid(key) ? { ...styles.control, ...styles.invalidControl } : styles.control
      const describedBy = key => invalid(key) ? `${key.replace(/[^A-Za-z0-9_-]/g, '-')}-error` : undefined
      const renderError = key => invalid(key)
        ? h('span', {
            id: `${key.replace(/[^A-Za-z0-9_-]/g, '-')}-error`,
            style: styles.errorText,
          }, errorText(state.errors[key]))
        : null

      const renderBanner = (kind, text, actions) => {
        const color = kind === 'error'
          ? 'var(--dsw-alias-state-error-primary)'
          : kind === 'success'
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-label-secondary)'
        const list = Array.isArray(actions) ? actions : actions === undefined ? [] : [actions]
        return h('div', {
          style: {
            ...styles.banner,
            ...kind === 'error' ? styles.bannerError : kind === 'warning' ? styles.bannerWarn : kind === 'success' ? styles.bannerOk : {},
          },
          role: kind === 'error' ? 'alert' : 'status',
        },
          h('span', { style: { color } }, text),
          list.length === 0
            ? null
            : h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                list.map((candidate, index) => h('button', {
                  key: index,
                  type: 'button',
                  style: styles.smallButton,
                  onClick: candidate.onClick,
                }, candidate.label))),
        )
      }

      const renderModelCard = (model, index) => {
        const baseKey = `models.${index}`
        const advancedOpen = state.advancedOpen[index] === true
        const efforts = Array.isArray(model.reasoningEfforts) ? model.reasoningEfforts : []
        const effortChoices = efforts.length > 0 ? efforts : DEFAULT_EFFORTS
        const cap = Number.isFinite(model.maxReasoningTokens) && model.maxReasoningTokens > 0 ? model.maxReasoningTokens : undefined
        const clamped = cap === undefined ? undefined : effortChoices
          .map(effort => ({ effort, budget: effortBudget(effort.id) }))
          .find(entry => entry.budget !== undefined && entry.budget > cap)
        const numericContext = Number(model.contextWindow)
        const extremeContext = Number.isFinite(numericContext) && numericContext > 0
          && (numericContext < 1024 || numericContext > 2000000)
        return h('div', { key: `${model.id}-${index}`, style: styles.modelCard },
          h('div', { style: styles.modelHead },
            h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: styles.modelTitle }, String(model.name ?? '').trim() || String(model.id ?? '').trim() || t('newModel')),
              model.thinkingOffUnsupported === true
                ? h('span', { style: { ...styles.badge, color: 'var(--dsw-alias-state-warn-primary)' } }, t('thinkingOffUnsupportedBadge'))
                : null,
            ),
            h('button', {
              type: 'button',
              style: disabled ? { ...styles.removeButton, ...styles.buttonDisabled } : styles.removeButton,
              disabled,
              onClick: () => requestRemove(index),
            }, t('remove')),
          ),
          model.missing === true
            ? renderBanner('warning', String(t('missingModel')), [{
                label: t('keepModel'),
                onClick: () => updateModel(index, { missing: false, missingDismissed: true }),
              }, {
                label: t('removeModel'),
                onClick: () => requestRemove(index),
              }])
            : null,
          state.pendingRemove === index
            ? h('div', { style: { ...styles.banner, ...styles.bannerWarn } },
                h('span', null, t('confirmRemove')),
                h('div', { style: { display: 'flex', gap: '6px' } },
                  h('button', {
                    type: 'button',
                    style: styles.smallButton,
                    onClick: () => performRemove(index),
                  }, t('confirm')),
                  h('button', {
                    type: 'button',
                    style: styles.smallButton,
                    onClick: () => setState(current => ({ ...current, pendingRemove: null })),
                  }, t('cancel')),
                ),
              )
            : null,
          h('div', { style: styles.modelGrid },
            h('label', { style: styles.field },
              h('span', { style: styles.label }, t('modelId')),
              h('input', {
                ref: fieldRef(`${baseKey}.id`),
                style: invalid(`${baseKey}.id`) ? { ...styles.control, ...styles.invalidControl } : styles.control,
                type: 'text',
                autoComplete: 'off',
                spellCheck: false,
                value: model.id,
                disabled,
                'aria-invalid': invalid(`${baseKey}.id`) ? 'true' : undefined,
                'aria-describedby': describedBy(`${baseKey}.id`),
                onChange: event => updateModel(index, { id: event.target.value, custom: event.target.value.trim() !== model.origin?.id }),
              }),
              renderError(`${baseKey}.id`),
            ),
            h('label', { style: styles.field },
              h('span', { style: styles.label }, t('modelName')),
              h('input', {
                style: styles.control,
                type: 'text',
                autoComplete: 'off',
                spellCheck: false,
                placeholder: model.id,
                value: model.name,
                disabled,
                onChange: event => updateModel(index, { name: event.target.value }),
              }),
            ),
            h('label', { style: styles.field },
              h('span', { style: styles.label }, t('contextWindow')),
              h('input', {
                ref: fieldRef(`${baseKey}.contextWindow`),
                style: invalid(`${baseKey}.contextWindow`) ? { ...styles.control, ...styles.invalidControl } : styles.control,
                type: 'number',
                min: '1',
                step: '1',
                value: model.contextWindow,
                disabled,
                'aria-invalid': invalid(`${baseKey}.contextWindow`) ? 'true' : undefined,
                'aria-describedby': describedBy(`${baseKey}.contextWindow`),
                onChange: event => updateCapacity(index, 'contextWindow', event.target.value),
              }),
              h('span', { style: styles.hint }, formatParams(t('capacitySource'), { source: t(`source${model.contextSource === 'declared' ? 'Declared' : model.contextSource === 'default' ? 'Default' : 'Manual'}`) })),
              renderError(`${baseKey}.contextWindow`),
            ),
            h('label', { style: styles.field },
              h('span', { style: styles.label }, t('maxTokens')),
              h('input', {
                ref: fieldRef(`${baseKey}.maxTokens`),
                style: invalid(`${baseKey}.maxTokens`) ? { ...styles.control, ...styles.invalidControl } : styles.control,
                type: 'number',
                min: '1',
                step: '1',
                value: model.maxTokens,
                disabled,
                'aria-invalid': invalid(`${baseKey}.maxTokens`) ? 'true' : undefined,
                'aria-describedby': describedBy(`${baseKey}.maxTokens`),
                onChange: event => updateCapacity(index, 'maxTokens', event.target.value),
              }),
              h('span', { style: styles.hint }, formatParams(t('capacitySource'), { source: t(`source${model.maxSource === 'declared' ? 'Declared' : model.maxSource === 'default' ? 'Default' : 'Manual'}`) })),
              renderError(`${baseKey}.maxTokens`),
            ),
          ),
          model.custom === true && (model.contextSource === 'default' || model.maxSource === 'default')
            ? h('p', { style: styles.hint }, t('addCustomEstimate'))
            : null,
          extremeContext
            ? h('p', { style: styles.warnText }, formatParams(t('capacityExtreme'), { value: numericContext }))
            : null,
          h('div', { style: styles.checkRow },
            h('span', { style: styles.label }, t('inputTypes')),
            [['text', 'inputText'], ['image', 'inputImage']].map(([kind, labelKey]) =>
              h('label', { key: kind, style: styles.check },
                h('input', {
                  type: 'checkbox',
                  style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                  checked: model.input.includes(kind),
                  disabled,
                  onChange: () => toggleInput(index, kind),
                }),
                t(labelKey)
              )),
            h('label', { style: styles.check },
              h('input', {
                type: 'checkbox',
                style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                checked: model.thinking,
                disabled: disabled || state.thinkingMode !== 'auto',
                onChange: event => updateModel(index, { thinking: event.target.checked }),
              }),
              t('thinkingPerModel')
            ),
          ),
          h('p', { style: styles.hint }, t('imageHint')),
          model.input.includes('image') === false ? h('p', { style: styles.hint }, t('imageDefaultHint')) : null,
          state.thinkingMode !== 'auto' ? h('p', { style: styles.hint }, t('thinkingLocked')) : null,
          h('button', {
            type: 'button',
            style: styles.smallButton,
            onClick: () => setState(current => ({
              ...current,
              advancedOpen: { ...current.advancedOpen, [index]: !advancedOpen },
            })),
          }, advancedOpen ? t('hideAdvanced') : t('advanced')),
          advancedOpen
            ? h('div', { style: styles.advanced },
                h('div', { style: styles.label }, t('reasoningEfforts')),
                h('p', { style: styles.hint }, t('reasoningEffortsEmpty')),
                efforts.map((effort, effortIndex) => h('div', { key: effortIndex, style: styles.effortRow },
                  h('input', {
                    style: styles.control,
                    type: 'text',
                    autoComplete: 'off',
                    spellCheck: false,
                    placeholder: t('effortId'),
                    value: effort.id,
                    disabled,
                    onChange: event => updateEffort(index, effortIndex, { id: event.target.value }),
                  }),
                  h('input', {
                    style: styles.control,
                    type: 'text',
                    autoComplete: 'off',
                    spellCheck: false,
                    placeholder: t('effortName'),
                    value: effort.name,
                    disabled,
                    onChange: event => updateEffort(index, effortIndex, { name: event.target.value }),
                  }),
                  h('button', {
                    type: 'button',
                    style: styles.smallButton,
                    disabled,
                    onClick: () => removeEffort(index, effortIndex),
                  }, '×'),
                )),
                h('div', { style: { display: 'flex', gap: '6px', marginTop: '6px', flexWrap: 'wrap' } },
                  h('button', {
                    type: 'button',
                    style: styles.smallButton,
                    disabled,
                    onClick: () => addEffort(index),
                  }, t('addEffort')),
                  h('label', { style: { ...styles.check, flex: '1 1 180px' } },
                    h('span', { style: styles.label }, t('defaultEffort')),
                    h('select', {
                      ref: fieldRef(`${baseKey}.reasoningEfforts`),
                      style: { ...styles.control, flex: '1 1 auto', minWidth: '110px' },
                      value: model.defaultEffort ?? '',
                      disabled,
                      onChange: event => updateModel(index, { defaultEffort: event.target.value.length > 0 ? event.target.value : undefined }),
                    },
                      h('option', { value: '' }, t('defaultEffortNone')),
                      effortChoices.map(choice => h('option', { key: choice.id, value: choice.id }, choice.name ?? choice.id)),
                    ),
                  ),
                ),
                renderError(`${baseKey}.reasoningEfforts`),
                cap === undefined ? null : h('p', { style: styles.hint }, formatParams(t('reasoningCap'), { value: cap })),
                clamped === undefined || clamped === null
                  ? null
                  : h('p', { style: styles.warnText }, formatParams(t('reasoningClampHint'), { cap, effort: clamped.effort.id })),
                h('details', { style: styles.hint },
                  h('summary', null, t('effortBudgetsTitle')),
                  h('p', { style: styles.hint }, t('effortBudgetsHint')),
                  h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } },
                    DEFAULT_EFFORTS.map(level => h('span', { key: level.id }, `${level.id} → ${effortBudget(level.id)}`)),
                  ),
                ),
                h('label', { style: styles.check },
                  h('input', {
                    type: 'checkbox',
                    style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                    checked: model.thinkingOffUnsupported === true,
                    disabled,
                    onChange: event => updateModel(index, { thinkingOffUnsupported: event.target.checked }),
                  }),
                  t('thinkingOffUnsupported'),
                ),
                h('p', { style: styles.hint }, t('thinkingOffUnsupportedHint')),
              )
            : null,
        )
      }

      const statusColor = state.notice === null
        ? undefined
        : state.notice.kind === 'success'
          ? 'var(--dsw-alias-state-success-primary)'
          : state.notice.kind === 'error'
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-label-secondary)'
      const hint = formatParams(t('keyHint'), { ref: state.keyRef })
      const count = formatParams(t('modelCount'), { count: state.models.length })

      return h('div', { style: styles.card },
        h('div', { style: styles.head },
          h('span', { style: styles.title }, t('title')),
          state.dirty ? h('span', { style: styles.badge }, t('dirty')) : null,
        ),
        h('p', { style: styles.desc }, t('desc')),

        state.loading ? h('p', { style: styles.hint }, t('loading')) : null,
        state.legacyCapacityCount > 0
          ? renderBanner('warning', formatParams(t('invalidLegacy'), { count: state.legacyCapacityCount }))
          : null,
        state.restorePrompt
          ? renderBanner('warning', String(t('restorePrompt')), [{
              label: t('restore'),
              onClick: restoreDraft,
            }, {
              label: t('discard'),
              onClick: discardDraft,
            }])
          : null,
        state.externalChange
          ? renderBanner('warning', String(t('externalUpdate')), {
              label: t('reloadDiscard'),
              onClick: reload,
            })
          : null,

        h('div', { style: styles.row },
          h('div', { style: { ...styles.field, flex: '1 1 170px' } },
            h('label', { style: styles.label, htmlFor: modeFieldId }, t('mode')),
            h('select', {
              id: modeFieldId,
              ref: fieldRef('mode'),
              style: styles.control,
              value: state.mode,
              disabled,
              onChange: event => update({ mode: event.target.value }),
            }, MODES.map(candidate => h('option', { key: candidate.id, value: candidate.id }, t(candidate.labelKey))))
          ),
          mode.kind === 'workspace'
            ? h('div', { style: { ...styles.field, flex: '2 1 230px' } },
                h('label', { style: styles.label, htmlFor: workspaceFieldId }, t('workspace')),
                h('input', {
                  id: workspaceFieldId,
                  ref: fieldRef('workspace'),
                  style: controlStyle('workspace'),
                  type: 'text',
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: t('workspacePlaceholder'),
                  value: state.workspace,
                  disabled,
                  'aria-invalid': invalid('workspace') ? 'true' : undefined,
                  'aria-describedby': describedBy('workspace'),
                  onChange: event => update({ workspace: event.target.value }),
                }),
                renderError('workspace'),
              )
            : null,
          mode.kind === 'custom'
            ? h('div', { style: { ...styles.field, flex: '2 1 260px' } },
                h('label', { style: styles.label, htmlFor: customFieldId }, t('customUrl')),
                h('input', {
                  id: customFieldId,
                  ref: fieldRef('customUrl'),
                  style: controlStyle('customUrl'),
                  type: 'url',
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: t('customPlaceholder'),
                  value: state.customUrl,
                  disabled,
                  'aria-invalid': invalid('customUrl') ? 'true' : undefined,
                  'aria-describedby': describedBy('customUrl'),
                  onChange: event => update({ customUrl: event.target.value }),
                }),
                renderError('customUrl'),
              )
            : null,
          h('div', { style: { ...styles.field, flex: '1 1 150px' } },
            h('label', { style: styles.label, htmlFor: thinkingFieldId }, t('thinking')),
            h('select', {
              id: thinkingFieldId,
              ref: fieldRef('thinkingMode'),
              style: styles.control,
              value: state.thinkingMode,
              disabled,
              onChange: event => update({ thinkingMode: event.target.value }),
            }, THINKING_MODES.map(candidate => h('option', { key: candidate, value: candidate }, t(candidate === 'auto' ? 'thinkingAuto' : candidate === 'on' ? 'thinkingOn' : 'thinkingOff'))))
          ),
          h('div', { style: { ...styles.field, flex: '2 1 220px' } },
            h('label', { style: styles.label, htmlFor: keyFieldId }, t('apiKey')),
            h('input', {
              id: keyFieldId,
              ref: fieldRef('apiKey'),
              style: styles.control,
              type: 'password',
              autoComplete: 'new-password',
              spellCheck: false,
              placeholder: t('apiKeyPlaceholder'),
              value: state.apiKey,
              disabled,
              onChange: event => update({ apiKey: event.target.value }),
            }),
            h('span', { style: styles.keyState }, state.keyConfigured ? t('keyConfigured') : t('keyMissing')),
            state.keyConfigured
              ? h('button', {
                  type: 'button',
                  style: disabled ? { ...styles.smallButton, ...styles.buttonDisabled } : styles.smallButton,
                  disabled,
                  onClick: clearKey,
                }, state.busy ? t('clearingKey') : t('clearKey'))
              : null,
          )
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionHead },
            h('div', null,
              h('span', { style: styles.sectionTitle }, t('models')),
              h('span', { style: styles.sectionCount }, count)
            ),
            h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                style: disabled || state.testing ? { ...styles.secondaryButton, ...styles.buttonDisabled } : styles.secondaryButton,
                disabled: disabled || state.testing,
                title: t('testHint'),
                onClick: testConnection,
              }, state.testing ? t('testing') : t('testConnection')),
              h('button', {
                type: 'button',
                style: disabled || state.catalogBusy ? { ...styles.secondaryButton, ...styles.buttonDisabled } : styles.secondaryButton,
                disabled: disabled || state.catalogBusy,
                onClick: () => loadCatalog({ force: true }),
              }, state.catalogBusy ? t('discovering') : t('refreshModels')),
            ),
          ),
          h('p', { style: styles.sectionDesc }, t('modelsDesc')),

          h('div', { style: styles.addRow },
            h('div', { style: styles.relative },
              h('label', { style: styles.label, htmlFor: selectorFieldId }, t('addCatalogModel')),
              h('input', {
                id: selectorFieldId,
                ref: node => {
                  selectorInputRef.current = node
                  fieldRef('selector')(node)
                },
                style: styles.control,
                type: 'text',
                role: 'combobox',
                autoComplete: 'off',
                spellCheck: false,
                placeholder: t('selectorPlaceholder'),
                value: state.selectorQuery,
                disabled,
                'aria-expanded': state.selectorOpen ? 'true' : 'false',
                'aria-controls': selectorListId,
                'aria-autocomplete': 'list',
                'aria-activedescendant': state.selectorOpen && state.selectorHighlight >= 0 && filtered[state.selectorHighlight] !== undefined
                  ? `${selectorListId}-option-${state.selectorHighlight}`
                  : undefined,
                onFocus: openSelector,
                onChange: event => {
                  update({ selectorQuery: event.target.value, selectorOpen: true })
                  setState(current => ({ ...current, selectorHighlight: 0 }))
                },
                onBlur: () => setTimeout(() => {
                  // Let an option's mousedown run before closing.
                  setState(current => ({ ...current, selectorOpen: false }))
                }, 120),
                onKeyDown: event => {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    if (!state.selectorOpen) {
                      openSelector()
                      return
                    }
                    setState(current => ({
                      ...current,
                      selectorHighlight: moveHighlight(current.selectorHighlight, event.key === 'ArrowDown' ? 1 : -1, filtered.length),
                    }))
                    return
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    const entry = filtered[state.selectorHighlight]
                    // Enter only adds a listed row; a hand-typed id uses the Add button.
                    if (entry !== undefined && entry.added !== true) addCatalogModel(entry)
                    return
                  }
                  if (event.key === 'Escape' || event.key === 'Tab') {
                    setState(current => ({ ...current, selectorOpen: false }))
                  }
                },
              }),
              state.selectorOpen
                ? h('div', { style: styles.dropdown, id: selectorListId, role: 'listbox' },
                    !nativeEndpoint
                      ? h('p', { style: styles.dropdownNote }, endpointURL.error !== undefined
                          ? t(endpointURL.error)
                          : t('selectorCustomGateway'))
                      : !hasKey
                        ? h('p', { style: styles.dropdownNote }, t('selectorNeedKey'))
                        : state.catalogBusy
                          ? h('p', { style: styles.dropdownNote }, t('selectorLoading'))
                          : state.catalogError !== null
                            ? h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', padding: '6px' } },
                                h('span', { style: { ...styles.dropdownNote, color: 'var(--dsw-alias-state-error-primary)' } }, state.catalogError),
                                h('button', {
                                  type: 'button',
                                  style: styles.smallButton,
                                  onMouseDown: event => event.preventDefault(),
                                  onClick: () => loadCatalog({ force: true }),
                                }, t('selectorRetry')),
                              )
                            : state.catalogLoaded && filtered.length === 0
                              ? h('p', { style: styles.dropdownNote }, state.selectorQuery.trim().length > 0
                                  ? formatParams(t('selectorNoMatch'), { query: state.selectorQuery.trim() })
                                  : t('selectorEmpty'))
                              : h('div', null,
                                  h('div', null, filtered.map((entry, index) => h('div', {
                                    key: entry.id,
                                    id: `${selectorListId}-option-${index}`,
                                    role: 'option',
                                    'aria-selected': state.selectorHighlight === index ? 'true' : 'false',
                                    'aria-disabled': entry.added ? 'true' : undefined,
                                    style: {
                                      ...styles.dropdownRow,
                                      ...state.selectorHighlight === index ? styles.dropdownActive : {},
                                      ...entry.added ? styles.dropdownAdded : {},
                                    },
                                    onMouseEnter: () => setState(current => ({ ...current, selectorHighlight: index })),
                                    onMouseDown: event => {
                                      event.preventDefault()
                                      addCatalogModel(entry)
                                    },
                                  },
                                    h('span', null, ...highlightParts(`${entry.name ?? entry.id} · ${entry.id}`, state.selectorQuery).map((part, at) => part.match
                                      ? h('mark', { key: at, style: styles.mark }, part.text)
                                      : h('span', { key: at }, part.text))),
                                    h('span', { style: styles.dropdownMeta }, entry.added ? t('selectorAdded') : ''),
                                  ))),
                                  h('div', { style: { ...styles.dropdownNote, display: 'flex', justifyContent: 'space-between', gap: '8px' } },
                                    h('span', null, formatParams(t('selectorCount'), { count: filtered.length })),
                                    h('span', null, state.catalogStale ? t('selectorStale') : ''),
                                  ),
                                )
                  )
                : null,
            ),
            h('div', { style: { ...styles.field, flex: '1 1 260px' } },
              h('label', { style: styles.label, htmlFor: customModelFieldId }, t('customModel')),
              h('div', { style: styles.inline },
                h('input', {
                  id: customModelFieldId,
                  style: { ...styles.control, flex: '1 1 auto', minWidth: '0' },
                  type: 'text',
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: t('customModelPlaceholder'),
                  value: state.customModelId ?? '',
                  disabled,
                  onChange: event => update({ customModelId: event.target.value }),
                  // Enter is deliberately not a shortcut here: a hand-typed id
                  // must pass through the explicit Add button (UX-1).
                }),
                h('button', {
                  type: 'button',
                  style: disabled || String(state.customModelId ?? '').trim() === '' ? { ...styles.secondaryButton, ...styles.buttonDisabled } : styles.secondaryButton,
                  disabled: disabled || String(state.customModelId ?? '').trim() === '',
                  onClick: addCustomModel,
                }, t('addCustom'))
              )
            )
          ),

          state.models.length === 0
            ? h('p', { style: styles.empty }, t('modelsEmpty'))
            : h('div', { style: styles.modelList }, state.models.map((model, index) => renderModelCard(model, index))),

          h('details', { open: true, style: { ...styles.advanced, marginTop: '12px' } },
            h('summary', { style: styles.sectionTitle }, t('thinkingAdvanced')),
            h('p', { style: styles.hint }, t('thinkingAdvancedHint')),
            h('div', { style: styles.advancedGrid },
              h('label', { style: styles.field },
                h('span', { style: styles.label }, t('thinkingBudget')),
                h('input', {
                  id: budgetFieldId,
                  ref: fieldRef('budget'),
                  style: controlStyle('budget'),
                  type: 'number',
                  min: '1',
                  step: '1',
                  value: state.budget,
                  disabled,
                  'aria-invalid': invalid('budget') ? 'true' : undefined,
                  'aria-describedby': describedBy('budget'),
                  onChange: event => update({ budget: event.target.value }),
                }),
                renderError('budget'),
              ),
              h('label', { style: styles.check },
                h('input', {
                  type: 'checkbox',
                  style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                  checked: state.replay,
                  disabled,
                  onChange: event => update({ replay: event.target.checked }),
                }),
                t('thinkingReplay')
              ),
              h('label', { style: styles.check },
                h('input', {
                  type: 'checkbox',
                  style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                  checked: state.preserve,
                  disabled,
                  onChange: event => update({ preserve: event.target.checked }),
                }),
                t('thinkingPreserve')
              ),
            ),
          ),
        ),

        state.notice === null
          ? null
          : h('p', { style: { ...styles.status, color: statusColor }, role: state.notice.kind === 'error' ? 'alert' : 'status' },
              state.notice.text,
              state.keyError !== null
                ? h('button', {
                    type: 'button',
                    style: { ...styles.smallButton, marginLeft: '8px' },
                    disabled: state.busy,
                    onClick: retryKeySave,
                  }, t('retryKey'))
                : null,
            ),
        state.warnings.length > 0
          ? h('ul', { style: { margin: '4px 0 0', paddingLeft: '18px' } },
              state.warnings.map((warning, index) => h('li', {
                key: index,
                style: styles.warnText,
              }, `${state.models[warning.index]?.id ?? warning.index}: ${errorText(warning)}`)))
          : null,

        h('div', { style: styles.actions },
          h('button', {
            type: 'button',
            style: disabled || !state.dirty ? { ...styles.button, ...styles.buttonDisabled } : styles.button,
            disabled: disabled || !state.dirty,
            onClick: save,
          }, state.busy ? t('saving') : t('save'))
        ),
        h('p', { style: styles.hint }, hint),

        state.undo === null
          ? null
          : h('div', { style: styles.toastWrap },
              h('div', { style: styles.toast },
                h('span', null, formatParams(t('removedToast'), { id: state.undo.model.name || state.undo.model.id })),
                h('button', {
                  type: 'button',
                  style: styles.smallButton,
                  onClick: undoRemove,
                }, t('undo')),
              ),
            ),
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.credentials', 'remote.llm', 'remote.settings'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'en', DICTS.en), 'dsh-bailian-api: English copy')
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICTS.zh), 'dsh-bailian-api: Chinese copy')
        ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
          name: 'settings.models.provider-card',
          key: ROW_NS,
          locale: NS,
          inject: () => ({
            settings: ctx.remote.settings,
            credentials: ctx.remote.credentials,
            llm: ctx.remote.llm,
            subscribe: (event, listener) => {
              if (ctx.remote === undefined || typeof ctx.remote.$on !== 'function') return () => {}
              return ctx.remote.$on(event, listener)
            },
          }),
        }, BailianEngineCard))
      },
    }
  },
})
