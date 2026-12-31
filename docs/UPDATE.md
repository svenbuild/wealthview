# Update

Settings, About shows your version, and WealthView tells you there when a newer one is out. In the folder of `compose.yml`:

```sh
docker compose pull && docker compose up -d
```

It is back within a minute. A running sync goes on where it was. Before it touches the data, the new version writes a backup by itself (`before-update-...`). You can skip versions.

## On a NAS or in Portainer

| | |
| --- | --- |
| Portainer | Stacks, your stack, Editor, Update the stack, with the switch that pulls the image again if it is shown. If the version stays the same: Images, pull `ghcr.io/svenbuild/wealthview:latest`, then update the stack once more |
| Synology | Container Manager, Image: update `wealthview`. Then Project: stop it, and Build |
| UGREEN | Docker, Project, your project, Compose configuration, Redeploy, with "Pull the latest image" |
| Unraid | Docker, Compose, your stack, Update Stack |
| CasaOS | the menu of the app, Check then update |

The names change now and then with the version of the interface. The volume with your data always stays.

## Going back

Data from before the update is needed too, because an older version refuses a newer database. In `compose.yml` replace `latest` by the version you had, for example `ghcr.io/svenbuild/wealthview:1.0.52`, then:

```sh
docker compose stop
docker compose pull
docker compose run --rm wealthview wv restore          # lists the backups
docker compose run --rm wealthview wv restore before-update-1.0.52-to-1.0.53-m0119.db
docker compose up -d
```

What came in since the update is gone; the next sync reads it again from most sources. Bookings you entered by hand since then are not in it.

## An update that broke off

Run it again. Every step of the database is done completely or not at all, and the backup from before it is kept.

## Why there is no "Update now" button

To replace its own container WealthView would need the right to control Docker, and that is the same as root on your machine. An app that is open to your network and holds the keys of your accounts should not have it. So it only tells you, and you decide. Who wants it to happen by itself can let a tool like Watchtower do it, with that risk.
