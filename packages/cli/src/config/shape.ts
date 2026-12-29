import { isPlainObject } from 'ramda-adjunct';

// what a configuration key holds: 'mapping' for a mapping whose keys are not
// checked (they belong to the library it is passed to), or the shape of a
// section whose keys are checked in turn
export interface ConfigShape {
  readonly [key: string]: 'mapping' | ConfigShape;
}

export const configShape: ConfigShape = {
  validator: { languageService: 'mapping' },
  runner: { load: 'mapping', execute: 'mapping' },
};

export const checkShape = (
  value: Record<string, unknown>,
  shape: ConfigShape,
  absPath: string,
  prefix = '',
): void => {
  for (const [key, child] of Object.entries(value)) {
    const keyPath = `${prefix}${key}`;
    if (!Object.hasOwn(shape, key)) {
      throw new Error(`invalid configuration file ${absPath}: unknown key '${keyPath}'`);
    }
    if (child === undefined) {
      continue;
    }
    if (!isPlainObject(child)) {
      throw new Error(`invalid configuration file ${absPath}: '${keyPath}' must be a mapping`);
    }
    const childShape = shape[key];
    if (childShape !== 'mapping') {
      checkShape(child as Record<string, unknown>, childShape, absPath, `${keyPath}.`);
    }
  }
};
