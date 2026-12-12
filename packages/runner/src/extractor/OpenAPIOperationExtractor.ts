import { evaluate, parse, type JSONPointer } from '@speclynx/apidom-json-pointer';

import type { OpenAPIOperationElement } from '../document/openapi-types.ts';
import type OpenAPIDocument from '../document/OpenAPIDocument.ts';
import type { OperationId } from '../document/OpenAPIOperationIndex.ts';
import ExtractionError from '../errors/ExtractionError.ts';

/**
 * Extracts an operation from an OpenAPI document.
 *
 * Locates the operation by operationId or operationPath (JSON Pointer)
 * and attaches metadata (pointer, method, path) to the element. An OpenAPI
 * 3.2 operation under a path item's `additionalOperations` also carries
 * `additional-operation`, so it is assembled back where it was written.
 * The extracted operation is not dereferenced or normalized.
 * @public
 */
class OpenAPIOperationExtractor {
  /**
   * Extracts an operation by operationId.
   */
  extract(document: OpenAPIDocument, operationId: OperationId): OpenAPIOperationElement {
    const pointer = document.operationIndex.get(operationId);
    if (pointer === undefined) {
      throw new ExtractionError(
        `Operation "${operationId}" not found in OpenAPI document at "${document.uri}"`,
        { operationId, uri: document.uri },
      );
    }

    return this.extractByPointer(document, pointer);
  }

  /**
   * Extracts an operation by JSON Pointer (operationPath).
   */
  extractByPointer(document: OpenAPIDocument, pointer: JSONPointer): OpenAPIOperationElement {
    let operation: OpenAPIOperationElement;
    let tokens: string[] | undefined;

    try {
      tokens = parse(pointer).tree;
    } catch (error: unknown) {
      throw new ExtractionError(`Failed to parse pointer "${pointer}"`, {
        cause: error,
        pointer,
        uri: document.uri,
      });
    }
    // an invalid pointer does not throw: the parse result just has no tree
    if (tokens === undefined) {
      throw new ExtractionError(`Invalid JSON Pointer "${pointer}"`, {
        pointer,
        uri: document.uri,
      });
    }

    // OpenAPI 3.2 writes a method outside the fixed fields under the path
    // item's `additionalOperations`, one level deeper
    const isAdditional = tokens.length === 4 && tokens[2] === 'additionalOperations';
    if ((tokens.length !== 3 && !isAdditional) || tokens[0] !== 'paths') {
      throw new ExtractionError(
        `Invalid operation pointer "${pointer}": expected /paths/{path}/{method} ` +
          'or /paths/{path}/additionalOperations/{method}',
        { pointer, uri: document.uri },
      );
    }

    try {
      operation = evaluate<OpenAPIOperationElement>(document.parseResult.api, pointer);
    } catch (error: unknown) {
      throw new ExtractionError(
        `Failed to evaluate pointer "${pointer}" in OpenAPI document at "${document.uri}"`,
        { cause: error, pointer, uri: document.uri },
      );
    }

    if (operation?.element !== 'operation') {
      throw new ExtractionError(
        `Pointer "${pointer}" does not reference an operation in OpenAPI document at "${document.uri}"`,
        { pointer, uri: document.uri },
      );
    }

    // attach metadata for downstream consumers
    operation.meta.set('pointer', pointer);
    operation.meta.set('http-method', tokens[tokens.length - 1]);
    operation.meta.set('path', tokens[1]);
    if (isAdditional) operation.meta.set('additional-operation', true);

    return operation;
  }
}

export default OpenAPIOperationExtractor;
