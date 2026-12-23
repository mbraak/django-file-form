import { DetailedError } from "tus-js-client";

export const deleteUpload = async (
  url: string,
  csrfToken: string
): Promise<void> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("DELETE", url);

    xhr.addEventListener("load", (): void => {
      if (xhr.status === 204) {
        resolve();
      } else {
        reject(new Error("Delete failed"));
      }
    });
    xhr.setRequestHeader("Tus-Resumable", "1.0.0");
    xhr.setRequestHeader("X-CSRFToken", csrfToken);
    xhr.send(null);
  });

// The maximum upload size in bytes, if the server refused the file because it's
// larger than that; the server sends the maximum in the Tus-Max-Size header.
// A proxy can also respond with 413, but then the maximum is unknown.
export const getExceededMaxSize = (
  error: unknown,
  fileSize: number | undefined
): number | undefined => {
  if (!(error instanceof DetailedError) || fileSize == null) {
    return undefined;
  }

  const response = error.originalResponse;

  if (response?.getStatus() !== 413) {
    return undefined;
  }

  const maxSize = parseInt(response.getHeader("Tus-Max-Size") ?? "", 10);

  return fileSize > maxSize ? maxSize : undefined;
};
