// Relay from Linear to the factory: a Linear webhook says that an issue changed status, and this starts the
// launcher (factory.yml) of the GitHub repository. Linear cannot call GitHub itself: its webhook sends no token.
// From agentic-engineering-standards (docs/factory.md § Linear relay).

export type Env = {
  LINEAR_WEBHOOK_SECRET: string; // signing secret of the Linear webhook
  GITHUB_TOKEN: string; // fine-grained token, this repository only, Actions: read and write
  GITHUB_REPO: string; // owner/name
  GITHUB_REF?: string; // branch that holds the workflow, main by default
  // Linear key with Read: a move to Done or Canceled then starts the launcher only if it can start work (unblocks).
  LINEAR_API_KEY?: string;
};

const encoder = new TextEncoder();

async function signature(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false,
    ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const OPEN = (type: string) => !["completed", "canceled"].includes(type);

// What a move of an issue to Done or Canceled can unblock: the issues it blocks, and its story.
const AROUND = `query($id: String!) {
  issue(id: $id) {
    parent { identifier state { type } }
    relations(first: 50) { nodes { type relatedIssue { state { type } } } }
  }
}`;

// Whether a move to Done or Canceled can start work: it lifts the blocker of an open issue, or it finishes a ticket of
// an open story whose pipeline is not running (a ticket stopped then merged by a human: the story can end). A ticket
// of a running pipeline is followed by that pipeline.
async function unblocks(id: string, key: string, env: Env, call: typeof fetch): Promise<boolean> {
  try {
    const answer = await call("https://api.linear.app/graphql", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ query: AROUND, variables: { id } }),
    });
    const issue = (await answer.json()).data.issue as {
      parent: { identifier: string; state: { type: string } } | null;
      relations: { nodes: { type: string; relatedIssue: { state: { type: string } } }[] };
    };
    if (issue.relations.nodes.some((r) => r.type === "blocks" && OPEN(r.relatedIssue.state.type))) return true;
    if (!issue.parent || !OPEN(issue.parent.state.type)) return false;
    // The pipeline of a story is named "Software factory · ABC-12", then what it does (factory-story.yml).
    const name = `Software factory · ${issue.parent.identifier}`;
    const runs = await call(
      `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/factory-story.yml/runs?per_page=30`,
      { headers: github(env) },
    );
    const { workflow_runs } = await runs.json() as { workflow_runs: { name: string; status: string }[] };
    const mine = (r: { name: string }) => r.name === name || r.name.startsWith(`${name} · `);
    return !workflow_runs.some((r) => r.status !== "completed" && mine(r));
  } catch {
    return true; // unsure: start the launcher, which reads everything again
  }
}

function github(env: Env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function relay(request: Request, env: Env, now = Date.now(), call = fetch): Promise<Response> {
  if (request.method !== "POST") return new Response("POST only", { status: 405 });
  const body = await request.text();
  // Only Linear, and only a fresh delivery: the signature is an HMAC-SHA256 of the raw body.
  const expected = await signature(env.LINEAR_WEBHOOK_SECRET, body);
  if (!sameText(request.headers.get("linear-signature") ?? "", expected)) {
    return new Response("bad signature", { status: 401 });
  }
  const event = JSON.parse(body);
  if (Math.abs(now - Number(event.webhookTimestamp)) > 60_000) return new Response("too old", { status: 401 });
  // A change of status that can start work: to Todo (a go), or to Done or Canceled (a blocker lifted). The moves
  // to In Progress and In Review come from the pipelines themselves: no need to start the launcher for them.
  const state = event.data?.state;
  if (event.type !== "Issue" || event.action !== "update" || !event.updatedFrom?.stateId ||
    !["unstarted", "completed", "canceled"].includes(state?.type)) {
    return new Response("ignored");
  }
  // Without a Linear key, every move to Done or Canceled starts the launcher.
  const key = env.LINEAR_API_KEY;
  if (state.type !== "unstarted" && key && !(await unblocks(event.data.id, key, env, call))) {
    return new Response("ignored: unblocks nothing");
  }
  // For the name of the run only: the factory reads everything again.
  const why = `${event.data.identifier ?? "an issue"} ${state.name ?? state.type}`.slice(0, 80);
  const answer = await call(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/factory.yml/dispatches`,
    {
      method: "POST",
      headers: github(env),
      body: JSON.stringify({ ref: env.GITHUB_REF || "main", inputs: { why } }),
    },
  );
  // Not 200: Linear delivers again later.
  return answer.ok ? new Response("factory started") : new Response(`GitHub: ${answer.status}`, { status: 502 });
}
