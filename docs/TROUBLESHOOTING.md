# Troubleshooting

Check the log first: `docker logs --tail 50 wealthview`. A line starting with "WealthView cannot start: ..." gives the reason and what to do.

| What you see | What to do |
| --- | --- |
| The page does not open | Run `docker ps`: is `wealthview` listed and "healthy"? If it is missing, run `docker compose up -d` in the folder with `compose.yml`. If it keeps restarting, check the log. From another device, use the server's address, not `localhost` |
| `port is already allocated`, `address already in use` | Another program uses port 8080. In `compose.yml`, write `"9000:8080"`, run `docker compose up -d` again and open port 9000 |
| `The data folder /data cannot be written` | The folder belongs to another user. Run the `chown` line from the log, or use the volume from `compose.yml` |
| Setup code wrong or lost | `docker exec wealthview wv setup-code`. It stays the same until a password is set |
| "Too many attempts" | Wait 15 minutes, or run `docker restart wealthview` |
| `permission denied` from Docker | Put `sudo` in front of every `docker` command |
| Forgotten password | `docker exec -it wealthview wv set-password` |
| Lost the phone with your codes | Use a recovery code. If you have none left: `docker exec wealthview wv disable-2fa` |
| Codes from your authenticator app are always wrong | The clock on the server or the phone is off. Compare `docker exec wealthview date` with a correct clock (UTC) |
| "This connection isn't encrypted" and no login | You opened an internet address over `http://`. Use https ([HTTPS.md](HTTPS.md)) or your home address |
| The login page comes back after you log in | Your browser blocks cookies for this address, or a proxy removes them. Allow cookies, and make sure the proxy leaves `Cookie` and `Set-Cookie` alone |
| 413 or "too large" when adding a file | Your proxy limits uploads. Allow 150 MB ([HTTPS.md](HTTPS.md)) |
| A proxy on a path (`example.com/wealth`) shows an empty page | Give WealthView its own hostname, `wealth.example.com` |
| `The master key ... is missing` | [BACKUP.md](BACKUP.md#the-master-key-is-lost) |
| `The database is damaged` | Restore a backup ([BACKUP.md](BACKUP.md#restore)) |
| `migrated by a newer version` | You started an older version than before. Update, or go back properly ([UPDATE.md](UPDATE.md#going-back)) |
| `Another WealthView is already running` | Two containers use the same data. Run `docker ps` and stop one of them |
| "The server's disk is full" | Free up space, for example by deleting old `manual-...` files in `backups`. Nothing was saved halfway |
| Prices are missing or old | WealthView needs internet access (https). Everything else works without it, and prices catch up later |
| The container is killed or restarts under load | It does not have enough memory. Give it at least 512 MB |

Still stuck? Open an issue with your version (Settings, About), how you installed it, and the relevant log lines. **Read through them first** and remove addresses and names.
