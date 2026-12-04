import { pick } from 'ramda';

import type ArazzoDocument from './document/ArazzoDocument.ts';
import type { WorkflowId } from './document/ArazzoWorkflowIndex.ts';
import DocumentRegistry from './registry/DocumentRegistry.ts';
import type { DocumentRegistryProviderOptions } from './registry/providers/DocumentRegistryProvider.ts';
import ArazzoDocumentRegistryProvider from './registry/providers/ArazzoDocumentRegistryProvider.ts';
import OpenAPIDocumentRegistryProvider from './registry/providers/OpenAPIDocumentRegistryProvider.ts';
import ArazzoWorkflowNormalizer from './normalizer/ArazzoWorkflowNormalizer.ts';
import OpenAPIOperationNormalizer from './normalizer/OpenAPIOperationNormalizer.ts';
import OpenAPI2OperationNormalizer from './normalizer/OpenAPI2OperationNormalizer.ts';
import OpenAPI30OperationNormalizer from './normalizer/OpenAPI30OperationNormalizer.ts';
import OpenAPI31OperationNormalizer from './normalizer/OpenAPI31OperationNormalizer.ts';
import OpenAPIOperationExecutor, {
  type OpenAPIOperationExecutorOptions,
} from './executor/OpenAPIOperationExecutor.ts';
import StepExecutor from './executor/StepExecutor.ts';
import WorkflowExecutor, {
  type WorkflowExecutorOptions,
  type WorkflowExecuteOptions,
  type WorkflowExecutionResult,
} from './executor/WorkflowExecutor.ts';
import InvalidEntryDocumentError from './errors/InvalidEntryDocumentError.ts';
import type { ArazzoRunnerObserver } from './observability/ArazzoRunnerEvent.ts';

/**
 * The options of ApiDOM reference the runner accepts: its `resolve` options,
 * which mean the same for every building block that retrieves documents.
 * `parse` and `dereference` options differ per building block, so the runner
 * passes none of them on; set those on the building blocks themselves.
 * @public
 */
export type ArazzoRunnerReferenceOptions = Pick<DocumentRegistryProviderOptions, 'resolve'>;

/**
 * Options for {@link ArazzoRunner.load}.
 *
 * Every option is a seam of a building block the runner wires: `registry` is
 * the {@link DocumentRegistry} the documents load into (a fresh one with the
 * default providers when omitted), `reference` goes to everything the runner
 * builds that retrieves documents, `httpClient`, `requestInterceptor` and
 * `captureBodies` go to the {@link OpenAPIOperationExecutor}, and the rest go
 * to the
 * {@link WorkflowExecutor}.
 *
 * Retrieving documents and calling APIs are separate on purpose: `reference`
 * never applies to API calls, and `httpClient` / `requestInterceptor` never
 * apply to document retrieval, so credentials for one do not reach the other.
 * @public
 */
export interface ArazzoRunnerLoadOptions
  extends
    Pick<OpenAPIOperationExecutorOptions, 'httpClient' | 'requestInterceptor' | 'captureBodies'>,
    Pick<
      WorkflowExecutorOptions,
      'maxSteps' | 'maxWorkflowDepth' | 'sleep' | 'now' | 'inputsValidator'
    > {
  /**
   * The registry to load the documents into. A registry backs one entry
   * document: loading a different one into it throws.
   */
  readonly registry?: DocumentRegistry;
  /**
   * Options of ApiDOM reference, which retrieves the documents: the entry
   * document, its source descriptions and every externally referenced
   * document. Its `resolve` options say how, e.g. `resolverOpts.axiosConfig`
   * for request headers or a TLS agent, or `resolvers` for a resolver list of
   * your own.
   *
   * The runner gives them to the default registry providers and to the
   * normalizers, which fetch external references lazily. A `registry` passed
   * alongside is already configured through its own providers, so `reference`
   * then reaches the normalizers only: give that registry's providers the
   * same options.
   */
  readonly reference?: ArazzoRunnerReferenceOptions;
  /**
   * Parses the documents with source maps, so every `location` (on events,
   * and on the result's steps and criteria) carries the element's range. Off by
   * default: source-mapped parsing is slower and keeps more in memory. It
   * changes no other behaviour: a document that fails to parse without it
   * fails with it. A `registry` passed alongside parses as its own providers
   * say.
   */
  readonly sourceMap?: boolean;
  /**
   * Receives the events of every building block the runner wires, stamped
   * with `now`: the run's workflows, steps and the decisions behind them, and
   * the machinery under them (document loads, workflow and operation
   * normalization, request assembly). See {@link ArazzoRunnerEvent}.
   *
   * Loads into a `registry` passed alongside are reported only if that
   * registry was given an observer of its own.
   */
  readonly observer?: ArazzoRunnerObserver;
}

/**
 * Options for the ArazzoRunner constructor.
 * @public
 */
export interface ArazzoRunnerOptions extends Omit<
  ArazzoRunnerLoadOptions,
  'registry' | 'sourceMap'
> {
  /**
   * The entry Arazzo document holding the workflows to run.
   */
  readonly document: ArazzoDocument;
  /**
   * The document registry whose entry document is `document`.
   */
  readonly registry: DocumentRegistry;
}

/**
 * Runs the workflows of one Arazzo document.
 *
 * A thin facade over the building blocks: it wires a {@link DocumentRegistry},
 * an {@link OpenAPIOperationExecutor}, a {@link StepExecutor} and a
 * {@link WorkflowExecutor} with their defaults, so running a workflow takes a
 * `load` and an `execute`. The building blocks stay public for callers that
 * need to compose them differently.
 * @public
 */
class ArazzoRunner {
  readonly document: ArazzoDocument;
  readonly registry: DocumentRegistry;
  readonly #executor: WorkflowExecutor;

  /**
   * Loads the entry Arazzo document at `uri` (a file system path or URL) and
   * returns a runner bound to it.
   *
   * @throws DocumentLoadError - When the document cannot be read or loaded
   * @throws UnmatchedProviderError - When no provider can load the document
   * @throws InvalidEntryDocumentError - When the document is not an Arazzo
   * document, or the given registry already backs another entry document
   */
  static async load(uri: string, options: ArazzoRunnerLoadOptions = {}): Promise<ArazzoRunner> {
    // `resolve` only, whatever else the given object carries
    const referenceOptions = pick(['resolve'], options.reference ?? {});
    // source maps need the non-strict parsers, which are the ones that keep
    // positions
    const providerOptions = options.sourceMap
      ? { ...referenceOptions, parse: { parserOpts: { sourceMap: true, strict: false } } }
      : referenceOptions;
    const {
      registry = new DocumentRegistry({
        providers: [
          new ArazzoDocumentRegistryProvider(providerOptions),
          new OpenAPIDocumentRegistryProvider(providerOptions),
        ],
        observer: options.observer,
        now: options.now,
      }),
      sourceMap: _sourceMap,
      ...rest
    } = options;
    // acquiring a second entry would pin it for good and, through the LRU
    // order, could displace the first as the registry's entry; a registry that
    // already backs one only looks the document up.
    const entry = registry.entryDocument ?? (await registry.acquireEntryDocument(uri));
    const document = await registry.acquire(uri);

    if (document !== entry) {
      throw new InvalidEntryDocumentError(
        `Document at "${uri}" is not the entry document of the given registry`,
        { uri },
      );
    }

    return new ArazzoRunner({ ...rest, document: entry, registry });
  }

  /**
   * Binds a runner to an entry document the caller already acquired.
   *
   * @throws InvalidEntryDocumentError - When `document` is not the entry document of `registry`
   */
  constructor(options: ArazzoRunnerOptions) {
    const {
      document,
      registry,
      reference,
      httpClient,
      requestInterceptor,
      captureBodies,
      ...workflowExecutorOptions
    } = options;

    // a registry pins every entry document it acquires but reports only the
    // first as its entry, so one registry serves one entry document.
    if (registry.entryDocument !== document) {
      throw new InvalidEntryDocumentError(
        `Document at "${document.uri}" is not the entry document of the given registry`,
        { uri: document.uri },
      );
    }

    // `resolve` only, whatever else the given object carries
    const referenceOptions = pick(['resolve'], reference ?? {});
    const { observer, now } = workflowExecutorOptions;
    const operationExecutor = new OpenAPIOperationExecutor({
      httpClient,
      requestInterceptor,
      captureBodies,
      observer,
      now,
      operationNormalizer: new OpenAPIOperationNormalizer({
        openapi2: new OpenAPI2OperationNormalizer(referenceOptions),
        openapi30: new OpenAPI30OperationNormalizer(referenceOptions),
        openapi31: new OpenAPI31OperationNormalizer(referenceOptions),
      }),
    });
    const stepExecutor = new StepExecutor({ document, registry, operationExecutor });

    this.document = document;
    this.registry = registry;
    this.#executor = new WorkflowExecutor({
      ...workflowExecutorOptions,
      document,
      registry,
      stepExecutor,
      workflowNormalizer: new ArazzoWorkflowNormalizer(referenceOptions),
    });
  }

  /**
   * Runs the named workflow to completion, returning its outcome; see
   * {@link WorkflowExecutor.execute}.
   */
  execute(
    workflowId: WorkflowId,
    options: WorkflowExecuteOptions = {},
  ): Promise<WorkflowExecutionResult> {
    return this.#executor.execute(workflowId, options);
  }
}

export default ArazzoRunner;
