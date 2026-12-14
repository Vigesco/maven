import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const root = new URL(process.env.MAVEN_PUBLIC_URL ?? 'https://maven.vigesco.gg');
assert.equal(root.protocol, 'https:');
const path = '/releases/gg/vigesco/cache-check-' + randomUUID();
for (const suffix of ['1/example-1.jar', 'maven-metadata.xml', 'maven-metadata.xml.sha1']) {
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = await fetch(new URL(path + '/' + suffix, root), { redirect: 'error' });
		await response.body?.cancel();
		const status = response.headers.get('cf-cache-status');
		const policy = response.headers.get('cache-control') ?? '';
		console.log({ suffix, http: response.status, status, policy });
		assert.equal(response.status, 404);
		if (status === 'HIT' || /\b(?:s-)?max-age=[1-9]/i.test(policy)) {
			console.error('Cloudflare or the browser can cache a missing ' + suffix);
			process.exitCode = 1;
		}
	}
}
