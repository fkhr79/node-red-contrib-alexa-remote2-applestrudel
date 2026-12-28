# Publishing Applestrudel

The [release workflow](workflows/release.yml) is **off by default**. With publishing enabled,
merging a release PR into `master` is the authorization to publish. A normal PR, a tag or a
manual test run cannot start a publication.

## One-time settings

- GitHub: restrict the `npm-release` environment to the `master` branch, with no second approval.
- npm: configure [trusted publishing](https://docs.npmjs.com/trusted-publishers/) for
  `fkhr79/node-red-contrib-alexa-remote2-applestrudel`, GitHub Actions, `release.yml`,
  environment `npm-release`. Allow direct `npm publish`; separate dist-tag management is not
  needed. The first successful publish must occur within two days of setup.
- GitHub: set the repository variable `NPM_RELEASE_ENABLED` to `true` only after both settings
  are in place. No stored npm credential is needed. The publisher uses the npm CLI bundled
  with the pinned Node.js distribution on a GitHub-hosted runner.

## Building and updating the bundled Alexa libraries

Work in a **clean checkout**, never a running Node-RED installation. Use `npm ci --ignore-scripts`,
then `npm run build` before starting from source or running the tests. `npm pack` runs the same
build automatically unless scripts are disabled. The release workflow builds explicitly before
packing. Install the **tarball**, not the checkout: consumers need no build tool or install hook.

The exact versions are pinned in `package.json` and `package-lock.json`. The two patches in
`patches/` apply to those npm packages. The account node uses `guarded-refresh.js` for browser
sign-in even with Events off. Native cookie renewal uses it only with Events enabled. The build
generates this file from the patched cookie library by adding a check before each HTTPS request.
The check stops follow-up requests after reset or replacement sign-in without changing the
active request sequence. No code is rewritten at runtime. Both upstream licenses stay in the archive.

For an update, review the upstream changes and remove any hunks that are no longer necessary.
Update both version pins, the lockfile and the original and expected SHA-256 values in
`patches/libraries.json`. Check the patch outputs against the reviewed sources. Inspect the
complete `npm pack --dry-run --json --ignore-scripts` file list, including transitive dependencies,
before updating the bundle digest in `check-package.cjs`. Never include local proxy state.
Run the offline suite and the clean-install and upgrade checks, then verify delivery with a
manual sign-in and a real device event. A successful capabilities response alone is not delivery.

## Release contract

1. Use a branch named `release/<version>` in this repository. Increase the version in
   `package.json` and both root entries in `package-lock.json`. Use SemVer without a `v`
   prefix or build metadata. Include migration notes and runtime requirements in the PR.
2. Review the diff and checks. Use GitHub's merge or squash button for `master`.
   A separate GitHub-signed merge or squash commit is required, not a directly pushed branch tip.
   The workflow checks the merged PR and retests that exact commit with [Tests](workflows/tests.yml).
3. Only the Node.js 24 tarball tested with Node-RED 4 and 5 is published. Stable versions
   go to `latest`; prereleases go to `next` and do not replace the latest GitHub release.
4. npm version, channel, SHA-512 and signed provenance must match. The signer certificate must
   identify this workflow, repository, branch and commit on a GitHub-hosted runner. Only then
   does the workflow create the plain version tag and GitHub release with generated notes.

## Interrupted releases

Inspect the failed step and both registries before retrying. Re-run failed jobs of the original
run while its tested artifact is retained (seven days). If it has expired, re-run all jobs on
that same commit. A matching existing publication is verified, not uploaded again. A conflicting
checksum, source, tag or release stops the workflow. Do not move a tag or replace a published
version to make a run pass.
