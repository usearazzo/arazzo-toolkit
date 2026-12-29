import { toValue } from '@speclynx/apidom-core';
import { isArrayElement } from '@speclynx/apidom-datamodel';
import { dereferenceOpenAPIElement, defaultDereferenceOpenAPIOptions } from '@usearazzo/resolver';
import {
  mergeOptions,
  UnresolvableReferenceError,
  type ApiDOMReferenceOptions,
} from '@speclynx/apidom-reference/configuration/empty';
import {
  evaluate,
  compile,
  testJSONPointer,
  type JSONPointer,
} from '@speclynx/apidom-json-pointer';
import OpenAPI31DereferenceStrategy from '@speclynx/apidom-reference/dereference/strategies/openapi-3-1';
import type { PartialOptions } from '@usearazzo/parser';
import {
  isPathItemElement,
  refractorPluginNormalizeServers,
  refractorPluginNormalizeParameters,
  refractorPluginNormalizeSecurityRequirements,
  type OpenApi3_1Element,
  type OperationElement,
  type PathItemElement,
} from '@speclynx/apidom-ns-openapi-3-1';

import type OpenAPIDocument from '../document/OpenAPIDocument.ts';
import NormalizationError from '../errors/NormalizationError.ts';
import { providerOptionsOverride as openAPIProviderOptions } from '../registry/providers/OpenAPIDocumentRegistryProvider.ts';

/**
 * Skips an unresolvable reference the request can be sent without: one in the
 * `responses` or `callbacks` of the operation, or a Security Requirement naming a
 * scheme that does not resolve. `security` lists alternatives, so another one may
 * still authorize the request. The executor reports it only when credentials were
 * given for that scheme. Any other one still fails the dereference.
 */
const skipUnneededReference =
  (operation?: OperationElement) =>
  (error: UnresolvableReferenceError): void => {
    const { type, location, trace } = error as UnresolvableReferenceError & {
      type?: string;
      location?: string;
      trace?: { location: string }[];
    };
    if (type === 'securityRequirement') return;
    // where the operation leads to it, however many references away it is
    const origin = trace?.[0]?.location ?? location;
    const pointer = toValue(operation?.meta.get('pointer'));
    if (origin?.startsWith(`${pointer}/responses/`)) return;
    if (origin?.startsWith(`${pointer}/callbacks/`)) return;
    throw error;
  };

/**
 * Options for normalizing an OpenAPI 3.1 operation.
 * @public
 */
export type OpenAPI31OperationNormalizerOptions = PartialOptions<ApiDOMReferenceOptions>;

const normalizerOptionsOverride = mergeOptions(openAPIProviderOptions as ApiDOMReferenceOptions, {
  dereference: {
    strategies: [new OpenAPI31DereferenceStrategy()],
  },
});

/**
 * Version-specific normalization for OpenAPI 3.1 operations.
 *
 * Dereferences the operation subtree and handles merging of servers,
 * parameters, and security from path item and root levels.
 * Same inheritance rules as 3.0 but with JSON Schema $id semantics
 * for schema resolution.
 * @public
 */
class OpenAPI31OperationNormalizer {
  readonly #options: ApiDOMReferenceOptions;

  constructor(options: OpenAPI31OperationNormalizerOptions = {}) {
    this.#options = mergeOptions(normalizerOptionsOverride, options);
  }

  async normalize(
    operation: OperationElement,
    document: OpenAPIDocument,
  ): Promise<OperationElement> {
    const operationPointer = toValue(operation.meta.get('pointer')) as JSONPointer;

    if (!testJSONPointer(operationPointer)) {
      throw new NormalizationError(
        `Operation is missing valid "pointer" metadata. Was it produced by OpenAPIOperationExtractor?`,
        { operationId: toValue(operation.operationId), uri: document.uri, operationPointer },
      );
    }

    const pathItemPointer = compile(['paths', toValue(operation.meta.get('path')) as string]);

    let pathItem: PathItemElement;
    try {
      pathItem = evaluate<PathItemElement>(document.parseResult.api, pathItemPointer);
    } catch (error: unknown) {
      throw new NormalizationError(
        `Failed to evaluate path item pointer "${pathItemPointer}" in OpenAPI 3.1 document at "${document.uri}"`,
        {
          cause: error,
          operationId: toValue(operation.operationId),
          uri: document.uri,
          operationPointer,
          pathItemPointer,
        },
      );
    }

    if (!isPathItemElement(pathItem)) {
      throw new NormalizationError(
        `Pointer "${pathItemPointer}" does not reference a path item in OpenAPI 3.1 document at "${document.uri}"`,
        {
          operationId: toValue(operation.operationId),
          uri: document.uri,
          operationPointer,
          pathItemPointer,
        },
      );
    }

    // preparing data for normalization by lazy dereferencing
    const entry = document.parseResult.api as OpenApi3_1Element;
    const operationDeref = await this.#dereferenceOperation(operation, document);

    // dereferencing Path Item Parameter Object references
    if (isArrayElement(pathItem.parameters)) {
      pathItem.parameters = await this.#dereferencePathItemParameters(pathItem, document);
    }

    // normalization (mutable)
    refractorPluginNormalizeServers.ensureDefaultServer(entry);
    refractorPluginNormalizeServers.inheritServersToPathItem(pathItem, entry);
    refractorPluginNormalizeServers.inheritServersToOperation(operationDeref, pathItem);
    refractorPluginNormalizeParameters.inheritParametersToOperation(operationDeref, pathItem);
    // security inherited from the root is copied as written, so it is
    // dereferenced on its own for its keys to carry `securityScheme` meta too
    const ownSecurity = operationDeref.security;
    refractorPluginNormalizeSecurityRequirements.inheritSecurityToOperation(operationDeref, entry);
    if (ownSecurity === undefined && isArrayElement(operationDeref.security)) {
      operationDeref.security = await this.#dereferenceSecurity(operationDeref.security, document);
    }

    return operationDeref;
  }

  /**
   * The options an operation and its security requirements are dereferenced
   * with: the runner's own, against the document they come from, skipping the
   * unresolvable references the request can be sent without.
   */
  #dereferenceOptions(
    document: OpenAPIDocument,
    operation?: OperationElement,
  ): ApiDOMReferenceOptions {
    return mergeOptions(
      defaultDereferenceOpenAPIOptions as ApiDOMReferenceOptions,
      mergeOptions(this.#options, {
        resolve: { baseURI: document.uri },
        dereference: {
          strategyOpts: { parseResult: document.parseResult },
          continueOnError: skipUnneededReference(operation),
        },
      }),
    );
  }

  async #dereferenceOperation(
    operation: OperationElement,
    document: OpenAPIDocument,
  ): Promise<OperationElement> {
    try {
      return await dereferenceOpenAPIElement(
        operation,
        this.#dereferenceOptions(document, operation),
      );
    } catch (error: unknown) {
      throw new NormalizationError(
        `Failed to dereference Operation("${toValue(operation.operationId)}") in OpenAPI 3.1 document at "${document.uri}"`,
        { cause: error, operationId: toValue(operation.operationId), uri: document.uri },
      );
    }
  }

  async #dereferenceSecurity(
    security: NonNullable<OperationElement['security']>,
    document: OpenAPIDocument,
  ): Promise<OperationElement['security']> {
    try {
      return (await dereferenceOpenAPIElement(
        security,
        this.#dereferenceOptions(document),
      )) as OperationElement['security'];
    } catch (error: unknown) {
      throw new NormalizationError(
        `Failed to dereference security requirements in OpenAPI 3.1 document at "${document.uri}"`,
        { cause: error, uri: document.uri },
      );
    }
  }

  async #dereferencePathItemParameters(
    pathItem: PathItemElement,
    document: OpenAPIDocument,
  ): Promise<PathItemElement['parameters']> {
    try {
      return await dereferenceOpenAPIElement(
        pathItem.parameters,
        mergeOptions(
          defaultDereferenceOpenAPIOptions as ApiDOMReferenceOptions,
          mergeOptions(this.#options, {
            resolve: { baseURI: document.uri },
            dereference: {
              strategyOpts: { parseResult: document.parseResult },
            },
          }),
        ),
      );
    } catch (error: unknown) {
      throw new NormalizationError(
        `Failed to dereference Path Item parameters in OpenAPI 3.1 document at "${document.uri}"`,
        { cause: error, uri: document.uri },
      );
    }
  }
}

export default OpenAPI31OperationNormalizer;
