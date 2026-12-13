import { toValue } from '@speclynx/apidom-core';
import {
  isArrayElement,
  isElement,
  ObjectElement,
  type Element,
  ParseResultElement,
} from '@speclynx/apidom-datamodel';
import { evaluate, parse, URIFragmentIdentifier } from '@speclynx/apidom-json-pointer';
import { url as urlUtils } from '@speclynx/apidom-reference/configuration/empty';
import {
  OpenApi3_1Element,
  ComponentsElement,
  PathsElement,
  PathItemElement,
  PathItemAdditionalOperationsElement,
  isOpenApi3_1Element,
  isSecurityRequirementElement,
  isSecuritySchemeElement,
  type OperationElement,
} from '@speclynx/apidom-ns-openapi-3-1';

import OpenAPIDocument from '../document/OpenAPIDocument.ts';
import OpenAPIOperationIndex from '../document/OpenAPIOperationIndex.ts';
import AssemblerError from '../errors/AssemblerError.ts';

/**
 * Assembles a standalone OpenAPI 3.1 document from a
 * normalized operation element.
 *
 * The assembled document is a valid OpenAPI 3.1 specification containing
 * only the single operation with its servers, and referenced security
 * schemes from the source document's components.
 * @public
 */
class OpenAPI31DocumentAssembler {
  /**
   * Assembles a standalone OpenAPI 3.1 document from a normalized operation.
   */
  assemble(operation: OperationElement, document: OpenAPIDocument): OpenAPIDocument {
    const entry = document.parseResult.api;
    const method: unknown = toValue(operation.meta.get('http-method'));
    const path: unknown = toValue(operation.meta.get('path'));

    if (typeof method !== 'string' || typeof path !== 'string') {
      throw new AssemblerError(
        `Operation is missing valid "http-method" or "path" metadata. Was it produced by OpenAPIOperationExtractor?`,
        { uri: document.uri, operationId: toValue(operation.operationId) },
      );
    }

    if (!isOpenApi3_1Element(entry)) {
      throw new AssemblerError(`Expected OpenAPI 3.1 document at "${document.uri}"`, {
        uri: document.uri,
        operationId: toValue(operation.operationId),
      });
    }

    // build OpenAPI 3.1 document
    const openapi = new OpenApi3_1Element({ openapi: entry.openapi }, { classes: ['api'] });
    // prettier-ignore
    {
      if (isElement(entry.info))         openapi.info = entry.info;
      if (isElement(entry.tags))         openapi.tags = entry.tags;
      if (isElement(entry.externalDocs)) openapi.externalDocs = entry.externalDocs;
      if (isElement(entry.jsonSchemaDialect)) openapi.jsonSchemaDialect = entry.jsonSchemaDialect;
    }

    // build paths with single operation
    const pathItem = new PathItemElement();
    const paths = new PathsElement();
    // the operation goes back where its pointer says it was written: a 3.2
    // method outside the fixed fields under `additionalOperations`, where
    // the request builder looks for it
    const pointer = toValue(operation.meta.get('pointer')) as string;
    if (parse(pointer).tree?.[2] === 'additionalOperations') {
      pathItem.additionalOperations = new PathItemAdditionalOperationsElement();
      pathItem.additionalOperations.set(method, operation);
    } else {
      pathItem.set(method, operation);
    }
    paths.set(path, pathItem);
    openapi.paths = paths;

    // include only referenced security schemes in components
    const securitySchemes = this.#extractReferencedSecuritySchemes(operation, entry, document.uri);
    if (securitySchemes.length > 0) {
      const components = new ComponentsElement();
      components.securitySchemes = securitySchemes;
      openapi.components = components;
    }

    // wrap in ParseResultElement and return as OpenAPIDocument
    const parseResult = new ParseResultElement([openapi]);
    const operationIndex = new OpenAPIOperationIndex();
    const operationId = toValue(operation.operationId);
    if (typeof operationId === 'string' && operationId.length > 0) {
      operationIndex.set(operationId, pointer);
    }

    return new OpenAPIDocument(document.uri, parseResult, operationIndex);
  }

  /**
   * Extracts only the security schemes referenced by the operation's
   * security requirements, each under the requirement's own key, which is
   * what the request builder looks a scheme up by.
   */
  #extractReferencedSecuritySchemes(
    operation: OperationElement,
    entry: OpenApi3_1Element,
    uri: string,
  ): ObjectElement {
    const securitySchemes = new ObjectElement();

    if (!isArrayElement(operation.security)) return securitySchemes;

    // collect referenced names of security schemes
    const referencedNames = new Set<string>();
    for (const securityRequirement of operation.security) {
      if (!isSecurityRequirementElement(securityRequirement)) continue;

      securityRequirement.forEach((_value: unknown, keyElement: unknown) => {
        referencedNames.add(toValue(keyElement) as string);
      });
    }

    if (referencedNames.size === 0) return securitySchemes;

    const isOpenApi3_2 = String(toValue(entry.openapi)).startsWith('3.2.');
    for (const name of referencedNames) {
      const byName = entry.components?.securitySchemes?.get(name);
      if (isSecuritySchemeElement(byName)) {
        securitySchemes.set(name, byName);
      } else if (isOpenApi3_2) {
        securitySchemes.set(name, this.#securitySchemeByURI(name, entry, uri, operation));
      }
    }

    return securitySchemes;
  }

  /**
   * The Security Scheme an OpenAPI 3.2 requirement key names by URI: a key
   * that is not a component name is the URI of a Security Scheme Object,
   * resolved against the document's base URI (`$self`, itself resolved
   * against where the document was retrieved). Only a scheme in the same
   * document is supported; anything else throws {@link AssemblerError}
   * rather than sending the request without the credentials it requires.
   */
  #securitySchemeByURI(
    name: string,
    entry: OpenApi3_1Element,
    uri: string,
    operation: OperationElement,
  ): Element {
    const self = toValue(entry.get('$self'));
    const base = typeof self === 'string' ? urlUtils.resolve(uri, self) : uri;
    const target = urlUtils.resolve(base, name);
    const fail = (why: string): never => {
      throw new AssemblerError(`Security scheme "${name}" ${why} in OpenAPI document at "${uri}"`, {
        uri,
        operationId: toValue(operation.operationId),
      });
    };

    if (urlUtils.stripHash(target) !== urlUtils.stripHash(base)) {
      return fail('is in another document, which is not supported,');
    }
    let securityScheme: Element | undefined;
    try {
      securityScheme = evaluate(entry, URIFragmentIdentifier.fromURIReference(target));
    } catch {
      securityScheme = undefined;
    }
    return isSecuritySchemeElement(securityScheme)
      ? securityScheme
      : fail('names no component and no Security Scheme Object');
  }
}

export default OpenAPI31DocumentAssembler;
