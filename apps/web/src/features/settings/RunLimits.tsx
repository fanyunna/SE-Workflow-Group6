import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DEFAULT_RUN_LIMITS, runLimitsSchema, type RunLimits, type SettingsView } from '@se-workflow/contracts'
import { apiGet, apiPatch } from '../../transport/api.js'

const queryKey = ['settings'] as const

export function useLimitDraft() {
  const query = useQuery({ queryKey, queryFn: () => apiGet<SettingsView>('/settings') })
  const defaults = runLimitsSchema.safeParse(query.data?.values['run.limits']).data ?? DEFAULT_RUN_LIMITS
  const [draft, setDraft] = useState<Partial<Record<keyof RunLimits, string>>>({})
  const overrides = {
    ...(draft.maxTopics !== undefined && { maxTopics: Number(draft.maxTopics) }),
    ...(draft.maxSubAgents !== undefined && { maxSubAgents: Number(draft.maxSubAgents) }),
  }
  const values = { ...defaults, ...overrides }
  return {
    query, overrides, values, valid: runLimitsSchema.safeParse(values).success,
    changed: values.maxTopics !== defaults.maxTopics || values.maxSubAgents !== defaults.maxSubAgents,
    value: (key: keyof RunLimits) => draft[key] ?? String(defaults[key]),
    change: (key: keyof RunLimits, value: string) => setDraft(prev => ({ ...prev, [key]: value })),
    reset: () => setDraft({}),
  }
}

export function LimitFields({ draft, disabled, onEdit }: {
  draft: ReturnType<typeof useLimitDraft>
  disabled: boolean
  onEdit?: () => void
}) {
  return (
    <div className="field-row">
      {draft.query.isError && <p role="alert">默认限制读取失败，未修改的项目以服务端设置为准。</p>}
      {([
        ['maxTopics', '最大议题数', 10, '每次议程单独计算，复议时重新计数。'],
        ['maxSubAgents', '最大子 Agent 数', 40, '每次运行累计计算，达到上限后复用执行者。'],
      ] as const).map(([key, label, max, hint]) => (
        <div className="field" key={key}>
          <label htmlFor={key}>{label}</label>
          <input id={key} type="number" required min={1} max={max} step={1} inputMode="numeric"
            disabled={disabled} value={draft.value(key)}
            aria-describedby={key + '-hint'}
            onChange={event => { onEdit?.(); draft.change(key, event.target.value) }} />
          <small className="hint" id={key + '-hint'}>1～{max}，{hint}</small>
        </div>
      ))}
    </div>
  )
}

export function RunLimitsSection() {
  const draft = useLimitDraft()
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: (limits: RunLimits) => apiPatch<SettingsView>('/settings/run-limits', limits),
    onSuccess(data) {
      client.setQueryData(queryKey, data)
      draft.reset()
    },
  })
  if (draft.query.error) return <p role="alert">{draft.query.error.message}</p>
  if (!draft.query.data) return <p role="status">正在读取运行限制…</p>
  return (
    <section className="settings-section" aria-label="运行限制">
      <h2>新运行的默认限制</h2>
      <p className="hint">工作台可单独调整本次运行。已创建的运行继续使用原设置。</p>
      <LimitFields draft={draft} disabled={save.isPending} onEdit={save.reset} />
      {!draft.valid && <p role="alert">请输入范围内的整数。</p>}
      <button className="btn primary" disabled={!draft.valid || !draft.changed || save.isPending}
        onClick={() => save.mutate(draft.values)}>保存运行限制</button>
      {save.isSuccess && <p role="status">运行限制已保存</p>}
      {save.error && <p role="alert">{save.error.message}</p>}
    </section>
  )
}
