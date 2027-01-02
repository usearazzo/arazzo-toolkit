import { omit } from 'ramda';
import { toValue } from '@speclynx/apidom-core';
import { isArrayElement, isObjectElement, type ObjectElement } from '@speclynx/apidom-datamodel';
import { url as urlUtils } from '@speclynx/apidom-reference/configuration/empty';
import {
  isSwaggerElement,
  isParameterElement,
  type ParameterElement as ParameterElement2,
} from '@speclynx/apidom-ns-openapi-2';
import {
  serializeCookie,
  cookieNameLenientValidator,
  cookieValueStrictPercentEncoder,
} from '@swaggerexpert/cookie';
import { identify, matches, parse, selectBestMatch } from '@swaggerexpert/media-types';
import { test as testPathTemplate } from 'openapi-path-templating';
import { isPlainObject } from 'ramda-adjunct';
import { evaluate as evaluateJSONPointer } from '@swaggerexpert/json-pointer';

// @ts-expect-error vendored swagger-client bundle has no type declarations
import { buildRequest, idFromPathMethodLegacy } from '../vendor/swagger-client.mjs';
import ParameterDelivery from '../client/ParameterDelivery.ts';
import ParameterIdentity from '../document/ParameterIdentity.ts';
import type HTTPClient from '../client/HTTPClient.ts';
import httpClientFetch from '../client/HTTPClientFetch.ts';
import type { OpenAPIOperationElement } from '../document/openapi-types.ts';
import type OpenAPIDocument from '../document/OpenAPIDocument.ts';
import type { DocumentLocation } from '../document/APIDocument.ts';
import type OpenAPIOperationRequest from '../client/OpenAPIOperationRequest.ts';
import type OpenAPIOperationResponse from '../client/OpenAPIOperationResponse.ts';
import type { OpenAPIOperationRequestInfo } from '../client/OpenAPIOperationResponse.ts';
import OpenAPIOperationResponseNormalizer from '../client/OpenAPIOperationResponseNormalizer.ts';
import OpenAPIOperationExtractor from '../extractor/OpenAPIOperationExtractor.ts';
import OpenAPIOperationNormalizer from '../normalizer/OpenAPIOperationNormalizer.ts';
import OpenAPIDocumentAssembler from '../assembler/OpenAPIDocumentAssembler.ts';
import ClientError from '../errors/ClientError.ts';
import type {
  OpenAPIOperationLocator,
  OpenAPIOperationSourceDescription,
} from './OpenAPIOperationLocatorNormalizer.ts';
import EventChannel from '../observability/EventChannel.ts';
import type { ArazzoRunnerObserver } from '../observability/ArazzoRunnerEvent.ts';
import type { OpenAPIOperationEvent } from '../observability/OpenAPIOperationEvent.ts';

/**
 * The Arazzo step a request is issued for: its `stepId`, and the `workflowId`
 * of the workflow it belongs to when the caller names one (step ids are only
 * unique within a workflow).
 * @public
 */
export interface RequestContextStep {
  readonly stepId: string;
  readonly workflowId?: string;
}

/**
 * Identifies the request a {@link RequestInterceptor} receives, so an
 * interceptor can target one operation or one step without matching on the
 * expanded URL.
 *
 * `operation` is always present: it is the operation's locator — its canonical
 * OpenAPI document URI, the JSON Pointer to it and, when the locator carries
 * one, the source description it was located through — plus the `operationId`
 * the document declares, if any. `step` is present only when the request is
 * issued for an Arazzo step, i.e. through the step executor (and so the runner); an
 * {@link OpenAPIOperationExecutor} used on its own receives it only when its
 * caller passes `step` in the execute options. Absent fields are omitted, never
 * `undefined`.
 * @public
 */
export interface RequestContext {
  readonly operation: {
    readonly documentURI: string;
    readonly jsonPointer: string;
    readonly operationId?: string;
    readonly sourceDescription?: OpenAPIOperationSourceDescription;
  };
  readonly step?: RequestContextStep;
}

/**
 * Decorates the built request before it is handed to the {@link HTTPClient}.
 *
 * Receives the finalized {@link OpenAPIOperationRequest} and may mutate it in
 * place or return a replacement; returning nothing keeps the received request.
 * May be synchronous or asynchronous. The second argument identifies what the
 * request is for (see {@link RequestContext}); an interceptor that has no use
 * for it may declare only the first.
 *
 * Interceptors run after the body is serialized (a plain-object or array body
 * is already a JSON string, so a signature covers the exact bytes sent) and
 * after newlines in header values are squashed, and before the request is
 * captured for `$request.*` and handed to the transport.
 * @public
 */
export type RequestInterceptor = (
  request: OpenAPIOperationRequest,
  context: RequestContext,
) => OpenAPIOperationRequest | void | Promise<OpenAPIOperationRequest | void>;

/**
 * The plain-JSON shape of the assembled document's one operation, as far as
 * declaring a parameter on it needs it.
 */
interface AssembledOperation {
  parameters?: unknown[];
}

/**
 * A caller-supplied parameter the operation does not declare, in a location
 * it can still be delivered to.
 */
interface UndeclaredParameter {
  readonly location: (typeof ParameterIdentity.LOCATIONS)[number];
  readonly name: string;
  readonly value: unknown;
}

const UNDECLARED_LOCATIONS = new Set<string>(ParameterIdentity.LOCATIONS);

// the header parameters OpenAPI 3 says SHALL be ignored, which buildRequest drops
const IGNORED_HEADERS = new Set(['accept', 'authorization', 'content-type']);

// the statuses fetch follows, when the response has a Location
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The credential for one security scheme, in the form the vendored
 * swagger-client applies it: the key or token itself (or `{ value }`) for an
 * `apiKey` or an `http` bearer scheme, `{ username, password }` for an `http`
 * basic scheme, and `{ token: { access_token, token_type } }` for an `oauth2`
 * or `openIdConnect` scheme.
 * @public
 */
export type OpenAPIOperationSecurityCredential =
  | string
  | { readonly value: string }
  | { readonly username: string; readonly password: string }
  | { readonly token: Readonly<Record<string, string>> };

/**
 * Credentials for the security schemes of an OpenAPI document, keyed by the
 * scheme name under `components.securitySchemes` (`securityDefinitions` in
 * OpenAPI 2.0).
 * @public
 */
export interface OpenAPIOperationSecurities {
  readonly authorized: Readonly<Record<string, OpenAPIOperationSecurityCredential>>;
}

/**
 * Options for executing an OpenAPI operation.
 *
 * All fields are forwarded to the vendored swagger-client `buildRequest`
 * (which owns parameter serialization, security application, and server URL
 * resolution), except `requestInterceptor`, which the executor runs between
 * building the request and sending it.
 *
 * Typed here are the options the runner itself drives and the ones callers
 * routinely reach for. The rest of `buildRequest`'s surface (`scheme`,
 * `parameterBuilders`, `attachContentTypeForEmptyPayload`, …) is deliberately
 * left untyped and passes through the bag's open tail unchanged — see
 * {@link OpenAPIOperationExecuteOptionsBag}.
 *
 * Arazzo is auth-agnostic, so credentials come from outside the workflow:
 * static ones for the security schemes the OpenAPI document declares go in
 * `securities`, and anything computed per request is applied with a
 * {@link RequestInterceptor}.
 * @public
 */
export interface OpenAPIOperationExecuteOptions {
  readonly parameters?: Record<string, unknown>;
  readonly requestBody?: unknown;
  /**
   * The media type of the request body, sent as the `Content-Type` header (the
   * Arazzo `requestBody.contentType`). Matched against the media types the
   * operation declares under `requestBody.content`, ignoring case and any
   * parameters it carries, and accepting a declared range (`type/*`, or the
   * all-media-types range) as covering a concrete type. The authored value is
   * sent in full whichever declaration it matched.
   *
   * The form media types are the exception: `application/x-www-form-urlencoded`
   * and `multipart/form-data` decide how the body is encoded, so they must be
   * declared exactly rather than by a range. A media type matching nothing
   * throws rather than sending an empty or wrongly encoded body.
   */
  readonly requestContentType?: string;
  /**
   * The media type to ask for in the response, sent as the `Accept` header.
   * When omitted, `Accept` is derived from the media types the operation
   * declares for its 2xx responses.
   */
  readonly responseContentType?: string;
  /**
   * The server to send the request to. A value matching a declared server's
   * `url` selects it and brings that server's variable defaults along; any
   * other value is used as the base URL directly, so pointing a workflow at
   * another environment needs no special option. Relative values resolve
   * against the document's own URL. Works the same for OpenAPI 2.0 and 3.x.
   *
   * Defaults to the first server the operation declares (for 2.0, the
   * document's `schemes`/`host`/`basePath`), resolved against the URL the
   * document was loaded from.
   */
  readonly server?: string;
  /**
   * Substitutions for a selected server's URL template, layered over the
   * variable defaults declared in the document. OpenAPI 3.x only, and only for
   * a declared server — an override carries no declared variables.
   */
  readonly serverVariables?: Record<string, string>;
  /**
   * Credentials for the security schemes of the operation's OpenAPI document.
   * Only the schemes the operation requires are applied, each where its
   * scheme says (header, query or cookie); an operation with an empty
   * `security` gets none.
   *
   * A request that carries an API key from here in a cookie, or in a header
   * other than `Authorization`, is not redirected, as the key would be sent to
   * the new address too: a redirect throws a {@link ClientError} that names the
   * address. Setting `request.redirect` in a {@link RequestInterceptor}
   * overrules this, and `'follow'` allows the redirect.
   */
  readonly securities?: OpenAPIOperationSecurities;
  readonly signal?: AbortSignal;
  /**
   * Identifies the run this call belongs to, stamped on the executor's events
   * (see {@link OpenAPIOperationEventBase.runId}). Consumed by the executor,
   * never sent. The workflow executor sets it for every step.
   */
  readonly runId?: string;
  /**
   * Runs after the executor-level interceptor, for this call only.
   */
  readonly requestInterceptor?: RequestInterceptor;
  /**
   * The Arazzo step this call is issued for, handed to both interceptors as
   * {@link RequestContext.step}. The step executor sets it; it is not
   * forwarded to `buildRequest`.
   */
  readonly step?: RequestContextStep;
}

/**
 * The execute options forwarded to {@link OpenAPIOperationExecutor.execute}.
 *
 * The {@link OpenAPIOperationExecuteOptions} fields are surfaced for
 * type-checked callers, while the open `Record` tail keeps the bag opaque so
 * the rest of `buildRequest`'s surface (`scheme`, `parameterBuilders`,
 * `attachContentTypeForEmptyPayload`, …) passes through untouched.
 *
 * Nothing routine belongs in the tail. `server` covers every case that once
 * needed a `contextUrl`, so reaching for that here means an edge case: tests
 * standing in for a document fetched over HTTP.
 *
 * Two kinds of entry are dropped rather than honored, since the executor owns
 * what they used to control. The operation target always comes from the
 * locator, so `operationId`/`operationPath` have no effect; and the options
 * only swagger-client's `execute()` ever read — `userFetch` and
 * `responseInterceptor`, which the runner replaces with `httpClient` and
 * `responseNormalizer` — never reach `buildRequest`.
 * @public
 */
export type OpenAPIOperationExecuteOptionsBag = OpenAPIOperationExecuteOptions &
  Record<string, unknown>;

/**
 * Options for the OpenAPIOperationExecutor.
 * @public
 */
export interface OpenAPIOperationExecutorOptions {
  /**
   * The transport that sends the built request and resolves with the raw
   * WHATWG `Response`. Defaults to {@link httpClientFetch} (global fetch).
   */
  readonly httpClient?: HTTPClient;
  /**
   * Decorates every built request (e.g. an `Authorization` header) before the
   * per-call interceptor from the execute options bag runs.
   */
  readonly requestInterceptor?: RequestInterceptor;
  /**
   * Normalizes the raw `Response` into the runner's response model. Defaults
   * to a fresh {@link OpenAPIOperationResponseNormalizer}.
   */
  readonly responseNormalizer?: OpenAPIOperationResponseNormalizer;
  /**
   * Extracts the operation element from its owning document. Defaults to a
   * fresh {@link OpenAPIOperationExtractor}.
   */
  readonly operationExtractor?: OpenAPIOperationExtractor;
  /**
   * Normalizes the extracted operation (servers, parameters, securities).
   * Defaults to a fresh {@link OpenAPIOperationNormalizer}.
   */
  readonly operationNormalizer?: OpenAPIOperationNormalizer;
  /**
   * Assembles the standalone OpenAPI document for the operation. Defaults to a
   * fresh {@link OpenAPIDocumentAssembler}.
   */
  readonly documentAssembler?: OpenAPIDocumentAssembler;
  /**
   * Receives the executor's events: the start and end of each operation's
   * normalization, its assembly, and the request sent and its response. See
   * {@link OpenAPIOperationEvent}.
   */
  readonly observer?: ArazzoRunnerObserver<OpenAPIOperationEvent>;
  /**
   * Reads the current time in milliseconds, stamped on each event. Defaults to
   * `performance.now`.
   */
  readonly now?: () => number;
  /**
   * Whether the `openapi:operation:request:*` events carry the request and
   * response bodies. Off by default.
   */
  readonly captureBodies?: boolean;
}

/**
 * Executes a single OpenAPI operation named by a canonical
 * {@link OpenAPIOperationLocator}.
 *
 * The pipeline extracts the operation from its owning document, normalizes it,
 * assembles a minimal standalone OpenAPI document containing just that
 * operation, builds the HTTP request with the vendored swagger-client
 * `buildRequest` (parameter serialization, securities, server resolution),
 * sends it through the pluggable {@link HTTPClient}, and normalizes the raw
 * `Response` into the runner's response model. A non-2xx status is a valid
 * outcome (judged by a step's `successCriteria`) and is returned, never
 * thrown; a transport failure, a response body that cannot be read in full
 * included, is wrapped as a {@link ClientError}. So is a redirect of a request
 * that carries an API key from `securities` (see
 * {@link OpenAPIOperationExecuteOptions.securities}).
 *
 * The executor is Arazzo-agnostic: it neither locates the operation (that is
 * the operation locator normalizer's concern) nor resolves parameters or
 * request bodies from runtime expressions (the step executor's concern). It
 * receives an already-resolved locator and an opaque bag of execute options,
 * and returns the normalized operation response carrying the request that was
 * actually sent, so `$url` / `$method` / `$request.*` can be evaluated after
 * execution.
 * @public
 */
class OpenAPIOperationExecutor {
  readonly #httpClient: HTTPClient;
  readonly #requestInterceptor: RequestInterceptor | undefined;
  readonly #responseNormalizer: OpenAPIOperationResponseNormalizer;
  readonly #operationExtractor: OpenAPIOperationExtractor;
  readonly #operationNormalizer: OpenAPIOperationNormalizer;
  readonly #documentAssembler: OpenAPIDocumentAssembler;
  readonly #captureBodies: boolean;
  // emits only while `hasObservers`, so an unobserved block builds no events
  readonly #events: EventChannel<OpenAPIOperationEvent>;

  constructor(options: OpenAPIOperationExecutorOptions = {}) {
    this.#httpClient = options.httpClient ?? httpClientFetch;
    this.#requestInterceptor = options.requestInterceptor;
    this.#responseNormalizer =
      options.responseNormalizer ?? new OpenAPIOperationResponseNormalizer();
    this.#operationExtractor = options.operationExtractor ?? new OpenAPIOperationExtractor();
    this.#operationNormalizer = options.operationNormalizer ?? new OpenAPIOperationNormalizer();
    this.#documentAssembler = options.documentAssembler ?? new OpenAPIDocumentAssembler();
    this.#events = new EventChannel({ observer: options.observer, now: options.now });
    this.#captureBodies = options.captureBodies ?? false;
  }

  /**
   * Executes the located operation, returning the normalized operation
   * response.
   *
   * `executeOptions` is an opaque bag of `buildRequest` options (e.g. resolved
   * `parameters`, a `requestBody` and its `requestContentType`, or a `server`).
   * The operation target always takes precedence over it: the
   * locator's JSON Pointer selects the operation in the assembled document, so
   * `operationId`/`operationPath` entries in the bag cannot hijack the
   * operation.
   */
  async execute(
    locator: OpenAPIOperationLocator,
    executeOptions: OpenAPIOperationExecuteOptionsBag = {},
  ): Promise<OpenAPIOperationResponse> {
    // extraction validates the locator first: a pointer naming anything but an
    // operation would otherwise crash inside normalization
    const operation = this.#operationExtractor.extractByPointer(
      locator.document,
      locator.jsonPointer,
    );
    // the legacy id (`{method}-{path}`) matches regardless of an explicit
    // `operationId` in the assembled document
    const operationId = idFromPathMethodLegacy(
      toValue(operation.meta.get('path')) as string,
      toValue(operation.meta.get('http-method')) as string,
    ) as string;
    const pathTemplate = toValue(operation.meta.get('path')) as string;
    // the path is appended to the server URL as is, so a malformed one could change
    // the host: `https://example.com` and `.other.example/x`
    if (!testPathTemplate(pathTemplate)) {
      throw new ClientError(`Path "${pathTemplate}" is not a valid path template`, {
        operationPath: locator.jsonPointer,
      });
    }
    // the interceptor and step are consumed here, the target always comes from
    // the locator, and the transport is the httpClient, so none of these
    // reach buildRequest
    const { requestInterceptor, step, runId } = executeOptions;
    // the operation as extracted from its own document, before normalizing
    // copies it, carries where it is written; located once, and only for an
    // observer.
    let located: DocumentLocation | undefined;
    const location = (): DocumentLocation => (located ??= locator.document.locationOf(operation));
    const declaredOperationId = toValue(operation.operationId);
    const context: RequestContext = {
      operation: {
        documentURI: locator.document.uri,
        jsonPointer: locator.jsonPointer,
        ...(typeof declaredOperationId === 'string' ? { operationId: declaredOperationId } : {}),
        ...(locator.sourceDescription === undefined
          ? {}
          : { sourceDescription: { ...locator.sourceDescription } }),
      },
      // a copy, so an interceptor editing it cannot rewrite the caller's object
      // (the step executor reuses it to attribute errors)
      ...(step === undefined ? {} : { step: { ...step } }),
    };

    if (this.#events.hasObservers) {
      this.#events.emit({
        type: 'openapi:operation:normalize:start',
        ...context,
        runId,
        location: location(),
      });
    }
    const normalizedOperation = await this.#operationNormalizer.normalize(
      operation,
      locator.document,
    );
    if (this.#events.hasObservers) {
      this.#events.emit({
        type: 'openapi:operation:normalize:settled',
        ...context,
        runId,
        location: location(),
      });
    }
    const assembled = this.#documentAssembler.assemble(normalizedOperation, locator.document);
    if (this.#events.hasObservers) {
      this.#events.emit({
        type: 'openapi:operation:assembled',
        ...context,
        runId,
        location: location(),
      });
    }

    const rest = omit(
      [
        'requestInterceptor',
        'step',
        'runId',
        'operationId',
        'operationPath',
        'userFetch',
        'responseInterceptor',
      ],
      executeOptions,
    );

    // each step derives the next options rather than editing in place
    const withServer = this.#applyServerOptions(rest, normalizedOperation, locator.document);
    const withBody = this.#adaptRequestBody(
      withServer,
      normalizedOperation,
      locator.document,
      locator.jsonPointer,
    );
    const withContentType = this.#adaptRequestContentType(
      withBody,
      normalizedOperation,
      locator.document,
      locator.jsonPointer,
    );
    const buildOptions = this.#adaptQuerystring(withContentType, normalizedOperation);

    const undeclared = this.#undeclaredParameters(buildOptions.parameters, normalizedOperation);
    const spec = assembled.toJSON();
    this.#declareURLParameters(
      spec,
      undeclared,
      pathTemplate,
      toValue(operation.meta.get('pointer')) as string,
      locator,
    );
    this.#rejectCredentialsWithoutScheme(
      spec,
      normalizedOperation,
      buildOptions.securities as OpenAPIOperationSecurities | undefined,
      locator,
    );

    let request: OpenAPIOperationRequest;
    try {
      request = buildRequest({ ...buildOptions, spec, operationId }) as OpenAPIOperationRequest;
    } catch (error: unknown) {
      throw new ClientError('Failed to build request for OpenAPI operation', {
        operationPath: locator.jsonPointer,
        cause: error,
      });
    }

    // a differing value means #adaptRequestContentType swapped the authored
    // media type for the declared one so the body would attach; the header
    // still goes out as authored, parameters and all
    const authoredContentType = executeOptions.requestContentType;
    if (
      typeof authoredContentType === 'string' &&
      buildOptions.requestContentType !== authoredContentType
    ) {
      request.headers['Content-Type'] = authoredContentType;
    }

    this.#deliverHeadersAndCookies(request, undeclared);
    request = await this.#finalizeRequest(request, requestInterceptor, context);

    // a redirect mode an interceptor has set is left alone. A copy, so that a request
    // the interceptor reuses does not come back with the mode set here
    const stopsAtRedirect =
      request.redirect === undefined &&
      this.#carriesAPIKey(
        spec,
        normalizedOperation,
        buildOptions.securities as OpenAPIOperationSecurities | undefined,
      );
    if (stopsAtRedirect) request = { ...request, redirect: 'manual' };

    // capture the request as sent, so `$url` / `$method` / `$request.*` can be
    // evaluated after execution; headers are copied so a transport-side
    // mutation cannot rewrite the record
    const requestInfo: OpenAPIOperationRequestInfo = {
      url: request.url,
      method: request.method,
      headers: { ...request.headers },
      body: request.body,
    };

    if (this.#events.hasObservers) {
      this.#events.emit({
        type: 'openapi:operation:request:start',
        ...context,
        runId,
        location: location(),
        request: {
          method: request.method,
          url: request.url,
          headers: request.headers,
          ...(this.#captureBodies ? { body: request.body } : {}),
        },
      });
    }

    let rawResponse: Response;
    try {
      rawResponse = await this.#httpClient(request);
    } catch (error: unknown) {
      throw new ClientError('OpenAPI operation request failed', {
        operationPath: locator.jsonPointer,
        uri: locator.document.uri,
        cause: error,
      });
    }

    if (stopsAtRedirect) this.#rejectRedirect(rawResponse, request.url, locator);

    // the transport resolves once the headers are in, so a connection lost
    // while the body streams fails here, inside the normalizer that reads it,
    // and is as much a transport failure as a request that never got a
    // response. Anything else the normalizer throws is reported the same way:
    // either way there is no response to hand to the step.
    let response: OpenAPIOperationResponse;
    try {
      response = await this.#responseNormalizer.normalize(rawResponse, requestInfo);
    } catch (error: unknown) {
      throw new ClientError('OpenAPI operation response could not be read', {
        operationPath: locator.jsonPointer,
        uri: locator.document.uri,
        cause: error,
      });
    }
    if (this.#events.hasObservers) {
      this.#events.emit({
        type: 'openapi:operation:request:settled',
        ...context,
        runId,
        location: location(),
        response: {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          size: response.size,
          ...(this.#captureBodies ? { body: response.body } : {}),
        },
      });
    }
    return response;
  }

  /**
   * The `{in}.{name}`-keyed parameters (see {@link ParameterDelivery}) in a
   * header, query, cookie, path or querystring location that the operation
   * does not declare. `buildRequest` delivers only what the operation declares, yet a
   * step's parameters are what its author asked to send — an `Authorization`
   * header carrying a token from an earlier step most of all, which OpenAPI 3
   * cannot even declare. A declared `Accept`, `Authorization` or
   * `Content-Type` header parameter counts as undeclared too: `buildRequest`
   * drops it for OpenAPI 3, as that specification requires, and for 2.0
   * delivering it here sends the same value. A key without a location — a
   * direct caller's bare name — is left to `buildRequest`: it names no
   * location to deliver to.
   */
  #undeclaredParameters(
    parameters: unknown,
    operation: OpenAPIOperationElement,
  ): UndeclaredParameter[] {
    if (!isPlainObject(parameters)) return [];
    const declared = new Set(
      this.#declaredParameters(operation).map((parameter) =>
        ParameterDelivery.keyFor(
          toValue(parameter.get('in')) as string,
          toValue(parameter.get('name')) as string,
        ),
      ),
    );

    return Object.entries(parameters as Record<string, unknown>).flatMap(([key, value]) => {
      const separator = key.indexOf('.');
      const location = key.slice(0, separator);
      const name = key.slice(separator + 1);
      // an unresolved expression or a null delivers nothing, as buildRequest
      // does for a declared parameter
      if (
        separator === -1 ||
        !UNDECLARED_LOCATIONS.has(location) ||
        value === undefined ||
        value === null
      ) {
        return [];
      }
      const ignored = location === 'header' && IGNORED_HEADERS.has(name.toLowerCase());
      return declared.has(key) && !ignored
        ? []
        : [{ location, name, value } as UndeclaredParameter];
    });
  }

  /**
   * The Parameter Objects the operation declares, its path item's included.
   */
  #declaredParameters(operation: OpenAPIOperationElement): ObjectElement[] {
    return (isArrayElement(operation.parameters) ? [...operation.parameters] : []).filter(
      isObjectElement,
    );
  }

  /**
   * Rejects credentials given for a security requirement whose scheme the
   * assembled document lacks: a component name the entry document does not
   * declare, or an OpenAPI 3.2 URI that resolves to no Security Scheme
   * Object. `buildRequest` would otherwise fail on the missing definition with
   * an internal error. A requirement without credentials is left alone, as
   * `security` lists alternatives and another one may apply.
   */
  #rejectCredentialsWithoutScheme(
    spec: unknown,
    operation: OpenAPIOperationElement,
    securities: OpenAPIOperationSecurities | undefined,
    locator: OpenAPIOperationLocator,
  ): void {
    const authorized = securities?.authorized ?? {};
    const { names, schemes } = this.#requiredSchemes(spec, operation);

    const key = names.find(
      (name) => Object.hasOwn(authorized, name) && !Object.hasOwn(schemes, name),
    );
    if (key === undefined) return;

    throw new ClientError(
      `Credentials were given for security scheme "${key}", which resolves to no ` +
        `Security Scheme Object in the OpenAPI document at "${locator.document.uri}"`,
      { operationPath: locator.jsonPointer },
    );
  }

  /**
   * The names of the security schemes the operation requires, its document's when
   * it has no `security` of its own, and the Security Scheme Objects by name.
   */
  #requiredSchemes(
    spec: unknown,
    operation: OpenAPIOperationElement,
  ): { names: string[]; schemes: Record<string, unknown> } {
    const { components, securityDefinitions } = spec as {
      components?: { securitySchemes?: Record<string, unknown> };
      securityDefinitions?: Record<string, unknown>;
    };
    const requirements = (toValue(operation.security) ?? []) as Record<string, unknown>[];
    return {
      names: requirements.flatMap((requirement) => Object.keys(requirement)),
      schemes: components?.securitySchemes ?? securityDefinitions ?? {},
    };
  }

  /**
   * Whether `buildRequest` applies an API key from `securities` that a redirect
   * would pass on to another host: one in a header other than `Authorization`,
   * which `fetch` drops on the way there, or in a cookie, which older Node.js
   * releases such as 18.17 do not drop.
   */
  #carriesAPIKey(
    spec: unknown,
    operation: OpenAPIOperationElement,
    securities: OpenAPIOperationSecurities | undefined,
  ): boolean {
    const { names, schemes } = this.#requiredSchemes(spec, operation);
    return names.some((name) => {
      // buildRequest skips an empty credential
      if (!securities?.authorized?.[name]) return false;
      const scheme = schemes[name] as { type?: string; in?: string; name?: string };
      if (scheme.type !== 'apiKey') return false;
      if (scheme.in === 'cookie') return true;
      // not `in: header` only: for OpenAPI 2.0, buildRequest sends a key with a mistyped
      // or missing `in` as a header
      return scheme.in !== 'query' && scheme.name?.toLowerCase() !== 'authorization';
    });
  }

  /**
   * Throws for a response that redirects the request. Any other `3xx` is left for
   * the step to judge, as `fetch` leaves it. The address is named without the
   * parts that can hold secrets, since the message ends up in logs.
   */
  #rejectRedirect(response: Response, requestURL: string, locator: OpenAPIOperationLocator): void {
    const location = response.headers.get('location');
    // a browser hides the status and the address
    const isOpaque = response.type === 'opaqueredirect';
    if (!isOpaque && !(REDIRECT_STATUSES.has(response.status) && location !== null)) return;

    // nobody reads the body: left open, it would hold the connection. The body of a
    // custom client can be a Node.js stream, which has no cancel
    response.body?.cancel?.().catch(() => {});

    let address = '';
    if (location !== null) {
      try {
        const url = new URL(location, requestURL);
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        address = ` to "${url.href}"`;
      } catch {
        // not an address, so there is none to name
      }
    }
    throw new ClientError(
      `OpenAPI operation request was redirected${address}, and stopped because it carries an ` +
        `API key from "securities". To allow the redirect, set request.redirect = 'follow' in ` +
        `a request interceptor`,
      { operationPath: locator.jsonPointer, uri: locator.document.uri },
    );
  }

  /**
   * Delivers the one `querystring` parameter a caller passes to the one the
   * operation declares, whatever their names. OpenAPI 3.2 allows at most one
   * per operation and does not serialize its name, so Arazzo names it freely
   * (`searchParams`, `filterParams`); matching by name would send the value
   * as a second, undeclared querystring that bypasses the declared `content`.
   */
  #adaptQuerystring(
    buildOptions: Record<string, unknown>,
    operation: OpenAPIOperationElement,
  ): Record<string, unknown> {
    const { parameters } = buildOptions;
    if (!isPlainObject(parameters)) return buildOptions;
    const declared = this.#declaredParameters(operation).find(
      (parameter) => toValue(parameter.get('in')) === 'querystring',
    );
    if (declared === undefined) return buildOptions;

    const target = ParameterDelivery.keyFor('querystring', toValue(declared.get('name')) as string);
    const prefix = ParameterDelivery.keyFor('querystring', '');
    const given = Object.keys(parameters).filter((key) => key.startsWith(prefix));
    if (given.length !== 1 || given[0] === target) return buildOptions;

    const { [given[0]!]: value, ...rest } = parameters as Record<string, unknown>;
    return { ...buildOptions, parameters: { ...rest, [target]: value } };
  }

  /**
   * Declares the undeclared query, path and querystring parameters on the
   * assembled operation, so `buildRequest` serializes and encodes them as it
   * does declared ones. A path parameter is declared only when the path has
   * its `{name}` template expression; otherwise there is nowhere to put it, and
   * that authoring error throws {@link ClientError} rather than sending a
   * request without it. A querystring parameter is declared without `content`,
   * so only a string, taken as an already serialized query string, can be sent.
   */
  #declareURLParameters(
    spec: unknown,
    undeclared: readonly UndeclaredParameter[],
    path: string,
    pointer: string,
    locator: OpenAPIOperationLocator,
  ): void {
    // the assembled document keeps the operation where its pointer says
    const operation = evaluateJSONPointer<AssembledOperation>(spec, pointer);
    const isSwagger = isSwaggerElement(locator.document.parseResult.api);
    for (const { location, name } of undeclared) {
      if (location === 'querystring') {
        (operation.parameters ??= []).push({ name, in: location });
        continue;
      }
      if (location !== 'query' && location !== 'path') continue;
      if (location === 'path' && !path.includes(`{${name}}`)) {
        throw new ClientError(
          `Path parameter "${name}" is not declared by the operation and its path "${path}" ` +
            `has no "{${name}}" to substitute it into`,
          { operationPath: locator.jsonPointer },
        );
      }
      const required = location === 'path';
      (operation.parameters ??= []).push(
        isSwagger
          ? { name, in: location, required, type: 'string' }
          : { name, in: location, required, schema: {} },
      );
    }
  }

  /**
   * Sets the undeclared header parameters on the built request and appends the
   * undeclared cookie parameters to its `Cookie` header. A header replaces any
   * value the build gave it under any spelling — the default `Accept`, say —
   * since the step naming it is the more specific intent. OpenAPI 2.0 has no
   * cookie location, so its cookies always go this way.
   */
  #deliverHeadersAndCookies(
    request: OpenAPIOperationRequest,
    undeclared: readonly UndeclaredParameter[],
  ): void {
    const present = (name: string): string | undefined =>
      Object.keys(request.headers).find((header) => header.toLowerCase() === name.toLowerCase());

    for (const { location, name, value } of undeclared) {
      if (location !== 'header') continue;
      const built = present(name);
      if (built !== undefined) delete request.headers[built];
      request.headers[name] = this.#stringify(value);
    }

    const cookies = undeclared
      .filter(({ location }) => location === 'cookie')
      .map(({ name, value }): [string, string] => [name, this.#stringify(value)]);
    if (cookies.length === 0) return;
    // serialized as buildRequest serializes a declared cookie, so a `;` in the
    // value is percent-encoded rather than splitting it into further cookies
    const serialized = serializeCookie(cookies, {
      encoders: { value: cookieValueStrictPercentEncoder },
      validators: { name: cookieNameLenientValidator },
    });
    const cookieHeader = present('Cookie') ?? 'Cookie';
    const existing = request.headers[cookieHeader];
    request.headers[cookieHeader] = existing ? `${existing}; ${serialized}` : serialized;
  }

  /**
   * A header or cookie value with no schema to serialize it by, the way
   * OpenAPI's default for those locations (`simple` and `form`, not exploded)
   * serializes a declared one: an array as `a,b`, an object as `k,v,k2,v2`,
   * anything else via `String()`.
   */
  #stringify(value: unknown): string {
    if (Array.isArray(value)) return value.map(String).join(',');
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).flat().map(String).join(',');
    }
    return String(value);
  }

  /**
   * Derives where the request is sent, returning the options to build with.
   *
   * swagger-client already selects a declared server, substitutes its variables
   * and resolves relative URLs — the one thing it gets wrong is what to do with
   * a `server` matching nothing it declared, which it silently swaps for the
   * first declared server. Here that value becomes an override instead: the URL
   * you name is the URL that is called, whatever the document declares. Passing
   * it as `baseURL` bypasses swagger-client's own server resolution, which also
   * makes `server` work on Swagger 2.0, where it is otherwise ignored.
   *
   * A relative server resolves against the URL the document was loaded from,
   * which is what `contextUrl` means, so it is derived rather than asked for.
   * Only an HTTP(S) document URL qualifies. Swagger 2.0 falls back to the
   * context URL's protocol when the document declares no `schemes`, so a `file:`
   * URL would yield `file://host/basePath` instead of `http://…`. The registry
   * normalizes `file:` URIs to bare filesystem paths, which carry no protocol
   * and are harmless, so this is a guard on the invariant rather than on a
   * reachable state today. A caller-supplied `contextUrl` still wins, for
   * resolving against somewhere the document did not come from.
   */
  #applyServerOptions(
    buildOptions: Record<string, unknown>,
    operation: OpenAPIOperationElement,
    document: OpenAPIDocument,
  ): Record<string, unknown> {
    const resolved =
      buildOptions.contextUrl === undefined && urlUtils.isHttpUrl(document.uri)
        ? { ...buildOptions, contextUrl: document.uri }
        : buildOptions;

    const { server, ...withoutServer } = resolved;
    if (typeof server !== 'string') return resolved;

    // the operation normalizer has already inherited servers down from the
    // document root, including the spec's default `[{ url: '/' }]`. spread into
    // a real array rather than using ArrayElement's own find(), which returns an
    // empty ArrayElement on a miss — truthy, so every server would look declared.
    // the members are Server elements, but isObjectElement keeps this one code
    // path valid for every version: isServerElement is per-namespace, and the
    // 3.1 one rejects 3.0 servers
    const servers = operation.get('servers');
    const declared = isArrayElement(servers) ? [...servers] : [];
    const isDeclared = declared.some(
      (candidate) => isObjectElement(candidate) && toValue(candidate.get('url')) === server,
    );
    if (isDeclared) return resolved;

    const baseURL = urlUtils.hasProtocol(server)
      ? server
      : urlUtils.resolve((resolved.contextUrl as string | undefined) ?? '', server);

    // buildRequest concatenates the base and the path verbatim, so a trailing
    // slash would double up. swagger-client trims one in its own resolution too
    return { ...withoutServer, baseURL: baseURL.replace(/\/$/, '') };
  }

  /**
   * Reconciles the requested body media type with the ones the operation
   * declares, returning the options to build with. A rewritten
   * `requestContentType` is what tells `execute` to restore the authored value
   * onto the header afterwards.
   *
   * swagger-client attaches the body only when `requestContentType` is an exact
   * key of `requestBody.content`, and otherwise drops the body *and* the header
   * without a word. Media types are richer than that: they carry optional
   * parameters and their names are case-insensitive, so the Arazzo
   * `application/json; charset=utf-8` and `Application/JSON` both name a
   * declared `application/json`. Both are matched here, the request is built
   * under the declared spelling, and the authored value is restored onto the
   * header afterwards. A type naming nothing declared is an authoring error and
   * is raised rather than turned into an empty request.
   *
   * Only OpenAPI 3.x declares media types this way. A Swagger 2.0 operation has
   * no `requestBody` to check against, so its content type passes through for
   * `consumes` to govern.
   */
  #adaptRequestContentType(
    buildOptions: Record<string, unknown>,
    operation: OpenAPIOperationElement,
    document: OpenAPIDocument,
    jsonPointer: string,
  ): Record<string, unknown> {
    const requested = buildOptions.requestContentType;
    if (typeof requested !== 'string' || buildOptions.requestBody === undefined) {
      return buildOptions;
    }
    if (isSwaggerElement(document.parseResult.api)) return buildOptions;

    const requestBody = operation.get('requestBody');
    const content = isObjectElement(requestBody) ? requestBody.get('content') : undefined;
    if (!isObjectElement(content)) {
      throw new ClientError(
        `Request body media type "${requested}" cannot be sent: the operation declares ` +
          'no request body content. Omit the content type to send the payload as-is',
        { operationPath: jsonPointer },
      );
    }

    const declared = content.keys() as string[];
    if (declared.includes(requested)) return buildOptions;

    // a range or a malformed value names no concrete media type to send
    if (identify(requested) !== 'media-type') {
      throw new ClientError(`Request body media type "${requested}" is not a valid media type`, {
        operationPath: jsonPointer,
      });
    }

    // a form media type decides how the body is encoded, and buildRequest applies
    // that encoding only for an exactly declared type. matching one against a
    // range would put a JSON body behind a form Content-Type
    const isFormEncoded =
      matches('application/x-www-form-urlencoded', requested) ||
      matches('multipart/form-data', requested);

    // otherwise a declared range covers a concrete type, so `*/*` (what several
    // generators emit by default) accepts anything; the most specific wins.
    // parameters on one side only (a declared `charset=utf-8`) describe the
    // content rather than constrain it, while conflicting ones never match
    const candidates = isFormEncoded
      ? declared.filter((mediaType) => identify(mediaType) === 'media-type')
      : declared;
    const match = selectBestMatch(candidates, requested, { parameterMatching: 'compatible' });
    if (match === null) {
      throw new ClientError(
        isFormEncoded
          ? `Request body media type "${requested}" must be declared by the operation exactly, ` +
              `since it decides how the body is encoded (declared: [${declared.join(', ')}])`
          : `Request body media type "${requested}" is not declared by the operation ` +
              `(declared: [${declared.join(', ')}])`,
        { operationPath: jsonPointer },
      );
    }

    return { ...buildOptions, requestContentType: match };
  }

  /**
   * Routes a request body through the convention the target OpenAPI version
   * uses, leaving OpenAPI 3.x calls untouched.
   *
   * Swagger 2.0 has no request body concept — the payload is an ordinary
   * parameter declared `in: body`, or a set of `in: formData` ones — so it must
   * travel through `parameters` under the names the operation declares. Arazzo
   * cannot express that itself (its parameter `in` allows only `path`, `query`,
   * `querystring`, `header`, and `cookie`), which is why the translation lives
   * here, where the assembled document has those parameters dereferenced and
   * inherited.
   *
   * The payload travels under {@link ParameterDelivery} keys
   * (`body.{name}`, `formData.{name}`), never bare names: a bare key would
   * capture a same-named parameter in another location — 2.0 legally declares
   * e.g. `petId` in `path` and in `formData` at once — per the lookup order
   * documented on {@link ParameterDelivery}.
   *
   * A *bare* `parameters` entry bearing a payload target's name is rejected
   * with {@link ClientError} rather than resolved either way: before the
   * qualified keys the payload silently overwrote it, with them the payload's
   * qualified key silently outranks it at the client's lookup — both wrong
   * for somebody, so the ambiguity is reported instead. Such an
   * entry can come from a direct caller mixing bare parameters with a request
   * body.
   */
  #adaptRequestBody(
    buildOptions: Record<string, unknown>,
    operation: OpenAPIOperationElement,
    document: OpenAPIDocument,
    jsonPointer: string,
  ): Record<string, unknown> {
    if (!isSwaggerElement(document.parseResult.api) || buildOptions.requestBody === undefined) {
      return buildOptions;
    }

    const { requestBody, parameters: given, ...rest } = buildOptions;
    const callerParameters = given as Record<string, unknown> | undefined;
    // an operation declaring none leaves `parameters` absent rather than empty,
    // and that case still has to reach the throw below
    const declared = operation.parameters;
    const parameters = (
      isArrayElement(declared) ? [...declared.filter(isParameterElement)] : []
    ) as ParameterElement2[];

    // the body parameter's name is arbitrary, so the payload wins over a
    // same-keyed entry the caller supplied
    const body = parameters.find((parameter) => toValue(parameter.in) === 'body');
    if (body !== undefined) {
      const name = toValue(body.name) as string;
      this.#rejectBarePayloadConflicts(callerParameters, [name], jsonPointer);
      return {
        ...rest,
        parameters: {
          ...callerParameters,
          [ParameterDelivery.keyFor('body', name)]: requestBody,
        },
      };
    }

    // formData models each field as its own parameter, so the payload's keys
    // are the parameter names; buildRequest reports any that do not match
    const hasForm = parameters.some((parameter) => toValue(parameter.in) === 'formData');
    if (hasForm) {
      if (!isPlainObject(requestBody)) {
        throw new ClientError(
          'Request body cannot be sent: the OpenAPI 2.0 operation carries it in "formData" ' +
            'parameters, so the payload must be an object keyed by their names',
          { operationPath: jsonPointer },
        );
      }
      const payload = requestBody as Record<string, unknown>;
      this.#rejectBarePayloadConflicts(callerParameters, Object.keys(payload), jsonPointer);
      const merged: Record<string, unknown> = { ...callerParameters };
      for (const [field, value] of Object.entries(payload)) {
        merged[ParameterDelivery.keyFor('formData', field)] = value;
      }
      return { ...rest, parameters: merged };
    }

    throw new ClientError(
      'Request body cannot be sent: the OpenAPI 2.0 operation declares no "body" or ' +
        '"formData" parameter to carry it',
      { operationPath: jsonPointer },
    );
  }

  /**
   * Rejects bare `parameters` entries bearing the names the payload is about
   * to be delivered under — the client would silently drop such an entry in
   * favor of the payload's qualified key (see
   * {@link OpenAPIOperationExecutor.#adaptRequestBody}).
   */
  #rejectBarePayloadConflicts(
    callerParameters: Record<string, unknown> | undefined,
    payloadNames: readonly string[],
    jsonPointer: string,
  ): void {
    if (callerParameters === undefined) return;
    const conflicts = payloadNames.filter((name) => Object.hasOwn(callerParameters, name));
    if (conflicts.length === 0) return;
    throw new ClientError(
      `Request body cannot be sent: bare parameter ${conflicts.length === 1 ? 'entry' : 'entries'} ` +
        `[${conflicts.join(', ')}] would displace the payload at delivery. Supply the ` +
        `parameter under its "{in}.{name}" key, or drop the duplicate`,
      { operationPath: jsonPointer },
    );
  }

  /**
   * Applies the wire-level fixups swagger-client performs between building a
   * request and fetching it, and runs the request interceptors: the
   * executor-level one first, the per-call one from the options bag second.
   *
   * Ported rather than imported: upstream keeps them inline in `execute()` and
   * `http()`, which also fetch and throw on a non-2xx. Diff against those two
   * when bumping swagger-client.
   */
  async #finalizeRequest(
    request: OpenAPIOperationRequest,
    perCallInterceptor: RequestInterceptor | undefined,
    context: RequestContext,
  ): Promise<OpenAPIOperationRequest> {
    let finalized = request;
    const { body } = request;
    const isJSONValue =
      isPlainObject(body) || Array.isArray(body) || ['number', 'boolean'].includes(typeof body);

    // JSON-encode plain-object and array bodies, exactly as swagger-client's
    // execute() does before handing the request to its transport
    if (finalized.body && (isPlainObject(finalized.body) || Array.isArray(finalized.body))) {
      finalized.body = JSON.stringify(finalized.body);
    }

    // an embedded newline makes a header value invalid per the Fetch standard,
    // so fetch throws a TypeError before sending anything. squashing repairs it,
    // and since the request is captured after this, the record shows the value
    // that actually went out
    Object.keys(finalized.headers).forEach((headerName) => {
      const value = finalized.headers[headerName];
      if (typeof value === 'string') {
        finalized.headers[headerName] = value.replace(/\n+/g, ' ');
      }
    });

    finalized = (await this.#requestInterceptor?.(finalized, context)) ?? finalized;
    finalized = (await perCallInterceptor?.(finalized, context)) ?? finalized;

    // no declared type, parameter or interceptor names what is sent: a JSON value
    // is labelled here, a text or a `Blob` by the transport
    const isLabelled = Object.keys(finalized.headers).some(
      (name) => name.toLowerCase() === 'content-type',
    );
    if (isJSONValue && !isLabelled && typeof finalized.body !== 'object') {
      finalized.headers['Content-Type'] = 'application/json';
    }

    // for multipart/form-data, remove the content-type so the transport sets
    // one carrying the boundary of the FormData it encodes. one that names a
    // boundary is kept when the body is not a FormData: whoever built that
    // body chose the boundary
    const encodedByTransport = finalized.body instanceof FormData;
    for (const name of Object.keys(finalized.headers)) {
      const contentType = finalized.headers[name];
      if (name.toLowerCase() !== 'content-type' || typeof contentType !== 'string') continue;
      if (!/multipart\/form-data/i.test(contentType)) continue;
      const boundary = parse(contentType, { type: 'media-type' }).tree?.parameters.boundary;
      if (encodedByTransport || !boundary?.trim()) delete finalized.headers[name];
    }
    return finalized;
  }
}

export default OpenAPIOperationExecutor;
