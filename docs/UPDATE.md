# Update

Settings, About shows your version and tells you when a newer one is available. In the folder with `compose.yml`, run:

```sh
docker compose pull && docker compose up -d
```

WealthView is back within a minute. A running sync continues where it left off. Before the new version changes your data, it makes a backup (`before-update-...`). You can skip versions.

## On a NAS or in Portainer

| | |
| --- | --- |
| Portainer | Stacks, your stack, Editor, Update the stack. If you see a switch to pull the image again, turn it on. If the version stays the same: Images, pull `ghcr.io/svenbuild/wealthview:latest`, then update the stack again |
| Synology | Container Manager, Image: update `wealthview`. Then Project: stop it, and Build |
| UGREEN | Docker, Project, your project, Compose configuration, Redeploy, with "Pull the latest image" |
| Unraid | Docker, Compose, your stack, Update Stack |
| CasaOS | the app's menu, Check then update |

These names may differ slightly between versions. The volume with your data is always kept.

## Going back

You also need your data from before the update, because an older version refuses a newer database. In `compose.yml`, replace `latest` with the version you had, for example `ghcr.io/svenbuild/wealthview:1.0.52`, then run:

```sh
docker compose stop
docker compose pull
docker compose run --rm wealthview wv restore          # lists the backups
docker compose run --rm wealthview wv restore before-update-1.0.52-to-1.0.53-m0119.db
docker compose up -d
```

Anything added since the update is gone. The next sync gets it back from most sources, but not the transactions you entered by hand since then.

## If an update was interrupted

Run it again. Each database step is either completed or not applied at all, and the backup from before the update is kept.

## Why there is no "Update now" button

To replace its own container, WealthView would need control over Docker, which is the same as root access to your machine. An app that is reachable on your network and holds the keys to your accounts should not have that. So it only tells you, and you decide. If you want automatic updates, a tool like Watchtower can do it, with that risk.
