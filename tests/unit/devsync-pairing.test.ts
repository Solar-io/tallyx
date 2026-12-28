/**
 * Pairing codes (B2_DESIGN section 3): the devsync known-answer vectors against the VENDORED build,
 * and what Tallyx adds on top (which relay URLs it will use, and that a code always carries one).
 */
import { describe, it, expect } from 'vitest';
import kat from '../fixtures/devsync-pairing-kat.json';
import { decodePairing, encodePairing, hex, unhex } from '@/lib/devsync/core';
import { JoinCodeError, RelayUrlError, createPairingCode, isLocalHost, normalizeLanInput, readPairingCode, validateLanUrl, validateRelayUrl } from '@/lib/devsync/pairing';
import { DEFAULT_RELAY_URL } from '@/lib/config/tallyxConfig';

describe('devsync pairing vectors, run against the vendored build', () => {
  it('every encode vector produces its recovery code and decodes back', async () => {
    expect(kat.pairing.length).toBeGreaterThanOrEqual(5);
    for (const v of kat.pairing) {
      const payload = { key: unhex(v.keyHex), ...(v.relayUrl !== null ? { relayUrl: v.relayUrl } : {}), ...(v.lan !== null ? { lan: v.lan } : {}) };
      expect(await encodePairing(payload)).toBe(v.code);
      const back = await decodePairing(v.code);
      expect(hex(back.key)).toBe(v.keyHex);
      expect(back.relayUrl).toBe(v.relayUrl ?? undefined);
    }
  });

  it('lenient spellings decode to the same key, and every reject vector is refused with its reason', async () => {
    for (const v of kat.pairingLenient) expect(hex((await decodePairing(v.code)).key), v.name).toBe(v.keyHex);
    expect(kat.pairingRejects.length).toBeGreaterThanOrEqual(5);
    for (const v of kat.pairingRejects) {
      await expect(decodePairing(v.code), v.name).rejects.toMatchObject({ name: 'PairingError', reason: v.reason });
    }
  });
});

describe('relay URLs Tallyx will use', () => {
  it('accepts https, and plain http only to localhost (the rule devsync applies before it sends the authKey)', () => {
    expect(validateRelayUrl('https://relay.example.org/devsync/')).toBe('https://relay.example.org/devsync');
    expect(validateRelayUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(validateRelayUrl('http://localhost:9000/')).toBe('http://localhost:9000');
    expect(validateRelayUrl('http://[::1]:8000')).toBe('http://[::1]:8000');
  });

  it('refuses plain http to any other host, including a private LAN address, with a message that says https', () => {
    for (const bad of ['http://192.168.1.20:8443', 'http://10.0.1.236:8080', 'http://172.20.1.1', 'http://nas.local:8000', 'http://relay.example.org', 'http://8.8.8.8']) {
      expect(() => validateRelayUrl(bad), bad).toThrow(RelayUrlError);
      expect(() => validateRelayUrl(bad), bad).toThrow(/must use https/);
    }
  });

  it('refuses other schemes, embedded credentials and junk', () => {
    for (const bad of ['ftp://relay.example.org', 'javascript:alert(1)', 'https://user:pw@relay.example.org', 'not a url', '']) {
      expect(() => validateRelayUrl(bad), bad).toThrow(RelayUrlError);
    }
    expect(isLocalHost('172.15.0.1')).toBe(false);
    expect(isLocalHost('example.local.evil.com')).toBe(false);
    expect(isLocalHost('10.0.1.236')).toBe(true);
  });
});

describe('codes Tallyx shows and reads', () => {
  const KEY = unhex('5b0e9c3a7d21f84e6a93c05b17d2e8f4a6c1095e3d7b82f40a6e19c5d3b78a2f');

  it('always carries the relay address, so the joining device needs no setup', async () => {
    const code = await createPairingCode(KEY, 'https://relay.example.test/');
    expect((await decodePairing(code)).relayUrl).toBe('https://relay.example.test');
    const got = await readPairingCode(code, undefined);
    expect([got.relayUrl, got.carried]).toEqual(['https://relay.example.test', true]);
  });

  it("reads an older key-only code with this device's relay, and refuses it when there is none", async () => {
    const code = await encodePairing({ key: KEY });
    const got = await readPairingCode(code, 'https://relay.example.test/');
    expect([got.relayUrl, got.carried]).toEqual(['https://relay.example.test', false]);
    await expect(readPairingCode(code, undefined)).rejects.toMatchObject({ name: 'JoinCodeError', reason: 'no-relay' });
  });

  it("keeps an iPhone's network-only code off the built-in relay, but not off a relay the operator set", async () => {
    const code = await createPairingCode(KEY, undefined, 'http://10.0.1.236:8765');
    expect((await readPairingCode(code, 'https://relay.noet.online')).relayUrl).toBeUndefined();
    expect((await readPairingCode(code, 'https://relay.example.test')).relayUrl).toBe('https://relay.example.test');
  });

  it('refuses a code that carries an unsafe relay URL (plain http to a public host)', async () => {
    const evil = await encodePairing({ key: KEY, relayUrl: 'http://relay.example.org' });
    await expect(readPairingCode(evil, 'https://relay.example.test')).rejects.toBeInstanceOf(JoinCodeError);
    await expect(readPairingCode(evil, 'https://relay.example.test')).rejects.toThrow(/https/);
  });

  it('refuses a mistyped code with the checksum reason', async () => {
    const code = await createPairingCode(KEY, undefined, undefined);
    const flipped = code.slice(0, 20) + (code[20] === '0' ? '1' : '0') + code.slice(21);
    await expect(readPairingCode(flipped, 'https://relay.example.test')).rejects.toMatchObject({ reason: 'checksum' });
  });
});

describe('a host behind an https address', () => {
  const key = new Uint8Array(32).fill(7);

  it('https may name any host; plain http stays on this network', () => {
    expect(validateLanUrl('https://Host.Example.test:8443/')).toBe('https://host.example.test:8443');
    expect(validateLanUrl('http://192.168.1.20:8765')).toBe('http://192.168.1.20:8765');
    for (const bad of ['http://host.example.test:8765', 'http://8.8.8.8:80', 'ws://10.0.0.2:1', 'https://u:p@10.0.0.2', 'https://host.example.test/path']) {
      expect(() => validateLanUrl(bad), bad).toThrow(RelayUrlError);
    }
  });

  it('a typed address without a scheme is http on this network and https elsewhere', () => {
    expect(normalizeLanInput(' 192.168.1.20:8765 ')).toBe('http://192.168.1.20:8765');
    expect(normalizeLanInput('study.local:8765')).toBe('http://study.local:8765');
    expect(normalizeLanInput('host.example.test:8443')).toBe('https://host.example.test:8443');
    expect(normalizeLanInput('http://host.example.test')).toBe('http://host.example.test');
  });

  it('a code leaves an https host out, and the typed address stands in for it', async () => {
    const code = await createPairingCode(key, undefined, 'https://host.example.test:8443');
    expect(code).toBe(await createPairingCode(key, undefined));
    await expect(readPairingCode(code, undefined)).rejects.toMatchObject({ reason: 'no-relay' });
    expect(await readPairingCode(code, DEFAULT_RELAY_URL, 'https://host.example.test:8443'))
      .toEqual({ key, carried: false, lanUrl: 'https://host.example.test:8443' });
  });

  it('the typed address replaces the one in a Mac code, and brings no relay with it', async () => {
    const code = await createPairingCode(key, undefined, 'http://study.local:8765');
    expect(await readPairingCode(code, DEFAULT_RELAY_URL, 'https://host.example.test:8443'))
      .toEqual({ key, carried: false, lanUrl: 'https://host.example.test:8443' });
    await expect(readPairingCode(code, undefined, 'http://host.example.test:1')).rejects.toMatchObject({ reason: 'bad-lan' });
  });
});
