import { describe, expect, test } from "vitest";

import {
  findInput,
  formatBytes,
  getInputNameWithPrefix,
  getMetadataFieldName,
  getUploadsFieldName
} from "./util.ts";

describe("findInput", () => {
  test("returns an input when it exists", () => {
    const form = document.createElement("form");
    document.body.append(form);

    const input = document.createElement("input");
    input.setAttribute("name", "field1");
    form.append(input);

    expect(findInput(form, "field1", null)).toBe(input);
  });

  test("returns null when the inout doesn't exists", () => {
    const form = document.createElement("form");
    document.body.append(form);

    const input = document.createElement("input");
    input.setAttribute("name", "field1");
    form.append(input);

    expect(findInput(form, "xyz", null)).toBeNull();
  });
});

describe("formatBytes", () => {
  test.each([
    { bytes: 0, expected: "0 bytes" },
    { bytes: 1, expected: "1 byte" },
    { bytes: 500, expected: "500 bytes" },
    { bytes: 1023, expected: "1023 bytes" },
    { bytes: 1024, expected: "1.0 KB" },
    { bytes: 1200, expected: "1.2 KB" },
    { bytes: 1.5 * 1024 ** 2, expected: "1.5 MB" },
    { bytes: 2 * 1024 ** 3, expected: "2.0 GB" }
  ])("formats $bytes bytes as $expected", ({ bytes, expected }) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  test("returns an empty string for a size of a TB or more", () => {
    expect(formatBytes(1024 ** 4)).toBe("");
  });
});

describe("getInputNameWithPrefix", () => {
  test("returns the name with prefix when there is a prefix", () => {
    expect(getInputNameWithPrefix("test_field", "abc")).toBe("abc-test_field");
  });

  test("returns the name when there is no prefix", () => {
    expect(getInputNameWithPrefix("test_field", null)).toBe("test_field");
  });
});

describe("getUploadsFieldName", () => {
  test("returns the name without the prefix and with the 'uploads' suffix when there is a prefix", () => {
    expect(getUploadsFieldName("abc-field1", "abc")).toBe("field1-uploads");
  });

  test("returns the name with the 'uploads' suffix when there is no prefix", () => {
    expect(getUploadsFieldName("field1", null)).toBe("field1-uploads");
  });
});

describe("getMetadataFieldName", () => {
  test("returns the name without the prefix and with the 'metadata' suffix when there is a prefix", () => {
    expect(getMetadataFieldName("abc-field1", "abc")).toBe("field1-metadata");
  });

  test("returns the name with the 'metadata' suffix when there is no prefix", () => {
    expect(getMetadataFieldName("field1", null)).toBe("field1-metadata");
  });
});
