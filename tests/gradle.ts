import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { readStaging, validate } from '../src/staging.ts';
import { publish } from '../src/publish.ts';
import { probe } from './r2.ts';
import { Memory } from './memory.ts';

const root = mkdtempSync(join(tmpdir(), 'vigesco-'));
const storage = new Memory();
const requests = new Set<string>();
const server = createServer(async (req, res) => {
	const key = req.url!.slice(1);
	requests.add(key);
	const object = await storage.get(key);
	if (!object) {
		res.writeHead(404).end();
		return;
	}
	res.setHeader('Content-Length', object.body.length);
	res.end(object.body);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let cleanup: (() => Promise<void>) | undefined;
try {
	const address = server.address();
	assert(address && typeof address !== 'string');
	let url = 'http://127.0.0.1:' + address.port + '/releases';
	const producer = join(root, 'producer');
	const consumer = join(root, 'consumer');
	mkdirSync(producer);
	mkdirSync(consumer);
	writeFileSync(join(producer, 'settings.gradle'), "rootProject.name='gradle-conventions'");
	writeFileSync(
		join(producer, 'build.gradle'),
		`
plugins { id 'java-gradle-plugin'; id 'maven-publish' }
group='gg.vigesco'
version='1.0.0-rc.1'
java { withSourcesJar(); withJavadocJar() }
gradlePlugin {
 plugins {
  sampleJava { id='gg.vigesco.java'; implementationClass='org.gradle.api.plugins.JavaPlugin' }
  sampleNeo { id='gg.vigesco.neoforge'; implementationClass='org.gradle.api.plugins.JavaLibraryPlugin' }
 }
}
publishing { repositories { maven { name='staging'; url=uri('build/staging') } } }
`,
	);
	const gradle = promisify(execFile);
	await gradle('gradle', ['--offline', 'publishAllPublicationsToStagingRepository'], {
		cwd: producer,
	});
	const files = readStaging(join(producer, 'build/staging'));
	const releases = validate(files, 'vigesco/gradle-conventions', 'v1.0.0-rc.1');
	const live = process.argv.includes('--r2');
	if (live) {
		const check = await probe(releases);
		cleanup = check.cleanup;
		url = check.url;
	} else
		await publish(storage, releases, {
			dryRun: false,
			verify: async (key, bytes) => {
				const response = await fetch(url + '/' + key.slice('releases/'.length));
				assert(response.ok);
				assert(bytes.equals(Buffer.from(await response.arrayBuffer())));
			},
		});
	requests.clear();
	const repo = "maven { url=uri('" + url + "'); allowInsecureProtocol=true }";
	writeFileSync(
		join(consumer, 'settings.gradle'),
		'pluginManagement { repositories { ' + repo + ' } }',
	);
	writeFileSync(
		join(consumer, 'build.gradle'),
		`
plugins { id 'gg.vigesco.java' version '1.0.0-rc.1'; id 'gg.vigesco.neoforge' version '1.0.0-rc.1' }
repositories { ${repo} }
dependencies { implementation 'gg.vigesco:gradle-conventions:1.+' }
tasks.register('verify') {
 doLast {
  assert plugins.hasPlugin('java-library')
  assert configurations.compileClasspath.singleFile.name=='gradle-conventions-1.0.0-rc.1.jar'
 }
}
`,
	);
	const result = await gradle(
		'gradle',
		[
			...(live ? ['--gradle-user-home', join(root, 'cache'), '--no-daemon'] : []),
			'--refresh-dependencies',
			'verify',
		],
		{ cwd: consumer },
	);
	console.log(result.stdout);
	if (!live) {
		assert(requests.has('releases/gg/vigesco/gradle-conventions/maven-metadata.xml'));
		for (const release of releases)
			assert([...requests].some((key) => key.includes(release.path + '/') && key.endsWith('.pom')));
		assert([...requests].some((key) => key.endsWith('.jar')));
	}
	assert.equal((await fetch(url + '/absent.jar')).status, 404);
} finally {
	server.close();
	await cleanup?.();
	rmSync(root, { recursive: true, force: true });
}
