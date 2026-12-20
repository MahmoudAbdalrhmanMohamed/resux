import { describe, expect, it } from "vitest";
import { writeDevBuildErrorPage } from "../src/cli.js";

// `resux dev` used to await its first compile and exit on a compile error, so a single bad file left every route
// refusing the connection and the reason only in a terminal. The server now comes up and serves this page until the
// file compiles again. The page carries the compiler's own message, escaped, because that message quotes the author's
// source and must never be read as markup.

function render(message: string) {
  let status = 0;
  const headers: Record<string, string> = {};
  let body = "";
  const response = {
    set statusCode(value: number) {
      status = value;
    },
    get statusCode() {
      return status;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    end(value: string) {
      body = value;
    },
  };
  writeDevBuildErrorPage(response as never, message);
  return { status, headers, body };
}

describe("the page a dev server serves while its build is failing", () => {
  it("answers 500 with the compiler's message, as html and uncached", () => {
    const message = 'ResuxCompileError: Handler "submit" captures "Error", which is not resumable in Resux. (/app/pages/contact.vue:14:1)';
    const page = render(message);

    expect(page.status).toBe(500);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.body).toContain("Handler &quot;submit&quot; captures &quot;Error&quot;");
    expect(page.body).toContain("/app/pages/contact.vue:14:1");
  });

  it("escapes the author's own source instead of rendering it", () => {
    const page = render('expected <script>alert("x")</script> in the template');

    expect(page.body).not.toContain("<script>alert");
    expect(page.body).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("says how to recover rather than only what broke", () => {
    const page = render("ResuxCompileError: something");
    expect(page.body).toContain("Fix the file above and the dev server rebuilds on save.");
  });
});
