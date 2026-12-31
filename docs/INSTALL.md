# Install

You need Docker with the compose plugin, 512 MB of free memory (1 GB is better) and an amd64 or arm64 machine: a PC, a NAS, a Raspberry Pi with a 64-bit system.

## Three steps

1. Save [`compose.yml`](../compose.yml) in a folder of its own.
2. In that folder: `docker compose up -d`
3. Open `http://localhost:8080`, or `http://<address of the machine>:8080` from another device at home. The page asks for a setup code, so nobody else can be first:

   ```sh
   docker exec wealthview wv setup-code
   ```

The address of a Linux machine: `hostname -I`, the first one it shows, like `192.168.1.20`. If Docker says "permission denied", write `sudo` in front of its commands.

Then [copy the master key](BACKUP.md#the-master-key) to a safe place. That is all; nothing else has to be set.

Nobody can log in over plain http from the internet: the page and the server refuse it. For access from outside, or if you do not trust everybody in your network, see [HTTPS.md](HTTPS.md).

## On a NAS or in Portainer

Paste the content of `compose.yml` as it is, then open `http://<address of the NAS>:8080`.

| | Where |
| --- | --- |
| Portainer | Stacks, Add stack, Web editor |
| Synology | Container Manager, Project, Create, "Create docker-compose.yml" |
| UGREEN | Docker, Project, Create |
| Unraid | plugin "Docker Compose Manager", Add New Stack |
| CasaOS | App Store, Custom Install, Import, Docker Compose |

The setup code is also in the log of the container ("enter the setup code ..."). In the console (terminal) of the container the command is only `wv setup-code`.

## Podman

Rootless Podman works with the same file: `podman compose up -d` or `podman-compose up -d`, then `podman exec wealthview wv setup-code`. After a restart of the machine rootless containers come back only with `loginctl enable-linger $USER` and `systemctl --user enable podman-restart`. For a folder instead of the volume write `userns_mode: keep-id` in place of the line `user:` below; the folder then stays yours, without `chown`.

## Change something

Edit `compose.yml`, then run `docker compose up -d` again.

- **Another port:** `"9000:8080"`, the left number. **Only this computer:** `"127.0.0.1:8080:8080"`.
- **A folder you can see instead of the volume:** make it first and give it to user 1000, or name your own user (`id -u`, `id -g`):

  ```yaml
      user: "1000:1000"
      volumes:
        - ./data:/data
  ```

  ```sh
  mkdir -p data && sudo chown -R 1000:1000 data && chmod 700 data
  ```

  Use a disk of the machine itself. The database does not survive on a network share (SMB, NFS), and on Windows and macOS the volume is faster and safer than a folder.
- **A mail server or an AI in your own network:** `WV_ALLOW_PRIVATE_SERVERS: "1"`. All other settings: [SETTINGS.md](SETTINGS.md).

A firewall like ufw does not cover ports that Docker opens. On a server in the internet write `"127.0.0.1:8080:8080"` and put a reverse proxy in front.

## Commands

`docker exec wealthview wv` lists them all.

| Command | |
| --- | --- |
| `docker exec wealthview wv setup-code` | the code for the first start |
| `docker exec -it wealthview wv set-password` | a new password, also when you forgot the old one |
| `docker exec wealthview wv disable-2fa` | phone lost and no recovery code left |
| `docker exec wealthview wv backup` | a backup now |

## Only look

`docker run --rm -p 8080:8080 -e WV_DEMO=1 ghcr.io/svenbuild/wealthview` shows invented data, password `demo`. Nothing is kept.

## Build it yourself

```sh
git clone https://github.com/svenbuild/wealthview.git && cd wealthview
docker build -f docker/Dockerfile -t ghcr.io/svenbuild/wealthview .
docker compose up -d
```

## Remove it

`docker compose down` stops it and keeps the data. `docker compose down -v` also deletes the volume **with all data, backups and the master key**.
