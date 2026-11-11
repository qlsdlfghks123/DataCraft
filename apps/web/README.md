# DataCraft Studio — Web

Next.js (App Router) + TypeScript + Tailwind CSS + shadcn/ui frontend.
Product and architecture rules live in the repository root guides.

```powershell
npm ci
npm run dev        # http://localhost:3000
npm run lint
npm run typecheck
npm run build
```

- UI text is Korean; identifiers are English.
- Fonts use system stacks only; nothing is fetched from the network.
- Next.js telemetry is build-tool telemetry, not part of the app. Disable it
  with `NEXT_TELEMETRY_DISABLED=1` (the Docker image sets this).
