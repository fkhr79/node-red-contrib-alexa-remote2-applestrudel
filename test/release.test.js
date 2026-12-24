// Synthetic release states only: these tests do not have a publisher or credentials.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const release = require('../.github/release.cjs');

const repo = 'fkhr79/node-red-contrib-alexa-remote2-applestrudel';
const name = 'node-red-contrib-alexa-remote2-applestrudel';
const sha = 'a'.repeat(40);
const signature = { isValid: true, wasSignedByGitHub: true };
const version = '2.0.0';
const pr = {
    merged: true, mergeCommit: { oid: sha, signature }, headRefOid: 'c'.repeat(40),
    baseRefName: 'master', headRefName: `release/${version}`,
    baseRepository: { nameWithOwner: repo }, headRepository: { nameWithOwner: repo },
};
const pkg = { name, version, repository: { url: `git+https://github.com/${repo}.git` } };
const lock = { name, version, packages: { '': { name, version } } };

test('only the exact merged release PR from this repository authorizes a version', () => {
    const plan = (prs, old = '1.9.9', manifest = pkg, pinned = lock) =>
        release.candidate(prs, sha, old, manifest, pinned);
    assert.equal(plan([pr]), version);
    assert.equal(plan([]), null);
    assert.equal(plan([{ ...pr, headRefName: 'fix/ordinary' }]), null);
    for (const change of [{ merged: false }, { mergeCommit: { oid: 'b'.repeat(40) } },
        { baseRefName: 'other' }, { headRepository: { nameWithOwner: 'fork/other' } },
        { headRefName: 'release/9.9.9' }]) {
        assert.throws(() => plan([{ ...pr, ...change }]));
    }
    assert.throws(() => plan([pr, pr]));
    assert.throws(() => plan([pr], version));
    assert.throws(() => plan([pr], '2.0.1'));
    assert.throws(() => plan([pr], '1.9.9', { ...pkg, name: 'other' }));
    assert.throws(() => plan([pr], '1.9.9', pkg, { ...lock, version: '1.9.9' }));
    assert.throws(() => plan([pr], '1.9.9', { ...pkg, publishConfig: { registry: 'other' } }));
});

test('a PR marked merged by a direct push is not a release authorization', () => {
    const plan = change => release.candidate([{ ...pr, ...change }], sha, '1.9.9', pkg, lock);
    assert.throws(() => plan({ headRefOid: sha }));
    assert.throws(() => plan({ headRefOid: null }));
    for (const proof of [null, { ...signature, isValid: false }, { ...signature, wasSignedByGitHub: false }]) {
        assert.throws(() => plan({ mergeCommit: { oid: sha, signature: proof } }));
    }
});

test('SemVer precedence and npm channels: no leading zeroes, build aliases or tag injection', () => {
    for (const bad of ['v2.0.0', '01.2.3', '2.1', '2.0.0-01', '2.0.0+x', '2.0.0\nother=bad', '1.2.3-']) {
        assert.throws(() => release.channel(bad));
    }
    const ordered = ['1.8.9', '1.10.0', '2.0.0-1', '2.0.0-alpha', '2.0.0-alpha.1',
        '2.0.0-rc.2', '2.0.0-rc.10', version];
    for (const [i, a] of ordered.entries()) {
        assert.equal(release.channel(a), a.includes('-') ? 'next' : 'latest');
        for (const [j, b] of ordered.entries()) assert.equal(release.newer(a, b), i > j);
    }
});

const digest = 'ab'.repeat(64);
const integrity = 'sha512-' + Buffer.from(digest, 'hex').toString('base64');
function registry(v, tag = 'latest') {
    const versions = { '1.9.9': { name, version: '1.9.9' } };
    const tags = { latest: '1.9.9' };
    if (v) {
        versions[v] = { name, version: v, dist: { integrity } };
        tags[tag] = v;
    }
    return { name, versions, 'dist-tags': tags, time: Object.fromEntries(Object.keys(versions).map(x => [x, 'published'])) };
}

test('only a complete registry response can authorize a first upload or an exact retry', () => {
    const { published } = release;
    assert.equal(published(registry(), version, digest), false);
    assert.equal(published(registry(version), version, digest), true);
    assert.equal(published(registry('2.0.0-rc.2', 'next'), '2.0.0-rc.2', digest), true);
    assert.throws(() => published(registry(version), version, 'cd'.repeat(64)));
    assert.throws(() => published(registry(version, 'next'), version, digest));
    assert.throws(() => published(registry('2.0.1'), version, digest));
    assert.throws(() => published(registry('2.0.0-rc.2', 'next'), '2.0.0-rc.1', digest));
    assert.throws(() => published(registry(version), '2.0.0-rc.2', digest));
    assert.throws(() => published({ ...registry(), time: { ...registry().time, [version]: 'removed' } }, version, digest));
    const partial = registry('2.0.0-rc.2', 'next');
    delete partial.time['2.0.0-rc.2'];
    assert.throws(() => published(partial, '2.0.0-rc.2', digest));
    assert.throws(() => published(partial, '2.0.0-rc.3', digest));
    for (const bad of [null, {}, { ...registry(), versions: {} }, { ...registry(), name: 'other' },
        { ...registry(), 'dist-tags': {} }, { ...registry(), time: null }]) {
        assert.throws(() => published(bad, version, digest));
    }
});

test('GitHub read-back: missing steps only, never replace an existing tag or release', () => {
    const ref = { target: { oid: sha } };
    const info = { isDraft: false, isPrerelease: false, tagName: version, name: version };
    const next = (tag, entry, onNpm = true) => release.githubStep(
        { ref: tag, release: entry, latestRelease: { tagName: entry ? version : '1.9.9' } }, version, sha, onNpm);
    assert.equal(next(null, null, false), 'npm');
    assert.equal(next(null, null), 'tag');
    assert.equal(next(ref, null), 'release');
    assert.equal(next(ref, info), 'done');
    assert.throws(() => next(ref, null, false));
    assert.throws(() => next({ target: { oid: 'b'.repeat(40) } }, null));
    assert.throws(() => next(null, info));
    assert.throws(() => next(undefined, undefined));
    assert.throws(() => next(ref, { ...info, isDraft: true }));
    assert.throws(() => next(ref, { ...info, isPrerelease: true }));
    assert.throws(() => release.githubStep({ ref: null, release: null,
        latestRelease: { tagName: '2.1.0' } }, version, sha, true));
});

test('artifact hand-off rejects any byte change or missing checksum', () => {
    const bytes = Buffer.from('archive');
    const expected = require('node:crypto').createHash('sha512').update(bytes).digest('hex');
    release.checkArchive(bytes, expected);
    assert.throws(() => release.checkArchive(Buffer.from('different'), expected));
    assert.throws(() => release.checkArchive(bytes, ''));
});

test('only a normal master push to the intended workflow can run a release job', () => {
    const push = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REPOSITORY: repo,
        GITHUB_REF: 'refs/heads/master', GITHUB_SHA: sha,
        GITHUB_WORKFLOW_REF: `${repo}/.github/workflows/release.yml@refs/heads/master` };
    release.checkContext(push);
    for (const change of [{ GITHUB_REPOSITORY: 'elsewhere' }, { GITHUB_SHA: 'master' },
        { GITHUB_REF: 'refs/tags/2.0.0' }, { GITHUB_WORKFLOW_REF: 'other' },
        { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }]) {
        assert.throws(() => release.checkContext({ ...push, ...change }));
    }
});

// Mirror npm audit signatures --json --include-attestations, not a registry claim.
function auditReport() {
    const predicateType = 'https://slsa.dev/provenance/v1';
    const statement = {
        predicateType,
        subject: [{ name: `pkg:npm/${name}@${version}`, digest: { sha512: digest } }],
        predicate: { buildDefinition: {
            externalParameters: { workflow: { repository: `https://github.com/${repo}`,
                path: '.github/workflows/release.yml', ref: 'refs/heads/master' } },
            resolvedDependencies: [{ uri: `git+https://github.com/${repo}@refs/heads/master`,
                digest: { gitCommit: sha } }],
        } },
    };
    const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
    return { invalid: [], missing: [], verified: [{ name, version, registry: 'https://registry.npmjs.org/',
        attestationBundles: [{ predicateType, bundle: { dsseEnvelope: { payload } } }] }] };
}

test('verified npm provenance must bind this package, workflow, archive and commit', () => {
    const report = auditReport();
    const signed = report.verified[0].attestationBundles[0].bundle;
    report.verified[0].attestationBundles.unshift({ predicateType: 'publish', bundle: {} });
    assert.equal(release.provenance(report, version, digest, sha), signed);
    assert.throws(() => release.provenance(report, version, digest, 'b'.repeat(40)));
    assert.throws(() => release.provenance(report, version, 'cd'.repeat(64), sha));
    assert.throws(() => release.provenance(report, '2.0.1', digest, sha));
    for (const change of [r => r.invalid.push({}), r => r.missing.push({}),
        r => r.verified[0].name = 'some-dependency', r => r.verified[0].attestationBundles.pop(),
        r => r.verified[0].attestationBundles[0].predicateType = 'not-provenance']) {
        const other = auditReport();
        change(other);
        assert.throws(() => release.provenance(other, version, digest, sha));
    }
    const envelope = signed.dsseEnvelope;
    const statement = JSON.parse(Buffer.from(envelope.payload, 'base64'));
    statement.predicate.buildDefinition.externalParameters.workflow.path = 'wrong.yml';
    envelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64');
    assert.throws(() => release.provenance(report, version, digest, sha));
});

test('safe resumption writes only missing GitHub objects and verifies each response', async () => {
    const latest = { tagName: '1.9.9' };
    const ref = { target: { oid: sha } };
    const empty = { ref: null, release: null, latestRelease: latest };
    const tagged = { ...empty, ref };
    const done = { ref, release: { tagName: version, isDraft: false, isPrerelease: false, name: version },
        latestRelease: { tagName: version } };
    const posts = [];
    const post = async (endpoint, payload) => posts.push([endpoint, payload]);
    const run = (...states) => release.finish(version, sha, async () => states.shift(), post);
    await run(empty, tagged, done);
    assert.deepEqual(posts.map(([url]) => url), [`repos/${repo}/git/refs`, `repos/${repo}/releases`]);
    assert.deepEqual(posts[0][1], { ref: `refs/tags/${version}`, sha });
    assert.equal(posts[1][1].target_commitish, sha);
    assert.equal(posts[1][1].make_latest, 'true');
    posts.length = 0;
    await run(tagged, done);
    assert.equal(posts.length, 1);
    assert.equal(posts[0][1].tag_name, version);
    posts.length = 0;
    await run(done);
    assert.equal(posts.length, 0);
    await assert.rejects(run(empty, empty));
    assert.equal(posts.length, 1);
    await assert.rejects(run(tagged, tagged));
    assert.equal(posts.length, 2);
    await assert.rejects(run({ ...tagged, ref: { target: { oid: 'wrong' } } }));
    assert.equal(posts.length, 2);
});

test('a prerelease leaves the latest stable GitHub release intact', async () => {
    const rc = '2.0.0-rc.1';
    const tagged = { ref: { target: { oid: sha } }, latestRelease: { tagName: '1.9.9' }, release: null };
    const done = { ...tagged, release: { tagName: rc, name: rc, isDraft: false, isPrerelease: true } };
    const states = [tagged, done];
    const posts = [];
    await release.finish(rc, sha, async () => states.shift(), async (url, body) => posts.push(body));
    assert.equal(posts.length, 1);
    assert.equal(posts[0].prerelease, true);
    assert.equal(posts[0].make_latest, 'false');
    assert.equal(posts[0].tag_name, rc);
});
