import { HfstError } from "./errors.js";
import { Handle } from "./handle.js";
// [spec:hfst:req:javascript.tokenise]
/**
 * The formats `format` prints, under the names of the `hfst tokenise`
 * options that choose them. They do not change between releases.
 *
 * - `segment`: one token per line (`--segment`, the default).
 * - `space-separated`: tokens separated by spaces (`--space-separated`).
 * - `xerox`: each reading with its surface and weight (`--xerox`).
 * - `cg`: Constraint Grammar cohorts (`--cg`).
 * - `finnpos`: FinnPos input (`--finnpos`).
 * - `giella-cg`: the Constraint Grammar form Giella grammars read (`--giella-cg`).
 * - `conllu`: CoNLL-U (`--conllu`).
 * - `visl`: VISL CG-3 (`--visl`).
 */
const TOKENISE_FORMATS = [
    "segment",
    "space-separated",
    "xerox",
    "cg",
    "finnpos",
    "giella-cg",
    "conllu",
    "visl",
];
export function checkText(text, what) {
    if (typeof text !== "string") {
        throw new HfstError("invalid-argument", `${what} takes the text as a string`);
    }
}
let wrap;
// [spec:hfst:req:javascript.tokenise]
/**
 * A tokeniser loaded from a pmatch container, as `hfst tokenise` loads one.
 * It owns module memory: call `free()` when done with it, or declare it with
 * `using`.
 */
export class Tokeniser extends Handle {
    constructor(core, glue) {
        super(core, glue);
    }
    static {
        wrap = (core, glue) => new Tokeniser(core, glue);
    }
    /**
     * The tokens the tokeniser finds in `text`, in text order, matching the
     * whole text as one input. `hfst tokenise` takes each paragraph as one
     * input, so for text with no blank line these are the cohorts
     * `hfst tokenise --cg --print-weights` prints, given the same options.
     * Option values the command line would turn down throw `invalid-argument`.
     */
    tokenise(text, options = {}) {
        checkText(text, "tokenise");
        return this.use((glue) => glue.tokenise(text, options));
    }
    /**
     * Exactly what `hfst tokenise` prints in `format` when `text` is its
     * standard input, given the flags `options` stand for.
     */
    format(text, format, options = {}) {
        checkText(text, "format");
        if (!TOKENISE_FORMATS.includes(format)) {
            throw new HfstError("invalid-argument", `there is no tokenise format called ${String(format)}; the formats are ${TOKENISE_FORMATS.join(", ")}`);
        }
        return this.use((glue) => glue.format(text, format, options));
    }
}
/** The {@link TokeniserReader} that loads into the module instance `core`. */
export function tokeniserReader(core) {
    return {
        readTokeniser: (bytes) => {
            if (!(bytes instanceof Uint8Array)) {
                throw new HfstError("invalid-argument", "a tokeniser loads from the container's bytes, as a Uint8Array");
            }
            return core.call((glue) => wrap(core, glue.readTokeniser(bytes)));
        },
    };
}
