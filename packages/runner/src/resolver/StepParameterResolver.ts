import { toValue } from '@speclynx/apidom-core';
import type { StepParametersElement } from '@speclynx/apidom-ns-arazzo-1';
import { test as isRuntimeExpression } from '@swaggerexpert/arazzo-runtime-expression';

import ResolverError from '../errors/ResolverError.ts';
import ArazzoValueResolver, { type RuntimeExpressionResolver } from './ArazzoValueResolver.ts';
import type { StepScope } from './ResolverScope.ts';

/**
 * Resolves a step's `parameters` to a plain map of resolved values.
 *
 * What a parameter's `value` means is the family-wide rule of
 * {@link ArazzoValueResolver}; how the resolved values are *keyed* is the subclass's
 * policy, one per step target — {@link OpenAPIOperationParameterResolver} keys
 * request delivery for a step targeting an operation,
 * {@link WorkflowParameterResolver} keys a sub-workflow's inputs for a step
 * targeting a `workflowId`. Each executor constructs the one resolver its kind
 * of step calls for.
 * @public
 */
abstract class StepParameterResolver extends ArazzoValueResolver {
  /**
   * Resolves each parameter's `value`, returning the map keyed by the
   * subclass's policy. Returns an empty object when there are no parameters.
   *
   * `scope` names the step these parameters belong to, so a thrown
   * {@link ResolverError} can say which step it came from — the caller always
   * has it, the same way {@link ActionResolver.resolveOnSuccess} is handed
   * `scope`.
   */
  abstract resolve(
    parameters: StepParametersElement | undefined,
    resolve: RuntimeExpressionResolver,
    scope: StepScope,
  ): Promise<Record<string, unknown>>;

  /**
   * Resolves one parameter `value` by the family-wide literal-vs-expression
   * rule, except that a string starting with `$` which is not a valid runtime
   * expression is an authoring error rather than a literal: the validator
   * reports it as an error, so sending it as literal text would disagree with
   * it. Throws {@link ResolverError} with reason
   * `ResolverError.InvalidExpression`, naming the parameter.
   */
  protected async resolveParameterValue(
    element: unknown,
    resolve: RuntimeExpressionResolver,
    name: string,
    scope: StepScope,
  ): Promise<unknown> {
    const value = toValue(element);
    if (typeof value === 'string' && value.startsWith('$') && !isRuntimeExpression(value)) {
      throw new ResolverError(
        `Parameter "${name}" value "${value}" is not a valid runtime expression`,
        { ...scope, target: name, reason: ResolverError.InvalidExpression },
      );
    }
    return this.resolveValue(element, resolve);
  }
}

export default StepParameterResolver;
