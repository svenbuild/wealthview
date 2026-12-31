# The Android app

The app is WealthView of your own server in a frame of its own. It adds what a browser cannot do: the net worth as a widget on the home screen, messages of the page Plan, and photos and downloads. It keeps no copy of your data except the last numbers of the widget.

It needs Android 8 or newer with an up-to-date *Android System WebView* (it updates itself through the Play Store). No Google account and no Google service is used.

## Install

1. On the phone, open the latest release of WealthView on GitHub and download `wealthview-….apk`.
2. Open the file. Android asks once whether your browser may install apps: allow it.
3. Start WealthView, type the address you open it with in the browser, and tap *Connect*. Or tap *Scan the code from Settings* and take a photo of the code that WealthView shows in the browser under *Settings*.

## Which address works

| Address | |
| --- | --- |
| `https://wealth.example.org` | Works everywhere. |
| `https://wealth.example.org:8443` | Works too. |
| `http://192.168.1.10:8080`, `http://nas.local:8080` | Only inside your home network or your own VPN, after a warning: everyone in the same network can read along. |
| `http://` on the internet | Refused. |

With `http`, do not use the app in a foreign network: another device can have the same address there and gets the login of the app.

**A certificate authority of your own** (for example the local one of Caddy): install its root certificate on the phone. Search for *CA certificate* in the settings of the phone.

**A login in front of WealthView** (Authelia, Authentik, Cloudflare Access and others): the app cannot pass it. Let WealthView's address through without it and turn on two-factor login in WealthView.

## When it does not connect

The app says what is wrong: the name is not found, nothing answers, the certificate is not trusted, made for another name or out of date, or something else than WealthView answers there. If the server is away later, the page *No connection* says the same and opens WealthView by itself once it is back.

## Another server

*Settings*, *Server*, *Change*. If the server is gone: hold the icon of the app on the home screen and tap *Change server*. The phone forgets the login, the widget's numbers and the messages of the server before.

## Updates

Your server looks for a new version once a day and fetches the app that fits it. The app then shows *An app update is available*: tap *Update* and confirm. Login, address and widget stay. The app installs only a file with its own id, signed by the same maker and with the published checksum.

- *Update required*: the app is too old for the server. Tap *Update*, or get the new app where you got this one.
- *This server is too old for this app*: update WealthView on the server first.
- *App not installed*: the installed app was signed by somebody else, for example because you built it yourself. Uninstall it, then install the new one. Nothing on the server is lost.

## Build it yourself

You need Node 24, a JDK 21 and the Android SDK (platform 36, build tools), with `JAVA_HOME` and `ANDROID_HOME` set.

```sh
npm ci --ignore-scripts
npm run android:build
```

The app is then in `web/android/app/build/outputs/apk/debug/app-debug.apk`. Two settings change what is built:

| Environment | |
| --- | --- |
| `WV_APP_ID` | The id Android knows the app by, default `io.github.svenbuild.wealthview`. Use one of your own (`org.example.wealthview`), then your app and the published one can be installed side by side, and your server offers yours only its own updates. Never change it, nor the key it is signed with, once the app is in use. |
| `WV_SERVER_URL` | Makes an app for this one server: it never asks, cannot be pointed elsewhere, and accepts only https with a publicly trusted certificate. |

A signed app for your own server: [RELEASE.md](RELEASE.md). It stays as you put it there: the server does not replace an app with another id by the published one.
