import { appendFileSync } from 'node:fs'
import { isDirectExecution } from './is-direct-execution.mjs'

// Keep these exact API job names in sync with .github/workflows/ci.yml.
const requiredJobs = [
  'checks',
  'e2e (desktop)',
  'e2e (mobile)',
  'rust',
  'unit-tz (UTC)',
  'unit-tz (Pacific/Kiritimati)',
  'unit-tz (Pacific/Pago_Pago)',
]

function completeList(payload, key) {
  const rows = payload?.[key]
  return Array.isArray(rows) && payload.total_count === rows.length ? rows : null
}

function succeeded(item) {
  return item.status === 'completed' && item.conclusion === 'success'
}

export async function findReusableCiRun({ sha, repository, read }) {
  if (!repository || !/^[a-f0-9]{40}$/.test(sha)) return null

  const query = new URLSearchParams({ head_sha: sha, event: 'push', branch: 'main', per_page: '100' })
  const runs = completeList(await read(`/actions/workflows/ci.yml/runs?${query}`), 'workflow_runs')
  // Don't select an older success if more than one run is returned for the commit.
  if (runs?.length !== 1) return null
  const [run] = runs
  if (
    run?.path !== '.github/workflows/ci.yml' ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.head_sha !== sha ||
    run.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    !succeeded(run) ||
    !Number.isSafeInteger(run.id) ||
    !Number.isSafeInteger(run.run_attempt) ||
    run.run_attempt < 1
  ) {
    return null
  }

  const jobs = completeList(
    await read(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`),
    'jobs'
  )
  if (!jobs) return null
  const missing = new Set(requiredJobs)
  for (const job of jobs) {
    if (!requiredJobs.includes(job?.name)) continue
    if (
      job.head_sha !== sha ||
      job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt ||
      !succeeded(job) ||
      !missing.delete(job.name)
    ) {
      return null
    }
  }
  return missing.size === 0 ? run.id : null
}

async function main(sha) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_OUTPUT } = process.env
  const signal = AbortSignal.timeout(10_000)
  const read = async (endpoint) => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${endpoint}`, {
      signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(GITHUB_TOKEN && { Authorization: `Bearer ${GITHUB_TOKEN}` }),
      },
    })
    if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`)
    return response.json()
  }
  let runId = null
  try {
    runId = await findReusableCiRun({ sha, repository: GITHUB_REPOSITORY, read })
  } catch (error) {
    console.log(`CI evidence unavailable: ${error.message}`)
  }
  console.log(
    runId === null
      ? 'No verified full CI run; running full release checks.'
      : `Reusing full CI run ${runId} for release commit ${sha}.`
  )
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `reuse=${runId !== null}\n`)
}

if (isDirectExecution(import.meta.url)) {
  await main(process.argv[2])
}
