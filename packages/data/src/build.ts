import { options } from "./cli.ts";
import { build } from "./pipeline.ts";

await build(options("dist-data"));
