// The same format as Django uses for file sizes in English
export const formatBytes = (bytes: number): string => {
  const k = 1024;

  if (bytes < k) {
    return bytes === 1 ? "1 byte" : `${bytes.toString()} bytes`;
  }

  const sizes = ["KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const size = sizes[i - 1];

  if (size == null) {
    return "";
  } else {
    return `${(bytes / k ** i).toFixed(1)} ${size}`;
  }
};

export const getInputNameWithPrefix = (
  fieldName: string,
  prefix: null | string
): string => (prefix ? `${prefix}-${fieldName}` : fieldName);

const getInputNameWithoutPrefix = (
  fieldName: string,
  prefix: null | string
): string => (prefix ? fieldName.slice(prefix.length + 1) : fieldName);

export const findInput = (
  form: Element,
  fieldName: string,
  prefix: null | string
): HTMLInputElement | null => {
  const inputNameWithPrefix = getInputNameWithPrefix(fieldName, prefix);
  const input = form.querySelector(
    `[name="${CSS.escape(inputNameWithPrefix)}"]`
  );

  if (!input) {
    return null;
  }

  return input as HTMLInputElement;
};

export const getUploadsFieldName = (
  fieldName: string,
  prefix: null | string
): string => `${getInputNameWithoutPrefix(fieldName, prefix)}-uploads`;

export const getInputValueForFormAndPrefix = (
  form: Element,
  fieldName: string,
  prefix: null | string
): string | undefined => findInput(form, fieldName, prefix)?.value;

export const getMetadataFieldName = (
  fieldName: string,
  prefix: null | string
): string => `${getInputNameWithoutPrefix(fieldName, prefix)}-metadata`;
