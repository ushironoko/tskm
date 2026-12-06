import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveConfig } from "../src/config.ts"
import { generate } from "../src/index.ts"
import { createSession } from "../src/session.ts"
import { afterEach, describe, expect, it } from "./test-api.ts"
import { withTestTsgo } from "./tsgo-test-executable.ts"

// These pin the `jsonSchema.emit: "standard"` branch of staticJsonSchemaForSidecar in
// session.ts: the inplace guard, the worker-load diagnostic, per-export approximation
// warnings, and the refusal of a non-identifier export name.

const fixtureRoot = fileURLToPath(new URL("./fixtures/session-static", import.meta.url))
const srcFile = (name: string) =>
  fileURLToPath(new URL(`./fixtures/session-static/src/${name}`, import.meta.url))

const artifacts = [
  srcFile("throws.schema.gen.ts"),
  srcFile("throws.schema.tskm-query.ts"),
  srcFile("weirdname.schema.gen.ts"),
  srcFile("weirdname.schema.tskm-query.ts"),
  srcFile("approx-date.schema.gen.ts"),
  srcFile("approx-date.schema.tskm-query.ts"),
]

afterEach(() => {
  for (const file of artifacts) {
    if (existsSync(file)) rmSync(file)
  }
})

describe("session static JSON Schema (jsonSchema.emit standard) — sidecar path", () => {
  it("surfaces the worker-load failure as both a diagnostic and an error, still writing the types", async () => {
    const result = await generate({
      root: fixtureRoot,
      config: withTestTsgo({
        include: ["src/throws.schema.ts"],
        jsonSchema: { emit: "standard" },
        worker: { execPath: process.execPath },
      }),
    })

    // The type still resolves statically (the checker never runs the module), so the
    // sidecar is written with the type but no JSON literal.
    expect(result.files).toHaveLength(1)
    const gen = readFileSync(srcFile("throws.schema.gen.ts"), "utf8")
    expect(gen).toContain("export type User =")
    expect(gen).not.toContain("JsonSchema")

    // The load failure is reported on BOTH channels (so `tskm gen` exits 1).
    const loadError = result.errors?.find((line) => line.includes("boom"))
    expect(loadError).toBeDefined()
    expect(result.diagnostics.some((line) => line.includes("boom"))).toBe(true)
  }, 60_000)

  it("warns per export when a static document is only emitted via an approximation", async () => {
    const result = await generate({
      root: fixtureRoot,
      config: withTestTsgo({
        include: ["src/approx-date.schema.ts"],
        jsonSchema: { emit: "standard", approximate: ["date"] },
        worker: { execPath: process.execPath },
      }),
    })

    expect(result.files).toHaveLength(1)
    // The document is emitted (approximation applied), so there is no error.
    expect(result.errors).toBeUndefined()
    const gen = readFileSync(srcFile("approx-date.schema.gen.ts"), "utf8")
    expect(gen).toContain("export const eventSchemaJsonSchema = ")
    expect(gen).toContain('"date-time"')

    // The approximation is surfaced as a per-export warning, prefixed with the source.
    const warning = result.diagnostics.find(
      (line) => line.includes("approximated date") && line.includes("when"),
    )
    expect(warning).toBeDefined()
    expect(warning).toContain("approx-date.schema.ts")
  }, 60_000)

  it("refuses a static document for an export whose name is not an identifier", async () => {
    const result = await generate({
      root: fixtureRoot,
      config: withTestTsgo({
        include: ["src/weirdname.schema.ts"],
        jsonSchema: { emit: "standard" },
        worker: { execPath: process.execPath },
      }),
    })

    // The valid export still emits its type and its JSON literal.
    expect(result.files).toHaveLength(1)
    const gen = readFileSync(srcFile("weirdname.schema.gen.ts"), "utf8")
    expect(gen).toContain("export const okSchemaJsonSchema = ")

    // The string-named export is refused with an error on both channels; no invalid
    // `const` is written for it.
    const refusal = result.errors?.find(
      (line) => line.includes("not an identifier") && line.includes("not emitted"),
    )
    expect(refusal).toBeDefined()
    expect(result.diagnostics).toEqual(expect.arrayContaining([refusal as string]))
  }, 60_000)
})

// ---- inplace mode -----------------------------------------------------------------------

const tskmCore = fileURLToPath(new URL("../../tskm/src/index.ts", import.meta.url))

function makeInplaceProject(initial: string, emitStandard: boolean) {
  const root = mkdtempSync(join(tmpdir(), "tskm-static-inplace-"))
  mkdirSync(join(root, "src"))
  writeFileSync(
    join(root, "tsconfig.json"),
    `${JSON.stringify({
      compilerOptions: {
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        paths: { "@tskm/core": [tskmCore] },
      },
      include: ["src"],
    })}\n`,
  )
  const source = join(root, "src", "a.schema.ts")
  writeFileSync(source, initial)
  const config = resolveConfig(
    withTestTsgo({
      mode: "inplace",
      include: ["src/*.schema.ts"],
      tsconfig: "tsconfig.json",
      ...(emitStandard ? { jsonSchema: { emit: "standard" } } : {}),
    }),
    root,
  )
  return { root, source, config }
}

describe("session static JSON Schema — inplace mode", () => {
  it("reports that jsonSchema.emit standard does not write literals in inplace mode", () => {
    const inplaceSchema = `import { object, string, number, type Infer } from "@tskm/core"

export const aSchema = object({ id: string(), size: number() })

export type A = Infer<typeof aSchema>
`
    const project = makeInplaceProject(inplaceSchema, true)
    const session = createSession(project.config)
    try {
      const result = session.generateFile(project.source)
      // The type is still written in place.
      expect(result.file?.mode).toBe("inplace")
      // But a diagnostic (not an error) explains the static literals are not emitted here.
      const note = result.diagnostics.find((line) =>
        line.includes("inplace mode does not emit them"),
      )
      expect(note).toBeDefined()
      expect(note).toContain('jsonSchema.emit "standard"')
      const written = readFileSync(project.source, "utf8")
      expect(written).not.toContain("JsonSchema")
    } finally {
      session.close()
      rmSync(project.root, { recursive: true, force: true })
    }
  })

  it("leaves a stale sentinel region whose source schema no longer exists untouched", () => {
    // The `Ghost` region names `ghostSchema`, which the file no longer declares. The
    // session cannot re-attach a capability from discovery for it (session.ts keeps the
    // placeholder target as-is), so the region simply fails to re-resolve and is left
    // in place while the live `A` alias still generates.
    const staleSchema = `import { object, string, number, type Infer } from "@tskm/core"

export const aSchema = object({ id: string(), size: number() })

export type A = Infer<typeof aSchema>

// @tskm-gen Ghost from ghostSchema #00000000
export type Ghost = {
  gone: string;
}
// @tskm-end Ghost
`
    const project = makeInplaceProject(staleSchema, false)
    const session = createSession(project.config)
    try {
      const result = session.generateFile(project.source)
      // The live alias is generated...
      expect(result.file?.typeNames).toContain("A")
      // ...and does not crash on the orphaned region.
      const written = readFileSync(project.source, "utf8")
      // The stale region is preserved verbatim (never silently dropped or rewritten).
      expect(written).toContain("// @tskm-gen Ghost from ghostSchema #00000000")
      expect(written).toContain("// @tskm-end Ghost")
    } finally {
      session.close()
      rmSync(project.root, { recursive: true, force: true })
    }
  })
})
