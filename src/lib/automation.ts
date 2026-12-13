import { findStepResult, triggerWorkflowById } from '@xtr-dev/payload-automation/server'
import { Cron } from 'croner'
import { createLocalReq, Forbidden, type Payload } from 'payload'

import { isAdminUser } from '@/access'
import type { StudioLog, User, Workflow, WorkflowRun } from '@/payload-types'
import {
  KILN_ALERT_WEBHOOK_PATH,
  STUDIO_DIGEST_EMAIL_STEP,
  WORKFLOW_SLUGS,
} from '@/seed/automation'

import { siteOrigin } from './siteOrigin'

/**
 * Server-side helpers for the automation showcase: a public-safe view of workflow runs, the
 * studio log, and the admin-only manual run of the "Studio digest" workflow.
 */

export type RunStatus = NonNullable<WorkflowRun['status']>
export type StepStatus = NonNullable<NonNullable<WorkflowRun['stepResults']>[number]['status']>

/** What the public may see of a workflow run: no trigger data, step inputs or outputs. */
export interface RunSummary {
  id: number
  workflowName: string
  workflowSlug: string | null
  status: RunStatus
  startedAt: string | null
  durationMs: number | null
  steps: Array<{
    /** The step's slug; null on runs stored before payload-automation 0.4.0 recorded it. */
    slug: string | null
    name: string
    status: StepStatus
    durationMs: number | null
    /** How often the step ran: 1, or more when a failed attempt was retried. */
    attempts: number
    error?: string
  }>
  /** Only filled in for admins: error messages can quote data from the run. */
  error?: string
}

const toSummary = (run: WorkflowRun, { includeErrors }: { includeErrors: boolean }): RunSummary => {
  const workflow = typeof run.workflow === 'object' ? (run.workflow as Workflow) : null
  return {
    id: run.id,
    workflowName: workflow?.name ?? 'Deleted workflow',
    workflowSlug: workflow?.slug ?? null,
    status: run.status ?? 'pending',
    startedAt: run.startedAt ?? null,
    durationMs: run.duration ?? null,
    steps: (run.stepResults ?? []).map((step) => ({
      slug: step.slug ?? null,
      name: step.stepName ?? 'Step',
      status: step.status ?? 'pending',
      durationMs: step.duration ?? null,
      // Skipped and pending steps have no attempts; runs stored before 0.5.0 have no count.
      attempts: step.attempts ?? 1,
      ...(includeErrors && step.error ? { error: step.error } : {}),
    })),
    ...(includeErrors && run.error ? { error: run.error } : {}),
  }
}

/**
 * The latest workflow runs, newest first, reduced to a public-safe summary. Runs are admin-only
 * in Payload (they hold trigger snapshots and step inputs/outputs), so this reads them with
 * overrideAccess and selects only the fields the summary needs.
 */
export const getRecentRuns = async (
  payload: Payload,
  { limit = 10, includeErrors = false }: { limit?: number; includeErrors?: boolean } = {},
): Promise<RunSummary[]> => {
  const { docs } = await payload.find({
    collection: 'workflow-runs',
    sort: '-createdAt',
    limit,
    depth: 1,
    overrideAccess: true,
    select: {
      workflow: true,
      status: true,
      startedAt: true,
      duration: true,
      error: true,
      stepResults: {
        slug: true,
        stepName: true,
        status: true,
        duration: true,
        attempts: true,
        error: true,
      },
    },
    populate: { workflows: { name: true, slug: true } },
  })
  return docs.map((run) => toSummary(run as WorkflowRun, { includeErrors }))
}

/** One run as a summary, or null when it doesn't exist. */
export const getRunSummary = async (
  payload: Payload,
  id: number | string,
  { includeErrors = false }: { includeErrors?: boolean } = {},
): Promise<RunSummary | null> => {
  const run = await payload
    .findByID({ collection: 'workflow-runs', id, depth: 1, overrideAccess: true })
    .catch(() => null)
  return run ? toSummary(run, { includeErrors }) : null
}

/** Where a scheduled workflow stands: its cron, when it runs next and when it last ran. */
export interface ScheduleStatus {
  workflowSlug: string
  schedule: string
  timezone: string | null
  /** The next cron occurrence after `now`, or null when the expression has none. */
  nextRunAt: string | null
  /** Start of the workflow's latest run, whatever started it. */
  lastRunAt: string | null
  lastRunStatus: RunStatus | null
}

/**
 * The schedule of a seeded workflow with a scheduled trigger, read from the stored trigger (so
 * a schedule or timezone changed in the admin panel shows here). The next run is computed with
 * croner, the cron library the plugin itself evaluates schedules with; the plugin fires it on the
 * first scheduler tick after that time. Returns null when the workflow or its trigger is missing.
 */
export const getScheduleStatus = async (
  payload: Payload,
  slug: string,
  now: Date = new Date(),
): Promise<ScheduleStatus | null> => {
  const { docs } = await payload.find({
    collection: 'workflows',
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 1,
    overrideAccess: true,
    select: { triggers: true },
  })
  const workflow = docs[0]
  const trigger = (workflow?.triggers ?? []).find(
    (t) => typeof t === 'object' && t.type === 'scheduled' && t.schedule,
  )
  if (!workflow || typeof trigger !== 'object' || !trigger.schedule) return null

  let nextRunAt: string | null = null
  try {
    const cron = new Cron(trigger.schedule, trigger.timezone ? { timezone: trigger.timezone } : {})
    nextRunAt = cron.nextRun(now)?.toISOString() ?? null
  } catch {
    // The plugin rejects invalid schedules on save; a stored one that croner can't read has no
    // next run to show.
  }

  const { docs: runs } = await payload.find({
    collection: 'workflow-runs',
    where: { workflow: { equals: workflow.id } },
    sort: '-createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
    select: { startedAt: true, status: true },
  })
  return {
    workflowSlug: slug,
    schedule: trigger.schedule,
    timezone: trigger.timezone ?? null,
    nextRunAt,
    lastRunAt: runs[0]?.startedAt ?? null,
    lastRunStatus: runs[0]?.status ?? null,
  }
}

/** The latest studio log entries (public read access applies). */
export const getStudioLog = async (payload: Payload, limit = 8): Promise<StudioLog[]> => {
  const { docs } = await payload.find({
    collection: 'studio-log',
    sort: '-createdAt',
    limit,
    depth: 0,
    overrideAccess: false,
  })
  return docs
}

/** A finished studio digest run, and whether its email step sent the digest. */
export interface StudioDigestRun extends RunSummary {
  emailed: boolean
}

/**
 * Runs the "Studio digest" workflow through its manual trigger and returns the finished run.
 *
 * payload-automation starts manual triggers from server code (`triggerWorkflowById`), so this is
 * the one place that does it. Only admins may: the run counts every booking and emails the result
 * to the user who asked.
 */
export const runStudioDigest = async (
  payload: Payload,
  user: User | null | undefined,
): Promise<StudioDigestRun> => {
  if (!user || !isAdminUser(user)) throw new Forbidden()

  const { docs } = await payload.find({
    collection: 'workflows',
    where: { slug: { equals: WORKFLOW_SLUGS.studioDigest } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const workflow = docs[0]
  if (!workflow) throw new Error('The studio digest workflow has not been seeded yet.')

  const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
  // A failing step resolves with status 'failed' and the failed run's id. Problems before a run
  // exists either throw (the workflow is disabled) or resolve with status 'skipped'.
  const result = await triggerWorkflowById(
    payload,
    String(workflow.id),
    'manual',
    // The admin's id, not their address: trigger data is stored with the run, and the workflow's
    // email step looks the address up from the id.
    { requestedBy: user.id, requestedAt: new Date().toISOString() },
    req,
  )
  // Nothing ran and no run exists: the workflow was unpublished (only published workflows run),
  // or its manual trigger was given a condition that this call does not meet.
  if (result.status === 'skipped') {
    throw new Error(
      result.reason === 'draft'
        ? 'The studio digest workflow is a draft. Publish it to run it.'
        : 'The studio digest workflow did not start: its trigger condition was not met.',
    )
  }
  if (result.status === 'failed') {
    payload.logger.warn({ err: result.error, runId: result.runId }, 'Studio digest run failed')
  }
  const run = await payload
    .findByID({ collection: 'workflow-runs', id: result.runId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (!run) throw new Error('The studio digest did not record a run.')
  // The email step is looked up by its slug, so renaming the step in the seed doesn't break this.
  const email = findStepResult(run.stepResults, STUDIO_DIGEST_EMAIL_STEP)
  return { ...toSummary(run, { includeErrors: true }), emailed: email?.status === 'succeeded' }
}

/**
 * The command that /showcase prints for posting a reading to the kiln alert webhook. It names
 * the address this site is configured with (`siteOrigin`), so a visitor of a deployed site who
 * copies it calls that site. Without a configured address that is `http://localhost:3000`,
 * where `pnpm dev` listens. The secret stays a shell variable: the page never shows its value.
 */
export const kilnAlertCurlExample = (
  origin: string = siteOrigin(),
): string => `curl -X POST ${origin}/api/automation/webhooks/${KILN_ALERT_WEBHOOK_PATH} \\
  -H "X-Webhook-Secret: $AUTOMATION_WEBHOOK_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"kiln": "Big Bertha", "temperatureC": 1290}'`
