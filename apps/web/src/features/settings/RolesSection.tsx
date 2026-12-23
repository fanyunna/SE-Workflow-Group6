import { useState } from 'react'
import type { FormEvent } from 'react'
import type { RoleTemplateView } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { Modal } from '../../components/Modal.js'
import { ROLE_ORIGIN_TITLES } from '../../app/format.js'
import { useCreateRole, useUpdateRole } from '../../transport/mutations.js'
import { useRoles } from '../../transport/queries.js'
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
  const rolesQuery = useRoles()
  const createRole = useCreateRole()
  const updateRole = useUpdateRole()
  const showToast = useAppStore((s) => s.showToast)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<RoleTemplateView | null>(null)
  const [name, setName] = useState('')
  const [responsibility, setResponsibility] = useState('')
  const [focusText, setFocusText] = useState('')
  const [prompt, setPrompt] = useState('')
  const [validation, setValidation] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const busy = createRole.isPending || updateRole.isPending

  const openCreate = () => {
    setEditing(null)
    setName('')
    setResponsibility('')
    setFocusText('')
    setPrompt('')
    setValidation(null)
    setError(null)
    setFormOpen(true)
  }
  const openEdit = (role: RoleTemplateView) => {
    setEditing(role)
    setName(role.name)
    setResponsibility(role.responsibility)
    setFocusText((role.focus ?? []).join('、'))
    setPrompt(role.prompt ?? '')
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
    setValidation(null)
    setError(null)
    if (editing) {
      updateRole.mutate(
        {
          templateId: editing.templateId,
          name: trimmedName,
          responsibility: trimmedResponsibility,
          focus,
          prompt: prompt.trim(),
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
          ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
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
          <p className="hint">
            内置模板只读；用户模板的修改会生成新修订，不影响进行中的运行；运行内临时角色在运行结束后不再出现。主持人按议题邀请成员。
          </p>
        </div>
        <button type="button" className="btn primary" onClick={openCreate}>
          <Icon name="plus" />
          <span>新建用户模板</span>
        </button>
      </div>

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
                <code className="hint">{role.templateId}</code>
              </div>
              {role.origin === 'user' ? (
                <button type="button" className="btn sm" onClick={() => openEdit(role)} aria-label={`编辑角色模板 ${role.name}`}>
                  <Icon name="edit" />
                  <span>编辑</span>
                </button>
              ) : (
                <span className="hint">
                  <Icon name="lock" /> {role.origin === 'builtin' ? '内置只读' : '运行内临时角色只读'}
                </span>
              )}
            </div>
            <p className="role-resp">
              <b>职责：</b>
              {role.responsibility}
            </p>
            {(role.focus ?? []).length > 0 ? (
              <div className="row wrap role-focus">
                <span className="hint">关注点：</span>
                {(role.focus ?? []).map((item, index) => (
                  <span key={`${item}-${index}`} className="tag tone-muted inline-tag">
                    {item}
                  </span>
                ))}
              </div>
            ) : null}
            {role.modelRef ? (
              <p className="hint">
                模型：{role.modelRef.providerId}/{role.modelRef.modelId}
                {role.modelRef.effort ? ` · 思考强度 ${role.modelRef.effort}` : ''}
              </p>
            ) : null}
            {role.prompt ? (
              <details className="role-prompt">
                <summary>提示词（{role.prompt.length} 字符）</summary>
                <pre>{role.prompt}</pre>
              </details>
            ) : null}
            {role.description ? <p className="hint">{role.description}</p> : null}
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
        <form id="role-form" className="form-stack" onSubmit={submit} noValidate>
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
            <small className="hint">已识别 {parseFocusText(focusText).length} 项关注点（每项最多 120 字符）。</small>
          </div>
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
