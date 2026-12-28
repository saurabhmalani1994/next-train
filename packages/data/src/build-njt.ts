import { folder, options } from "./cli.ts";
import { buildNjt } from "./pipeline.ts";

await buildNjt({ ...options("dist-built"), committed: folder("dist-data") });
