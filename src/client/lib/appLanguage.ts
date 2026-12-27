// The interface has one language until an app-wide language setting is available.
export type AppLanguage = "en" | "pt";
export function appLanguage(): AppLanguage { return "en"; }
