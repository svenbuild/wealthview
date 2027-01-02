# Security

WealthView holds your transactions and read access to your accounts. Every vulnerability is worth reporting, however small.

**Report it privately:** on GitHub, under *Security, Report a vulnerability* in this repository. Please do not open an issue. You will get an answer within a week. Describe what an attacker needs, what they gain, and how to reproduce it with made-up data.

Only the latest version gets fixes.

## What protects you

- One password, hashed with scrypt, optional two-factor login and passkeys, a limit on login attempts, and sessions in a cookie that scripts cannot read.
- If you want: a fingerprint lock in the Android app, and browsers that log out after a time you choose.
- The first password can only be set with a code from the server's log.
- Exchange API keys, the mailbox password and your tax documents are encrypted with a master key that is not in the database. If a provider reveals what a key may do, WealthView refuses keys that can trade or withdraw.
- Pages load nothing from other sites (strict Content Security Policy).
- The container runs without root on a read-only file system.

## What does not

- Anyone who has root on your server, or the backups **and** the master key, can read everything.
- Transactions, balances and the names you give your tax documents are not encrypted in the database. Encrypt the disk if someone could take it.
- Without https, anyone on the same network can read what you send. Use it whenever you access WealthView from outside your home: [docs/HTTPS.md](docs/HTTPS.md).
