const env = process.env

if (env.CF_PAGES !== '1') {
  console.log('Pages environment check skipped outside Cloudflare Pages.')
  process.exit(0)
}

const branch = env.CF_PAGES_BRANCH
if (!branch) throw new Error('CF_PAGES_BRANCH is missing; cannot select a safe deployment environment.')
if (env.VITE_STAGING !== 'true') {
  throw new Error('VITE_STAGING must be true for this Pages project.')
}

if (branch === 'main') {
  if (env.VITE_USE_SUPABASE !== 'false') {
    throw new Error('Production Pages must keep VITE_USE_SUPABASE=false.')
  }
  console.log('Pages environment verified: production remains on Mock Backend.')
} else {
  if (env.VITE_USE_SUPABASE !== 'true') {
    throw new Error('Lab Preview must use the shared Supabase test backend.')
  }
  if (env.VITE_SUPABASE_URL !== 'https://rozkposfqotsgkoqqabm.supabase.co') {
    throw new Error('Lab Preview Supabase URL is missing or is not the approved test project.')
  }
  if (!env.VITE_SUPABASE_ANON_KEY?.startsWith('sb_publishable_')) {
    throw new Error('Lab Preview requires a public Supabase publishable key.')
  }
  console.log('Pages environment verified: Lab Preview uses the shared Supabase test backend.')
}
