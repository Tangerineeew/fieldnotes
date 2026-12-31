'use strict';

const dns = require('node:dns/promises');
const https = require('node:https');
const { isIP } = require('node:net');

// A host as DNS and `isIP` take it: without an IPv6 address's brackets or the dot that may end a full name.
const bareHost = (name) => String(name).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const hostNotAllowed = 'Image host is not allowed. Paste the image itself, or ask an admin to allow this host.';
// TREK's page gives up on any answer after 8 s, so whatever waits for websites ends early enough to still store and send what came.
const TIMEOUT_MS = 6000;
// What TREK takes as an allowed host.
const TREK_HOST = /^(?:\*\.[a-z0-9-]+(?:\.[a-z0-9-]+)+|[a-z0-9-]+(?:\.[a-z0-9-]+)*)$/;
// A registry's own second level, as in `co.uk`, and domains whose names each belong to somebody else.
const REGISTRY = /(?:^|\.)(?:ac|co|com|edu|go|gob|gouv|gov|ne|net|or|org)\.[a-z]{2}$/;
const SHARED = new RegExp(`(?:^|\\.)(?:${['github.io', 'amazonaws.com', 'amazonaws.com.cn', 'cloudfront.net', 'akamaihd.net',
  'akamaized.net', 'fastly.net', 'b-cdn.net', 'azureedge.net', 'azurefd.net', 'azurewebsites.net', 'windows.net', 'googleapis.com',
  'googleusercontent.com', 'appspot.com', 'firebaseapp.com', 'herokuapp.com', 'digitaloceanspaces.com', 'aliyuncs.com',
  'myqcloud.com', 'blogspot.com', 'wordpress.com', 'wixsite.com', 'myshopify.com'].join('|').replaceAll('.', '\\.')})$`);

// What an admin would allow to let `host` in: its whole domain where the name leaves no doubt which that is, or else `host` itself,
// since a guess could let in everybody who shares the domain. Null when TREK cannot be told.
function allowance(host) {
  const name = host.toLowerCase(); const labels = name.split('.'); const registry = REGISTRY.test(name);
  let site = [];
  if (registry) site = labels.slice(-3);
  else if (/^[a-z0-9-]{3,}\.(?:com|net|org)$/.test(labels.slice(-2).join('.'))) site = labels.slice(-2);
  else if (labels[0] === 'www') site = labels.slice(1);
  const whole = site.length > (registry ? 2 : 1) && site[0] !== 'www' && !SHARED.test(name);
  const allowed = whole ? `*.${site.join('.')}` : name;
  return TREK_HOST.test(allowed) ? allowed : null;
}

// The one way Fieldnotes reads from another website, for pictures in notes and for link previews alike: HTTPS only, never an
// address inside the server's own network, and the checked address is the one connected to, again after every redirect.
function createFetch({ fail }) {
  function ipv4Number(address) {
    return address.split('.').reduce((value, part) => (value << 8) | Number(part), 0) >>> 0;
  }

  function inIpv4Range(address, network, prefix) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipv4Number(address) & mask) === (ipv4Number(network) & mask);
  }

  function ipv6Number(address) {
    const expanded = address.includes('.') ? address.replace(/([^:]+)$/, (_match, ipv4) => {
      const parts = ipv4.split('.').map(Number);
      if (parts.length !== 4 || parts.some((part) => part < 0 || part > 255)) return '';
      return `${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
    }) : address;
    const halves = expanded.split('::');
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
    const groups = [...left, ...Array(missing).fill('0'), ...right];
    if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
    return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
  }

  function isPublicAddress(address) {
    if (isIP(address) === 4) {
      const blocked = [
        ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
        ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
        ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
      ];
      return !blocked.some(([network, prefix]) => inIpv4Range(address, network, prefix));
    }
    if (isIP(address) !== 6) return false;
    const value = ipv6Number(address);
    if (value === null || (value >> 125n) !== 1n) return false;
    const inRange = (network, prefix) => {
      const shift = BigInt(128 - prefix);
      return value >> shift === ipv6Number(network) >> shift;
    };
    return !inRange('2001:db8::', 32) && !inRange('2001::', 23) && !inRange('2002::', 16) && !inRange('3fff::', 20);
  }

  function externalUrl(raw, base) {
    let url;
    try { url = new URL(raw, base); } catch { fail(400, 'Invalid image URL.'); }
    if (url.protocol !== 'https:' || url.username || url.password) fail(400, 'Only credential-free HTTPS images are allowed.');
    const host = bareHost(url.hostname);
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || (isIP(host) && !isPublicAddress(host))) {
      fail(400, 'Private image hosts are not allowed.');
    }
    return url;
  }

  // TREK's egress guard refuses every host an admin has not allowed for this plugin; the refusal says what to allow. It also refuses
  // private addresses, which allowing the host would not change.
  const refused = (error, name) => {
    if (!/^egress:.* is not in the plugin's declared hosts$/.test(error?.message)) return;
    const host = allowance(name); fail(403, hostNotAllowed, host ? { host } : undefined);
  };

  async function resolvePublicHost(url, signal) {
    const host = bareHost(url.hostname);
    if (isIP(host)) return [{ address: host, family: isIP(host) }];
    let addresses;
    try {
      signal.throwIfAborted();
      // A lookup takes no signal, so it is left behind when time is up.
      addresses = await Promise.race([dns.lookup(host, { all: true, verbatim: true }),
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
    }
    catch (error) { refused(error, host); fail(502, 'Image host could not be resolved.'); }
    if (!addresses.length || addresses.some(({ address, family }) => !isPublicAddress(address) || isIP(address) !== family)) {
      fail(400, 'Private image hosts are not allowed.');
    }
    return addresses;
  }

  function pinnedLookup(url, addresses) {
    // The socket lookup must use only the addresses already checked above.
    const expectedHost = bareHost(url.hostname);
    return (hostname, options, callback) => {
      if (typeof options === 'function') { callback = options; options = {}; }
      if (bareHost(hostname) !== expectedHost) return callback(new Error('Unexpected image host lookup.'));
      const selected = options.family ? addresses.filter((entry) => entry.family === options.family) : addresses;
      if (!selected.length)
        return callback(Object.assign(new Error('No pinned address for requested family.'), { code: 'EAI_ADDRFAMILY' }));
      if (options.all) return callback(null, selected);
      return callback(null, selected[0].address, selected[0].family);
    };
  }

  function request(url, addresses, headers, signal) {
    const host = bareHost(url.hostname);
    const options = { agent: false, headers, signal };
    if (!isIP(host)) {
      options.lookup = pinnedLookup(url, addresses);
      options.servername = host;
    }
    return new Promise((resolve, reject) => {
      const sent = https.request(url, options, resolve);
      sent.once('error', reject);
      sent.end();
    }).catch((error) => { refused(error, host); fail(502, 'Image could not be loaded.'); });
  }

  // With `cut`, a longer body is read up to the limit rather than refused.
  async function readBody(response, maxBytes, cut) {
    const chunks = []; let size = 0;
    try {
      for await (const chunk of response) {
        chunks.push(chunk); size += chunk.length;
        if (size > maxBytes) { response.destroy(); break; }
      }
    } catch { fail(502, 'Image could not be loaded.'); }
    if (size > maxBytes && !cut) fail(415, 'Image exceeds the size limit.');
    return Buffer.concat(chunks, Math.min(size, maxBytes));
  }

  // `until` ends at the first redirect whose target it accepts, which is then returned as `url` without being visited.
  async function fetchPublic(raw, { accept, types, maxBytes, cut = false, headers = {}, until = null,
    signal = AbortSignal.timeout(TIMEOUT_MS) }) {
    let url = externalUrl(raw);
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      const response = await request(url, await resolvePublicHost(url, signal), { accept, ...headers }, signal);
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.destroy();
        if (!location || redirects === 3) fail(502, 'Image redirect limit reached.');
        url = externalUrl(location, url);
        if (until?.(url)) return { url };
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        fail(502, 'Image could not be loaded.');
      }
      const contentType = String(response.headers['content-type'] || '').toLowerCase(); const type = contentType.split(';')[0].trim();
      const length = Number(response.headers['content-length'] || 0);
      if (!types.has(type) || (!cut && length > maxBytes)) {
        response.destroy();
        fail(415, 'Unsupported image.');
      }
      return { url, type, contentType, bytes: await readBody(response, maxBytes, cut) };
    }
    fail(502, 'Image could not be loaded.');
  }

  return fetchPublic;
}

module.exports = { allowance, createFetch, TIMEOUT_MS };
