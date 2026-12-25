import { unescape } from 'node:querystring';
import { omit } from 'ramda';
import { isPlainObject } from 'ramda-adjunct';
import type {
  ArazzoRunnerEvent,
  OpenAPIOperationSecurities,
  Redactor,
  WorkflowExecutionResult,
} from '@usearazzo/runner';

import { parseURL } from '../../url.ts';

// Redactor.CENSOR, written out as the runner is loaded lazily
const CENSOR = 'REDACTED';

type Mask = (text: string) => string;

type ExecuteOptions = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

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
const maskURLs =
  (redactor: Redactor): Mask =>
  (text) =>
    text.replace(
      /(?<!\p{Cc}\[[\d;]{0,20})[a-z][a-z\d+.-]{0,20}:\/\/[^\s"<>\p{Cc}]*[^\s"<>\p{Cc}'`.,:;)]/giu,
      (url) =>
        parseURL(url)
          ? redactURL(url, redactor)
          : // one with a typo: the userinfo and the whole query
            url.replace(/(?<=:\/\/).*(?=@)|(?<=\?).*/g, CENSOR),
    );

/**
 * The values the Redactor masks in a URL: the userinfo, and the parameters whose
 * name looks secret. Decoded, as the mask finds every encoded form.
 */
const secretsInURL = (text: string, redactor: Redactor): string[] => {
  const url = parseURL(text);
  if (!url) return [];
  const paramsOf = ({ search, hash }: URL): string[] =>
    [search, hash].flatMap((params) => [...new URLSearchParams(params.slice(1)).values()]);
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
const maskSecrets = (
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
 * A plain copy of the value to serialize, in any format, with the configured secrets
 * masked string by string rather than in the serialized text, so it stays valid
 * whatever the secrets are. Keys stay as they are: masking could merge two members
 * into one. Walked as JSON.stringify walks it: toJSON first, own enumerable members.
 */
const maskValue = (value: unknown, mask: Mask, key = ''): unknown => {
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

// the values of the inputs that the workflow's inputs schema marks as secret, with
// writeOnly (JSON Schema's never-shown-back) or format: password (OpenAPI's), at any
// depth of its properties
const secretInputs = (schema: unknown, value: unknown): string[] => {
  if (!isPlainObject(schema)) return [];
  const { writeOnly, format, properties } = schema as Record<string, unknown>;
  const leaves = (item: unknown): string[] => {
    if (typeof item === 'string' || typeof item === 'number') return [String(item)];
    if (Array.isArray(item)) return item.flatMap(leaves);
    return isPlainObject(item) ? Object.values(item as object).flatMap(leaves) : [];
  };
  if (writeOnly === true || format === 'password') return leaves(value);
  if (!isPlainObject(properties) || !isPlainObject(value)) return [];
  return Object.entries(properties as Record<string, unknown>).flatMap(([name, property]) =>
    secretInputs(property, (value as Record<string, unknown>)[name]),
  );
};

export interface MaskingOptions {
  // the configuration's executeOptions, whose credentials are masked wherever they occur
  readonly executeOptions: ExecuteOptions;
  // the document as the user gave it, whose URL can carry secrets
  readonly document?: string;
  // the runner's, once it has loaded: masks events by field name, and URLs
  readonly redactor?: Redactor;
}

/**
 * How a run keeps its secrets out of what the CLI prints. The Redactor masks by field
 * name; the name a credential travels under is chosen by the OpenAPI document, so the
 * configured credentials, the secrets in the document's URL and the inputs the
 * workflow marks as secret are masked by value too, wherever they occur. Off for
 * --no-mask-secrets, and until the configuration has loaded.
 */
class Masking {
  static readonly CENSOR = CENSOR;

  static off(): Masking {
    return new Masking();
  }

  readonly #options?: MaskingOptions;

  readonly #redactor?: Redactor;

  readonly #inputSecrets: string[] = [];

  #text: Mask;

  constructor(options?: MaskingOptions) {
    this.#options = options;
    this.#redactor = options?.redactor;
    this.#text = this.#textMask();
  }

  #textMask(): Mask {
    if (!this.#options) return (text) => text;
    const { executeOptions, document, redactor } = this.#options;
    const inURL = redactor && document !== undefined ? secretsInURL(document, redactor) : [];
    const maskKnown = maskSecrets(executeOptions, [...inURL, ...this.#inputSecrets]);
    if (!redactor) return maskKnown;
    const maskInURLs = maskURLs(redactor);
    return (text) => maskInURLs(maskKnown(text));
  }

  /**
   * Masks by value, from now on, the inputs that the inputs schema of the workflow
   * run marks as secret: known once the document has loaded, and before the run.
   */
  addSecretInputs(schema: unknown, inputs: Record<string, unknown>): void {
    if (!this.#options) return;
    this.#inputSecrets.push(...secretInputs(schema, inputs));
    this.#text = this.#textMask();
  }

  /**
   * A line of text, with the configured secrets and the secrets of every URL in it
   * masked.
   */
  text(line: string): string {
    return this.#text(line);
  }

  /**
   * A runner event, with what the Redactor masks by field name masked.
   */
  event<E extends ArazzoRunnerEvent>(event: E): E {
    return this.#redactor ? this.#redactor.event(event) : event;
  }

  /**
   * Data to serialize, as a plain copy with every string masked as text is.
   */
  value(value: unknown): unknown {
    return maskValue(value, this.#text);
  }

  /**
   * Values as the outputs of the workflow run, with what the Redactor masks by name
   * masked, at any depth. The Redactor masks events, so they travel as the outputs of
   * the run's settled event.
   */
  outputs(run: WorkflowExecutionResult, values: Record<string, unknown>): Record<string, unknown> {
    return this.event({
      type: 'workflow:settled',
      timestamp: 0,
      runId: '',
      workflowId: run.workflowId,
      path: [],
      status: run.status,
      settledStatus: run.settledStatus,
      outputs: values,
    }).outputs;
  }

  /**
   * The result as a report serializes it: masked by name as outputs are, which masks
   * every output and criterion value at any depth (dependencies, sub-workflows,
   * transfers) and leaves the shape as it is, then every string as text is.
   */
  result(result: WorkflowExecutionResult): Record<string, unknown> {
    const values = withoutUndefined(result) as Record<string, unknown>;
    return this.value(this.outputs(result, values)) as Record<string, unknown>;
  }
}

export default Masking;
