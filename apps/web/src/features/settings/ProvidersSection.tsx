import { useState } from 'react'
import type { FormEvent } from 'react'
import type { ProviderCheckResult, ProviderView } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Modal } from '../../components/Modal.js'
import { StatusIcon } from '../../components/Status.js'
import { useCheckProvider, useCreateProvider, useUpdateProvider } from '../../transport/mutations.js'
import { useProviders } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'

const PROTOCOL_TITLES: Record<ProviderView['protocol'], string> = {
  chat_completions: 'Chat Completions',
  responses: 'Responses',
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 供应商管理：列表/已配置状态/添加/编辑（名称、基础地址、协议、凭据引用、超时、启用）/连接检查。
 * 不接收也不显示明文密钥：只保存与服务端约定的 credentialRef（如 env:DEEPSEEK_API_KEY）。
 */
export function ProvidersSection() {
  const providersQuery = useProviders()
  const createProvider = useCreateProvider()
  const updateProvider = useUpdateProvider()
  const checkProvider = useCheckProvider()
  const showToast = useAppStore((s) => s.showToast)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ProviderView | null>(null)
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [protocol, setProtocol] = useState<ProviderView['protocol']>('chat_completions')
  const [credentialRef, setCredentialRef] = useState('')
  const [timeoutSec, setTimeoutSec] = useState('120')
  const [enabled, setEnabled] = useState(true)
  const [validation, setValidation] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const [checkResults, setCheckResults] = useState<Record<string, ProviderCheckResult>>({})
  const [checkErrors, setCheckErrors] = useState<Record<string, unknown>>({})
  const [checkingId, setCheckingId] = useState<string | null>(null)

  const busy = createProvider.isPending || updateProvider.isPending
  const providers = providersQuery.data ?? []

  const openCreate = () => {
    setEditing(null)
    setName('')
    setBaseUrl('')
    setProtocol('chat_completions')
    setCredentialRef('')
    setTimeoutSec('120')
    setEnabled(true)
    setValidation(null)
    setError(null)
    setFormOpen(true)
  }
  const openEdit = (provider: ProviderView) => {
    setEditing(provider)
    setName(provider.name)
    setBaseUrl(provider.baseUrl)
    setProtocol(provider.protocol)
    setCredentialRef(provider.credentialRef)
    setTimeoutSec(String(provider.timeoutSec))
    setEnabled(provider.enabled)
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
    const trimmedName = name.trim()
    const trimmedUrl = baseUrl.trim()
    const trimmedRef = credentialRef.trim()
    const timeout = Number(timeoutSec)
    if (!trimmedName) {
      setValidation('请填写供应商名称。')
      return
    }
    if (!trimmedUrl || !isValidHttpUrl(trimmedUrl)) {
      setValidation('基础地址需为合法的 http(s) URL，例如 https://api.deepseek.com。')
      return
    }
    if (!editing && !trimmedRef) {
      setValidation('请填写凭据引用（例如 env:DEEPSEEK_API_KEY）；浏览器不保存明文密钥。')
      return
    }
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 600) {
      setValidation('超时时间需为 1～600 的整数秒。')
      return
    }
    setValidation(null)
    setError(null)
    if (editing) {
      updateProvider.mutate(
        {
          providerId: editing.providerId,
          name: trimmedName,
          baseUrl: trimmedUrl,
          protocol,
          ...(trimmedRef ? { credentialRef: trimmedRef } : {}),
          timeoutSec: timeout,
          enabled,
        },
        {
          onSuccess: (provider) => {
            setFormOpen(false)
            showToast(`已更新供应商「${provider.name}」`)
          },
          onError: (err) => setError(err),
        },
      )
    } else {
      createProvider.mutate(
        {
          name: trimmedName,
          baseUrl: trimmedUrl,
          protocol,
          credentialRef: trimmedRef,
          timeoutSec: timeout,
          enabled,
        },
        {
          onSuccess: (provider) => {
            setFormOpen(false)
            showToast(`已添加供应商「${provider.name}」`)
          },
          onError: (err) => setError(err),
        },
      )
    }
  }

  const runCheck = (provider: ProviderView) => {
    if (checkingId) return
    setCheckingId(provider.providerId)
    setCheckErrors((prev) => {
      const next = { ...prev }
      delete next[provider.providerId]
      return next
    })
    setCheckResults((prev) => {
      const next = { ...prev }
      delete next[provider.providerId]
      return next
    })
    checkProvider.mutate(provider.providerId, {
      onSuccess: (result) => {
        setCheckingId(null)
        setCheckResults((prev) => ({ ...prev, [provider.providerId]: result }))
      },
      onError: (err) => {
        setCheckingId(null)
        setCheckErrors((prev) => ({ ...prev, [provider.providerId]: err }))
      },
    })
  }

  return (
    <section className="settings-section" aria-label="供应商管理">
      <div className="section-head">
        <div>
          <h2>
            <Icon name="model" /> 供应商
            <small>{providers.length} 个</small>
          </h2>
          <p className="hint">
            浏览器不持有或展示服务器凭据：这里只保存凭据引用（如 <code>env:DEEPSEEK_API_KEY</code>），明文密钥由服务端从环境变量或本机凭据通道解析。
          </p>
          <p className="hint">
            <Icon name="alert" /> 连接检查会向配置的供应商发起真实请求，<b>可能产生费用</b>；仅用于验证地址、协议与凭据是否可用。
          </p>
        </div>
        <button type="button" className="btn primary" onClick={openCreate}>
          <Icon name="plus" />
          <span>添加供应商</span>
        </button>
      </div>

      {providersQuery.isPending ? <LoadingBlock label="加载供应商…" /> : null}
      {providersQuery.isError ? (
        <ErrorBanner error={providersQuery.error} title="供应商列表加载失败" onRetry={() => void providersQuery.refetch()} />
      ) : null}
      {!providersQuery.isPending && !providersQuery.isError && providers.length === 0 ? (
        <EmptyState icon="model" title="尚未配置供应商">
          添加供应商与模型后，创建运行时可选择模型；不选择时使用全局默认模型。
        </EmptyState>
      ) : null}

      <div className="settings-cards">
        {providers.map((provider) => {
          const result = checkResults[provider.providerId]
          const checkError = checkErrors[provider.providerId]
          const checking = checkingId === provider.providerId
          return (
            <article key={provider.providerId} className="card provider-card" data-provider-id={provider.providerId}>
              <div className="row between wrap">
                <div className="row wrap">
                  <b>{provider.name}</b>
                  <code className="hint">{provider.providerId}</code>
                  <span className="tag tone-muted">{PROTOCOL_TITLES[provider.protocol] ?? provider.protocol}</span>
                  {provider.enabled ? (
                    <span className="tag tone-ok">
                      <StatusIcon tone="ok" /> 已启用
                    </span>
                  ) : (
                    <span className="tag tone-muted">
                      <StatusIcon tone="muted" /> 已停用
                    </span>
                  )}
                  {provider.isDefault ? (
                    <span className="tag tone-info">
                      <Icon name="check" /> 默认供应商
                    </span>
                  ) : null}
                </div>
                <div className="row wrap">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => runCheck(provider)}
                    disabled={checking || Boolean(checkingId)}
                    aria-label={`对供应商 ${provider.name} 执行连接检查（可能产生费用）`}
                    title="连接检查会发起真实请求，可能产生费用"
                  >
                    {checking ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" />}
                    <span>{checking ? '检查中…' : '连接检查'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => openEdit(provider)}
                    aria-label={`编辑供应商 ${provider.name}`}
                  >
                    <Icon name="edit" />
                    <span>编辑</span>
                  </button>
                </div>
              </div>
              <dl className="kv provider-kv">
                <div>
                  <dt>基础地址</dt>
                  <dd>
                    <code>{provider.baseUrl}</code>
                  </dd>
                </div>
                <div>
                  <dt>协议</dt>
                  <dd>{PROTOCOL_TITLES[provider.protocol] ?? provider.protocol}</dd>
                </div>
                <div>
                  <dt>凭据引用</dt>
                  <dd>
                    <code>{provider.credentialRef || '—'}</code>
                  </dd>
                </div>
                <div>
                  <dt>凭据状态</dt>
                  <dd>
                    {provider.credentialConfigured ? (
                      <span className="tag tone-ok">
                        <StatusIcon tone="ok" /> 凭据已配置
                      </span>
                    ) : (
                      <span className="tag tone-wait">
                        <StatusIcon tone="wait" /> 凭据未配置
                      </span>
                    )}
                    <small className="hint">（仅表示服务端能解析到该引用，不展示明文）</small>
                  </dd>
                </div>
                <div>
                  <dt>超时</dt>
                  <dd>{provider.timeoutSec} 秒</dd>
                </div>
              </dl>
              {result ? (
                <div className={`check-result tone-${result.ok ? 'ok' : 'err'}`} role="status" aria-live="polite">
                  <StatusIcon tone={result.ok ? 'ok' : 'err'} />
                  <b>{result.ok ? '连接成功' : '连接失败'}</b>
                  {typeof result.latencyMs === 'number' ? <span>延迟 {result.latencyMs} ms</span> : null}
                  {result.modelId ? <span>模型 {result.modelId}</span> : null}
                  {result.message ? <span>{result.message}</span> : null}
                  {result.errorCode ? <span>错误码 {result.errorCode}</span> : null}
                </div>
              ) : null}
              {checkError ? (
                <ErrorBanner
                  error={checkError}
                  title="连接检查请求失败"
                  onRetry={() => runCheck(provider)}
                  compact
                />
              ) : null}
            </article>
          )
        })}
      </div>

      <Modal
        open={formOpen}
        title={editing ? `编辑供应商「${editing.name}」` : '添加供应商'}
        onClose={closeForm}
        error={error}
        footer={
          <>
            <button type="button" className="btn" onClick={closeForm} disabled={busy}>
              取消
            </button>
            <button type="submit" form="provider-form" className="btn primary" disabled={busy}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="check" />}
              <span>{editing ? '保存修改' : '添加供应商'}</span>
            </button>
          </>
        }
      >
        <form id="provider-form" className="form-stack" onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="provider-name">供应商名称</label>
            <input
              id="provider-name"
              type="text"
              maxLength={80}
              value={name}
              disabled={busy}
              placeholder="例如 DeepSeek"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="provider-url">基础地址（Base URL）</label>
            <input
              id="provider-url"
              type="url"
              maxLength={500}
              value={baseUrl}
              disabled={busy}
              placeholder="https://api.deepseek.com"
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="provider-protocol">API 协议</label>
              <select
                id="provider-protocol"
                value={protocol}
                disabled={busy}
                onChange={(event) => setProtocol(event.target.value as ProviderView['protocol'])}
              >
                <option value="chat_completions">Chat Completions</option>
                <option value="responses">Responses</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="provider-timeout">超时（秒）</label>
              <input
                id="provider-timeout"
                type="number"
                min={1}
                max={600}
                step={1}
                value={timeoutSec}
                disabled={busy}
                onChange={(event) => setTimeoutSec(event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="provider-cred">凭据引用（不保存明文密钥）</label>
            <input
              id="provider-cred"
              type="text"
              maxLength={200}
              value={credentialRef}
              disabled={busy}
              placeholder="env:DEEPSEEK_API_KEY"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="provider-cred-hint"
              onChange={(event) => setCredentialRef(event.target.value)}
            />
            <small id="provider-cred-hint" className="hint">
              填写环境变量或本机凭据引用，例如 <code>env:DEEPSEEK_API_KEY</code>；请勿在此粘贴明文 API Key。
              {editing ? ' 编辑时留空表示保持原凭据引用不变。' : ''}
            </small>
          </div>
          <label className="checkbox-row" htmlFor="provider-enabled">
            <input
              id="provider-enabled"
              type="checkbox"
              checked={enabled}
              disabled={busy}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>启用该供应商（停用后不作为默认可选，也不参与自动路由）</span>
          </label>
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
