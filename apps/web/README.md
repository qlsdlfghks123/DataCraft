# DataCraft Studio — Web

Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui frontend.
Product and architecture rules live in the repository root guides.

```powershell
npm ci
npm run dev        # http://localhost:3000 (expects the API on 127.0.0.1:8000)
npm run lint
npm run typecheck
npm test           # Vitest unit and component tests
npm run build
npm run gen:api    # regenerate lib/types/openapi.d.ts from ../api/openapi.json
```

- UI text is Korean; identifiers are English.
- Fonts use system stacks only; nothing is fetched from the network.
- The browser only calls same-origin `/backend/*` (`lib/api/client.ts`), which
  the Next.js server proxies to the API. Every request carries the
  `X-Requested-With: datacraft-web` header the API requires for mutations.
- API types are generated from the API's OpenAPI snapshot. After an API
  change run `uv run python -m app.openapi_export` in `apps/api`, then
  `npm run gen:api` here. `scripts/check-api-contract.ps1` verifies both.
- Data values are always rendered as React text nodes. Never use
  `dangerouslySetInnerHTML` for dataset content.
- Next.js telemetry is build-tool telemetry, not part of the app. Disable it
  with `NEXT_TELEMETRY_DISABLED=1` (the Docker image sets this).
