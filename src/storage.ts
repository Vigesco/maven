import {
	GetObjectCommand,
	PutObjectCommand,
	S3Client,
	S3ServiceException,
} from '@aws-sdk/client-s3';
import { z } from 'zod';

export type Stored = { body: Buffer; etag: string };
export interface Storage {
	get(key: string): Promise<Stored | undefined>;
	/** Create when absent, or replace only the supplied ETag. False means a competing write won. */
	put(key: string, body: Buffer, etag?: string): Promise<boolean>;
}

/** Bind explicit credentials to one bucket. Never fall back to a developer's AWS profile. */
export function connect() {
	const env = z
		.object({
			CF_ACCOUNT_ID: z.string().regex(/^[a-f0-9]{32}$/),
			R2_ACCESS_KEY_ID: z.string().min(1),
			R2_SECRET_ACCESS_KEY: z.string().min(1),
			MAVEN_BUCKET: z.string().regex(/^[a-z0-9-]+$/),
			MAVEN_S3_ENDPOINT: z.url({ protocol: /^https$/ }).optional(),
		})
		.parse(process.env);
	const client = new S3Client({
		region: 'auto',
		forcePathStyle: true,
		endpoint: env.MAVEN_S3_ENDPOINT ?? 'https://' + env.CF_ACCOUNT_ID + '.r2.cloudflarestorage.com',
		credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
		requestChecksumCalculation: 'WHEN_REQUIRED',
	});
	return { client, Bucket: env.MAVEN_BUCKET };
}

/** Write only with an explicit precondition. Temporary checks must never persist in the CDN. */
export function r2(origin: string): Storage {
	const { client, Bucket } = connect();
	return {
		async get(Key) {
			try {
				const response = await client.send(new GetObjectCommand({ Bucket, Key }));
				if (!response.ETag || !response.Body) throw Error('Incomplete response for ' + Key);
				return {
					etag: response.ETag,
					body: Buffer.from(await response.Body.transformToByteArray()),
				};
			} catch (error) {
				if (error instanceof S3ServiceException && error.name === 'NoSuchKey') return;
				throw error;
			}
		},
		async put(Key, Body, etag) {
			const mutable = Key.includes('/maven-metadata.xml');
			const cache = mutable
				? 'no-cache, max-age=0, must-revalidate'
				: 'public, max-age=31536000, immutable';
			const xml = Key.endsWith('.xml') || Key.endsWith('.pom');
			try {
				await client.send(
					new PutObjectCommand({
						Bucket,
						Key,
						Body,
						...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
						CacheControl: Key.startsWith('checks/') ? 'no-store' : cache,
						ContentType: xml ? 'application/xml' : 'application/octet-stream',
						Metadata: { origin },
					}),
				);
				return true;
			} catch (error) {
				if (
					error instanceof S3ServiceException &&
					[412, 409].includes(error.$metadata.httpStatusCode ?? 0)
				)
					return false;
				throw error;
			}
		},
	};
}

/** Check anonymous delivery independently of the signed S3 connection. */
export function publicReader(url: string) {
	const root = z
		.url({ protocol: /^https$/ })
		.parse(url)
		.replace(/\/$/, '');
	return async (key: string, expected: Buffer) => {
		const response = await fetch(root + '/' + key, {
			redirect: 'error',
			signal: AbortSignal.timeout(30000),
		});
		if (!response.ok || !expected.equals(Buffer.from(await response.arrayBuffer())))
			throw Error('Public verification failed for ' + key + ' (HTTP ' + response.status + ')');
	};
}
