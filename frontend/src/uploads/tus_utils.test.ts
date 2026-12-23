import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi
} from "vitest";

import { createUploadError } from "../../testSetup/upload_error.ts";
import { deleteUpload, getExceededMaxSize } from "./tus_utils.ts";

const FILE_URL = "http://tus_endpoint.net/upload/file-id-1";

// The delete uses a cross-origin XMLHttpRequest, so jsdom enforces CORS
const corsHeaders = {
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "DELETE",
  "Access-Control-Allow-Origin": "*"
};

const preflightHandler = http.options(
  FILE_URL,
  () => new HttpResponse(null, { headers: corsHeaders, status: 204 })
);

const server = setupServer(preflightHandler);

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

describe("deleteUpload", () => {
  test("sends a delete request with the tus and csrf headers", async () => {
    const onRequest = vi.fn<(request: Request) => void>();
    server.use(
      http.delete(FILE_URL, ({ request }) => {
        onRequest(request);
        return new HttpResponse(null, { headers: corsHeaders, status: 204 });
      })
    );

    await deleteUpload(FILE_URL, "csrf1");

    expect(onRequest).toHaveBeenCalledOnce();

    const request = onRequest.mock.calls[0]?.[0];

    expect(request?.headers.get("Tus-Resumable")).toBe("1.0.0");
    expect(request?.headers.get("X-CSRFToken")).toBe("csrf1");
  });

  test("resolves when the server responds with 204", async () => {
    server.use(
      http.delete(
        FILE_URL,
        () => new HttpResponse(null, { headers: corsHeaders, status: 204 })
      )
    );

    await expect(deleteUpload(FILE_URL, "csrf1")).resolves.toBeUndefined();
  });

  test.each([200, 404, 500])(
    "rejects when the server responds with %i",
    async status => {
      server.use(
        http.delete(
          FILE_URL,
          () => new HttpResponse(null, { headers: corsHeaders, status })
        )
      );

      await expect(deleteUpload(FILE_URL, "csrf1")).rejects.toThrow(
        "Delete failed"
      );
    }
  );
});

describe("getExceededMaxSize", () => {
  test("returns the maximum size when the file is too large", () => {
    const error = createUploadError(413, { "Tus-Max-Size": "10" });

    expect(getExceededMaxSize(error, 11)).toBe(10);
  });

  test("returns a maximum size of 0", () => {
    const error = createUploadError(413, { "Tus-Max-Size": "0" });

    expect(getExceededMaxSize(error, 1)).toBe(0);
  });

  test.each([
    {
      error: createUploadError(413, {}),
      fileSize: 11,
      name: "there is no Tus-Max-Size header"
    },
    {
      error: createUploadError(413, { "Tus-Max-Size": "10" }),
      fileSize: 10,
      name: "the file is not larger than the maximum"
    },
    {
      error: createUploadError(413, { "Tus-Max-Size": "10" }),
      fileSize: undefined,
      name: "the file size is unknown"
    },
    {
      error: createUploadError(400, { "Tus-Max-Size": "10" }),
      fileSize: 11,
      name: "the server responds with another status"
    },
    {
      error: new Error("failed"),
      fileSize: 11,
      name: "the error has no response"
    }
  ])("returns undefined when $name", ({ error, fileSize }) => {
    expect(getExceededMaxSize(error, fileSize)).toBeUndefined();
  });
});
