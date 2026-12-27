# Workers Builds rollout

Connect and verify [Push](../apps/push-worker/README.md#production-with-workers-builds) first. Only then start [Direct](../apps/direct-worker/README.md#production-with-workers-builds). Use the settings and probes in each package's README.

## Connect one Worker

1. Protect `main` and confirm it contains the reviewed code and configuration. Freeze pushes during setup. Confirm the latest uploaded version is the one serving traffic. Stop if they differ or you cannot verify both. Follow the package's preflight and record the active version and runtime restrictions privately.
2. In Workers & Pages select the intended Worker → Settings → Builds → Connect → GitHub. Restrict GitHub access to this repository. Use a separate [build token](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token) per Worker. Limit it to the intended account, Workers Scripts edit and required read access. Review the broad defaults and remove unrelated KV, R2 and route permissions. Keep credentials and runtime controls out of Git and build variables.
3. Check **both** Worker name and root directory against the package before saving. Name validation alone cannot prevent a wrong root from running the other package's commands. Set the package build command and sole include path. Clear excludes. Use these [shared settings](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).

   | Setting | Value |
   | --- | --- |
   | Production branch | `main`, automatic builds enabled |
   | Preview Builds | Off for all non-production branches |
   | [Build variables](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) | `NODE_VERSION=24.22.1`, `SKIP_DEPENDENCY_INSTALL=1` |
   | Deploy command | `npx --yes wrangler@4.137.0 deploy --config wrangler.jsonc` |

4. [Existing Workers](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-an-existing-worker) normally build on the next push. New imports can deploy immediately. Defer any offered build until controls and paths are set. Check history. During the freeze allow only one small reviewed commit **inside this Worker's directory** to trigger the first build. Lift the freeze fully only after step 5 passes. Never use an empty push. [Path filters](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/) cover nested files and README edits. Empty pushes, 3,000+ files or 20+ commits bypass filtering. Shared lock or contract changes alone do not trigger builds.
5. Require passing tests before deployment. Match the build SHA and version to the active deployment. Check bindings, namespace, domain, controls and secret names, then run the package probe. Wrangler's overwrite warning can misleadingly show preserved dashboard variables as removed. The diff can expose identifiers. Keep build logs private and investigate any unexpected change.

## Runtime controls and rollback

Both configs use [`keep_vars`](https://developers.cloudflare.com/workers/wrangler/configuration/#source-of-truth) and omit routes with `workers_dev: false` so domains stay dashboard-managed. [Deploy preserves secrets](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy). Omitted variables inherit from the [most recently uploaded version](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/), which may differ from the serving version. In Settings → Variables and Secrets **deploy every edit immediately**. Check both the latest upload and active version before resuming builds.

1. Freeze pushes, cancel running and queued builds, then deploy `off` or `drain` in the dashboard. Recheck the mode once all builds have stopped. Check schema, migration, binding and secret compatibility. Never rewind SQLite.
2. Normally revert the code on `main` and let Workers Builds deploy the reviewed revert. Keep the service restricted through verification.
3. Only if Builds cannot run, pause automatic builds and block traffic before using Deployments → Rollback. Reapply and deploy current switches and restrictions immediately. After every variable change verify that the serving version still contains the recovered code. Keep traffic blocked until the code, mode and probe all check out. Fix or revert `main` before resuming Builds. The next matching push publishes `main` again.
