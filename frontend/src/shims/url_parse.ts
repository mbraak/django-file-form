// Replaces the url-parse package in tus-js-client, which uses it only as
// `new URL(link, origin)`: it resolves the Location header of a response against
// the upload endpoint. The native URL is smaller, but doesn't accept a relative
// base, and the endpoint is a relative URL (reverse("tus_upload")), so the base is
// resolved against the page first.
export default class UrlParse extends URL {
  constructor(url: string, base: string) {
    super(url, new URL(base, document.baseURI));
  }
}
