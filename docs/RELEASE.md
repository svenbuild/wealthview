# Making a release

For anyone who publishes WealthView or their own modified version. The user's side is in [UPDATE.md](UPDATE.md).

Everything shares one version: the number in the root `package.json`, the tag `vX.Y.Z`, the image and the Android app.

## A new version

1. Under `## Unreleased` in `CHANGELOG.md`, write what is new for users, one line each. The app shows these lines. Put security fixes under `### Security`, and the app will say that the update is important.
2. On `main`, with everything pushed:

   ```sh
   npm run release -- patch        # or minor, major, 1.2.3
   ```

That's all. The command first checks that it has everything it needs, and changes nothing if something is missing (`--dry-run` stops at this point). Then it raises the version, runs all checks, builds and signs the Android app on this computer, and uploads the commit, the tag and a draft release that is not public. If a step fails before the upload, the folder is left as it was.

GitHub then builds the images for amd64 and arm64, starts them, makes a backup and restores it, updates from the first and the latest version with data in them, and publishes the release as its last step. If something fails, `latest` and the release page stay as they were. Fix the problem and release the next number.

`--beta` makes a version for people who turned on *Also test versions*. `latest` does not move. To release it to everyone, clear *Set as a pre-release* on its GitHub page.

To withdraw a bad version, release the previous version again under a higher number. Never delete or move a tag: phones and servers may already have it.

## Once per computer

- Linux or macOS, Node 24, JDK 21 (`JAVA_HOME`), the Android SDK with platform 36 and build tools (`ANDROID_HOME`), and `gh`, signed in.
- `~/.config/wealthview/release.json`:

  ```json
  { "keystore": "/home/me/wealthview.jks", "alias": "wealthview", "appId": "io.github.svenbuild.wealthview", "secrets": ["my-safe", "run", "--"] }
  ```

  `secrets` is the start of a command that sets `WV_KEYSTORE_PASSWORD` and `WV_KEY_PASSWORD` for the program that follows, so the password is not stored in any file. Leave it out if both are already set. `appId` is the Android app's ID.

## The Android signing key

Android only installs an update if it is signed with the same key as the installed app. Never change the key, and never put it in the repository or on GitHub. Keep a copy in a safe place: without it, every user has to uninstall the app and install it again.

The release stops if the app is not signed with the expected certificate. Its fingerprint is in `scripts/release-android.mjs`. For your own app, create a key, set its fingerprint, and use your own `appId` (`org.example.wealthview`):

```sh
keytool -genkeypair -keystore wealthview.jks -storetype PKCS12 -alias wealthview -keyalg RSA -keysize 4096 -validity 10950
export WV_RELEASE_CERT="AA:BB:..."     # keytool -list -v -keystore wealthview.jks, line SHA256
```

## An app for one server, without GitHub

A server also offers the app it finds in `releases/android/` in its data folder. These commands build the app, sign it and copy it there. The commit needs the version's tag, with the release notes as the tag message.

```sh
export WV_APP_ID=... WV_KEYSTORE_PATH=... WV_KEY_ALIAS=... WV_KEYSTORE_PASSWORD=... WV_KEY_PASSWORD=...
export WV_RELEASE_TARGET=user@server:/path/to/data/releases/android     # or a folder on this computer
npm run android:release                                                  # or: -- --build-only <empty folder>
```

With `WV_SERVER_URL=https://wealth.example.org`, the app only opens this server and does not ask for an address.

## When a page needs a newer app

The app loads its pages from the server, so most changes reach phones without a new app. Only when a page needs something the old app cannot do, raise `MIN_SHELL_VERSION_CODE` in `shared/src/version.ts` to the version that can (major × 10000 + minor × 100 + patch). Older apps then ask for the update before they continue.
