# Vigesco Maven

This repository publishes immutable Gradle releases to Cloudflare R2. Consumers read Maven files over HTTPS without credentials.

The only configured publisher is `Vigesco/gradle-conventions`. Its implementation and both plugin markers form one release request. Snapshot publication, retention, and the website catalogue are deferred.

## Check a build locally

Use Node.js 24 or later, pnpm 12.4.1, JDK 21, Gradle 9.2.1, and Python 3. Put `java` and `gradle` on your path.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm gradle-test
```

The first test run downloads a SHA-256-pinned Apache Maven library from Maven Central. The Gradle test builds two fixture plugins, publishes them through the TypeScript publisher, and starts a temporary HTTP repository on localhost. An independent build applies both plugins and resolves a dynamic dependency. Neither test command needs cloud credentials.

To check a clean release directory, supply the tag that matches its version.

```sh
pnpm maven validate --input ../gradle-conventions/build/staging \
	--repository vigesco/gradle-conventions --tag v1.0.0
```

With R2 credentials, replace `validate` with `plan` to compare the files with the bucket. Both commands leave R2 unchanged. Only a verified GitHub run can supply input to `publish`.

- [Prepare and operate the publisher](docs/operations.md)
- [Publication contract and failure handling](docs/publication.md)

## Consume a published release

Add the repository to your Gradle build.

```kotlin
repositories {
	maven("https://maven.vigesco.gg/releases") {
		content { includeGroupByRegex("gg\\.vigesco(\\..*)?") }
	}
}
```

To resolve a plugin, put this block first in `settings.gradle.kts`.

```kotlin
pluginManagement {
	repositories {
		maven("https://maven.vigesco.gg/releases") {
			content { includeGroupByRegex("gg[.]vigesco([.].*)?") }
		}
		gradlePluginPortal()
		mavenCentral()
	}
}
```

Apply the plugin in `build.gradle.kts` with a published version. The version below is illustrative.

```kotlin
plugins {
	id("gg.vigesco.java") version "1.0.0"
}
```
