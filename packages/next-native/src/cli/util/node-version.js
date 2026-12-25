// Plain JS so the bin can check Node before loading TypeScript or any dependency.
// Rolldown and its platform bindings require the releases with require(esm) enabled.
export const nodeRange = '20.x (20.19+) or 22.12+';

/** @param {string} version */
export function supportsNode(version) {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19);
}
