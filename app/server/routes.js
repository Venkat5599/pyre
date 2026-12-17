// HTTP layer over core.js, as Web Request -> Response handlers. The Vercel
// functions in api/ and the local server in dev.js both use these.
import { handleUpload } from "@vercel/blob/client";
import { HttpError, config, createAccount, prepare, publicConfig, submit, uploadRules } from "./core.js";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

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
};

export async function handle(request, env = process.env, opts = {}) {
  const path = new URL(request.url).pathname.replace(/\/$/, "");
  const route = ROUTES[`${request.method} ${path}`];
  if (!route) return json(404, { error: "not found" });
  try {
    return json(200, await route(request, config(env), env, opts));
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
