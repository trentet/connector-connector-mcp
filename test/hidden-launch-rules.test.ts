import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error untyped script
import { checkText, checkPaths, pinnedProblem, startDecision } from "../scripts/check-hidden-launch.mjs";

const cases: [string, string, string[]][] = [
  ["a.md", "Start-Process notepad", []],
  ["a.ps1", "Start-Process notepad", ["start-process-visible"]],
  ["a.ps1", "Start-Process notepad -WindowStyle Normal", ["start-process-visible"]],
  ["a.ps1", "Start-Process notepad -WindowStyle Hidden", []],
  ["a.ps1", "Start-Process notepad -NoNewWindow", []],
  ["a.ps1", "$p=@{WindowStyle='Hidden'}\nStart-Process @p", []],
  ["a.ps1", "$p=@{}\n$p.WindowStyle='Normal'\nStart-Process @p", ["start-process-visible"]],
  ["a.ps1", "Start-Process @missing", ["start-process-visible"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute wscript.exe", []],
  ["a.ps1", "New-ScheduledTaskAction -Execute 'powershell.exe'", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute (Join-Path 'C:\\x' 'cmd.exe')", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute (Get-Thing)", ["task-console"]],
  ["a.ps1", "$exe=\"wscript.exe\"\nNew-ScheduledTaskAction -Execute $exe", []],
  ["a.ps1", "New-ScheduledTaskAction -Execute $obj.exe", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute $missing", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute node.exe", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction", ["task-console"]],
  ["a.ps1", "New-ScheduledTaskAction -Execute node.exe\n$p=New-ScheduledTaskPrincipal -LogonType S4U", []],
  ["a.ps1", "schtasks /create /TN x /TR wscript.exe", []],
  ["a.bat", "schtasks /create /TN x /TR node.exe /RU SYSTEM", []],
  ["a.bat", "schtasks /create /TN x", ["task-console"]],
  ["a.bat", "rem start notepad\r\n:: start calc\r\nstart /b app\r\nstart notepad", ["batch-start-visible"]],
  ["a.vbs", "rem comment\nsh.Run \"app\", 0", []],
  ["a.vbs", "sh.Run(\"app\", 1)\nsh.Run \"app\"\nsh.Exec(\"app\")", ["vbs-run-visible","vbs-run-visible","vbs-run-visible"]],
  ["a.js", "const o={detached:true};\nconst p={detached:true,windowsHide:true};", ["node-detached-visible"]],
  ["a.js", "/* Start\n */\n// cmd /c start app\nconst s = 'cmd /c start app';", ["cmd-start-visible"]],
  ["a.js", "const s = \"cmd /c start /b app\";", []],
  ["a.js", "detached: true", ["node-detached-visible"]],
  ["a.xml", "<!-- comment\n--><Exec><Command>node.exe</Command></Exec>", ["task-console"]],
  ["a.xml", "<Exec><Command>node.exe</Command></Exec><LogonType>S4U</LogonType>", []],
  ["a.xml", "<Task/>", []],
  ["a.ps1", "# foreground: interactive editor\nStart-Process notepad", []],
  ["a.ps1", "# foreground: TODO\nStart-Process notepad", ["start-process-visible"]],
  ["a.ps1", "# foreground-file: manual setup\n\n\n\n\nStart-Process notepad", []],
  ["a.ps1", "<# comment\n#>\nStart-Process `\n notepad -WindowStyle Hidden", []],
];

describe("hidden launch rules", () => {
  it.each(cases)("%s: %s", (file, text, expected) => {
    expect(checkText(file, text).map((f: any) => f.rule)).toEqual(expected);
  });

  afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); });

  it("scans directories, honors ignores and checks pinned copies", () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cc-hidden-"));
    try {
      fs.mkdirSync(path.join(dir,"node_modules"));
      fs.mkdirSync(path.join(dir,"ignored"));
      for(const p of ["visible.bat","node_modules/a.bat","ignored/a.bat","notes.txt"]) fs.writeFileSync(path.join(dir,p),"start notepad");
      fs.writeFileSync(path.join(dir,".hidden-launch-ignore"),"# comment\nignored/\n");
      const found=checkPaths([dir,path.join(dir,"visible.bat")]);
      expect(found).toHaveLength(2);
      const self=path.resolve("scripts/check-hidden-launch.mjs");
      const pin=path.join(dir,"pin");
      fs.writeFileSync(pin,"none");
      expect(pinnedProblem(pin)).toContain("holds no sha256");
      fs.writeFileSync(pin,"0".repeat(64));
      expect(pinnedProblem(pin)).toContain("differs");
      expect(pinnedProblem(path.resolve("scripts/check-hidden-launch.sha256"))).toBeNull();

      const url=pathToFileURL(self).href;
      expect(startDecision(url,undefined)).toBe("import");
      expect(startDecision(url,self)).toBe("run");
      expect(startDecision(url,path.join(dir,"check-hidden-launch.mjs"))).toBe("refuse");
      expect(startDecision(url,path.join(dir,"other.mjs"))).toBe("import");
      expect(startDecision(url,"C:\\X\\CHECK-HIDDEN-LAUNCH.MJS",{real:()=>{throw new Error("missing");},platform:"win32"})).toBe("refuse");
    } finally { fs.rmSync(dir,{recursive: true, maxRetries: 5, retryDelay: 100,force:true}); }
  });

  it("runs as a command and reports each exit status", async () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cc-hidden-main-"));
    const argv=process.argv, oldExit=process.exitCode;
    const self=path.resolve("scripts/check-hidden-launch.mjs");
    try {
      const good=path.join(dir,"good.bat"), bad=path.join(dir,"bad.bat"), pin=path.join(dir,"pin");
      fs.writeFileSync(good,"start /b app");
      fs.writeFileSync(bad,"start app");
      fs.writeFileSync(pin,"invalid");
      const runs: [string,string[],number][] = [
        [self,[good],0],
        [self,[bad],1],
        [self,[bad,"--json","--pinned",path.resolve("scripts/check-hidden-launch.sha256")],1],
        [self,[good,"--pinned",pin],2],
        [self,[path.join(dir,"missing")],2],
        [path.join(dir,"check-hidden-launch.mjs"),[],2],
      ];
      for(const [entry,args,code] of runs){
        process.argv=[argv[0],entry,...args];
        process.exitCode=undefined;
        const out=vi.spyOn(process.stdout,"write").mockImplementation(()=>true);
        const err=vi.spyOn(process.stderr,"write").mockImplementation(()=>true);
        vi.resetModules();
        await import("../scripts/check-hidden-launch.mjs");
        const actual=process.exitCode;
        out.mockRestore();err.mockRestore();
        expect(actual).toBe(code);
      }
    } finally {
      process.argv=argv;process.exitCode=oldExit;
      fs.rmSync(dir,{recursive: true, maxRetries: 5, retryDelay: 100,force:true});
    }
  });
});
