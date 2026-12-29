import { HfstError } from "./errors.js";
// [spec:hfst:req:javascript.handle-lifetime+1]
/**
 * The base of every object that owns WebAssembly memory. `free()` and
 * `[Symbol.dispose]()` release the memory, so a `using` declaration frees the
 * object at the end of its block. Freeing twice does nothing, and any other
 * call on a freed object throws `HfstError` with code `freed`. An object
 * dropped without `free()` is released once it has been garbage collected.
 */
export class Handle {
    #core;
    #glue;
    constructor(core, glue) {
        this.#core = core;
        this.#glue = glue;
        core.adopt(this, glue);
    }
    /** Runs `f` on the glue object, with the module instance's call checks. */
    use(f) {
        return this.#core.call(() => {
            const glue = this.#glue;
            if (glue === null)
                throw new HfstError("freed", `this ${this.constructor.name} was freed`);
            return f(glue);
        });
    }
    /** Releases the object's WebAssembly memory. Freeing twice does nothing. */
    free() {
        const glue = this.#glue;
        if (glue === null)
            return;
        this.#glue = null;
        this.#core.release(this, glue);
    }
    [Symbol.dispose]() {
        this.free();
    }
}
