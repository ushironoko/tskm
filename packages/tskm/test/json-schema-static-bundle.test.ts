import { describe, expect, it } from "bun:test"
import {
  type BundleMeasure,
  measureStaticJsonSchemaBundles,
  renderSizeReport,
} from "../../../bench/json-schema-static-size.ts"

describe("static JSON Schema bundle", () => {
  it("does not include the runtime walker after esbuild minify", async () => {
    const rows = await measureStaticJsonSchemaBundles()
    const staticRows = rows.filter((row) => row.label.endsWith("static"))
    const runtimeRows = rows.filter((row) => row.label.endsWith("runtime"))
    expect(staticRows.length).toBeGreaterThan(0)
    expect(runtimeRows.length).toBeGreaterThan(0)
    for (const row of staticRows) {
      expect(row.containsConvert).toBe(false)
    }
    for (const row of runtimeRows) {
      expect(row.containsConvert).toBe(true)
      const matching = staticRows.find(
        (item) => item.label.split(" ")[0] === row.label.split(" ")[0],
      )
      if (matching) {
        expect(matching.gzipBytes).toBeLessThan(row.gzipBytes)
      }
    }
  }, 30_000)
})

describe("renderSizeReport", () => {
  const rows: BundleMeasure[] = [
    { label: "source static", minifyBytes: 100, gzipBytes: 80, containsConvert: false },
    { label: "source runtime", minifyBytes: 300, gzipBytes: 200, containsConvert: true },
  ]

  it("renders a table row per measure and marks which bundle carries the walker", () => {
    const report = renderSizeReport(rows)
    expect(report).toContain("| entry | minify bytes | gzip bytes | contains `convert.ts` |")
    // The static row reports no walker; the runtime row reports it — the whole point of the bench.
    expect(report).toContain("| source static | 100 | 80 | no |")
    expect(report).toContain("| source runtime | 300 | 200 | yes |")
  })

  it("reports the runtime−static gzip delta when both source rows are present", () => {
    // 200 (runtime) − 80 (static) = 120 bytes of walker weight.
    expect(renderSizeReport(rows)).toContain("Source gzip delta (runtime − static): 120 bytes.")
  })

  it("omits the delta line when a source row is missing", () => {
    // With only a dist row, the source pair cannot be found, so the delta is undefined and the
    // report must not fabricate one.
    const report = renderSizeReport([
      { label: "dist static", minifyBytes: 10, gzipBytes: 8, containsConvert: false },
    ])
    expect(report).toContain("| dist static | 10 | 8 | no |")
    expect(report).not.toContain("Source gzip delta")
  })
})
