// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { findReusableCiRun } from './release-ci-evidence.mjs'

const sha = 'a'.repeat(40)
const repository = 'g0dxn4/Shikin'
const run = {
  id: 123,
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'main',
  head_sha: sha,
  status: 'completed',
  conclusion: 'success',
  run_attempt: 2,
  repository: { full_name: repository },
  head_repository: { full_name: repository },
}
const jobs = [
  'checks',
  'e2e (desktop)',
  'e2e (mobile)',
  'rust',
  'unit-tz (UTC)',
  'unit-tz (Pacific/Kiritimati)',
  'unit-tz (Pacific/Pago_Pago)',
].map((name) => ({
  name,
  head_sha: sha,
  run_id: run.id,
  run_attempt: run.run_attempt,
  status: 'completed',
  conclusion: 'success',
}))
const runList = { total_count: 1, workflow_runs: [run] }
const jobList = { total_count: jobs.length, jobs }

function findRun(runs = runList, jobPage = jobList) {
  return findReusableCiRun({
    sha,
    repository,
    read: async (endpoint) => (endpoint.startsWith('/actions/workflows/') ? runs : jobPage),
  })
}

describe('release CI evidence', () => {
  it('reuses a successful main push with all required jobs on its current attempt', async () => {
    await expect(findRun()).resolves.toBe(run.id)
  })

  it.each([
    ['a pull request', { event: 'pull_request' }],
    ['a non-main branch', { head_branch: 'feature' }],
    ['another commit', { head_sha: 'b'.repeat(40) }],
    ['another workflow', { path: '.github/workflows/advisories.yml' }],
    ['another repository', { repository: { full_name: 'other/Shikin' } }],
    ['a fork head', { head_repository: { full_name: 'other/Shikin' } }],
    ['an in-progress run', { status: 'in_progress', conclusion: null }],
    ['a stale run', { conclusion: 'stale' }],
  ])('falls back for %s', async (_label, changes) => {
    const candidate = { ...run, ...changes }
    await expect(findRun({ ...runList, workflow_runs: [candidate] })).resolves.toBeNull()
  })

  it.each([
    ['a skipped job on a docs-only run', { conclusion: 'skipped' }],
    ['a failed job', { conclusion: 'failure' }],
    ['a job from another commit', { head_sha: 'b'.repeat(40) }],
    ['a job from another run', { run_id: run.id + 1 }],
    ['a job from a previous attempt', { run_attempt: run.run_attempt - 1 }],
  ])('does not reuse an aggregate success with %s', async (_label, changes) => {
    const [first, ...rest] = jobs
    const observed = [{ ...first, ...changes }, ...rest]
    await expect(findRun(runList, { ...jobList, jobs: observed })).resolves.toBeNull()
  })

  it.each(jobs.map(({ name }) => name))('requires the %s job', async (name) => {
    const present = jobs.filter((job) => job.name !== name)
    await expect(findRun(runList, { total_count: present.length, jobs: present })).resolves.toBeNull()
  })

  it('falls back when a page is missing, even if every visible job succeeded', async () => {
    await expect(findRun({ ...runList, total_count: 2 })).resolves.toBeNull()
    await expect(findRun(runList, { ...jobList, total_count: jobs.length + 1 })).resolves.toBeNull()
  })

  it('runs release checks when no exact-SHA CI is available yet', async () => {
    await expect(findRun({ total_count: 0, workflow_runs: [] })).resolves.toBeNull()
  })

  it('falls back rather than selecting one of multiple matching runs', async () => {
    const latest = { ...run, id: run.id + 1, conclusion: 'failure' }
    await expect(findRun({ total_count: 2, workflow_runs: [latest, run] })).resolves.toBeNull()
  })
})
