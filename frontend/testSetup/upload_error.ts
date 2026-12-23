import { DetailedError, type HttpResponse } from "tus-js-client";

// The error of tus-js-client for a response of the server
export const createUploadError = (
  status: number,
  headers: Record<string, string>
): DetailedError => {
  const error = new Error("unexpected response") as DetailedError;
  Object.setPrototypeOf(error, DetailedError.prototype);

  error.originalResponse = {
    getHeader: (name: string) => headers[name],
    getStatus: () => status
  } as unknown as HttpResponse;

  return error;
};
