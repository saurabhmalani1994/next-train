import { createApp, createBoards } from "./app.ts";
import { createSharedObject, SHARED } from "./shared.ts";
import type { Env } from "./systems.ts";

// Wrapped because Workers reject `fetch` when it is called with a different `this`.
const boundFetch: typeof fetch = (input, init) => fetch(input, init);
const handle = createApp({ fetch: boundFetch });

/** Named in wrangler.jsonc. */
export const SharedSystem = createSharedObject(SHARED, boundFetch, undefined, undefined, () => createBoards({ fetch: boundFetch }));

export default {
  fetch: (request: Request, env: Env, context: { waitUntil(work: Promise<unknown>): void }) =>
    handle(request, env, (work) => context.waitUntil(work)),
};
