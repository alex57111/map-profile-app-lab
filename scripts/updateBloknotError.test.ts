import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

test('legacy Sentry report sync skips cleanly when credentials are not configured', () => {
  const result = spawnSync(process.execPath, [join(process.cwd(), 'scripts/update-bloknoterror.mjs')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SENTRY_API_TOKEN: '',
      SENTRY_ORG: '',
      SENTRY_PROJECT: '',
    },
  })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /Пропуск: Sentry secrets не настроены/)
})
