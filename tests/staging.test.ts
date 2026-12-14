import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, validate, publisher, type Files } from '../src/staging.ts';
import { download, verifyRun, unpack } from '../src/github.ts';
import { execFileSync } from 'node:child_process';

const repo = 'vigesco/gradle-conventions';
const jar = 'gg/vigesco/gradle-conventions/1/gradle-conventions-1.jar';
function staging() {
	const files: Files = new Map([[jar, Buffer.from('jar')]]);
	for (const coordinate of publisher(repo).coordinates) {
		const [group, artifact] = coordinate.split(':');
		const marker = artifact.endsWith('.gradle.plugin')
			? `<packaging>pom</packaging><dependencies><dependency><groupId>gg.vigesco</groupId><artifactId>gradle-conventions</artifactId><version>1</version></dependency></dependencies>`
			: '';
		const pom = `<project><groupId>${group}</groupId><artifactId>${artifact}</artifactId><version>1</version>${marker}</project>`;
		files.set(
			group.replaceAll('.', '/') + '/' + artifact + '/1/' + artifact + '-1.pom',
			Buffer.from(pom),
		);
	}
	return files;
}

test('a tag must describe all and only the authorised coordinates', () => {
	const files = staging();
	assert.equal(validate(files, repo, 'v1').length, 3);
	assert.throws(() => validate(files, 'vigesco/core', 'v1'), /Unknown publisher/);
	assert.throws(() => validate(files, repo, 'v1-SNAPSHOT'), /Snapshots/);
	files.set('gg/vigesco/core/1/core-1.jar', Buffer.from('x'));
	assert.throws(() => validate(files, repo, 'v1'), /Unexpected path/);
});

test('reject nested artifact paths and checksum mismatches', () => {
	const files = staging();
	files.set(jar + '.sha1', Buffer.from('wrong'));
	assert.throws(() => validate(files, repo, 'v1'), /checksum/);
	files.delete(jar + '.sha1');
	files.set(jar.replace('.jar', '-sources/../x.jar'), Buffer.from('x'));
	assert.throws(() => validate(files, repo, 'v1'), /Invalid artifact/);
});

test('reject a marker pointing at another implementation', () => {
	const files = staging();
	const key = [...files.keys()].find((name) => name.includes('java.gradle.plugin'))!;
	files.set(key, Buffer.from(files.get(key)!.toString().replace('gradle-conventions', 'core')));
	assert.throws(() => validate(files, repo, 'v1'), /Invalid plugin marker/);
});

const identity = { id: 1495680286, full_name: 'Vigesco/gradle-conventions' };
const run = {
	repository: identity,
	head_repository: identity,
	id: 12,
	head_sha: 'a'.repeat(40),
	head_branch: 'v1',
	path: '.github/workflows/release.yml',
	event: 'push',
	status: 'completed',
	conclusion: 'success',
	run_attempt: 1,
};
test('source identity, workflow, event and conclusion come from GitHub', () => {
	assert.equal(verifyRun(repo, '12', run).ref, 'tags/v1');
	for (const change of [
		{ head_repository: { ...identity, id: 123 } },
		{ path: '.github/workflows/ci.yml' },
		{ event: 'pull_request' },
		{ conclusion: 'failure' },
		{ id: 1 },
	]) {
		assert.throws(() => verifyRun(repo, '12', { ...run, ...change }));
	}
});

function fixtureArchive() {
	return execFileSync('python3', [
		'-c',
		`import zipfile, sys, io
archive = io.BytesIO()
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("gg/aa/file", "ok")
sys.stdout.buffer.write(archive.getvalue())`,
	]);
}

test('the archive reader rejects traversal before extraction', async () => {
	const traversal = Buffer.from(
		fixtureArchive().toString('latin1').replaceAll('gg/aa/file', 'gg/../file'),
		'latin1',
	);
	await assert.rejects(unpack(traversal), /invalid relative path|Unsafe/);
});

test('the downloaded ZIP must match the verified run, tag and GitHub digest', async (t) => {
	const archive = fixtureArchive();
	const ref = { ref: 'refs/tags/v1', object: { type: 'commit', sha: run.head_sha } };
	const artifact = {
		id: 3,
		name: 'maven-staging',
		expired: false,
		size_in_bytes: archive.length,
		digest: 'sha256:' + digest(archive),
		workflow_run: { id: run.id, head_sha: run.head_sha, repository_id: identity.id },
	};
	process.env.SOURCE_TOKEN = 'test';
	t.mock.method(globalThis, 'fetch', async (url: string) => {
		switch (url.replace('https://api.github.com/repos/' + repo + '/', '')) {
			case 'actions/runs/12':
				return Response.json(run);
			case 'git/ref/tags/v1':
				return Response.json(ref);
			case 'actions/runs/12/artifacts?name=maven-staging':
				return Response.json({ total_count: 1, artifacts: [artifact] });
			case 'actions/artifacts/3/zip':
				return new Response(archive);
			default:
				throw Error('Unexpected request');
		}
	});
	const result = await download(repo, '12');
	assert.equal(result.files.get('gg/aa/file')?.toString(), 'ok');
	assert.equal(result.source.digest, artifact.digest);
	artifact.digest = 'sha256:' + '0'.repeat(64);
	await assert.rejects(download(repo, '12'), /digest mismatch/);
	ref.object.sha = 'b'.repeat(40);
	await assert.rejects(download(repo, '12'), /Ref does not identify/);
});

test('manual staging requires main and cannot supply a publication', () => {
	const manual = { ...run, event: 'workflow_dispatch', head_branch: 'main' };
	const source = verifyRun(repo, '12', manual, 'plan');
	assert.equal(source.ref, 'heads/main');
	assert.equal(source.version, '0.0.0-dry-run.12');
	assert.throws(() => verifyRun(repo, '12', manual, 'publish'), /only valid for plans/);
	assert.throws(
		() => verifyRun(repo, '12', { ...manual, head_branch: 'other' }, 'plan'),
		/only valid for plans/,
	);
});

test('Maven snapshot aliases cannot enter release metadata, but release candidates can', () => {
	for (const version of ['1.2.3.SnApShOt', '1.2.3-20261214.123456-1']) {
		assert.throws(() => verifyRun(repo, '12', { ...run, head_branch: 'v' + version }), /Snapshots/);
	}
	const candidate = verifyRun(repo, '12', { ...run, head_branch: 'v1.2.3-rc.1' });
	assert.equal(candidate.version, '1.2.3-rc.1');
});
