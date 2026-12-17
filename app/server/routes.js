// HTTP layer over core.js, as Web Request -> Response handlers. The Vercel
// functions in api/ and the local server in dev.js both use these.
import { put } from "@vercel/blob";
import { HttpError, config, createAccount, prepare, publicConfig, storeKey, submit } from "./core.js";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

async function readJson(request) {
  try { return await request.json(); } catch { throw new HttpError(400, "body must be JSON"); }
}

function blobPut(env) {
  return async (path, bytes) => (await put(path, Buffer.from(bytes), {
    access: "public", addRandomSuffix: false, allowOverwrite: true,
    contentType: "application/octet-stream", token: env.BLOB_READ_WRITE_TOKEN,
  })).url;
}

const ROUTES = {
  "GET /api/config": async (_r, c) => publicConfig(c),
  "POST /api/account": async (r, c, env) => createAccount(c, await readJson(r), env),
  "POST /api/upload": async (r, c, env, opts) => {
    const len = Number(r.headers.get("content-length") ?? 0);
    if (len > 4.5 * 1024 * 1024) throw new HttpError(413, "key file too large for this upload path");
    return storeKey(c, new Uint8Array(await r.arrayBuffer()), opts.put ?? blobPut(env));
  },
  "POST /api/prepare": async (r, c, env) => prepare(c, await readJson(r), env),
  "POST /api/submit": async (r, c, env) => submit(c, await readJson(r), env),
};

export async function handle(request, env = process.env, opts = {}) {
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  const route = ROUTES[`${request.method} ${path}`];
  if (!route) return json(404, { error: "not found" });
  try {
    return json(200, await route(request, config(env), env, opts));
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: "internal error" });
  }
}
