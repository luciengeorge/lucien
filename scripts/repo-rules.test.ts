import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

function git(...args: string[]): string[] {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("repo rules", () => {
  it("has no em-dashes in tracked files (write \\u2014 in tests that need one)", () => {
    const VENDORED = new Set([".github/workflows/pullfrog.yml"]);
    const offenders = git("grep", "-lI", "\u2014").filter((file) => !VENDORED.has(file));
    expect(offenders).toEqual([]);
  });

  it("fills prompt slots only through renderSystemPrompt", () => {
    const offenders = git(
      "grep",
      "-lE",
      String.raw`\.replace(All)?\(\s*["'\x60]\{(context|today)\}`,
      "--",
      "*.ts",
      "*.tsx",
    ).filter((file) => file !== "src/lib/chat/system-prompt.ts" && !file.endsWith(".test.ts"));
    expect(
      offenders,
      "use renderSystemPrompt (src/lib/chat/system-prompt.ts) so chat, voice and evals cannot drift",
    ).toEqual([]);
  });

  it("keeps the oxfmt + oxlint + tsgo toolchain", () => {
    const pkg: { scripts: Record<string, string>; dependencies?: object; devDependencies?: object } = JSON.parse(
      read("package.json"),
    );
    const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    expect(deps.filter((dep) => /eslint|prettier/.test(dep))).toEqual([]);
    expect(Object.entries(pkg.scripts).filter(([, cmd]) => /\b(eslint|prettier|tsc)\b/.test(cmd))).toEqual([]);
    expect(git("ls-files", "*eslint*", "*prettierrc*", "prettier.config.*")).toEqual([]);
  });

  it("keeps server Sentry free of tracing and auto-instrumentation", () => {
    const instrument = read("instrument.server.mjs");
    expect(instrument, "server spans/OTel were trimmed for edge-cacheability and fast cold starts").toMatch(
      /defaultIntegrations:\s*false/,
    );
    expect(instrument).toMatch(/tracesSampleRate:\s*0\b/);
    expect(git("grep", "-lE", String.raw`\bstart(Inactive)?Span(Manual)?\(`, "--", "src", "convex")).toEqual([]);
  });

  it("only references repo paths in agent docs that exist", () => {
    const topLevel = new Set(git("ls-files").map((file) => file.split("/")[0]));
    const docs = git("ls-files", "AGENTS.md", "CLAUDE.md", "README.md");
    const missing = docs.flatMap((doc) =>
      [...read(doc).matchAll(/`([^`\s*<>${}]+\/[^`\s*<>${}]*)`/g)]
        .map((match) => match[1].replace(/\/$/, ""))
        .filter((path) => topLevel.has(path.split("/")[0]) && !existsSync(join(ROOT, path)))
        .map((path) => `${doc}: ${path}`),
    );
    expect(missing).toEqual([]);
  });
});
