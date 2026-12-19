/** An error the server did not catch, as Node prints it: "TypeError: …", "WasmAssetReadError: …". */
const THROWN = /^[\w.$]*(Error|Exception)\b[^:]*: /;
/** What led to it: "  [cause]: Error: ENOENT: …". */
const CAUSE = /^\s*\[cause\]: /;
/** A line the server logged as an error. */
const LOGGED = /\b(ERROR|FATAL)\b/;
/** Stack frames and other lines that say nothing to the user. */
const NOISE = /^\s+at |^Node\.js v\d|^\s*\.\.\. \d+ lines? matching|^\s*\^+\s*$/;
const MAX_LINE = 300;

/**
 * The few lines of the server's output that say why it stopped while starting, for the
 * error the user sees: the last uncaught error with its causes, or else the last lines
 * logged as errors, or else the last lines it wrote. Empty when it wrote nothing.
 */
export function startProblem(output: string, max = 3): string {
  const lines = output
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && !NOISE.test(line));

  let thrown = -1;
  for (let i = lines.length - 1; i >= 0 && thrown < 0; i--) if (THROWN.test(lines[i]!)) thrown = i;

  let picked: string[];
  if (thrown >= 0) picked = [lines[thrown]!, ...lines.slice(thrown + 1).filter((line) => CAUSE.test(line))].slice(0, max);
  else {
    const logged = lines.filter((line) => LOGGED.test(line));
    picked = (logged.length ? logged : lines).slice(-max);
  }
  return picked.map((line) => (line.trim().length > MAX_LINE ? `${line.trim().slice(0, MAX_LINE - 1)}…` : line.trim())).join('\n');
}
