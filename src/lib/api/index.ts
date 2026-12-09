// Barrel: single `#lib/api/index.ts` entry point re-exporting the domain modules (split
// from a monolithic api.ts in Phase 18.6, mirroring the backend module layout).
export * from "./core";
export * from "./servers";
export * from "./session";
export * from "./files";
export * from "./sudo";
export * from "./recording";
export * from "./ai";
export * from "./git";
export * from "./probe";
export * from "./container";
export * from "./kube";
export * from "./ci";
export * from "./scenarios";
export * from "./editor";
export * from "./lsp";
export * from "./window";
export * from "./tabcontent";
export * from "./db";
export * from "./fwd";
