// Addresses the user may name (a mail server, an AI) lie in the internet: none of them opens a way into the network of the
// server, unless its operator allows that (WV_ALLOW_PRIVATE_SERVERS).
import type { LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
// Only what is routed in the internet (2000::/3) is reached over IPv6, without the ranges that hold an IPv4 address.
const isPublic6 = (ip: string) => {
  const first = Number.parseInt(ip.split(':')[0] || '0', 16);
  return first >= 0x2000 && first <= 0x3fff && first !== 0x2002 && !/^2001:0{0,4}:/i.test(ip) && !/^2001:db8:/i.test(ip);
};
export const isPublicAddress = (ip: string) => (isIP(ip) === 4 ? !PRIVATE.check(ip, 'ipv4') : isIP(ip) === 6 && isPublic6(ip));

/**
 * Connects to the addresses that were looked up and checked, so a name cannot point elsewhere a moment later. Tries one
 * after the other: many networks look up an IPv6 address but do not reach it.
 */
export const connectTo = (found: LookupAddress[]): { lookup: LookupFunction; autoSelectFamily: true; autoSelectFamilyAttemptTimeout: number } => ({
  lookup: (_name, { all }, done) => (all ? done(null, found) : done(null, found[0]!.address, found[0]!.family)),
  autoSelectFamily: true,
  autoSelectFamilyAttemptTimeout: 3000,
});
