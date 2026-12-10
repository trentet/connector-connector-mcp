#!/usr/bin/env node
import { finish, main } from "../dist/cli.js";
// REQ-D024.AC8: finish() sets the exit code and lets open handles close instead of exiting at once.
main(process.argv.slice(2)).then((code) => finish(code), (e) => { console.error(String(e?.message ?? e)); finish(1); });
