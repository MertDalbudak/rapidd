/** A request target in absolute form: `GET http://host/path HTTP/1.1` */
const ABSOLUTE_FORM = /^https?:\/\/[^/?#]*/i;

/**
 * The path of a request as the router matches it — for rules by path (rate limits, sign-in
 * strategies). The router takes `/auth/login#x`, `http://any/auth/login` and `/auth/log%69n` to
 * the `/auth/login` handler: a rule that compares the raw URL is skipped by writing it differently.
 * Decoded once, as the router does (`%2569` stays `%69`).
 */
export function requestPath(url: string): string {
    const raw = url.replace(ABSOLUTE_FORM, '').split(/[?#]/, 1)[0] || '/';
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw; // malformed encoding — the router refuses it
    }
}
