import { fromBufferPromise } from 'yauzl';
import { buffer } from 'node:stream/consumers';
import { z } from 'zod';
import { digest, publisher, type Files } from './staging.ts';
import { versionSchema } from './versions.ts';

const maxBytes = 256 * 1024 * 1024;

/** Read ZIP entries in memory. Never extract build output into the checkout. */
export async function unpack(archive: Buffer) {
	const zip = await fromBufferPromise(archive, { strictFileNames: true });
	const files: Files = new Map();
	let total = 0;
	try {
		if (zip.entryCount > 2000) throw Error('Too many ZIP entries');
		for await (const entry of zip.eachEntry()) {
			const name = entry.fileName;
			const type = (entry.externalFileAttributes >>> 16) & 0o170000;
			if (
				(type !== 0 && type !== 0o100000) ||
				!/^gg\/[a-zA-Z0-9_.+/-]+$/.test(name) ||
				name.split('/').some((part) => !part || part === '.' || part === '..') ||
				files.has(name)
			)
				throw Error('Unsafe or duplicate ZIP entry');
			total += entry.uncompressedSize;
			if (total > maxBytes) throw Error('Staging archive exceeds 256 MiB');
			files.set(name, await buffer(await zip.openReadStreamPromise(entry)));
		}
		return files;
	} finally {
		zip.close();
	}
}

const identity = z.object({ id: z.number(), full_name: z.string() });
const sha = z.string().regex(/^[a-f0-9]{40}$/);

/** Authenticate the source independently of all dispatch fields and staged bytes. */
export function verifyRun(
	repository: string,
	id: string,
	data: unknown,
	operation: 'plan' | 'publish' | 'validate' = 'publish',
) {
	const policy = publisher(repository);
	const run = z
		.object({
			id: z.number().int(),
			repository: identity,
			head_repository: identity,
			event: z.enum(['push', 'workflow_dispatch']),
			status: z.literal('completed'),
			conclusion: z.literal('success'),
			path: z.literal(policy.workflow),
			head_sha: sha,
			head_branch: z.string(),
			run_attempt: z.literal(1),
		})
		.parse(data);
	if (String(run.id) !== id) throw Error('Wrong workflow run');
	for (const source of [run.repository, run.head_repository]) {
		if (source.id !== policy.id || source.full_name.toLowerCase() !== repository)
			throw Error('Unexpected source repository');
	}
	const source = { repository, commit: run.head_sha, workflowRunId: id };
	if (run.event === 'workflow_dispatch') {
		if (operation !== 'plan' || run.head_branch !== 'main')
			throw Error(
				'Manual staging runs are only valid for plans from main. Use plan --run with a main build.',
			);
		return { ...source, ref: 'heads/main', version: '0.0.0-dry-run.' + id };
	}
	if (!run.head_branch.startsWith('v')) throw Error('Release requires a v-prefixed tag');
	const version = versionSchema.parse(run.head_branch.slice(1));
	return { ...source, ref: 'tags/' + run.head_branch, version };
}

/** Pin a successful release run to its current Git ref and GitHub's artifact digest. */
export async function download(
	repository: string,
	runId: string,
	operation: 'plan' | 'publish' | 'validate' = 'publish',
) {
	publisher(repository);
	z.string()
		.regex(/^[1-9]\d*$/)
		.parse(runId);
	const token = z.string().min(1).parse(process.env.SOURCE_TOKEN);
	async function request(path: string) {
		const response = await fetch('https://api.github.com/repos/' + repository + '/' + path, {
			headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
			signal: AbortSignal.timeout(90000),
		});
		if (!response.ok) throw Error('GitHub returned HTTP ' + response.status + ' for ' + path);
		return response;
	}
	const runPath = 'actions/runs/' + runId;
	const source = verifyRun(repository, runId, await (await request(runPath)).json(), operation);
	const ref = await (await request('git/ref/' + source.ref)).json();
	if (
		ref.ref !== 'refs/' + source.ref ||
		ref.object.type !== 'commit' ||
		ref.object.sha !== source.commit
	)
		throw Error('Ref does not identify the build commit');
	const list = await (await request(runPath + '/artifacts?name=maven-staging')).json();
	const artifact = z.object({
		id: z.number().int().positive(),
		name: z.literal('maven-staging'),
		expired: z.literal(false),
		size_in_bytes: z.number().positive().max(maxBytes),
		digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
		workflow_run: z.object({
			id: z.literal(Number(runId)),
			head_sha: z.literal(source.commit),
			repository_id: z.literal(publisher(repository).id),
		}),
	});
	const result = z
		.object({ total_count: z.literal(1), artifacts: z.tuple([artifact]) })
		.parse(list);
	const [item] = result.artifacts;
	const response = await request('actions/artifacts/' + item.id + '/zip');
	const archive = Buffer.from(await response.arrayBuffer());
	if ('sha256:' + digest(archive) !== item.digest) throw Error('GitHub artifact digest mismatch');
	return {
		source: { ...source, artifactId: item.id, digest: item.digest },
		files: await unpack(archive),
	};
}
