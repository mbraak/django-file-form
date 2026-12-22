// Replaces the js-base64 package in tus-js-client, which uses it only as
// `Base64.encode(value)` to encode the upload metadata.

// Encode a string as base64, using UTF-8 like js-base64
const encode = (value: string): string => {
  let binary = "";

  for (const byte of new TextEncoder().encode(value)) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary);
};

export const Base64 = { encode };
