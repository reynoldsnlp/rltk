import { HfstError } from "./errors.js";
import { Handle } from "./handle.js";
import { decodeResults, lookupArgs } from "./lookup.js";
// [spec:hfst:req:javascript.load-bytes+2]
/**
 * The transducer types the package reads, under the names
 * `hfst fst2fst --format` gives them. They do not change between releases.
 *
 * - `optimized-lookup-weighted`: HFST's weighted optimized-lookup format
 *   (`HFST_OLW`), which analysers, spellers and pmatch containers use.
 * - `optimized-lookup-unweighted`: the unweighted optimized-lookup format
 *   (`HFST_OL`).
 */
const TRANSDUCER_TYPES = ["optimized-lookup-weighted", "optimized-lookup-unweighted"];
export function isTransducerType(type) {
    return TRANSDUCER_TYPES.includes(type);
}
/** The properties the glue flattens to key, value, key, value, as one frozen object. */
export function transducerProperties(pairs) {
    const object = {};
    for (let i = 0; i + 1 < pairs.length; i += 2) {
        const key = pairs[i];
        const value = pairs[i + 1];
        if (key !== undefined && value !== undefined)
            object[key] = value;
    }
    return Object.freeze(object);
}
let wrap;
/**
 * An optimized-lookup transducer loaded from bytes. Its type, name and
 * properties are read once, when it loads; reading them after `free()` throws
 * `freed`, as any other use does. It owns module memory: call `free()` when
 * done with it, or declare it with `using`.
 */
export class Transducer extends Handle {
    #type;
    #name;
    #properties;
    constructor(core, glue) {
        super(core, glue);
        const type = this.use((g) => g.format());
        if (!isTransducerType(type)) {
            throw new HfstError("internal", `the module sent a transducer of the unknown type ${type}`);
        }
        this.#type = type;
        this.#name = this.use((g) => g.name());
        this.#properties = transducerProperties(this.use((g) => g.propertyPairs()));
    }
    static {
        wrap = (core, glue) => new Transducer(core, glue);
    }
    /** Which optimized-lookup format the transducer is in, weighted or unweighted. */
    get type() {
        return this.use(() => this.#type);
    }
    /** The `name` property of its HFST3 header, or `""` when there is none. */
    get name() {
        return this.use(() => this.#name);
    }
    /**
     * The properties of its HFST3 header, such as a pmatch container's
     * settings. `name` and `type` have their own accessors, and the header's
     * `version` belongs to the stream rather than the transducer, so none of
     * the three is here. A transducer with no header has none.
     */
    get properties() {
        return this.use(() => this.#properties);
    }
    // [spec:hfst:req:javascript.lookup]
    /**
     * Every result the hfst library's optimized lookup finds for `input` within
     * the limits, ordered by weight, lightest first, then by output in code
     * point order, then by symbols. Flag diacritics are obeyed, so a path they
     * block is not a result. Input with no analyses, such as input in symbols
     * the transducer cannot read, gives an empty array; a time limit that runs
     * out gives the results found so far. {@link OptimisedTransducer.lookup}
     * gives divvunspell's results, and its class says where the two differ.
     */
    lookup(input, options) {
        const [text, limit, timeLimitMs] = lookupArgs(input, options);
        return decodeResults(this.use((g) => g.lookup(text, limit, timeLimitMs)));
    }
}
/** {@link TransducerReaders} that load into the module instance `core`. */
export function transducerReaders(core) {
    const readTransducers = (bytes) => {
        if (!(bytes instanceof Uint8Array)) {
            throw new HfstError("invalid-argument", "transducers load from the stream's bytes, as a Uint8Array");
        }
        return core.call((glue) => glue.readTransducers(bytes).map((transducer) => wrap(core, transducer)));
    };
    return {
        readTransducers,
        readTransducer: (bytes) => single(readTransducers(bytes)),
    };
}
/** The one transducer of `all`. When there are more, they are freed and `transducer-count` is thrown. */
function single(all) {
    const [first] = all;
    if (first !== undefined && all.length === 1)
        return first;
    for (const transducer of all)
        transducer.free();
    throw new HfstError("transducer-count", `readTransducer takes exactly one transducer, and the stream holds ${all.length}`);
}
