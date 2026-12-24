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
