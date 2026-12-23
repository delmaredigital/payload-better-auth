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
  const page = async (path, cookie) => {
    const response = await fetch(origin + path, { headers: { cookie }, redirect: 'manual' })
    return { status: response.status, html: await response.text() }
  }

  assert.equal((await page('/admin', admin)).status, 200)
  const keys = await page('/admin/security/api-keys', admin)
  assert.equal(keys.status, 200)
  assert.match(keys.html, /API Keys/i)
  assert.match(keys.html, /Create API Key/i)
  for (const visitor of [member, '']) assert.doesNotMatch((await page('/admin/security/api-keys', visitor)).html, /Create API Key/i)

  const { key } = await (await post('/auth/api-key/create', { name: 'key', permissions: { users: ['read'] } }, { cookie: admin })).json()
  assert.ok(key)
  assert.equal((await fetch(`${origin}/api/users`, { headers: { cookie: admin } })).status, 200)
  assert.equal((await fetch(`${origin}/api/users`, { headers: { 'x-api-key': key } })).status, 403)
  assert.equal((await fetch(`${origin}/api/auth/list-sessions`, { headers: { 'x-api-key': key } })).status, 403)
  console.log('The app builds, starts and signs people in.')
} finally {
  server.kill()
}
