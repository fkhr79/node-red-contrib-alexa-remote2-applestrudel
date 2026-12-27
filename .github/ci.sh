#!/usr/bin/env bash
# Run from /work/src in a fresh container for each phase (see workflows/tests.yml).
set -euo pipefail
[[ $(node -p process.versions.node) == "$VERSION" ]]
red_versions=(4.1.20 5.0.12)
name=node-red-contrib-alexa-remote2-applestrudel
profile=/work/profile
previous=/work/previous
# Only /work survives the switch to the network-disabled test container.
export npm_config_cache=/work/npm-cache

# Compare the entire existing installation, not just its version: the source
# and the last published release may still have the same version number.
snapshot() {
  (cd "$profile" && find . -type f -print0 | sort -z | xargs -0 sha256sum)
}

if [[ $1 == install ]]; then
  export npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
  export npm_config_engine_strict=true npm_config_ignore_scripts=true
  # The negative upgrade case still needs a built package. Only the build may
  # ignore its Node engine; all consumer installs below remain strict.
  if [[ $VERSION == 22.18.0 ]]; then
    npm ci --engine-strict=false --ignore-scripts
  else
    npm ci --engine-strict --ignore-scripts
  fi
  node patches/apply.cjs
  npm pack --json --ignore-scripts --pack-destination /work | node .github/check-package.cjs /work
  mkdir "$profile"
  printf '%s\n' '{"name":"package-test","private":true}' > "$profile/package.json"
  if [[ $VERSION == 22.18.0 ]]; then
    npm install --prefix "$profile" --save-exact "$name@5.1.2"
    snapshot > /work/before
    if npm install --prefix "$profile" /work/*.tgz > /work/upgrade.log 2>&1; then
      echo 'The unsupported Node.js version was accepted' >&2
      exit 1
    fi
    grep -F 'code EBADENGINE' /work/upgrade.log
    grep -F "Not compatible with your version of node/npm: $name@" /work/upgrade.log
    grep -F '>=22.19.0' /work/upgrade.log
    snapshot > /work/after
    node -e 'const fs = require("node:fs"); require("node:assert")(fs.readFileSync("/work/before").equals(fs.readFileSync("/work/after")), "Existing installation changed")'
  else
    # Keep one pristine 5.1.2 profile for both Node-RED versions.
    cp -R "$profile" "$previous"
    npm install --prefix "$previous" --save-exact "$name@5.1.2"
    npm install --prefix "$profile" /work/*.tgz
  fi
  for red in "${red_versions[@]}"; do
    npm install --prefix "/work/red-$red" --no-save "node-red@$red"
  done
  exit 0
fi

[[ $1 == test ]]
node -e 'require("node:assert")(Object.values(require("node:os").networkInterfaces()).flat().every(i => i.internal))'
if [[ $VERSION != 22.18.0 ]]; then
  node --test --test-reporter=tap test/*.test.js | tee /work/results.tap
  grep -Eq '^# pass [1-9][0-9]*$' /work/results.tap
  grep -qx '# skipped 0' /work/results.tap
fi
for red in "${red_versions[@]}"; do
  if [[ $VERSION != 22.18.0 ]]; then
    NODE_PATH="/work/red-$red/node_modules" node --test .github/jsonata.cjs
    node .github/package-upgrade.cjs "/work/red-$red/node_modules/node-red" /work/*.tgz "$previous"
  fi
  cp -R "$profile" "/work/user-$red"
  node .github/package-smoke.cjs "$red"
done
