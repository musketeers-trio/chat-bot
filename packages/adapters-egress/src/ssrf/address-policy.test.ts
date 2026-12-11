import { describe, expect, it } from "vitest";

import { isBlockedAddress } from "./address-policy";

describe("isBlockedAddress", () => {
  it("blocks this machine, private networks, link-local and cloud metadata", () => {
    for (const ip of [
      "127.0.0.1",
      "127.255.255.254",
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "169.254.0.1",
      "100.64.0.1",
      "100.127.255.255",
      "192.0.0.8",
      "198.18.0.1",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ]) {
      expect([ip, isBlockedAddress(ip)]).toEqual([ip, true]);
    }
  });

  it("blocks the IPv6 equivalents, unique-local (including the AWS metadata address) and link-local", () => {
    for (const ip of [
      "::",
      "::1",
      "fc00::1",
      "fd00:ec2::254",
      "fdff::1",
      "fe80::1",
      "fe80::abcd:1",
      "ff02::1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::1",
      "2001:db8::1",
      "::1.2.3.4",
    ]) {
      expect([ip, isBlockedAddress(ip)]).toEqual([ip, true]);
    }
  });

  it("sees through IPv4 written inside IPv6, in either spelling", () => {
    for (const ip of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:a00:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "0:0:0:0:0:ffff:7f00:1",
      "::FFFF:127.0.0.1",
    ]) {
      expect([ip, isBlockedAddress(ip)]).toEqual([ip, true]);
    }
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("::ffff:808:808")).toBe(false);
  });

  it("allows public addresses, including the edges just outside the blocked ranges", () => {
    for (const ip of [
      "8.8.8.8",
      "1.1.1.1",
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "169.253.255.255",
      "169.255.0.1",
      "192.167.255.255",
      "223.255.255.255",
      "2606:4700:4700::1111",
      "2a00:1450:4001:81b::200e",
    ]) {
      expect([ip, isBlockedAddress(ip)]).toEqual([ip, false]);
    }
  });

  it("refuses anything that is not a plain IP address", () => {
    for (const bad of [
      "",
      "localhost",
      "example.com",
      "1.2.3",
      "1.2.3.4.5",
      "256.1.1.1",
      "0x7f.0.0.1",
      "2130706433",
      "127.1",
      "[::1]",
      "::1%eth0x",
      " 8.8.8.8",
    ]) {
      expect([bad, isBlockedAddress(bad)]).toEqual([bad, true]);
    }
  });
});
