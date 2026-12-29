import { HfstError } from "./errors.js";
/**
 * The results in the JSON text the glue hands back for one lookup, from
 * either lookup. JSON has no number for a weight that is not finite, so the
 * glue writes such a weight as its name, a string `Number` reads back.
 */
export function decodeResults(text) {
    const results = JSON.parse(text);
    for (const result of results) {
        const weight = result.weight;
        if (typeof weight === "string")
            result.weight = Number(weight);
    }
    return results;
}
/** The largest result limit the glue takes; more than any lookup can find. */
const MAX_LIMIT = 0xffffffff;
/**
 * Checks what a caller passed to `lookup` and turns it into the glue's
 * arguments. Anything it cannot use throws `invalid-argument`, before the
 * module is entered.
 */
export function lookupArgs(input, options) {
    if (typeof input !== "string") {
        throw new HfstError("invalid-argument", `lookup takes the input as a string, not ${typeof input}`);
    }
    if (options === undefined)
        return [input, undefined, undefined];
    if (typeof options !== "object" || options === null) {
        throw new HfstError("invalid-argument", "lookup takes its options as an object");
    }
    const limit = Reflect.get(options, "limit");
    const timeLimitMs = Reflect.get(options, "timeLimitMs");
    if (limit !== undefined && !(typeof limit === "number" && Number.isInteger(limit) && limit >= 0)) {
        throw new HfstError("invalid-argument", `a lookup limit is an integer 0 or more, not ${String(limit)}`);
    }
    if (timeLimitMs !== undefined &&
        !(typeof timeLimitMs === "number" && Number.isFinite(timeLimitMs) && timeLimitMs >= 0)) {
        throw new HfstError("invalid-argument", `a lookup time limit is a finite number of milliseconds, 0 or more, not ${String(timeLimitMs)}`);
    }
    return [input, limit === undefined ? undefined : Math.min(limit, MAX_LIMIT), timeLimitMs];
}
