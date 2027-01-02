# Changelog

What is new for WealthView users. If a version has a "Security" section, update soon.

## Unreleased

## 1.3.11 (2027-01-02)

- Liquid Glass on a phone: the line along the top of the three signs no longer has two small gaps.

## 1.3.10 (2027-01-02)

- Money: the chart and "Left over" now count everything that reaches or leaves your bank accounts, also what you invest and what you get back from investments. Only transfers between your own bank accounts stay out. "Where it went" lists "Invested" like the other categories, and a tap shows its transactions.

## 1.3.9 (2027-01-02)

- Android app: the fingerprint question now opens by itself every time the app is locked. On some phones you had to tap "Unlock" first. Needs the new app.

## 1.3.8 (2027-01-02)

New under Settings, Security. Everything is off until you turn it on.

- Android app: a fingerprint lock. It asks for your fingerprint, your face or the phone's PIN every time you open the app, or only after it has been closed for a while. Needs the new app.
- Browser: log out automatically when WealthView has been closed or out of focus for a time you choose, from 30 seconds to a day.
- Browser: passkeys. Log in with your fingerprint, face or PIN instead of your password and code. Needs https.
- Setting a new password with `wv set-password` also removes all passkeys.

## 1.3.7 (2027-01-01)

- New under Settings, Appearance: pick how WealthView looks on this device. Color: Light, Dark, Pure black, or the same as your system. Style: Classic, Material You or Liquid Glass. And one of seven accent colors. If you pick nothing, the colors stay as they are.
- Liquid Glass bends what lies behind it like real glass, in Chrome, Firefox, Safari and the Android app. Sliders set how strongly. On a phone you can pull the drop in the bar to another page.
- On a phone, the bar at the bottom shows only the icons, all equally far apart.
- Long names no longer run out of their button when you add your first account.

## 1.3.6 (2027-01-01)

- Numbers and charts move to their new values a little faster.

## 1.3.5 (2027-01-01)

- Much faster, above all on a small server: opening the app, coming back to it, saving a savings goal and everything else you tap. The server no longer works out again what has not changed.
- Once the app is open, it quietly gets the numbers of the other views, periods and pages, so a tap shows them right away. It doesn't do this when your phone is set to save data.
- "Reload everything" shows new numbers as soon as each source is done, instead of waiting for the slowest one.

## 1.3.4 (2027-01-01)

- Plan: amounts of savings goals and taxes can be set with a slider. You can still type an exact amount.

## 1.3.3 (2027-01-01)

- Clearer English throughout the app, its messages and the guides.

## 1.3.2 (2027-01-01)

- Money, "Where it went": tapping a category now always shows its transactions, even if another view (Crypto, Invest) was selected before.

## 1.3.1 (2026-12-31)

- Finanzen Invest: after a share split, a fund was counted too many times between two files if the broker had already used the new share count in the older one.

## 1.3.0 (2026-12-31)

- You can now turn off prices from Yahoo Finance (Settings, Price sources). The guide now states clearly that Yahoo's terms do not allow automated queries without its permission.

## 1.2.0 (2026-12-31)

- Custom logos: tap the logo on the page of a coin, fund or account, or on a source, and pick a picture. "Reset" brings the previous one back.

## 1.1.0 (2026-12-31)

- First public version: net worth, investments, money, plan and Swiss taxes in one place, on your own server.
- Setup in three steps with one file, no API key needed.
- Reads Kraken, Revolut X, Revolut, Raiffeisen, Finanzen Invest and hardware wallets, and accepts entries you add by hand.
- An Android app for any WealthView server, with a widget and quiet notifications.

