import { z } from "zod";

// All schema modules import this first. ESM dependencies run before the barrel,
// so configuring only index.ts leaves imported schemas attempting CSP-blocked JIT.
z.config({ jitless: true });
export { z };
