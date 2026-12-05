import { unescape } from 'node:querystring';
import { omit } from 'ramda';
import { isPlainObject } from 'ramda-adjunct';
import type {
  ArazzoRunnerEvent,
  OpenAPIOperationSecurities,
  Redactor,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

// Redactor.CENSOR, written out as the runner is loaded lazily
export const CENSOR = 'REDACTED';

export type Mask = (text: string) => string;

// the event as it may be printed: masked by the Redactor, or as it is
export type Redact = <E extends ArazzoRunnerEvent>(event: E) => E;

// text of the document or of an API can carry terminal control sequences, which
// erase lines or print a fake result: every control character but the line feed
// and the tab is written visibly, as \x1b. Applied before any styling, so the
// CLI's own colours stay.
// The values the runner reports can be of another type than declared, such as the
// number an integer header parameter is sent with.
export const sanitize = (text: unknown): string =>
  String(text).replace(
    /(?![\n\t])\p{Cc}/gu,
    (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );

// for text printed within a line (an id, a URL, a condition), where a line feed
// could also start a fake line of output
export const sanitizeLine = (text: unknown): string => sanitize(text).replaceAll('\n', '\\n');

// masking a shorter string wherever it occurs would garble the output
const MIN_SECRET_LENGTH = 4;

// the members of an OAuth token response that are not secret: the runner sends
// `token_type` as the authorization scheme and the others not at all
const PUBLIC_TOKEN_MEMBERS = ['token_type', 'scope', 'expires_in'];

// the secret strings of a credential, whichever shape it has: a plain value,
// { value }, { username, password } or { token: { ... } }. A number counts too: an
// unquoted numeric key of a YAML configuration is one.
const secretsIn = (credential: unknown): string[] => {
  if (typeof credential === 'string' || typeof credential === 'number') return [String(credential)];
  if (typeof credential !== 'object' || credential === null) return [];
  const { username, token, ...rest } = credential as Record<string, unknown>;
  const secrets = Object.values(rest).flatMap(secretsIn);
  secrets.push(
    ...(isPlainObject(token)
      ? secretsIn(omit(PUBLIC_TOKEN_MEMBERS, token as Record<string, unknown>))
      : secretsIn(token)),
  );
  if (username || rest.password) {
    // what HTTP basic authentication sends, encoded as the runner encodes it
    const pair = `${username || ''}:${rest.password || ''}`;
    secrets.push(Buffer.from(pair, 'latin1').toString('base64'));
  }
  // without a password, or with a dummy one such as `x`, the username is the secret:
  // some APIs take their key there
  if (String(rest.password || '').length < MIN_SECRET_LENGTH) secrets.push(...secretsIn(username));
  return secrets;
};

// the Redactor masks events, so the URL travels as the one of a loading document
const redactURL = (uri: string, redactor: Redactor): string =>
  redactor.event({ type: 'document:load:start', timestamp: 0, uri }).uri;

/**
 * Masks what the Redactor masks in a URL, in every URL of a text: those of the servers
 * and of the source descriptions too, which an error message can quote before the
 * document has loaded. The end of a URL is the last character before a quote or a
 * space that is not punctuation. Its start can follow any character, but is not the
 * letter that ends a colour code.
 */
export const maskURLs =
  (redactor: Redactor): Mask =>
  (text) =>
    text.replace(
      /(?<!\p{Cc}\[[\d;]{0,20})[a-z][a-z\d+.-]{0,20}:\/\/[^\s"<>\p{Cc}]*[^\s"<>\p{Cc}'`.,:;)]/giu,
      (url) =>
        URL.canParse(url)
          ? redactURL(url, redactor)
          : // one with a typo: the userinfo and the whole query
            url.replace(/(?<=:\/\/).*(?=@)|(?<=\?).*/g, CENSOR),
    );

/**
 * The values the Redactor masks in a URL: the userinfo, and the parameters whose
 * name looks secret. Decoded, as the mask finds every encoded form.
 */
export const secretsInURL = (text: string, redactor: Redactor): string[] => {
  if (!URL.canParse(text)) return [];
  const paramsOf = ({ search, hash }: URL): string[] =>
    [search, hash].flatMap((params) => [...new URLSearchParams(params.slice(1)).values()]);
  const url = new URL(text);
  const masked = paramsOf(new URL(redactURL(text, redactor)));
  const secrets = paramsOf(url).filter((value, index) => value !== masked[index]);

  const [username, password] = [url.username, url.password].map(unescape);
  secrets.push(...secretsIn({ username, password }));
  // a username that has a password is masked together with it only: on its own it
  // can be any word of the output
  if (password !== '') secrets.push(`${username}:${password}`);
  return secrets;
};

// a character as it is, JSON-escaped or percent-encoded (a space also as `+`).
// Per character, as a URL in the output may have only some of them encoded.
const charPattern = (char: string): string => {
  const encoded = [...Buffer.from(char)]
    .map((byte) => `%${byte.toString(16).padStart(2, '0')}`)
    .join('');
  const forms = [JSON.stringify(char).slice(1, -1), encoded, encoded.toUpperCase(), char];
  if (char === ' ') forms.push('+');
  const escaped = [...new Set(forms)].map((form) => form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  return `(?:${escaped.join('|')})`;
};

/**
 * Masks the credentials of the configuration, and any other secrets given, wherever
 * they occur in a text. The Redactor masks by field name, and the name a credential
 * travels under is chosen by the OpenAPI document, so it can be any.
 */
export const maskSecrets = (
  executeOptions: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  otherSecrets: readonly string[] = [],
): Mask => {
  const secrets = Object.values(executeOptions)
    .map((options) => options?.securities as Partial<OpenAPIOperationSecurities> | undefined)
    .flatMap((securities) => Object.values(securities?.authorized ?? {}))
    .flatMap(secretsIn)
    .concat(otherSecrets)
    // by line: YAML block text ends in a line feed, which is not sent
    .flatMap((secret) => secret.split('\n'))
    .map((secret) => secret.trim())
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    // the longest first, so a secret that starts with another is masked whole
    .sort((a, b) => b.length - a.length);
  if (secrets.length === 0) return (text) => text;

  const pattern = new RegExp(
    secrets.map((secret) => [...secret].map(charPattern).join('')).join('|'),
    'g',
  );
  return (text) => text.replace(pattern, CENSOR);
};

// the result without its undefined members: an output that was never set would
// otherwise be masked by its name and come out as a value
const withoutUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value as object)
      .filter(([, item]) => item !== undefined)
      .map(([name, item]) => [name, withoutUndefined(item)]),
  );
};

/**
 * The result as a report prints it, with what the stylish output masks masked: the
 * output and criterion values. The Redactor masks events, so the result travels as
 * the outputs of a settled event: one walk masks every output and criterion value, at
 * any depth (dependencies, sub-workflows, transfers), and leaves the shape as it is.
 */
export const redactResult = (
  result: WorkflowExecutionResult,
  redact: Redact,
): Record<string, unknown> =>
  redact({
    type: 'workflow:settled',
    timestamp: 0,
    runId: '',
    workflowId: result.workflowId,
    path: [],
    status: result.status,
    settledStatus: result.settledStatus,
    outputs: withoutUndefined(result) as Record<string, unknown>,
  }).outputs;

/**
 * A plain copy of the value to serialize, in any format, with the configured secrets
 * masked string by string rather than in the serialized text, so it stays valid
 * whatever the secrets are. Keys stay as they are: masking could merge two members
 * into one. Walked as JSON.stringify walks it: toJSON first, own enumerable members.
 */
export const maskValue = (value: unknown, mask: Mask, key = ''): unknown => {
  let plain = value;
  if (typeof (plain as { toJSON?: unknown })?.toJSON === 'function') {
    plain = (plain as { toJSON: (key: string) => unknown }).toJSON(key);
  }
  // the result is plain data except each step's selected `action`, the document's
  // own ApiDOM element, which would be dumped with its internals: it is written as
  // the plain value it holds
  if (key === 'action' && typeof (plain as { toValue?: unknown })?.toValue === 'function') {
    plain = (plain as { toValue: () => unknown }).toValue();
  }
  if (typeof plain === 'string') return mask(plain);
  if (typeof plain === 'number') return mask(String(plain)) === CENSOR ? CENSOR : plain;
  if (Array.isArray(plain)) return plain.map((item, index) => maskValue(item, mask, String(index)));
  if (typeof plain === 'object' && plain !== null) {
    return Object.fromEntries(
      Object.entries(plain).map(([name, item]) => [name, maskValue(item, mask, name)]),
    );
  }
  return plain;
};
