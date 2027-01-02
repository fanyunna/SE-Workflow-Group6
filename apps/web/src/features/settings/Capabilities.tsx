import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Library, McpTool } from '@se-workflow/contracts'
import { apiGet, apiPost } from '../../transport/api.js'
import './capabilities.css'

const key = ['role-library']
export function useLibrary() {
  return useQuery({ queryKey: key, queryFn: () => apiGet<Library>('/capabilities'), retry: false })
}
export function LibraryManager({ data }: { data: Library }) {
  const qc = useQueryClient()
  const [skill, setSkill] = useState('')
  const [body, setBody] = useState('')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [trusted, setTrusted] = useState(false)
  const [preview, setPreview] = useState<McpTool[]>()
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  async function submit(action: string, id?: string) {
    setPending(true)
    setMessage('')
    try {
      const payload = action === 'skill' ? { name: skill, body } : action === 'remove' ? { id } : { name, url, trusted }
      if (action === 'discover') {
        const res = await apiPost<{ tools: McpTool[] }>('/capabilities', { action, ...payload })
        setPreview(res.tools)
        setMessage('连接成功，发现 ' + res.tools.length + ' 个只读工具')
      } else {
        const result = await apiPost<Library>('/capabilities', { action, ...payload })
        qc.setQueryData(key, result)
        if (action === 'skill') { setSkill(''); setBody('') }
        if (action === 'connect') { setName(''); setUrl(''); setTrusted(false); setPreview(undefined) }
        setMessage(action === 'remove' ? '已移除' : '已保存，可在角色模板中勾选')
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '操作失败')
    } finally { setPending(false) }
  }
  function remove(id: string, warning: string) {
    if (window.confirm(warning)) void submit('remove', id)
  }
  return <details className="cap-library">
    <summary>管理技能与 MCP 服务 · {data.skills.length} 个技能 / {data.services.length} 个服务</summary>
    <fieldset disabled={pending} className="cap-columns">
      <div className="form-stack">
        <h3>技能库</h3>
        {data.skills.map(s => <details key={s.id}><summary>{s.name}</summary>
          <p className="cap-body">{s.body}</p>
          {s.id.length === 36 && <button className="btn" onClick={() => remove(s.id, '从技能库移除？已保存的角色仍保留技能快照。')}>移除技能</button>}
        </details>)}
        <label className="field">导入 SKILL.md
          <input type="file" accept=".md" onChange={async e => {
            const file = e.target.files?.[0]
            if (!file) return
            e.target.value = ''
            try {
              if (file.size > 24000) throw Error()
              const text = await file.text()
              if (text.length > 6000) throw Error()
              setBody(text)
              setSkill(text.match(/^(?:name:|#)\s+(.+)$/m)?.[1]?.trim().slice(0,60) ?? file.name.replace(/\.md$/i,''))
              setMessage('请检查正文，移除凭据后保存。附带脚本不会执行。')
            } catch { setMessage('无法导入，请选择 6000 字以内的 Markdown 文件') }
          }}/>
        </label>
        <label className="field">技能名称<input maxLength={60} value={skill} onChange={e => setSkill(e.target.value)}/></label>
        <label className="field">技能正文<textarea rows={5} placeholder="适用场景、步骤、输出格式和检查清单" maxLength={6000} value={body} onChange={e => setBody(e.target.value)}/></label>
        <button className="btn" disabled={!skill.trim() || !body.trim()} onClick={() => submit('skill')}>保存技能</button>
      </div>
      <div className="form-stack">
        <h3>本机 MCP 服务</h3>
        {data.services.map(s => <details key={s.id}><summary>{s.name} · {s.tools.length} 个工具</summary>
          <p>{s.url}</p>{s.tools.map(t => <p key={t.id}>{t.name} · {t.description}</p>)}
          <button className="btn" onClick={() => remove(s.id, '移除服务会立即撤销所有角色的后续调用。重新连接后需再次绑定。')}>移除服务</button>
        </details>)}
        <p className="hint">先独立启动受信任的 Streamable HTTP 服务。仅连接已隔离的只读数据源。只读声明无法阻止服务写入或联网，工具参数会传给服务，结果会发送给模型。</p>
        <label className="field">服务名称<input value={name} maxLength={60} onChange={e => setName(e.target.value)}/></label>
        <label className="field">服务地址<input value={url} placeholder="http://127.0.0.1:8765/mcp" onChange={e => { setUrl(e.target.value); setPreview(undefined); setTrusted(false) }}/></label>
        <button className="btn" disabled={!name.trim() || !url} onClick={() => submit('discover')}>测试连接并发现工具</button>
        {preview?.map(t => <p key={t.id}>{t.name} · {t.description}</p>)}
        <label><input type="checkbox" checked={trusted} onChange={e => setTrusted(e.target.checked)}/> 我已核实服务可信且只读</label>
        <button className="btn" disabled={!trusted || !preview?.length || !name.trim()} onClick={() => submit('connect')}>保存服务</button>
      </div>
    </fieldset>
    <p role="status">{pending ? '处理中…' : message}</p>
  </details>
}

export function Choices({ title, options, ids, set }: {
  title: string; options: { id: string; label: string; detail: string }[]; ids: string[]; set: (ids: string[]) => void
}) {
  const missing = ids.filter(id => !options.some(o => o.id === id))
  return <fieldset className="role-model-override cap-options">
    <legend>{title} · {ids.length} / 8</legend>
    {!options.length && <p className="hint">请先在角色模板页的「管理技能与 MCP 服务」中添加。</p>}
    {[...options, ...missing.map(id => ({ id, label: '已移出库 · ' + id, detail: '取消勾选以解除绑定。已撤销服务无法调用。' }))].map(o =>
      <div key={o.id}><label><input type="checkbox" aria-describedby={'cap-' + o.id} checked={ids.includes(o.id)} disabled={ids.length >= 8 && !ids.includes(o.id)}
        onChange={e => set(e.target.checked ? [...ids, o.id] : ids.filter(x => x !== o.id))}/>
        <span>{o.label}</span></label><small className="hint" id={'cap-' + o.id}>{o.detail}</small>
      </div>)}
  </fieldset>
}
