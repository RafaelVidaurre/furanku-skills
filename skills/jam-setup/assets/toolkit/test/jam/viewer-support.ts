// The overmaind viewer as a person uses it: open it on a project and answer a review it draws.
import { spawn } from "node:child_process"
import { after } from "node:test"

/** Start `jam pipeline viewer` on a free port; it stops when the test file ends. */
export const openViewer = (executable: string, root: string, env: NodeJS.ProcessEnv): Promise<URL> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [executable, "pipeline", "viewer", "--port", "0", "--json"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] })
    after(() => child.kill())
    let out = ""
    child.stdout.on("data", (data) => {
      out += data
      if (out.includes("\n")) resolve(new URL(JSON.parse(out.split("\n")[0]!).url))
    })
    child.on("exit", (code) => reject(new Error(`viewer exited ${code}: ${out}`)))
  })

type ReviewItem = { id: string; label: string; record: string; mediaType: string; url: string }
type Visit = { n: number; step: string; ended: string | null; decision?: { asked: string; review?: { label: string; items: ReviewItem[] } } }

/** The review a run is waiting on, as the viewer draws it. */
export const openReview = async (base: URL, root: string) => {
  const body = await (await fetch(new URL("/api/runs/" + root, base))).json() as { runs: { id: string; visits: Visit[] }[] }
  for (const run of body.runs) {
    const visit = run.visits.find((candidate) => !candidate.ended && candidate.decision?.review)
    if (visit) return { run: run.id, n: visit.n, asked: visit.decision!.asked, review: visit.decision!.review! }
  }
  throw new Error(`run ${root} waits on no review`)
}

/** Answer that review as the person: a verdict (and comment) for each item, and optional words. */
export const answerReview = async (base: URL, root: string, judge: (item: ReviewItem) => { verdict: string; comment?: string }, words?: string) => {
  const open = await openReview(base, root)
  const token = /name="overmaind-token" content="([^"]+)"/.exec(await (await fetch(base)).text())![1]!
  const response = await fetch(new URL(`/api/runs/${open.run}/visits/${open.n}/answer`, base), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Overmaind-Token": token },
    body: JSON.stringify({ review: { items: open.review.items.map((item) => ({ id: item.id, ...judge(item) })) }, ...(words ? { words } : {}), asked: open.asked })
  })
  return { status: response.status, body: await response.json() as Record<string, unknown>, review: open.review }
}
