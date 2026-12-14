import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { publish } from '../src/publish.ts';
import { prepareComparator } from '../src/versions.ts';
import { digest, parseXml, type Release, algorithms } from '../src/staging.ts';
import { Memory } from './memory.ts';

before(prepareComparator);
const options = { dryRun: false, verify: async () => {} };
const metadata = 'releases/gg/vigesco/core/maven-metadata.xml';
function release(version: string, content = 'original'): Release {
	return {
		groupId: 'gg.vigesco',
		artifactId: 'core',
		version,
		path: 'gg/vigesco/core',
		files: new Map([
			['core-' + version + '.jar', Buffer.from(content)],
			['core-' + version + '.pom', Buffer.from('pom')],
		]),
	};
}
function checkMetadata(store: Memory, versions: string[]) {
	const body = store.objects.get(metadata)!.body;
	const { versioning } = parseXml(body).metadata;
	assert.deepEqual([versioning.versions.version].flat(), versions);
	assert.equal(versioning.latest, versions.at(-1));
	assert.equal(versioning.release, versions.at(-1));
	assert.match(versioning.lastUpdated, /^\d{14}$/);
	for (const algorithm of algorithms)
		assert.equal(
			store.objects.get(metadata + '.' + algorithm)?.body.toString(),
			digest(body, algorithm),
		);
}

test('plan writes nothing and an identical retry preserves bytes and timestamps', async () => {
	const store = new Memory();
	const batch = [release('1.0')];
	const plan = await publish(store, batch, { ...options, dryRun: true });
	assert(plan.create.length > 0);
	assert.equal(store.objects.size, 0);
	await publish(store, batch, options);
	checkMetadata(store, ['1.0']);
	store.put = async () => assert.fail('unexpected write');
	const result = await publish(store, batch, options);
	assert.deepEqual(result.create, []);
	await assert.rejects(publish(store, [release('1.0', 'replacement')], options), /conflict/);
});

test('concurrent versions merge with Maven qualifier and numeric ordering', async () => {
	const store = new Memory();
	await publish(store, [release('1.10-rc1')], options);
	await Promise.all(['1.10', '1.9'].map((version) => publish(store, [release(version)], options)));
	checkMetadata(store, ['1.9', '1.10-rc1', '1.10']);
});

test('only one competing file set can claim the release', async () => {
	const store = new Memory();
	const other = release('1');
	other.files.set('core-1-sources.jar', Buffer.from('extra'));
	const results = await Promise.allSettled([
		publish(store, [release('1')], options),
		publish(store, [other], options),
	]);
	assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
	assert(![...store.objects.keys()].some((path) => path.endsWith('sources.jar')));
});

for (const suffix of ['.jar.sha256', 'maven-metadata.xml', 'maven-metadata.xml.sha1']) {
	test('retry completes after an interrupted write to ' + suffix, async () => {
		const store = new Memory();
		const put = store.put.bind(store);
		store.put = async (key, ...args) => {
			if (key.endsWith(suffix)) throw Error('interrupted');
			return put(key, ...args);
		};
		const batch = [release('2')];
		await assert.rejects(publish(store, batch, options), /interrupted/);
		if (!suffix.endsWith('sha1')) assert(!store.objects.has(metadata));
		store.put = put;
		await publish(store, batch, options);
		checkMetadata(store, ['2']);
	});
}

test('no coordinate becomes discoverable if a public download fails', async () => {
	const store = new Memory();
	await assert.rejects(
		publish(store, [release('1'), release('2')], {
			dryRun: false,
			verify: async (key) => {
				if (key.endsWith('core-2.jar')) throw Error('stale cache');
			},
		}),
		/stale cache/,
	);
	assert(!store.objects.has(metadata));
});

test('corrupt metadata blocks writes instead of losing history', async () => {
	const store = new Memory();
	await store.put(metadata, Buffer.from('<metadata/>'));
	await assert.rejects(publish(store, [release('3')], options), /metadata/);
	assert.equal(store.objects.size, 1);
});
