# Backup and restore

Two things belong together, and you need both: a **backup** (all bookings and settings) and the **master key** (opens the stored API keys, the two-factor login and the papers for the taxes inside it).

## The master key

WealthView makes it on the first start. Copy it once to a safe place that is not this machine, for example into your password manager:

```sh
docker exec wealthview cat /data/master.key
```

Copy the whole line it shows. To use it one day, paste that line into a text file named `master.key`.

It never changes, and no backup holds it. Who has the key **and** a backup can read everything, so keep them apart.

## Backups

- WealthView writes one every night and keeps the newest 14. Before an update it writes one more and keeps the newest 3. Settings, Backup shows the last one and any error.
- One right now, also while it runs: `docker exec wealthview wv backup`. It shows the name of the file, `manual-<day and time>.db`. These are never deleted by themselves.
- They lie on the same disk as the data. **Copy them to another machine regularly:**

  ```sh
  docker cp wealthview:/data/backups ./wealthview-backups
  ```

  If you need `sudo` for Docker, the copy belongs to root: `sudo chown -R $USER wealthview-backups` makes it yours.

- Does it work? This opens a copy of it like a restore would, and says whether your master key fits:

  ```sh
  docker exec wealthview wv check-backup wealthview-2026-12-30.db
  ```

Do not copy `wealthview.db` itself while WealthView runs: such a copy can be broken.

## Restore

In the folder of `compose.yml`. The nightly backups are named `wealthview-<day>.db`, the ones you made `manual-<day and time>.db`: take the newest one that has what you want back. Without a file name the command lists all, and afterwards it says how many bookings the restored one has. The data from before stays beside the new one as `wealthview.db.before-restore-...`.

```sh
docker compose stop
docker compose run --rm wealthview wv restore wealthview-2026-12-30.db
docker compose up -d
```

A restore also brings back the password and the two-factor login of that day.

## On another machine

Save `compose.yml` there and put the backup and the key beside it. Do this before the first `docker compose up`:

```sh
docker compose run --rm -T wealthview sh -c 'umask 077; cat > /data/master.key' < master.key
docker compose run --rm -T wealthview wv restore - < the-backup.db
docker compose up -d
```

Then delete `master.key` and the backup from this folder: whoever has both reads everything.

(`docker cp` into the container is not a good way: the file then belongs to root and WealthView cannot read it. In PowerShell run these lines in `cmd`, which knows `<`.)

A backup of a newer version is refused: update first.

## The master key is lost

WealthView does not start and says so in the log, as long as something is encrypted with it. Put your copy back (first command above). If there is none:

```sh
docker compose run --rm wealthview wv new-master-key
docker compose up -d
```

All bookings and numbers stay. The command lists what cannot be opened any more: enter the API keys again in Sources, set up two-factor login again, and add the papers for the taxes again.
