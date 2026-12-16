import Link from 'next/link'

import { isStaffUser } from '@/access'
import { DEMO_DATA_FIELD } from '@/access/viewer'
import { Badge, Card } from '@/components/ui'
import { getCurrentUser } from '@/lib/auth'
import { getPayloadClient } from '@/lib/payload'
import { SEED_USERS } from '@/seed/data'

import { getAudience } from '../audience'
import { CodeSample, ShowcaseSection, WiringNotes } from '../ShowcaseSection'

const linkClass = 'font-semibold text-clay underline-offset-4 hover:underline'

const DEFINITION = `export const perms = definePermissions({
  scopes: { workshop: { collection: 'workshops' } },
  collections: {
    workshops: ['read', 'create', 'update', 'delete', 'publish'],
    sessions: { actions: ['read', 'create', 'update', 'delete'], scopedBy: { workshop: 'workshop' } },
    bookings: { actions: ['read', 'update', 'delete'], scopedBy: { workshop: 'workshop' } },
  },
  custom: ['shop:manage'],
})`

const ACCESS = `// src/collections/Bookings.ts
read: perms.anyOf(
  // A member reads their own bookings.
  ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
  // Staff read the bookings of the workshops they hold bookings:read in.
  perms.can('bookings:read'),
),`

const GRANT = `await payload.create({
  collection: 'permission-grants',
  data: {
    holder: { relationTo: 'users', value: noor.id },
    scope: { relationTo: 'workshops', value: glazeLab.id },
    roles: [instructorRole.id],
  },
})`

const INSTRUCTOR = SEED_USERS.instructor

/** The login page with the instructor chosen in the account picker. It leads to the admin panel. */
const SIGN_IN = `/login?account=${encodeURIComponent(INSTRUCTOR.email)}`

/** The title of a document a relationship holds, when it was read with the document filled in. */
const titleOf = (value: unknown, field: string): string | null =>
  value && typeof value === 'object' && field in value
    ? String((value as Record<string, unknown>)[field])
    : null

/**
 * Showcase for @xtr-dev/payload-permissions: the staff roles as the database has them now, who
 * holds one in which workshop, and what to try as the instructor.
 */
export const PermissionsShowcase = async () => {
  const [payload, { audience, adminLogin }, user] = await Promise.all([
    getPayloadClient(),
    getAudience(),
    getCurrentUser(),
  ])
  // What a role allows is no secret on this page: the list is in the site's source as well.
  const { docs: roles } = await payload.find({
    collection: 'roles',
    sort: 'label',
    depth: 0,
    limit: 20,
    overrideAccess: true,
  })
  // The seeded grants only. A grant names its holder, and on a site where the admin gave a
  // visitor's account a grant, that visitor's name stays off this page.
  const { docs: grants } = await payload.find({
    collection: 'permission-grants',
    where: { [DEMO_DATA_FIELD]: { equals: true } },
    depth: 1,
    limit: 50,
    overrideAccess: true,
  })
  const asInstructor = isStaffUser(user)

  return (
    <ShowcaseSection
      id="permissions"
      title="Roles for studio staff"
      summary="An instructor edits the workshops she teaches and sees who booked them, and nothing of the other workshops. Her role is a document that the studio admin edits in the admin panel, and a grant gives it to her for one workshop at a time."
      audience={
        asInstructor ? (
          <>
            You are signed in as {user?.name}, an instructor. Open the{' '}
            <Link href="/admin" className={linkClass}>
              admin panel
            </Link>{' '}
            and follow the steps on this page.
          </>
        ) : audience === 'admin' ? (
          <>
            You are the studio admin and pass every check. Edit the{' '}
            <Link href="/admin/collections/roles" className={linkClass}>
              roles
            </Link>{' '}
            and the{' '}
            <Link href="/admin/collections/permission-grants" className={linkClass}>
              grants
            </Link>{' '}
            in the admin panel, then sign in as {INSTRUCTOR.name} to see the change.
          </>
        ) : (
          <>
            <Link href={SIGN_IN} className={linkClass}>
              Sign in as {INSTRUCTOR.name}
            </Link>{' '}
            ({INSTRUCTOR.email}), who teaches two of the six workshops, and open the admin panel.
          </>
        )
      }
      tryIt={[
        ['Sign in as the instructor', SIGN_IN],
        ['Her workshops in the admin panel', '/admin/collections/workshops'],
        ['Her bookings', '/admin/collections/bookings'],
      ]}
      tone="paper"
      wiring={
        <>
          <CodeSample
            caption="The capabilities are defined in code (src/permissions.ts). A workshop is a scope, and a session and a booking belong to the scope of their workshop:"
            code={DEFINITION}
          />
          <CodeSample caption="A collection checks them in its access:" code={ACCESS} />
          <CodeSample
            caption="The seed gives the instructor her role in one workshop with a grant:"
            code={GRANT}
          />
          <WiringNotes
            notes={[
              <>
                For a user who holds a capability in some workshops only,{' '}
                <code className="font-mono">perms.can</code> returns a query constraint, so the
                bookings list in the admin panel holds the bookings of those workshops.
              </>,
              <>
                <code className="font-mono">workshops:publish</code> is a capability the site checks
                itself. Without it a change to a workshop is saved as a draft, and the public page
                keeps showing the published workshop.
              </>,
              <>
                Kiln kept its own <code className="font-mono">role</code> field on the user. It says
                who is a member, staff, the read-only viewer or the admin. The admin passes every
                check through the plugin’s <code className="font-mono">superAdmin</code> option, and
                the plugin decides what staff may do.
              </>,
              <>
                The Shop role holds <code className="font-mono">shop:manage</code>, which the shop
                plugin’s <code className="font-mono">isAdmin</code> option asks for. No demo account
                has it, because it reads every visitor’s orders.
              </>,
              'The instructor account is shared by everyone who visits the demo. It reads the seeded bookings only, never what another visitor booked, and it cannot publish, so nothing it does changes the public site.',
            ]}
          />
        </>
      }
    >
      <div className="space-y-4">
        <Card as="section" className="p-6" aria-labelledby="permissions-demo-heading">
          <h3 id="permissions-demo-heading" className="text-2xl text-ink">
            Try it as {INSTRUCTOR.name}
          </h3>
          <ol className="prose-kiln mt-3 text-base" data-testid="showcase-permissions-steps">
            <li>
              Open <strong>Bookings</strong> in the admin panel. The list holds the bookings of
              Hand-Building and Glaze Lab, the two workshops she teaches, with the member who made
              each. The studio has more bookings, and she does not see them.
            </li>
            <li>
              Open <strong>Workshops</strong> and then Glaze Lab. She can change it and save a
              draft. There is no Publish button, “Revert to published” is refused with the reason,
              and the{' '}
              <Link href="/workshops/glaze-lab" className={linkClass}>
                public page
              </Link>{' '}
              stays as it was.
            </li>
            <li>
              Open another workshop, such as Mugs &amp; Handles. She reads it, as every visitor
              does, and cannot change it.
            </li>
            <li>
              Open <strong>Permission Grants</strong>. It lists her own two grants: the Instructor
              role, once for each workshop.
            </li>
            {adminLogin && (
              <li>
                Sign in as the admin, add <code className="font-mono">workshops:publish</code> to
                the Instructor role, and sign in as {INSTRUCTOR.name} again. The Publish button is
                there, without a deploy.
              </li>
            )}
          </ol>
        </Card>

        <div className="grid gap-4 sm:grid-cols-2">
          <Card className="p-5">
            <p className="font-semibold text-ink">Roles, as stored now</p>
            {roles.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">No roles yet.</p>
            ) : (
              <ul className="mt-2 space-y-3 text-sm text-ink-soft" data-testid="showcase-roles">
                {roles.map((role) => (
                  <li key={role.id}>
                    <span className="font-semibold text-ink">{role.label}</span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      {(role.capabilities ?? []).map((capability) => (
                        <Badge key={capability}>
                          <code className="font-mono">{capability}</code>
                        </Badge>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card className="p-5">
            <p className="font-semibold text-ink">Who holds a role where</p>
            {grants.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">
                No grants yet. Run <code className="font-mono">pnpm seed</code> for demo data.
              </p>
            ) : (
              <ul className="mt-2 space-y-2 text-sm text-ink-soft" data-testid="showcase-grants">
                {grants.map((grant) => (
                  <li key={grant.id}>
                    <span className="font-semibold text-ink">
                      {titleOf(grant.holder.value, 'name')}
                    </span>
                    {': '}
                    {(grant.roles ?? [])
                      .map((role) => titleOf(role, 'label'))
                      .filter(Boolean)
                      .join(', ')}{' '}
                    in {titleOf(grant.scope.value, 'title')}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </ShowcaseSection>
  )
}
