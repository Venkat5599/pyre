// HTTP layer over core.js, as Web Request -> Response handlers. The Vercel
// functions in api/ and the local server in dev.js both use these.
import { handleUpload } from "@vercel/blob/client";
import { badgeSvg, parseQuery, sealStatus } from "./seal.js";
import { HttpError, actPrepare, actSubmit, config, createAccount, openPrepare, openSubmit, prepare, publicConfig, submit, uploadRules } from "./core.js";

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
});
// Public read-only answers: any site may fetch or embed them; a minute of edge cache.
const PUBLIC = { "access-control-allow-origin": "*", "cache-control": "public, max-age=60, s-maxage=60" };

async function readJson(request) {
  try { return await request.json(); } catch { throw new HttpError(400, "body must be JSON"); }
}

/** Client-upload handshake: issues a token for one key file (rules in core.uploadRules). */
async function blobToken(request, env) {
  const body = await readJson(request);
  if (body?.type !== "blob.generate-client-token") throw new HttpError(400, "only token requests are handled here");
  // Checked before handleUpload touches storage; checked again inside it.
  uploadRules(body.payload?.pathname, body.payload?.clientPayload);
  try {
    return await handleUpload({
      body, request, token: env.BLOB_READ_WRITE_TOKEN,
      onBeforeGenerateToken: async (pathname, clientPayload) => uploadRules(pathname, clientPayload),
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, e.message);
  }
}

const ROUTES = {
  "GET /api/config": async (_r, c) => publicConfig(c),
  "POST /api/account": async (r, c, env) => createAccount(c, await readJson(r), env),
  "POST /api/blob": async (r, _c, env) => blobToken(r, env),
  "POST /api/prepare": async (r, c, env) => prepare(c, await readJson(r), env),
  "POST /api/submit": async (r, c, env) => submit(c, await readJson(r), env),
  "POST /api/open-prepare": async (r, c, env) => openPrepare(c, await readJson(r), env),
  "POST /api/open-submit": async (r, c, env) => openSubmit(c, await readJson(r), env),
  "POST /api/act-prepare": async (r, c, env) => actPrepare(c, await readJson(r), env),
  "POST /api/act-submit": async (r, c, env) => actSubmit(c, await readJson(r), env),
  "GET /api/seal": async (r, c, _env, opts) => json(200, await sealStatus(c, parseQuery(r.url), opts.reader), PUBLIC),
  "GET /api/badge": async (r, c, _env, opts) => new Response(badgeSvg(await sealStatus(c, parseQuery(r.url), opts.reader)), {
    headers: { "content-type": "image/svg+xml; charset=utf-8", ...PUBLIC },
  }),
};

export async function handle(request, env = process.env, opts = {}) {
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  const method = request.method === "HEAD" ? "GET" : request.method;
  const route = ROUTES[`${method} ${path}`];
  if (!route) return json(404, { error: "not found" });
  try {
    const out = await route(request, config(env), env, opts);
    return out instanceof Response ? out : json(200, out);
  } catch (e) {
    if (e instanceof HttpError) {
      // Refusals go to the function log (no secrets: messages are written for the browser).
      console.warn(`${request.method} ${path} ${e.status}: ${e.message}`);
      return json(e.status, { error: e.message });
    }
    console.error(e);
    return json(500, { error: "internal error" });
  }
}
