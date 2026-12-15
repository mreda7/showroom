// Relay from Linear to the factory: a Linear webhook says that an issue changed status, and this starts the
// launcher (factory.yml) of the GitHub repository. Linear cannot call GitHub itself: its webhook sends no token.
// From agentic-engineering-standards (docs/factory.md § Linear relay).

export type Env = {
  LINEAR_WEBHOOK_SECRET: string; // signing secret of the Linear webhook
  GITHUB_TOKEN: string; // fine-grained token, this repository only, Actions: read and write
  GITHUB_REPO: string; // owner/name
  GITHUB_REF?: string; // branch that holds the workflow, main by default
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
  // For the name of the run only: the factory reads everything again.
  const why = `${event.data.identifier ?? "an issue"} ${state.name ?? state.type}`.slice(0, 80);
  const answer = await call(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/factory.yml/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: env.GITHUB_REF || "main", inputs: { why } }),
    },
  );
  // Not 200: Linear delivers again later.
  return answer.ok ? new Response("factory started") : new Response(`GitHub: ${answer.status}`, { status: 502 });
}
