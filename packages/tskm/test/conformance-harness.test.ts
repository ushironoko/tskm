import { describe, expect, it } from "bun:test"
import type { StandardSchemaV1 } from "../src/types/standard.ts"
import { assertStandardSchemaConformance } from "./conformance-harness.ts"

// The conformance harness is the enforced form of the Standard Schema contract: every
// per-primitive issue runs its schema through it (standard-contract.test.ts). These tests
// guard the harness itself — a harness that silently accepted a contract violation would let
// a real leak through — by feeding it deliberately non-conforming fake Standard Schemas and
// asserting that each guard fires. The real tskm schemas never reach these throw branches
// because they conform, so they are only reachable with a hand-built violator.

// Builds a minimal fake Standard Schema whose validate() returns the given results. `types` is
// attached only when provided, matching how a foreign schema may expose a runtime types object.
function fakeSchema(opts: {
  valid?: unknown
  reject?: StandardSchemaV1.Result<unknown>
  accept?: StandardSchemaV1.Result<unknown>
  types?: unknown
}): StandardSchemaV1 {
  const standard: Record<string, unknown> = {
    version: 1,
    vendor: "test-violator",
    validate: (value: unknown): StandardSchemaV1.Result<unknown> => {
      if (value === opts.valid) return opts.accept ?? { value }
      return opts.reject ?? { issues: [{ message: "rejected" }] }
    },
  }
  if ("types" in opts) standard.types = opts.types
  return { "~standard": standard } as unknown as StandardSchemaV1
}

describe("assertStandardSchemaConformance — guard branches", () => {
  it("checks a foreign runtime `types` object and accepts a bare PropertyKey path segment", async () => {
    // `types` present (line: the std.types branch) with the required input/output keys, and a
    // failure whose path is a bare string segment (the non-object assertPathSegment branch).
    const schema = fakeSchema({
      valid: "ok",
      accept: { value: "ok" },
      reject: { issues: [{ message: "bad", path: ["field"] }] },
      types: { input: undefined, output: undefined },
    })

    await assertStandardSchemaConformance({
      name: "foreign-with-types",
      schema,
      async: false,
      valid: "ok",
      invalid: 1,
    })
  })

  it("rejects a path segment object that is not a { key } PathSegment", async () => {
    const schema = fakeSchema({ reject: { issues: [{ message: "bad", path: [{} as never] }] } })

    await expect(
      assertStandardSchemaConformance({ name: "no-key", schema, async: false, invalid: 1 }),
    ).rejects.toThrow("Standard Schema path segment is not a { key } PathSegment")
  })

  it("rejects a path segment whose key is not a PropertyKey", async () => {
    const schema = fakeSchema({
      reject: { issues: [{ message: "bad", path: [{ key: {} as never }] }] },
    })

    await expect(
      assertStandardSchemaConformance({ name: "bad-key", schema, async: false, invalid: 1 }),
    ).rejects.toThrow("Standard Schema path segment key is not a PropertyKey")
  })

  it("rejects a success result that carries an unexpected key beyond value/issues", async () => {
    const schema = fakeSchema({
      valid: "ok",
      accept: { value: "ok", extra: 1 } as never,
    })

    await expect(
      assertStandardSchemaConformance({ name: "extra-key", schema, async: false, valid: "ok" }),
    ).rejects.toThrow('Standard Schema success result carried an unexpected key "extra"')
  })

  it("rejects an `invalid` case whose result does not carry issues", async () => {
    // The schema wrongly accepts the value the case marks invalid: no issues on the result.
    const schema = fakeSchema({ valid: "x", accept: { value: "x" } })

    await expect(
      assertStandardSchemaConformance({
        name: "accepts-the-invalid",
        schema,
        async: false,
        invalid: "x",
      }),
    ).rejects.toThrow("expected a failure result carrying issues")
  })
})
