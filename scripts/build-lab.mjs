import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const env = {
  ...process.env,
  VITE_STAGING: 'true',
  VITE_USE_SUPABASE: 'false',
  VITE_TEST_LOG_ENDPOINT: 'https://map-profile-test-logs.avan77333.workers.dev',
}

const verifyPath = fileURLToPath(new URL('./verify-pages-env.mjs', import.meta.url))
const vitePath = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))

const verify = spawnSync(process.execPath, [verifyPath], { env, stdio: 'inherit' })
if (verify.error) throw verify.error
if (verify.status !== 0) process.exit(verify.status ?? 1)

const build = spawnSync(process.execPath, [vitePath, 'build'], { env, stdio: 'inherit' })
if (build.error) throw build.error
process.exit(build.status ?? 1)
