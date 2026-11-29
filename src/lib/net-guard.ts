import { isIP } from "node:net";

/** The eight 16-bit groups of an IPv6 address (an embedded dotted IPv4 tail included), or null. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (isIP(s) !== 6) return null;
  // a dotted IPv4 tail ("::ffff:169.254.169.254") becomes two groups
  const dot = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (dot) {
    const [a, b, c, d] = dot.slice(1).map(Number);
    s = `${s.slice(0, dot.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.includes("::") ? s.split("::") : [s, null];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = tail === null ? [] : new Array(8 - h.length - t.length).fill("0");
  const groups = [...h, ...fill, ...t].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

function forbiddenV4(ip: string): boolean {
  const [a, b, c, d] = ip.split(".").map(Number);
  if (a === 0 || (a === 169 && b === 254) || a >= 224) return true; // unspecified, link-local, multicast/reserved
  // cloud metadata services that don't live in link-local space (Azure wire server, Alibaba)
  if (a === 168 && b === 63 && c === 129 && d === 16) return true;
  return a === 100 && b === 100 && c === 100 && d === 200;
}

/**
 * Addresses outgoing connections configured in the settings (SMTP, S3, sign-in providers) must
 * never reach: unspecified, link-local (cloud metadata endpoints such as 169.254.169.254) and
 * multicast — also when written as IPv6 that carries an IPv4 address (::ffff:a9fe:a9fe, NAT64,
 * 6to4), which is how a URL spells "[::ffff:169.254.169.254]".
 * Private LAN addresses stay allowed on purpose: a self-hosted mail server or MinIO lives there.
 */
export function forbiddenAddress(ip: string): boolean {
  if (isIP(ip) === 4) return forbiddenV4(ip);
  const g = v6Groups(ip);
  if (!g) return true; // not an address we can read: never connect
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // IPv4-mapped ::ffff:a.b.c.d, IPv4-compatible ::a.b.c.d, IPv4-translated ::ffff:0:a.b.c.d
  if (zeros(0, 5) && (g[5] === 0xffff || g[5] === 0) && !(g[5] === 0 && g[6] === 0)) return forbiddenV4(v4(g[6], g[7]));
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return forbiddenV4(v4(g[6], g[7]));
  // NAT64 (64:ff9b::/96 and the local-use 64:ff9b:1::/48) and 6to4 (2002:aabb:ccdd::)
  if (g[0] === 0x64 && g[1] === 0xff9b && (zeros(2, 6) || g[2] === 1)) return forbiddenV4(v4(g[6], g[7]));
  if (g[0] === 0x2002) return forbiddenV4(v4(g[1], g[2]));
  if (zeros(0, 8)) return true; // ::
  if (zeros(0, 7) && g[7] === 1) return false; // ::1, this host
  return (
    (g[0] & 0xffc0) === 0xfe80 || // link-local
    (g[0] & 0xff00) === 0xff00 || // multicast
    (g[0] === 0xfd00 && g[1] === 0x0ec2) // AWS metadata over IPv6 (fd00:ec2::254)
  );
}
