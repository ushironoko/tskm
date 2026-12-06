import { object, string } from "@tskm/core"

// The type resolves statically (the checker never executes the module), but the
// static JSON Schema worker imports the module at runtime, where this top-level
// throw aborts the load. staticJsonSchemaForSidecar must surface the worker's
// load diagnostic as BOTH a diagnostic and an error, while the types still emit.
export const userSchema = object({ name: string() })

throw new Error("boom: this module cannot be imported at runtime")
