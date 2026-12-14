import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	S3Client,
	GetObjectCommand,
	PutObjectCommand,
	S3ServiceException,
} from '@aws-sdk/client-s3';
import { r2 } from '../src/storage.ts';

test('R2 sends conditional writes, cache directives and provenance, and propagates access failures', async (t) => {
	Object.assign(process.env, {
		MAVEN_BUCKET: 'test',
		CF_ACCOUNT_ID: '0'.repeat(32),
		R2_ACCESS_KEY_ID: 'example',
		R2_SECRET_ACCESS_KEY: 'example',
	});
	const store = r2('test-run');
	const commands: PutObjectCommand[] = [];
	let status = 404;
	t.mock.method(
		S3Client.prototype,
		'send',
		async (command: GetObjectCommand | PutObjectCommand) => {
			if (command instanceof PutObjectCommand) {
				commands.push(command);
				if (status !== 412) return {};
			}
			throw new S3ServiceException({
				name: status === 404 ? 'NoSuchKey' : 'Failure',
				$fault: 'client',
				$metadata: { httpStatusCode: status },
			});
		},
	);
	const body = Buffer.from('sample');
	assert.equal(await store.get('missing'), undefined);
	await store.put('releases/a.jar', body);
	await store.put('releases/maven-metadata.xml.sha1', body, '"etag"');
	const [jar, metadata] = commands.map((command) => command.input);
	assert.equal(jar.IfNoneMatch, '*');
	assert.equal(jar.Metadata?.origin, 'test-run');
	assert.match(jar.CacheControl!, /immutable/);
	assert.equal(metadata.IfMatch, '"etag"');
	assert.equal(metadata.IfNoneMatch, undefined);
	assert.match(metadata.CacheControl!, /no-cache/);
	status = 412;
	assert.equal(await store.put('key', body), false);
	status = 403;
	await assert.rejects(store.get('key'), S3ServiceException);
});
