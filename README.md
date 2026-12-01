# dsh-memory-bank

**A DeepSeek Harness bundle that ships the [`memory-bank`](https://github.com/wujiawei906/dsh-memory-bank) skill at runtime and adds three deterministic tools to initialize, audit and restore a budgeted `memory-bank/` directory — so a new session can restore a project's context in minutes instead of re-reading the whole repository.**

把 memory-bank 技能做成 DSH 插件：加载即注册运行时技能，并提供 `memory_bank_init` / `memory_bank_status` / `memory_bank_restore` 三个确定性工具，用预算（行数/ADR/日志段）守住"下次开工前 5 分钟能读完"的上下文。

---

## Why a plugin instead of a copy of the skill

`memory-bank` is a protocol, not a one-shot prompt: six files, hard per-file budgets, an ADR lifecycle, and a compaction procedure. Copied around as loose `SKILL.md` files it drifts, and "did I blow the budget?" becomes another thing the model has to remember to check.

This bundle makes the protocol *installed* rather than *remembered*:

| Problem with a loose skill copy | What the plugin does |
| --- | --- |
| The skill only exists where someone copied a directory | Registered as a **runtime skill** the moment the bundle loads — no skills directory to be right or wrong |
| "Check the budgets" is a prose instruction | `memory_bank_status` computes every budget and the skill's own compaction triggers deterministically |
| Scaffolding six files correctly is error-prone | `memory_bank_init` creates the exact structures, idempotently, and never overwrites |
| Session start = reading six files and guessing what to skip | `memory_bank_restore` assembles the digest: context + architecture + open tasks + Accepted ADRs, skipping Completed tasks, the changelog body and `archive/` |

Everything else — writing the content, making decisions, folding history — stays with the model and the user. The plugin never commits to git, never touches the network, and never overwrites a file it did not create.

## Install

Inside DSH, run one command in a terminal:

```bash
dsh plugin --profile desktop add dsh-memory-bank
```

or open **Plugins → Add plugin** and enter `dsh-memory-bank`, then restart DSH once. The bundle adds one row, `memory-bank`, to the profile; remove it with `dsh plugin --profile desktop remove dsh-memory-bank` (or from the plugin page).

Requirements: DSH `>=0.2.1-rc.5 <0.3.0-0`, Node `>=20`. No dependencies, no build step, no install scripts.

### Install this checkout (before the npm release)

Until `dsh-memory-bank` is published to npm, install the working tree instead of a registry version — the plugin manager links the directory, so later edits are picked up on the next DSH restart:

```bash
dsh plugin --profile desktop add /absolute/path/to/dsh-memory-bank
```

Or point the plugin manager at the directory from **Plugins → Add plugin**. Replace it later with the registry version by removing the linked bundle first.

## What you get

### Runtime skill `memory-bank`

The full protocol (when to use it, the six files and their budgets, the init / session-start / during-session / end-of-session procedures, self-check, common mistakes, compaction triggers and procedure) is registered as a runtime skill named `memory-bank`, marked model-invocable, so it costs nothing in context until a session actually needs it.

> If you already keep a file-based copy of this skill in `~/.dsh/skills/memory-bank`, remove it after installing this plugin: one name should have one owner, otherwise you are maintaining two copies of the same protocol.

### Tools

All three tools accept an optional `directory`. Relative paths resolve against the session's working directory (not the process's), `~` is expanded, and the default is `<session cwd>/memory-bank`.

| Tool | What it does | Returns |
| --- | --- | --- |
| `memory_bank_init` | Creates `memory-bank/` with `project-context.md`, `architecture.md`, `decisions.md`, `tasks.md`, `changelog.md` and `archive/` from the skill's templates. Idempotent: existing files are never overwritten. Optional `title` names the project. | created / skipped lists |
| `memory_bank_status` | Audits the directory: per-file line counts against budgets, Accepted / Superseded ADR counts, changelog section count, leftover Completed entries, `TODO: verify` hits, `archive/` presence — plus the skill's six mechanical compaction triggers, each with the reason it fired. | compact report + structured `data` |
| `memory_bank_restore` | Builds the session-start digest: `project-context.md` and `architecture.md` in full, `tasks.md` without its Completed section, `decisions.md` with Accepted ADRs whole and Superseded ADRs reduced to one-line stubs. Never reads `changelog.md` body or `archive/`. | markdown digest + budget footer |

Mistakes are reported as tool results (`ok: false` with the reason), never as thrown errors.

### Files and budgets

| File | Role | Budget |
| --- | --- | --- |
| `project-context.md` | identity, stack, conventions, env vars, key constraints | ≤ 100 lines |
| `architecture.md` | topology, directories, components, data flow, APIs, external services | ≤ 150 lines |
| `decisions.md` | ADR log with `Status: Accepted / Superseded` and alternatives | ≤ 15 Accepted ADRs |
| `tasks.md` | Blocked / In Progress / Planned / Completed / Backlog | ≤ 60 lines, Completed empty at session start |
| `changelog.md` | one entry per session, folded with age | ≤ 10 date sections / 200 lines |
| `archive/` | folded history; never read at session start | — |

Budgets are the skill's own (appendix A), not this plugin's opinion. Retune them in the profile patch if a project needs different caps:

```yaml
- override:
    - id: memory-bank
      config:
        directory: memory-bank
        projectContextLines: 100
        architectureLines: 150
        tasksLines: 60
        acceptedAdrs: 15
        changelogSections: 10
        changelogLines: 200
        registerSkill: true
        registerTools: true
```

## Safety

- Reads and writes only inside the resolved `memory-bank` directory; `memory_bank_init` creates missing entries and skips existing ones.
- No network access, no background processes, no git operations — commits stay the user's decision.
- Compaction is destructive by nature, so no tool performs it: `memory_bank_status` reports the triggers, and the skill's procedure (propose → user confirms → one file at a time) is followed by the model.
- Unloading the plugin unregisters its tools and the skill; nothing is left behind in the profile.

## Development

```bash
cd dsh-memory-bank
node --check index.js
node test/smoke.mjs
```

`test/smoke.mjs` is an offline, zero-dependency test: it runs `apply()` against a fake Cordis context, then exercises all three tools against a temporary fixture (scaffolding, over-budget detection, digest assembly).

## License

MIT © 2026 wujiawei906

---

# 中文说明

## 这是什么

把 `memory-bank` 技能做成 DSH 插件：插件加载即注册**运行时技能**，另加三个确定性工具，负责"建目录、查预算、恢复上下文"三件机械活；写内容、做决策、折叠历史仍然由模型和用户完成。

## 安装

```bash
dsh plugin --profile desktop add dsh-memory-bank
```

或在 **插件 → 添加插件** 里输入 `dsh-memory-bank`，重启 DSH 生效。要求 DSH `>=0.2.1-rc.5 <0.3.0-0`、Node `>=20`，无依赖、无构建步骤、无安装脚本。

## 三个工具

| 工具 | 作用 |
| --- | --- |
| `memory_bank_init` | 按技能模板创建 6 个文件（含 `archive/`）；幂等，绝不覆盖已有文件；可选 `title` 填项目名 |
| `memory_bank_status` | 审计：各文件行数对预算、Accepted/Superseded ADR 数、changelog 段数、残留 Completed、`TODO: verify`、`archive/` 是否存在，并给出技能附录 A 的 6 条压缩触发条件及原因 |
| `memory_bank_restore` | 生成开工摘要：`project-context` + `architecture` 全文、`tasks` 去掉 Completed、`decisions` 只留 Accepted 全文与 Superseded 存根；**不读** changelog 正文与 `archive/` |

三个工具都接受可选 `directory`：相对路径按会话工作目录解析，支持 `~`，默认 `<会话目录>/memory-bank`。出错时返回 `ok: false` 和原因，不会抛异常打断对话。

## 预算（技能附录 A）

`project-context.md` ≤100 行；`architecture.md` ≤150 行；`decisions.md` ≤15 个 Accepted ADR；`tasks.md` ≤60 行且开工时 Completed 为空；`changelog.md` ≤10 个日期段 / ≤200 行；`archive/` 开工不读。预算可在 profile patch 里改。

## 安全边界

只读写解析出的 `memory-bank` 目录；不联网、不后台驻留、不执行任何 git 操作；压缩是破坏性动作，所以没有任何工具替用户压缩——`memory_bank_status` 只报触发条件，压缩仍按"提议 → 用户确认 → 一次一个文件"执行。

## 许可

MIT © 2026 wujiawei906
