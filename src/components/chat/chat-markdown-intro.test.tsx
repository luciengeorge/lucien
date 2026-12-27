import { HOMEPAGE_INTRO_FALLBACK } from "#/lib/chat-intro";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatMarkdown } from "./chat-markdown";

vi.mock("streamdown", () => ({ Streamdown: () => <span>Markdown renderer</span> }));

afterEach(cleanup);

describe("chat welcome", () => {
  it("renders the same paragraphs on the server and client without suspending", () => {
    const text = `Hi, I’m Poof.\n\n${HOMEPAGE_INTRO_FALLBACK}`;
    const welcome = <ChatMarkdown isAnimating={false} text={text} />;
    const html = renderToString(welcome);
    expect(html).not.toContain("<!--");
    expect(html).toContain("<p>Hi, I’m Poof.</p><p>");
    const { container } = render(welcome);
    expect(Array.from(container.querySelectorAll("p"), (p) => p.textContent)).toEqual(text.split("\n\n"));
  });

  it.each([
    ["A partial reply", true],
    ["See **this**", false],
    ["See www.example.com", false],
    ["One\n- Two", false],
    ["See [my work](/work)", false],
  ] as const)("keeps %s on the rich renderer", async (text, isAnimating) => {
    render(<ChatMarkdown isAnimating={isAnimating} text={text} />);
    expect(await screen.findByText("Markdown renderer")).not.toBeNull();
  });
});
