# Release contract

## Source build

The central workflow accepts the numeric ID of a successful first-attempt push run of `.github/workflows/release.yml` in `Vigesco/gradle-conventions`. Release pushes must use protected lightweight tags named `v<version>`. For a plan only, a manual dispatch from the current `main` commit stages `0.0.0-dry-run.<run ID>` without a tag. GitHub's run API reports a short head name. Protect the tag namespace and prohibit matching branch names. The publisher checks the current tag's commit against the run SHA.

The source build uses the version after the leading `v`, runs tests, clears `build/staging`, and runs `./gradlew publishAllPublicationsToStagingRepository`. It uploads the contents of `build/staging` as one GitHub Actions artifact named `maven-staging`. The ZIP starts at `gg/`. There is no channel wrapper, manifest file, or R2 configuration in the source project.

The central CLI derives its version 1 manifest from GitHub and [the exact coordinate allowlist](../config/publishers.json). The repository ID and name must match both the run and its head repository. Each coordinate has one owner. The run must supply every listed coordinate at the same version.

| Group | Artifact |
| --- | --- |
| gg.vigesco | gradle-conventions |
| gg.vigesco.java | gg.vigesco.java.gradle.plugin |
| gg.vigesco.neoforge | gg.vigesco.neoforge.gradle.plugin |

The ZIP digest must match GitHub's SHA-256. The reader accepts up to 2,000 regular files and 256 MiB of uncompressed data. It reads files in memory and never runs build output. Only release POMs, JARs with optional classifiers, Gradle module files, staging metadata, and their checksum files are valid. Every implementation requires its primary JAR. A marker requires a POM that points to a listed implementation. Versions use ASCII letters, digits, dots, underscores, plus signs, and hyphens. Snapshot suffixes are reserved.

## Storage and discovery

The publisher verifies supplied checksums and generates MD5, SHA-1, SHA-256, and SHA-512 sidecars. It discards the isolated build's version list. Every version directory gets a `vigesco-release.json` file containing the sorted filenames and SHA-256 digests. A conditional create reserves the complete set before artifact writes. Without that reservation, two builds could contribute different classifiers to one version.

The publisher uses [R2 conditional PUTs](https://developers.cloudflare.com/r2/api/s3/api/) and checks stored bytes after a write. It accepts identical retries. Each object records its source in the S3 user metadata field `origin`. The workflow summary records the manifest and result. All contents of the public bucket must be safe to disclose.

Only after anonymous downloads match every artifact and sidecar does the publisher update [artifact metadata](https://maven.apache.org/repositories/metadata.html). It merges versions with Apache Maven 3.9.11's `ComparableVersion`. The greatest version supplies both `latest` and `release` in the releases channel. Maven-equivalent spellings remain distinct. A stale ETag forces another merge. Each metadata sidecar has its own conditional write and verification.

R2 has no multi-object transaction. Direct URLs can work before discovery. Metadata and its checksums can disagree briefly, and a failure can leave one marker undiscoverable. Repeating the same request repairs missing files and stale checksums. A competing writer can also cause public verification to fail after a valid update. Retry against the current metadata.

The publisher owns new coordinates from their first publication. Existing repositories need an inventory and release records before migration. Bucket write keys can bypass the CLI, so keep them exclusive to the protected publisher.
