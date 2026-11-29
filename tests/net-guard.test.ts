import { describe, expect, it } from "vitest";
import { forbiddenAddress } from "@/lib/net-guard";

describe("outgoing connections: which addresses are refused", () => {
  it("refuses metadata, link-local, multicast and unspecified addresses, however they are written", () => {
    for (const ip of [
      "0.0.0.0",
      "169.254.169.254",
      "169.254.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "168.63.129.16",
      "100.100.100.200",
      "::",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:a9fe:a9fe",
      "::ffff:0:a9fe:a9fe",
      "::169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b::169.254.169.254",
      "64:ff9b:1::a9fe:a9fe",
      "2002:a9fe:a9fe::1",
      "fe80::1",
      "fe80::1%eth0",
      "febf::1",
      "ff02::1",
      "fd00:ec2::254",
      "[::ffff:a9fe:a9fe]",
      "not-an-address",
    ])
      expect(forbiddenAddress(ip), ip).toBe(true);
  });

  it("allows public and private LAN addresses (a mail server or MinIO in the LAN)", () => {
    for (const ip of [
      "1.1.1.1",
      "10.0.0.5",
      "192.168.1.20",
      "172.16.0.3",
      "127.0.0.1",
      "::1",
      "::ffff:192.168.1.20",
      "::ffff:c0a8:114",
      "2001:4860:4860::8888",
      "fd12:3456::1",
      "fec0::1",
    ])
      expect(forbiddenAddress(ip), ip).toBe(false);
  });
});
