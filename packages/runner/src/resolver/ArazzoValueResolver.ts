import { toValue } from '@speclynx/apidom-core';
import { test as isRuntimeExpression } from '@swaggerexpert/arazzo-runtime-expression';

/**
 * Resolves a runtime expression to its value, or to a Promise of it.
 *
 * Bridged to a lenient runtime expression evaluator
 * (`(expression) => runtimeExpressionEvaluator.evaluate(expression)`), so an
 * unresolvable reference yields `undefined` rather than throwing; a
 * `$sourceDescriptions` document that cannot be loaded still rejects with the
 * load error (see `RuntimeExpressionEvaluator.evaluate`). The result
 * is awaited, so a synchronous resolver works too.
 * @public
 */
export type RuntimeExpressionResolver = (expression: string) => unknown;

/**
 * Base of every resolver of authored Arazzo values — the single home of the
 * literal-vs-expression rule they all share.
 *
 * Per Arazzo 1.0.1, an authored value (a parameter's `value`, an `outputs`
 * entry, a `requestBody` replacement value) is either a literal or a whole
 * runtime expression — there is no embedded/interpolated expression. So a
 * value that is a string is resolved as an expression only when the entire
 * string is a valid runtime expression; every other value (a non-expression
 * string such as `"{$inputs.x}"`, a number, boolean, object, array, or null)
 * is a literal and is used as-is. This is deliberately not template
 * interpolation. Two positions differ: a `requestBody` payload "can contain"
 * runtime expressions, so {@link RequestBodyResolver} walks it instead, and a
 * parameter's `value` that looks like a mistyped expression is rejected by
 * {@link StepParameterResolver} rather than used as a literal.
 * @public
 */
abstract class ArazzoValueResolver {
  /**
   * Resolves one authored value element by the rule above.
   */
  protected async resolveValue(
    element: unknown,
    resolve: RuntimeExpressionResolver,
  ): Promise<unknown> {
    const value = toValue(element);
    return typeof value === 'string' && isRuntimeExpression(value) ? resolve(value) : value;
  }
}

export default ArazzoValueResolver;
