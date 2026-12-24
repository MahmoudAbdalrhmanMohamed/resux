/**
 * The media endpoints' entry points into the guarded fetch.
 *
 * The machinery - resolve, refuse a private address, pin the address that was validated, re-validate every redirect,
 * cap the body, bound the time - is not media-specific: the font downloader, the icon fetcher and the runtime content
 * classifier need the same rules with different policies. It lives in `./guarded-fetch.js` once, and this module keeps
 * the names the media path has always imported so a caller does not have to care where the code moved.
 */
export * from "./guarded-fetch.js";
