// [spec:hfst:def:javascript.packages+3]
/**
 * `@divvun/hfst`: Divvun HFST for JavaScript. It loads optimized-lookup
 * transducers, pmatch containers and DHFST spellers and runs lookup,
 * tokenisation and DHFST acceptor lookup, in browsers, Web Workers, Deno, Node
 * and Bun. Lookup comes in two kinds: `Transducer.lookup` gives hfst's
 * results, and `OptimisedTransducer.lookup` divvunspell's. It replaces
 * `hfst-js` for reading and looking up transducers, and does not compile,
 * write or transform them: `@divvun/hfst/compile` does, from a module of its
 * own that this entry point never loads.
 *
 * @module
 */
import { core } from "./binding.js";
import { dhfstReader } from "./dhfst.js";
import { optimisedTransducerReader } from "./optimised.js";
import { tokeniserReader } from "./tokenise.js";
import { transducerReaders } from "./transducer.js";
// [spec:hfst:req:javascript.typed-surface+1]
// This module declares the whole public API. Results are plain values, and
// js/build.mjs fails a build whose declarations use any.
/**
 * Loads and starts the package's WebAssembly module. Call it once and wait
 * for it before anything else. With no argument it loads the `.wasm` file
 * that ships beside the package. Calling it again returns the same promise.
 */
export function init(source) {
    return core.init(source);
}
// [spec:hfst:req:javascript.version]
/**
 * The package's version. It is versioned on its own, apart from the hfst
 * library inside it.
 */
export function version() {
    return core.call((glue) => glue.version());
}
/**
 * Sends the library's log events to `logger`. `null` puts back the default,
 * which writes each event to the console method for its level.
 */
export function setLogger(logger) {
    core.setLogger(logger);
}
/**
 * Logs events at `level` and the more severe levels; `off` logs nothing.
 * The default is `warn`. The module never sends the levels below it.
 */
export function setLogLevel(level) {
    core.setLogLevel(level);
}
export const { readTransducers, readTransducer } = transducerReaders(core);
export const { readOptimisedTransducer } = optimisedTransducerReader(core);
export const { readTokeniser } = tokeniserReader(core);
export const { readDhfst } = dhfstReader(core);
export { Transducer } from "./transducer.js";
export { OptimisedTransducer } from "./optimised.js";
export { Tokeniser } from "./tokenise.js";
export { DhfstAcceptor, DhfstErrorModel } from "./dhfst.js";
export { HfstError } from "./errors.js";
