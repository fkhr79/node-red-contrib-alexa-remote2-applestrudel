// Policy and read-back checks for workflows/release.yml. No credentials in tests.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const repo = 'fkhr79/node-red-contrib-alexa-remote2-applestrudel';
const name = 'node-red-contrib-alexa-remote2-applestrudel';

// No build metadata: npm strips it from version identifiers, unlike Git tags.
function parse(version) {
    assert.equal(typeof version, 'string');
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
    assert.ok(match && version.length <= 128, 'Invalid release version');
    const fields = match.slice(1, 4).concat(match[4]?.split('.') || []);
    return fields.map(field => {
        assert.ok(field && !/^0\d+$/.test(field), 'Invalid release identifier');
        return /^\d+$/.test(field) ? BigInt(field) : field;
    });
}

function channel(version) {
    return parse(version).length === 3 ? 'latest' : 'next';
}

function newer(a, b) {
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        if (typeof left[i] !== typeof right[i]) return typeof left[i] === 'string';
        if (left[i] !== right[i]) return left[i] > right[i];
    }
    // A final release outranks all of its prereleases; otherwise a longer suffix wins.
    if (left.length === 3 || right.length === 3) return left.length < right.length;
    return left.length > right.length;
}

function candidate(prs, sha, previous, pkg, lock) {
    if (!prs.some(pr => pr.headRefName.startsWith('release/'))) return null;
    assert.equal(prs.length, 1, 'Expected one release PR');
    const [pr] = prs;
    assert.ok(pr.merged && pr.mergeCommit?.oid === sha && pr.baseRefName === 'master' &&
        pr.baseRepository?.nameWithOwner === repo && pr.headRepository?.nameWithOwner === repo,
        'Not the merged release PR from this repository');
    // GitHub may also mark a PR as merged when its tip is pushed directly.
    assert.match(pr.headRefOid, /^[0-9a-f]{40}$/);
    assert.notEqual(pr.headRefOid, sha, 'Expected a separate merge or squash commit');
    const signature = pr.mergeCommit.signature;
    assert.ok(signature?.isValid && signature.wasSignedByGitHub, 'Expected a GitHub-signed merge');
    assert.equal(pr.headRefName, `release/${pkg.version}`);
    assert.equal(pkg.repository.url, `git+https://github.com/${repo}.git`);
    assert.ok(!Object.hasOwn(pkg, 'publishConfig'), 'Publish settings belong to the workflow');
    for (const entry of [pkg, lock, lock.packages['']]) {
        assert.equal(entry.name, name);
        assert.equal(entry.version, pkg.version);
    }
    assert.ok(newer(pkg.version, previous), 'The release must increase the version');
    return pkg.version;
}

// Fetch the whole public package, not just /<version>. A 404 is not proof of availability.
function published(metadata, version, digest) {
    const { versions, time, 'dist-tags': tags } = metadata;
    assert.equal(metadata.name, name);
    assert.match(digest, /^[0-9a-f]{128}$/);
    const tag = channel(version);
    const checkTag = key => {
        const v = tags[key];
        assert.ok(versions[v]?.name === name && versions[v].version === v && time[v], 'Incomplete registry response');
        assert.equal(channel(v), key, 'Unexpected npm channel');
    };
    checkTag('latest');
    if (tag === 'next' && Object.hasOwn(tags, tag)) checkTag(tag);
    if (tag === 'next') assert.ok(newer(version, tags.latest), 'Prerelease superseded by latest');
    if (!Object.hasOwn(versions, version)) {
        assert.ok(!Object.hasOwn(time, version), 'Version previously used');
        if (Object.hasOwn(tags, tag)) {
            assert.ok(newer(version, tags[tag]), 'Would move a channel back');
        }
        return false;
    }
    const entry = versions[version];
    assert.equal(entry.name, name);
    assert.equal(entry.version, version);
    assert.equal(entry.dist.integrity, 'sha512-' + Buffer.from(digest, 'hex').toString('base64'));
    assert.equal(tags[tag], version, 'Unexpected npm channel');
    return true;
}

function githubStep({ ref, release, latestRelease }, version, sha, onNpm) {
    const prerelease = channel(version) === 'next';
    const latest = latestRelease.tagName;
    if (release === null || prerelease) assert.ok(newer(version, latest), 'Stale GitHub version');
    if (ref === null) {
        assert.equal(release, null, 'Release without matching tag');
        return onNpm ? 'tag' : 'npm';
    }
    assert.ok(onNpm, 'Git tag exists before npm publication');
    assert.equal(ref.target.oid, sha, 'Git tag points elsewhere');
    if (release === null) return 'release';
    assert.equal(release.tagName, version);
    assert.equal(release.name, version);
    assert.equal(release.isDraft, false);
    assert.equal(release.isPrerelease, prerelease);
    if (!prerelease) assert.equal(latest, version, 'Unexpected latest GitHub release');
    return 'done';
}

function checkArchive(bytes, digest) {
    assert.equal(createHash('sha512').update(bytes).digest('hex'), digest, 'Not the tested archive');
}

function checkContext(env) {
    assert.equal(env.GITHUB_ACTIONS, 'true');
    assert.equal(env.GITHUB_REPOSITORY, repo);
    assert.equal(env.GITHUB_EVENT_NAME, 'push');
    assert.equal(env.GITHUB_REF, 'refs/heads/master');
    assert.equal(env.GITHUB_WORKFLOW_REF, `${repo}/.github/workflows/release.yml@refs/heads/master`);
    assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
}

async function request(url, options = {}) {
    const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) });
    assert.ok(response.ok, `Unexpected HTTP ${response.status} from ${new URL(url).hostname}`);
    return response.json();
}

function github(path, body) {
    assert.ok(process.env.GH_TOKEN, 'Missing workflow token');
    return request(`https://api.github.com/${path}`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${process.env.GH_TOKEN}`,
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2026-03-10',
        },
        body: JSON.stringify(body),
    });
}

// A null tag or release in a successful query means absent; errors never do.
async function query(fields, variables, types) {
    const query = `query(${types}) {
        repository(owner: "fkhr79", name: "node-red-contrib-alexa-remote2-applestrudel") { ${fields} }
    }`;
    const { data, errors } = await github('graphql', { query, variables });
    assert.ok(!errors && data?.repository, 'Could not verify GitHub state');
    return data.repository;
}

function state(version) {
    return query(`ref(qualifiedName: $ref) { target { oid } }
        release(tagName: $version) { name tagName isDraft isPrerelease }
        latestRelease { tagName }`, { ref: `refs/tags/${version}`, version }, '$ref: String!, $version: String!');
}

async function mergedPRs(sha) {
    const { object } = await query(`object(oid: $sha) { ... on Commit {
        associatedPullRequests(first: 2) { totalCount nodes {
            merged mergeCommit { oid signature { isValid wasSignedByGitHub } }
            baseRefName headRefName headRefOid
            headRepository { nameWithOwner } baseRepository { nameWithOwner }
        } }
    } }`, { sha }, '$sha: GitObjectID!');
    const { nodes, totalCount } = object.associatedPullRequests;
    assert.equal(nodes.length, totalCount, 'Ambiguous pull request association');
    return nodes;
}

// npm verifies the signatures. Require the exact signed subject and source as well.
function provenance(report, version, digest, sha) {
    assert.equal(report.invalid.length + report.missing.length, 0, 'Signature audit incomplete');
    const matches = report.verified.filter(item => item.name === name && item.version === version &&
        item.registry === 'https://registry.npmjs.org/');
    assert.equal(matches.length, 1, 'Expected one verified package');
    const type = 'https://slsa.dev/provenance/v1';
    const attestations = matches[0].attestationBundles.filter(entry => entry.predicateType === type);
    assert.equal(attestations.length, 1, 'Expected npm provenance');
    const { payload } = attestations[0].bundle.dsseEnvelope;
    const statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    assert.equal(statement.predicateType, type);
    assert.deepEqual(statement.subject, [{ name: `pkg:npm/${name}@${version}`, digest: { sha512: digest } }]);
    const { externalParameters, resolvedDependencies } = statement.predicate.buildDefinition;
    const repository = `https://github.com/${repo}`;
    const ref = 'refs/heads/master';
    assert.deepEqual(externalParameters.workflow, { repository, ref, path: '.github/workflows/release.yml' });
    assert.deepEqual(resolvedDependencies, [{ uri: `git+${repository}@${ref}`, digest: { gitCommit: sha } }]);
    return attestations[0].bundle;
}

async function finish(version, sha, read, post) {
    const step = async () => githubStep(await read(version), version, sha, true);
    let next = await step();
    if (next === 'tag') {
        await post(`repos/${repo}/git/refs`, { ref: `refs/tags/${version}`, sha });
        next = await step();
    }
    if (next === 'release') {
        const prerelease = channel(version) === 'next';
        await post(`repos/${repo}/releases`, {
            tag_name: version, target_commitish: sha, name: version, draft: false,
            prerelease, make_latest: prerelease ? 'false' : 'true', generate_release_notes: true,
        });
        next = await step();
    }
    assert.equal(next, 'done', 'GitHub read-back incomplete');
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const output = line => fs.appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);

async function main(command) {
    const { GITHUB_SHA: sha, VERSION: version, SHA512: digest, RUNNER_TEMP: temp } = process.env;
    checkContext(process.env);
    assert.equal(git('rev-parse', 'HEAD'), sha);
    const pkg = require('../package.json');
    if (command === 'plan') {
        const prs = await mergedPRs(sha);
        const parent = git('rev-parse', 'HEAD^1');
        const previous = JSON.parse(git('show', 'HEAD^1:package.json'));
        const proposed = candidate(prs, sha, previous.version, pkg, require('../package-lock.json'));
        if (proposed === null) return;
        assert.equal(parent, process.env.BEFORE, 'Not a single merge or squash');
        output(`version=${proposed}`);
        output(`channel=${channel(proposed)}`);
        return;
    }

    assert.equal(version, pkg.version);
    assert.equal(pkg.name, name);
    const tag = channel(version);
    const metadata = await request(`https://registry.npmjs.org/${name}`, { cache: 'no-store' });
    const onNpm = published(metadata, version, digest);
    if (command === 'check') {
        const archive = path.join(temp, 'archive', `${name}-${version}.tgz`);
        assert.ok(fs.lstatSync(archive).isFile());
        checkArchive(fs.readFileSync(archive), digest);
        const next = githubStep(await state(version), version, sha, onNpm);
        output(`upload=${next === 'npm'}`);
        console.log(`${name}@${version} (${tag}): ${onNpm ? 'already present' : 'ready for upload'}`);
        return;
    }

    assert.ok(onNpm, 'Version not visible at npm; stop and inspect before retrying');
    if (command === 'verify') {
        const audit = JSON.parse(fs.readFileSync(0, 'utf8'));
        const bundle = provenance(audit, version, digest, sha);
        // Check the signer certificate of this very statement separately with gh.
        fs.writeFileSync(path.join(temp, 'npm-provenance.json'), JSON.stringify(bundle), { flag: 'wx' });
        console.log(`Matched ${name}@${version}, ${tag}, SHA-512 and signed statement for ${sha}`);
    } else {
        assert.equal(command, 'github');
        await finish(version, sha, state, github);
        console.log(`Verified https://github.com/${repo}/releases/tag/${version}`);
    }
}

if (require.main === module) main(process.argv[2]).catch(error => {
    console.error('Release stopped:', error.message);
    process.exitCode = 1;
});

module.exports = { candidate, channel, newer, published, githubStep, checkArchive, checkContext, provenance, finish };
