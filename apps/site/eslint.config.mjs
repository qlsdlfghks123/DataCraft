import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // The desktop runtime's build (ADR-036, NEXT_DIST_DIR).
    ".next-desktop/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The taste-skill moment kit, copied in as plain files.
    "public/assets/**",
  ]),
]);

export default eslintConfig;
