import { handle } from "../server/routes.js";

export const GET = (request) => handle(request);
export const HEAD = GET;
