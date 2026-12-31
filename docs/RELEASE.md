# Making a release

For whoever publishes WealthView, or a changed WealthView of their own. Users find their side in [UPDATE.md](UPDATE.md).

One version for everything: the number in the root `package.json`, the tag `vX.Y.Z`, the image and the Android app.

## A new version

1. Write what is new for users under `## Unreleased` in `CHANGELOG.md`, one line each. The app shows these lines. What closes a security hole goes under `### Security`, then the app says that the update is important.
2. On `main`, with everything pushed:

   ```sh
   npm run release -- patch        # or minor, major, 1.2.3
   ```

That is all. The command first looks whether everything it needs is there and changes nothing if not (`--dry-run` stops at this point). Then it raises the version, runs all checks, builds and signs the Android app on this computer, and uploads the commit, the tag and a draft of the release that nobody sees. If a step fails before the upload, the folder is as it was.

GitHub then builds the images for amd64 and arm64, starts them, makes a backup and restores it, updates from the first and the last version with data in them, and makes the release visible as its last step. If something fails, `latest` and the release page stay as they were: mend it and release the next number.

`--beta` makes a version for people who switched on *Also test versions*. `latest` does not move. To give it to everybody, untick *Set as a pre-release* on its page on GitHub.

Take back a bad version: release the version before it again under a higher number. Never delete a tag or move it, phones and servers may have it already.

## Once per computer

- Linux or macOS, Node 24, a JDK 21 (`JAVA_HOME`), the Android SDK with platform 36 and build tools (`ANDROID_HOME`), and `gh`, signed in.
- `~/.config/wealthview/release.json`:

  ```json
  { "keystore": "/home/me/wealthview.jks", "alias": "wealthview", "appId": "io.github.svenbuild.wealthview", "secrets": ["my-safe", "run", "--"] }
  ```

  `secrets` is the start of a command that sets `WV_KEYSTORE_PASSWORD` and `WV_KEY_PASSWORD` for the program behind it, so the password stands in no file. Leave it out if both are already set. `appId` is the id of the Android app.

## The key of the Android app

Android installs an update only when it is signed with the same key as the installed app. The key never changes, never goes into the repository or to GitHub, and has a copy in a safe place: without it every user has to uninstall the app and install it anew.

The release stops when the app is not signed with the expected certificate. Its fingerprint is in `scripts/release-android.mjs`. For an app of your own, make a key, name its fingerprint, and use an `appId` of your own (`org.example.wealthview`):

```sh
keytool -genkeypair -keystore wealthview.jks -storetype PKCS12 -alias wealthview -keyalg RSA -keysize 4096 -validity 10950
export WV_RELEASE_CERT="AA:BB:..."     # keytool -list -v -keystore wealthview.jks, line SHA256
```

## An app for one server, without GitHub

A server also offers the app that lies in `releases/android/` of its data folder. This builds it, signs it and copies it there; the commit needs the tag of the version, with the notes as its message.

```sh
export WV_APP_ID=... WV_KEYSTORE_PATH=... WV_KEY_ALIAS=... WV_KEYSTORE_PASSWORD=... WV_KEY_PASSWORD=...
export WV_RELEASE_TARGET=user@server:/path/to/data/releases/android     # or a folder on this computer
npm run android:release                                                  # or: -- --build-only <empty folder>
```

With `WV_SERVER_URL=https://wealth.example.org` the app opens only this server and does not ask for an address.

## When the page needs a newer app

The app loads its pages from the server, so most changes reach phones without a new app. Only when a page needs something the old app cannot do, raise `MIN_SHELL_VERSION_CODE` in `shared/src/version.ts` to the version that can (major × 10000 + minor × 100 + patch). Older apps then ask for the update before they go on.
