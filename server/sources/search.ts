import { decode, fetchPublic } from "./fetch.ts";

export interface Hit { title: string; url: string; snippet: string }

const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export async function searchWikipedia(query: string, lang = "en"): Promise<Hit[]> {
  const site = `https://${/^[a-z]{2,3}$/.test(lang) ? lang : "en"}.wikipedia.org`;
  const r = await fetchPublic(`${site}/w/api.php?action=query&list=search&format=json&srlimit=8&srsearch=${encodeURIComponent(query)}`, { accept: "application/json" });
  const data = JSON.parse(decode(r));
  return (data.query?.search ?? []).map((s: any) => ({ title: s.title, url: `${site}/wiki/${encodeURIComponent(s.title.replace(/ /g, "_"))}`, snippet: strip(s.snippet) }));
}

export async function searchArxiv(query: string): Promise<Hit[]> {
  const r = await fetchPublic(`https://export.arxiv.org/api/query?max_results=8&sortBy=relevance&search_query=${encodeURIComponent("all:" + query)}`, { accept: "application/atom+xml" });
  return [...decode(r).matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const pick = (tag: string) => strip(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(e)?.[1] ?? "");
    return { title: pick("title"), url: pick("id").replace(/^http:/, "https:").replace(/v\d+$/, ""), snippet: `${pick("published").slice(0, 4)}. ${pick("summary").slice(0, 300)}` };
  }).filter((h) => h.title);
}
