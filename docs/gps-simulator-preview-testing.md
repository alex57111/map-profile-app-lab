# GPS Simulator preview testing

The isolated Cloudflare Pages preview project is `map-profile-app-lab-preview`.

## Safety

- Preview builds use `VITE_USE_SUPABASE=false` and `VITE_STAGING=true`.
- Do not connect this preview to the production Supabase project or Telegram production bot.
- The preview project has production-branch deployments disabled. Only `feat/gps-simulator` is enabled for preview deployments.
- The normal GitHub Pages Lab staging deployment is separate and is not changed by this preview.

## Manual test

1. Open the branch preview URL once Cloudflare reports a successful deployment.
2. Confirm the `GPS TEST` control is visible on the map screen.
3. Enable it and drag the map: the fixed position arrow should remain at the viewport center while coordinates follow the map center.
4. Switch between `good`, `poor`, and `none`.
5. Test speed, heading, and forward motion.
6. Disable simulation and confirm the real GPS source resumes.
7. Confirm event creation, votes, confirmations, and remote presence are disabled during simulation.
