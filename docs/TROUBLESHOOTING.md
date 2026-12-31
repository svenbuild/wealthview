# Something does not work

The log says it first: `docker logs --tail 50 wealthview`. A line "WealthView cannot start: ..." names the reason and what to do.

| What you see | What to do |
| --- | --- |
| The page does not open | `docker ps`: is `wealthview` there and "healthy"? Not there: run `docker compose up -d` in the folder of `compose.yml`. If it restarts all the time, look at the log. From another device use the address of the machine, not `localhost` |
| `port is already allocated`, `address already in use` | Another program uses 8080. In `compose.yml` write `"9000:8080"`, run `docker compose up -d` again and open port 9000 |
| `The data folder /data cannot be written` | The folder belongs to another user. Run the `chown` line from the log, or use the volume of `compose.yml` |
| Setup code wrong or lost | `docker exec wealthview wv setup-code`. It stays the same until a password is set |
| "Too many attempts" | Wait 15 minutes, or `docker restart wealthview` |
| `permission denied` from Docker | Write `sudo` in front of every `docker` command |
| Password forgotten | `docker exec -it wealthview wv set-password` |
| Phone with the codes lost | Use a recovery code. None left: `docker exec wealthview wv disable-2fa` |
| Codes of the authenticator app are always wrong | The clock of the server or the phone is off: compare `docker exec wealthview date` with a clock (UTC) |
| "This address is not encrypted" and no login | You opened it over `http://` with an address of the internet. Use https ([HTTPS.md](HTTPS.md)) or the address at home |
| After the login comes the login again | Your browser refuses cookies for this address, or a proxy removes them. Allow cookies; in the proxy leave `Cookie` and `Set-Cookie` alone |
| 413 or "too large" when adding a file | Your proxy limits uploads: allow 150 MB ([HTTPS.md](HTTPS.md)) |
| A proxy on a path (`example.com/wealth`) shows an empty page | Give WealthView a name of its own, `wealth.example.com` |
| `The master key ... is missing` | [BACKUP.md](BACKUP.md#the-master-key-is-lost) |
| `The database is damaged` | Put a backup back ([BACKUP.md](BACKUP.md#restore)) |
| `migrated by a newer version` | You started an older version than before. Update, or go back properly ([UPDATE.md](UPDATE.md#going-back)) |
| `Another WealthView is already running` | Two containers use the same data. `docker ps`, stop one |
| "The disk of the server is full" | Make room, for example old `manual-...` files in `backups`. Nothing is half saved |
| Prices are missing or old | WealthView needs a way out to the internet (https). Without it everything else works, and the prices follow later |
| The container is killed or restarts under load | It has too little memory: give it at least 512 MB |

Still stuck? Open an issue with the version (Settings, About), how you installed it, and the lines of the log. **Look through them first** and take out addresses and names.
