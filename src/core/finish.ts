// REQ-D024.AC8: end the CLI by setting the exit code and letting open handles close. Calling process.exit while a
// fetch's timeout handle is closing crashes node on Windows (libuv async.c assertion, exit -1073740791).
export type ExitTarget = { exitCode?: number | string | null | undefined; exit: (code: number) => unknown };
export type TimerFn = (fn: () => void, ms: number) => { unref?: () => unknown };

/** Sets the exit code now; only if something still holds the process open after 5 s does it call exit with the same code. */
export function finish(code: number, proc: ExitTarget = process, timer: TimerFn = setTimeout): void {
  proc.exitCode = code;
  const t = timer(() => { proc.exit(code); }, 5000);
  t.unref?.();
}
