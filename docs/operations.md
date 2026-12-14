# Operate the release publisher

## Prepare Cloudflare

1. In the Cloudflare account for `vigesco.gg`, open R2 and select `vigesco-maven`. For a new environment, create a [Standard bucket](https://developers.cloudflare.com/r2/pricing/).
2. In the bucket settings, connect [the custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/) `maven.vigesco.gg`. Wait for the domain to become active.
3. Disable the public `r2.dev` URL. Keep the custom domain open for anonymous reads. Keep lifecycle expiration off for releases.
4. Create an [R2 API token](https://developers.cloudflare.com/r2/api/tokens/) with Object Read & Write on this bucket alone. Store both keys in a secret manager.
5. Set the variables below. The SDK derives `https://<CF_ACCOUNT_ID>.r2.cloudflarestorage.com` for signed requests. For another S3 provider, set the optional local variable `MAVEN_S3_ENDPOINT` to its trusted HTTPS endpoint.

| Environment variable | Value |
| --- | --- |
| `CF_ACCOUNT_ID` | Cloudflare account ID |
| `MAVEN_BUCKET` | `vigesco-maven` |
| `MAVEN_PUBLIC_URL` | `https://maven.vigesco.gg` |
| `R2_ACCESS_KEY_ID` | Bucket access key ID, secret |
| `R2_SECRET_ACCESS_KEY` | Bucket secret key, secret |

## Prevent stale downloads

On 14 December 2026, two reads of a missing JAR returned a Cloudflare cache miss followed by a hit. Both responses allowed browsers to cache the 404 for 14,400 seconds. Metadata and its SHA-1 returned dynamic 404s.

1. Before the first release, add a [Cache Rule](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/) matching `http.host eq "maven.vigesco.gg"`. Select **Bypass cache**. Check that later rules do not override it.
2. Set the browser TTL to respect origin headers. Purge any stale URLs. A Cloudflare purge cannot clear a consumer's local cache.
3. Run `node tests/cache.ts`. Both requests for each missing file must return 404 without a cache hit or a positive maximum age.
4. To enable edge caching later, restrict eligibility to versioned files. Bypass metadata, its checksums, and any snapshots. Respect the origin's immutable one-year header for successful release files. Disable storage of error responses with status code TTL settings where available. Repeat the cache test before rollout.

The [Free plan minimum edge TTL](https://developers.cloudflare.com/cache/how-to/edge-browser-cache-ttl/) for a fixed override is two hours. Use bypass for metadata. A short fixed override can leave newly published versions undiscoverable.

## Test R2

Use a dedicated non-production bucket and its own public domain for routine checks. Export the five variables above for that environment. Check the bucket name before you run the command.

```sh
TEST_BUCKET_CONFIRM=your-test-bucket pnpm gradle-test --r2
```

This command creates temporary objects under a random `checks/` prefix. It checks conditional writes, public downloads, an identical retry, both plugin markers, and dependency resolution with a fresh Gradle cache. It deletes the test keys and lists the prefix to verify cleanup. After forced termination, inspect the logged prefix before removing any leftover test objects.

## Connect GitHub

1. Protect `main` in this repository. Require review of publisher code, dependencies, workflow files, and [coordinate ownership](../config/publishers.json).
2. Create a GitHub environment named `maven-releases`. Restrict deployment to `main` and require a reviewer. Keep credentials in this environment so pull request jobs cannot read them.
3. Add the Cloudflare variables and secrets from the table. Create a [GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/making-authenticated-api-requests-with-a-github-app-in-a-github-actions-workflow) with read access to Actions and Contents. Install it only on `Vigesco/gradle-conventions`.
4. Add the app client ID as the environment variable `SOURCE_APP_CLIENT_ID`. Add the PEM private key as the environment secret `SOURCE_APP_PRIVATE_KEY`.
5. In the source repository, protect `v*` tags against unauthorised creation, updates, and deletion. Reserve those names by restricting matching branches. Review the tagged workflow and commit before approval.
6. Check that the source workflow follows the [release build contract](publication.md).
7. For a new source, add its numeric repository ID, workflow path, and exact coordinates to the allowlist. Extend the central workflow's trusted repository selection and GitHub App installation together.

## Run an authenticated plan without a tag

1. In `Vigesco/gradle-conventions`, run **Stage Maven publications** on `main`. Wait for success and copy the run ID.
2. In `Vigesco/maven`, run **Publish Maven releases** on `main` with that ID and `plan`.
3. Review the job and approve the deployment to `maven-releases`. Check the summary for the verified source commit, all three coordinates, and the `planned` event.

Manual staging runs cannot supply `publish`. If the source branch advances, start a new staging run.

## Publish a release

1. Open the successful source release run. Copy the numeric ID after `/actions/runs/` in its URL.
2. Open **Actions** in `Vigesco/maven`. Select **Publish Maven releases** and run `plan` on `main` with that ID.
3. Check the repository, commit, tag, digest, coordinates, and proposed keys in the summary. Confirm the source tag and workflow match the reviewed release.
4. Run `publish` with the same ID. Check the final `published` event. Save the run URL with the source release.

[GitHub Actions concurrency](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) with `queue: max` permits 100 waiting runs. Check for cancellations when the queue fills. Dispatch cancelled requests again with the original source IDs. Actionlint 1.7.12 does not recognise this GitHub setting.

## Recover a failed publication

- For a network failure, interrupted run, or stale ETag, repeat the central workflow with the original source run ID. Keep the source artifact available until verification finishes.
- For a public verification failure, compare the public URL with the signed object. Check `Age`, `Cache-Control`, and `CF-Cache-Status`. Purge stale URLs before retrying.
- For an immutable conflict, stop. Compare the original manifest and release hashes with the incoming build. Publish changed bytes under a new version. Never delete the existing release to retry.
- If the source artifact expires, recover the original bytes and provenance before attempting a manual repair. A new build can differ. The workflow rejects reruns of the source job to avoid mixing attempts.
- To rotate credentials, create a replacement key, update the environment, verify a plan, then revoke the old key. For suspected compromise, revoke first, suspend publication, and inspect object hashes and workflow history. Remove the App installation to revoke source access.
