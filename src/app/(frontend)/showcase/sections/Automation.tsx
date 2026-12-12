import Link from 'next/link'

import { Alert, Badge, Card } from '@/components/ui'
import { isAdminUser } from '@/access'
import { getCurrentUser } from '@/lib/auth'
import { getRecentRuns, getScheduleStatus, getStudioLog } from '@/lib/automation'
import { formatDate, formatTime } from '@/lib/format'
import { getPayloadClient } from '@/lib/payload'
import {
  automationWorkflows,
  KILN_ALERT_THRESHOLD_C,
  KILN_ALERT_WEBHOOK_PATH,
  UNPAID_ORDER_MINUTES,
  WORKFLOW_SLUGS,
} from '@/seed/automation'

import { ShowcaseSection } from '../ShowcaseSection'
import { DigestButton } from './automation/DigestButton'
import { RunList } from './automation/RunList'
import { WorkflowCard } from './automation/WorkflowCard'

/** The workflow definitions as seeded; the secret is not needed to draw them. */
const WORKFLOWS = automationWorkflows({ webhookSecret: '' })

const CURL_EXAMPLE = `curl -X POST http://localhost:3000/api/automation/webhooks/${KILN_ALERT_WEBHOOK_PATH} \\
  -H "X-Webhook-Secret: $AUTOMATION_WEBHOOK_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"kiln": "Big Bertha", "temperatureC": 1290}'`

/** Showcase for @xtr-dev/payload-automation: the seeded workflows, their latest runs and the studio log. */
export const AutomationShowcase = async () => {
  const [payload, user] = await Promise.all([getPayloadClient(), getCurrentUser()])
  const isAdmin = isAdminUser(user)
  const [runs, log, morningReport] = await Promise.all([
    getRecentRuns(payload, { limit: 5, includeErrors: isAdmin }),
    getStudioLog(payload, 5),
    getScheduleStatus(payload, WORKFLOW_SLUGS.morningReport),
  ])

  return (
    <ShowcaseSection
      id="automation"
      pkg="@xtr-dev/payload-automation"
      title="Workflows started by a booking, a webhook or a schedule"
      intro="Seven workflows, defined in code, do the studio’s routine jobs. They run when a booking or a shop order is paid, when the kiln reports a high temperature, when the opening hours change, and on a schedule."
      features={[
        'A collection hook with a JSONata condition starts a workflow when a booking moves to paid.',
        'That workflow checks that the mailing plugin queued the confirmation email and the notifications plugin posted the inbox message. Then it sends the member a what-to-bring note, unless it sent one before.',
        `A webhook behind a hashed secret takes kiln readings. A reading at or above ${KILN_ALERT_THRESHOLD_C} °C pages the kiln technician and posts studio news to the members.`,
        'A global hook starts a workflow when the opening hours change in Site settings.',
        'A cron trigger in the studio’s timezone writes a morning report at 07:00. Payload’s job scheduler fires it, and instrumentation.ts boots Payload with its job crons when the server starts, so schedules do not wait for the first visitor.',
        'A manual trigger starts one workflow, the studio digest, from server code. Only admins get the button for it.',
        'The steps read documents, create documents, call an HTTP endpoint and send email through a custom step. A step can depend on other steps, carry a condition and use the output of earlier steps.',
        'Each workflow declares its error handling and a run timeout in code. The HTTP call that pages the kiln technician also declares retries: it is tried up to three times before the run fails.',
        `A second custom step cancels shop orders left unpaid for ${UNPAID_ORDER_MINUTES} minutes. It runs every minute, and a run that cancelled nothing is discarded, so it leaves nothing in the run history.`,
        'Every other run is kept with the result of each step, on this page and in the admin panel.',
        'A field policy lets workflows see four fields of a shop order and nothing else. The order’s secret access token and the customer’s details never reach a run, a step or an expression.',
        'The seeded workflows act with full access. A workflow that an admin builds in the admin panel acts with that admin’s own access.',
      ]}
      usedOn={[
        ['Run history', '/showcase/automation'],
        ['Workflows (admin)', '/admin/collections/workflows'],
        ['Workflow runs (admin)', '/admin/collections/workflow-runs'],
      ]}
      status="live"
      tone="paper"
    >
      <div className="space-y-6">
        <Card as="section" className="p-6" aria-labelledby="automation-workflows-heading">
          <h3 id="automation-workflows-heading" className="text-2xl text-ink">
            The seven workflows
          </h3>
          <p className="mt-2 text-sm text-ink-soft">
            They are defined in <code className="font-mono">src/seed/automation.ts</code>. The
            plugin creates them when the server starts, updates them when that file changes, and
            keeps them read-only in the admin panel.
          </p>
          <ul className="mt-4 space-y-3">
            {WORKFLOWS.map((workflow) => (
              <WorkflowCard
                key={workflow.slug}
                workflow={workflow}
                schedule={workflow.slug === WORKFLOW_SLUGS.morningReport ? morningReport : null}
              />
            ))}
          </ul>
        </Card>

        <Card as="section" className="p-6" aria-labelledby="automation-runs-heading">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="automation-runs-heading" className="text-2xl text-ink">
              Latest runs
            </h3>
            <Link
              href="/showcase/automation"
              className="text-sm font-semibold text-clay underline-offset-4 hover:underline"
            >
              Full run history
            </Link>
          </div>
          <RunList runs={runs} adminLinks={isAdmin} />
        </Card>

        <Card as="section" className="p-6" aria-labelledby="automation-log-heading">
          <h3 id="automation-log-heading" className="text-2xl text-ink">
            Studio log
          </h3>
          <p className="mt-2 text-sm text-ink-soft">
            Every entry here was written by a workflow step.
          </p>
          {log.length === 0 ? (
            <p className="mt-3 text-ink-soft">The log is empty.</p>
          ) : (
            <ul className="mt-2 divide-y divide-line" data-testid="studio-log">
              {log.map((entry) => (
                <li key={entry.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-ink">{entry.title}</p>
                    {entry.severity === 'warning' && <Badge tone="warning">Warning</Badge>}
                  </div>
                  {entry.message && <p className="text-sm text-ink-soft">{entry.message}</p>}
                  <p className="mt-1 text-xs text-ink-soft">
                    {formatDate(entry.createdAt)}, {formatTime(entry.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card as="section" className="p-6" aria-labelledby="automation-try-heading">
          <h3 id="automation-try-heading" className="text-2xl text-ink">
            Start a run yourself
          </h3>
          <ul className="prose-kiln mt-3 text-base">
            <li>
              <strong className="text-ink">Confirm a booking:</strong> sign in as the admin, open a
              pending booking in the admin panel and set its status to Paid.
            </li>
            <li>
              <strong className="text-ink">Change the opening hours</strong> in Site settings.
            </li>
            <li>
              <strong className="text-ink">Leave the dev server running overnight:</strong> the job
              runner checks the schedule every minute, so the morning report shows up in the studio
              log (and the admin’s captured mail) shortly after 07:00.
            </li>
            <li>
              <strong className="text-ink">Post a kiln reading</strong> at or above{' '}
              {KILN_ALERT_THRESHOLD_C} °C (lower readings are skipped by the trigger condition).
              Without the secret the webhook answers 401. Locally,{' '}
              <code className="font-mono">bash scripts/kiln-alert.sh</code> does it for you.
            </li>
          </ul>
          <pre className="mt-4 overflow-x-auto rounded-xl bg-ink p-4 font-mono text-xs leading-relaxed text-paper">
            <code>{CURL_EXAMPLE}</code>
          </pre>
          {isAdmin ? (
            <DigestButton />
          ) : (
            <p className="mt-4 text-sm text-ink-soft">
              Signed in as an admin, you get a button here that runs the “Studio digest” workflow
              through its manual trigger and shows the result.
            </p>
          )}
        </Card>

        <Alert tone="warning" title="What the plugin cannot do yet">
          A manual trigger can only be started from server code. The admin panel has no run button,
          so the “Run the studio digest now” button that admins get on this page calls the plugin’s
          server API.
        </Alert>
      </div>
    </ShowcaseSection>
  )
}
