import { FOOTER_PAGES } from "#/components/site-footer";
import { HOMEPAGE_FALLBACK_HTML } from "#/lib/content/homepage-fallback";
import { buildSiteIndexMarkdown } from "#/lib/content/site-index";
import { markdownPathFor } from "#/lib/markdown-negotiation";
import { SITE_URL } from "#/lib/site-config";
import { SITE_PAGES } from "#/lib/webmcp/site-tools";
import { Route as LlmsRoute } from "#/routes/llms[.]txt";
import { buildSitemap } from "#/routes/sitemap[.]xml";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Every top-level page with a `.md` twin is a content page. Each one has to be
 * listed by hand in several places; agents adding a page kept missing one.
 */
const NOT_PAGES = new Set(["index", "agents"]);
const PAGES = readdirSync(join(import.meta.dirname, "..", "..", "routes"))
  .map((file) => /^(.+)\[\.\]md\.ts$/.exec(file)?.[1])
  .filter((name): name is string => name !== undefined && !NOT_PAGES.has(name))
  .map((name) => `/${name}`);

type GetHandler = (ctx: { request: Request }) => Promise<Response> | Response;

function isGetHandler(value: unknown): value is GetHandler {
  return typeof value === "function";
}

async function llmsTxt(): Promise<string> {
  const handlers = LlmsRoute.options.server?.handlers;
  const get: unknown = typeof handlers === "object" && handlers !== null ? handlers.GET : undefined;
  if (!isGetHandler(get)) throw new Error("llms.txt has no GET handler");
  const res = await get({ request: new Request("http://localhost/llms.txt") });
  return res.text();
}

describe("content page listings", () => {
  it("finds the content pages", () => {
    expect(PAGES).toContain("/privacy");
    expect(PAGES.length).toBeGreaterThanOrEqual(8);
  });

  it.each(PAGES)("%s is listed everywhere a content page belongs", async (page) => {
    expect(markdownPathFor(page), "markdown negotiation").toBe(`${page}.md`);
    expect(buildSitemap(), "sitemap.xml").toContain(`<loc>${SITE_URL}${page}</loc>`);
    expect(await llmsTxt(), "llms.txt").toContain(`${SITE_URL}${page})`);
    expect(buildSiteIndexMarkdown(), "index.md").toContain(`${SITE_URL}${page})`);
    expect(
      SITE_PAGES.map((sitePage) => `/${sitePage.id}`),
      "webmcp site tools",
    ).toContain(page);
    expect(
      FOOTER_PAGES.map((link) => link.to),
      "site footer",
    ).toContain(page);
    expect(HOMEPAGE_FALLBACK_HTML, "homepage").toContain(`href="${page}"`);
  });
});
