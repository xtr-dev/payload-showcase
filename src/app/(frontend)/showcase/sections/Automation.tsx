import Link from 'next/link'

import { Badge, Card } from '@/components/ui'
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

import { CodeSample, ShowcaseSection, WiringNotes } from '../ShowcaseSection'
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
    getRecentRuns(payload, { limit: 3, includeErrors: isAdmin }),
    getStudioLog(payload, 5),
    getScheduleStatus(payload, WORKFLOW_SLUGS.morningReport),
  ])

  return (
    <ShowcaseSection
      id="automation"
      title="Workflows started by a booking, a webhook or a schedule"
      summary="Seven workflows, defined in code, do the studio’s routine jobs. They run when a booking or a shop order is paid, when the kiln reports a high temperature, when the opening hours change, and on a schedule."
      audience={
        isAdmin
          ? undefined
          : 'Runs show their steps and results here. Trigger data, step inputs and outputs, and the button that runs the Studio digest workflow are for admins.'
      }
      tryIt={[
        ['Run history', '/showcase/automation'],
        ['Workflows (admin)', '/admin/collections/workflows'],
        ['Workflow runs (admin)', '/admin/collections/workflow-runs'],
      ]}
      tone="paper"
      wiring={
        <>
          <WiringNotes
            notes={[
              <>
                The workflows are defined in{' '}
                <code className="font-mono">src/seed/automation.ts</code>. The plugin creates them
                when the server starts, updates them when that file changes, and keeps them
                read-only in the admin panel.
              </>,
              'The workflows use five kinds of trigger: a collection hook, a global hook, a webhook behind a hashed secret, a cron schedule in the studio’s timezone and a manual trigger. A trigger can carry a JSONata condition, as the booking hook does: it fires only when a booking moves to paid.',
              'A step can depend on other steps, carry a condition and use the output of earlier steps. Two step types are the site’s own: one sends email, the other cancels unpaid shop orders.',
              'Each workflow declares its error handling and a run timeout in code. The HTTP call that pages the kiln technician also declares retries: it is tried up to three times before the run fails.',
              `The step that cancels shop orders left unpaid for ${UNPAID_ORDER_MINUTES} minutes runs every minute. A run that cancelled nothing is discarded, so it leaves nothing in the run history. Every other run is kept with the result of each step.`,
              'A field policy lets workflows see four fields of a shop order and nothing else. The order’s secret access token and the customer’s details never reach a run, a step or an expression.',
              'The seeded workflows act with full access. A workflow that an admin builds in the admin panel acts with that admin’s own access.',
              'A manual trigger can only be started from server code. The admin panel has no run button, so the “Run the studio digest now” button that admins get on this page calls the plugin’s server API.',
            ]}
          />
          <CodeSample
            caption={`The kiln alert webhook answers 401 without its secret, and its trigger condition skips readings below ${KILN_ALERT_THRESHOLD_C} °C:`}
            code={CURL_EXAMPLE}
          />
        </>
      }
    >
      <div className="space-y-4">
        <Card as="section" className="p-6" aria-labelledby="automation-try-heading">
          <h3 id="automation-try-heading" className="text-2xl text-ink">
            Start a run yourself
          </h3>
          <ul className="prose-kiln mt-3 text-base">
            <li>
              Pay for a <Link href="/workshops">workshop booking</Link> or a{' '}
              <Link href="/shop">shop order</Link>.
            </li>
            <li>
              On your own copy of the site, post a kiln reading of {KILN_ALERT_THRESHOLD_C} °C or
              more with <code className="font-mono">bash scripts/kiln-alert.sh</code>.
            </li>
            <li>As an admin, change the opening hours in Site settings.</li>
          </ul>
          {isAdmin && <DigestButton />}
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
                <li key={entry.id} className="py-3 last:pb-0">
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

        <Card as="section" className="p-6" aria-labelledby="automation-workflows-heading">
          <h3 id="automation-workflows-heading" className="text-2xl text-ink">
            The seven workflows
          </h3>
          <p className="mt-2 text-sm text-ink-soft">
            Open one for its trigger, its condition and its steps.
          </p>
          <ul className="mt-4 space-y-2">
            {WORKFLOWS.map((workflow) => (
              <WorkflowCard
                key={workflow.slug}
                workflow={workflow}
                schedule={workflow.slug === WORKFLOW_SLUGS.morningReport ? morningReport : null}
              />
            ))}
          </ul>
        </Card>
      </div>
    </ShowcaseSection>
  )
}
