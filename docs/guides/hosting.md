# Deployment checks

[Read the guide](../pages/hosting.md).

## Server Action ids

Submit the same form across deployments. Check environment variables, action paths and keys. Include a cold build without a shared build cache.

## Railway

Use the entire contents of `.next/standalone` as the deployment root. For the examples in this repository, use these destinations and start commands from the deployment root.

| App | Copy `public/` to | Copy `.next/static/` to | Start command |
| --- | --- | --- | --- |
| Shop | `examples/shop/public` | `examples/shop/.next/static` | `node examples/shop/server.js` |

Check a page and both platform manifests under `/_next/static/nn/<deployment-key>/` on the live domain.

## Cloudflare (OpenNext)

Follow [the Worker setup](../pages/hosting.md#cloudflare-workers). For a route outside `generateStaticParams`, fetch HTML, request it again with `RSC: 1` and reload HTML after one second. Repeat on the same deployment. Verify both manifests as well as page responses and check the Worker logs for 500 errors.

For Shop, build with both `wrangler.jsonc` and `open-next.config.ts` beside `next.config.ts`. Product and review routes resolve all IDs on each request. Check the title and content type as well as status. Confirm the normal Next build still prerenders the first 100 products without those files.

For standalone Next, copy `public` and `.next/static` beside the generated server, including `.next/static/nn`. Preserve the original host, RSC headers, query strings (including `_rsc`, `_nnc` and `dpl`) and `Vary`. Disable proxy buffering for streaming. A shared cache must distinguish HTML from Flight. Keep the same build and action key across replicas.
