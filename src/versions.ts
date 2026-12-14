import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

// Match the snapshot suffix and timestamp formats recognised by Maven ArtifactUtils.isSnapshot.
export const versionSchema = z
	.string()
	.max(128)
	.regex(/^[0-9A-Za-z][0-9A-Za-z._+-]*$/)
	.refine((value) => !/(?:snapshot|-\d{8}\.\d{6}-\d+)$/i.test(value), 'Snapshots are disabled');
const jar = fileURLToPath(new URL('../build/maven-artifact.jar', import.meta.url));
const expected = '0bfd1c121f907642344311d81e4dfd93eba6c24dc712cc0aeae273eb22833022';

/** Fetch the pinned Apache comparator once. Check the bytes before each invocation. */
export async function prepareComparator() {
	mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
	let bytes: Buffer;
	try {
		bytes = readFileSync(jar);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		const response = await fetch(
			'https://repo.maven.apache.org/maven2/org/apache/maven/maven-artifact/3.9.11/maven-artifact-3.9.11.jar',
		);
		if (!response.ok) throw Error('Cannot download Maven comparator');
		bytes = Buffer.from(await response.arrayBuffer());
		checkDigest(bytes);
		writeFileSync(jar, bytes);
	}
	checkDigest(bytes);
}
function checkDigest(bytes: Buffer) {
	if (createHash('sha256').update(bytes).digest('hex') !== expected)
		throw Error('Invalid Maven comparator digest');
}

/** Keep distinct version spellings even when Maven considers them equal. */
export function sortVersions(versions: string[]) {
	if (versions.length < 2) return versions;
	checkDigest(readFileSync(jar));
	const source = fileURLToPath(new URL('SortVersions.java', import.meta.url));
	return execFileSync('java', ['-cp', jar, source], {
		input: versions.join('\n'),
		encoding: 'utf8',
	})
		.trim()
		.split(/\r?\n/);
}
