import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { Refused } from "./tools.ts";

export interface Request {
  params: string[];
  query: URLSearchParams;
  body: any;
  /** The body as it came, for files. */
  raw: Buffer;
  req: IncomingMessage;
  res: ServerResponse;
}
type Handler = (r: Request) => unknown | Promise<unknown>;

export class Router {
  #routes: { method: string; path: RegExp; run: Handler }[] = [];
  on(method: string, path: string, run: Handler) {
    this.#routes.push({ method, path: new RegExp("^" + path.replace(/:\w+/g, "([^/]+)") + "$"), run });
    return this;
  }
  find(method: string, path: string) {
    for (const r of this.#routes) {
      const m = r.method === method ? r.path.exec(path) : null;
      if (m) return { run: r.run, params: m.slice(1).map(decodeURIComponent) };
    }
    return null;
  }
}

/** Answered by the handler itself, such as a file or a stream. */
export const HANDLED = Symbol("handled");

export async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const b of req as AsyncIterable<Buffer>) {
    size += b.length;
    if (size > max) throw new Refused(`This is larger than ${Math.round(max / 1e6)} MB.`);
    parts.push(b);
  }
  return Buffer.concat(parts);
}

export function json(res: ServerResponse, code: number, value: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

/**
 * Only this computer's own browser may talk to the app. Another site could make the browser send
 * requests here, so the host has to be ours (against DNS tricks) and changes need our own header,
 * which a foreign page can't add without a permission it never gets.
 */
export function trusted(req: IncomingMessage, port: number): boolean {
  const own = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!own.includes(req.headers.host ?? "")) return false;
  const origin = req.headers.origin;
  if (origin && !own.some((h) => origin === `http://${h}`)) return false;
  // A link elsewhere may open the page, which holds no data itself. It may not reach the data.
  const visit = req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document" && !req.url?.startsWith("/api/");
  if (req.headers["sec-fetch-site"] === "cross-site" && !visit) return false;
  return req.method === "GET" || req.method === "HEAD" || req.headers["x-elenchus"] === "1";
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".pdf": "application/pdf", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json",
};

export const CSP = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "img-src 'self' data: blob: https:", "connect-src 'self'",
  "frame-src 'self' https://www.youtube-nocookie.com", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
].join("; ");

/** Sends a file from a folder. Names that lead out of it are not found. */
export function sendFile(r: { req: IncomingMessage; res: ServerResponse }, folder: string, name: string, headers: Record<string, string> = {}): boolean {
  const path = normalize(join(folder, name));
  if (!path.startsWith(normalize(folder) + sep) || !existsSync(path) || !statSync(path).isFile()) return false;
  const size = statSync(path).size;
  const head = { "content-type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", "x-content-type-options": "nosniff", "accept-ranges": "bytes", ...headers };
  const range = /^bytes=(\d+)-(\d*)$/.exec(r.req.headers.range ?? "");
  if (range && Number(range[1]) < size) {
    const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    r.res.writeHead(206, { ...head, "content-range": `bytes ${from}-${to}/${size}`, "content-length": to - from + 1 });
    createReadStream(path, { start: from, end: to }).pipe(r.res);
  } else {
    r.res.writeHead(200, { ...head, "content-length": size });
    createReadStream(path).pipe(r.res);
  }
  return true;
}
