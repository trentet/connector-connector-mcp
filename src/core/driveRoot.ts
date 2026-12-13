import fs from "node:fs";

/**
 * REQ-D025: where Google Drive for desktop shows the HELM Drive on each host that runs cc. The W540 keeps a mirrored
 * folder at D:\GDrive; KNOTTYAI-PC streams it as G:\My Drive. A registry path names %HELM_GDRIVE% instead of a drive
 * letter, so the same reference works wherever cc runs. HELM_GDRIVE set in the environment wins over this list.
 */
export const DRIVE_ROOT_CANDIDATES = ["D:/GDrive", "G:/My Drive"];

/** The first candidate Drive root that exists on this machine, or undefined. Checked each time, so a Drive that mounts after cc starts is still found. */
export function findDriveRoot(exists: (p: string) => boolean = (p) => fs.existsSync(p)): string | undefined {
  return DRIVE_ROOT_CANDIDATES.find((r) => exists(`${r}/HELM`));
}
