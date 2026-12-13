import { toValue } from '@speclynx/apidom-core';
import {
  isArrayElement,
  isElement,
  ObjectElement,
  ParseResultElement,
  type Element,
} from '@speclynx/apidom-datamodel';
import { compile } from '@speclynx/apidom-json-pointer';
import {
  OpenApi3_0Element,
  ComponentsElement,
  PathsElement,
  PathItemElement,
  isOpenApi3_0Element,
  isSecurityRequirementElement,
  isSecuritySchemeElement,
  type OperationElement,
} from '@speclynx/apidom-ns-openapi-3-0';

import OpenAPIDocument from '../document/OpenAPIDocument.ts';
import OpenAPIOperationIndex from '../document/OpenAPIOperationIndex.ts';
import AssemblerError from '../errors/AssemblerError.ts';

/**
 * Assembles a standalone OpenAPI 3.0 document from a
 * normalized operation element.
 *
 * The assembled document is a valid OpenAPI 3.0 specification containing
 * only the single operation with its servers, and referenced security
 * schemes from the source document's components.
 * @public
 */
class OpenAPI30DocumentAssembler {
  /**
   * Assembles a standalone OpenAPI 3.0 document from a normalized operation.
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

    if (!isOpenApi3_0Element(entry)) {
      throw new AssemblerError(`Expected OpenAPI 3.0 document at "${document.uri}"`, {
        uri: document.uri,
        operationId: toValue(operation.operationId),
      });
    }

    // build OpenAPI 3.0 document
    const openapi = new OpenApi3_0Element({ openapi: entry.openapi }, { classes: ['api'] });
    // prettier-ignore
    {
      if (isElement(entry.info))         openapi.info = entry.info;
      if (isElement(entry.tags))         openapi.tags = entry.tags;
      if (isElement(entry.externalDocs)) openapi.externalDocs = entry.externalDocs;
    }

    // build paths with single operation
    const pathItem = new PathItemElement();
    const paths = new PathsElement();
    pathItem.set(method, operation);
    paths.set(path, pathItem);
    openapi.paths = paths;

    // include only referenced security schemes in components
    const securitySchemes = this.#extractReferencedSecuritySchemes(operation, entry);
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
      operationIndex.set(operationId, compile(['paths', path, method]));
    }

    return new OpenAPIDocument(document.uri, parseResult, operationIndex);
  }

  /**
   * Extracts only the security schemes referenced by the operation's
   * security requirements, each under the requirement's own key, which is
   * what the request builder looks a scheme up by. Dereferencing attaches the
   * scheme a key names as `securityScheme` meta, resolving a Reference Object
   * in the entry document's `components.securitySchemes`; a key without it falls back to that
   * map by name. A key naming no scheme is left out: another alternative may
   * still apply.
   */
  #extractReferencedSecuritySchemes(
    operation: OperationElement,
    entry: OpenApi3_0Element,
  ): ObjectElement {
    const securitySchemes = new ObjectElement();
    if (!isArrayElement(operation.security)) return securitySchemes;

    for (const securityRequirement of operation.security) {
      if (!isSecurityRequirementElement(securityRequirement)) continue;

      securityRequirement.forEach((_value: unknown, keyElement: unknown) => {
        const key = keyElement as Element;
        const name = toValue(key) as string;
        const securityScheme =
          key.meta.get('securityScheme') ?? entry.components?.securitySchemes?.get(name);
        if (isSecuritySchemeElement(securityScheme)) securitySchemes.set(name, securityScheme);
      });
    }

    return securitySchemes;
  }
}

export default OpenAPI30DocumentAssembler;
