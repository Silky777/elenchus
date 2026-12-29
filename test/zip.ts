import { crc32, deflateRawSync } from "node:zlib";

/** Writes a ZIP archive, for books and decks made up in tests. */
export function makeZip(files: Record<string, string | Buffer>) {
  const parts: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), packed = deflateRawSync(data), n = Buffer.from(name), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8); head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(crc32(data), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, n, packed);
    list.push(entry, n);
    at += 30 + n.length + packed.length;
  }
  const index = Buffer.concat(list), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(index.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, index, end]);
}

export const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const container = '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const page = (body: string) => `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title/><link rel="stylesheet" href="x.css"/></head><body>${body}</body></html>`;
/** A small book: a cover, two chapters that point at each other, a picture and a script that must not come through. */
export const book = (more: Record<string, string | Buffer> = {}) => makeZip({
  mimetype: "application/epub+zip", "META-INF/container.xml": container,
  "OEBPS/book.opf": `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Chance &amp; Reason</dc:title><dc:creator>Ada Example</dc:creator></metadata>
    <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="a" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/two%20b.xhtml" media-type="application/xhtml+xml"/><item id="p" href="img/dice.png" media-type="image/png"/></manifest>
    <spine><itemref idref="cover"/><itemref idref="a"/><itemref idref="b"/></spine></package>`,
  "OEBPS/nav.xhtml": page('<nav epub:type="toc"><ol><li><a href="text/one.xhtml">Counting</a></li><li><a href="text/two%20b.xhtml">Independence</a></li></ol></nav>'),
  "OEBPS/cover.xhtml": page('<svg viewBox="0 0 1 1"><image xlink:href="img/dice.png"/></svg>'),
  "OEBPS/text/one.xhtml": page('<h1>1 Counting</h1><p>Two dice fall in <em>thirty-six</em> ways, since each of six goes with each of six.<a id="n1"/></p><img src="../img/dice.png" onerror="alert(1)" alt="Dice"/><script>alert(2)</script><h2>Order</h2><p>Order matters here. See <a href="two%20b.xhtml#deep">later</a> or <a href="https://example.org/x">the web</a>.</p>'),
  "OEBPS/text/two b.xhtml": page('<p>A coin has no memory of its last throw, and neither has a die.</p><p id="deep">Deep down, back to <a href="one.xhtml">the start</a>.</p>'),
  "OEBPS/img/dice.png": PIXEL, ...more,
});

/** A plain PDF, one list of lines for each page. */
export function makePdf(pages: string[][]): Buffer {
  const out: string[] = ["%PDF-1.4\n"], at: number[] = [], kids = pages.map((_, i) => 4 + i * 2), safe = (s: string) => s.replace(/[\\()]/g, "\\$&");
  const put = (n: number, body: string) => { at[n] = out.join("").length; out.push(`${n} 0 obj\n${body}\nendobj\n`); };
  put(1, "<< /Type /Catalog /Pages 2 0 R >>");
  put(2, `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  put(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((lines, i) => {
    const text = `BT /F1 12 Tf 72 740 Td 18 TL ${lines.map((l) => `(${safe(l)}) Tj T*`).join(" ")} ET`;
    put(kids[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${kids[i] + 1} 0 R >>`);
    put(kids[i] + 1, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  });
  const from = out.join("").length, n = at.length;
  out.push(`xref\n0 ${n}\n0000000000 65535 f \n${at.slice(1).map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${from}\n%%EOF\n`);
  return Buffer.from(out.join(""), "latin1");
}
