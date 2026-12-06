import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { main } from "../src/cli-core.ts"
import { afterEach, describe, expect, it } from "./test-api.ts"
import { testTsgoExecutable } from "./tsgo-test-executable.ts"

// Drives the real `gen` / `json-schema` command paths in cli-core's `main()` end to end
// (real tsgo for gen, the real isolated worker subprocess for json-schema), exercising
// `runGen` / `runJsonSchema` and the command-routing arms that the unit tests can't reach.
const fixtureRoot = fileURLToPath(new URL("./fixtures/basic", import.meta.url))
const sidecar = fileURLToPath(
  new URL("./fixtures/basic/src/account.schema.gen.ts", import.meta.url),
)
const queryGlob = fileURLToPath(
  new URL("./fixtures/basic/src/account.schema.tskm-query.ts", import.meta.url),
)
const jsonOutput = fileURLToPath(
  new URL("./fixtures/basic/src/account.schema.json", import.meta.url),
)
// main() -> generate() loads tskm.config.* from the fixture. The CLI has no
// executable flag, so the override is passed through the existing config field.
const tsgoConfig = fileURLToPath(new URL("./fixtures/basic/tskm.config.mjs", import.meta.url))
let wroteTsgoOverride = false

function writeTsgoOverride(): void {
  const executable = testTsgoExecutable()
  if (!executable) return
  writeFileSync(tsgoConfig, `export default { executable: ${JSON.stringify(executable)} }\n`)
  wroteTsgoOverride = true
}

type Writer = (chunk: Uint8Array | string) => boolean

describe("cli-core main() — real command execution", () => {
  const savedArgv = process.argv
  const savedExitCode = process.exitCode
  const savedStdoutWrite = process.stdout.write.bind(process.stdout)
  const savedStderrWrite = process.stderr.write.bind(process.stderr)

  let stdout = ""
  let stderr = ""

  const install = (argv: ReadonlyArray<string>): void => {
    stdout = ""
    stderr = ""
    process.argv = ["bun", "cli", ...argv]
    process.exitCode = 0
    process.stdout.write = ((chunk: Uint8Array | string) => {
      stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
      return true
    }) as Writer
    process.stderr.write = ((chunk: Uint8Array | string) => {
      stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
      return true
    }) as Writer
  }

  afterEach(() => {
    process.argv = savedArgv
    process.exitCode = savedExitCode ?? 0
    process.stdout.write = savedStdoutWrite as Writer
    process.stderr.write = savedStderrWrite as Writer
    for (const f of [sidecar, queryGlob, jsonOutput]) {
      if (existsSync(f)) rmSync(f)
    }
    if (wroteTsgoOverride && existsSync(tsgoConfig)) rmSync(tsgoConfig)
    wroteTsgoOverride = false
  })

  it("`gen` materializes a sidecar and reports the written file with its type names", async () => {
    writeTsgoOverride()
    install(["gen", "--root", fixtureRoot])
    await main()

    // The sidecar landed and `runGen` announced it on stdout with the expanded type names.
    expect(existsSync(sidecar)).toBe(true)
    expect(stdout).toContain("tskm: wrote")
    expect(stdout).toContain("account.schema.gen.ts")
    expect(stdout).toContain("Account")
    expect(stdout).toContain("Tag")
    // A clean fixture resolves without diagnostics, so nothing is written to stderr.
    expect(stderr).toBe("")
    // The transient query glob is cleaned up by the pipeline, not left behind.
    expect(existsSync(queryGlob)).toBe(false)
    expect(process.exitCode).toBe(0)
  }, 60_000)

  it("`json-schema` emits a schema file and reports the written file with its schema names", async () => {
    // The fixture's transform is not representable: the file opts into its approximation.
    install([
      "json-schema",
      "--root",
      fixtureRoot,
      "--exec",
      process.execPath,
      "--approximate",
      "transform",
    ])
    await main()

    expect(existsSync(jsonOutput)).toBe(true)
    expect(stdout).toContain("tskm: wrote")
    expect(stdout).toContain("account.schema.json")
    expect(stdout).toContain("accountSchema")
    expect(process.exitCode).toBe(0)
  }, 60_000)

  it("`json-schema` fails closed by default: exit 1, the path and option are printed, no file is written", async () => {
    install(["json-schema", "--root", fixtureRoot, "--exec", process.execPath])
    await main()

    expect(existsSync(jsonOutput)).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(stderr).toContain("accountSchema.nameLength")
    expect(stderr).toContain('cannot convert pipe item "transform" to JSON Schema output')
    expect(stderr).toContain("--approximate transform")
    expect(stderr).toContain("json-schema failed with 1 error(s)")
    expect(stdout).toContain("tskm: no JSON Schema generated.")
  }, 60_000)

  it("`json-schema` rejects an unknown --approximate name before running anything", async () => {
    install(["json-schema", "--root", fixtureRoot, "--approximate", "bigint,Date"])
    await expect(main()).rejects.toThrow('--approximate has unknown value "Date"')
    expect(existsSync(jsonOutput)).toBe(false)
  })

  it("`json-schema` refuses non-finite numbers by default (exit 1), and --approximate nonfinite writes them", async () => {
    const limitsRoot = fileURLToPath(new URL("./fixtures/json-nonfinite", import.meta.url))
    const limitsOutput = fileURLToPath(
      new URL("./fixtures/json-nonfinite/src/limits.schema.json", import.meta.url),
    )
    try {
      install(["json-schema", "--root", limitsRoot, "--exec", process.execPath])
      await main()
      expect(existsSync(limitsOutput)).toBe(false)
      expect(process.exitCode).toBe(1)
      expect(stderr).toContain('limitsSchema.cap: cannot convert schema type "literal"')
      expect(stderr).toContain("Infinity has no JSON representation")
      expect(stderr).toContain("--approximate nonfinite")
      expect(stderr).toContain("json-schema failed with 3 error(s)")

      install([
        "json-schema",
        "--root",
        limitsRoot,
        "--exec",
        process.execPath,
        "--approximate",
        "nonfinite",
      ])
      await main()
      expect(existsSync(limitsOutput)).toBe(true)
      expect(process.exitCode).toBe(0)
      expect(stdout).toContain("tskm: wrote")
      expect(stdout).toContain("limits.schema.json")
      expect(stderr).toContain("approximated nonfinite as a schema no JSON value matches.")
    } finally {
      rmSync(limitsOutput, { force: true })
    }
  }, 60_000)

  it("`json-schema` deletes a stale output when its source now fails, and says so on stdout", async () => {
    const staleRoot = fileURLToPath(new URL("./fixtures/json-stale", import.meta.url))
    const srcDir = join(staleRoot, "src")
    const source = join(srcDir, "order.schema.ts")
    const output = join(srcDir, "order.schema.json")
    try {
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(
        source,
        `import { object, string } from "@tskm/core"\nexport const orderSchema = object({ id: string() })\n`,
      )
      install(["json-schema", "--root", staleRoot, "--exec", process.execPath])
      await main()
      expect(process.exitCode).toBe(0)
      expect(existsSync(output)).toBe(true)

      writeFileSync(
        source,
        `import { bigint, object } from "@tskm/core"\nexport const orderSchema = object({ amount: bigint() })\n`,
      )
      install(["json-schema", "--root", staleRoot, "--exec", process.execPath])
      await main()
      expect(process.exitCode).toBe(1)
      expect(existsSync(output)).toBe(false)
      expect(stdout).toContain(
        "tskm: removed src/order.schema.json: its source produced no document, so the previous output was deleted.",
      )
      expect(stderr).toContain(
        "json-schema failed with 1 error(s); the affected files were not written.",
      )
    } finally {
      rmSync(srcDir, { recursive: true, force: true })
    }
  }, 60_000)

  it("`gen` reports `no types generated` when the project has no schema sources", async () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), "tskm-gen-empty-"))
    try {
      mkdirSync(join(emptyRoot, "src"), { recursive: true })
      writeFileSync(
        join(emptyRoot, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
      )
      install(["gen", "--root", emptyRoot])
      await main()
      expect(stdout).toContain("tskm: no types generated.")
      expect(process.exitCode).toBe(0)
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it("`gen` with static JSON Schema reports conversion errors on stderr and exits 1", async () => {
    // A bigint has no JSON representation, so `jsonSchema.emit: "standard"` fails to produce a
    // static document for it. gen surfaces the error on stderr, sets exit 1, and still writes
    // the type sidecar (the error is scoped to the JSON Schema literals, not the type).
    const corePath = fileURLToPath(new URL("../../tskm/src/index.ts", import.meta.url))
    const staticRoot = mkdtempSync(join(tmpdir(), "tskm-gen-static-"))
    try {
      mkdirSync(join(staticRoot, "src"), { recursive: true })
      writeFileSync(
        join(staticRoot, "tsconfig.json"),
        JSON.stringify({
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
        }),
      )
      writeFileSync(
        join(staticRoot, "tskm.config.ts"),
        'export default { jsonSchema: { emit: "standard" } }\n',
      )
      writeFileSync(
        join(staticRoot, "src", "money.schema.ts"),
        'import { bigint, object } from "@tskm/core"\nexport const moneySchema = object({ amount: bigint() })\n',
      )
      install(["gen", "--root", staticRoot])
      await main()
      expect(process.exitCode).toBe(1)
      expect(stderr).toContain("tskm: gen failed with")
      expect(stderr).toContain("static JSON Schema error")
    } finally {
      rmSync(staticRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it("`watch` generates once, announces it is watching, and a SIGINT closes the session", async () => {
    const savedOn = process.on.bind(process)
    const savedProcExit = process.exit.bind(process)
    const handlers: Record<string, (() => void) | undefined> = {}
    let exitCalled = -1
    // Capture the signal handlers runWatch installs WITHOUT registering real ones, and
    // neutralize process.exit so the stop path can run inside the test runner.
    process.on = ((event: string, handler: () => void) => {
      if (event === "SIGINT" || event === "SIGTERM") handlers[event] = handler
      return process
    }) as unknown as typeof process.on
    process.exit = ((code?: number) => {
      exitCalled = code ?? 0
    }) as unknown as typeof process.exit

    const waitFor = async (cond: () => boolean, ms = 40_000): Promise<void> => {
      const start = Date.now()
      while (!cond()) {
        if (Date.now() - start > ms) throw new Error("timed out waiting for watch condition")
        await new Promise((r) => setTimeout(r, 20))
      }
    }

    try {
      install(["watch", "--root", fixtureRoot])
      // runWatch awaits a never-settling promise to stay alive, so it never resolves —
      // drive it without awaiting and observe its side effects instead.
      void main()
      await waitFor(() => stdout.includes("watching for changes"))
      // The initial full generate ran through the onGenerate reporter and the sidecar landed.
      expect(existsSync(sidecar)).toBe(true)
      expect(stdout).toContain("account.schema.gen.ts")
      expect(handlers.SIGINT).toBeDefined()
      expect(handlers.SIGTERM).toBeDefined()

      // SIGINT tears down the watcher/session and then exits 0.
      handlers.SIGINT?.()
      await waitFor(() => exitCalled !== -1)
      expect(exitCalled).toBe(0)
    } finally {
      process.on = savedOn
      process.exit = savedProcExit
    }
  }, 60_000)
})
