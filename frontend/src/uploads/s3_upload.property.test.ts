import * as fc from "fast-check";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getNumRuns, PROPERTY_TEST_TIMEOUT } from "../../testSetup/property_testing.ts";
import S3Upload from "./s3_upload.ts";
import { MB, type Part } from "./s3_utils.ts";

interface AbortMoment {
  // Abort during this request; 0 is the first one
  requestIndex: number;
  when: "after-response" | "before-processing" | "before-response";
}

// How the server responds to a request; the errors happen before the server
// processes the request
type Behavior = "missing-etag" | "network-error" | "ok" | number;

interface ServerResponse {
  data?: unknown;
  etag?: string;
  status: number;
}

const ENDPOINT = "/s3upload/";
const KEY = "temp_uploads/file.txt";
const UPLOAD_ID = "upload1";

const RETRYABLE_BEHAVIORS: Behavior[] = [408, 429, 500, 503, "network-error"];
const FATAL_BEHAVIORS: Behavior[] = [400, 403, 404, "missing-etag"];

const nextTask = () =>
  new Promise<void>(resolve => {
    setImmediate(resolve);
  });

// A multipart upload on S3, together with the views of django-file-form
class FakeServer {
  public abortCount = 0;
  public completedParts: null | Part[] = null;
  // Called at each moment of a request, to abort the upload at that moment
  public onMoment?: (moment: AbortMoment) => void;
  // The behaviors that were used; not for the abort request
  public requests: Behavior[] = [];
  public state: "aborted" | "active" | "completed" | "none" = "none";
  public readonly storedParts = new Map<number, { etag: string; size: number }>();

  private readonly behaviors: Behavior[];

  constructor(behaviors: Behavior[]) {
    this.behaviors = behaviors;
  }

  // Returns null for a network error
  public async handle(
    method: string,
    url: string,
    body: unknown
  ): Promise<null | ServerResponse> {
    if (method === "delete") {
      return this.abort();
    }

    const requestIndex = this.requests.length;
    const behavior = this.getBehavior(requestIndex, method);
    this.requests.push(behavior);

    // The user can't abort while the code that sends the request is still running
    await Promise.resolve();
    this.onMoment?.({ requestIndex, when: "before-processing" });
    // An abort request that is sent now, is processed first
    await nextTask();

    const response = this.getResponse(behavior, method, url, body);

    this.onMoment?.({ requestIndex, when: "before-response" });
    await nextTask();

    // This runs after the promise callbacks. So, the upload has handled the
    // response; for example, it's waiting for a retry.
    setImmediate(() => {
      this.onMoment?.({ requestIndex, when: "after-response" });
    });

    return response;
  }

  private abort(): ServerResponse {
    this.abortCount += 1;

    if (this.state !== "active") {
      return { status: 404 };
    }

    this.state = "aborted";
    return { data: {}, status: 200 };
  }

  private getBehavior(requestIndex: number, method: string): Behavior {
    const behavior = this.behaviors[requestIndex] ?? "ok";

    // Only the response for an uploaded part has an etag
    return behavior === "missing-etag" && method !== "PUT" ? "ok" : behavior;
  }

  private getResponse(
    behavior: Behavior,
    method: string,
    url: string,
    body: unknown
  ): null | ServerResponse {
    if (behavior === "network-error") {
      return null;
    }

    if (typeof behavior === "number") {
      return { status: behavior };
    }

    if (url === ENDPOINT) {
      this.state = "active";
      return { data: { key: KEY, uploadId: UPLOAD_ID }, status: 200 };
    }

    if (this.state !== "active") {
      return { status: 404 };
    }

    if (method === "PUT") {
      const partNumber = Number(url.split("/").pop());
      const etag = `etag-${this.requests.length.toString()}`;
      this.storedParts.set(partNumber, { etag, size: (body as Blob).size });
      return behavior === "missing-etag"
        ? { status: 200 }
        : { etag, status: 200 };
    }

    if (method === "post") {
      this.state = "completed";
      this.completedParts = (JSON.parse(body as string) as { parts: Part[] })
        .parts;
      return { data: {}, status: 200 };
    }

    const partNumber = /\/(\d+)\?/.exec(url)?.[1] ?? "";
    return { data: { url: `https://s3/${partNumber}` }, status: 200 };
  }
}

let server: FakeServer;

// The parts of XMLHttpRequest that S3Upload uses
class FakeXMLHttpRequest extends EventTarget {
  public responseType = "";
  public status = 0;
  public readonly upload = new EventTarget();

  private aborted = false;
  private etag: null | string = null;
  private method = "";
  private url = "";

  public abort(): void {
    this.aborted = true;
    this.dispatchEvent(new Event("abort"));
  }

  public getResponseHeader(): null | string {
    return this.etag;
  }

  public open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  public send(body: Blob): void {
    this.upload.dispatchEvent(
      new ProgressEvent("progress", { loaded: Math.floor(body.size / 2) })
    );

    void server.handle(this.method, this.url, body).then(response => {
      if (this.aborted) {
        return;
      }

      this.status = response?.status ?? 0;
      this.etag = response?.etag ?? null;
      this.dispatchEvent(new Event(response ? "load" : "error"));
    });
  }
}

const fakeFetch = async (
  url: string,
  { body, method = "get" }: RequestInit = {}
): Promise<Response> => {
  const response = await server.handle(method, url, body);

  if (!response) {
    throw new TypeError("Failed to fetch");
  }

  return Response.json(response.data ?? {}, { status: response.status });
};

beforeEach(() => {
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// These files have 1, 1, 1, 2 and 3 parts. Create them once, because they are large.
const files = [0, 8, 5 * MB, 5 * MB + 1, 10 * MB + 1].map(
  size => new File([new Uint8Array(size)], "file.txt")
);

const behaviors = fc.array(
  fc.oneof(
    { arbitrary: fc.constant<Behavior>("ok"), weight: 6 },
    { arbitrary: fc.constantFrom(...RETRYABLE_BEHAVIORS), weight: 3 },
    { arbitrary: fc.constantFrom(...FATAL_BEHAVIORS), weight: 1 }
  ),
  { maxLength: 12 }
);

const uploadParameters = {
  behaviors,
  file: fc.constantFrom(...files),
  retryCount: fc.integer({ max: 3, min: 0 })
};

interface RunUploadParameters {
  abortMoment?: AbortMoment;
  behaviors: Behavior[];
  file: File;
  retryCount: number;
}

// Upload a file, until the upload is done, has failed or is aborted
const runUpload = async ({
  abortMoment,
  behaviors,
  file,
  retryCount
}: RunUploadParameters) => {
  server = new FakeServer(behaviors);

  const upload = new S3Upload({
    csrfToken: "csrf1",
    endpoint: ENDPOINT,
    file,
    retryDelays: Array.from({ length: retryCount }, () => 0),
    s3UploadDir: "upload_dir",
    uploadIndex: 0
  });
  const onError = vi.fn();
  const onProgress = vi.fn<(uploaded: number, total: number) => void>();
  const onSuccess = vi.fn();
  const abortResults: ("rejected" | "resolved")[] = [];
  let requestCountAtAbort: number | undefined;

  await new Promise<void>(resolve => {
    upload.onError = (error: unknown) => {
      onError(error);
      resolve();
    };
    upload.onProgress = onProgress;
    upload.onSuccess = () => {
      onSuccess();
      resolve();
    };

    server.onMoment = ({ requestIndex, when }) => {
      if (
        requestIndex !== abortMoment?.requestIndex ||
        when !== abortMoment.when ||
        // The user can't cancel an upload that is done or has failed
        onError.mock.calls.length > 0 ||
        onSuccess.mock.calls.length > 0
      ) {
        return;
      }

      requestCountAtAbort = server.requests.length;
      upload.abort().then(
        () => {
          abortResults.push("resolved");
          resolve();
        },
        () => {
          abortResults.push("rejected");
          resolve();
        }
      );
    };

    upload.start();
  });

  // Wait for requests and callbacks that must not happen
  await new Promise<void>(resolve => {
    setTimeout(resolve, 10);
  });

  return {
    abortResult: abortResults[0],
    errorCount: onError.mock.calls.length,
    progress: onProgress.mock.calls,
    requestCountAtAbort,
    successCount: onSuccess.mock.calls.length
  };
};

const isFatal = (behavior: Behavior) => FATAL_BEHAVIORS.includes(behavior);

const getPartCount = (file: File) =>
  Math.max(1, Math.ceil(file.size / (5 * MB)));

// Is the whole file on S3, with the last uploaded version of each part?
const isCompleted = (file: File): boolean => {
  const { completedParts, state, storedParts } = server;
  const expectedParts = Array.from(
    { length: getPartCount(file) },
    (_, index) => ({
      ETag: storedParts.get(index + 1)?.etag,
      PartNumber: index + 1
    })
  );
  const storedSize = [...storedParts.values()].reduce(
    (total, { size }) => total + size,
    0
  );

  return (
    state === "completed" &&
    JSON.stringify(completedParts) === JSON.stringify(expectedParts) &&
    storedSize === file.size
  );
};

// There are no parts left on S3
const isCleanedUp = (): boolean =>
  server.state === "aborted" || server.state === "none";

test("an upload with random errors is completed or cleaned up", { timeout: PROPERTY_TEST_TIMEOUT }, async () => {
  await fc.assert(
    fc.property(fc.record(uploadParameters), async parameters => {
      const { file, retryCount } = parameters;
      const { errorCount, progress, successCount } =
        await runUpload(parameters);

      const isSuccess = successCount === 1;
      const [lastProgress] = progress.slice(-1);
      const errors = server.requests.filter(behavior => behavior !== "ok");
      const [lastRequest] = server.requests.slice(-1);

      expect(errorCount + successCount).toBe(1);
      expect(isCompleted(file)).toBe(isSuccess);
      expect(isCleanedUp()).toBe(!isSuccess);

      // The upload stops at a fatal error, and never sends a request after it
      expect(server.requests.slice(0, -1).some(isFatal)).toBe(false);
      expect(lastRequest === "ok").toBe(isSuccess);

      // It only gives up if there was a reason for it
      expect(
        isSuccess || errors.some(isFatal) || errors.length > retryCount
      ).toBe(true);

      expect(
        progress.every(
          ([uploaded, total]) =>
            total === file.size && uploaded >= 0 && uploaded <= total
        )
      ).toBe(true);
      expect(
        !isSuccess || lastProgress?.[0] === file.size
      ).toBe(true);
    }),
    { numRuns: getNumRuns(100) }
  );
});

test("an upload that is aborted at a random moment is cleaned up", { timeout: PROPERTY_TEST_TIMEOUT }, async () => {
  const abortMoment = fc.record({
    requestIndex: fc.integer({ max: 8, min: 0 }),
    when: fc.constantFrom<AbortMoment["when"]>(
      "after-response",
      "before-processing",
      "before-response"
    )
  });

  await fc.assert(
    fc.property(
      fc.record({ ...uploadParameters, abortMoment }),
      async parameters => {
        const { abortResult, errorCount, requestCountAtAbort, successCount } =
          await runUpload(parameters);

        // Skip it if the upload was already done or failed; see the other test
        fc.pre(abortResult !== undefined);

        // If it's too late to abort, then the upload is completed
        const isSuccess = abortResult === "rejected";

        expect(errorCount).toBe(0);
        expect(successCount).toBe(isSuccess ? 1 : 0);
        expect(isCompleted(parameters.file)).toBe(isSuccess);
        expect(isCleanedUp()).toBe(!isSuccess);

        // No new requests, except for one abort request
        expect(server.requests).toHaveLength(requestCountAtAbort ?? 0);
        expect(server.abortCount).toBeLessThanOrEqual(1);
      }
    ),
    { numRuns: getNumRuns(100) }
  );
});
