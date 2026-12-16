#!/usr/bin/env node
// Runs the whole HELM engineering standard (npm test) on the commit checked out here and writes its record,
// runs/standards/<commit>.json, which the helm-link-check standards-ask hook reads before a push or merge to main or
// release (SA-10) and before a merge or install question (SA-09). His words, 13 Dec 2026 18:37:48Z: "you need to instruct
// them that they are not allowed to have failed tests on either of those branches nor are they allowed to commit any code
// at all that has a failed test".
// The record is written by this code only, from the real exit code; it is never written by hand.
// - It refuses to run when the working tree differs from the commit (other than runs/), because the record must be a run of
//   exactly that commit.
// - The record's command is the command that ran. HELM_STANDARDS_COMMAND (used by this script's own test) changes the
//   command, and its record then names that command, which the hook does not accept as a run of the standard.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const git = (...a) => {
  const r = spawnSync('git', a, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
};
const top = git('rev-parse', '--show-toplevel');
const commit = git('-C', top, 'rev-parse', 'HEAD');
const dirty = git('-C', top, 'status', '--porcelain', '--untracked-files=all')
  .split('\n').filter((l) => l && !/^.. "?runs\//.test(l));
if (dirty.length) {
  console.error(`standards-run: refused: the working tree differs from commit ${commit.slice(0, 7)}; commit or remove these first:\n${dirty.join('\n')}`);
  process.exit(3);
}
const command = process.env.HELM_STANDARDS_COMMAND || 'npm test';
const started = new Date().toISOString();
const r = spawnSync(command, { cwd: top, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const ended = new Date().toISOString();
const out = `${r.stdout || ''}${r.stderr || ''}`;
process.stdout.write(out);
const exit = typeof r.status === 'number' ? r.status : 1;
const count = (k) => { const m = out.match(new RegExp(`^# ${k} (\\d+)$`, 'm')); return m ? Number(m[1]) : null; };
const rec = {
  standard: 'helm-engineering', command, commit, exit, started_at: started, ended_at: ended, node: process.version,
  tests: { total: count('tests'), pass: count('pass'), fail: count('fail'), skipped: count('skipped') },
  output_sha256: createHash('sha256').update(out, 'utf8').digest('hex'),
};
const dir = path.join(top, 'runs', 'standards');
mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${commit}.json`);
writeFileSync(file, `${JSON.stringify(rec, null, 1)}\n`);
console.log(`standards-run: ${command} on ${commit.slice(0, 7)} exit ${exit}; record ${path.relative(top, file)}`);
process.exit(exit);
