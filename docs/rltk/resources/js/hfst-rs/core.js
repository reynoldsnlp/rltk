var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { fromGlue, HfstError, messageOf } from "./errors.js";
import { consoleLogger, eventLevel, isLogLevel, levelNumber, } from "./logging.js";
/**
 * A WebAssembly module instance and the state the wrapper keeps about it.
 * The package makes exactly one per entry point, in binding.ts and
 * compile-binding.ts, and every call into a module goes through its own.
 * Each starts, logs and is poisoned on its own.
 */
export class Core {
    #glue;
    #defaultSource;
    #entry;
    #starting = null;
    #ready = false;
    /** Set by the first trap, and never cleared. */
    #poison = null;
    /** The message of a panic whose trap has not reached the wrapper yet. */
    #panic = null;
    #logger = consoleLogger;
    /**
     * Glue objects held for the life of the page once the instance is poisoned.
     * Unreachable, wasm-bindgen's own registry would free them by entering the
     * module, which a poisoned instance must never do.
     */
    #kept = [];
    /**
     * Frees the glue object of a wrapper the caller dropped. Holding the glue
     * object as the held value keeps it reachable, so wasm-bindgen's registry
     * never frees it first.
     */
    #registry = new FinalizationRegistry((glue) => this.#free(glue, false));
    #sink = {
        log: (level, target, message) => this.#deliver(level, target, message),
        panic: (message) => {
            this.#panic = message;
        },
    };
    /**
     * `defaultSource` is the entry point's own `.wasm` file, and `entry` the
     * name its errors give it. Nothing is loaded yet.
     */
    constructor(glue, defaultSource, entry = "Divvun HFST") {
        this.#glue = glue;
        this.#defaultSource = defaultSource;
        this.#entry = entry;
    }
    // [spec:hfst:req:javascript.init+1]
    /**
     * Loads and starts the module. Every call after the first returns the first
     * call's promise, whatever its argument, so there is only ever one instance.
     * A start that fails leaves no instance, and the next call tries again.
     */
    init(source) {
        if (this.#starting === null) {
            const starting = this.#start(source ?? this.#defaultSource);
            this.#starting = starting;
            starting.catch(() => {
                if (this.#starting === starting)
                    this.#starting = null;
            });
        }
        return this.#starting;
    }
    async #start(source) {
        try {
            await this.#glue.default({ module_or_path: await load(source) });
        }
        catch (error) {
            throw new HfstError("init-failed", `cannot start ${this.#entry}: ${messageOf(error)}`, {
                cause: error,
            });
        }
        this.#enter(() => this.#glue.install(this.#sink, levelNumber("warn")));
        this.#ready = true;
    }
    // [spec:hfst:req:javascript.errors+1]
    /**
     * Runs `f` against the glue once `init()` has resolved, and turns whatever
     * it throws into an `HfstError`. After a trap it throws `poisoned` without
     * running `f`.
     */
    call(f) {
        this.#check();
        return this.#enter(() => f(this.#glue));
    }
    #check() {
        if (this.#poison !== null)
            throw this.#poisoned();
        if (!this.#ready) {
            throw new HfstError("not-initialised", `${this.#entry} is not initialised: call init() and wait for it to resolve first`);
        }
    }
    #enter(f) {
        let result;
        try {
            result = f();
        }
        catch (error) {
            throw this.#translate(error);
        }
        // A logger that called back in can trap the module in a nested call. That
        // poisons the instance without unwinding this call, whose result is then
        // as untrustworthy as the memory it came from.
        if (this.#poison !== null)
            throw this.#poisoned();
        return result;
    }
    #translate(error) {
        if (error instanceof HfstError)
            return error;
        if (error instanceof WebAssembly.RuntimeError) {
            this.#poisonWith(error);
            return this.#poisoned();
        }
        return fromGlue(error) ?? error;
    }
    #poisonWith(trap) {
        if (this.#poison !== null)
            return;
        const panic = this.#panic;
        this.#panic = null;
        const message = panic === null ? `the module trapped: ${trap.message}` : `the module panicked: ${panic}`;
        this.#poison = { message, trap };
    }
    #poisoned() {
        const message = this.#poison?.message ?? "the module trapped";
        return new HfstError("poisoned", `${message}. Load the page or process again to recover.`, {
            cause: this.#poison?.trap,
        });
    }
    // [spec:hfst:req:javascript.logging]
    /** Sends the library's log events to `logger`, or to the console for null. */
    setLogger(logger) {
        this.#check();
        if (logger !== null && typeof logger !== "function") {
            throw new HfstError("invalid-argument", "a logger is a function, or null for the console");
        }
        this.#logger = logger ?? consoleLogger;
    }
    /** Logs events at `level` and the levels before it. The module skips the rest. */
    setLogLevel(level) {
        this.#check();
        if (!isLogLevel(level)) {
            throw new HfstError("invalid-argument", `there is no log level called ${String(level)}`);
        }
        this.#enter(() => this.#glue.setLogLevel(levelNumber(level)));
    }
    // A logger that throws must not throw into the module, which is mid-call.
    #deliver(level, target, message) {
        try {
            this.#logger({ level: eventLevel(level), target, message });
        }
        catch (error) {
            console.error(`${this.#entry}: the logger threw:`, error);
        }
    }
    // [spec:hfst:req:javascript.handle-lifetime+1]
    /** Frees `glue` when `owner` becomes unreachable, unless `release` frees it first. */
    adopt(owner, glue) {
        this.#registry.register(owner, glue, owner);
    }
    /** Frees `glue` at once, for `owner.free()`. Throws `poisoned` only if freeing traps. */
    release(owner, glue) {
        this.#registry.unregister(owner);
        this.#free(glue, true);
    }
    #free(glue, explicit) {
        if (this.#poison !== null) {
            this.#kept.push(glue);
            return;
        }
        try {
            this.#enter(() => glue.free());
        }
        catch (error) {
            // A finalizer has no caller to throw to. The next call reports the poison.
            if (explicit)
                throw error;
        }
    }
}
async function load(source) {
    if (typeof source === "string" || source instanceof URL) {
        const url = typeof source === "string" && URL.canParse(source) ? new URL(source) : source;
        if (url instanceof URL && url.protocol === "file:")
            return await readFile(url);
        return checked(await fetch(url));
    }
    if (source instanceof Response)
        return checked(source);
    return source;
}
function checked(response) {
    if (!response.ok) {
        throw new Error(`${response.url || "the response"} answered HTTP ${response.status}`);
    }
    return response;
}
// Node's fetch cannot read file: URLs, so they are read with node:fs. The
// specifier is a variable so that bundlers and type checkers do not follow it:
// code that never passes a file URL never asks for node:fs.
async function readFile(url) {
    const specifier = "node:fs/promises";
    const fs = await import(__rewriteRelativeImportExtension(/* @vite-ignore */ /* webpackIgnore: true */ specifier));
    return await fs.readFile(url);
}
