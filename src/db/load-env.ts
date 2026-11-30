// Side-effect import for standalone scripts (seed, tests): loads .env.local like Next.js does.
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());
