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
  const measure = (
    label: string,
    minifyBytes: number,
    gzipBytes: number,
    containsConvert: boolean,
  ): BundleMeasure => ({ label, minifyBytes, gzipBytes, containsConvert })

  it("renders a markdown table row per measurement with a yes/no convert column", () => {
    const report = renderSizeReport([
      measure("source static", 1000, 400, false),
      measure("source runtime", 1800, 700, true),
    ])

    expect(report).toContain("| entry | minify bytes | gzip bytes | contains `convert.ts` |")
    expect(report).toContain("| source static | 1000 | 400 | no |")
    expect(report).toContain("| source runtime | 1800 | 700 | yes |")
  })

  it("reports the source gzip delta as runtime minus static when both rows are present", () => {
    const report = renderSizeReport([
      measure("source static", 1000, 400, false),
      measure("source runtime", 1800, 700, true),
    ])

    expect(report).toContain("Source gzip delta (runtime − static): 300 bytes.")
  })

  it("omits the delta line when a source row is missing", () => {
    // With no "source static" row the delta cannot be computed, so the line is left out
    // rather than printed with a placeholder.
    const report = renderSizeReport([measure("dist runtime", 1800, 700, true)])

    expect(report).not.toContain("Source gzip delta")
    expect(report).toContain("| dist runtime | 1800 | 700 | yes |")
  })
})
