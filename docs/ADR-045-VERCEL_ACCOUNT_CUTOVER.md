# ADR-045: Production serving moved to the third Vercel account; domain delegation returned to registrar DNS

- **Date:** executed 2026-11-30 -> 2026-12-01; recorded 2026-12-01
- **Status:** Executed (operator-directed emergency cutover, outside the lane structure for speed). This ADR supersedes the Vercel account/alias mechanics in `CUTOVER_RUNBOOK.md` (Wave 7) and `MIGRATION_PLAN.md` §7 wherever they conflict with the facts below. R0/R7: please propagate a banner into the runbook per process.

## Context

- The first Vercel account (team `syll-ai`) hit Vercel fair-use limits on 2026-11-05; the second account (`syllabainoreply-4440`) hit limits on 2026-11-30 while serving production. Under operator direction, production serving moved to the third account (`syllab-ai-3`).
- `syllab-ai.com` had been on Vercel Nameservers (ALIAS zone) under the second account since 2026-11-04/05. Vercel has no cross-account domain transfer: both release (DELETE) and re-claim are 409-blocked while a domain uses Vercel NS.
- Emergency cutover: hub and API carrier rebuilt on the third account from the same repo commits; 30/30 env vars copied; bake token rotated; GitHub Actions deploy secrets swapped to the third account; project attachments staged; deployment protection (SSO) disabled on both third-account projects (it was gating the vercel.app fallbacks).
- Domain unlock: registrar (HostSeba) delegation moved to `dns1/dns2.hostseba.com` (registry-confirmed at a/b/m.gtld-servers.net on 2026-12-01); registrar zone fixed (single apex A `216.198.79.1` = Vercel edge, wildcard `*.syllab-ai.com CNAME syllab-ai.com`, three `TXT _vercel` ownership records); the second account's domain record was then deleted via API (HTTP 200) and re-added under the third account (HTTP 200). All five domain attachments verified within minutes.

## Decision

1. **Production serving = third account (`syllab-ai-3`) only.** Deploy path = push to `main` -> GitHub Actions -> Vercel with repo secrets (already swapped); commit statuses of record appear as `vercel.com/syllab-ai-3/...`.
2. **DNS = registrar nameservers permanently** (apex A to Vercel edge + wildcard CNAME; apex 307-redirects to `www`). No return to Vercel NS.
3. **Previous accounts remain read-only archaeology.** No reactivation, no redeploys, no rollback levers against them.

## Facts agents must not violate (first-hand API/HTTP evidence, 2026-12-01)

- Canonical URLs: hub `https://www.syllab-ai.com` (200); API `https://api.syllab-ai.com` (200 on `/actuator/health`; auth endpoint returns structured 401 on bad creds); apex `https://syllab-ai.com` -> 307 -> www. Vercel-brand aliases of the third account: `syllabai-hub-v2-one.vercel.app`, `syllabai-v2-seven.vercel.app`.
- The three `TXT _vercel.syllab-ai.com` records at the registrar are the third account's domain-ownership proof: **do not delete or "clean them up"**.
- Second account (`syllabainoreply-4440`): domain record deleted, all attachments detached, deployments return HTTP 402 (Vercel-suspended), cron cannot execute, hub git link removed. Its `syllabai-hub-v2-seven.vercel.app` / `syllabai-v2-six.vercel.app` URLs are dead (402).
- First account (`syll-ai`): blocked since 2026-11-05, never held the domain at account level, fully inert.
- Nightly decay cron (`/api/cron/nightly-decay`) runs only on the third account's hub deployment.
- `NEXT_PUBLIC_*` env values are build-time baked (unchanged law): an env flip still needs a deploy.
- Watch item: `dns2.hostseba.com` does not answer queries yet; `dns1.hostseba.com` serves the zone and resolvers retry it. Registrar support engaged.
- The runbook's git-linked hub of record (`prj_YhOJ...`) is not the third account's hub (`prj_TzuoLJr8...`), which is the project actually receiving push deploys (first-hand: Vercel commit statuses under `vercel.com/syllab-ai-3` on the 2026-11-30 merges).
- This document intentionally contains no tokens or credentials.

## Consequences

- Rollback levers in `CUTOVER_RUNBOOK.md` that re-alias deployments on the old accounts are **inoperative** (HTTP 402) and must not be attempted; rollback/rollback-verify = redeploy or re-alias on the third account via the standard Actions path.
- A future account-limit event repeats the documented easy path: registrar DNS + TXT verification, hours not days, no nameserver lock.
