# Install

You need Docker with the Compose plugin, 512 MB of free memory (1 GB is better) and an amd64 or arm64 machine: a PC, a NAS, or a Raspberry Pi with a 64-bit system.

## Three steps

1. Save [`compose.yml`](../compose.yml) in its own folder.
2. In that folder, run `docker compose up -d`.
3. Open `http://localhost:8080`, or `http://<server's address>:8080` from another device at home. The page asks for a setup code, so that nobody else can set the password before you:

   ```sh
   docker exec wealthview wv setup-code
   ```

To find the address of a Linux machine, run `hostname -I` and use the first one it shows, such as `192.168.1.20`. If Docker says "permission denied", put `sudo` in front of its commands.

Then [copy the master key](BACKUP.md#the-master-key) to a safe place. That's all. You don't have to configure anything else.

Nobody can log in over plain http from the internet: both the page and the server refuse it. For access from outside, or if you don't trust everyone on your network, see [HTTPS.md](HTTPS.md).

## On a NAS or in Portainer

Paste the contents of `compose.yml` unchanged, then open `http://<NAS address>:8080`.

| | Where |
| --- | --- |
| Portainer | Stacks, Add stack, Web editor |
| Synology | Container Manager, Project, Create, "Create docker-compose.yml" |
| UGREEN | Docker, Project, Create |
| Unraid | plugin "Docker Compose Manager", Add New Stack |
| CasaOS | App Store, Custom Install, Import, Docker Compose |

The setup code is also in the container's log ("enter the setup code ..."). In the container's own console (terminal), the command is just `wv setup-code`.

## Podman

Rootless Podman works with the same file: run `podman compose up -d` or `podman-compose up -d`, then `podman exec wealthview wv setup-code`. Rootless containers only come back after a reboot if you run `loginctl enable-linger $USER` and `systemctl --user enable podman-restart`. To use a folder instead of the volume, write `userns_mode: keep-id` in place of the `user:` line below. The folder then stays yours, without `chown`.

## Change something

Edit `compose.yml`, then run `docker compose up -d` again.

- **Another port:** change the left number, `"9000:8080"`. **Only this computer:** `"127.0.0.1:8080:8080"`.
- **A folder you can see instead of the volume:** create it first and make user 1000 its owner, or enter your own user (`id -u`, `id -g`):

  ```yaml
      user: "1000:1000"
      volumes:
        - ./data:/data
  ```

  ```sh
  mkdir -p data && sudo chown -R 1000:1000 data && chmod 700 data
  ```

  Use one of the machine's own disks. The database does not survive on a network share (SMB, NFS). On Windows and macOS, the volume is faster and safer than a folder.
- **A mail server or an AI on your own network:** `WV_ALLOW_PRIVATE_SERVERS: "1"`. All other settings: [SETTINGS.md](SETTINGS.md).

A firewall like ufw does not block ports that Docker opens. On a server on the internet, write `"127.0.0.1:8080:8080"` and put a reverse proxy in front.

## Commands

`docker exec wealthview wv` lists them all.

| Command | |
| --- | --- |
| `docker exec wealthview wv setup-code` | shows the code for the first start |
| `docker exec -it wealthview wv set-password` | sets a new password, even if you forgot the old one. Logs out every device and removes all passkeys |
| `docker exec wealthview wv disable-2fa` | turns off two-factor login if you lost your phone and have no recovery codes left |
| `docker exec wealthview wv backup` | makes a backup now |

## Just look around

`docker run --rm -p 8080:8080 -e WV_DEMO=1 ghcr.io/svenbuild/wealthview` shows made-up data, password `demo`. Nothing is saved.

## Build it yourself

```sh
git clone https://github.com/svenbuild/wealthview.git && cd wealthview
docker build -f docker/Dockerfile -t ghcr.io/svenbuild/wealthview .
docker compose up -d
```

## Remove it

`docker compose down` stops it and keeps the data. `docker compose down -v` also deletes the volume **with all data, backups and the master key**.
