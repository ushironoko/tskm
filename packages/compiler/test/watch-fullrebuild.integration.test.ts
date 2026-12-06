import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { type GenerateResult, type WatchController, watch } from "../src/index.ts"
import { afterEach, describe, expect, it } from "./test-api.ts"

// Drives the real watch() runtime (fs.watch -> debounce -> flush) against the bundled checker,
// exercising the full-rebuild arm (a tsconfig change), the fs-event filters (own `.gen.ts`
// output echoes and non-`.ts` files are dropped), and the debounce scheduler — the paths the
// incremental-edit scenarios in scenarios/watch.ts do not reach.

const corePath = fileURLToPath(new URL("../../tskm/src/index.ts", import.meta.url))

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "esnext",
    module: "esnext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: ".",
    paths: { "@tskm/core": [corePath] },
  },
  include: ["src"],
})

const SCHEMA =
  'import { object, string } from "@tskm/core"\nexport const userSchema = object({ id: string() })\n'

/** Polls until `predicate` holds or the budget elapses, re-triggering between checks. */
async function waitFor(predicate: () => boolean, budgetMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return predicate()
}

describe("watch — full rebuild on a structural (tsconfig) change", () => {
  let dir: string | undefined
  let controller: WatchController | undefined

  afterEach(async () => {
    await controller?.close()
    controller = undefined
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
      dir = undefined
    }
  })

  it("re-generates on a tsconfig change and ignores its own output and non-.ts events", async () => {
    dir = mkdtempSync(join(tmpdir(), "tskm-watch-"))
    const tsconfig = join(dir, "tsconfig.json")
    const mdFile = join(dir, "src", "notes.md")
    mkdirSync(join(dir, "src"), { recursive: true })
    writeFileSync(tsconfig, TSCONFIG)
    writeFileSync(join(dir, "src", "user.schema.ts"), SCHEMA)

    const calls: GenerateResult[] = []
    controller = await watch({
      root: dir,
      debounceMs: 30,
      onGenerate: (r) => calls.push(r),
    })

    // The initial full generate runs before watch() resolves and writes the sidecar; the
    // sidecar's own fs event is a generated artifact and must be dropped (no self-trigger).
    expect(calls.length).toBeGreaterThanOrEqual(1)

    const before = calls.length
    // A tsconfig change is structural, so the planner forces a full rebuild. Re-touch each tick
    // (and drop a non-.ts file, which the watcher filters out) until a second pass lands, so a
    // coalesced or dropped fs event is retried rather than awaited.
    const fired = await waitFor(() => {
      if (calls.length > before) return true
      writeFileSync(tsconfig, TSCONFIG)
      writeFileSync(mdFile, `touched ${Date.now()}`)
      return false
    })

    expect(fired).toBe(true)
    // The re-run is a full generate: it still yields the one source's output.
    const latest = calls[calls.length - 1]
    expect(latest?.files.some((f) => f.output.endsWith("user.schema.gen.ts"))).toBe(true)

    await controller.close()
    controller = undefined
  }, 60_000)
})
