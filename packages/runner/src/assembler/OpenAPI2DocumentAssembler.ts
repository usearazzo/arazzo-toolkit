import { toValue } from '@speclynx/apidom-core';
import {
  isArrayElement,
  isElement,
  ParseResultElement,
  type Element,
} from '@speclynx/apidom-datamodel';
import { compile } from '@speclynx/apidom-json-pointer';
import {
  SwaggerElement,
  PathsElement,
  PathItemElement,
  SecurityDefinitionsElement,
  isSwaggerElement,
  isSecurityRequirementElement,
  isSecurityDefinitionsElement,
  isSecuritySchemeElement,
  type OperationElement,
} from '@speclynx/apidom-ns-openapi-2';

import OpenAPIDocument from '../document/OpenAPIDocument.ts';
import OpenAPIOperationIndex from '../document/OpenAPIOperationIndex.ts';
import AssemblerError from '../errors/AssemblerError.ts';

/**
 * Assembles a standalone OpenAPI 2.0 (Swagger) document from a
 * normalized operation element.
 *
 * The assembled document is a valid Swagger 2.0 specification containing
 * only the single operation with its host, basePath, schemes, and
 * referenced security definitions from the source document.
 * @public
 */
class OpenAPI2DocumentAssembler {
  /**
   * Assembles a standalone Swagger 2.0 document from a normalized operation.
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

    if (!isSwaggerElement(entry)) {
      throw new AssemblerError(`Expected OpenAPI 2.0 document at "${document.uri}"`, {
        uri: document.uri,
      });
    }

    // build Swagger 2.0 document
    const swagger = new SwaggerElement({ swagger: entry.swagger }, { classes: ['api'] });
    // prettier-ignore
    {
      if (isElement(entry.info))         swagger.info = entry.info;
      if (isElement(entry.host))         swagger.host = entry.host;
      if (isElement(entry.basePath))     swagger.basePath = entry.basePath;
      if (isElement(entry.schemes))      swagger.schemes = entry.schemes;
      if (isElement(entry.consumes))     swagger.consumes = entry.consumes;
      if (isElement(entry.produces))     swagger.produces = entry.produces;
      if (isElement(entry.tags))         swagger.tags = entry.tags;
      if (isElement(entry.externalDocs)) swagger.externalDocs = entry.externalDocs;
    }

    // build paths with single operation
    const pathItem = new PathItemElement();
    const paths = new PathsElement();
    pathItem.set(method, operation);
    paths.set(path, pathItem);
    swagger.paths = paths;

    // include only referenced security definitions
    const securityDefinitions = this.#extractReferencedSecurityDefinitions(operation, entry);
    if (securityDefinitions.length > 0) {
      swagger.securityDefinitions = securityDefinitions;
    }

    // wrap in ParseResultElement and return as OpenAPIDocument
    const parseResult = new ParseResultElement([swagger]);
    const operationIndex = new OpenAPIOperationIndex();
    const operationId = toValue(operation.operationId);
    if (typeof operationId === 'string' && operationId.length > 0) {
      operationIndex.set(operationId, compile(['paths', path, method]));
    }

    return new OpenAPIDocument(document.uri, parseResult, operationIndex);
  }

  /**
   * Extracts only the security definitions referenced by the operation's
   * security requirements, each under the requirement's own key, which is
   * what the request builder looks a scheme up by. Dereferencing attaches the
   * scheme a key names as `securityScheme` meta, resolving a Reference Object
   * in the entry document's `securityDefinitions`; a key without it falls back to that
   * map by name. A key naming no scheme is left out: another alternative may
   * still apply.
   */
  #extractReferencedSecurityDefinitions(
    operation: OperationElement,
    entry: SwaggerElement,
  ): SecurityDefinitionsElement {
    const securityDefinitions = new SecurityDefinitionsElement();
    if (!isArrayElement(operation.security)) return securityDefinitions;

    for (const securityRequirement of operation.security) {
      if (!isSecurityRequirementElement(securityRequirement)) continue;

      securityRequirement.forEach((_value: unknown, keyElement: unknown) => {
        const key = keyElement as Element;
        const name = toValue(key) as string;
        const securityScheme =
          key.meta.get('securityScheme') ??
          (isSecurityDefinitionsElement(entry.securityDefinitions)
            ? entry.securityDefinitions.get(name)
            : undefined);
        if (isSecuritySchemeElement(securityScheme)) securityDefinitions.set(name, securityScheme);
      });
    }

    return securityDefinitions;
  }
}

export default OpenAPI2DocumentAssembler;
