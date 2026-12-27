import * as fc from "fast-check";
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

import { getNumRuns, PROPERTY_TEST_TIMEOUT } from "../../testSetup/property_testing.ts";
import {
  abortMultipartUpload,
  completeMultipartUpload,
  createMultipartUpload,
  getChunkRanges,
  isRetryableRequestError,
  isRetryableStatus,
  MB,
  prepareUploadPart,
  remove,
  RequestError
} from "./s3_utils.ts";

interface ReceivedRequest {
  body: unknown;
  headers: Headers;
  method: string;
  url: URL;
}

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

// Handle all requests to the endpoint, record them and respond with the given JSON
const recordRequests = (responseData: object) => {
  const onRequest = vi.fn<(request: ReceivedRequest) => void>();

  server.use(
    http.all("http://s3_endpoint.net/*", async ({ request }) => {
      const text = await request.text();

      onRequest({
        body: text ? JSON.parse(text) : undefined,
        headers: request.headers,
        method: request.method,
        url: new URL(request.url)
      });

      return HttpResponse.json(responseData);
    })
  );

  return () => {
    expect(onRequest).toHaveBeenCalledOnce();

    const request = onRequest.mock.calls[0]?.[0];

    if (!request) {
      throw new Error("No request received");
    }

    return request;
  };
};

describe("abortMultipartUpload", () => {
  test("sends a delete request for the upload", async () => {
    const getRequest = recordRequests({});

    await abortMultipartUpload({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      key: "upload_dir/file.txt",
      uploadId: "upload-id-1"
    });

    const request = getRequest();

    expect(request.method).toBe("DELETE");
    expect(request.url.pathname).toBe("/s3/upload-id-1/");
    expect(request.url.searchParams.get("key")).toBe("upload_dir/file.txt");
    expect(request.headers.get("X-CSRFToken")).toBe("csrf1");
  });

  test("encodes the key and the upload id", async () => {
    const getRequest = recordRequests({});

    await abortMultipartUpload({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      key: "dir/a&b c.txt",
      uploadId: "id/1"
    });

    const request = getRequest();

    expect(request.url.pathname).toBe("/s3/id%2F1/");
    expect(request.url.searchParams.get("key")).toBe("dir/a&b c.txt");
  });

  test("returns the response data", async () => {
    recordRequests({ result: "ok" });

    await expect(
      abortMultipartUpload({
        csrfToken: "csrf1",
        endpoint: "http://s3_endpoint.net/s3/",
        key: "file.txt",
        uploadId: "upload-id-1"
      })
    ).resolves.toStrictEqual({ result: "ok" });
  });
});

describe("completeMultipartUpload", () => {
  test("posts the parts", async () => {
    const getRequest = recordRequests({ location: "http://s3/file.txt" });
    const parts = [
      { ETag: "etag1", PartNumber: 1 },
      { ETag: "etag2", PartNumber: 2 }
    ];

    await completeMultipartUpload({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      key: "upload_dir/file.txt",
      parts,
      uploadId: "upload-id-1"
    });

    const request = getRequest();

    expect(request.method).toBe("POST");
    expect(request.url.pathname).toBe("/s3/upload-id-1/complete");
    expect(request.url.searchParams.get("key")).toBe("upload_dir/file.txt");
    expect(request.headers.get("X-CSRFToken")).toBe("csrf1");
    expect(request.body).toStrictEqual({ parts });
  });

  test("returns the location and the signature", async () => {
    recordRequests({
      location: "http://s3/file.txt",
      signature: "signature1"
    });

    await expect(
      completeMultipartUpload({
        csrfToken: "csrf1",
        endpoint: "http://s3_endpoint.net/s3/",
        key: "file.txt",
        parts: [],
        uploadId: "upload-id-1"
      })
    ).resolves.toStrictEqual({
      location: "http://s3/file.txt",
      signature: "signature1"
    });
  });
});

describe("createMultipartUpload", () => {
  test("posts the file info", async () => {
    const getRequest = recordRequests({
      key: "upload_dir/file.txt",
      uploadId: "upload-id-1"
    });

    await createMultipartUpload({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      file: new File(["content"], "file.txt", { type: "text/plain" }),
      s3UploadDir: "upload_dir"
    });

    const request = getRequest();

    expect(request.method).toBe("POST");
    expect(request.url.pathname).toBe("/s3/");
    expect(request.headers.get("X-CSRFToken")).toBe("csrf1");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("accept")).toBe("application/json");
    expect(request.body).toStrictEqual({
      contentType: "text/plain",
      filename: "file.txt",
      fileSize: 7,
      s3UploadDir: "upload_dir"
    });
  });

  test("returns the key and the upload id", async () => {
    recordRequests({ key: "upload_dir/file.txt", uploadId: "upload-id-1" });

    await expect(
      createMultipartUpload({
        csrfToken: "csrf1",
        endpoint: "http://s3_endpoint.net/s3/",
        file: new File(["content"], "file.txt"),
        s3UploadDir: "upload_dir"
      })
    ).resolves.toStrictEqual({
      key: "upload_dir/file.txt",
      uploadId: "upload-id-1"
    });
  });
});

describe("a file that is too large", () => {
  const createUpload = (response: Response) => {
    server.use(http.post("http://s3_endpoint.net/s3/", () => response));

    return createMultipartUpload({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      file: new File(["content"], "file.txt"),
      s3UploadDir: "upload_dir"
    });
  };

  test("rejects with the maximum size", async () => {
    await expect(
      createUpload(HttpResponse.json({ maxSize: 2 }, { status: 413 }))
    ).rejects.toMatchObject({ maxSize: 2, status: 413 });
  });

  test.each([
    { name: "html", response: HttpResponse.html("<p>", { status: 413 }) },
    { name: "null", response: HttpResponse.json(null, { status: 413 }) },
    {
      name: "an invalid maximum",
      response: HttpResponse.json({ maxSize: "2" }, { status: 413 })
    },
    {
      name: "another status",
      response: HttpResponse.json({ maxSize: 2 }, { status: 403 })
    }
  ])("rejects without the maximum size for $name", async ({ response }) => {
    const { status } = response;

    await expect(createUpload(response)).rejects.toMatchObject({
      maxSize: undefined,
      status
    });
  });
});

describe("prepareUploadPart", () => {
  test("requests the url for the part", async () => {
    const getRequest = recordRequests({ url: "http://s3/part/3" });

    await prepareUploadPart({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      key: "upload_dir/file.txt",
      number: 3,
      uploadId: "upload-id-1"
    });

    const request = getRequest();

    expect(request.method).toBe("GET");
    expect(request.url.pathname).toBe("/s3/upload-id-1/3");
    expect(request.url.searchParams.get("key")).toBe("upload_dir/file.txt");
    expect(request.headers.get("X-CSRFToken")).toBe("csrf1");
  });

  test("encodes the key and the upload id", async () => {
    const getRequest = recordRequests({ url: "http://s3/part/3" });

    await prepareUploadPart({
      csrfToken: "csrf1",
      endpoint: "http://s3_endpoint.net/s3/",
      key: "dir/a&b c.txt",
      number: 3,
      uploadId: "id/1"
    });

    const request = getRequest();

    expect(request.url.pathname).toBe("/s3/id%2F1/3");
    expect(request.url.searchParams.get("key")).toBe("dir/a&b c.txt");
  });

  test("returns the url", async () => {
    recordRequests({ url: "http://s3/part/3" });

    await expect(
      prepareUploadPart({
        csrfToken: "csrf1",
        endpoint: "http://s3_endpoint.net/s3/",
        key: "file.txt",
        number: 3,
        uploadId: "upload-id-1"
      })
    ).resolves.toStrictEqual({ url: "http://s3/part/3" });
  });
});

describe("error status", () => {
  const endpoint = "http://s3_endpoint.net/s3/";

  test.each([
    {
      name: "abortMultipartUpload",
      request: () =>
        abortMultipartUpload({
          csrfToken: "csrf1",
          endpoint,
          key: "file.txt",
          uploadId: "upload-id-1"
        })
    },
    {
      name: "completeMultipartUpload",
      request: () =>
        completeMultipartUpload({
          csrfToken: "csrf1",
          endpoint,
          key: "file.txt",
          parts: [],
          uploadId: "upload-id-1"
        })
    },
    {
      name: "createMultipartUpload",
      request: () =>
        createMultipartUpload({
          csrfToken: "csrf1",
          endpoint,
          file: new File(["content"], "file.txt"),
          s3UploadDir: "upload_dir"
        })
    },
    {
      name: "prepareUploadPart",
      request: () =>
        prepareUploadPart({
          csrfToken: "csrf1",
          endpoint,
          key: "file.txt",
          number: 1,
          uploadId: "upload-id-1"
        })
    }
  ])("$name rejects when the response is not ok", async ({ request }) => {
    // A JSON body, so the error doesn't come from parsing the response
    server.use(
      http.all("http://s3_endpoint.net/*", () =>
        HttpResponse.json({ status: "permission denied" }, { status: 403 })
      )
    );

    await expect(request()).rejects.toThrow(
      new RequestError(403)
    );
  });
});

describe("RequestError", () => {
  test("has the status and a message", () => {
    const error = new RequestError(404);

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(404);
    expect(error.message).toBe("S3 upload request failed with status 404");
  });
});

describe("isRetryableStatus", () => {
  test.each([408, 429, 500, 502, 503, 504])("%i is retryable", status => {
    expect(isRetryableStatus(status)).toBe(true);
  });

  test.each([200, 400, 401, 403, 404, 413])("%i is not retryable", status => {
    expect(isRetryableStatus(status)).toBe(false);
  });
});

describe("isRetryableRequestError", () => {
  test.each([
    { error: new RequestError(503), expected: true, name: "a server error" },
    { error: new RequestError(403), expected: false, name: "a 403 response" },
    {
      error: new TypeError("Failed to fetch"),
      expected: true,
      name: "a network error"
    },
    {
      error: new SyntaxError("Unexpected token"),
      expected: false,
      name: "an invalid json response"
    },
    { error: "failed", expected: false, name: "a string" }
  ])("returns $expected for $name", ({ error, expected }) => {
    expect(isRetryableRequestError(error)).toBe(expected);
  });
});

describe("getChunkRanges", () => {
  // The maximum size of an S3 object is 50 TB
  const MAX_FILE_SIZE = 50 * 1024 ** 4;
  // Up to this size, the chunks have the minimum size
  const MAX_SIZE_WITH_MIN_CHUNKS = 10_000 * 5 * MB;

  // Small files, all sizes, and sizes around a multiple of the minimum chunk size
  const fileSizes = fc.oneof(
    fc.integer({ max: 20 * MB, min: 0 }),
    fc.integer({ max: MAX_FILE_SIZE, min: 1 }),
    fc
      .tuple(
        fc.integer({ max: 10_001, min: 1 }),
        fc.integer({ max: 1, min: -1 })
      )
      .map(([chunks, difference]) => chunks * 5 * MB + difference)
  );

  test.each([
    { expected: [{ end: 0, start: 0 }], size: 0 },
    { expected: [{ end: 1, start: 0 }], size: 1 },
    { expected: [{ end: 5 * MB, start: 0 }], size: 5 * MB },
    {
      expected: [
        { end: 5 * MB, start: 0 },
        { end: 5 * MB + 1, start: 5 * MB }
      ],
      size: 5 * MB + 1
    }
  ])("returns the ranges for a file of $size bytes", ({ expected, size }) => {
    expect(getChunkRanges(size)).toStrictEqual(expected);
  });

  test.each([
    { chunks: 10_000, size: MAX_SIZE_WITH_MIN_CHUNKS },
    { chunks: 10_000, size: MAX_FILE_SIZE }
  ])("returns $chunks chunks for a file of $size bytes", ({ chunks, size }) => {
    expect(getChunkRanges(size)).toHaveLength(chunks);
  });

  test("covers the file without gaps or overlaps", { timeout: PROPERTY_TEST_TIMEOUT }, async () => {
    await fc.assert(
      fc.property(fileSizes, size => {
        const ranges = getChunkRanges(size);
        const starts = ranges.map(({ start }) => start);
        const ends = ranges.map(({ end }) => end);

        // Each chunk starts at the end of the previous one
        expect([...starts, size]).toStrictEqual([0, ...ends]);
      }),
      { numRuns: getNumRuns(100) }
    );
  });

  test("respects the limits of S3", { timeout: PROPERTY_TEST_TIMEOUT }, async () => {
    await fc.assert(
      fc.property(fileSizes, size => {
        const chunkSizes = getChunkRanges(size).map(
          ({ end, start }) => end - start
        );
        const lastSize = chunkSizes.pop();

        // The last chunk is already removed
        expect(chunkSizes.length).toBeLessThan(10_000);
        // Only an empty file has an empty chunk
        expect(lastSize).toBeGreaterThanOrEqual(Math.min(size, 1));

        // The other chunks have the same size
        expect(new Set(chunkSizes).size).toBeLessThanOrEqual(1);

        for (const chunkSize of chunkSizes.slice(0, 1)) {
          expect(chunkSize).toBeGreaterThanOrEqual(5 * MB);
          expect(lastSize).toBeLessThanOrEqual(chunkSize);
        }
      }),
      { numRuns: getNumRuns(100) }
    );
  });
});

describe("remove", () => {
  test("removes the element from the array", () => {
    const arr = ["a", "b", "c"];

    remove(arr, "b");

    expect(arr).toStrictEqual(["a", "c"]);
  });

  test("removes only the first occurrence", () => {
    const arr = ["a", "b", "a"];

    remove(arr, "a");

    expect(arr).toStrictEqual(["b", "a"]);
  });

  test("does nothing when the element is not in the array", () => {
    const arr = ["a", "b"];

    remove(arr, "c");

    expect(arr).toStrictEqual(["a", "b"]);
  });
});
