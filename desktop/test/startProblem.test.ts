import { describe, expect, it } from 'vitest';
import { startProblem } from '../src/startProblem';

describe('startProblem', () => {
  it('shows an uncaught error and its cause, without the stack', () => {
    // As Node 24 printed it when the WebAssembly beside the server bundle was missing (0.4.0).
    const output = [
      'file:///C:/AOChat/resources/server/index.mjs:347628',
      '    throw new WasmAssetReadError(location, error62);',
      '          ^',
      '',
      'WasmAssetReadError: Unable to read baileys-core WASM asset at file:///C:/AOChat/resources/server/wasm/simd.wasm.',
      '    at readWasm (file:///C:/AOChat/resources/server/index.mjs:347628:11)',
      '    ... 2 lines matching cause stack trace ...',
      '    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {',
      "  code: 'ENOENT',",
      "  [cause]: Error: ENOENT: no such file or directory, open 'C:\\AOChat\\resources\\server\\wasm\\simd.wasm'",
      '      at Object.openSync (node:fs:625:18) {',
      '    errno: -2,',
      '  }',
      '}',
      '',
      'Node.js v24.23.0',
    ].join('\r\n');
    expect(startProblem(output)).toBe(
      [
        'WasmAssetReadError: Unable to read baileys-core WASM asset at file:///C:/AOChat/resources/server/wasm/simd.wasm.',
        "[cause]: Error: ENOENT: no such file or directory, open 'C:\\AOChat\\resources\\server\\wasm\\simd.wasm'",
      ].join('\n'),
    );
  });

  it('prefers the last uncaught error to errors logged before it', () => {
    const output = [
      '2026-12-19T10:00:00.000Z ERROR [aochat:accounts] Could not restore an account',
      'TypeError: Cannot read properties of undefined (reading "port")',
      '    at start (file:///index.mjs:1:1)',
    ].join('\n');
    expect(startProblem(output)).toBe('TypeError: Cannot read properties of undefined (reading "port")');
  });

  it('shows the lines logged as errors when nothing was thrown', () => {
    const output = [
      '2026-12-19T10:00:00.000Z INFO  [aochat] Starting',
      '\x1b[31m2026-12-19T10:00:00.100Z ERROR [aochat] The database is locked\x1b[0m',
      '2026-12-19T10:00:00.200Z INFO  [aochat] Bye',
    ].join('\n');
    expect(startProblem(output)).toBe('2026-12-19T10:00:00.100Z ERROR [aochat] The database is locked');
  });

  it('falls back to the last lines, and shortens long ones', () => {
    const output = ['one', 'two', 'three', 'four', 'x'.repeat(400)].join('\n');
    const result = startProblem(output).split('\n');
    expect(result.slice(0, 2)).toEqual(['three', 'four']);
    expect(result[2]).toHaveLength(300);
    expect(result[2]!.endsWith('…')).toBe(true);
  });

  it('is empty when the server wrote nothing', () => {
    expect(startProblem('')).toBe('');
    expect(startProblem('\n\n  \n')).toBe('');
  });
});
