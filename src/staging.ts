import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';
import { versionSchema } from './versions.ts';
import policies from '../config/publishers.json' with { type: 'json' };

const publishers = z
	.record(
		z.string(),
		z.object({
			id: z.number().int().positive(),
			workflow: z.string(),
			coordinates: z.array(z.string().regex(/^gg\.vigesco(?:\.[\w-]+)*:[\w-][\w.-]*$/)).min(1),
		}),
	)
	.parse(policies);
const owners = new Set<string>();
for (const policy of Object.values(publishers)) {
	for (const coordinate of policy.coordinates) {
		if (owners.has(coordinate)) throw Error('Duplicate owner for ' + coordinate);
		owners.add(coordinate);
	}
}

/** Look up the trusted policy before requesting any GitHub data. */
export function publisher(repository: string) {
	if (!Object.hasOwn(publishers, repository)) throw Error('Unknown publisher');
	return publishers[repository];
}

export type Files = Map<string, Buffer>;
export type Release = {
	groupId: string;
	artifactId: string;
	version: string;
	path: string;
	files: Files;
};
export const algorithms = ['sha1', 'sha256', 'sha512', 'md5'] as const;

/** Return the lower-case hex digest used in Maven sidecars. */
export function digest(bytes: Buffer, algorithm: string = 'sha256') {
	return createHash(algorithm).update(bytes).digest('hex');
}

/** Reject DTDs and preserve version strings such as 1.10 verbatim. */
export function parseXml(bytes: Buffer) {
	const xml = bytes.toString();
	if (bytes.length > 4_000_000 || /<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true)
		throw Error('Invalid Maven XML');
	return new XMLParser({ parseTagValue: false, processEntities: false }).parse(xml);
}

/** Read a local staging tree without following symlinks. */
export function readStaging(root: string) {
	const files: Files = new Map();
	function visit(path: string) {
		const file = join(root, path);
		const stat = lstatSync(file);
		if (stat.isFile()) files.set(path, readFileSync(file));
		else if (stat.isDirectory())
			for (const name of readdirSync(file)) visit(path ? path + '/' + name : name);
		else throw Error('Unexpected file type: ' + path);
	}
	visit('');
	return files;
}

function validateModule(bytes: Buffer, release: Release) {
	const { component, variants } = JSON.parse(bytes.toString());
	if (
		component.group !== release.groupId ||
		component.module !== release.artifactId ||
		component.version !== release.version
	)
		throw Error('Wrong Gradle component');
	for (const variant of variants) {
		for (const entry of variant.files ?? []) {
			const file = release.files.get(entry.url);
			if (
				!file ||
				entry.name !== entry.url ||
				entry.size !== file.length ||
				entry.sha256 !== digest(file)
			)
				throw Error('Invalid Gradle file reference');
			for (const algorithm of algorithms)
				if (entry[algorithm] !== undefined && entry[algorithm] !== digest(file, algorithm))
					throw Error('Invalid Gradle file digest');
		}
	}
}

function validatePublication(release: Release, coordinates: string[]) {
	const { files, artifactId, groupId, version } = release;
	const base = artifactId + '-' + version;
	const pom = files.get(base + '.pom');
	if (!pom) throw Error('Missing POM for ' + base);
	const { project } = parseXml(pom);
	if (
		project?.groupId !== groupId ||
		project.artifactId !== artifactId ||
		project.version !== version
	)
		throw Error('Mismatched POM for ' + base);
	const module = files.get(base + '.module');
	if (module) validateModule(module, release);
	if (pom.includes('published-with-gradle-metadata') && !module)
		throw Error('Missing Gradle module metadata');
	if (artifactId.endsWith('.gradle.plugin')) {
		const dependency = project.dependencies?.dependency;
		const target = dependency?.groupId + ':' + dependency?.artifactId;
		if (
			artifactId !== groupId + '.gradle.plugin' ||
			project.packaging !== 'pom' ||
			!coordinates.includes(target) ||
			target.endsWith('.gradle.plugin') ||
			dependency.version !== version ||
			files.size !== 1
		)
			throw Error('Invalid plugin marker ' + base);
	} else if (!files.has(base + '.jar')) throw Error('Missing JAR for ' + base);
}

/** Derive the entire release set from trusted coordinates and the tag. Reject every extra path. */
export function validate(staging: Files, repository: string, tag: string) {
	const { coordinates } = publisher(repository);
	if (!tag.startsWith('v')) throw Error('Expected a v-prefixed release tag');
	const version = versionSchema.parse(tag.slice(1));
	const releases = coordinates.map((coordinate) => {
		const [groupId, artifactId] = coordinate.split(':');
		return {
			groupId,
			artifactId,
			version,
			path: groupId.replaceAll('.', '/') + '/' + artifactId,
			files: new Map<string, Buffer>(),
		};
	});
	for (const [path, bytes] of staging) {
		const checksum = /\.(sha1|sha256|sha512|md5)$/.exec(path);
		if (checksum) {
			const original = staging.get(path.slice(0, -checksum[0].length));
			if (!original || bytes.toString().trim().toLowerCase() !== digest(original, checksum[1]))
				throw Error('Invalid checksum for ' + path);
			continue;
		}
		if (releases.some((item) => path === item.path + '/maven-metadata.xml')) continue;
		const release = releases.find((item) => path.startsWith(item.path + '/' + version + '/'));
		if (!release) throw Error('Unexpected path: ' + path);
		const name = path.slice(release.path.length + version.length + 2);
		const prefix = release.artifactId + '-' + version;
		const suffix = name.slice(prefix.length);
		if (
			!bytes.length ||
			!name.startsWith(prefix) ||
			!/^((-[\w][\w.-]*)?\.jar|\.pom|\.module)$/.test(suffix)
		)
			throw Error('Invalid artifact: ' + path);
		release.files.set(name, bytes);
	}
	for (const release of releases) validatePublication(release, coordinates);
	return releases;
}
