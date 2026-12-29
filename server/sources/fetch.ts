import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { BlockList, isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/** Addresses on this computer and its network. A link from the web or an agent must never reach them. */
const inside = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) inside.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) inside.addSubnet(a, n, "ipv6");

export function isPublic(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPublic(mapped[1]);
  const v = isIP(ip);
  return v !== 0 && !(v === 6 && /^::ffff:/i.test(ip)) && !inside.check(ip, v === 6 ? "ipv6" : "ipv4");
}

export interface Fetched { url: string; type: string; body: Buffer }

const AGENT = "Mozilla/5.0 (compatible; personal-reader/1.0)";

/** Fetches a public web page or file. Every redirect is checked again, and the checked address is the one used. */
export async function fetchPublic(address: string, opts: { maxBytes?: number; accept?: string; timeout?: number } = {}): Promise<Fetched> {
  let url = parse(address);
  for (let hop = 0; hop < 6; hop++) {
    const r = await once(url, opts);
    if (r.redirect) { url = parse(new URL(r.redirect, url).href); continue; }
    return { url: url.href, type: r.type, body: r.body };
  }
  throw new Error("The link redirects too many times.");
}

function parse(address: string): URL {
  let url: URL;
  try { url = new URL(address); } catch { throw new Error("That isn't a complete web address."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https links can be opened.");
  if (url.username || url.password) throw new Error("Links with a sign-in inside can't be opened.");
  return url;
}

async function once(url: URL, opts: { maxBytes?: number; accept?: string; timeout?: number }) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true }).catch(() => []);
  if (!found.length) throw new Error(`Can't find the site ${host}.`);
  if (!found.every((a) => isPublic(a.address))) throw new Error("That address is on this computer or its network, so it isn't opened.");
  const to = found.find((a) => a.family === 4) ?? found[0], max = opts.maxBytes ?? 40_000_000;
  return new Promise<{ redirect?: string; type: string; body: Buffer }>((done, fail) => {
    const req = (url.protocol === "https:" ? https : http)(url, {
      headers: { "user-agent": AGENT, accept: opts.accept ?? "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5", "accept-language": "en;q=0.9,*;q=0.5", "accept-encoding": "gzip, deflate, br" },
      lookup: (_h, o, cb) => (o as { all?: boolean }).all ? (cb as any)(null, [to]) : (cb as any)(null, to.address, to.family),
    }, (res) => {
      const code = res.statusCode ?? 0;
      if (code >= 300 && code < 400 && res.headers.location) { res.destroy(); return done({ redirect: res.headers.location, type: "", body: Buffer.alloc(0) }); }
      if (code < 200 || code >= 300) { res.destroy(); return fail(new Error(code === 404 || code === 410 ? "The page doesn't exist (404)." : code === 401 || code === 403 ? `The site refused the request (${code}).` : `The site answered with an error (${code}).`)); }
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (b: Buffer) => {
        size += b.length;
        if (size > max) { req.destroy(new Error(`The file is larger than ${Math.round(max / 1e6)} MB.`)); return; }
        parts.push(b);
      });
      res.on("error", fail);
      res.on("end", () => {
        try {
          let body: Buffer = Buffer.concat(parts);
          const how = String(res.headers["content-encoding"] ?? "").toLowerCase(), limit = { maxOutputLength: max };
          if (how === "gzip" || how === "x-gzip") body = gunzipSync(body, limit);
          else if (how === "br") body = brotliDecompressSync(body, limit);
          else if (how === "deflate") body = inflateSync(body, limit);
          done({ type: String(res.headers["content-type"] ?? "").toLowerCase(), body });
        } catch { fail(new Error("The page came in a form that can't be read.")); }
      });
    });
    const clock = setTimeout(() => req.destroy(new Error("The site took too long to answer.")), opts.timeout ?? 30_000);
    req.on("close", () => clearTimeout(clock));
    req.on("error", fail);
    req.end();
  });
}

/** Text of a page in the encoding it declares, or else in the one it fits. */
export function decode(f: Fetched): string {
  const named = /charset=["']?([\w-]+)/.exec(f.type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(f.body.subarray(0, 4096).toString("latin1"))?.[1];
  if (named) try { return new TextDecoder(named).decode(f.body); } catch {}
  try { return new TextDecoder("utf-8", { fatal: true }).decode(f.body); } catch { return new TextDecoder("windows-1252").decode(f.body); }
}
