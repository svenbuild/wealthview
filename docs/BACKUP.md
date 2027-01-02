# Backup and restore

You need two things, and they only work together: a **backup** (all transactions and settings) and the **master key** (unlocks the API keys, the two-factor login and the tax documents stored in it).

## The master key

WealthView creates it on the first start. Copy it once to a safe place that is not on this machine, for example your password manager:

```sh
docker exec wealthview cat /data/master.key
```

Copy the whole line it shows. If you ever need it, paste that line into a text file named `master.key`.

It never changes, and it is not included in any backup. Anyone who has the key **and** a backup can read everything, so keep them apart.

## Backups

- WealthView makes one every night and keeps the newest 14. It also makes one before each update and keeps the newest 3 of those. Settings, Backup shows the last one and any error.
- To make one right now, even while WealthView is running: `docker exec wealthview wv backup`. It shows the file name, `manual-<day and time>.db`. These are never deleted automatically.
- Backups are on the same disk as the data. **Copy them to another machine regularly:**

  ```sh
  docker cp wealthview:/data/backups ./wealthview-backups
  ```

  If you need `sudo` for Docker, the copy belongs to root. `sudo chown -R $USER wealthview-backups` makes it yours.

- To check that a backup works, run this. It opens a copy the way a restore would and tells you whether your master key fits:

  ```sh
  docker exec wealthview wv check-backup wealthview-2026-12-30.db
  ```

Do not copy `wealthview.db` itself while WealthView is running. The copy may be corrupt.

## Restore

Run these commands in the folder with `compose.yml`. Nightly backups are named `wealthview-<day>.db`, and the ones you made yourself `manual-<day and time>.db`. Pick the newest one that contains what you want back. Without a file name, the command lists them all. After a restore, it says how many transactions the restored backup has. Your previous data stays next to the new database as `wealthview.db.before-restore-...`.

```sh
docker compose stop
docker compose run --rm wealthview wv restore wealthview-2026-12-30.db
docker compose up -d
```

A restore also brings back the password, two-factor login and passkeys from that day.

## On another machine

Save `compose.yml` there and put the backup and the key next to it. Do this before the first `docker compose up`:

```sh
docker compose run --rm -T wealthview sh -c 'umask 077; cat > /data/master.key' < master.key
docker compose run --rm -T wealthview wv restore - < the-backup.db
docker compose up -d
```

Then delete `master.key` and the backup from this folder: anyone who has both can read everything.

(Avoid `docker cp` into the container: the file would belong to root, and WealthView could not read it. On Windows, run these lines in `cmd`, because PowerShell does not support `<`.)

WealthView refuses a backup from a newer version. Update first.

## The master key is lost

As long as anything is encrypted with the key, WealthView does not start without it and says so in the log. Put your copy back (first command above). If you don't have one:

```sh
docker compose run --rm wealthview wv new-master-key
docker compose up -d
```

All transactions and numbers are kept. The command lists what can no longer be decrypted: enter the API keys again in Sources, set up two-factor login again, and add your tax documents again.
