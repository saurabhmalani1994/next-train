/**
 * Tells the owner of a problem: opens an issue, or adds to the one opened earlier. An open issue gets a comment only if the
 * kind of problem is another than last time, or a week has passed, so that a daily run is not a daily message.
 * Usage: GH_TOKEN=... GITHUB_REPOSITORY=owner/name TITLE=... KIND="a few words" BODY=... node scripts/tell.mjs
 * With SOLVED="a sentence" instead of KIND and BODY it closes the issue and says so there.
 * Plain JavaScript, so that it runs with the Node that GitHub's machines have, without installing anything.
 */
const { GH_TOKEN, GITHUB_REPOSITORY, TITLE, KIND, BODY, SOLVED, GITHUB_API_URL = "https://api.github.com" } = process.env;
for (const [name, value] of Object.entries({ GH_TOKEN, GITHUB_REPOSITORY, TITLE, ...(!SOLVED && { KIND, BODY }) })) if (!value) throw new Error(`${name} is not set`);
const WEEK_MS = 7 * 86_400_000;
const issues = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/issues`;
const mark = `<!-- kind: ${KIND} -->`;

async function call(url, body, method = body ? "POST" : "GET") {
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "train-time" },
    signal: AbortSignal.timeout(30_000),
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}
/** All of a list that Actions itself wrote. Anybody can write in a public repository, with any title. */
async function own(url) {
  const all = [];
  for (let page = 1; ; page++) {
    const some = await call(`${url}&per_page=100&page=${page}`);
    all.push(...some.filter((x) => x.user?.login === "github-actions[bot]"));
    if (some.length < 100) return all;
  }
}

const text = `${BODY}\n\n${mark}`;
const open = (await own(`${issues}?state=open`)).filter((i) => i.title === TITLE && !i.pull_request);
const [issue] = open;
if (SOLVED) {
  for (const { number } of open) {
    // Closed first: an open issue that says "works again" would keep the next problem quiet.
    await call(`${issues}/${number}`, { state: "closed" }, "PATCH");
    await call(`${issues}/${number}/comments`, { body: SOLVED });
    console.log(`Closed issue ${number}.`);
  }
  if (!open.length) console.log("No issue is open.");
} else if (!issue) {
  console.log(`Opened ${(await call(issues, { title: TITLE, body: text })).html_url}`);
} else {
  const since = Date.now() - WEEK_MS;
  const comments = await own(`${issues}/${issue.number}/comments?since=${new Date(since).toISOString().slice(0, 19)}Z`);
  const last = [issue, ...comments].filter((m) => Date.parse(m.created_at) > since).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).at(-1);
  if (last?.body?.includes(mark)) console.log(`Issue ${issue.number} already says so.`);
  else console.log(`Commented: ${(await call(`${issues}/${issue.number}/comments`, { body: text })).html_url}`);
}
