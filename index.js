/**
 * dsh-memory-bank — the memory-bank skill as a DeepSeek Harness bundle.
 *
 * Two things a copied SKILL.md directory cannot promise:
 *
 *   1. Skill delivery that does not depend on install paths. The skill is registered at
 *      runtime through `ctx.inject(['skills'])`, so the protocol is present because the
 *      plugin is loaded, not because a skills directory happened to be right.
 *   2. Deterministic bookkeeping. Auditing a memory bank against the skill's appendix-A
 *      budgets, scaffolding the six entries, and assembling the session-start digest are
 *      exact operations a model should not have to re-derive by counting lines by hand.
 *
 * The three tools only read and scaffold; file CONTENT is still written with the normal
 * read/edit/write tools, as the skill says. Zero dependencies, no build step: plain ESM,
 * node: builtins only.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Cordis plugin name for loader diagnostics. */
export const name = 'memory-bank'

/**
 * `tools` is the only hard dependency. `skills` and `workingDirectory` are picked up
 * reactively in apply(), so a profile without a skill registry still gets the tools, and
 * a late-mounting working-directory service still redirects relative paths.
 */
export const inject = ['tools']

/** Where the memory bank lives, relative to the session's working directory by default. */
const DEFAULT_DIRECTORY = 'memory-bank'

/** Appendix A of the skill, as code defaults. A row's config overrides any of them. */
const DEFAULT_BUDGETS = Object.freeze({
  projectContextLines: 100,
  architectureLines: 150,
  tasksLines: 60,
  acceptedAdrs: 15,
  changelogSections: 10,
  changelogLines: 200,
})

/**
 * The five markdown entries. `budgetKey` names the config budget that governs the file;
 * `unit` says what is counted. `archive/` is separate: it is a directory, never read.
 */
const FILE_SPECS = [
  { file: 'project-context.md', budgetKey: 'projectContextLines', unit: 'lines' },
  { file: 'architecture.md', budgetKey: 'architectureLines', unit: 'lines' },
  { file: 'decisions.md', budgetKey: 'acceptedAdrs', unit: 'ADRs' },
  { file: 'tasks.md', budgetKey: 'tasksLines', unit: 'lines' },
  { file: 'changelog.md', budgetKey: 'changelogSections', unit: 'sections' },
]

/** Tool output shape shared by all three tools: a short report plus the structured data. */
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'Whether the operation could be performed.' },
    report: { type: 'string', description: 'Compact human-readable text for the model to act on.' },
    data: { type: 'object', additionalProperties: true, description: 'Structured result.' },
  },
  required: ['ok', 'report'],
  additionalProperties: true,
}

const DIRECTORY_PROPERTY = {
  type: 'string',
  description: 'memory-bank directory. A leading ~ expands to the home directory; a relative path resolves against the session working directory. Defaults to the configured "memory-bank".',
}

const DIRECTORY_PARAMETERS = {
  type: 'object',
  properties: { directory: DIRECTORY_PROPERTY },
  additionalProperties: false,
}

const INIT_PARAMETERS = {
  type: 'object',
  properties: {
    directory: DIRECTORY_PROPERTY,
    title: { type: 'string', description: 'Project name written into project-context.md. Defaults to the name of the directory that contains the memory bank.' },
  },
  additionalProperties: false,
}

const TOOL_OUTPUT = {
  schema: OUTPUT_SCHEMA,
  render: (_args, value) => [{ type: 'text', text: value.report }],
}

/** The runtime skill's registration metadata; the body is SKILL_TEXT below. */
const SKILL_DESCRIPTION = 'Maintain persistent project context across coding sessions: a budgeted memory-bank/ directory (project context, architecture, decisions as ADRs, tasks, changelog) with deterministic audit, scaffolding and session-start restore tools. Use at session start, after major changes, and when the bank is missing, stale or over budget.'
const SKILL_WHEN_TO_USE = 'Starting a coding session (restore project context), initializing a project that has no memory-bank/ yet, checking or fixing memory-bank budgets and compaction triggers, and recording decisions, tasks and session changelog entries.'

/**
 * The skill body, shipped in-package and registered at runtime. It keeps the substance of
 * the standalone memory-bank skill (when to use, responsibilities, file structures and
 * budgets, init/session-start/during/end procedures, self-check, common mistakes,
 * compaction triggers and procedure, update rules) and swaps its "how to run" guidance
 * for the three plugin tools. Kept to roughly 180 lines so it stays cheap to load.
 */
const SKILL_TEXT = `# memory-bank：跨会话项目记忆（插件版）

memory-bank 与代码同仓库，保存项目的**当前状态**与**仍然约束未来工作的决策理由**。
它不是完整历史（历史在 git 里），而是"下次开工前 5 分钟能读完的上下文"。

本 skill 由 dsh-memory-bank 插件在运行时注册，插件加载即可用，不依赖任何 skills 目录。
配套三个确定性工具（用法见第 3 节）：memory_bank_status、memory_bank_init、memory_bank_restore。
文件内容本身仍用普通的 read/edit/write 工具维护。

> 如果你在磁盘上还有一份独立的 memory-bank skill 文件副本（例如 ~/.dsh/skills/memory-bank/SKILL.md），
> 请删除它：它与本插件注册的 skill 同名，会造成重复注册和提示冲突。插件版是唯一入口。

## 0. 何时使用 / 不使用

| 该用 | 不该用 |
|---|---|
| 会话开始恢复上下文 | 单次会话、无后续（不留痕） |
| 项目初始化 / 架构有较大变更后 | 记录单次 bug 修复细节（git 负责） |
| memory-bank 超预算、变陈旧、需压缩 | 记录日常实现步骤、临时 workaround |
| 产生"会约束后续工作"的决策（选型、放弃某方案） | 记录文件改动清单 |

成本提示：快照 ≤100/150 行；维护成本主要来自"乱记"，不是"记不够"。

## 1. 职责范围（做什么 / 不做什么）

| 做 | 不做 |
|---|---|
| 定义 6 个记忆文件的结构与更新语义 | 改代码、跑测试、做验收 |
| 文件预算、压缩触发、归档策略、安全规则 | 记录每次实现细节与文件清单 |
| 会话开始/期间/结束的读写流程 | 自动提交 git、替用户决定版本策略 |
| ADR 的 Status 语义（Accepted/Superseded） | 维护 CI/部署配置 |

## 2. 文件结构与预算

    memory-bank/
    ├── project-context.md   状态 · ≤100 行 · 身份/技术栈/约定/环境变量/关键约束
    ├── architecture.md      状态 · ≤150 行 · 拓扑/目录/组件/数据流/API/外部服务
    ├── decisions.md         日志 · ≤15 个 Accepted ADR（含 Status 与备选方案）
    ├── tasks.md             状态 · ≤60 行 · Blocked/In Progress/Planned/Completed/Backlog
    ├── changelog.md         日志 · ≤10 个日期段 / ≤200 行 · 每次会话一条
    └── archive/             折叠历史 · 会话开始永不读

两类语义：**状态文件重写成当前快照**（删除过期条目是必须动作，不能新旧并存）；
**日志文件追加后折叠**（旧的压成周期摘要）。

| 文件 | 预算 | 计量 |
|---|---|---|
| project-context.md | ≤100 行 | 行数 |
| architecture.md | ≤150 行 | 行数 |
| decisions.md | ≤15 个 Accepted ADR | ## ADR- 段数 |
| tasks.md | ≤60 行；Completed 会话开始后为空 | 行数 |
| changelog.md | ≤10 个日期段 / ≤200 行 | ## 日期标题数 |

## 3. 三个工具怎么用（替代手工流程）

| 场景 | 用什么 |
|---|---|
| 会话开始恢复上下文 | memory_bank_restore：project-context 全文、architecture 全文、tasks 去掉 Completed、decisions 的 Accepted 全文 + Superseded 一行存根；不读 changelog 正文与 archive/；附预算页脚和全部 TODO: verify 命中 |
| 预算 / 压缩触发检查 | memory_bank_status：逐文件行数、预算、超出行数，ADR/changelog/任务/verify 指标，以及 6 条机械触发条件。**不要手工逐文件数行** |
| 首次初始化 / 缺文件 | memory_bank_init：幂等创建 5 个 md + archive/，**绝不覆盖**已有文件；title 填项目名 |
| 改文件内容 | 先 read，再 edit/write。状态文件整体重写为当前快照，日志文件追加后折叠 |

三个工具默认操作插件配置的目录（默认 memory-bank，相对会话工作目录解析；~ 展开为 home，
也接受绝对路径）。项目在别处时传 directory 参数。init 只创建缺失项，restore/status 只读。
memory_bank_status 报 ok:false 且提示 run memory_bank_init 时，说明目录或关键文件缺失。

## 4. 会话开始

1. 调 memory_bank_restore（一次拿到会话开始该读的全部内容，不必自己逐个文件读）。
2. 读它的预算页脚与 TODO: verify 清单。
3. 若 memory_bank_status 报出压缩触发：先提议压缩（哪个文件、哪条触发、计划动作），
   用户确认破坏性动作后，一次只压一个文件（见附录 A）。
4. 清空 tasks.md 的 Completed（痕迹已在 changelog/git）；把 TODO: verify 报给用户。
5. 用 3–5 行总结当前状态再开工。

## 5. 会话期间（按事件更新）

| 发生什么 | 更新 |
|---|---|
| 新功能/修复完成 | tasks.md 标记完成（只保留当前状态，完成后进 Completed） |
| 重构（改名/挪目录） | architecture.md 重写相关段，**删除**已不存在条目 |
| 依赖增删升级 | project-context.md 技术栈表增删行 |
| 关键决策 / 决策被推翻 | decisions.md 新 ADR；旧 ADR **同一次编辑**标 Superseded by |
| 模块/服务/依赖下线 | architecture.md 删对应行；影响栈则改 context |
| 新任务 | tasks.md（Planned/Backlog） |
| 环境变量/外部服务变化 | project-context.md / architecture.md 对应表 |

## 6. 会话结束

1. 未完成的 In Progress 回退到 Planned 或加状态说明。
2. 写**一条** changelog.md（Added/Changed/Fixed/Removed），按日期标题分段。
3. 完成里程碑或架构迁移 → 提议一次压缩。
4. 与用户确认 memory-bank 反映当前状态。

## 7. 自检清单

- [ ] 6 个文件齐全，命名与第 2 节一致
- [ ] 状态文件是当前快照（无已废弃条目、无新旧并存）
- [ ] decisions.md 中每个 ADR 有 Status；被取代的已同次编辑标 Superseded
- [ ] 各文件未超预算；Completed 已清空（memory_bank_status 无 completed-residue 触发）
- [ ] TODO: verify 数量与内容已向用户报告
- [ ] 本次会话写了恰好一条 changelog
- [ ] 未自动执行任何 git 命令

## 8. 常见错误

| 错误 | 后果 | 纠正 |
|---|---|---|
| 把 changelog 写进每次开工 | 上下文被历史淹没 | changelog 会话开始不读（restore 已自动排除正文） |
| 状态文件只追加 | 越读越长、旧事实误导 | 重写为当前快照 |
| 不标 Superseded | 废弃决策被当现行约束 | 新 ADR 同一次编辑标旧 ADR |
| 一次压 5 个文件 | 吃掉整个会话 | 一次一个文件 |
| 无证据删除 | 丢掉仍有效约束 | 只删可证实的，其余标 verify |
| 自动 git commit | 越权、历史被污染 | 提交由用户决定 |
| 记录实现细节 | 膨胀且无人读 | 只记"未来会话需要"的 |

## 附录 A：预算与压缩（memory_bank_status 会机器检查这些）

**触发压缩（6 条机械条件）**：用户要求 / 残留 Completed / 任一文件超预算 /
有 Superseded 待折或两个 Accepted 互相矛盾 / 完成里程碑 / changelog ≥10 段。

**压缩程序**：① 提议（哪个文件、哪条触发、计划动作）→ **用户确认**（破坏性）；
② 一次只压一个文件；③ 每条按证据分类（当前 / 重要历史 / 可证实废弃 / 重复合并）；
④ 执行（删可证伪条目、折历史、原文进 archive、合并重复、不能确认的标 TODO: verify 保留）；
⑤ 报告（删/折/归档/标记 + 未决 verify）。

**归档**：仓库在 git 内 → git 即归档（不重复建 archive）；不在 git → 折叠原文**必须先**
移入 archive/ 再删；archive/ 永不参与压缩、会话开始不读。

**安全规则**：只删可证实的废弃；不确定的留标记；破坏性写入先确认；
Key Constraints 与已验证的 Accepted ADR 不经逐项确认不动；交叉链接不算重复；
折叠摘要保留日期；每次压缩出报告。

## 附录 B：更新规则

- **先过滤再写**：只写"未来会话需要"的；优先覆盖当前事实而非追加历史。
- **尊重预算**：到线就压缩，不是写得更紧凑继续加。
- **状态重写、日志折叠**：绝不把被取代的内容与当前内容并列。
- **准确优先**：不确定写 <!-- TODO: verify: 问题 -->，不猜。
- **不重复**：一个事实只住一个文件，交叉引用用相对链接。
- **提交是用户的决定**：可以版本控制，但绝不自动 git add/commit/push；
  memory-bank 在 git 外时不对它跑 git 命令。
`

/** Read a config string, ignoring blank/absent values. */
function configString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** Read a config positive integer, falling back to the protocol default. */
function configPositive(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

/** Wire the three tools and the runtime skill into the plugin context. */
export function apply(ctx, config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const settings = {
    directory: configString(raw.directory) ?? DEFAULT_DIRECTORY,
    projectContextLines: configPositive(raw.projectContextLines, DEFAULT_BUDGETS.projectContextLines),
    architectureLines: configPositive(raw.architectureLines, DEFAULT_BUDGETS.architectureLines),
    tasksLines: configPositive(raw.tasksLines, DEFAULT_BUDGETS.tasksLines),
    acceptedAdrs: configPositive(raw.acceptedAdrs, DEFAULT_BUDGETS.acceptedAdrs),
    changelogSections: configPositive(raw.changelogSections, DEFAULT_BUDGETS.changelogSections),
    changelogLines: configPositive(raw.changelogLines, DEFAULT_BUDGETS.changelogLines),
    registerSkill: raw.registerSkill !== false,
    registerTools: raw.registerTools !== false,
  }

  // dsh resolves a relative path against the calling SESSION's working directory, which
  // the working_directory tool can move away from the process's own cwd. The service is
  // optional and may mount late, so it is picked up reactively and never required.
  let workingDirectory
  ctx.inject(['workingDirectory'], (inner) => {
    inner.effect(() => {
      const service = inner.workingDirectory
      workingDirectory = service
      return () => {
        if (workingDirectory === service) workingDirectory = undefined
      }
    })
  })

  const sessionCwd = (exec) => {
    try {
      const session = exec?.agent?.session
      const moved = workingDirectory?.get?.(session)
      const dir = typeof moved === 'string' && isAbsolute(moved) ? moved : session?.header?.cwd
      return typeof dir === 'string' && isAbsolute(dir) ? dir : undefined
    } catch {
      return undefined // no agent, no session, or a service shape this plugin predates
    }
  }

  const directoryOf = (args, exec) => bankDirectory(args, exec, settings, sessionCwd)

  if (settings.registerTools) {
    ctx.tools.register({
      name: 'memory_bank_status',
      description: 'Audit the memory-bank/ directory against the memory-bank skill\'s appendix-A budgets. Reports per-file existence, line counts, budgets and over-budgets, plus accepted/superseded ADRs, dated changelog sections, completed-task residue, TODO: verify hits, archive/ presence, and the skill\'s compaction triggers. Call this instead of counting lines by hand before or after editing memory-bank files; it also tells you whether the bank is missing and needs memory_bank_init.',
      parameters: DIRECTORY_PARAMETERS,
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          return statusResult(directoryOf(args, exec), settings)
        } catch (error) {
          return failure('memory_bank_status', error)
        }
      },
      presentCall: (args) => ({ card: 'generic', title: 'memory_bank_status', kind: 'read', rawInput: args }),
    })

    ctx.tools.register({
      name: 'memory_bank_init',
      description: 'Scaffold a missing memory-bank/: create the directory, project-context.md, architecture.md, decisions.md, tasks.md, changelog.md and archive/ from the memory-bank skill\'s templates. Idempotent and non-destructive: it never overwrites an existing file, so calling it again only reports what already exists. Use it when memory_bank_status reports the directory or files are missing; fill the placeholders with real project facts afterwards.',
      parameters: INIT_PARAMETERS,
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          return initResult(directoryOf(args, exec), args, settings)
        } catch (error) {
          return failure('memory_bank_init', error)
        }
      },
      presentCall: (args) => ({ card: 'generic', title: 'memory_bank_init', kind: 'edit', rawInput: args }),
    })

    ctx.tools.register({
      name: 'memory_bank_restore',
      description: 'Produce the session-start digest of a memory-bank/: project-context.md and architecture.md in full, tasks.md without its Completed section, decisions.md with Accepted ADRs in full and Superseded ADRs reduced to one-line stubs, a per-file budget footer, and every TODO: verify hit. Deliberately excludes the changelog body and never reads archive/. Call this once at session start instead of reading the files one by one; then summarise the current state in 3-5 lines before starting work.',
      parameters: DIRECTORY_PARAMETERS,
      output: TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          return restoreResult(directoryOf(args, exec), settings)
        } catch (error) {
          return failure('memory_bank_restore', error)
        }
      },
      presentCall: (args) => ({ card: 'generic', title: 'memory_bank_restore', kind: 'read', rawInput: args }),
    })
  }

  // The skill registry is optional AND may activate after this plugin, so registration is
  // reactive rather than a one-shot probe. effect() ties it to the child fiber: a registry
  // reload cannot accumulate duplicate registrations. A pre-existing same-name skill is
  // not allowed to crash the plugin: the skill text says a file copy should be removed.
  if (settings.registerSkill) {
    ctx.inject(['skills'], (inner) => {
      inner.effect(() => {
        let dispose
        try {
          dispose = inner.skills.register({
            name: 'memory-bank',
            description: SKILL_DESCRIPTION,
            whenToUse: SKILL_WHEN_TO_USE,
            source: 'runtime',
            content: SKILL_TEXT,
          })
        } catch {
          return () => {}
        }
        return () => {
          if (typeof dispose === 'function') dispose()
        }
      })
    })
  }
}

/** Resolve the memory-bank directory for one call: ~ expansion, session-relative paths. */
function bankDirectory(args, exec, settings, sessionCwd) {
  const requested = configString(args?.directory)
  const raw = requested ?? settings.directory
  let expanded = raw
  if (expanded === '~') expanded = homedir()
  else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) expanded = join(homedir(), expanded.slice(2))
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(sessionCwd(exec) ?? process.cwd(), expanded)
}

/** A tool failure that never throws out of execute(): reported as ok:false instead. */
function failure(tool, error) {
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, report: `${tool} failed: ${message}`, data: { error: message } }
}

/** Whether a path is an existing directory. */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Read a file as utf8, or undefined when it cannot be read. */
function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Line count, ignoring a single trailing newline (a 3-line file with \n at EOF is 3). */
function countLines(text) {
  if (typeof text !== 'string' || text === '') return 0
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.length
}

/** Whether `target` resolves strictly inside `root` — the only place this plugin writes. */
function inside(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Parse ADR sections out of decisions.md, with their Status classified. */
function parseAdrs(text) {
  const adrs = []
  if (typeof text !== 'string' || text === '') return adrs
  let current
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^##\s+(ADR-\d+)\b\s*(?:[:：]|[-–—.])?\s*(.*)$/i.exec(line)
    if (heading) {
      current = {
        id: heading[1].toUpperCase(),
        title: heading[2].trim(),
        heading: line.trim(),
        body: [],
        status: 'unknown',
        statusLine: undefined,
      }
      adrs.push(current)
      continue
    }
    if (current === undefined) continue
    if (/^##\s+/.test(line)) {
      current = undefined
      continue
    }
    current.body.push(line)
    if (current.statusLine === undefined) {
      const status = /^\s*(?:[-*+]\s+)?(?:\*\*)?Status(?:\*\*)?\s*[:：]\s*(.*)$/i.exec(line)
      if (status) {
        current.statusLine = status[1].replace(/\*/g, '').trim()
        current.status = classifyStatus(current.statusLine)
      }
    }
  }
  for (const adr of adrs) {
    while (adr.body.length > 0 && adr.body[0].trim() === '') adr.body.shift()
    while (adr.body.length > 0 && adr.body[adr.body.length - 1].trim() === '') adr.body.pop()
  }
  return adrs
}

/** Accepted / Superseded / Proposed / other, from the text after `Status:`. */
function classifyStatus(value) {
  const status = String(value).toLowerCase()
  if (status.includes('superseded') || status.includes('deprecated')) return 'superseded'
  if (status.includes('accepted')) return 'accepted'
  if (status.includes('proposed')) return 'proposed'
  return 'other'
}

/** Dated `## ` headings in changelog.md, as the skill counts sections. */
function datedHeadings(text) {
  if (typeof text !== 'string' || text === '') return []
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => /^##\s+.*\d{4}-\d{2}-\d{2}/.test(line))
    .map((line) => line.trim())
}

/**
 * Completed-task residue: non-empty lines under `## Completed`, plus checked `- [x]` items
 * outside that section (a completed task that was never moved into Completed).
 */
function measureTasks(text) {
  const result = { completedLines: 0, checkedLines: 0, residue: 0, hasCompletedSection: false }
  if (typeof text !== 'string' || text === '') return result
  let inCompleted = false
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      inCompleted = /^completed\b/i.test(heading[1])
      if (inCompleted) result.hasCompletedSection = true
      continue
    }
    if (inCompleted) {
      const trimmed = line.trim()
      // HTML comments in a template are scaffolding, not completed work
      if (trimmed === '' || trimmed.startsWith('<!--') || trimmed === '-->') continue
      result.completedLines += 1
    } else if (/^\s*[-*+]\s+\[[xX]\]/.test(line)) {
      result.checkedLines += 1
    }
  }
  result.residue = result.completedLines + result.checkedLines
  return result
}

/** Every `TODO: verify` hit, by file and 1-based line number. */
function todoVerifyHits(texts) {
  const hits = []
  for (const [file, text] of Object.entries(texts)) {
    if (typeof text !== 'string') continue
    text.replace(/\r\n/g, '\n').split('\n').forEach((line, index) => {
      if (/TODO:\s*verify/i.test(line)) hits.push({ file, line: index + 1, text: line.trim() })
    })
  }
  return hits
}

/**
 * Read the whole bank once: per-file texts and line counts, ADR/task/changelog metrics,
 * TODO hits and archive/ presence. Both status and restore are views over this.
 */
function readBank(root, settings) {
  const directoryExists = isDirectory(root)
  const files = []
  const texts = {}
  for (const spec of FILE_SPECS) {
    const text = directoryExists ? readText(join(root, spec.file)) : undefined
    const exists = typeof text === 'string'
    texts[spec.file] = text
    files.push({
      file: spec.file,
      exists,
      lines: exists ? countLines(text) : 0,
      budget: settings[spec.budgetKey],
      unit: spec.unit,
      measured: exists ? countLines(text) : 0,
      overBy: 0,
    })
  }

  const adrs = parseAdrs(texts['decisions.md'])
  const accepted = adrs.filter((adr) => adr.status === 'accepted')
  const superseded = adrs.filter((adr) => adr.status === 'superseded')
  const other = adrs.filter((adr) => adr.status !== 'accepted' && adr.status !== 'superseded')
  const headings = datedHeadings(texts['changelog.md'])
  const changelogLines = countLines(texts['changelog.md'])
  const tasks = measureTasks(texts['tasks.md'])
  const todoHits = todoVerifyHits(texts)

  for (const entry of files) {
    if (entry.file === 'decisions.md') entry.measured = accepted.length
    else if (entry.file === 'changelog.md') entry.measured = headings.length
    else entry.measured = entry.lines
    entry.overBy = Math.max(0, entry.measured - entry.budget)
  }

  return {
    root,
    directoryExists,
    archive: directoryExists && isDirectory(join(root, 'archive')),
    files,
    texts,
    adrs,
    accepted,
    superseded,
    other,
    changelogSections: headings.length,
    changelogLines,
    changelogHeadings: headings,
    tasks,
    todoHits,
  }
}

/** The skill's appendix-A compaction triggers, as a machine-checked list. */
function compactionTriggers(bank, settings) {
  const triggers = []
  const over = bank.files.filter((entry) => entry.overBy > 0)
  const details = over.map((entry) => `${entry.file}: ${entry.measured} ${entry.unit} vs ${entry.budget}`)
  if (bank.changelogLines > settings.changelogLines) {
    details.push(`changelog.md: ${bank.changelogLines} lines vs the ${settings.changelogLines}-line cap`)
  }
  if (details.length > 0) {
    triggers.push({ id: 'over-budget', detail: `over budget — ${details.join('; ')}. Compact the smallest offending file first.` })
  }
  if (bank.changelogSections >= settings.changelogSections) {
    triggers.push({ id: 'changelog-sections', detail: `changelog.md has ${bank.changelogSections} dated sections and compaction is due at ${settings.changelogSections}; fold the oldest sections into one dated periodic summary.` })
  }
  if (bank.tasks.residue > 0) {
    triggers.push({ id: 'completed-residue', detail: `tasks.md still holds ${bank.tasks.residue} completed-task line(s); the trace belongs in changelog/git, so clear Completed after confirming with the user.` })
  }
  if (bank.superseded.length > 0) {
    triggers.push({ id: 'superseded-pending', detail: `${bank.superseded.length} Superseded ADR(s) still sit in decisions.md; fold their full text into the archive summary and keep only stubs.` })
  }
  const missing = bank.files.filter((entry) => !entry.exists).map((entry) => entry.file)
  if (missing.length > 0) {
    triggers.push({ id: 'missing-files', detail: `missing file(s): ${missing.join(', ')}; run memory_bank_init to scaffold them (it never overwrites).` })
  }
  return triggers
}

/** Structured status data, shared by the report and the tool's `data` field. */
function statusData(bank, triggers) {
  return {
    directory: bank.root,
    initialized: bank.directoryExists,
    archive: bank.archive,
    files: bank.files.map((entry) => ({
      file: entry.file,
      exists: entry.exists,
      lines: entry.lines,
      budget: entry.budget,
      unit: entry.unit,
      measured: entry.measured,
      overBy: entry.overBy,
    })),
    metrics: {
      acceptedAdrs: bank.accepted.length,
      supersededAdrs: bank.superseded.length,
      otherAdrs: bank.other.length,
      changelogSections: bank.changelogSections,
      changelogLines: bank.changelogLines,
      completedTaskLines: bank.tasks.residue,
      todoVerify: bank.todoHits.length,
      missingFiles: bank.files.filter((entry) => !entry.exists).map((entry) => entry.file),
    },
    triggers,
  }
}

/** memory_bank_status: audit a bank against the skill budgets. Never throws. */
function statusResult(root, settings) {
  const bank = readBank(root, settings)
  if (!bank.directoryExists) {
    return {
      ok: false,
      report: [
        `memory-bank directory not found: ${root}`,
        'Run memory_bank_init to scaffold project-context.md, architecture.md, decisions.md, tasks.md, changelog.md and archive/.',
      ].join('\n'),
      data: statusData(bank, []),
    }
  }
  const triggers = compactionTriggers(bank, settings)
  return { ok: true, report: renderStatus(bank, triggers, settings), data: statusData(bank, triggers) }
}

/** A small aligned table: rows[0] is the header. */
function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)))
  return rows.map((row) => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd())
}

/** The status report: per-file budget table, derived metrics, then the triggers. */
function renderStatus(bank, triggers, settings) {
  const lines = []
  const missing = bank.files.filter((entry) => !entry.exists).map((entry) => entry.file)
  lines.push(`memory-bank status: ${bank.root}`)
  lines.push(`${missing.length === 0 ? 'initialized' : `initialized but incomplete — missing: ${missing.join(', ')} (run memory_bank_init)`} · archive/: ${bank.archive ? 'present' : 'missing (memory_bank_init creates it)'}`)
  lines.push('')
  const rows = [['FILE', 'EXISTS', 'LINES', 'BUDGET', 'OVER']]
  for (const entry of bank.files) {
    rows.push([
      entry.file,
      entry.exists ? 'yes' : 'NO',
      entry.exists ? String(entry.lines) : '-',
      `${entry.budget} ${entry.unit}`,
      entry.exists ? (entry.overBy > 0 ? `+${entry.overBy}` : 'ok') : 'missing',
    ])
  }
  lines.push(...table(rows))
  lines.push('')
  lines.push('metrics')
  lines.push(`- Accepted ADRs: ${bank.accepted.length} / ${settings.acceptedAdrs}`)
  lines.push(`- Superseded ADRs: ${bank.superseded.length}${bank.other.length > 0 ? ` · other status: ${bank.other.length}` : ''}`)
  lines.push(`- changelog sections: ${bank.changelogSections} / ${settings.changelogSections} (line cap ${settings.changelogLines}: ${bank.changelogLines} lines)`)
  const residueOrigin = bank.tasks.residue === 0
    ? ''
    : bank.tasks.hasCompletedSection
      ? ' (## Completed plus checked [x] items outside it)'
      : ' (checked [x] items outside a Completed section)'
  lines.push(`- completed-task residue: ${bank.tasks.residue} line(s)${residueOrigin}`)
  lines.push(`- TODO: verify: ${bank.todoHits.length}`)
  lines.push(`- archive/: ${bank.archive ? 'present' : 'absent'}`)
  lines.push('')
  if (triggers.length === 0) {
    lines.push('compaction triggers: none — the bank is within budget.')
    lines.push('next: keep writing one changelog entry per session; no compaction needed now.')
  } else {
    lines.push('COMPACTION TRIGGERS (appendix A) — act on these after user confirmation')
    triggers.forEach((trigger, index) => lines.push(`${index + 1}. [${trigger.id}] ${trigger.detail}`))
    lines.push('')
    lines.push('next: propose compacting ONE file at a time (destructive edits need explicit user confirmation), then re-run memory_bank_status.')
  }
  return lines.join('\n')
}

/** Remove one `## <name>` section from markdown (the skill never reads tasks Completed). */
function stripSection(text, sectionName) {
  if (typeof text !== 'string') return text
  const name = sectionName.toLowerCase()
  const kept = []
  let skipping = false
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) skipping = heading[1].toLowerCase() === name
    if (!skipping) kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
}

/** One `## file — budget` heading plus its text, or a per-file MISSING note. */
function fileSection(bank, file, extra) {
  const entry = bank.files.find((candidate) => candidate.file === file)
  if (entry === undefined || !entry.exists) {
    return [`## ${file} — MISSING (run memory_bank_init to scaffold it)`]
  }
  const over = entry.overBy > 0 ? ` · +${entry.overBy} OVER` : ''
  const suffix = extra === undefined ? '' : ` · ${extra}`
  return [`## ${file} — ${entry.measured} ${entry.unit} / ${entry.budget} budget${over}${suffix}`, bank.texts[file]]
}

/** memory_bank_restore: the session-start digest. Never throws. */
function restoreResult(root, settings) {
  const bank = readBank(root, settings)
  if (!bank.directoryExists) {
    return {
      ok: false,
      report: [
        `memory-bank directory not found: ${root}`,
        'Run memory_bank_init to scaffold project-context.md, architecture.md, decisions.md, tasks.md, changelog.md and archive/.',
      ].join('\n'),
      data: statusData(bank, []),
    }
  }
  const parts = [`# memory-bank restore: ${root}`, '']

  parts.push(...fileSection(bank, 'project-context.md'))
  parts.push('')
  parts.push(...fileSection(bank, 'architecture.md'))
  parts.push('')

  const tasksText = bank.texts['tasks.md']
  const tasksEntry = bank.files.find((entry) => entry.file === 'tasks.md')
  if (tasksText === undefined) {
    parts.push('## tasks.md — MISSING (run memory_bank_init to scaffold it)')
  } else {
    const stripped = stripSection(tasksText, 'Completed')
    parts.push(`## tasks.md — ${tasksEntry.measured} lines / ${tasksEntry.budget} budget · Completed section omitted (${bank.tasks.residue} completed-task line(s) await clearing)`)
    parts.push(stripped === '' ? '(empty)' : stripped)
  }
  parts.push('')

  const decisionsEntry = bank.files.find((entry) => entry.file === 'decisions.md')
  if (!decisionsEntry.exists) {
    parts.push('## decisions.md — MISSING (run memory_bank_init to scaffold it)')
  } else if (bank.adrs.length === 0) {
    parts.push(`## decisions.md — ${decisionsEntry.measured} Accepted / ${decisionsEntry.budget} budget · no ADR sections found`)
  } else {
    parts.push(`## decisions.md — ${bank.accepted.length} Accepted (full) · ${bank.superseded.length} Superseded (stub)${bank.other.length > 0 ? ` · ${bank.other.length} other (stub)` : ''} · ${decisionsEntry.budget} accepted budget`)
    for (const adr of bank.accepted) {
      parts.push([adr.heading.replace(/^##\s+/, '### '), ...adr.body].join('\n').trimEnd())
      parts.push('')
    }
    if (bank.superseded.length > 0) {
      parts.push('Superseded (stub — the full text belongs in the archive, not in the session digest):')
      for (const adr of bank.superseded) {
        parts.push(`- ${adr.id}: ${adr.title || '(untitled)'} — ${adr.statusLine ?? 'Superseded'}`)
      }
      parts.push('')
    }
    if (bank.other.length > 0) {
      parts.push('Other ADRs (stub):')
      for (const adr of bank.other) {
        parts.push(`- ${adr.id}: ${adr.title || '(untitled)'} — ${adr.statusLine ?? 'no Status line'}`)
      }
      parts.push('')
    }
  }
  parts.push('')

  const newest = bank.changelogHeadings[0]
  parts.push(`## changelog.md — not loaded (${bank.changelogSections} dated section(s)${newest === undefined ? '' : `; newest: "${newest}"`})`)
  parts.push('- The changelog body is history, not current state: it is deliberately excluded from the session-start digest.')
  parts.push('- Fold it into a periodic summary when it reaches the section budget; memory_bank_status reports the count.')
  parts.push('')

  parts.push(`## archive/ — ${bank.archive ? 'present; never read at session start (folded history only)' : 'absent'}`)
  parts.push('')

  if (bank.todoHits.length === 0) {
    parts.push('## TODO: verify — none found')
  } else {
    parts.push(`## TODO: verify (${bank.todoHits.length}) — report these to the user`)
    for (const hit of bank.todoHits) parts.push(`- ${hit.file}:${hit.line}: ${hit.text}`)
  }
  parts.push('')

  parts.push('## budget footer')
  for (const entry of bank.files) {
    if (!entry.exists) {
      parts.push(`- ${entry.file}: MISSING`)
      continue
    }
    const over = entry.overBy > 0 ? ` (+${entry.overBy} OVER)` : ''
    parts.push(`- ${entry.file}: ${entry.measured} ${entry.unit} / ${entry.budget} budget${over}`)
  }
  parts.push(`- changelog.md: ${bank.changelogLines} lines / ${settings.changelogLines}-line cap`)
  parts.push(`- archive/: ${bank.archive ? 'present' : 'absent'}`)
  parts.push('- Run memory_bank_status for the machine-checked compaction trigger list before editing.')

  return {
    ok: true,
    report: parts.join('\n'),
    data: {
      directory: bank.root,
      files: bank.files.map((entry) => ({
        file: entry.file,
        exists: entry.exists,
        lines: entry.lines,
        budget: entry.budget,
        unit: entry.unit,
        measured: entry.measured,
        overBy: entry.overBy,
      })),
      decisions: { accepted: bank.accepted.length, superseded: bank.superseded.length, other: bank.other.length },
      changelog: { sections: bank.changelogSections, lines: bank.changelogLines, loaded: false, newestHeading: newest ?? null },
      archive: bank.archive,
      todoVerify: bank.todoHits,
    },
  }
}

/** memory_bank_init's templates, exactly the structures the skill defines. */
function templates(title, date, settings) {
  return {
    'project-context.md': `# Project Context — ${title}

> Current-state snapshot. Rewrite, do not append. Budget: ${settings.projectContextLines} lines.
> Last verified: ${date}

## Identity
- **What it is:** <!-- one sentence: what the project does and for whom -->
- **Status:** <!-- prototype / active / maintenance -->
- **Primary users:** <!-- who depends on it -->

## Tech stack
| Area | Choice | Notes |
|---|---|---|
| Language | <!-- ... --> | |
| Framework | | |
| Storage | | |
| Tooling | | |

## Conventions
- <!-- naming, formatting, branching, review rules -->

## Environment
| Variable | Purpose | Required |
|---|---|---|
| <!-- NAME --> | <!-- purpose --> | yes/no |

## Key constraints
- <!-- compatibility, performance, legal, deadlines, explicit non-goals -->
`,
    'architecture.md': `# Architecture

> Current-state snapshot. Rewrite, do not append. Budget: ${settings.architectureLines} lines.
> Anything that no longer exists must be deleted, not marked stale.

## Topology
<!-- one paragraph or a small diagram: what talks to what -->

## Directories
| Path | Purpose |
|---|---|
| <!-- src/ --> | <!-- what lives there --> |

## Components
| Component | Responsibility | Location |
|---|---|---|
| <!-- ... --> | <!-- ... --> | <!-- path --> |

## Data flow
1. <!-- input -> transformation -> storage -> output -->

## APIs
| Surface | Kind | Notes |
|---|---|---|
| <!-- ... --> | <!-- HTTP / RPC / CLI / library --> | |

## External services
| Service | Used for | Failure mode |
|---|---|---|
| <!-- ... --> | <!-- ... --> | <!-- what happens when it is down --> |
`,
    'decisions.md': `# Decisions (ADR log)

> Append one ADR per decision; never rewrite an Accepted decision's reasoning.
> When a decision is replaced, mark the old one Superseded in the SAME edit.
> Budget: ${settings.acceptedAdrs} Accepted ADRs.

## ADR-001: <!-- decision title -->
- **Status:** Proposed
- **Context:** <!-- what forced this choice -->
- **Decision:** <!-- what we chose, in one or two sentences -->
- **Alternatives:** <!-- considered and rejected, with the reason -->
- **Consequences:** <!-- what this locks in, what it costs -->
`,
    'tasks.md': `# Tasks

> Current-state snapshot. Budget: ${settings.tasksLines} lines. Clear Completed at session start.
> Blocked items name their blocker; In Progress items name the next concrete step.

## Blocked
- [ ] <!-- task — blocked by what — who can unblock -->

## In Progress
- [ ] <!-- task — next concrete step -->

## Planned
- [ ] <!-- task — acceptance in one line -->

## Completed
<!-- cleared at session start; the trace lives in changelog.md and git -->

## Backlog
- [ ] <!-- idea, not committed -->
`,
    'changelog.md': `# Changelog

> One entry per session, newest first. Added / Changed / Fixed / Removed.
> Budget: ${settings.changelogSections} dated sections / ${settings.changelogLines} lines; fold the oldest sections when it reaches ${settings.changelogSections}.

## ${date} — initialization
- **Added:** memory-bank scaffold (project-context, architecture, decisions, tasks, changelog).
`,
  }
}

/** memory_bank_init: create the six entries, never overwriting an existing file. */
function initResult(root, args, settings) {
  const requestedTitle = configString(args?.title)
  const title = requestedTitle ?? (basename(dirname(root)) || 'Project')
  if (!isDirectory(root) && existsSync(root)) {
    throw new Error(`a file already exists at ${root} and it is not a directory`)
  }
  mkdirSync(root, { recursive: true })
  const date = new Date().toISOString().slice(0, 10)
  const created = []
  const skipped = []
  for (const [file, content] of Object.entries(templates(title, date, settings))) {
    const target = join(root, file)
    if (!inside(root, target)) throw new Error(`refusing to write outside the memory-bank directory: ${target}`)
    if (existsSync(target)) {
      skipped.push(file)
      continue
    }
    try {
      writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' })
      created.push(file)
    } catch (error) {
      if (error?.code === 'EEXIST') skipped.push(file)
      else throw error
    }
  }
  const archive = join(root, 'archive')
  if (!inside(root, archive)) throw new Error(`refusing to create the archive outside the memory-bank directory: ${archive}`)
  if (isDirectory(archive)) {
    skipped.push('archive/')
  } else {
    if (existsSync(archive)) throw new Error(`archive path exists and is not a directory: ${archive}`)
    mkdirSync(archive)
    created.push('archive/')
  }

  const lines = [`memory-bank init: ${root}`]
  if (created.length > 0) {
    lines.push(`created (${created.length}): ${created.join(', ')}`)
    if (skipped.length > 0) lines.push(`skipped (${skipped.length}, already existed — init never overwrites): ${skipped.join(', ')}`)
    lines.push(`title: ${title}`)
    lines.push('The scaffold is not a memory bank yet: fill the <!-- placeholders --> from README, manifests, lint/tsconfig, .env.example and source, then run memory_bank_status.')
  } else {
    lines.push(`already initialized — nothing created (${skipped.length} entr${skipped.length === 1 ? 'y' : 'ies'} already present): ${skipped.join(', ')}`)
    lines.push('Run memory_bank_status to audit the bank, or memory_bank_restore at session start.')
  }
  return {
    ok: true,
    report: lines.join('\n'),
    data: { directory: root, title, created, skipped },
  }
}
