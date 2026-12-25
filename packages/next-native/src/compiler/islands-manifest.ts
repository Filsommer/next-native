/** A server-only app can have a startup entry with no React components to register. Older dev compilers
 *  sometimes omit the module list, so only a known empty registry can suppress the script. */
export function islandsManifest({ modules, instrumentation, serverStyles }: { modules?: string[]; instrumentation?: boolean; serverStyles?: boolean }) {
  return {
    islands: modules?.length !== 0 || instrumentation || serverStyles ? 'islands.js' as const : null,
    ...(instrumentation ? { instrumentation: true as const } : {}),
  };
}
