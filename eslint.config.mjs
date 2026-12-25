import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  // The static build lints a copy of src/ in .static-stage/, so match the vendored tree at any depth.
  { ignores: ["src/vendor/**", "**/src/vendor/**"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    // B2: a synced completion must never spawn a successor on the receiving device. The device that
    // completed the task writes the successor as its own record; everyone else only receives it.
    // Nothing under src/lib/devsync may reach the spawner (or the device commit that imports it).
    files: ["src/lib/devsync/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: [
            "@/lib/localdb/device/spawn", "**/device/spawn", "./spawn",
            "@/lib/localdb/device/commit", "**/device/commit",
            "@/lib/recurrence", "@/lib/recurrence/*", "**/recurrence/successor",
          ],
          message: "src/lib/devsync must not reach the recurrence spawner: a remote completion never spawns a successor (B2_DESIGN section 2).",
        }],
      }],
    },
  },
];

export default eslintConfig;
