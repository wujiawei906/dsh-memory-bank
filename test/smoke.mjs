/**
 * Zero-dependency smoke test for dsh-memory-bank.
 *
 * Runs apply() against a fake Cordis context (tool registry + skill registry +
 * workingDirectory service), then exercises the three tools against a throwaway
 * os.tmpdir() fixture: init (twice, for idempotency), a deliberately over-budget bank,
 * status, restore, and the missing-directory path. Exits non-zero on any failed group.
 *
 * Run from the package root:  node test/smoke.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject, name } from '../index.js'

const FILES = ['project-context.md', 'architecture.md', 'decisions.md', 'tasks.md', 'changelog.md']
const fixtureDir = mkdtempSync(join(tmpdir(), 'dsh-memory-bank-smoke-'))
const bankDir = join(fixtureDir, 'memory-bank')
const fakeExec = { agent: { session: { header: { cwd: fixtureDir } } } }

/** A fake plugin context: captures tools/skills and serves a session cwd. */
function fakeCtx(cwd) {
  const tools = new Map()
  const skills = []
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
      },
    },
    inject(names, callback) {
      if (names.includes('skills')) {
        callback({
          skills: {
            register(skill) {
              skills.push(skill)
              return () => {}
            },
          },
          effect(fn) {
            return fn()
          },
        })
      } else if (names.includes('workingDirectory')) {
        callback({
          workingDirectory: {
            get() {
              return cwd
            },
          },
          effect(fn) {
            return fn()
          },
        })
      }
    },
    effect(fn) {
      return fn()
    },
  }
  return { ctx, tools, skills }
}

let groups = 0
let failures = 0

/** Run one assertion group, printing exactly one PASS/FAIL line. */
async function group(label, run) {
  groups += 1
  try {
    await run()
    console.log(`PASS ${groups}. ${label}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL ${groups}. ${label}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

const main = fakeCtx(fixtureDir)

try {
  apply(main.ctx, {})

  await group('apply() registers 3 tools and 1 runtime skill', () => {
    assert.equal(name, 'memory-bank')
    assert.deepEqual(inject, ['tools'])
    assert.deepEqual(
      [...main.tools.keys()].sort(),
      ['memory_bank_init', 'memory_bank_restore', 'memory_bank_status'],
    )
    assert.equal(main.skills.length, 1)
    const skill = main.skills[0]
    assert.equal(skill.name, 'memory-bank')
    assert.equal(skill.source, 'runtime')
    assert.ok(skill.content.length > 2000, `skill content is only ${skill.content.length} chars`)
    for (const tool of ['memory_bank_status', 'memory_bank_init', 'memory_bank_restore']) {
      assert.match(skill.content, new RegExp(tool))
    }
    for (const definition of main.tools.values()) {
      assert.equal(definition.parameters.type, 'object')
      assert.equal(definition.parameters.additionalProperties, false)
      assert.equal(definition.output.schema.type, 'object')
      assert.equal(typeof definition.execute, 'function')
      assert.equal(typeof definition.presentCall, 'function')
      assert.equal(definition.presentCall({}).card, 'generic')
    }
    assert.equal(main.tools.get('memory_bank_init').presentCall({}).kind, 'edit')
    assert.equal(main.tools.get('memory_bank_status').presentCall({}).kind, 'read')
    assert.equal(main.tools.get('memory_bank_restore').presentCall({}).kind, 'read')
  })

  const init = main.tools.get('memory_bank_init')
  const status = main.tools.get('memory_bank_status')
  const restore = main.tools.get('memory_bank_restore')

  await group('memory_bank_init creates 5 markdown files and archive/', async () => {
    const result = await init.execute({}, fakeExec)
    assert.equal(result.ok, true, result.report)
    assert.equal(result.data.created.length, 6)
    for (const file of FILES) {
      const path = join(bankDir, file)
      assert.ok(existsSync(path), `${file} was not created`)
      assert.ok(statSync(path).size > 0, `${file} is empty`)
    }
    assert.ok(statSync(join(bankDir, 'archive')).isDirectory(), 'archive/ was not created')
    // the templates carry the skill's real structures
    const context = readFileSync(join(bankDir, 'project-context.md'), 'utf8')
    for (const section of ['## Identity', '## Tech stack', '## Conventions', '## Environment', '## Key constraints']) {
      assert.ok(context.includes(section), `project-context.md lacks ${section}`)
    }
    const architecture = readFileSync(join(bankDir, 'architecture.md'), 'utf8')
    for (const section of ['## Topology', '## Directories', '## Components', '## Data flow', '## APIs', '## External services']) {
      assert.ok(architecture.includes(section), `architecture.md lacks ${section}`)
    }
    const decisions = readFileSync(join(bankDir, 'decisions.md'), 'utf8')
    for (const section of ['## ADR-001:', '**Status:**', '**Context:**', '**Decision:**', '**Alternatives:**', '**Consequences:**']) {
      assert.ok(decisions.includes(section), `decisions.md lacks ${section}`)
    }
    const tasks = readFileSync(join(bankDir, 'tasks.md'), 'utf8')
    for (const section of ['## Blocked', '## In Progress', '## Planned', '## Completed', '## Backlog']) {
      assert.ok(tasks.includes(section), `tasks.md lacks ${section}`)
    }
    assert.match(readFileSync(join(bankDir, 'changelog.md'), 'utf8'), /^## \d{4}-\d{2}-\d{2}/m)
  })

  await group('memory_bank_init is idempotent and never overwrites', async () => {
    const before = readFileSync(join(bankDir, 'project-context.md'), 'utf8')
    const result = await init.execute({ directory: bankDir, title: 'Should Not Overwrite' }, fakeExec)
    assert.equal(result.ok, true, result.report)
    assert.deepEqual(result.data.created, [])
    assert.equal(result.data.skipped.length, 6)
    assert.equal(readFileSync(join(bankDir, 'project-context.md'), 'utf8'), before)
  })

  await group('fixtures written with known over-budget content', () => {
    const projectLines = ['# Project Context — Fixture', '', 'PROJECT_MARKER: identity line', '']
    while (projectLines.length < 119) projectLines.push(`- fact line ${projectLines.length}`)
    projectLines.push('- Open question <!-- TODO: verify: does the worker retry forever? -->')
    writeFileSync(join(bankDir, 'project-context.md'), `${projectLines.join('\n')}\n`, 'utf8')
    assert.equal(projectLines.length, 120)

    writeFileSync(join(bankDir, 'decisions.md'), `# Decisions (ADR log)

## ADR-001: Use SQLite for local state
- **Status:** Accepted
- **Context:** we need durable local state without a server
- **Decision:** ACCEPTED_DECISION_MARKER: embed SQLite
- **Alternatives:** JSON files (no transactions)
- **Consequences:** a native module per platform

## ADR-002: Use a Redis message queue
- **Status:** Superseded by ADR-003
- **Context:** the old plan assumed a shared queue
- **Decision:** SUPERSEDED_BODY_MARKER: run Redis
- **Alternatives:** in-process queue
- **Consequences:** operational cost
`, 'utf8')

    writeFileSync(join(bankDir, 'tasks.md'), `# Tasks

## In Progress
- [ ] wire the importer

## Completed
- [x] TASK_COMPLETED_MARKER scaffold the memory bank
- [x] first pass of architecture

## Backlog
- [ ] TASK_BACKLOG_MARKER write the docs
`, 'utf8')

    const changelog = ['# Changelog', '']
    for (let day = 11; day >= 1; day -= 1) {
      changelog.push(`## 2026-11-${String(day).padStart(2, '0')} — session ${day}`)
      changelog.push(day === 11 ? '- CHANGELOG_BODY_MARKER: the newest entry body' : `- changed thing ${day}`)
      changelog.push('')
    }
    writeFileSync(join(bankDir, 'changelog.md'), `${changelog.join('\n')}\n`, 'utf8')

    writeFileSync(join(bankDir, 'archive', 'old-context.md'), 'ARCHIVE_BODY_MARKER: folded history\n', 'utf8')
  })

  await group('memory_bank_status audits budgets, metrics and triggers', async () => {
    const result = await status.execute({}, fakeExec)
    assert.equal(result.ok, true, result.report)
    const context = result.data.files.find((entry) => entry.file === 'project-context.md')
    assert.equal(context.exists, true)
    assert.equal(context.lines, 120)
    assert.equal(context.budget, 100)
    assert.equal(context.overBy, 20)
    assert.ok(result.report.includes('+20'), 'report does not show the over-budget amount')

    assert.equal(result.data.metrics.acceptedAdrs, 1)
    assert.equal(result.data.metrics.supersededAdrs, 1)
    assert.equal(result.data.metrics.changelogSections, 11)
    assert.equal(result.data.metrics.completedTaskLines, 2)
    assert.equal(result.data.metrics.todoVerify, 1)
    assert.equal(result.data.archive, true)

    const ids = result.data.triggers.map((trigger) => trigger.id)
    for (const id of ['over-budget', 'changelog-sections', 'completed-residue', 'superseded-pending']) {
      assert.ok(ids.includes(id), `missing trigger "${id}" (got: ${ids.join(', ')})`)
    }
    const overBudget = result.data.triggers.find((trigger) => trigger.id === 'over-budget')
    assert.match(overBudget.detail, /project-context\.md/)
    assert.match(result.report, /COMPACTION TRIGGERS/)
    assert.match(result.report, /project-context\.md/)
  })

  await group('memory_bank_restore assembles the session-start digest', async () => {
    const result = await restore.execute({ directory: bankDir }, fakeExec)
    assert.equal(result.ok, true, result.report)
    const report = result.report

    // project-context in full, TODO: verify hits reported
    assert.match(report, /PROJECT_MARKER: identity line/)
    assert.match(report, /TODO: verify/)
    assert.match(report, /does the worker retry forever/)

    // changelog body excluded, only its section count/heading reported
    assert.doesNotMatch(report, /CHANGELOG_BODY_MARKER/)
    assert.equal(result.data.changelog.loaded, false)
    assert.equal(result.data.changelog.sections, 11)
    assert.match(report, /not loaded/)

    // Completed section omitted
    assert.doesNotMatch(report, /TASK_COMPLETED_MARKER/)
    assert.doesNotMatch(report, /## Completed/)
    assert.match(report, /TASK_BACKLOG_MARKER/, 'tasks.md body should still be present without Completed')

    // Accepted ADR body present; Superseded ADR reduced to a one-line stub
    assert.match(report, /ACCEPTED_DECISION_MARKER/)
    assert.match(report, /ADR-002/)
    assert.match(report, /Superseded by ADR-003/)
    assert.doesNotMatch(report, /SUPERSEDED_BODY_MARKER/)
    assert.equal(result.data.decisions.accepted, 1)
    assert.equal(result.data.decisions.superseded, 1)

    // archive/ never read
    assert.doesNotMatch(report, /ARCHIVE_BODY_MARKER/)
    assert.equal(result.data.archive, true)

    // budget footer present
    assert.match(report, /budget footer/)
    assert.match(report, /project-context\.md: 120 lines \/ 100 budget \(\+20 OVER\)/)
  })

  await group('missing directory returns ok:false with an init hint', async () => {
    const missing = join(fixtureDir, 'absent', 'memory-bank')
    const statusResult = await status.execute({ directory: missing }, fakeExec)
    assert.equal(statusResult.ok, false)
    assert.match(statusResult.report, /not found/)
    assert.match(statusResult.report, /memory_bank_init/)
    const restoreResult = await restore.execute({ directory: missing }, fakeExec)
    assert.equal(restoreResult.ok, false)
    assert.match(restoreResult.report, /memory_bank_init/)
  })

  await group('registerSkill/registerTools gates', () => {
    const off = fakeCtx(fixtureDir)
    apply(off.ctx, { registerSkill: false, registerTools: false })
    assert.equal(off.tools.size, 0)
    assert.equal(off.skills.length, 0)

    const toolsOnly = fakeCtx(fixtureDir)
    apply(toolsOnly.ctx, { registerSkill: false })
    assert.equal(toolsOnly.tools.size, 3)
    assert.equal(toolsOnly.skills.length, 0)
  })
} finally {
  rmSync(fixtureDir, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} of ${groups} assertion groups FAILED`)
  process.exitCode = 1
} else {
  console.log(`\nOK: ${groups} assertion groups passed`)
}
