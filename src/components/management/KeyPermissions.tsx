import type { PermissionDefinition } from '../../types/apiKey.js'

/** How many collections a line names before it says "and 5 more". */
const NAMED = 3

/** What a key may do, in groups of collections with the same actions. */
export function permissionGroups(
  permissions: Record<string, string[]> | null | undefined,
  definitions: PermissionDefinition[],
): { action: string; names: string[]; all: boolean }[] {
  const groups = new Map<string, string[]>()
  for (const [slug, actions] of Object.entries(permissions ?? {})) {
    if (actions.length === 0) continue
    // 'create', 'update' and 'delete' come from keys that were not made on this page. They count as writing.
    const writes = actions.some((action) => ['write', 'create', 'update', 'delete'].includes(action))
    const action = !writes ? actions.join(', ') : actions.includes('read') ? 'read and write' : 'write'
    groups.set(action, [...(groups.get(action) ?? []), slug])
  }
  const known = new Map(definitions.map(({ slug, label }) => [slug, label]))
  return [...groups].map(([action, slugs]) => ({
    action: action.charAt(0).toUpperCase() + action.slice(1),
    names: slugs.map((slug) => known.get(slug) ?? slug),
    all: known.size > 1 && [...known.keys()].every((slug) => slugs.includes(slug)),
  }))
}

/** One line per kind of access. The full list opens on a click when a line does not name everything. */
export function KeyPermissions({ permissions, definitions }: {
  permissions: Record<string, string[]> | null | undefined
  definitions: PermissionDefinition[]
}) {
  const groups = permissionGroups(permissions, definitions)
  if (groups.length === 0) return <div>No permissions</div>

  const lines = groups.map(({ action, names, all }) => {
    const more = names.length - NAMED
    const short = all ? 'all collections' : more > 1 ? `${names.slice(0, NAMED).join(', ')} and ${more} more` : names.join(', ')
    return { action, short, full: names.join(', ') }
  })
  const summary = lines.map(({ action, short }) => <div key={action}>{action}: {short}</div>)
  if (lines.every(({ short, full }) => short === full)) return <>{summary}</>

  return (
    <details>
      <summary style={{ cursor: 'pointer' }}>
        <div style={{ display: 'inline-block', maxWidth: 'calc(100% - 1.5em)', verticalAlign: 'top' }}>{summary}</div>
      </summary>
      {lines.map(({ action, full }) => <p key={action} style={{ margin: '4px 0 0' }}>{action}: {full}</p>)}
    </details>
  )
}
