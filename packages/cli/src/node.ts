/**
 * Whether the running Node.js is `major.minor` or newer.
 */
export const isNodeAtLeast = (major: number, minor: number): boolean => {
  const [runningMajor, runningMinor] = process.versions.node.split('.').map(Number);
  return runningMajor > major || (runningMajor === major && runningMinor >= minor);
};
