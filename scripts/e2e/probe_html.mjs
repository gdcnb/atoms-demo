// 把 fixture HTML 注入验收探针运行时，输出给 probe_fixture.py 直接在浏览器中加载（不构建、不启动应用服务）
import { readFileSync } from "node:fs";
import { withVerifyRuntime } from "../../lib/verify/probe.ts";

const html = readFileSync(0, "utf8");
process.stdout.write(withVerifyRuntime(html));
