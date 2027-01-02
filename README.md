# Better Auth for Payload

`@delmaredigital/payload-better-auth`

Offer everything from email and password to passkeys and single sign-on, with one account for your site and admin panel.

- **Choose how people sign in.** Email and password, Google and other social logins, single sign-on (OIDC), passkeys, email links or email codes. Add two-factor for extra protection.
- **Get a login page that matches your setup.** The Payload admin login picks up passwords, email links and email codes when you enable them. The one-call setup also detects passkeys. To show social buttons, choose which providers to display. Screens for managing two-factor, passkeys and API keys are included.
- **Let other apps and AI assistants connect.** Your site can be the "Sign in with…" for other apps. Add an MCP server that uses it, and people can connect Claude or ChatGPT too. They approve what each one may do.
- **Build for teams.** Let people create organizations and invite members, and issue API keys with specific permissions.
- **Decide who can do what.** Write Payload access rules based on the signed-in user, their role or an API key's permissions.
- **Keep your data in your own database.** By default, users and sessions live in Payload, on Postgres, SQLite or MongoDB. Collections are created from your Better Auth options, including the plugins you write yourself.
- **Use the [Better Auth](https://better-auth.com) you already know.** Same configuration, client and docs, so your coding agent can get to work without learning another API.

Better Auth's `nextCookies()` plugin works with the Payload admin panel. Use it when your Next.js Server Actions need to set authentication cookies.

## Why another Better Auth plugin?

Payload already had one, [payload-auth](https://github.com/payload-auth/payload-auth). We wanted something less opinionated: you keep your own Better Auth setup, every Better Auth plugin gets its collections, and we leave out extras that sites do differently, such as admin invitations. We use it in our own sites, so we keep it current.

If you want those extras ready-made, payload-auth may suit you better. [See how the two compare](https://plugins.delmaredigital.com/docs/better-auth/why).

<p align="center">
  <a href="https://github.com/delmaredigital/dd-starter"><img src="https://img.shields.io/badge/Starter_Template-Use_This-blue?style=for-the-badge&logo=github&logoColor=white" alt="Starter Template - Use This"></a>
</p>

<p align="center">
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fdelmaredigital%2Fdd-starter&project-name=my-payload-site&build-command=pnpm%20run%20ci&env=PAYLOAD_SECRET,BETTER_AUTH_SECRET&stores=%5B%7B%22type%22%3A%22integration%22%2C%22protocol%22%3A%22storage%22%2C%22productSlug%22%3A%22neon%22%2C%22integrationSlug%22%3A%22neon%22%7D%2C%7B%22type%22%3A%22blob%22%7D%5D"><img src="https://vercel.com/button" alt="Deploy with Vercel" height="32"></a>
</p>

<a id="documentation"></a>

**Documentation:** [plugins.delmaredigital.com/docs/better-auth](https://plugins.delmaredigital.com/docs/better-auth) · [Overview](https://plugins.delmaredigital.com/better-auth) · [DeepWiki](https://deepwiki.com/delmaredigital/payload-better-auth)

> ⚠️ **Upgrading from before 0.40?** Check two things first. Without access rules on your users collection, any signed-in user can become an admin. And rules that check `req.user.role` themselves also let in API keys and OAuth access tokens: use `isAdmin()`. See [Upgrade notes](#upgrade-notes).

## Install

```bash
pnpm add @delmaredigital/payload-better-auth better-auth
```

You need matching Payload packages (3.95.0 or later 3.x, or 4.0.0-beta.15 or later), Better Auth 1.7.7 or later 1.x, Next.js 16.4.5 or later 16.x, React `~19.2.9 || ^19.3.1` and Node `^22.23.5 || ^24.22.3 || >=26.13.1`. Payload 4 itself needs React 19.3.1 and Node 24.22.3.

## Quick Start

### 1. Configure Payload and Better Auth

```ts
// src/payload.config.ts
import { postgresAdapter } from '@payloadcms/db-postgres'
import { payloadBetterAuth } from '@delmaredigital/payload-better-auth'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { buildConfig } from 'payload'

const options = {
  emailAndPassword: { enabled: true },
} satisfies BetterAuthOptions

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET!,
  db: postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }),
  plugins: [payloadBetterAuth({ options, auth: options => betterAuth(options) })],
})
```

Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` for your site. Add Better Auth plugins to `options.plugins` once. The same options configure their collections, the admin UI and the auth instance. Use `PayloadWithAuth<typeof options>` to type `payload.betterAuth.api`.

The plugin creates the users collection and makes the first registered user an admin. Better Auth’s `user.additionalFields` become Payload fields automatically, and a field you define yourself takes precedence. If you declare the role field, set `input: false` so only server-side code can assign it. Members can read their own record and update their name. If you already have a users collection, keep it when switching setups. Its fields, access rules, versions and authorship settings stay in effect. Missing access rules receive the quick-start defaults. For the built-in admin login, include the role in Better Auth’s user schema so it appears in the session. A collection using Payload login must explicitly set `auth.disableLocalStrategy: true` to switch.

### Naming the role field

Set `roleField` to the stored name if you use a field other than `role`. For example, when Better Auth stores `role` under `fieldName: 'roles'`, pass `roleField: 'roles'` to `payloadBetterAuth()`. The first-user hook, access helpers and admin login use that field. `firstUserAdmin.adminRole` chooses who can manage users (default `admin`), and `admin.login.requiredRole` chooses who can open the panel.

### 2. Client-Side Auth

```ts
// src/lib/auth/client.ts
'use client'

import { createAuthClient } from '@delmaredigital/payload-better-auth/client'

export const authClient = createAuthClient()
export const { useSession, signIn, signUp, signOut } = authClient
```

If your site uses Better Auth plugins with a client counterpart, list those client plugins inline in `createAuthClient({ plugins: [...] })` to keep their methods typed.

### 3. Server-Side Session

```tsx
import config from '@payload-config'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import { getServerSession } from '@delmaredigital/payload-better-auth'

export default async function Dashboard() {
  const payload = await getPayload({ config })
  const headersList = await headers()
  const session = await getServerSession(payload, headersList)

  if (!session) { redirect('/login') }

  return <div>Hello {session.user.name}</div>
}
```

Sessions slide the way Better Auth documents (`session.updateAge`): once the refresh window is reached, `getSession()` extends the session row and issues a refreshed cookie. `betterAuthStrategy` forwards that `Set-Cookie` on every Payload REST and GraphQL request, so the browser's cookie moves with the database. Where there is no response to carry a cookie — server components, `getServerSession()`, `payload.auth({ headers })` — the session is read without refreshing it, so the two can never drift apart. To let a Local API call refresh the session, tell Payload it may set headers and forward what it hands back:

```ts
// app/api/whoami/route.ts
import config from '@payload-config'
import { getPayload } from 'payload'

export async function GET(req: Request) {
  const payload = await getPayload({ config })
  const { user, responseHeaders } = await payload.auth({ headers: req.headers, canSetHeaders: true })
  return Response.json({ user }, { headers: responseHeaders })
}
```

**That's it!** The plugin automatically registers auth API endpoints at `/api/auth/*`, injects admin UI components, and handles session management.

The one-call setup derives Better Auth's `basePath` from Payload's API route and the auth mount. With the passkey plugin installed and listed in `options.plugins`, it selects the passkey login page automatically.

### Set it up in separate steps

When moving to the one-call setup, `firstUserAdmin.adminRole` also sets the default role for panel login, API-key management and administrator access to generated auth collections. Explicit panel and key-management settings still apply. Keep your existing Users collection to preserve its role column. On a generated collection, a role declared by Better Auth or one of its plugins uses its declared field type. For example, replacing an existing select with the admin plugin’s string role changes a Postgres enum column to `varchar`. Only the built-in fallback creates a select with the default and administrator roles.

You can still define your Users collection with `betterAuthStrategy()`, generate plugin collections with `betterAuthCollections()`, and initialize Better Auth with `createBetterAuthPlugin()` and `payloadAdapter()`. Pass the same Better Auth options to the collection generator, auth factory and admin UI. See the [manual setup and users collection](https://plugins.delmaredigital.com/docs/better-auth/quick-start).

---

## Payload 4

The same package runs on Payload 3 and Payload 4, from 4.0.0-beta.15. Payload 4 is still a beta, so pin its exact version.

The plugin puts the right admin components in your config by itself. If you name or import components yourself, some paths end in `/payload-4` on Payload 4, such as `@delmaredigital/payload-better-auth/rsc/payload-4`.

See the [Payload 4 guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading/payload-4) for the full list, and to move a site from Payload 3, or from the earlier `@next` release line.

## Upgrade notes

> **Upgrading to 0.42?** If your `customizeCollection` callback replaces the access rules on a built-in Better Auth collection, startup lists the omitted operations that now receive the plugin defaults. To continue allowing signed-in Better Auth users to perform an operation, return an explicit rule such as `update: ({ req }) => Boolean(req.user)`.

> ⚠️ **Upgrading to 0.40?** If your users collection has no `create`, `update` and `delete` rules, as in this README before 0.40, any signed-in user can make themselves an admin. Add [the users collection rules](https://plugins.delmaredigital.com/docs/better-auth/quick-start) and check who has the admin role. Also, `isAdmin()` and the other role helpers now refuse OAuth access tokens and API keys, which used to act with all rights of their owner. If your own rules check `req.user.role === 'admin'`, as this README once showed, those still let them in: use `isAdmin()`. [Upgrade guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading/v0-40)

> ⚠️ **Upgrading to 0.15?** Upgrade Payload and your matching database adapter to 3.95.0 or later 3.x first. Earlier SQL adapters can report a failed commit as a successful save. Check your Node, Next.js and React versions before installing. [Upgrade guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading/v0-15)

> ⚠️ **0.14.0 raises the minimum peer versions, for security fixes only.** Better Auth `>=1.7.7` (critical Magic Link account takeover, fixed 1.7.7), Next.js `>=16.4.1` (two critical RCEs, fixed 16.4.1), Payload `>=3.90.0` (about twenty advisories, several critical, fixed 3.90.0) and Node `>=22.23.4` (Node 20 is end-of-life and unpatched). The plugin's own behaviour is unchanged. **If you applied the 0.11.0 `account.issuer` migration, run the cleanup migration first** (Better Auth 1.7.3 reverted that schema; see below). If you cannot upgrade a peer yet, stay on 0.13.2 and apply the upstream workarounds; details and links in the [CHANGELOG](CHANGELOG.md#0140---2026-10-22).

> **Upgrading from 0.12 to 0.13?** No code, config or data changes are needed; 0.13.0 is not breaking, despite the minor bump. One behavior to know: `payload.auth({ headers })` no longer extends the session unless you pass `canSetHeaders: true` and forward `responseHeaders`, so a call that can't deliver a refreshed cookie is now a pure read. 0.13.2 adds the optional [`roleField`](#naming-the-role-field) setting.
>
> **Upgrading from 0.11 or earlier?** Read the [upgrade guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading) before you bump. 0.11 requires Better Auth 1.7, and 0.12 changed how array fields are stored ([migration steps](#migrating-stringified-arrays-0120)). Every release's details are in the [CHANGELOG](CHANGELOG.md).
>
> **Already ran the 0.11.0 `account.issuer` migration?** Better Auth 1.7.3 reverted that schema. Before moving past Better Auth 1.7.2, drop the `NOT NULL` on `issuer` and the unique `(issuer, accountId)` index, or sign-ups and account links fail. Details in the [CHANGELOG](CHANGELOG.md#0140---2026-10-22).

## Atomic operations

Better Auth 1.7 requires every database adapter to implement two atomic primitives, and calls them on paths you are almost certainly using:

| Primitive | Used by |
| --- | --- |
| `consumeOne` | Single-use credentials — email verification, password reset, magic links, email OTP, device-authorization codes |
| `incrementOne` | Guarded counters — API-key quota and rate limits, two-factor backup codes, team member counts |

On Postgres, eligible flat collections and supported predicates use one guarded SQL statement through Payload's existing Drizzle connection:

- **`consumeOne`** uses `DELETE … RETURNING`, returning the row only to the caller whose statement removed it.
- **`incrementOne`** uses `UPDATE … SET counter = COALESCE(counter, 0) + delta … RETURNING`, so concurrent increments accumulate without a read-then-write race. Both statements select at most one identity and re-assert the caller's guard on the outer write, where Postgres rechecks it after waiting for a concurrent writer. A guard miss returns `null`.

Configure this behavior with `adapterConfig.atomicWrites`:

```ts
payloadAdapter({
  payloadClient: payload,
  adapterConfig: { atomicWrites: 'auto' }, // default
})
```

| Mode | Path selection for `incrementOne` and `consumeOne` |
| --- | --- |
| `'auto'` (default) | Uses atomic Postgres when the sanitized collection has no trash, versions/drafts, or collection/field hooks other than field `beforeDuplicate`. Nested fields and read hooks are included in the check; empty hook arrays are allowed. Each refusal warns once per collection and reason, then uses the non-atomic Local API. |
| `'always'` | Allows atomic Postgres even with hooks, after application review. Throws if an otherwise eligible collection/request cannot run atomically. Trash and versions/drafts still require the Local API, with a warning once per collection and reason. |
| `'never'` | Always uses the Local API. |

**The atomic SQL path does not run Payload collection or field hooks.** This includes validation, change, delete, operation, and read hooks. For a hook-only refusal, review the hooks before choosing `'always'` to bypass them. Payload's default `beforeDuplicate` hooks on unique fields do not disqualify a collection because they never run on update/delete. Admin `baseFilter`/`baseListFilter` do not apply to these Local API operations and do not disqualify atomic writes. Virtual, `join`, and `ui` fields have no stored columns and are ignored during column eligibility checks.

The policy inspects sanitized collection configuration once per collection and caches its decision for the adapter instance; configure collections before using the adapter. Policy refusals in `'auto'` and `'always'` always emit `console.warn` once per collection and distinct reason. SQL compatibility failures (missing connection/table/column metadata, unsupported stored fields or writes, untranslatable predicates) always emit `console.error` once per collection and distinct reason. In `'auto'`, these failures use the Local API and its concurrency limits; `'always'` throws instead. With `enableDebugLogs: true`, the adapter additionally logs the first atomic execution and first fallback per collection. Other adapter methods continue to use the Local API.

Under `'always'`, an untranslatable predicate shape introduced by a future Better Auth release will throw until this adapter is patched, which is why `'auto'` is the default.

**Dependency:** `drizzle-orm` is a regular dependency pinned to `0.45.2`, matching Payload 3.92.1, and is installed automatically with this package; no consumer action is needed. Static imports include atomic SQL in production Next.js/Vercel/standalone bundles without runtime adapter-package discovery. A compatibility test compares our pin with the installed dev Payload dependency. Separately, the daily [Payload Drizzle canary](.github/workflows/payload-drizzle-canary.yml) compares the latest published `@payloadcms/drizzle` requirement with our pin and opens or updates an issue labelled `payload-drizzle-canary` on drift, even before we bump dev Payload.

**Fallback and limits:** Other stores keep the existing Local API path. On Postgres, unsupported stored shapes (such as localized or has-many fields) and untranslatable predicates log an error and fall back in `'auto'`, or throw in `'always'`. Supported predicates are scalar `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, and scalar-array `in`, with the existing AND/OR grouping and explicit NULL semantics. Unsupported predicates include nested paths, JSON predicates, insensitive mode, and other operators.

Malformed IDs are handled more strictly than Payload's query builder, which validates primary-key UUIDs but passes relationship UUIDs through: here invalid UUIDs or nonnumeric serial primary/relationship IDs never match, including for `ne`. This prevents an invalid exclusion from broadening a credential write to all non-null rows. Explicit `null` keeps its existing semantics. The Local API fallback reads before deleting by id or updating with a compare-and-swap guard (up to five attempts); Payload can resolve that guard before its internal write, so concurrent calls can still lose counter updates or consume a token more than once.

## Migrating stringified arrays (0.12.0)

Releases up to 0.11.3 reported `supportsArrays: false` to Better Auth, so every
`string[]` / `number[]` value was `JSON.stringify`'d on its way into Payload.
Those columns hold `'["a","b"]'` where an array belongs. From 0.12.0 the adapter
stores arrays natively, so those rows need converting once.

**If you don't use the oauth-provider plugin and have no array-typed
`additionalFields`, there is nothing to do** — nothing else in Better Auth uses an
array field.

**Use 0.12.1 or later.** On 0.12.0 this migration was a silent no-op on Postgres:
it reported `converted: 0` against databases that were not clean. Payload writes
these fields to a `jsonb` column, so a stringified value is stored as a *jsonb
string*; on read node-postgres parses the jsonb and hands drizzle a JS string,
and drizzle's `PgJsonb.mapFromDriverValue` parses it a second time. The stored
string becomes an array before Payload sees it, so a stringified row and a native
one are indistinguishable through `payload.find()`. 0.12.1 censuses the stored
shape in SQL instead. If you ran the 0.12.0 migration, re-run it.

### 1. Migrate

```ts
import { migrateStringifiedArrays } from '@delmaredigital/payload-better-auth'
import { betterAuthOptions } from './lib/auth/config'

const results = await migrateStringifiedArrays({
  payload,
  betterAuthOptions,
  dryRun: true, // drop this once the report looks right
})
console.table(results)
// [{ collection: 'oauthClients', field: 'redirectUris', scanned: 12,
//    converted: 12, skipped: 0, observedVia: 'stored-shape' }, …]
```

It derives the fields to convert from your own Better Auth schema rather than a
hardcoded list, so it covers whatever plugins you run, and it's safe to re-run —
values already stored as arrays are left alone, and a string that doesn't parse to
an array is skipped and counted rather than guessed at.

Read `observedVia` alongside `converted`. On Postgres it must say `stored-shape`;
`local-api` there would mean the count came from the laundered value and is not
trustworthy. If the stored shape can't be inspected at all, the migration throws
rather than reporting a clean database.

### 2. Verify against the database

`converted: 0` is only good news if the census could see the stored shape. Confirm
independently:

```sql
SELECT jsonb_typeof(scopes) AS shape, count(*)
FROM oauth_access_tokens GROUP BY 1;
```

You want only `array` (and `null`). Any `string` rows are unconverted. To fix them
outside the plugin:

```sql
UPDATE oauth_access_tokens
SET scopes = (scopes #>> '{}')::jsonb
WHERE jsonb_typeof(scopes) = 'string';
```

### 3. Only then, remove your own workarounds

If you were writing `JSON.stringify(uris)` into these columns, or parsing them back
out on read, drop that — after migrating, the column holds one shape.

**Do this last, and only after step 2 reads clean.** Removing a tolerant parse
while unconverted rows remain is what turns this into an incident: raw SQL reads
carry no column type, so they bypass drizzle's mapper and still see the string.
Code that reads `redirect_uris` via `drizzle.execute(sql`…`)` — a DCR connector
gate, a consent screen — would get `[]` from an unconverted row. For a
redirect-URI allowlist that's a hard lockout of a legitimate connector.

That raw-SQL path is also the real exposure of leaving rows unmigrated. Better
Auth's own reads go through Payload, where the double-parse launders the value, so
`/oauth2/authorize` keeps working — the damage is confined to code that queries
these columns directly.

## Upgrading Better Auth

Generated collections follow the **installed Better Auth schema**. With the SQL
adapters (Postgres/SQLite), after **any `better-auth` bump, including a patch**,
run `payload migrate:create` and read the diff before deploying. A new `NOT NULL`
column on a populated table needs a backfill before enforcing the constraint; a
proposed column drop needs you to confirm nothing still reads it.

`payload migrate:create` compares against the last migration's snapshot, rather
than the live database. An empty migration does not prove the database matches;
check the actual columns if in doubt. Dev `push` mode applies the same changes
without asking.

This repo keeps schema snapshots and runs a daily CI canary against the latest
Better Auth to catch drift. The [CHANGELOG](CHANGELOG.md) documents the Better Auth
schema changes this repo detects; review it alongside your own migration diff.

---

For MongoDB setup, API reference, customization, access control helpers, API key scopes, plugin compatibility, UI components (2FA, passkeys, password reset, passwordless login via magic-link & email-OTP), recipes, and types — see the **[full documentation](https://plugins.delmaredigital.com/docs/better-auth)**.

## License

MIT
