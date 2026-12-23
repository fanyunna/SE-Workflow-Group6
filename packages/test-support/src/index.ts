/**
 * @se-workflow/test-support 公开出口：确定性测试替身与夹具。
 *
 * 仅用于测试与本地演练，不进入生产服务端路径：
 * - FakeLlmAdapter / createFakeProvider：按脚本回放模型流（文本分块、工具调用、失败/重试、usage、中止）；
 * - validRequirementsMarkdown / validDesignMarkdown / validTaskMarkdown：满足产物模板必填章节与编号约束的文档夹具；
 * - makeTempDir / removeTempDir / makeTempGitRepo：只落在系统临时目录的目录与 Git 仓库夹具；
 * - sanitize / sanitizePreview：脱敏辅助（密钥、Bearer、sk-* 等）。
 *
 * 依赖：@se-workflow/contracts（类型）、@se-workflow/llm（脱敏规则）、isomorphic-git（本地仓库夹具）。
 * 不导入 @se-workflow/agents，避免与业务包形成耦合或循环依赖。
 */
export {
  FakeLlmAdapter,
  createFakeProvider,
  trailingToolName,
  type FakeFailure,
  type FakeFallback,
  type FakeLlmAdapterOptions,
  type FakeProvider,
  type FakeRequestRecord,
  type FakeResponse,
  type FakeStep,
  type FakeToolCallSpec,
  type FakeUsageSpec,
  type FakeWhen,
} from './fake-adapter.js'
export {
  validDesignMarkdown,
  validRequirementsMarkdown,
  validTaskMarkdown,
  type DesignFixtureInput,
  type RequirementsFixtureDecision,
  type RequirementsFixtureInput,
  type RequirementsFixtureRequirement,
  type TaskFixtureInput,
  type TaskFixtureTask,
} from './fixtures.js'
export {
  makeTempDir,
  makeTempGitRepo,
  removeTempDir,
  type MakeTempGitRepoOptions,
} from './fs.js'
export { sanitize, sanitizePreview } from './sanitize.js'
