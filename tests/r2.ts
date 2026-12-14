import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { connect, r2, publicReader, type Storage } from '../src/storage.ts';
import type { Release } from '../src/staging.ts';
import { publish } from '../src/publish.ts';

/** Run an isolated integration check. The caller must clean up after Gradle exits. */
export async function probe(releases: Release[]) {
	const { client, Bucket } = connect();
	assert.equal(process.env.TEST_BUCKET_CONFIRM, Bucket);
	const prefix = 'checks/' + randomUUID() + '/';
	const root = new URL(process.env.MAVEN_PUBLIC_URL!);
	assert.equal(root.protocol, 'https:');
	assert(!root.hostname.endsWith('.r2.cloudflarestorage.com'));
	const base = root.origin + '/' + prefix;
	const verify = publicReader(base);
	const remote = r2('integration-test');
	const written = new Set<string>();
	const store: Storage = {
		get: (key) => remote.get(prefix + key),
		put(key, body, etag) {
			written.add(prefix + key);
			return remote.put(prefix + key, body, etag);
		},
	};
	async function cleanup() {
		const results = await Promise.allSettled(
			[...written].map((Key) => client.send(new DeleteObjectCommand({ Bucket, Key }))),
		);
		const remaining = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix }));
		console.log({ prefix, remaining: remaining.KeyCount });
		assert.equal(remaining.KeyCount, 0);
		assert(results.every((result) => result.status === 'fulfilled'));
	}
	console.log({ prefix });
	try {
		const key = 'maven-metadata.xml';
		const first = Buffer.from('<metadata/>');
		const next = Buffer.from('<metadata version="1.1.0"/>');
		assert.equal(await store.get(key), undefined);
		assert.equal(await store.put(key, first), true);
		assert.equal(await store.put(key, next), false);
		const original = await store.get(key);
		assert(original && original.body.equals(first));
		await verify(key, first);
		assert.equal(await store.put(key, next, original.etag), true);
		assert.equal(await store.put(key, first, original.etag), false);
		await verify(key, next);
		console.log('Conditional writes and anonymous reads passed');
		const missing = await fetch(base + 'absent.jar');
		console.log({ missing: missing.status, cache: missing.headers.get('cf-cache-status') });
		assert.equal(missing.status, 404);
		assert.notEqual(missing.headers.get('cf-cache-status'), 'HIT');
		const plan = await publish(store, releases, { dryRun: false, verify });
		console.log({ created: plan.create.length, metadata: plan.metadata });
		const retry = await publish(store, releases, { dryRun: false, verify });
		assert.deepEqual(retry.create, []);
		return { url: base + 'releases', cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}
