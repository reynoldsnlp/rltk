/** The levels in the glue's numbering, where each level is its index. */
const LEVELS = ["off", "error", "warn", "info", "debug", "trace"];
export function isLogLevel(value) {
    return typeof value === "string" && LEVELS.includes(value);
}
export function levelNumber(level) {
    return LEVELS.indexOf(level);
}
/** The level of an event from the glue. A number it does not use reads as trace. */
export function eventLevel(level) {
    const name = LEVELS[level];
    return name === undefined || name === "off" ? "trace" : name;
}
/**
 * The logger in place until `setLogger` replaces it: each event goes to the
 * console method for its level. At the default level only warnings and
 * errors reach it.
 */
export const consoleLogger = ({ level, target, message }) => {
    const line = `${target}: ${message}`;
    switch (level) {
        case "error":
            console.error(line);
            break;
        case "warn":
            console.warn(line);
            break;
        case "info":
            console.info(line);
            break;
        case "debug":
        case "trace":
            console.debug(line);
            break;
    }
};
