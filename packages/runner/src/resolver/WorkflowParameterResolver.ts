import { toValue } from '@speclynx/apidom-core';
import { isArrayElement } from '@speclynx/apidom-datamodel';
import {
  isParameterElement,
  type FailureActionParametersElement,
  type StepParametersElement,
  type SuccessActionParametersElement,
} from '@speclynx/apidom-ns-arazzo-1';

import ResolverError from '../errors/ResolverError.ts';
import StepParameterResolver from './StepParameterResolver.ts';
import type { RuntimeExpressionResolver } from './ArazzoValueResolver.ts';
import type { StepScope } from './ResolverScope.ts';

/**
 * Resolves the `parameters` of a step targeting a `workflowId` into the
 * sub-workflow's inputs — or those of a `goto` / `retry` action naming a
 * `workflowId` into its target's.
 *
 * Values follow the family-wide literal-vs-expression rule of
 * {@link ArazzoValueResolver}. Keys are bare parameter names: per the
 * specification, "when the step in context specifies a `workflowId`, then all
 * parameters map to workflow inputs" — which are keyed by name alone, even
 * for an inherited parameter that carries an `in`. Locations are not
 * consulted, so two parameters differing only in `in` collapse by name here,
 * which for inputs is the override mechanism, not a loss.
 *
 * The first parameter to claim a name wins: the list is ordered by
 * precedence, most specific first, as `ArazzoWorkflowNormalizer` leaves it
 * once a step's own parameters have been merged with the ones it inherits —
 * the override order the specification requires.
 * @public
 */
class WorkflowParameterResolver extends StepParameterResolver {
  /**
   * Resolves each parameter's `value`, returning a `name` → value map.
   * Returns an empty object when there are no parameters.
   *
   * `scope` names the step in a thrown {@link ResolverError}.
   */
  async resolve(
    parameters:
      | StepParametersElement
      | SuccessActionParametersElement
      | FailureActionParametersElement
      | undefined,
    resolve: RuntimeExpressionResolver,
    scope: StepScope,
  ): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = {};
    if (parameters === undefined) return result;
    // present but scalar: walking it would fail as a bare
    // `TypeError: parameters is not iterable`.
    if (!isArrayElement(parameters)) {
      throw new ResolverError('`parameters` is present but is not a list', {
        ...scope,
        target: 'parameters',
        reason: ResolverError.MalformedParameters,
      });
    }

    for (const parameter of parameters) {
      if (!isParameterElement(parameter)) continue;

      const name = toValue(parameter.name) as string | undefined;
      if (typeof name !== 'string') continue;
      // first entry wins — see the precedence note above. `Object.hasOwn` rather
      // than `name in result`, so a parameter named `toString` is not mistaken
      // for one already resolved.
      if (Object.hasOwn(result, name)) continue;

      // defined rather than assigned: a name like `__proto__` hits the
      // Object.prototype accessor on bracket assignment, so no own property is
      // ever created and the input is silently lost — and an object value
      // additionally rewrites the record's prototype
      Object.defineProperty(result, name, {
        value: await this.resolveParameterValue(parameter.value, resolve, name, scope),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    return result;
  }
}

export default WorkflowParameterResolver;
