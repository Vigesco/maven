import { parseArgs } from 'node:util';
import { z } from 'zod';
import { download } from './github.ts';
import { readStaging, validate } from './staging.ts';
import { prepareComparator } from './versions.ts';
import { publicReader, r2 } from './storage.ts';
import { publish } from './publish.ts';

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			repository: { type: 'string' },
			tag: { type: 'string' },
			input: { type: 'string' },
			run: { type: 'string' },
		},
	});
	const [command] = z.tuple([z.enum(['validate', 'plan', 'publish'])]).parse(positionals);
	const repository = z.string().parse(values.repository).toLowerCase();
	if (values.run && (values.input || values.tag))
		throw Error('Use either --run or local --input and --tag');
	if (!values.run && command === 'publish')
		throw Error('Publication requires a verified GitHub --run');
	const { source, files } = values.run
		? await download(repository, values.run, command)
		: {
				source: { repository, tag: z.string().parse(values.tag) },
				files: readStaging(z.string().min(1).parse(values.input)),
			};
	const releases = validate(
		files,
		repository,
		'version' in source ? 'v' + source.version : source.tag,
	);
	const manifest = {
		schemaVersion: 1,
		channel: 'releases',
		source,
		publications: releases.map(({ groupId, artifactId, version }) => ({
			groupId,
			artifactId,
			version,
		})),
	};
	console.log(JSON.stringify({ event: 'validated', manifest }));
	if (command === 'validate') return;
	await prepareComparator();
	const storage = r2(JSON.stringify(source));
	const plan = await publish(storage, releases, {
		dryRun: command === 'plan',
		verify: publicReader(process.env.MAVEN_PUBLIC_URL ?? 'https://maven.vigesco.gg'),
	});
	console.log(
		JSON.stringify({ event: command === 'plan' ? 'planned' : 'published', source, ...plan }),
	);
}

main().catch((error) => {
	const message =
		error instanceof z.ZodError
			? error.issues.map((issue) => issue.path.join('.') + ' ' + issue.message)
			: error.message;
	console.error(JSON.stringify({ event: 'failed', message }));
	process.exitCode = 1;
});
