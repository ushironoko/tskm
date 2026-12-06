import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { discoverSchemas } from "../src/discovery.ts"
import { resolveSchemas } from "../src/resolve.ts"
import { createTsgoClient, resolveTsgoExecutable, type TsgoClient } from "../src/tsgo-client.ts"
import { afterAll, describe, expect, it } from "./test-api.ts"
import { testTsgoExecutable } from "./tsgo-test-executable.ts"

// Resolver diagnostics against the REAL checker. These edge paths only fire when
// the `~standard` probe actually runs on a crafted zod fixture, so a stub cannot
// reach them. The tmp project lives UNDER the worktree so the checker resolves
// `zod` through packages/compiler/node_modules (walking up) and `@tskm/core`
// through the tsconfig `paths` entry below; afterAll removes it.

const here = dirname(fileURLToPath(import.meta.url))
const coreAbs = join(here, "..", "..", "tskm", "src", "index.ts")
const tmpRoot = mkdtempSync(join(here, "resolve-diagnostics-tmp-"))

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "es2022",
    module: "esnext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    paths: { "@tskm/core": [coreAbs] },
  },
  include: ["**/*.ts"],
})

const SCHEMA_SOURCES = ["@tskm/core", "zod"]

let fixtureSeq = 0

/** Writes one fixture module + tsconfig into a fresh subdir and opens a client over it. */
function openFixture(source: string): { file: string; client: TsgoClient } {
  const dir = join(tmpRoot, `fx${fixtureSeq++}`)
  mkdirSync(dir, { recursive: true })
  const tsconfig = join(dir, "tsconfig.json")
  writeFileSync(tsconfig, TSCONFIG)
  const file = join(dir, "schema.ts")
  writeFileSync(file, source)
  const client = createTsgoClient({
    cwd: dir,
    tsconfigPath: tsconfig,
    executable: resolveTsgoExecutable(testTsgoExecutable()),
  })
  return { file, client }
}

describe("resolveSchemas — Standard Schema diagnostics (real tsgo)", () => {
  it("reports when a vendor's exports contain NO Standard Schema values", () => {
    // `parsedValue` is a syntactic candidate (rooted at the tracked `z` import) but
    // resolves to `string`, so the `~standard` guard rejects it. With no confirmed
    // zod schema in the file, the vendor tally is seen>0/confirmed==0 — exactly the
    // "library may predate Standard Schema" diagnostic (resolve.ts 281-287).
    const source = `import { z } from "zod"\nexport const parsedValue = z.string().parse("hi")\n`
    const { file, client } = openFixture(source)
    try {
      const { schemas } = discoverSchemas(file, source, { schemaSources: SCHEMA_SOURCES })
      expect(schemas.map((s) => s.name)).toEqual(["parsedValue"])
      expect(schemas[0]?.capability.vendorHint).toBe("zod")

      const result = resolveSchemas(client, file, schemas)
      // The guarded non-schema is dropped: nothing resolved…
      expect(result.resolved).toEqual([])
      // …and the single diagnostic names the vendor and the version remedy.
      expect(result.diagnostics).toHaveLength(1)
      expect(result.diagnostics[0]).toContain(
        'no Standard Schema values found among the "zod" exports',
      )
      expect(result.diagnostics[0]).toContain("may predate Standard Schema support")
      expect(result.diagnostics[0]).toContain(file)
    } finally {
      client.close()
    }
  }, 60_000)

  it("skips a standard schema whose output collapses to any, with the recursive hint", () => {
    // `z.any()` confirms the guard (it IS a Standard Schema) but its inferred output
    // is `any`, which the R6 failure-flag guard rejects. Because the schema is a
    // `standard` source with no captured self-annotation, the diagnostic carries the
    // recursive self-type hint (resolve.ts 233-243, incl. the 238-239 hint branch).
    const source = `import { z } from "zod"\nexport const anySchema = z.any()\n`
    const { file, client } = openFixture(source)
    try {
      const { schemas } = discoverSchemas(file, source, { schemaSources: SCHEMA_SOURCES })
      expect(schemas.map((s) => s.name)).toEqual(["anySchema"])

      const result = resolveSchemas(client, file, schemas)
      expect(result.resolved).toEqual([])
      expect(result.diagnostics).toHaveLength(1)
      expect(result.diagnostics[0]).toContain('could not resolve a concrete type for "anySchema"')
      // flags=1 is the Any bit of FAILURE_TYPE_FLAGS.
      expect(result.diagnostics[0]).toContain("flags=1")
      expect(result.diagnostics[0]).toContain(
        "If the schema is recursive, add an explicit self type annotation",
      )
      expect(result.diagnostics[0]).toContain("Existing output left untouched")
    } finally {
      client.close()
    }
  }, 60_000)
})
