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
 * {@link ArazzoValueResolver}, except that one looking like a mistyped runtime
 * expression throws; how the resolved values are *keyed* is the subclass's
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
   * rule, except that a string starting with `$` and a letter which is not a
   * valid runtime expression (`$steps.a.output.b`, `$input.x`) is taken for a
   * mistyped expression rather than a literal. Throws {@link ResolverError}
   * with reason `ResolverError.InvalidExpression`, naming the parameter but not
   * the value, which may be a secret.
   *
   * The specification reserves no leading `$`, so any other string starting
   * with one (`$100`) stays the constant it is.
   */
  protected async resolveParameterValue(
    element: unknown,
    resolve: RuntimeExpressionResolver,
    name: string,
    scope: StepScope,
  ): Promise<unknown> {
    const value = toValue(element);
    if (typeof value === 'string' && /^\$[A-Za-z]/.test(value) && !isRuntimeExpression(value)) {
      throw new ResolverError(
        `Parameter "${name}" value starts with "$" but is not a valid runtime expression`,
        { ...scope, target: name, reason: ResolverError.InvalidExpression },
      );
    }
    return this.resolveValue(element, resolve);
  }
}

export default StepParameterResolver;
