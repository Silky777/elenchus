export class ApiError extends Error {}

async function call(method: string, path: string, body?: unknown, raw?: Blob): Promise<any> {
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      headers: { "x-elenchus": "1", ...(raw ? {} : { "content-type": "application/json" }) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch { throw new ApiError("The app doesn't answer. Is it still running?"); }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(out.error ?? `Something went wrong (${r.status}).`);
  return out;
}

export const get = (path: string) => call("GET", path);
export const post = (path: string, body: unknown = {}) => call("POST", path, body);
export const patch = (path: string, body: unknown) => call("PATCH", path, body);
export const put = (path: string, body: unknown) => call("PUT", path, body);
export const del = (path: string) => call("DELETE", path);
export const upload = (path: string, file: Blob) => call("POST", path, undefined, file);
/** Files that can become a source. Others are tried as text. */
export const SOURCES = ".epub,.pdf,.docx,.html,.htm,.md,.markdown,.txt,.csv,.tex,.py,.js,.ts,.java,.c,.cpp,.rs,.go,.r,.m,.sql,.ipynb,.json";
export const addFile = (topicId: number, f: File, want?: number): Promise<{ id: number; title: string; words: number; kind: string }> => upload(`/api/topics/${topicId}/file?name=${encodeURIComponent(f.name)}${want ? `&want=${want}` : ""}`, f);
