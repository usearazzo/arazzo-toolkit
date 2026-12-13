import { isArrayElement } from '@speclynx/apidom-datamodel';
import { isParameterElement, type StepParametersElement } from '@speclynx/apidom-ns-arazzo-1';

import ParameterDelivery from '../client/ParameterDelivery.ts';
import ParameterIdentity from '../document/ParameterIdentity.ts';
import ResolverError from '../errors/ResolverError.ts';
import StepParameterResolver from './StepParameterResolver.ts';
import type { RuntimeExpressionResolver } from './ArazzoValueResolver.ts';
import type { StepScope } from './ResolverScope.ts';

/**
 * Resolves the `parameters` of a step targeting an OpenAPI operation into the
 * map the operation is executed with.
 *
 * Values follow the family-wide literal-vs-expression rule of
 * {@link ArazzoValueResolver}. Keys and their first-wins claiming are
 * `ParameterDelivery`'s: `'{in}.{name}'` — a parameter is unique by
 * `(name, in)`, so keying by name alone would collapse two parameters that
 * differ only in their location into one entry and silently drop the other,
 * where an operation legally declaring `token` both as a header and as a query
 * parameter must receive both.
 * First-wins is the override order the specification requires: the list is
 * ordered by precedence, most specific first, as `ArazzoWorkflowNormalizer`
 * leaves it once a step's own parameters have been merged with the ones it
 * inherits.
 *
 * A parameter without a location
 * throws {@link ResolverError}: a step targeting an operation requires one
 * (the normalizer does not inherit input-shaped workflow parameters into such
 * steps, so this is the step's own authoring error), and delivering it bare
 * instead would let it capture *every* declared location of that name — see
 * `ParameterDelivery` for the lookup order that makes it so. A
 * non-string location throws for the same reason it deduplicates with nothing
 * in the normalizer: it names no location. So does a location outside
 * `path`, `query`, `header`, `cookie` and `querystring`: Arazzo 1.0.1 removed
 * `in: body`, and forwarding one would let it still deliver a request body
 * against an OpenAPI 2.0 operation, bypassing the step's `requestBody`, while
 * an unknown location reaches nothing at all.
 * @public
 */
class OpenAPIOperationParameterResolver extends StepParameterResolver {
  /**
   * Resolves each parameter's `value`, returning a
   * `ParameterDelivery`-keyed record. Returns an empty object when
   * there are no parameters.
   *
   * `scope` names the step in a thrown {@link ResolverError}.
   */
  async resolve(
    parameters: StepParametersElement | undefined,
    resolve: RuntimeExpressionResolver,
    scope: StepScope,
  ): Promise<Record<string, unknown>> {
    const delivery = new ParameterDelivery();
    if (parameters === undefined) return delivery.toRecord();
    // present but scalar: walking it would fail as a bare
    // `TypeError: parameters is not iterable`, raised by the language rather
    // than the runner. Reported here as the authoring error it is.
    if (!isArrayElement(parameters)) {
      throw new ResolverError('`parameters` is present but is not a list', {
        ...scope,
        target: 'parameters',
        reason: ResolverError.MalformedParameters,
      });
    }

    for (const parameter of parameters) {
      if (!isParameterElement(parameter)) continue;
      // a Parameter Object without an identity has a missing or non-string
      // name — reported as loudly as a malformed location below, rather than
      // silently dropped from the request
      const identity = ParameterIdentity.of(parameter);
      if (identity === undefined) {
        throw new ResolverError('Parameter has a missing or non-string name', {
          ...scope,
          reason: ResolverError.MissingName,
        });
      }

      const { name, location } = identity;
      if (location === undefined) {
        throw new ResolverError(
          `Parameter "${name}" declares no location ("in"), which a step targeting an operation requires`,
          { ...scope, target: name, reason: ResolverError.MissingLocation },
        );
      }
      if (location === null) {
        throw new ResolverError(`Parameter "${name}" has a non-string location ("in")`, {
          ...scope,
          target: name,
          reason: ResolverError.MalformedLocation,
        });
      }
      if (!identity.hasDefinedLocation) {
        throw new ResolverError(
          `Parameter "${name}" has location "${location}", which is not one of ` +
            `${ParameterIdentity.LOCATIONS.join(', ')}`,
          { ...scope, target: name, reason: ResolverError.InvalidLocation },
        );
      }

      const { key, outcome } = delivery.claim(location, name);
      // the same parameter declared again: the earlier, more specific one won
      if (outcome === 'duplicate') continue;

      delivery.set(key, await this.resolveValue(parameter.value, resolve));
    }

    return delivery.toRecord();
  }
}

export default OpenAPIOperationParameterResolver;
