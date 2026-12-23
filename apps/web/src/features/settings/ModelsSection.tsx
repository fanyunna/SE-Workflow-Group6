import { useState } from 'react'
import type { FormEvent } from 'react'
import type { ModelView } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Modal } from '../../components/Modal.js'
import { StatusIcon } from '../../components/Status.js'
import { useCreateModel, useUpdateModel } from '../../transport/mutations.js'
import { useModels, useProviders } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'

const EFFORT_TITLES: Record<ModelView['effort'], string> = { low: '低', medium: '中', high: '高' }

function capabilityTag(label: string, supported: boolean) {
  return (
    <span className={`tag tone-${supported ? 'ok' : 'muted'}`}>
      <StatusIcon tone={supported ? 'ok' : 'muted'} /> {label}：{supported ? '支持' : '不支持'}
    </span>
  )
}

/**
 * 模型管理：列表、添加/编辑窗口、最大输出、思考强度、工具/图片/缓存能力。
 * “设为默认”按钮仅展示（后端未提供设置默认模型的接口），不提交任何默认设置。
 */
export function ModelsSection() {
  const modelsQuery = useModels()
  const providersQuery = useProviders()
  const createModel = useCreateModel()
  const updateModel = useUpdateModel()
  const showToast = useAppStore((s) => s.showToast)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ModelView | null>(null)
  const [modelId, setModelId] = useState('')
  const [providerId, setProviderId] = useState('')
  const [windowSize, setWindowSize] = useState('64000')
  const [maxOutput, setMaxOutput] = useState('8192')
  const [thinking, setThinking] = useState(false)
  const [effort, setEffort] = useState<ModelView['effort']>('medium')
  const [tools, setTools] = useState(true)
  const [images, setImages] = useState(false)
  const [cacheUsage, setCacheUsage] = useState(true)
  const [validation, setValidation] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const models = modelsQuery.data ?? []
  const providers = providersQuery.data ?? []
  const providerName = (id: string) => providers.find((p) => p.providerId === id)?.name ?? id
  const busy = createModel.isPending || updateModel.isPending

  const openCreate = () => {
    setEditing(null)
    setModelId('')
    setProviderId(providers[0]?.providerId ?? '')
    setWindowSize('64000')
    setMaxOutput('8192')
    setThinking(false)
    setEffort('medium')
    setTools(true)
    setImages(false)
    setCacheUsage(true)
    setValidation(null)
    setError(null)
    setFormOpen(true)
  }
  const openEdit = (model: ModelView) => {
    setEditing(model)
    setModelId(model.modelId)
    setProviderId(model.providerId)
    setWindowSize(String(model.window))
    setMaxOutput(String(model.maxOutput))
    setThinking(model.thinking)
    setEffort(model.effort)
    setTools(model.tools)
    setImages(model.images)
    setCacheUsage(model.cacheUsage)
    setValidation(null)
    setError(null)
    setFormOpen(true)
  }
  const closeForm = () => {
    if (busy) return
    setFormOpen(false)
    setError(null)
    setValidation(null)
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const trimmedModelId = modelId.trim()
    const windowNum = Number(windowSize)
    const maxOutputNum = Number(maxOutput)
    if (!editing && !trimmedModelId) {
      setValidation('请填写模型 ID（例如 deepseek-chat）。')
      return
    }
    if (!editing && !providerId) {
      setValidation('请选择所属供应商；若列表为空请先添加供应商。')
      return
    }
    if (!Number.isInteger(windowNum) || windowNum < 1000 || windowNum > 10_000_000) {
      setValidation('上下文窗口需为 1000～10000000 的整数。')
      return
    }
    if (!Number.isInteger(maxOutputNum) || maxOutputNum < 100 || maxOutputNum > 1_000_000) {
      setValidation('最大输出需为 100～1000000 的整数。')
      return
    }
    setValidation(null)
    setError(null)
    const capabilities = {
      window: windowNum,
      maxOutput: maxOutputNum,
      thinking,
      effort,
      tools,
      images,
      cacheUsage,
    }
    if (editing) {
      updateModel.mutate(
        { modelId: editing.modelId, ...capabilities },
        {
          onSuccess: (model) => {
            setFormOpen(false)
            showToast(`已更新模型「${model.modelId}」`)
          },
          onError: (err) => setError(err),
        },
      )
    } else {
      createModel.mutate(
        { modelId: trimmedModelId, providerId, ...capabilities },
        {
          onSuccess: (model) => {
            setFormOpen(false)
            showToast(`已添加模型「${model.modelId}」`)
          },
          onError: (err) => setError(err),
        },
      )
    }
  }

  return (
    <section className="settings-section" aria-label="模型管理">
      <div className="section-head">
        <div>
          <h2>
            <Icon name="code" /> 模型
            <small>{models.length} 个</small>
          </h2>
          <p className="hint">
            配置模型上下文窗口、最大输出、思考强度与能力清单。工作流需要工具调用能力；不支持的模型不会出现在可用路由中。
          </p>
          <p className="hint">
            <Icon name="info" /> 当前后端未提供“设置默认模型”的接口：“设为默认”按钮仅展示当前默认标记，不会提交修改。
          </p>
        </div>
        <button type="button" className="btn primary" onClick={openCreate}>
          <Icon name="plus" />
          <span>添加模型</span>
        </button>
      </div>

      {modelsQuery.isPending ? <LoadingBlock label="加载模型…" /> : null}
      {modelsQuery.isError ? (
        <ErrorBanner error={modelsQuery.error} title="模型列表加载失败" onRetry={() => void modelsQuery.refetch()} />
      ) : null}
      {!modelsQuery.isPending && !modelsQuery.isError && models.length === 0 ? (
        <EmptyState icon="code" title="尚未配置模型">
          添加模型并绑定到供应商后，创建运行时可选择模型；不选择时使用全局默认模型。
        </EmptyState>
      ) : null}

      <div className="settings-cards">
        {models.map((model) => (
          <article key={model.modelId} className="card model-card" data-model-id={model.modelId}>
            <div className="row between wrap">
              <div className="row wrap">
                <b>{model.modelId}</b>
                <span className="tag tone-muted">
                  <Icon name="model" /> {providerName(model.providerId)}（{model.providerId}）
                </span>
                {model.isDefault ? (
                  <span className="tag tone-info">
                    <Icon name="check" /> 当前默认
                  </span>
                ) : null}
                <span className="tag tone-muted">思考强度 {EFFORT_TITLES[model.effort] ?? model.effort}</span>
              </div>
              <div className="row wrap">
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => openEdit(model)}
                  aria-label={`编辑模型 ${model.modelId}`}
                >
                  <Icon name="edit" />
                  <span>编辑</span>
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled
                  title="后端暂未提供设置默认模型的接口；仅展示当前默认标记"
                  aria-label={`设为默认模型 ${model.modelId}（暂未开放）`}
                >
                  <Icon name="check" />
                  <span>设为默认</span>
                </button>
              </div>
            </div>
            <div className="row wrap model-caps">
              <span className="tag tone-muted">上下文窗口 {model.window}</span>
              <span className="tag tone-muted">最大输出 {model.maxOutput}</span>
              {capabilityTag('思考', model.thinking)}
              {capabilityTag('工具调用', model.tools)}
              {capabilityTag('图片输入', model.images)}
              {capabilityTag('缓存用量', model.cacheUsage)}
            </div>
            <small className="hint">
              <Icon name="lock" /> “设为默认”暂未开放：如后端后续提供接口再接入；当前配置不会提交默认修改。
            </small>
          </article>
        ))}
      </div>

      <Modal
        open={formOpen}
        title={editing ? `编辑模型「${editing.modelId}」` : '添加模型'}
        onClose={closeForm}
        error={error}
        footer={
          <>
            <button type="button" className="btn" onClick={closeForm} disabled={busy}>
              取消
            </button>
            <button type="submit" form="model-form" className="btn primary" disabled={busy}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="check" />}
              <span>{editing ? '保存修改' : '添加模型'}</span>
            </button>
          </>
        }
      >
        <form id="model-form" className="form-stack" onSubmit={submit} noValidate>
          <div className="field-row">
            <div className="field">
              <label htmlFor="model-id">模型 ID</label>
              <input
                id="model-id"
                type="text"
                maxLength={80}
                value={modelId}
                disabled={busy || Boolean(editing)}
                placeholder="例如 deepseek-chat"
                onChange={(event) => setModelId(event.target.value)}
              />
              {editing ? <small className="hint">模型 ID 与所属供应商创建后不可修改。</small> : null}
            </div>
            <div className="field">
              <label htmlFor="model-provider">所属供应商</label>
              <select
                id="model-provider"
                value={providerId}
                disabled={busy || Boolean(editing) || providers.length === 0}
                onChange={(event) => setProviderId(event.target.value)}
              >
                {providers.length === 0 ? <option value="">请先添加供应商</option> : null}
                {providers.map((provider) => (
                  <option key={provider.providerId} value={provider.providerId}>
                    {provider.name}（{provider.providerId}）
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="model-window">上下文窗口（tokens）</label>
              <input
                id="model-window"
                type="number"
                min={1000}
                max={10000000}
                step={1000}
                value={windowSize}
                disabled={busy}
                onChange={(event) => setWindowSize(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="model-max-output">最大输出（tokens）</label>
              <input
                id="model-max-output"
                type="number"
                min={100}
                max={1000000}
                step={100}
                value={maxOutput}
                disabled={busy}
                onChange={(event) => setMaxOutput(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="model-effort">思考强度</label>
              <select
                id="model-effort"
                value={effort}
                disabled={busy}
                onChange={(event) => setEffort(event.target.value as ModelView['effort'])}
              >
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
              </select>
            </div>
          </div>
          <fieldset className="field capability-field">
            <legend>能力</legend>
            <div className="capability-grid">
              <label className="checkbox-row" htmlFor="model-thinking">
                <input
                  id="model-thinking"
                  type="checkbox"
                  checked={thinking}
                  disabled={busy}
                  onChange={(event) => setThinking(event.target.checked)}
                />
                <span>启用思考（thinking）</span>
              </label>
              <label className="checkbox-row" htmlFor="model-tools">
                <input
                  id="model-tools"
                  type="checkbox"
                  checked={tools}
                  disabled={busy}
                  onChange={(event) => setTools(event.target.checked)}
                />
                <span>支持工具调用（工作流必需）</span>
              </label>
              <label className="checkbox-row" htmlFor="model-images">
                <input
                  id="model-images"
                  type="checkbox"
                  checked={images}
                  disabled={busy}
                  onChange={(event) => setImages(event.target.checked)}
                />
                <span>支持图片输入</span>
              </label>
              <label className="checkbox-row" htmlFor="model-cache">
                <input
                  id="model-cache"
                  type="checkbox"
                  checked={cacheUsage}
                  disabled={busy}
                  onChange={(event) => setCacheUsage(event.target.checked)}
                />
                <span>返回缓存用量（cacheUsage）</span>
              </label>
            </div>
          </fieldset>
          {validation ? (
            <p className="form-error" role="alert">
              {validation}
            </p>
          ) : null}
        </form>
      </Modal>
    </section>
  )
}
