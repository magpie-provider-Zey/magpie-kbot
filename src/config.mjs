import { CLIENT_VERSION } from "./manifest.mjs"

export const BIZ_ID = "ai_browser"
export const OPENAI_USER_AGENT = "OpenAI/JS 6.26.0"
export const BROWSER_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 QuarkPC/${CLIENT_VERSION}`
export const CLIENT_ID = "533"
export const ACCESS_ORIGIN = "https://access-open.quark.cn"
export const QR_ORIGIN = "https://su.quark.cn"

export const PATHS = Object.freeze({
  chat: "/harness/chat/completions",
  models: "/harness/models",
  usage: "/1/right/credit/usage",
  bill: "/1/right/bill",
  giftClaim: "/api/v1/activity/ai-member/gift/claim",
  access: "/wsg_access",
  casBase: "/cas/",
  casCommit: "custom/login/commit?custom_login_type=mobile",
  casLoginPage: "custom/login?custom_login_type=mobile&client_id=533&display=pc",
  qrToken: "/cas/ajax/getTokenForQrcodeLogin",
  qrTicket: "/cas/ajax/getServiceTicketByQrcodeToken",
  qrImage: "/8_iWD15",
})

export const COMMON_QUERY = Object.freeze({
  pr: "ucpro",
  fr: "win",
  device: "pc",
  chat_client: "h5",
  uc_param_str: "utmtpcsnnnvebipfdnprfrtqla",
  bi: "999",
  la: "zh-CN",
  mt: "",
  pf: "5001",
  pc: "",
  sn: "",
  nn: "",
  dn: "",
  tq: "",
})

export const USAGE_QUERY = Object.freeze({
  fr: "win",
  uc_param_str: "utmtpcsnnnvebipfdnprfrtqla",
  pr: "ucpro",
  mt: "",
  _ch: "home",
  fetch_identity: "true",
})
