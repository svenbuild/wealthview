# https and reverse proxy

At home `http://<address>:8080` works, with a note on the login page. Without https others in the same network can read along, also the password. The login cookie then also goes to other services on the same machine (another port), because browsers do not separate that. From outside WealthView only lets you in over https.

## Only for yourself: Tailscale (the easiest way)

No name, no open port, no certificate: install [Tailscale](https://tailscale.com/download) on the machine and on your phone or laptop, sign in on both with the same account, then open `http://<name of the machine>:8080` from anywhere. Tailscale encrypts the way, so http is fine. `tailscale serve --bg 8080` gives an https address on top.

## With a name of your own

You need a name of your own, for example `wealth.example.com`, that points to the address of your internet connection, and a program in front of WealthView that does the https (a reverse proxy). In your router ports 80 and 443 have to lead to the machine ("port forwarding"). WealthView wants the whole name: a path like `example.com/wealth` does not work.

In every case below:

- Change the port in `compose.yml` to `"127.0.0.1:8080:8080"`, so nobody goes around the proxy: there the limit of 5 wrong passwords would not hold.
- Set `WV_TRUST_PROXY` to the address the proxy has for WealthView. Without it all visitors look like one, and the wrong passwords of a stranger lock you out too. WealthView writes the right address into its log when it is missing. `uniquelocal` means every private address and is right while only the proxy can reach WealthView.
- The proxy has to **overwrite** `X-Forwarded-For` with the address of the visitor and to pass uploads up to 150 MB.

### Caddy in the same file (the shortest way)

Caddy gets and renews the certificate by itself; ports 80 and 443 have to be reachable. Save this as `compose.override.yml` beside `compose.yml`, with your name in it, then run `docker compose up -d`. Docker uses both files, and `compose.yml` stays as it came:

```yaml
services:
  wealthview:
    ports: !override
      - "127.0.0.1:8080:8080"
    environment:
      WV_TRUST_PROXY: uniquelocal
  caddy:
    image: caddy:2
    restart: unless-stopped
    command: caddy reverse-proxy --from wealth.example.com --to wealthview:8080
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy:/data
volumes:
  caddy:
networks:
  # Without it all visitors over IPv6 look like one and share one login limit.
  default:
    enable_ipv6: true
```

### Caddy that runs already

```
wealth.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

### nginx

```nginx
server {
    listen 443 ssl;
    server_name wealth.example.com;
    ssl_certificate     /etc/letsencrypt/live/wealth.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/wealth.example.com/privkey.pem;

    client_max_body_size 150m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
server {
    listen 80;
    server_name wealth.example.com;
    return 301 https://$host$request_uri;
}
```

In Nginx Proxy Manager: Proxy Host, scheme `http`, port `8080`, on the tab SSL a certificate with "Force SSL", and under Advanced `client_max_body_size 150m;`.

A proxy on the same machine outside Docker reaches WealthView through the gateway of its Docker network, for example `172.18.0.1`. The log names it.

### Traefik

WealthView and Traefik have to share a Docker network. On the service `wealthview`:

```yaml
    labels:
      traefik.enable: "true"
      traefik.http.routers.wealthview.rule: Host(`wealth.example.com`)
      traefik.http.routers.wealthview.entrypoints: websecure
      traefik.http.routers.wealthview.tls: "true"
      traefik.http.services.wealthview.loadbalancer.server.port: "8080"
```

with the names of your entry point and certificate resolver.

### Cloudflare Tunnel

No open port. Networking, Tunnels, Create a tunnel, then on the tab Routes: Add route, Published application, service URL `http://wealthview:8080`. Run the connector it shows as a container in the same compose file and set `WV_TRUST_PROXY: uniquelocal`. Cloudflare decrypts the traffic on its servers, so it could read everything, and its free plan takes uploads up to 100 MB. ([its documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/), read on 2026-12-31, not tried here)

## Check

Log in from outside, then `docker logs wealthview 2>&1 | grep remoteAddress | tail -1`: it has to show your own address, not that of the proxy.
