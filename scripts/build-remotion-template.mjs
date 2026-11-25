import { bundle } from "@remotion/bundler";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

const projectRoot = resolve(".");
const outputDirectory = resolve(projectRoot, "out/remotion-template");
await mkdir(resolve(projectRoot, "out"), { recursive: true });
await rm(outputDirectory, { recursive: true, force: true });
await bundle({
  entryPoint: resolve(projectRoot, "src/video/entry.tsx"),
  outDir: outputDirectory,
  rootDir: projectRoot,
  enableCaching: false,
  onProgress: () => undefined,
});
console.log(`Remotion 固定模板库已打包到 ${outputDirectory}`);
