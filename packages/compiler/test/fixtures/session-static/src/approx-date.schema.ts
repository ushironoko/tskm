import { date, object, string } from "@tskm/core"

// `date()` has no JSON Schema representation. With "date" in jsonSchema.approximate
// the static document is still emitted (date-time string), and the approximation is
// surfaced as a per-export warning threaded through staticJsonSchemaForSidecar.
export const eventSchema = object({ id: string(), when: date() })
