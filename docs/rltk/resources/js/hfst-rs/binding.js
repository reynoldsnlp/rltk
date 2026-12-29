import { Core } from "./core.js";
import * as glue from "./pkg/hfst_wasm.js";
/** The package's module instance. Making it loads nothing. */
export const core = new Core(glue, new URL("./pkg/hfst_wasm_bg.wasm", import.meta.url));
