import { readFileSync } from "node:fs"

const MANIFEST = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

export const PROVIDER = Object.keys(MANIFEST.magpie.providers)[0]
export const PROVIDERS = Object.keys(MANIFEST.magpie.providers)
export const META = MANIFEST.magpie.providers[PROVIDER]
export const SDK = "@ai-sdk/openai-compatible"
export const BASE_URL = META.api
export const AGENT_ORIGIN = new URL(META.api).origin
export const LOGIN_ORIGIN = META.login
export const CLIENT_VERSION = META.clientVersion
export const FIRST_LINE = META.systemPrompt?.firstLine ?? ""
export const TRIAL_PLAN = META.subscription?.plans?.[0] ?? ""
