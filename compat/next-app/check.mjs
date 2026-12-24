/** Starts the built app and uses it like a browser would, without one. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const origin = `http://localhost:${process.env.PORT}`
const server = spawn('node_modules/.bin/next', ['start', '-p', process.env.PORT], { stdio: ['ignore', 'inherit', 'inherit'] })

try {
  let login
  for (let attempt = 0; attempt < 60 && !login?.ok; attempt++) {
    await sleep(1000)
    assert.equal(server.exitCode, null, 'the server stopped')
    login = await fetch(`${origin}/admin/login`).catch(() => undefined)
  }
  assert.equal(login?.status, 200)
  assert.match(await login.text(), /LoginView|type="password"|Sign in/i)

  const post = (path, body, headers) => fetch(`${origin}/api${path}`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  })
  const signUp = async (name) => {
    const response = await post('/auth/sign-up/email', { name, email: `${name}@example.test`, password: 'correct horse battery staple' })
    assert.equal(response.status, 200, await response.clone().text())
    return response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ')
  }
  const admin = await signUp('admin')
  const member = await signUp('member')
  const { key } = await (await post('/auth/api-key/create', { name: 'key', permissions: { users: ['read'] } }, { cookie: admin })).json()
  assert.ok(key)
  const page = async (path, headers) => {
    const response = await fetch(`${origin}/admin${path}`, { headers, redirect: 'manual' })
    // Read what the server sent to React, too: for signed-out visitors Payload renders in the browser only.
    return { status: response.status, html: (await response.text()).replaceAll('\\"', '"') }
  }
  assert.equal((await page('', { cookie: admin })).status, 200)

  const visitors = { signedOut: {}, member: { cookie: member }, admin: { cookie: admin }, apiKey: { 'x-api-key': key } }
  const views = {
    '/security/api-keys': { content: 'ApiKeysManagementClient', shownTo: ['admin'] },
    '/security/two-factor': { content: 'TwoFactorManagementClient', shownTo: ['admin', 'member'] },
    '/security/passkeys': { content: 'PasskeysManagementClient', shownTo: ['admin', 'member'] },
  }
  for (const [path, { content, shownTo }] of Object.entries(views)) {
    for (const [visitor, headers] of Object.entries(visitors)) {
      const { status, html } = await page(path, headers)
      assert.equal(status, 200)
      if (visitor === 'signedOut') {
        // To the login and back, without a glimpse of the page
        assert.ok(html.includes(`/admin/login?redirect=${encodeURIComponent(`/admin${path}`)}`), `${path} leads to the login`)
        assert.ok(!html.includes(`"${content}"`) && !html.includes('"visibleEntities":{"collections"'), `${path} for ${visitor}`)
        continue
      }
      const seen = {
        content: html.includes(`"${content}"`),
        refusal: html.includes('"children":"Unauthorized, '),
        collections: html.includes('"visibleEntities":{"collections"'),
      }
      const shown = shownTo.includes(visitor)
      assert.deepEqual(seen, { content: shown, refusal: !shown, collections: visitor === 'admin' }, `${path} for ${visitor}`)
    }
  }

  assert.equal((await fetch(`${origin}/api/users`, { headers: { cookie: admin } })).status, 200)
  assert.equal((await fetch(`${origin}/api/users`, { headers: { 'x-api-key': key } })).status, 403)
  assert.equal((await fetch(`${origin}/api/auth/list-sessions`, { headers: { 'x-api-key': key } })).status, 403)
  console.log('The app builds, starts and signs people in.')
} finally {
  server.kill()
}
