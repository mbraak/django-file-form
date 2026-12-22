import { describe, expect, test } from "vitest";

import { Base64 } from "./js_base64.ts";
import UrlParse from "./url_parse.ts";

describe("Base64.encode", () => {
  test("encodes ascii", () => {
    expect(Base64.encode("test.txt")).toBe("dGVzdC50eHQ=");
  });

  test("encodes utf-8", () => {
    expect(Base64.encode("é€😀")).toBe("w6nigqzwn5iA");
  });

  test("encodes an empty string", () => {
    expect(Base64.encode("")).toBe("");
  });
});

describe("UrlParse", () => {
  test("resolves a relative link against a relative endpoint", () => {
    expect(new UrlParse("/upload/abc", "/upload/").toString()).toBe(
      new URL("/upload/abc", document.baseURI).toString()
    );
  });

  test("keeps an absolute link", () => {
    expect(
      new UrlParse("https://example.com/upload/abc", "/upload/").toString()
    ).toBe("https://example.com/upload/abc");
  });

  test("resolves a relative link against an absolute endpoint", () => {
    expect(
      new UrlParse("abc", "https://example.com/upload/").toString()
    ).toBe("https://example.com/upload/abc");
  });
});
