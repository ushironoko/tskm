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
  const measure = (over: Partial<BundleMeasure> & Pick<BundleMeasure, "label">): BundleMeasure => ({
    minifyBytes: 0,
    gzipBytes: 0,
    containsConvert: false,
    ...over,
  })

  it("renders one table row per measure and the source gzip delta", () => {
    const report = renderSizeReport([
      measure({ label: "source static", minifyBytes: 100, gzipBytes: 60, containsConvert: false }),
      measure({ label: "source runtime", minifyBytes: 200, gzipBytes: 90, containsConvert: true }),
    ])

    expect(report).toContain("| entry | minify bytes | gzip bytes | contains `convert.ts` |")
    expect(report).toContain("| source static | 100 | 60 | no |")
    expect(report).toContain("| source runtime | 200 | 90 | yes |")
    // runtime gzip (90) − static gzip (60) = 30.
    expect(report).toContain("Source gzip delta (runtime − static): 30 bytes.")
  })

  it("omits the delta line when the source static/runtime pair is absent", () => {
    const report = renderSizeReport([
      measure({ label: "dist static", minifyBytes: 50, gzipBytes: 40, containsConvert: false }),
    ])

    expect(report).toContain("| dist static | 50 | 40 | no |")
    expect(report).not.toContain("Source gzip delta")
  })
})
