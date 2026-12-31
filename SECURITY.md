# Security

WealthView holds your bookings and read access to your accounts. A weakness is worth a report, however small.

**Report it privately:** on GitHub under *Security, Report a vulnerability* of this repository. Please do not open an issue. You get an answer within a week. Say what an attacker needs and gets, and how to see it with invented data.

Only the newest version gets fixes.

## What protects you

- One password, hashed with scrypt, optional two-factor login, a limit on tries, sessions in a cookie no script can read.
- The first password can only be set with a code from the log of the server.
- Keys of exchanges, the password of a mailbox and your tax papers are encrypted with a master key that is not in the database. Keys that could trade or withdraw are refused where the provider tells their rights.
- Pages load nothing from anywhere else (strict Content Security Policy).
- The container runs without root rights on a read-only file system.

## What does not

- Who has root on your server, or the backups **and** the master key, can read everything.
- Bookings, balances and the names you give your tax papers are not encrypted in the database. Encrypt the disk if somebody could take it.
- Without https anybody in the same network can read along. Use it as soon as you leave your own four walls: [docs/HTTPS.md](docs/HTTPS.md).
