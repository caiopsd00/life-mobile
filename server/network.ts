import { execFile } from 'node:child_process';
import { isIPv6 } from 'node:net';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** Whether an address is the IPv6 one the private network gives each device beside its IPv4. */
export const isPrivateIPv6 = (address: string) => isIPv6(address) && address.startsWith('fd7a:115c:a1e0:');

/** Every address of the device that has this one, as the private network itself says. */
export async function deviceAddresses(address: string) {
  const { stdout } = await run('tailscale', ['whois', '--json', address], { timeout: 5000 });
  return (JSON.parse(stdout) as { Node: { Addresses: string[] } }).Node.Addresses.map(range => range.split('/')[0]);
}
