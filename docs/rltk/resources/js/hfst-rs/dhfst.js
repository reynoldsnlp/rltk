import { HfstError } from "./errors.js";
import { Handle } from "./handle.js";
function metadata(glue) {
    return {
        version: glue.version(),
        symbols: Object.freeze(glue.symbols()),
        meta: glue.meta() ?? null,
    };
}
let wrapAcceptor;
let wrapErrorModel;
/**
 * A DHFST acceptor (type 2): a speller's lexicon, loaded and validated as
 * divvunspell loads it. Its metadata is read once, when it loads; reading it
 * after `free()` throws `freed`, as any other use does. It owns module memory:
 * call `free()` when done with it, or declare it with `using`.
 */
export class DhfstAcceptor extends Handle {
    #metadata;
    #info;
    constructor(core, glue) {
        super(core, glue);
        this.#metadata = this.use(metadata);
        this.#info = Object.freeze(this.use((g) => g.info()));
    }
    static {
        wrapAcceptor = (core, glue) => new DhfstAcceptor(core, glue);
    }
    /** Always `acceptor`, which tells this from a {@link DhfstErrorModel}. */
    get type() {
        return this.use(() => "acceptor");
    }
    /** The format version the file declares. */
    get version() {
        return this.use(() => this.#metadata.version);
    }
    /** The symbol names, `@_EPSILON_SYMBOL_@` first. */
    get symbols() {
        return this.use(() => this.#metadata.symbols);
    }
    /** The JSON the writer left in the file's `meta` section, or `null` when it has none. */
    get meta() {
        return this.use(() => this.#metadata.meta);
    }
    /** How the file stores its arcs. */
    get info() {
        return this.use(() => this.#info);
    }
    // [spec:hfst:req:javascript.dhfst+2]
    /**
     * The least weight of a path that accepts `word`, final weight included,
     * or `null` when no path does: what divvunspell's speller finds checking
     * the word as typed against this lexicon alone. The word is read one
     * extended grapheme cluster at a time, each the symbol of the same text or
     * else the lexicon's unknown symbol, so a multicharacter symbol is never
     * read out of several clusters and a symbol only matches text in its own
     * Unicode normalisation form. Epsilon and flag diacritic arcs are walked,
     * and the flags obeyed, as divvunspell does. There is no case folding or
     * suggestion search: those are divvunspell's.
     */
    lookup(word) {
        if (typeof word !== "string") {
            throw new HfstError("invalid-argument", `lookup takes the word as a string, not ${typeof word}`);
        }
        return this.use((g) => g.lookup(word) ?? null);
    }
}
/**
 * A DHFST error model (type 1), loaded and validated as divvunspell loads
 * one. The package offers no suggestion search, so an error model only
 * describes itself. It owns module memory: call `free()` when done with it,
 * or declare it with `using`.
 */
export class DhfstErrorModel extends Handle {
    #metadata;
    #stateCount;
    constructor(core, glue) {
        super(core, glue);
        this.#metadata = this.use(metadata);
        this.#stateCount = this.use((g) => g.stateCount());
    }
    static {
        wrapErrorModel = (core, glue) => new DhfstErrorModel(core, glue);
    }
    /** Always `error-model`, which tells this from a {@link DhfstAcceptor}. */
    get type() {
        return this.use(() => "error-model");
    }
    /** The format version the file declares. */
    get version() {
        return this.use(() => this.#metadata.version);
    }
    /** The number of states, one for each state of the source transducer that its start state reaches. */
    get stateCount() {
        return this.use(() => this.#stateCount);
    }
    /** The symbol names, `@_EPSILON_SYMBOL_@` first. */
    get symbols() {
        return this.use(() => this.#metadata.symbols);
    }
    /** The JSON the writer left in the file's `meta` section, or `null` when it has none. */
    get meta() {
        return this.use(() => this.#metadata.meta);
    }
}
/** The {@link DhfstReader} that loads into the module instance `core`. */
export function dhfstReader(core) {
    return {
        readDhfst: (bytes) => {
            if (!(bytes instanceof Uint8Array)) {
                throw new HfstError("invalid-argument", "a DHFST file loads from its bytes, as a Uint8Array");
            }
            return core.call((glue) => wrap(core, glue.readDhfst(bytes)));
        },
    };
}
function wrap(core, read) {
    switch (read.type) {
        case "acceptor":
            return wrapAcceptor(core, read.model);
        case "error-model":
            return wrapErrorModel(core, read.model);
        default: {
            const unknown = read;
            unknown.model.free();
            throw new HfstError("internal", `the module sent a DHFST file of the unknown type ${String(unknown.type)}`);
        }
    }
}
