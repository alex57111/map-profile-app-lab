import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const script = join(dirname(fileURLToPath(import.meta.url)), 'verify-pages-env.mjs')
const base = {
  CF_PAGES: '1',
  CF_PAGES_BRANCH: 'fix/shared-events-gps-quality',
  VITE_STAGING: 'true',
  VITE_USE_SUPABASE: 'true',
  VITE_SUPABASE_URL: 'https://rozkposfqotsgkoqqabm.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_test_key',
}

function run(env: Record<string, string | undefined>) {
  return spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, ...env } })
}

assert.equal(run(base).status, 0, 'valid Lab Preview configuration passes')
assert.notEqual(run({ ...base, VITE_USE_SUPABASE: 'false' }).status, 0, 'Preview cannot silently use Mock Backend')
assert.notEqual(run({ ...base, VITE_SUPABASE_ANON_KEY: '' }).status, 0, 'Preview requires a publishable key')
assert.notEqual(run({ ...base, VITE_SUPABASE_URL: 'https://production.example' }).status, 0, 'Preview rejects non-test project URLs')
assert.equal(run({
  CF_PAGES: '1',
  CF_PAGES_BRANCH: 'main',
  VITE_STAGING: 'true',
  VITE_USE_SUPABASE: 'false',
}).status, 0, 'production remains on its explicitly configured backend')
assert.notEqual(run({
  CF_PAGES: '1',
  CF_PAGES_BRANCH: 'main',
  VITE_STAGING: 'true',
  VITE_USE_SUPABASE: 'true',
}).status, 0, 'production cannot accidentally enable the Lab Supabase backend')
assert.equal(run({ CF_PAGES: undefined }).status, 0, 'local and GitHub CI runs skip Pages-only validation')

console.log('pagesEnv: 7 configuration checks passed')
