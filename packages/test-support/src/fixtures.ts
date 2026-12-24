/**
 * 文档产物夹具构造器：生成满足 docs/templates/artifacts.md 必填章节与编号约束的
 * requirements.md / design.md / task.md 文本，供集成测试通过 publish_artifact 发布。
 *
 * 编号约定（与设计文档示例一致）：REQ-01、AC-01、DEC-01、DES-01、T-01，两位数字。
 * 默认内容是“实验室预约系统”的完整示例；所有字段都可用入参覆盖。
 * 返回值为纯字符串、确定性输出（不含时间戳/随机数），可直接用于快照断言。
 */

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 把 `string` 入参统一成 `{ project }` 覆盖对象。 */
function normalizeStringInput<T extends { project?: string }>(input: T | string | undefined): T {
  if (typeof input === 'string') return { project: input } as T
  return (input ?? {}) as T
}

// ── requirements.md ──────────────────────────────────────────────────────────

export interface RequirementsFixtureRequirement {
  /** 缺省按顺序生成 REQ-01、REQ-02… */
  id?: string
  title: string
  /** 触发、输入、规则、输出、失败反馈的综合描述；缺省使用通用模板。 */
  detail?: string
  /** 验收条件；缺省使用通用模板。 */
  acceptance?: string
  /** 依据的用户决定编号（如 DEC-01）；缺省不写依据行。 */
  decision?: string
}

export interface RequirementsFixtureDecision {
  /** 缺省按顺序生成 DEC-01、DEC-02… */
  id?: string
  statement: string
}

export interface RequirementsFixtureInput {
  project?: string
  /** 文档标题；缺省 `需求规格：<project>`。 */
  title?: string
  version?: string
  /** 对应确认方案。 */
  proposal?: string
  changeSummary?: string
  previousVersion?: string
  requirements?: RequirementsFixtureRequirement[]
  decisions?: RequirementsFixtureDecision[]
}

interface NormalizedRequirement {
  id: string
  title: string
  detail: string
  acceptance: string
  decision?: string
}

const DEFAULT_REQUIREMENTS: RequirementsFixtureRequirement[] = [
  {
    title: '提交预约申请',
    detail: '用户选择设备、日期、时段与用途后提交预约申请，系统生成待审批记录。',
    acceptance: '提交成功后，“我的预约”中出现一条待审批记录，且包含设备、日期、时段与用途。',
    decision: 'DEC-01',
  },
  {
    title: '管理员审批预约',
    detail: '管理员对待审批申请执行通过或拒绝；同一设备同一时段只允许存在一条已批准记录，冲突时拒绝本次批准。',
    acceptance: '两条待审批申请竞争同一设备同一时段时，先获批的一条生效；后一条收到 409 冲突提示且原申请保留。',
    decision: 'DEC-01',
  },
  {
    title: '冲突提示与恢复',
    detail: '审批冲突或查询到已占用时段时，系统展示已批准记录并保留原申请，用户可重新选择时段再次提交。',
    acceptance: '冲突提示中可见已批准记录的设备、日期与时段，原申请状态仍为待审批且可重新提交。',
    decision: 'DEC-02',
  },
]

const DEFAULT_DECISIONS: RequirementsFixtureDecision[] = [
  { statement: '同一设备同一时段只允许一条已批准记录。' },
  { statement: '发生冲突时保留原申请并给出提示，不自动改期，也不静默覆盖已有批准。' },
]

function normalizeRequirement(item: RequirementsFixtureRequirement, index: number): NormalizedRequirement {
  const id = (item.id ?? `REQ-${pad2(index + 1)}`).trim()
  return {
    id,
    title: item.title,
    detail: item.detail ?? '按输入完成对应业务动作，并在失败时返回可读错误与下一步提示。',
    acceptance: item.acceptance ?? `与 ${id} 对应的可观察行为可在界面或接口返回中验证。`,
    ...(item.decision !== undefined ? { decision: item.decision } : {}),
  }
}

/** 生成合法的 requirements.md 文本（必填章节：文档信息…决策与附录）。 */
export function validRequirementsMarkdown(input?: RequirementsFixtureInput | string): string {
  const options = normalizeStringInput<RequirementsFixtureInput>(input)
  const project = options.project ?? '实验室预约系统'
  const title = options.title ?? `需求规格：${project}`
  const version = options.version ?? 'requirements-v1'
  const proposal = options.proposal ?? '方案 A：本地预约与审批（已确认）'
  const changeSummary = options.changeSummary ?? '初版：确认预约、审批与冲突提示范围'
  const previousVersion = options.previousVersion ?? '无（首版）'

  const requirements = (options.requirements ?? DEFAULT_REQUIREMENTS).map(normalizeRequirement)
  const decisions = (options.decisions ?? DEFAULT_DECISIONS).map((item, index) => ({
    id: (item.id ?? `DEC-${pad2(index + 1)}`).trim(),
    statement: item.statement,
  }))

  const requirementSections = requirements
    .map((requirement, index) => {
      const acceptanceId = `AC-${pad2(index + 1)}`
      const decisionLine = requirement.decision !== undefined ? `\n- 依据：${requirement.decision}` : ''
      return [
        `### ${requirement.id} ${requirement.title}`,
        '',
        `- 触发：用户或管理员在对应页面发起“${requirement.title}”操作。`,
        `- 输入：${requirement.detail}`,
        '- 规则：校验必填项与对象归属；资源冲突时先核对已有批准记录，不覆盖既有结果。',
        `- 输出：成功时返回业务编号、状态与简短提示；可观察结果见 ${acceptanceId}。`,
        '- 失败反馈：返回带字段路径的错误码与可读提示，保留原申请并允许重试。' + decisionLine,
      ].join('\n')
    })
    .join('\n\n')

  const acceptanceSections = requirements
    .map((requirement, index) => {
      const acceptanceId = `AC-${pad2(index + 1)}`
      return [`### ${acceptanceId} ${requirement.title}的验收`, '', `- 关联需求：${requirement.id}`, `- 可观察条件：${requirement.acceptance}`].join(
        '\n',
      )
    })
    .join('\n\n')

  const decisionSections = decisions
    .map((decision, index) => {
      const related = requirements
        .filter((requirement) => requirement.decision === decision.id)
        .map((requirement) => requirement.id)
      const normalizedRelated = related.length > 0 ? related : [requirements[Math.min(index, requirements.length - 1)]?.id ?? requirements[0].id]
      return [`### ${decision.id} 用户决定`, '', `- 说明：${decision.statement}`, `- 影响需求：${normalizedRelated.join('、')}`].join('\n')
    })
    .join('\n\n')

  return [
    `# ${title}`,
    '',
    '## 文档信息',
    '',
    `- 项目：${project}`,
    `- 版本：${version}`,
    `- 对应确认方案：${proposal}`,
    `- 变更摘要：${changeSummary}`,
    `- 上版引用：${previousVersion}`,
    '',
    '## 背景与目标',
    '',
    '- 目标用户：需要预约实验室设备的学生与负责审批的设备管理员。',
    '- 当前问题：预约靠人工登记，同一时段容易被重复批准，冲突后缺少可追溯提示。',
    '- 成功条件：申请、审批、冲突提示形成闭环，同一设备同一时段至多一条已批准记录。',
    '- 明确不做：不提供移动端原生应用，不做跨校区的实时排班同步，不自动改期。',
    '',
    '## 角色与场景',
    '',
    '- 申请人：提交预约、查看本人申请状态，可重新提交被拒绝或冲突的申请。',
    '- 管理员：查看待审批列表、执行通过或拒绝、查看冲突与已批准记录。',
    '- 关键场景：首次预约、同一时段并发审批、拒绝后重新预约、时段冲突提示。',
    '- 前置条件：用户已登录且具备对应角色；设备目录已完成初始化。',
    '- 结束状态：申请处于待审批、已批准或已拒绝之一；冲突时保留原申请并展示已批准记录。',
    '',
    '## 业务流程',
    '',
    '- 主流程：申请人填写设备、日期、时段与用途并提交 → 系统生成待审批记录 → 管理员审批 → 结果通知申请人。',
    '- 备选分支：管理员拒绝时填写原因 → 申请人可修改后重新提交，产生新的申请记录。',
    '- 异常与恢复：并发批准发生冲突时返回 409 与冲突说明 → 前端展示已批准记录 → 保留原申请供用户重新选择时段。',
    '- 终止条件：申请被批准、被拒绝或被申请人撤销；设备被停用时不再接受新的申请。',
    '',
    '## 功能需求',
    '',
    requirementSections,
    '',
    '## 非功能需求',
    '',
    '- 性能：常见列表与提交请求在本地单用户环境下 1 秒内返回。',
    '- 兼容：支持桌面端 Chrome 与 Edge 最近两个大版本。',
    '- 安全：会话 Cookie 与 CSRF 头校验；日志、事件与错误消息不记录凭据或原始密钥。',
    '- 可访问性：全部操作可用键盘完成，焦点可见，表单错误与字段关联播报。',
    '- 明确限制：本地单用户应用，不承诺多实例并发写入；不做跨设备实时同步。',
    '',
    '## 数据与外部接口',
    '',
    '- 数据来源：用户在表单中提交的预约信息与管理员审批意见。',
    '- 必填项：设备、日期、时段、用途；审批时必填申请编号与审批结论。',
    '- 留存要求：申请与审批记录保留至运行结束；事件与审计记录随运行历史保留。',
    '- 对外依赖：仅使用用户确认的模型供应商与本机存储，不向第三方发送预约数据。',
    '- 失败策略：校验失败返回字段错误；资源冲突返回 409 并保留原记录；外部依赖不可用时暂停并提示，不虚构结果。',
    '',
    '## 验收标准',
    '',
    acceptanceSections,
    '',
    '## 决策与附录',
    '',
    decisionSections,
    '',
    '### 术语与限制',
    '',
    '- 时段：以半小时为最小粒度的连续时间区间。',
    '- 尚存限制：冲突提示仅覆盖同一设备同一时段，不处理跨设备的人员冲突。',
    '',
  ].join('\n')
}

// ── design.md ────────────────────────────────────────────────────────────────

export interface DesignFixtureInput {
  project?: string
  title?: string
  version?: string
  requirementsVersion?: string
  /** 技术选型描述；缺省 TypeScript 全栈 + SQLite + React。 */
  technology?: string
}

/** 生成合法的 design.md 文本（必填章节：设计目标和上游版本…版本附录；DES 与 REQ 关联）。 */
export function validDesignMarkdown(input?: DesignFixtureInput | string): string {
  const options = normalizeStringInput<DesignFixtureInput>(input)
  const project = options.project ?? '实验室预约系统'
  const title = options.title ?? `设计规格：${project}`
  const version = options.version ?? 'design-v1'
  const requirementsVersion = options.requirementsVersion ?? 'requirements-v1'
  const technology = options.technology ?? 'TypeScript 全栈（Node 服务端 + React 前端）与 SQLite 持久化'

  return [
    `# ${title}`,
    '',
    '## 设计目标和上游版本',
    '',
    `- 上游需求版本：${requirementsVersion}（覆盖 REQ-01、REQ-02、REQ-03）。`,
    `- 技术选型：${technology}。`,
    '- 设计目标：以最小模块边界实现预约受理、并发审批的唯一批准约束与冲突提示恢复。',
    '- 约束与限制：本地单用户、单进程部署；不引入外部消息队列；不自动提交用户仓库。',
    '',
    '## 系统结构',
    '',
    '- 组件边界：Web 前端负责表单与审批界面；API 服务负责校验、事务与事件；存储层负责预约与审批记录。',
    '- 部署位置：单机单进程，前端静态资源由同一服务托管，数据库为本地 SQLite 文件。',
    '- 数据流：前端表单 → `POST /api/bookings` → 预约服务校验 → 事务写入 `bookings` 与事件 → 返回申请编号。',
    '- 异常隔离：预约受理、审批与通知各自捕获错误并转为可读错误码；通知失败不回滚已提交的批准结果。',
    '',
    '## 页面与操作',
    '',
    '- `/booking` 预约表单：展示设备选择、日期、时段与用途；提交按钮在必填项完整时可用；提交中禁用并显示加载态；空数据时展示引导文案；失败时保留输入并标出字段错误。',
    '- `/admin/approvals` 审批列表：展示待审批申请与审批按钮；冲突时展示已批准记录与重新选择时段的入口；空列表展示“暂无待审批申请”。',
    '- `/my-bookings` 我的预约：展示本人申请及状态；失败时提供重试按钮。',
    '- 全局错误恢复：网络失败或 409 冲突时保留用户输入，给出可执行提示，不自动重试写操作。',
    '',
    '## 业务模块',
    '',
    '### DES-01 预约受理模块',
    '',
    '- 输入：设备、日期、时段、用途与申请人身份。',
    '- 输出：待审批申请记录与申请编号。',
    '- 职责：校验必填项与时段合法性，写入申请并登记事件，不判断最终是否获批。',
    '',
    '### DES-02 审批与冲突模块',
    '',
    '- 输入：申请编号、审批结论与审批意见。',
    '- 输出：申请状态更新结果；冲突时返回 409 与已批准记录。',
    '- 职责：在同一事务内校验“同一设备同一时段仅一条已批准记录”，保证并发批准只有一个成功。',
    '',
    '### DES-03 通知与恢复模块',
    '',
    '- 输入：申请状态变更事件与冲突结果。',
    '- 输出：申请人可见的提示与可重新提交的入口。',
    '- 职责：通知失败仅记录告警，不回滚审批结果；冲突后保留原申请，供用户重新选择时段。',
    '',
    '## API 与事件',
    '',
    '| 接口 | 参数 | 响应 | 错误码 | 权限 | 幂等键 |',
    '|---|---|---|---|---|---|',
    '| `POST /api/bookings` | 设备、日期、时段、用途 | 201 + 申请编号与状态 | VALIDATION_ERROR、TIME_CONFLICT | 申请人 | 支持 |',
    '| `POST /api/bookings/:id/approve` | 审批结论、审批意见 | 200 + 更新后状态 | VALIDATION_ERROR、TIME_CONFLICT、STALE_TASK | 管理员 | 支持 |',
    '| `GET /api/bookings?status=` | 状态筛选、分页 | 200 + 申请列表 | VALIDATION_ERROR | 申请人/管理员 | 不适用 |',
    '',
    '- 事件：`booking.created`、`booking.approved`、`booking.conflict` 与 `booking.notified`，均携带申请编号与设备时段信息。',
    '- 并发冲突以数据库唯一约束与事务兜底；接口返回的冲突提示包含已批准记录的申请编号。',
    '',
    '## 数据设计',
    '',
    '| 表 | 关键字段 | 唯一性/索引 | 说明 |',
    '|---|---|---|---|',
    '| `bookings` | id、device_id、slot、purpose、status、applicant_id | 主键 id；索引 (device_id, slot, status) | 申请与状态 |',
    '| `booking_approvals` | id、booking_id、decision、comment、decided_by | 唯一索引 (device_id, slot) WHERE status=approved | 审批结果与唯一批准约束 |',
    '| `notifications` | id、booking_id、kind、delivered_at | 索引 booking_id | 通知记录，失败不影响主事务 |',
    '',
    '- 事务：审批在单个事务内抢占 `(device_id, slot, status=approved)` 唯一键，冲突时返回 409 并回滚本次审批。',
    '- 迁移与恢复：启动时按版本执行迁移；未完成的审批事务整体回滚，已批准记录保持可查。',
    '',
    '## 核心时序',
    '',
    '1. 并发审批：两名管理员同时通过同一设备同一时段的不同申请 → 事务 A 先写入唯一键 → 事务 B 命中唯一约束 → 返回 409 与冲突说明 → 前端展示已批准记录并保留原申请。',
    '2. 状态转换：待审批 → 已批准 / 已拒绝；被拒绝或冲突的申请可重新提交为新申请，原记录状态不变。',
    '3. 失败路径：校验失败直接返回字段错误；通知失败记录告警不回滚审批；服务重启后按已提交事务恢复状态。',
    '',
    '## 安全与运维',
    '',
    '- 访问边界：会话 Cookie 与服务端角色校验；写接口校验 CSRF 头与幂等键。',
    '- 可观测性：记录请求编号、运行编号、错误码与耗时；日志与事件不写入凭据、原始密钥或完整模型请求体。',
    '- 配置与敏感数据：供应商密钥仅通过环境引用读取，不落盘、不回显；数据库文件位于本机数据目录。',
    '',
    '## 需求映射',
    '',
    '| 需求 | 设计 | 页面 | 接口 | 数据表 | 验收依据 |',
    '|---|---|---|---|---|---|',
    '| REQ-01 | DES-01 | /booking | POST /api/bookings | bookings | AC-01 |',
    '| REQ-02 | DES-02 | /admin/approvals | POST /api/bookings/:id/approve | bookings、booking_approvals | AC-02 |',
    '| REQ-03 | DES-03 | /my-bookings | GET /api/bookings?status= | bookings、notifications | AC-03 |',
    '',
    '## 版本附录',
    '',
    `- 版本：${version}；上游：${requirementsVersion}。`,
    '- 差异：本版暂不实现跨设备人员冲突检测，已在需求限制中注明。',
    '- 取舍：以数据库唯一约束保证并发审批唯一性，接受少量 409 重试成本。',
    '- 外部约定：模型供应商与存储路径由运行配置决定，设计不绑定具体供应商。',
    '',
  ].join('\n')
}

// ── task.md ──────────────────────────────────────────────────────────────────

export interface TaskFixtureTask {
  /** 缺省按顺序生成 T-01、T-02… */
  id?: string
  goal: string
  owner?: string
  dependsOn?: string[]
  writeScope?: string
  /** 依据与交接说明。 */
  handoff?: string
}

export interface TaskFixtureInput {
  project?: string
  title?: string
  graphVersion?: string
  requirementsVersion?: string
  designVersion?: string
  tasks?: TaskFixtureTask[]
}

interface NormalizedTask {
  id: string
  goal: string
  owner: string
  dependsOn: string[]
  writeScope: string
  handoff: string
}

const DEFAULT_TASKS: TaskFixtureTask[] = [
  {
    goal: '定义预约与冲突结果契约',
    owner: '契约 Agent',
    dependsOn: [],
    writeScope: 'src/shared/booking.ts',
    handoff: 'REQ-01、REQ-02、DES-01；提供类型定义与响应样例',
  },
  {
    goal: '实现预约受理与唯一批准',
    owner: '服务 Agent',
    dependsOn: ['T-01'],
    writeScope: 'src/server/booking/',
    handoff: 'REQ-01、REQ-02、DES-02；列出接口与迁移说明',
  },
  {
    goal: '实现预约页面与冲突提示',
    owner: '界面 Agent',
    dependsOn: ['T-01'],
    writeScope: 'src/web/calendar/',
    handoff: 'REQ-03、DES-03；列出交互与未解决事项',
  },
]

function normalizeTask(task: TaskFixtureTask, index: number): NormalizedTask {
  const id = (task.id ?? `T-${pad2(index + 1)}`).trim()
  return {
    id,
    goal: task.goal,
    owner: task.owner ?? '执行 Agent',
    dependsOn: task.dependsOn ?? [],
    writeScope: task.writeScope ?? `src/task-${pad2(index + 1)}/`,
    handoff: task.handoff ?? '完成后说明实际改动、验证证据与遗留事项',
  }
}

/** 生成合法的 task.md 文本（图版本、上游版本、依赖图、任务分工、资源范围、顺序与并行理由、交接、修复关联、限制）。 */
export function validTaskMarkdown(input?: TaskFixtureInput | string): string {
  const options = normalizeStringInput<TaskFixtureInput>(input)
  const project = options.project ?? '实验室预约系统'
  const title = options.title ?? `任务计划：${project}`
  const graphVersion = options.graphVersion ?? 'graph-v1'
  const requirementsVersion = options.requirementsVersion ?? 'requirements-v1'
  const designVersion = options.designVersion ?? 'design-v1'
  const tasks = (options.tasks ?? DEFAULT_TASKS).map(normalizeTask)

  const rows = tasks
    .map((task) => {
      const dependencies = task.dependsOn.length > 0 ? task.dependsOn.join('、') : '无'
      return `| ${task.id} | ${task.goal}（${task.owner}） | ${dependencies} | ${task.writeScope} | ${task.handoff} |`
    })
    .join('\n')

  const dependencyLines = tasks.flatMap((task) =>
    task.dependsOn.length > 0
      ? task.dependsOn.map((dependency) => `- ${dependency} → ${task.id}`)
      : [`- ${task.id} 无前置依赖，可最先开始`],
  )

  const scopeLines = tasks.map((task) => `- ${task.id}：${task.writeScope}`)
  const parallelTasks = tasks.filter((task) => task.dependsOn.length > 0)

  return [
    `# ${title}`,
    '',
    '> 任务状态以运行记录为准；本文件只描述任务图、分工、资源范围与交接约定。',
    '',
    '## 当前图版本与上游文档版本',
    '',
    `- 当前图版本：${graphVersion}`,
    `- 上游需求版本：${requirementsVersion}`,
    `- 上游设计版本：${designVersion}`,
    '',
    '## 执行目标',
    '',
    `- 按设计 ${designVersion} 交付预约受理、唯一批准与冲突提示恢复能力。`,
    '- 每个任务在声明的写入范围内完成改动，并提交可核对的交接说明。',
    '',
    '## 依赖图',
    '',
    ...dependencyLines,
    ...(parallelTasks.length > 1 ? ['- 仅依赖同一前置任务的任务之间无依赖关系，可并行执行。'] : []),
    '',
    '## 任务分工',
    '',
    '| ID | 目标与负责人 | 依赖 | 写入范围 | 依据及交接 |',
    '|---|---|---|---|---|',
    rows,
    '',
    '## 资源范围',
    '',
    ...scopeLines,
    '- 共享契约文件仅由声明了该路径的任务写入；其他任务只读，需要变更时先申请改派。',
    '',
    '## 顺序与并行理由',
    '',
    ...(tasks.length > 1
      ? ['- 先完成共享类型与响应样例，避免服务端与界面并行时对字段理解不一致。', '- 契约稳定后，服务端实现与界面实现写入范围不交叠，可并行推进。']
      : ['- 当前仅一个任务，无并行安排。']),
    '',
    '## 交接要求',
    '',
    '- 交接时列出实际改动路径、已运行的验证证据与未解决事项；未执行的验证不得写成已通过。',
    '- 发现共享接口缺失时先向编排器报告并申请修订，不自行扩大写入范围。',
    '- 修复任务须在“修复关联”中标注来源问题编号与对应的任务修订。',
    '',
    '## 修复关联',
    '',
    '- 当前无修复任务；后续修复任务以 FIX 编号登记，并关联来源审查问题编号与被修订的任务 ID。',
    '',
    '## 限制',
    '',
    '- 仅在本机单用户环境执行；不自动提交 Git，不修改依赖清单或锁文件。',
    '- 不执行超出任务写入范围的文件改动；命令执行须经审批。',
    '',
  ].join('\n')
}

export function isRequirementsFixtureInput(value: unknown): value is RequirementsFixtureInput {
  return isPlainObject(value)
}
