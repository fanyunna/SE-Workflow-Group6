import { Choices, LibraryManager, useLibrary } from './Capabilities.js'
import { effectiveEffort, isDeepSeek } from '@se-workflow/contracts'
import { useState } from 'react'
import type { FormEvent } from 'react'
import type { RoleTemplateView } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Modal } from '../../components/Modal.js'
import { ROLE_ORIGIN_TITLES, effortTitle } from '../../app/format.js'
import { useCreateRole, useUpdateRole } from '../../transport/mutations.js'
import { useModels, useProviders, useRoles } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'

const ORIGIN_TONE: Record<RoleTemplateView['origin'], 'info' | 'ok' | 'wait'> = {
  builtin: 'info',
  user: 'ok',
  run: 'wait',
}

function parseFocusText(text: string): string[] {
  return text
    .split(/[、,，\n]/)
    .map((item) => item.trim().slice(0, 120))
    .filter(Boolean)
    .slice(0, 8)
}

/**
 * 角色模板：内置/用户/运行内来源只读展示；用户模板可新建与编辑（生成新修订，不影响进行中运行）。
 */
export function RolesSection() {
  const library = useLibrary()
  const [skillIds, setSkills] = useState<string[]>([])
  const [mcpToolIds, setTools] = useState<string[]>([])
  const rolesQuery = useRoles()
  const providersQuery = useProviders()
  const modelsQuery = useModels()
  const createRole = useCreateRole()
  const updateRole = useUpdateRole()
  const showToast = useAppStore((s) => s.showToast)
  const providers = providersQuery.data ?? []
  const providerFor = (id: string) => providers.find(p => p.providerId === id) ?? { providerId: id }
  const models = modelsQuery.data ?? []

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<RoleTemplateView | null>(null)
  const [name, setName] = useState('')
  const [responsibility, setResponsibility] = useState('')
  const [focusText, setFocusText] = useState('')
  const [prompt, setPrompt] = useState('')
  // 角色模型覆盖（可选）：留空沿用运行默认/全局默认；讨论者实例化时按此路由。
  const [overrideProvider, setOverrideProvider] = useState('')
  const deepSeek = isDeepSeek(providerFor(overrideProvider))
  const [overrideModel, setOverrideModel] = useState('')
  const [overrideEffort, setOverrideEffort] = useState<'' | 'low' | 'medium' | 'high' | 'max'>('')
  const [validation, setValidation] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const busy = createRole.isPending || updateRole.isPending

  const openCreate = () => {
    setSkills([])
    setTools([])
    setEditing(null)
    setName('')
    setResponsibility('')
    setFocusText('')
    setPrompt('')
    setOverrideProvider('')
    setOverrideModel('')
    setOverrideEffort('')
    setValidation(null)
    setError(null)
    setFormOpen(true)
  }
  const openEdit = (role: RoleTemplateView) => {
    setSkills(role.skillIds ?? [])
    setTools(role.mcpToolIds ?? [])
    setEditing(role)
    setName(role.name)
    setResponsibility(role.responsibility)
    setFocusText((role.focus ?? []).join('、'))
    setPrompt(role.prompt ?? '')
    setOverrideProvider(role.modelRef?.providerId ?? '')
    setOverrideModel(role.modelRef?.modelId ?? '')
    setOverrideEffort(role.modelRef?.effort ? effectiveEffort(providerFor(role.modelRef.providerId), role.modelRef.effort) : '')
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
    const trimmedResponsibility = responsibility.trim()
    if (!trimmedName) {
      setValidation('请填写角色名称。')
      return
    }
    if (trimmedName.length > 60) {
      setValidation('角色名称不能超过 60 个字符。')
      return
    }
    if (!trimmedResponsibility) {
      setValidation('请填写角色职责。')
      return
    }
    if (trimmedResponsibility.length > 500) {
      setValidation('角色职责不能超过 500 个字符。')
      return
    }
    if (prompt.length > 8000) {
      setValidation('提示词不能超过 8000 个字符。')
      return
    }
    const focus = parseFocusText(focusText)
    const modelRef = overrideProvider && overrideModel
      ? { providerId: overrideProvider, modelId: overrideModel, ...(overrideEffort ? { effort: overrideEffort } : {}) }
      : null
    setValidation(null)
    setError(null)
    if (editing) {
      updateRole.mutate(
        {
          templateId: editing.templateId,
          name: trimmedName,
          responsibility: trimmedResponsibility,
          focus,
          ...(editing || skillIds.length ? { skillIds } : {}),
          ...(editing || mcpToolIds.length ? { mcpToolIds } : {}),
          prompt: prompt.trim(),
          modelRef,
        },
        {
          onSuccess: (role) => {
            setFormOpen(false)
            showToast(`已保存角色模板「${role.name}」为 v${role.revision}`)
          },
          onError: (err) => setError(err),
        },
      )
    } else {
      createRole.mutate(
        {
          name: trimmedName,
          responsibility: trimmedResponsibility,
          focus,
          ...(editing || skillIds.length ? { skillIds } : {}),
          ...(editing || mcpToolIds.length ? { mcpToolIds } : {}),
          ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
          ...(modelRef ? { modelRef } : {}),
        },
        {
          onSuccess: (role) => {
            setFormOpen(false)
            showToast(`已创建用户角色模板「${role.name}」`)
          },
          onError: (err) => setError(err),
        },
      )
    }
  }

  const roles = rolesQuery.data ?? []

  return (
    <section className="settings-section" aria-label="角色模板">
      <div className="section-head">
        <div>
          <h2>
            <Icon name="users" /> 角色模板
            <small>{roles.length} 个</small>
          </h2>
          <p className="hint">内置模板只读；用户模板保存后生成新修订，不影响进行中的运行。</p>
        </div>
        <button type="button" className="btn primary" onClick={openCreate}>
          <Icon name="plus" />
          <span>新建用户模板</span>
        </button>
      </div>

      {library.data && <LibraryManager data={library.data}/>}
      {library.isError && <p className="form-error">技能与 MCP 服务加载失败，请刷新重试。</p>}
      {rolesQuery.isPending ? <LoadingBlock label="加载角色模板…" /> : null}
      {rolesQuery.isError ? (
        <ErrorBanner error={rolesQuery.error} title="角色模板加载失败" onRetry={() => void rolesQuery.refetch()} />
      ) : null}
      {!rolesQuery.isPending && !rolesQuery.isError && roles.length === 0 ? (
        <EmptyState icon="users" title="尚无角色模板">
          可新建用户角色模板，或等待服务端初始化内置模板库。
        </EmptyState>
      ) : null}

      <div className="settings-cards">
        {roles.map((role) => (
          <article key={`${role.templateId}:${role.revision}`} className="card role-card" data-template-id={role.templateId}>
            <div className="row between wrap">
              <div className="row wrap">
                <b>{role.name}</b>
                <span className={`tag tone-${ORIGIN_TONE[role.origin] ?? 'muted'}`}>
                  <Icon name={role.origin === 'builtin' ? 'lock' : 'users'} />
                  {ROLE_ORIGIN_TITLES[role.origin] ?? role.origin}
                </span>
                <span className="tag tone-muted">v{role.revision}</span>
              </div>
              {role.origin === 'user' ? (
                <button type="button" className="btn sm" onClick={() => openEdit(role)} aria-label={`编辑角色模板 ${role.name}`}>
                  <Icon name="edit" />
                  <span>编辑</span>
                </button>
              ) : null}
            </div>
            <p className="role-resp">
              <b>职责：</b>
              {role.responsibility}
            </p>
            {(role.focus ?? []).length > 0 ? (
              <p className="hint role-focus">
                <b>关注点：</b>
                {(role.focus ?? []).join('、')}
              </p>
            ) : null}
            {role.modelRef ? (
              <p className="hint">
                模型：{role.modelRef.providerId}/{role.modelRef.modelId}
                {role.modelRef.effort ? ` · 思考强度 ${effortTitle(effectiveEffort(providerFor(role.modelRef.providerId), role.modelRef.effort))}` : ''}
              </p>
            ) : null}
            {role.origin === 'user' && <p className="hint">技能 {role.skillIds?.length ?? 0} · MCP 工具 {role.mcpToolIds?.length ?? 0}</p>}
            {role.prompt ? (
              <details className="role-prompt">
                <summary>提示词（{role.prompt.length} 字符）</summary>
                <pre>{role.prompt}</pre>
              </details>
            ) : null}
          </article>
        ))}
      </div>

      <Modal
        open={formOpen}
        title={editing ? `编辑角色模板「${editing.name}」` : '新建用户角色模板'}
        onClose={closeForm}
        error={error}
        footer={
          <>
            <button type="button" className="btn" onClick={closeForm} disabled={busy}>
              取消
            </button>
            <button type="submit" form="role-form" className="btn primary" disabled={busy}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="check" />}
              <span>{editing ? '保存新修订' : '创建模板'}</span>
            </button>
          </>
        }
      >
        <form id="role-form" className="form-stack" onSubmit={submit} noValidate onInput={() => { if (validation) setValidation(null) }}>
          <div className="field">
            <label htmlFor="role-name">角色名称</label>
            <input
              id="role-name"
              type="text"
              maxLength={60}
              value={name}
              disabled={busy}
              placeholder="例如 安全审查员"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="role-resp">职责</label>
            <textarea
              id="role-resp"
              rows={3}
              maxLength={500}
              value={responsibility}
              disabled={busy}
              placeholder="这个角色在讨论中负责什么、向主持人提供什么结论"
              onChange={(event) => setResponsibility(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="role-focus">关注点（可选）</label>
            <input
              id="role-focus"
              type="text"
              value={focusText}
              disabled={busy}
              placeholder="用顿号或逗号分隔，最多 8 项，例如：权限边界、数据一致性"
              onChange={(event) => setFocusText(event.target.value)}
            />
            <small className="hint">已识别 {parseFocusText(focusText).length} 项；每项最多 120 字符。</small>
          </div>
          <fieldset className="field role-model-override">
            <legend>模型覆盖（可选）</legend>
            <div className="field-row">
              <div className="field">
                <label htmlFor="role-provider">供应商</label>
                <select
                  id="role-provider"
                  value={overrideProvider}
                  disabled={busy}
                  onChange={(event) => {
                    setOverrideProvider(event.target.value)
                    setOverrideEffort('')
                    setOverrideModel('')
                  }}
                >
                  <option value="">使用运行默认</option>
                  {overrideProvider && !providers.some((p) => p.providerId === overrideProvider) ? (
                    <option value={overrideProvider}>{overrideProvider}</option>
                  ) : null}
                  {providers.map((p) => (
                    <option key={p.providerId} value={p.providerId}>
                      {p.name}（{p.providerId}）
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="role-model">模型</label>
                <select
                  id="role-model"
                  value={overrideModel}
                  disabled={busy || !overrideProvider}
                  onChange={(event) => setOverrideModel(event.target.value)}
                >
                  <option value="">跟随运行/全局默认</option>
                  {overrideModel && !models.some((m) => m.providerId === overrideProvider && m.modelId === overrideModel) ? (
                    <option value={overrideModel}>{overrideModel}</option>
                  ) : null}
                  {models
                    .filter((m) => m.providerId === overrideProvider)
                    .map((m) => (
                      <option key={`${m.providerId}:${m.modelId}`} value={m.modelId}>
                        {m.modelId}
                        {m.tools ? '' : '（不支持工具）'}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="role-effort">思考强度</label>
                <select
                  id="role-effort"
                  value={overrideEffort}
                  disabled={busy || !overrideProvider}
                  onChange={(event) => setOverrideEffort(event.target.value as '' | 'low' | 'medium' | 'high' | 'max')}
                >
                  <option value="">默认</option>
                  <option value="low">低</option>
                  {!deepSeek && <option value="medium">中</option>}
                  <option value="high">高</option>
                  {deepSeek && <option value="max">最高</option>}
                </select>
              </div>
            </div>
            <small className="hint">讨论者实例化时使用该模型；选“使用运行默认”即不覆盖（编辑时清空可移除覆盖）。</small>
          </fieldset>
          <div className="field">
            <label htmlFor="role-prompt">提示词（可选）</label>
            <textarea
              id="role-prompt"
              rows={5}
              maxLength={8000}
              value={prompt}
              disabled={busy}
              placeholder="角色行为提示词；不包含权限配置，权限由服务端按岗位与阶段计算。"
              onChange={(event) => setPrompt(event.target.value)}
            />
            <small className="hint">修改提示词会生成新的模板修订；已有运行继续使用创建时的修订。</small>
          </div>
          {library.data && <>
            <p className="hint">角色被选入讨论后，每次发言加载所选技能。模型可按需调用勾选的工具，结果会发送给模型。</p>
            <Choices title="Skills 技能" ids={skillIds} set={setSkills} options={library.data.skills.map(s => ({ id: s.id, label: s.name, detail: s.body }))}/>
            <Choices title="MCP 只读工具" ids={mcpToolIds} set={setTools} options={library.data.services.flatMap(s => s.tools.map(t => ({ id: t.id, label: s.name + ' / ' + t.name, detail: t.description })))}/>
          </>}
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
