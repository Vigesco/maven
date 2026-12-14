import type { Storage, Stored } from '../src/storage.ts';
import { digest } from '../src/staging.ts';

export class Memory implements Storage {
	objects = new Map<string, Stored>();
	/** Simulate R2's strong reads. */
	async get(key: string) {
		return this.objects.get(key);
	}
	/** Compare and commit in one synchronous operation. */
	async put(key: string, body: Buffer, etag?: string) {
		if (this.objects.get(key)?.etag !== etag) return false;
		this.objects.set(key, { body, etag: digest(body) });
		return true;
	}
}
