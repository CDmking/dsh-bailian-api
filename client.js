/**
 * Client half of @cdmking/dsh-bailian-api.
 *
 * The Models page gives an unknown adapter family no generated form, so this
 * card is the whole configuration surface for the native engine: endpoint
 * (public region, business workspace, or custom), thinking mode, the model
 * list, and the API key. The model list is read from the endpoint at runtime;
 * the card stores only the rows the user picks. Settings writes go through the Host settings
 * service into the profile patch; the key is stored through the credentials
 * service under the reference the profile names (`BAILIAN_API_KEY` by default).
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

    const DICTS = {
      en: {
        title: 'Aliyun Bailian engine',
        desc: 'This provider is served by the plugin\'s own chat-completions engine. Choose the endpoint, the thinking mode, the models to offer, and the API key; nothing here is shared with other providers.',
        mode: 'Endpoint',
        workspace: 'Workspace ID',
        workspacePlaceholder: 'llm-xxxxxxxxxxxx',
        customUrl: 'Base URL',
        customPlaceholder: 'https://gateway.example/v1',
        thinking: 'Thinking',
        thinkingAuto: 'Follow each model',
        thinkingOn: 'Always on',
        thinkingOff: 'Off',
        apiKey: 'API key',
        apiKeyPlaceholder: 'Paste a new key to replace the stored one',
        keyConfigured: 'A key is saved',
        keyMissing: 'No key saved',
        models: 'Models',
        modelsDesc: 'The list is fetched from the endpoint. Pick a model to add it, or type any model ID for a model outside the list. The input boxes below stay editable, so every model can be renamed or tuned.',
        addCatalogModel: 'Add a listed model',
        chooseCatalogModel: 'Choose a model…',
        allCatalogAdded: 'Every listed model is added',
        catalogEmpty: 'No chat models were returned. Check the key and endpoint, or enter a model ID by hand.',
        customModel: 'Custom model ID',
        customModelPlaceholder: 'e.g. qwen3.5-plus',
        addCustom: 'Add',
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
        modelCount: '{count} listed',
        save: 'Save',
        saving: 'Saving…',
        loading: 'Reading the current settings…',
        saved: 'Saved. The engine uses these settings from the next request.',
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
        models: '模型',
        modelsDesc: '模型列表由接口实时返回。从列表中选择即可加入，也可以直接输入列表外的模型 ID。下方输入框始终可编辑，可继续改名或调整参数。',
        addCatalogModel: '添加接口返回的模型',
        chooseCatalogModel: '选择一个模型…',
        allCatalogAdded: '列表中的模型已全部加入',
        catalogEmpty: '接口没有返回可用的聊天模型。请检查 Key 和接口地址，或手动输入模型 ID。',
        customModel: '自定义模型 ID',
        customModelPlaceholder: '例如 qwen3.5-plus',
        addCustom: '添加',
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
        modelCount: '共 {count} 个',
        save: '保存',
        saving: '保存中…',
        loading: '正在读取当前设置…',
        saved: '已保存，下一次请求起生效。',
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

    /** One stored model entry as an editable card row; capacity text stays a string so it can be cleared. */
    function toDraft(entry) {
      const id = typeof entry?.id === 'string' ? entry.id : ''
      const input = Array.isArray(entry?.input)
        ? entry.input.filter(value => typeof value === 'string' && value.length > 0)
        : []
      return {
        id,
        name: typeof entry?.name === 'string' ? entry.name : '',
        contextWindow: String(Number.isFinite(entry?.contextWindow) && entry.contextWindow > 0 ? entry.contextWindow : DEFAULT_CONTEXT_WINDOW),
        maxTokens: String(Number.isFinite(entry?.maxTokens) && entry.maxTokens > 0 ? entry.maxTokens : DEFAULT_MAX_TOKENS),
        input: input.length > 0 ? input : ['text'],
        thinking: entry?.thinking === true,
        ...(Array.isArray(entry?.reasoningEfforts) && entry.reasoningEfforts.length > 0 ? { reasoningEfforts: entry.reasoningEfforts } : {}),
        ...(typeof entry?.defaultEffort === 'string' && entry.defaultEffort.length > 0 ? { defaultEffort: entry.defaultEffort } : {}),
      }
    }

    /** One discovered candidate as an editable row; undisclosed capacities take the schema defaults. */
    function fromDiscovered(candidate) {
      return toDraft({
        id: candidate?.id,
        name: candidate?.name,
        contextWindow: candidate?.contextWindow,
        maxTokens: candidate?.maxTokens,
        input: Array.isArray(candidate?.inputModalities) ? candidate.inputModalities : ['text'],
        thinking: false,
      })
    }

    const styles = {
      card: {
        marginTop: '14px',
        padding: '12px 14px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '10px',
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      head: { display: 'flex', alignItems: 'baseline', gap: '8px' },
      title: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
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
      /** The save button lives on its own right-aligned row so field height never shifts it. */
      actions: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '12px' },
      section: { marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--dsw-alias-border-l1)' },
      sectionHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
      sectionTitle: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      sectionCount: { marginLeft: '6px', fontSize: '11px', fontWeight: 400, color: 'var(--dsw-alias-label-secondary)' },
      sectionDesc: { margin: '4px 0 10px', fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
      addRow: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' },
      inline: { display: 'flex', gap: '6px', alignItems: 'center' },
      modelList: { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '10px' },
      modelCard: {
        padding: '10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-base)',
      },
      modelHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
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
      empty: { margin: '10px 0 0', fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-state-warn-primary)' },
      status: { margin: '8px 0 0', fontSize: '12px', lineHeight: 1.4 },
      hint: { margin: '8px 0 0', fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)' },
      keyState: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' },
    }

    function BailianEngineCard(props) {
      const settings = props.settings
      const credentials = props.credentials
      const llm = props.llm
      const t = props.t
      /**
       * Route id this card's discovery request names. The slot is already keyed by
       * the adapter's settings namespace, so a renamed `provider` must not hide the
       * card; fall back to the shipped route only when the owner passes none.
       */
      const routeProvider = props.provider !== undefined && typeof props.provider.provider === 'string' && props.provider.provider.length > 0
        ? props.provider.provider
        : PROVIDER
      const [state, setState] = React.useState({
        loading: true,
        mode: 'public-cn-beijing',
        workspace: '',
        customUrl: '',
        thinkingMode: 'auto',
        keyRef: DEFAULT_KEY_REF,
        keyConfigured: false,
        apiKey: '',
        models: [],
        catalog: [],
        catalogBusy: false,
        catalogError: null,
        catalogLoaded: false,
        catalogPick: '',
        customModelId: '',
        revision: undefined,
        busy: false,
        status: null,
      })
      const autoFetched = React.useRef(false)
      const modeFieldId = React.useId()
      const workspaceFieldId = React.useId()
      const customFieldId = React.useId()
      const thinkingFieldId = React.useId()
      const keyFieldId = React.useId()
      const catalogFieldId = React.useId()
      const customModelFieldId = React.useId()

      React.useEffect(() => {
        let live = true
        setState(current => ({ ...current, loading: true }))
        Promise.resolve(settings.describe()).then(result => {
          if (!live) return
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            setState(current => ({ ...current, loading: false, status: { kind: 'error', text: String(t('loadFailed')) + String(message) } }))
            return
          }
          const namespaces = Array.isArray(result.value.namespaces) ? result.value.namespaces : []
          const row = namespaces.find(candidate => candidate.ns === ROW_NS)
          const value = row !== undefined && row.value !== null && typeof row.value === 'object' ? row.value : {}
          const url = typeof value.baseURL === 'string' ? value.baseURL : ''
          const thinkingMode = THINKING_MODES.includes(value.thinking && value.thinking.mode) ? value.thinking.mode : 'auto'
          const keyRef = typeof value.apiKeyEnv === 'string' && value.apiKeyEnv.length > 0 ? value.apiKeyEnv : DEFAULT_KEY_REF
          const models = Array.isArray(value.models) ? value.models.map(toDraft) : []
          const revision = row !== undefined && typeof row.revision === 'number' ? row.revision : undefined
          return Promise.resolve(credentials.describe([keyRef])).then(described => {
            if (!live) return
            const info = described !== undefined && described.ok === true && described.value !== null && typeof described.value === 'object'
              ? described.value[keyRef]
              : undefined
            setState(current => ({
              ...current,
              loading: false,
              ...detect(url),
              thinkingMode,
              keyRef,
              keyConfigured: info !== undefined && info.configured === true,
              models,
              revision,
            }))
          })
        }).catch(error => {
          if (!live) return
          setState(current => ({ ...current, loading: false, status: { kind: 'error', text: String(t('loadFailed')) + String(error && error.message ? error.message : error) } }))
        })
        return () => { live = false }
      }, [settings, credentials, t])

      /** The endpoint the form currently shows, or a key naming what is wrong with it. */
      const draftEndpoint = () => {
        const mode = MODE_BY_ID[state.mode] === undefined ? MODE_BY_ID['public-cn-beijing'] : MODE_BY_ID[state.mode]
        if (mode.kind === 'fixed') return { url: mode.url }
        if (mode.kind === 'workspace') {
          const workspace = state.workspace.trim()
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(workspace)) return { error: 'invalidWorkspace' }
          return { url: 'https://' + workspace + '.' + mode.id + '.maas.aliyuncs.com/compatible-mode/v1' }
        }
        const custom = state.customUrl.trim().replace(/\/+$/, '')
        if (!/^https?:\/\/\S+$/.test(custom)) return { error: 'invalidUrl' }
        return { url: custom }
      }

      /** Ask the Host for the endpoint's chat models and offer them in the picker. */
      const loadModelList = () => {
        if (state.loading || state.catalogBusy) return
        const endpoint = draftEndpoint()
        if (endpoint.error !== undefined) {
          setState(current => ({ ...current, catalogError: String(t(endpoint.error)) }))
          return
        }
        if (llm === undefined || typeof llm.discoverModels !== 'function') {
          setState(current => ({ ...current, catalogError: String(t('discoveryFailed')) + 'model discovery is unavailable in this build' }))
          return
        }
        setState(current => ({ ...current, catalogBusy: true, catalogError: null }))
        const request = { provider: routeProvider, baseURL: endpoint.url }
        const typed = state.apiKey.trim()
        if (typed.length > 0) request.apiKey = typed
        Promise.resolve(llm.discoverModels(ROW_NS, request)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            setState(current => ({ ...current, catalogBusy: false, catalogError: String(t('discoveryFailed')) + String(message) }))
            return
          }
          const catalog = Array.isArray(result.value) ? result.value : []
          setState(current => ({
            ...current,
            catalogBusy: false,
            catalog,
            catalogLoaded: true,
            catalogPick: '',
            catalogError: catalog.length === 0 ? String(t('catalogEmpty')) : null,
          }))
        }).catch(error => {
          setState(current => ({ ...current, catalogBusy: false, catalogError: String(t('discoveryFailed')) + String(error && error.message ? error.message : error) }))
        })
      }

      // First-run help: an already-saved key with no stored models opens the
      // card and fills the picker without another click.
      React.useEffect(() => {
        if (state.loading || autoFetched.current) return
        if (state.models.length > 0 || !state.keyConfigured) return
        if (llm === undefined || typeof llm.discoverModels !== 'function') return
        autoFetched.current = true
        loadModelList()
      }, [state.loading, state.keyConfigured, state.models.length])

      const mode = MODE_BY_ID[state.mode] === undefined ? MODE_BY_ID['public-cn-beijing'] : MODE_BY_ID[state.mode]
      const disabled = state.busy || state.loading
      const update = patch => setState(current => ({
        ...current,
        ...patch,
        status: null,
        // Endpoint or credential edits make a previously fetched catalog stale.
        ...(['mode', 'workspace', 'customUrl', 'apiKey'].some(key => key in patch)
          ? { catalog: [], catalogLoaded: false, catalogError: null, catalogPick: '' }
          : {}),
      }))
      const updateModel = (index, patch) => setState(current => ({
        ...current,
        status: null,
        models: current.models.map((model, at) => at === index ? { ...model, ...patch } : model),
      }))
      const removeModel = index => setState(current => ({
        ...current,
        status: null,
        models: current.models.filter((_, at) => at !== index),
      }))
      const toggleInput = (index, kind) => setState(current => ({
        ...current,
        status: null,
        models: current.models.map((model, at) => {
          if (at !== index) return model
          const enabled = model.input.includes(kind)
          const input = enabled ? model.input.filter(value => value !== kind) : [...model.input, kind]
          // At least one input type must stay selected.
          return { ...model, input: input.length > 0 ? input : model.input }
        }),
      }))
      const addCatalogModel = id => {
        if (id.length === 0) return
        const entry = state.catalog.find(model => model.id === id)
        if (entry === undefined) return
        setState(current => {
          if (current.models.some(model => model.id === entry.id)) {
            return { ...current, catalogPick: '', status: { kind: 'error', text: String(t('modelIdDuplicate')).replace('{id}', entry.id) } }
          }
          return { ...current, catalogPick: '', status: null, models: [...current.models, fromDiscovered(entry)] }
        })
      }
      const addCustomModel = () => {
        const id = state.customModelId.trim()
        if (id.length === 0) return
        const entry = state.catalog.find(model => model.id === id)
        setState(current => {
          if (current.models.some(model => model.id === id)) {
            return { ...current, status: { kind: 'error', text: String(t('modelIdDuplicate')).replace('{id}', id) } }
          }
          // An ID typed by hand keeps the endpoint's disclosed capacities.
          return { ...current, customModelId: '', status: null, models: [...current.models, entry === undefined ? toDraft({ id }) : fromDiscovered(entry)] }
        })
      }

      const save = () => {
        if (disabled) return
        let url
        if (mode.kind === 'fixed') {
          url = mode.url
        } else if (mode.kind === 'workspace') {
          const workspace = state.workspace.trim()
          if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(workspace)) {
            setState(current => ({ ...current, status: { kind: 'error', text: String(t('invalidWorkspace')) } }))
            return
          }
          url = 'https://' + workspace + '.' + mode.id + '.maas.aliyuncs.com/compatible-mode/v1'
        } else {
          const custom = state.customUrl.trim().replace(/\/+$/, '')
          if (!/^https?:\/\/\S+$/.test(custom)) {
            setState(current => ({ ...current, status: { kind: 'error', text: String(t('invalidUrl')) } }))
            return
          }
          url = custom
        }

        const models = []
        const seen = new Set()
        for (const model of state.models) {
          const id = model.id.trim()
          if (id.length === 0) {
            setState(current => ({ ...current, status: { kind: 'error', text: String(t('modelIdEmpty')) } }))
            return
          }
          if (seen.has(id)) {
            setState(current => ({ ...current, status: { kind: 'error', text: String(t('modelIdDuplicate')).replace('{id}', id) } }))
            return
          }
          seen.add(id)
          const contextWindow = Number(model.contextWindow)
          const maxTokens = Number(model.maxTokens)
          if (!Number.isInteger(contextWindow) || contextWindow <= 0 || !Number.isInteger(maxTokens) || maxTokens <= 0) {
            setState(current => ({ ...current, status: { kind: 'error', text: String(t('capacityInvalid')) } }))
            return
          }
          const input = model.input.filter(value => typeof value === 'string' && value.length > 0)
          models.push({
            id,
            name: model.name.trim().length > 0 ? model.name.trim() : id,
            contextWindow,
            maxTokens,
            input: input.length > 0 ? input : ['text'],
            thinking: model.thinking === true,
            ...(Array.isArray(model.reasoningEfforts) && model.reasoningEfforts.length > 0 ? { reasoningEfforts: model.reasoningEfforts } : {}),
            ...(typeof model.defaultEffort === 'string' && model.defaultEffort.length > 0 ? { defaultEffort: model.defaultEffort } : {}),
          })
        }
        if (models.length === 0) {
          setState(current => ({ ...current, status: { kind: 'error', text: String(t('modelsEmpty')) } }))
          return
        }

        const ops = [
          { op: 'set', path: ['baseURL'], value: url },
          { op: 'set', path: ['thinking', 'mode'], value: state.thinkingMode },
          { op: 'set', path: ['models'], value: models },
        ]
        setState(current => ({ ...current, busy: true, status: null }))
        Promise.resolve(settings.mutate(ROW_NS, ops, state.revision)).then(result => {
          if (result === undefined || result.ok !== true) {
            const message = result !== undefined && result.error !== undefined ? result.error.message : ''
            setState(current => ({ ...current, busy: false, status: { kind: 'error', text: String(t('saveFailed')) + String(message) } }))
            return undefined
          }
          const revision = result.value !== null && typeof result.value === 'object' && typeof result.value.revision === 'number'
            ? result.value.revision
            : state.revision
          const typed = state.apiKey.trim()
          if (typed.length === 0) {
            setState(current => ({ ...current, busy: false, apiKey: '', revision, status: { kind: 'success', text: String(t('saved')) } }))
            return undefined
          }
          return Promise.resolve(credentials.set(state.keyRef, typed)).then(stored => {
            if (stored === undefined || stored.ok !== true) {
              const message = stored !== undefined && stored.error !== undefined ? stored.error.message : ''
              setState(current => ({ ...current, busy: false, revision, status: { kind: 'error', text: String(t('saveFailed')) + String(message) } }))
              return
            }
            setState(current => ({ ...current, busy: false, apiKey: '', keyConfigured: true, revision, status: { kind: 'success', text: String(t('saved')) } }))
          })
        }).catch(error => {
          setState(current => ({ ...current, busy: false, status: { kind: 'error', text: String(t('saveFailed')) + String(error && error.message ? error.message : error) } }))
        })
      }

      const statusColor = state.status === null
        ? undefined
        : state.status.kind === 'success'
          ? 'var(--dsw-alias-state-success-primary)'
          : 'var(--dsw-alias-state-error-primary)'

      const hint = String(t('keyHint')).replace('{ref}', state.keyRef)
      const count = String(t('modelCount')).replace('{count}', String(state.models.length))
      const available = state.catalog.filter(entry => !state.models.some(model => model.id === entry.id))

      return h('div', { style: styles.card },
        h('div', { style: styles.head }, h('span', { style: styles.title }, t('title'))),
        h('p', { style: styles.desc }, t('desc')),
        h('div', { style: styles.row },
          h('div', { style: { ...styles.field, flex: '1 1 170px' } },
            h('label', { style: styles.label, htmlFor: modeFieldId }, t('mode')),
            h('select', {
              id: modeFieldId,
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
                  style: styles.control,
                  type: 'text',
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: t('workspacePlaceholder'),
                  value: state.workspace,
                  disabled,
                  onChange: event => update({ workspace: event.target.value }),
                })
              )
            : null,
          mode.kind === 'custom'
            ? h('div', { style: { ...styles.field, flex: '2 1 260px' } },
                h('label', { style: styles.label, htmlFor: customFieldId }, t('customUrl')),
                h('input', {
                  id: customFieldId,
                  style: styles.control,
                  type: 'url',
                  autoComplete: 'off',
                  spellCheck: false,
                  placeholder: t('customPlaceholder'),
                  value: state.customUrl,
                  disabled,
                  onChange: event => update({ customUrl: event.target.value }),
                })
              )
            : null,
          h('div', { style: { ...styles.field, flex: '1 1 150px' } },
            h('label', { style: styles.label, htmlFor: thinkingFieldId }, t('thinking')),
            h('select', {
              id: thinkingFieldId,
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
              style: styles.control,
              type: 'password',
              autoComplete: 'new-password',
              spellCheck: false,
              placeholder: t('apiKeyPlaceholder'),
              value: state.apiKey,
              disabled,
              onChange: event => update({ apiKey: event.target.value }),
            }),
            h('span', { style: styles.keyState }, state.keyConfigured ? t('keyConfigured') : t('keyMissing'))
          )
        ),
        h('div', { style: styles.section },
          h('div', { style: styles.sectionHead },
            h('div', null,
              h('span', { style: styles.sectionTitle }, t('models')),
              h('span', { style: styles.sectionCount }, count)
            ),
            h('button', {
              type: 'button',
              style: disabled ? { ...styles.secondaryButton, ...styles.buttonDisabled } : styles.secondaryButton,
              disabled: disabled || state.catalogBusy,
              onClick: loadModelList,
            }, state.catalogBusy ? t('discovering') : t('refreshModels'))
          ),
          h('p', { style: styles.sectionDesc }, t('modelsDesc')),
          state.catalogBusy
            ? h('p', { style: styles.hint }, t('discovering'))
            : state.catalogError !== null
              ? h('p', { style: { ...styles.status, color: 'var(--dsw-alias-state-error-primary)' }, role: 'status' }, state.catalogError)
              : state.catalogLoaded
                ? h('p', { style: styles.hint }, String(t('discovered')).replace('{count}', String(state.catalog.length)))
                : null,
          h('div', { style: styles.addRow },
            h('div', { style: { ...styles.field, flex: '1 1 220px' } },
              h('label', { style: styles.label, htmlFor: catalogFieldId }, t('addCatalogModel')),
              h('select', {
                id: catalogFieldId,
                style: styles.control,
                value: state.catalogPick,
                disabled: disabled || state.catalogBusy || available.length === 0,
                onChange: event => addCatalogModel(event.target.value),
              },
                h('option', { value: '' }, state.catalogBusy
                  ? t('discovering')
                  : available.length === 0
                    ? state.catalogLoaded ? t('allCatalogAdded') : t('catalogEmpty')
                    : t('chooseCatalogModel')),
                available.map(entry => h('option', { key: entry.id, value: entry.id }, entry.name + ' · ' + entry.id))
              )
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
                  value: state.customModelId,
                  disabled,
                  onChange: event => update({ customModelId: event.target.value }),
                  onKeyDown: event => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      addCustomModel()
                    }
                  },
                }),
                h('button', {
                  type: 'button',
                  style: disabled || state.customModelId.trim() === '' ? { ...styles.secondaryButton, ...styles.buttonDisabled } : styles.secondaryButton,
                  disabled: disabled || state.customModelId.trim() === '',
                  onClick: addCustomModel,
                }, t('addCustom'))
              )
            )
          ),
          state.models.length === 0
            ? h('p', { style: styles.empty }, t('modelsEmpty'))
            : h('div', { style: styles.modelList },
                state.models.map((model, index) => h('div', { key: index, style: styles.modelCard },
                  h('div', { style: styles.modelHead },
                    h('span', { style: styles.modelTitle }, model.name.trim() || model.id.trim() || t('newModel')),
                    h('button', {
                      type: 'button',
                      style: disabled ? { ...styles.removeButton, ...styles.buttonDisabled } : styles.removeButton,
                      disabled,
                      onClick: () => removeModel(index),
                    }, t('remove'))
                  ),
                  h('div', { style: styles.modelGrid },
                    h('label', { style: styles.field },
                      h('span', { style: styles.label }, t('modelId')),
                      h('input', {
                        style: styles.control,
                        type: 'text',
                        autoComplete: 'off',
                        spellCheck: false,
                        value: model.id,
                        disabled,
                        onChange: event => updateModel(index, { id: event.target.value }),
                      })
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
                      })
                    ),
                    h('label', { style: styles.field },
                      h('span', { style: styles.label }, t('contextWindow')),
                      h('input', {
                        style: styles.control,
                        type: 'number',
                        min: '1',
                        step: '1',
                        value: model.contextWindow,
                        disabled,
                        onChange: event => updateModel(index, { contextWindow: event.target.value }),
                      })
                    ),
                    h('label', { style: styles.field },
                      h('span', { style: styles.label }, t('maxTokens')),
                      h('input', {
                        style: styles.control,
                        type: 'number',
                        min: '1',
                        step: '1',
                        value: model.maxTokens,
                        disabled,
                        onChange: event => updateModel(index, { maxTokens: event.target.value }),
                      })
                    )
                  ),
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
                        disabled,
                        onChange: event => updateModel(index, { thinking: event.target.checked }),
                      }),
                      t('thinkingPerModel')
                    )
                  )
                ))
              )
        ),
        h('div', { style: styles.actions },
          h('button', {
            type: 'button',
            style: disabled ? { ...styles.button, ...styles.buttonDisabled } : styles.button,
            disabled,
            onClick: save,
          }, state.busy ? t('saving') : t('save'))
        ),
        state.status === null ? null : h('p', { style: { ...styles.status, color: statusColor }, role: 'status' }, state.status.text),
        h('p', { style: styles.hint }, hint)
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
          inject: () => ({ settings: ctx.remote.settings, credentials: ctx.remote.credentials, llm: ctx.remote.llm }),
        }, BailianEngineCard))
      },
    }
  },
})
