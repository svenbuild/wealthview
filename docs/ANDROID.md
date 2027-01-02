# Android app

The app shows the WealthView on your own server. It adds what a browser cannot do: a home screen widget with your net worth, notifications from the Plan page, and photos and downloads. It keeps no copy of your data except the last numbers shown in the widget.

It needs Android 8 or newer with an up-to-date *Android System WebView* (it updates itself through the Play Store). The app does not use a Google account or any Google service.

## Install

1. On your phone, open the latest WealthView release on GitHub and download `wealthview-….apk`.
2. Open the file. Android asks once whether your browser may install apps. Allow it.
3. Start WealthView, enter the address you use in the browser, and tap *Connect*. Or tap *Scan the QR code in Settings* and take a photo of the code that WealthView shows in the browser under *Settings*.

## Which addresses work

| Address | |
| --- | --- |
| `https://wealth.example.org` | Works everywhere. |
| `https://wealth.example.org:8443` | Works too. |
| `http://192.168.1.10:8080`, `http://nas.local:8080` | Only on your home network or your own VPN, after a warning: everyone on the same network can read what you send. |
| `http://` on the internet | Refused. |

With `http`, do not use the app on someone else's network: another device there may have the same address and would receive the app's login.

**Your own certificate authority** (for example Caddy's local one): install its root certificate on your phone. Search for *CA certificate* in the phone's settings.

**A login in front of WealthView** (Authelia, Authentik, Cloudflare Access and others): the app cannot get past it. Exclude WealthView's address from that login and turn on two-factor login in WealthView.

## Lock it with your fingerprint

*Settings*, *Security*, *Fingerprint lock*: choose whether the app asks every time or only after it has been closed for a while. It accepts your fingerprint, your face or the phone's PIN. If the phone no longer has a screen lock, log in with your password instead. The home screen widget keeps showing your net worth; the eye icon hides it there too.

## If it does not connect

The app tells you what is wrong: the name was not found, nothing answers, the certificate is not trusted, was issued for another name or has expired, or something other than WealthView answers at that address. If the server becomes unreachable later, the *No connection* page tells you the same and opens WealthView automatically once the server is back.

## Switch to another server

*Settings*, *Server*, *Change*. If the server is gone, touch and hold the app icon on the home screen and tap *Change server*. The phone forgets the previous server's login, widget numbers and notifications.

## Updates

Your server checks for a new version once a day and downloads the matching app. The app then shows *An app update is available*: tap *Update* and confirm. Your login, address and widget are kept. The app only installs a file that has its own ID, is signed with the same key and matches the published checksum.

- *Update required*: the app is too old for the server. Tap *Update*, or get the new app from where you got this one.
- *This server is too old for this app*: update WealthView on the server first.
- *App not installed*: the installed app was signed with a different key, for example because you built it yourself. Uninstall it, then install the new one. Nothing on the server is lost.

## Build it yourself

You need Node 24, JDK 21 and the Android SDK (platform 36, build tools), with `JAVA_HOME` and `ANDROID_HOME` set.

```sh
npm ci --ignore-scripts
npm run android:build
```

You will find the app in `web/android/app/build/outputs/apk/debug/app-debug.apk`. Two variables change the build:

| Variable | |
| --- | --- |
| `WV_APP_ID` | The ID Android uses for the app, default `io.github.svenbuild.wealthview`. Use your own (`org.example.wealthview`) so that your app and the published one can be installed side by side and your server only offers your app its own updates. Once the app is in use, never change the ID or the signing key. |
| `WV_SERVER_URL` | Builds an app for this one server: it never asks for an address, cannot be pointed elsewhere, and only accepts https with a publicly trusted certificate. |

To build a signed app for your own server, see [RELEASE.md](RELEASE.md). It stays the way you put it there: the server does not replace an app that has a different ID with the published one.
