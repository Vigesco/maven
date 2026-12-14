import { z } from 'zod';
import { algorithms, digest, parseXml, type Release, type Files } from './staging.ts';
import { sortVersions, versionSchema } from './versions.ts';
import type { Storage, Stored } from './storage.ts';

type Verify = (key: string, body: Buffer) => Promise<void>;
const attempts = 8;

function sidecars(key: string, body: Buffer) {
	return algorithms.map(
		(algorithm) => [key + '.' + algorithm, Buffer.from(digest(body, algorithm))] as const,
	);
}

function immutableObjects(release: Release) {
	const prefix = 'releases/' + release.path + '/' + release.version + '/';
	const files: Files = new Map();
	const hashes: Record<string, string> = {};
	for (const name of [...release.files.keys()].sort()) {
		const body = release.files.get(name)!;
		hashes[name] = digest(body);
		files.set(prefix + name, body);
		for (const [key, checksum] of sidecars(prefix + name, body)) files.set(key, checksum);
	}
	// Claim the full set first. Otherwise conflicting retries could combine two builds.
	const claim = Buffer.from(JSON.stringify(hashes));
	return { claim: prefix + 'vigesco-release.json', body: claim, files };
}

function mergedMetadata(release: Release, existing?: Stored) {
	const { groupId, artifactId, version } = release;
	let versions: string[] = [];
	if (existing) {
		const { metadata } = parseXml(existing.body);
		if (metadata?.groupId !== groupId || metadata.artifactId !== artifactId)
			throw Error('Unexpected metadata at ' + release.path);
		const entries = metadata.versioning?.versions?.version;
		versions = z
			.array(versionSchema)
			.min(1)
			.parse(Array.isArray(entries) ? entries : [entries]);
		if (versions.includes(version)) return existing.body;
	}
	const ordered = sortVersions([...new Set([...versions, version])]);
	const latest = ordered.at(-1);
	const timestamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
	return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
  <versioning>
    <latest>${latest}</latest>
    <release>${latest}</release>
    <versions>
${ordered.map((value) => '      <version>' + value + '</version>').join('\n')}
    </versions>
    <lastUpdated>${timestamp}</lastUpdated>
  </versioning>
</metadata>
`);
}

/** Retry the whole merge if a writer changes the XML during checksum repair. */
async function advertise(store: Storage, release: Release, verify: Verify) {
	const key = 'releases/' + release.path + '/maven-metadata.xml';
	retry: for (let attempt = 0; attempt < attempts; attempt++) {
		const current = await store.get(key);
		const body = mergedMetadata(release, current);
		if (!current?.body.equals(body) && !(await store.put(key, body, current?.etag))) continue;
		const checksums = sidecars(key, body);
		for (const [path, checksum] of checksums) {
			const old = await store.get(path);
			if (old?.body.equals(checksum)) continue;
			// Read the sidecar before checking XML so a later repair invalidates our ETag.
			if (!(await store.get(key))?.body.equals(body)) continue retry;
			if (!(await store.put(path, checksum, old?.etag))) continue retry;
		}
		if (!(await store.get(key))?.body.equals(body)) continue;
		await verify(key, body);
		for (const [path, checksum] of checksums) {
			if (!(await store.get(path))?.body.equals(checksum)) continue retry;
			await verify(path, checksum);
		}
		return;
	}
	throw Error('Metadata contention at ' + key + '; retry publication');
}

/** Preflight every coordinate, reserve each file set, then verify all files before discovery. */
export async function publish(
	store: Storage,
	releases: Release[],
	options: { dryRun: boolean; verify: Verify },
) {
	const batches = releases.map(immutableObjects);
	const objects: Files = new Map();
	for (const batch of batches) objects.set(batch.claim, batch.body);
	for (const batch of batches) for (const [key, bytes] of batch.files) objects.set(key, bytes);
	const missing: string[] = [];
	for (const [key, bytes] of objects) {
		const stored = await store.get(key);
		if (!stored) missing.push(key);
		else if (!stored.body.equals(bytes)) throw Error('Immutable release conflict at ' + key);
	}
	const metadata = releases.map((release) => 'releases/' + release.path + '/maven-metadata.xml');
	for (const [index, key] of metadata.entries())
		mergedMetadata(releases[index], await store.get(key));
	const plan = { create: missing, reuse: objects.size - missing.length, metadata };
	if (options.dryRun) return plan;
	for (const key of missing) {
		const bytes = objects.get(key)!;
		await store.put(key, bytes);
		if (!(await store.get(key))?.body.equals(bytes))
			throw Error('Conditional write conflict or verification failure at ' + key);
	}
	for (const batch of batches)
		for (const [key, bytes] of batch.files) await options.verify(key, bytes);
	for (const release of releases) await advertise(store, release, options.verify);
	return plan;
}
