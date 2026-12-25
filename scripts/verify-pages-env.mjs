const EXPECTED_LOG_ENDPOINT = 'https://map-profile-test-logs.avan77333.workers.dev'

const errors = []
const staging = process.env.VITE_STAGING
const useSupabase = process.env.VITE_USE_SUPABASE
const endpoint = process.env.VITE_TEST_LOG_ENDPOINT?.trim()

if (staging !== 'true') errors.push('VITE_STAGING must be true')
if (useSupabase !== 'false') errors.push('VITE_USE_SUPABASE must be false for Lab previews')
if (endpoint !== EXPECTED_LOG_ENDPOINT && endpoint !== `${EXPECTED_LOG_ENDPOINT}/`) {
  errors.push('VITE_TEST_LOG_ENDPOINT must target the Lab test-log Worker')
}

if (errors.length) {
  console.error('[verify:pages-env] Unsafe or incomplete Pages environment:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log('[verify:pages-env] OK: staging enabled, mock backend selected, Lab log endpoint verified')
