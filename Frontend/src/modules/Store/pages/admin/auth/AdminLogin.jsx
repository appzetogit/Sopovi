import { useState, useEffect, useRef } from "react"
import { useNavigate, useLocation } from "react-router-dom"
import { motion, useReducedMotion } from "framer-motion"
import { adminAPI } from "@store/api"
import { DEFAULT_ADMIN_PANEL } from "@store/components/admin/useAdminPanel"
import { setAuthData } from "@store/utils/auth"
import {
  loadBusinessSettings,
  applyModulePowerScanning,
  getModulePowerScanning,
} from "@store/utils/businessSettings"
import { useCompanyName } from "@store/hooks/useCompanyName"
import { Button } from "@store/components/ui/button"
import { Input } from "@store/components/ui/input"
import { Label } from "@store/components/ui/label"
import AdminAuthHero from "@store/components/admin/auth/AdminAuthHero"
import TwoFactorQr, { BackupCodes } from "@store/components/admin/TwoFactorQr"
import { Eye, EyeOff, Shield, Loader2 } from "lucide-react"
import brandMark from "@/config/brandMark"

const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

// Fresh-green rather than the food-delivery pink: this is a grocery
// marketplace, and the accent carries that everywhere it is used. Still only a
// default — business settings override it per tenant.
const THEME = "#16A34A"
const THEME_RGB = "22,163,74"
const BRAND = "#FD920B"
const BRAND_INK = "#B45309"
// Brand orange fails contrast as text on light surfaces; use the ink shade there.
const inkFor = (c) => (String(c).toUpperCase() === BRAND ? BRAND_INK : c)

export default function AdminLogin() {
  const navigate = useNavigate()
  const location = useLocation()
  const companyName = useCompanyName()
  const prefersReducedMotion = useReducedMotion()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState("")
  const [successMessage, setSuccessMessage] = useState("")
  // Two-step sign-in: { mode: "code" | "setup", challengeToken, secret?, otpauthUrl? }
  const [twoFa, setTwoFa] = useState(null)
  const [twoFaCode, setTwoFaCode] = useState("")
  // Shown once after 2FA is turned on at sign-in; then we continue into the panel.
  const [pendingLogin, setPendingLogin] = useState(null)
  const [logoUrl, setLogoUrl] = useState(brandMark)
  const [themeColor, setThemeColor] = useState(THEME)
  const submittingRef = useRef(false)

  useEffect(() => {
    const message = location.state?.message
    if (message) {
      setSuccessMessage(message)
      window.history.replaceState({}, document.title, location.pathname)
    }
  }, [location.state?.message, location.pathname])

  useEffect(() => {
    const initBranding = async () => {
      try {
        const settings = await loadBusinessSettings()
        applyModulePowerScanning("user", settings)
        const { themeColor: color } = getModulePowerScanning("user", settings)
        setThemeColor(color)
        if (settings?.logo?.url) {
          setLogoUrl(settings.logo.url)
        }
      } catch (err) {
        debugWarn("Failed to load business settings:", err)
      }
    }
    initBranding()

    const handleSettingsUpdate = async () => {
      const settings = await loadBusinessSettings()
      applyModulePowerScanning("user", settings)
      const { themeColor: color } = getModulePowerScanning("user", settings)
      setThemeColor(color)
      if (settings?.logo?.url) {
        setLogoUrl(settings.logo.url)
      }
    }
    window.addEventListener("businessSettingsUpdated", handleSettingsUpdate)
    return () => window.removeEventListener("businessSettingsUpdated", handleSettingsUpdate)
  }, [])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError("")
    setSuccessMessage("")
    if (submittingRef.current) return

    const trimmedEmail = email.trim()
    if (!trimmedEmail) {
      setError("Email is required")
      return
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRegex.test(trimmedEmail)) {
      setError("Please enter a valid email address")
      return
    }
    if (!password) {
      setError("Password is required")
      return
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters")
      return
    }

    submittingRef.current = true
    setIsLoading(true)

    try {
      const response = await adminAPI.login(trimmedEmail, password)
      const data = response?.data?.data || response?.data || {}

      if (data.twoFactorRequired || data.twoFactorSetupRequired) {
        setTwoFa({
          mode: data.twoFactorSetupRequired ? "setup" : "code",
          challengeToken: data.challengeToken,
          secret: data.secret,
          otpauthUrl: data.otpauthUrl,
        })
        setTwoFaCode("")
        return
      }
      finishLogin(data)
    } catch (err) {
      const message =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        "Login failed. Please check your credentials."
      setError(message)
    } finally {
      setIsLoading(false)
      submittingRef.current = false
    }
  }

  function finishLogin(data) {
    const accessToken = data.accessToken
    const adminUser = data.user || data.admin
    const refreshToken = data.refreshToken ?? null
    if (!accessToken || !adminUser || !refreshToken) {
      throw new Error("Invalid response from server")
    }
    setAuthData("admin", accessToken, adminUser, refreshToken)
    if (adminUser.mustChangePassword) {
      navigate(`/admin/${DEFAULT_ADMIN_PANEL}/security?changePassword=1`, { replace: true })
      return
    }
    navigate(`/admin/${DEFAULT_ADMIN_PANEL}`, { replace: true })
  }

  const handleTwoFactor = async (e) => {
    e.preventDefault()
    setError("")
    if (submittingRef.current) return
    const code = twoFaCode.trim()
    if (!code) {
      setError("Enter the code from your authenticator app")
      return
    }
    submittingRef.current = true
    setIsLoading(true)
    try {
      const res =
        twoFa.mode === "setup"
          ? await adminAPI.loginTwoFactorSetup(twoFa.challengeToken, code)
          : await adminAPI.loginTwoFactor(twoFa.challengeToken, code)
      const data = res?.data?.data || {}
      if (data.backupCodes?.length) {
        setPendingLogin(data)
        return
      }
      finishLogin(data)
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || "Wrong code"
      setError(message)
      // An expired step or a lockout sends them back to the password form.
      if (err?.response?.status === 423 || /expired/i.test(message)) setTwoFa(null)
    } finally {
      setIsLoading(false)
      submittingRef.current = false
    }
  }

  const formMotion = prefersReducedMotion
    ? {}
    : {
        initial: { opacity: 0, y: 12 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.35, ease: "easeOut" },
      }

  return (
    <div className="flex h-[100dvh] overflow-hidden bg-white">
      {/* Left — hero */}
      <div className="hidden h-full lg:block lg:w-1/2">
        <AdminAuthHero themeColor={themeColor} logoUrl={logoUrl} />
      </div>

      {/* Right — form */}
      <div className="flex h-full w-full flex-col bg-[#F0F2F5] lg:w-1/2">
        {/* Mobile brand strip */}
        <div
          className="relative shrink-0 overflow-hidden px-6 py-5 lg:hidden"
          style={{ backgroundColor: "#141018" }}
        >
          <div
            className="pointer-events-none absolute -right-8 -top-8 h-32 w-32 rounded-full blur-2xl"
            style={{ backgroundColor: `${themeColor}35` }}
          />
          <div className="relative flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{ backgroundColor: `${themeColor}20` }}
            >
              <Shield className="h-3.5 w-3.5" style={{ color: themeColor }} aria-hidden="true" />
            </div>
            <div>
              <p className="text-[10px] font-medium text-white/50">Admin Portal</p>
              <p className="text-sm font-semibold text-white">
                {companyName} <span style={{ color: themeColor }}>Admin</span>
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center overflow-hidden px-5 sm:px-10">
          <motion.div {...formMotion} className="w-full max-w-[380px]">
            {/* Header */}
            <div className="mb-7 text-center lg:text-left">
              <div className="mb-5 flex justify-center lg:justify-start">
                <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-gray-200">
                  <img
                    src={logoUrl}
                    alt={`${companyName} logo`}
                    className="h-full w-full object-contain"
                    loading="lazy"
                    onError={(e) => {
                      if (e.target.src !== brandMark) {
                        e.target.src = brandMark
                      }
                    }}
                  />
                </div>
              </div>
              <h2 className="text-2xl font-bold tracking-tight text-gray-900">
                Welcome back
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                Sign in to run the marketplace.
              </p>
            </div>

            {/* Form card */}
            <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-[0_4px_24px_rgba(0,0,0,0.08)] sm:p-7">
              {pendingLogin ? (
                <div className="space-y-4">
                  <p className="text-sm font-semibold text-gray-900">Two-step sign-in is on</p>
                  <BackupCodes codes={pendingLogin.backupCodes} />
                  <Button type="button" className="w-full" onClick={() => finishLogin(pendingLogin)}>
                    I've saved them, continue
                  </Button>
                </div>
              ) : twoFa ? (
                <form onSubmit={handleTwoFactor} className="space-y-4" noValidate>
                  <div className="flex items-center gap-2 text-gray-900 font-semibold">
                    <Shield className="w-5 h-5" />
                    {twoFa.mode === "setup" ? "Set up two-step sign-in" : "Enter your sign-in code"}
                  </div>
                  {twoFa.mode === "setup" ? (
                    <>
                      <p className="text-sm text-gray-600">
                        Your role needs two-step sign-in. Set it up once; after that you'll enter a code from the app each time.
                      </p>
                      <TwoFactorQr otpauthUrl={twoFa.otpauthUrl} secret={twoFa.secret} />
                    </>
                  ) : (
                    <p className="text-sm text-gray-600">
                      Open your authenticator app and enter the 6-digit code. Lost your phone? Use one of your backup codes.
                    </p>
                  )}
                  <Input
                    autoFocus
                    autoComplete="one-time-code"
                    inputMode={twoFa.mode === "setup" ? "numeric" : "text"}
                    placeholder={twoFa.mode === "setup" ? "6-digit code" : "6-digit code or backup code"}
                    value={twoFaCode}
                    onChange={(e) => setTwoFaCode(e.target.value)}
                    disabled={isLoading}
                  />
                  {error && (
                    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                      {error}
                    </div>
                  )}
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Verify"}
                  </Button>
                  <button
                    type="button"
                    className="w-full text-sm text-gray-500 hover:underline"
                    onClick={() => {
                      setTwoFa(null)
                      setError("")
                    }}>
                    Back
                  </button>
                </form>
              ) : (
              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                {successMessage && (
                  <div
                    role="status"
                    className="rounded-xl px-4 py-3 text-sm"
                    style={{
                      backgroundColor: `rgba(${THEME_RGB},0.08)`,
                      color: inkFor(themeColor),
                      border: `1px solid rgba(${THEME_RGB},0.15)`,
                    }}
                  >
                    {successMessage}
                  </div>
                )}
                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-600"
                  >
                    {error}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="email" className="text-sm font-medium text-gray-700">
                    Email
                  </Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isLoading}
                    autoComplete="off"
                    required
                    className="h-12 rounded-xl border border-gray-200 bg-white text-gray-900 shadow-sm transition-all placeholder:text-gray-400 focus:border-gray-300 focus:bg-white focus-visible:ring-2 focus-visible:ring-wh-brand/30"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="password" className="text-sm font-medium text-gray-700">
                    Password
                  </Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={isLoading}
                      autoComplete="new-password"
                      required
                      className="h-12 rounded-xl border border-gray-200 bg-white pr-12 text-gray-900 shadow-sm transition-all placeholder:text-gray-400 focus:border-gray-300 focus:bg-white focus-visible:ring-2 focus-visible:ring-wh-brand/30 [&::-ms-reveal]:hidden [&::-webkit-password-reveal-button]:hidden"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-gray-400 transition-colors hover:text-gray-600 focus-visible:outline-none"
                      disabled={isLoading}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={() => navigate("/admin/forgot-password")}
                    className="cursor-pointer text-sm font-medium transition-colors hover:underline focus-visible:outline-none"
                    style={{ color: inkFor(themeColor) }}
                    disabled={isLoading}
                  >
                    Forgot password?
                  </button>
                </div>

                <Button
                  type="submit"
                  variant="ghost"
                  className={`h-12 w-full cursor-pointer rounded-xl border-0 text-sm font-semibold ${String(themeColor).toUpperCase() === BRAND ? "text-wh-text" : "text-white"} shadow-sm transition-all hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2`}
                  style={{ backgroundColor: themeColor }}
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Signing in...
                    </>
                  ) : (
                    "Sign in"
                  )}
                </Button>
              </form>
              )}
            </div>

            <p className="mt-5 text-center text-xs text-gray-400">
              Protected admin access &middot; {companyName}
            </p>
          </motion.div>
        </div>
      </div>
    </div>
  )
}
