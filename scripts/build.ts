// OpenChamber never compiles an extension, so these two bundles are committed.
export {};

const builds: Bun.BuildConfig[] = [
  {
    entrypoints: ['src/panel/main.tsx'],
    outdir: 'panel',
    naming: 'main.js',
    target: 'browser',
    format: 'iife',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  },
  { entrypoints: ['src/service/server.ts'], outdir: 'service', naming: 'main.js', target: 'node', format: 'esm' },
];

for (const config of builds) {
  const result = await Bun.build(config);
  if (!result.success) throw new AggregateError(result.logs, `failed to build ${config.entrypoints[0]}`);
  console.log(`built ${config.outdir}/main.js, ${Math.round((result.outputs[0]?.size ?? 0) / 1024)} KB`);
}
