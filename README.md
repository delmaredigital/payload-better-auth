# Better Auth for Payload

`@delmaredigital/payload-better-auth`

Offer everything from email and password to passkeys and single sign-on, with one account for your site and admin panel.

- **Choose how people sign in.** Email and password, Google and other social logins, single sign-on (OIDC), passkeys, email links or email codes. Add two-factor for extra protection.
- **Get a login page that matches your setup.** The Payload admin login picks up passwords, email links and email codes when you enable them. Passkeys and social buttons each take one more setting. Screens for managing two-factor, passkeys and API keys are included.
- **Let other apps and AI assistants connect.** Your site can be the "Sign in with…" for other apps. Add an MCP server that uses it, and people can connect Claude or ChatGPT too. They approve what each one may do.
- **Build for teams.** Let people create organizations and invite members, and issue API keys with specific permissions.
- **Decide who can do what.** Write Payload access rules based on the signed-in user, their role or an API key's permissions.
- **Keep your data in your own database.** By default, users and sessions live in Payload, on Postgres, SQLite or MongoDB. Collections are created from your Better Auth options, including the plugins you write yourself.
- **Use the [Better Auth](https://better-auth.com) you already know.** Same configuration, client and docs, so your coding agent can get to work without learning another API.

Leave out Better Auth's `nextCookies()` plugin, because this one already handles cookies. See [plugin compatibility](https://plugins.delmaredigital.com/docs/better-auth/guides/plugin-compatibility).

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

### 1. Auth Configuration

```ts
// src/lib/auth/config.ts
import type { BetterAuthOptions } from 'better-auth'

export const betterAuthOptions: Partial<BetterAuthOptions> = {
  user: {
    additionalFields: {
      // `input: false` keeps `role` server-only — clients cannot set it at
      // sign-up. Role is assigned by the first-user-admin hook; configure the
      // default self-sign-up role via `firstUserAdmin: { defaultRole }`.
      role: { type: 'string', defaultValue: 'user', input: false },
    },
  },
  emailAndPassword: { enabled: true },
}
```

### 2. Users Collection

```ts
// src/collections/Users/index.ts
import type { CollectionConfig } from 'payload'
import {
  betterAuthStrategy,
  canUpdateOwnFields,
  hasAdminRoles,
  isAdmin,
  isAdminOrSelf,
} from '@delmaredigital/payload-better-auth'

export const Users: CollectionConfig = {
  slug: 'users',
  auth: {
    disableLocalStrategy: true,
    strategies: [betterAuthStrategy()],
  },
  access: {
    // Keep all of these. Payload opens an operation without a rule to every signed-in
    // user, who could then change their own role.
    read: isAdminOrSelf(),
    create: isAdmin(),
    update: canUpdateOwnFields({ allowedFields: ['name'] }),
    delete: isAdmin(),
    admin: hasAdminRoles(),
  },
  fields: [
    { name: 'email', type: 'email', required: true, unique: true },
    { name: 'emailVerified', type: 'checkbox', defaultValue: false },
    { name: 'name', type: 'text' },
    { name: 'image', type: 'text' },
    {
      name: 'role',
      type: 'select',
      defaultValue: 'user',
      options: [
        { label: 'User', value: 'user' },
        { label: 'Admin', value: 'admin' },
      ],
    },
  ],
}
```

People can change their own name, and admins can change everything. Sign-up goes
through Better Auth and does not need `create`. These helpers refuse API keys
and OAuth access tokens; to let them in, see the [API keys guide](https://plugins.delmaredigital.com/docs/better-auth/guides/api-keys).

If your site has a second auth collection, pass `userSlug: 'users'` (or your Better Auth users collection slug) to the role and self-access helpers on your users collection.

Every `additionalFields` entry needs a matching field here. Scalars map to the
obvious Payload type; an array-typed one (`string[]` / `number[]`) needs a field
that stores an array — `json`, or `select` with `hasMany: true` — because the
adapter writes real arrays, not serialized ones:

```ts
// better auth: roles: { type: 'string[]' }
{ name: 'roles', type: 'json' }
```

### Naming the role field

The plugin reads roles from `user.role` by default. To keep them somewhere else,
such as a `roles` array, set `roleField` once on `betterAuthCollections()`:

```ts
betterAuthCollections({ betterAuthOptions, roleField: 'roles' })
```

The first-user-admin guard, the saveToJWT field list, the access helpers, the
admin login role gate and the API-key management gate all read that value.
`firstUserAdmin.roleField` is the older spelling of the same setting and still
works. For types, wrap the generated user: `WithRoleField<User, 'roles', string[]>`.

Better Auth's `fieldName` mapping (`role: { type: 'string', fieldName: 'roles' }`)
renames where the value is stored, and the adapter handles it. Here that stored
name is also the Payload field name, so Payload-side checks see `user.roles` while
Better Auth's session user keeps `role`. Set `roleField` to the stored name
(`'roles'`); the admin login gate translates it to the session key on its own.
Use `fieldName` when you want the column renamed under Better Auth's key; use
`roleField` when the property itself is called something else.

Called directly, `hasAnyRole(user, roles)` and `hasAllRoles(user, roles)` still
default to `role` for backward compatibility — with a custom field, pass the
name as the third argument (`hasAnyRole(user, ['admin'], 'roles')`) or the check
reads the wrong property. The access helpers (`isAdmin`, `hasRole`,
`isAdminOrSelf`, …) do this for you: they read the configured `roleField` off
the request's Payload config and also accept a `roleField` option of their own.

`roleField` is published by `betterAuthCollections()`, so setups that skip
it have no configured value and every gate falls back to `role`. To use another
name there, either set it on your Payload config yourself
(`custom: { betterAuth: { roleField: 'roles' } }`) or pass `roleField` to each
helper and the `roleField` prop to a standalone `LoginView`.

> Upgrading from 0.11.x with the oauth-provider plugin or an array-typed
> `additionalField`? Those columns hold JSON strings and need converting once —
> see [Migrating stringified arrays](#migrating-stringified-arrays-0120).

### 3. Payload Config

```ts
// src/payload.config.ts
import { buildConfig } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { betterAuth } from 'better-auth'
import {
  betterAuthCollections,
  createBetterAuthPlugin,
  payloadAdapter,
} from '@delmaredigital/payload-better-auth'
import { betterAuthOptions } from './lib/auth/config'
import { Users } from './collections/Users'
import { getBaseUrl } from './lib/auth/getBaseUrl'

const baseUrl = getBaseUrl()

export default buildConfig({
  collections: [Users],
  plugins: [
    betterAuthCollections({
      betterAuthOptions,
      skipCollections: ['user'],
    }),
    createBetterAuthPlugin({
      createAuth: (payload) =>
        betterAuth({
          ...betterAuthOptions,
          database: payloadAdapter({ payloadClient: payload }),
          advanced: { database: { generateId: 'serial' } },
          baseURL: baseUrl,
          secret: process.env.BETTER_AUTH_SECRET,
          trustedOrigins: [baseUrl],
        }),
    }),
  ],
  db: postgresAdapter({
    pool: { connectionString: process.env.DATABASE_URL },
  }),
})
```

### 4. Client-Side Auth

```ts
// src/lib/auth/client.ts
'use client'

import { createAuthClient, twoFactorClient } from '@delmaredigital/payload-better-auth/client'
import { passkeyClient } from '@better-auth/passkey/client'

export const authClient = createAuthClient({
  plugins: [twoFactorClient(), passkeyClient()],
})

export const { useSession, signIn, signUp, signOut, twoFactor, passkey } = authClient
```

> Listing plugins inline (rather than using `createPayloadAuthClient()` or spreading `payloadAuthPlugins`) ensures `twoFactor` and other plugin methods are typed on the returned client.

### 5. Server-Side Session

```ts
import { headers } from 'next/headers'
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
export async function GET(req: Request) {
  const payload = await getPayload({ config })
  const { user, responseHeaders } = await payload.auth({ headers: req.headers, canSetHeaders: true })
  return Response.json({ user }, { headers: responseHeaders })
}
```

**That's it!** The plugin automatically registers auth API endpoints at `/api/auth/*`, injects admin UI components, and handles session management.

> **Using a non-default API route?** The plugin mounts Better Auth at `routes.api` + `authBasePath`, and Better Auth's own router 404s any request outside its `basePath` (default `/api/auth`). If your Payload config sets `routes: { api: '/api/payload' }`, tell Better Auth where it lives:
>
> ```ts
> // inside createAuth
> betterAuth({
>   basePath: '/api/payload/auth', // <routes.api> + <authBasePath>
>   // ...
> })
> ```
>
> The plugin's admin components pick up `routes.api` automatically, and the plugin logs an error at startup (naming the exact value to set) if `basePath` doesn't match the mount.

---

## Payload 4

The same package runs on Payload 3 and Payload 4, from 4.0.0-beta.15. Payload 4 is still a beta, so pin its exact version.

The plugin puts the right admin components in your config by itself. If you name or import components yourself, some paths end in `/payload-4` on Payload 4, such as `@delmaredigital/payload-better-auth/rsc/payload-4`.

See the [Payload 4 guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading/payload-4) for the full list, and to move a site from Payload 3, or from the earlier `@next` release line.

## Upgrade notes

> ⚠️ **Upgrading to 0.40?** If your users collection has no `create`, `update` and `delete` rules, as in this README before 0.40, any signed-in user can make themselves an admin. Add [the users collection rules](#2-users-collection) and check who has the admin role. Also, `isAdmin()` and the other role helpers now refuse OAuth access tokens and API keys, which used to act with all rights of their owner. If your own rules check `req.user.role === 'admin'`, as this README once showed, those still let them in: use `isAdmin()`. [Upgrade guide](https://plugins.delmaredigital.com/docs/better-auth/upgrading/v0-40)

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
