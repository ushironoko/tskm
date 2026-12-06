import { object, string } from "@tskm/core"

// A normal export so the file has a resolvable target (resolved.length > 0) and the
// static-JSON path runs at all.
export const okSchema = object({ id: string() })

// A tskm schema exported under a string name that is NOT a valid JS identifier.
// Its static document would need a `const <name>JsonSchema` whose name cannot be
// written, so staticJsonSchemaForSidecar must refuse it with an error instead of
// emitting invalid code.
const hidden = object({ id: string() })

export { hidden as "not an identifier" }
