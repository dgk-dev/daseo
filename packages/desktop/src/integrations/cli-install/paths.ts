import path from "node:path";
import os from "node:os";
import { app } from "electron";
import { cliCommandFilename, PRIMARY_CLI_COMMAND_NAME } from "./links.js";

export function getLocalBinDir(): string {
  return path.join(os.homedir(), ".local", "bin");
}

export function getBundledCliShimPath(): string {
  const cliShimFilename = cliCommandFilename(PRIMARY_CLI_COMMAND_NAME, process.platform);

  if (process.platform === "darwin") {
    const electronExePath = app.getPath("exe");
    const appBundle = electronExePath.replace(/\/Contents\/MacOS\/.+$/, "");
    return path.join(appBundle, "Contents", "Resources", "bin", cliShimFilename);
  }

  if (process.platform === "win32") {
    const electronExePath = app.getPath("exe");
    return path.join(path.dirname(electronExePath), "resources", "bin", cliShimFilename);
  }

  // Linux
  const electronExePath = app.getPath("exe");
  return path.join(path.dirname(electronExePath), "resources", "bin", cliShimFilename);
}
