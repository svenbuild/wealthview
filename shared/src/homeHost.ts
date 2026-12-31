// Which addresses lie in the own network. Over plain http only they may be used to log in: in the internet everybody on
// the way could read the password and the numbers. Asked by the server (auth/plainHttp.ts) and by the login page.

/** Endings that are never an address of the internet, and those of common home routers and of Tailscale (encrypted by itself). */
const HOME_NAME = /(^|\.)(localhost|local|lan|home|internal|intranet|localdomain|home\.arpa|fritz\.box|ts\.net)$/;
/** Loopback, the private networks, link-local and the shared range that Tailscale uses. */
const HOME_IPV4 = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const HOME_IPV6 = /^(::1$|f[cd]|fe[89ab])/;

/** `hostname` as a URL gives it: without the port, an IPv6 address with or without its brackets. */
export function isHomeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host.includes(':')) return HOME_IPV6.test(host);
  if (/^\d+(\.\d+){3}$/.test(host)) return HOME_IPV4.test(host);
  return !host.includes('.') || HOME_NAME.test(host);
}
