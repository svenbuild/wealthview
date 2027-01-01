# HTTPS and reverse proxy

At home, `http://<address>:8080` works, with a note on the login page. Without https, others on the same network can read everything you send, including the password. Your browser also sends the login cookie to other services on the same machine, because browsers do not keep ports apart. From outside, WealthView only lets you in over https.

## Just for you: Tailscale (the easiest way)

No domain, no open port, no certificate: install [Tailscale](https://tailscale.com/download) on the server and on your phone or laptop, sign in to both with the same account, then open `http://<server's name>:8080` from anywhere. Tailscale encrypts the connection, so http is fine. If you also want an https address, run `tailscale serve --bg 8080`.

## With your own domain

You need a domain name, for example `wealth.example.com`, that points to the address of your internet connection, and a program in front of WealthView that handles https (a reverse proxy). Your router has to send ports 80 and 443 to the server ("port forwarding"). WealthView needs its own hostname: a path like `example.com/wealth` does not work.

For every option below:

- Change the port in `compose.yml` to `"127.0.0.1:8080:8080"`, so nobody can bypass the proxy. Otherwise the limit of 5 wrong passwords would not hold.
- Set `WV_TRUST_PROXY` to the proxy's address as WealthView sees it. Without it, all visitors look like one, and a stranger's wrong passwords lock you out too. If it is missing, WealthView writes the right address to its log. `uniquelocal` means any private address, and is fine as long as only the proxy can reach WealthView.
- The proxy must **overwrite** `X-Forwarded-For` with the visitor's address and allow uploads of up to 150 MB.

### Caddy alongside WealthView (the quickest way)

Caddy gets and renews the certificate automatically. Ports 80 and 443 must be reachable. Save this as `compose.override.yml` next to `compose.yml`, with your own domain in it, then run `docker compose up -d`. Docker uses both files, and `compose.yml` stays unchanged:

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
  # Without this, all IPv6 visitors look like one and share one login limit.
  default:
    enable_ipv6: true
```

### Caddy you already run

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

In Nginx Proxy Manager: add a Proxy Host with scheme `http` and port `8080`, choose a certificate with "Force SSL" on the SSL tab, and enter `client_max_body_size 150m;` under Advanced.

A proxy on the same machine but outside Docker reaches WealthView through the gateway of its Docker network, for example `172.18.0.1`. The log shows the address.

### Traefik

WealthView and Traefik must share a Docker network. Add this to the `wealthview` service:

```yaml
    labels:
      traefik.enable: "true"
      traefik.http.routers.wealthview.rule: Host(`wealth.example.com`)
      traefik.http.routers.wealthview.entrypoints: websecure
      traefik.http.routers.wealthview.tls: "true"
      traefik.http.services.wealthview.loadbalancer.server.port: "8080"
```

Use the names of your own entry point and certificate resolver.

### Cloudflare Tunnel

This needs no open port. Go to Networking, Tunnels, Create a tunnel, then on the Routes tab: Add route, Published application, service URL `http://wealthview:8080`. Run the connector it shows as a container in the same compose file and set `WV_TRUST_PROXY: uniquelocal`. Cloudflare decrypts the traffic on its servers, so it could read everything. Its free plan allows uploads of up to 100 MB. (Based on [Cloudflare's documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) as of 2026-12-31, not tested.)

## Check that it works

Log in from outside, then `docker logs wealthview 2>&1 | grep remoteAddress | tail -1`: it should show your own address, not the proxy's.
