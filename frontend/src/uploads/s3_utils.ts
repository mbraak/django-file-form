export interface LocationInfo {
  location: string;
  // The form only accepts a file with this signature
  signature: string;
}

export interface MultipartUpload {
  endpoint: string;
  key: string;
  uploadId: string;
}

// The request bodies of createMultipartUpload and completeMultipartUpload are
// checked by the S3 views; keep them in sync with the TypedDicts in
// django_file_form/s3_multipart/views.py
export interface Part {
  ETag: string;
  PartNumber: number;
}

export interface UrlInfo {
  url: string;
}

export const MB = 1024 * 1024;

// A response with an error status from the S3 views of django-file-form
export class RequestError extends Error {
  // The maximum upload size in bytes, if the file is larger than that
  public readonly maxSize?: number;
  public readonly status: number;

  constructor(status: number, maxSize?: number) {
    super(`S3 upload request failed with status ${status.toString()}`);
    this.maxSize = maxSize;
    this.status = status;
  }
}

// Server errors, timeouts and rate limiting are temporary, so the request can be retried
export const isRetryableStatus = (status: number): boolean =>
  status === 408 || status === 429 || status >= 500;

// Can a failed request to the S3 views be retried?
// - fetch rejects with a TypeError on a network error
export const isRetryableRequestError = (error: unknown): boolean =>
  error instanceof RequestError
    ? isRetryableStatus(error.status)
    : error instanceof TypeError;

// A proxy can also respond with 413, but then the maximum size is unknown
const getMaxSize = async (response: Response): Promise<number | undefined> => {
  if (response.status !== 413) {
    return undefined;
  }

  try {
    const { maxSize } = (await response.json()) as { maxSize?: unknown };
    return typeof maxSize === "number" ? maxSize : undefined;
  } catch {
    return undefined;
  }
};

// Reject if the response has an error status; otherwise return the JSON data
const getJsonData = async <T>(response: Response): Promise<T> => {
  if (!response.ok) {
    throw new RequestError(response.status, await getMaxSize(response));
  }

  return (await response.json()) as T;
};

interface AbortMultipartUploadParameters {
  csrfToken: string;
  endpoint: string;
  key: string;
  uploadId: string;
}

export const abortMultipartUpload = ({
  csrfToken,
  endpoint,
  key,
  uploadId
}: AbortMultipartUploadParameters): Promise<unknown> => {
  const filename = encodeURIComponent(key);
  const uploadIdEnc = encodeURIComponent(uploadId);
  const headers = new Headers({
    "X-CSRFToken": csrfToken
  });
  const url = `${endpoint}${uploadIdEnc}/?key=${filename}`;
  return fetch(url, {
    headers: headers,
    method: "delete"
  }).then(getJsonData);
};

interface CompleteMultipartUploadParameters {
  csrfToken: string;
  endpoint: string;
  key: string;
  parts: Part[];
  uploadId: string;
}

export const completeMultipartUpload = ({
  csrfToken,
  endpoint,
  key,
  parts,
  uploadId
}: CompleteMultipartUploadParameters): Promise<LocationInfo> => {
  const filename = encodeURIComponent(key);
  const uploadIdEnc = encodeURIComponent(uploadId);
  const headers = new Headers({
    "X-CSRFToken": csrfToken
  });
  const url = `${endpoint}${uploadIdEnc}/complete?key=${filename}`;
  return fetch(url, {
    body: JSON.stringify({
      parts: parts
    }),
    headers: headers,
    method: "post"
  })
    .then(getJsonData<LocationInfo>);
};

interface CreateMultipartUploadParameters {
  csrfToken: string;
  endpoint: string;
  file: File;
  s3UploadDir: string;
}

export const createMultipartUpload = ({
  csrfToken,
  endpoint,
  file,
  s3UploadDir
}: CreateMultipartUploadParameters): Promise<MultipartUpload> => {
  const headers = new Headers({
    accept: "application/json",
    "content-type": "application/json",
    "X-CSRFToken": csrfToken
  });
  return fetch(endpoint, {
    body: JSON.stringify({
      contentType: file.type,
      filename: file.name,
      fileSize: file.size,
      s3UploadDir: s3UploadDir
    }),
    headers: headers,
    method: "post"
  })
    .then(getJsonData<MultipartUpload>);
};

// S3 limits: a part is at least 5MB, except for the last one, and an upload has at
// most 10,000 parts
const MIN_CHUNK_SIZE = 5 * MB;
const MAX_CHUNKS = 10_000;

interface ChunkRange {
  // Not included in the chunk, like the end parameter of Blob.slice
  end: number;
  start: number;
}

// The byte ranges of the parts in which a file is uploaded
export const getChunkRanges = (fileSize: number): ChunkRange[] => {
  // S3 needs at least one part, so an empty file is uploaded as one empty part
  if (fileSize === 0) {
    return [{ end: 0, start: 0 }];
  }

  const chunkSize = Math.max(MIN_CHUNK_SIZE, Math.ceil(fileSize / MAX_CHUNKS));
  const ranges: ChunkRange[] = [];

  for (let start = 0; start < fileSize; start += chunkSize) {
    ranges.push({ end: Math.min(fileSize, start + chunkSize), start });
  }

  return ranges;
};

interface PrepareUploadPartParameters {
  csrfToken: string;
  endpoint: string;
  key: string;
  number: number;
  uploadId: string;
}

export const prepareUploadPart = ({
  csrfToken,
  endpoint,
  key,
  number,
  uploadId
}: PrepareUploadPartParameters): Promise<UrlInfo> => {
  const filename = encodeURIComponent(key);
  const uploadIdEnc = encodeURIComponent(uploadId);
  const headers = new Headers({ "X-CSRFToken": csrfToken });
  const url = `${endpoint}${uploadIdEnc}/${number.toString()}?key=${filename}`;
  return fetch(url, {
    headers: headers
  })
    .then(getJsonData<UrlInfo>);
};

export const remove = (arr: unknown[], el: unknown): void => {
  const i = arr.indexOf(el);
  if (i !== -1) {
    arr.splice(i, 1);
  }
};
