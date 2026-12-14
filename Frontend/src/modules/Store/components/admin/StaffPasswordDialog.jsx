import { useState } from "react"
import { Copy, Eye, EyeOff, KeyRound, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@store/api"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@store/components/ui/dialog"

const SETS = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "@#$%&*!?"]
const pick = (chars) => {
  const n = new Uint32Array(1)
  crypto.getRandomValues(n)
  return chars[n[0] % chars.length]
}

/** 14 characters with every kind the rule asks for; letters that look alike are left out. */
export function generatePassword() {
  const chars = [...SETS.map(pick), ...Array.from({ length: 10 }, () => pick(SETS.join("")))]
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const n = new Uint32Array(1)
    crypto.getRandomValues(n)
    const j = n[0] % (i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join("")
}

/** What is wrong with a password, or "". The server checks the same rule. */
export function passwordProblem(password) {
  if (!password) return "Password is required."
  if (password.length < 8) return "Password must be at least 8 characters."
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return "Use uppercase, lowercase, number, and special character."
  }
  return ""
}

export function PasswordInput({ value, onChange, error, placeholder = "Password" }) {
  const [visible, setVisible] = useState(false)
  return (
    <div>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            className={`w-full rounded-lg border px-3 py-2 pr-10 ${error ? "border-red-400" : ""}`}
            placeholder={placeholder}
            type={visible ? "text" : "password"}
            autoComplete="new-password"
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            aria-label={visible ? "Hide password" : "Show password"}
            onClick={() => setVisible((v) => !v)}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        <button
          type="button"
          onClick={() => { onChange(generatePassword()); setVisible(true) }}
          className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm"
        >
          <RefreshCw className="h-4 w-4" /> Generate
        </button>
      </div>
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
    </div>
  )
}

/** The login to hand over. Shown once: only a one-way hash is stored, so nobody can look it up later. */
export function LoginDetails({ login, onClose }) {
  const copy = () =>
    navigator.clipboard.writeText(`Sopovi admin login\n${window.location.origin}/admin/login\nEmail: ${login.email}\nPassword: ${login.password}`).then(
      () => toast.success("Login details copied"),
      () => toast.error("Could not copy. Please note it down."),
    )
  return (
    <Dialog open={Boolean(login)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-white p-6 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Login for {login?.name || login?.email}</DialogTitle>
          <DialogDescription>Copy it now. For safety it can&apos;t be shown again; you can always set a new one.</DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
          <div><dt className="text-slate-500">Email</dt><dd className="break-all font-medium text-slate-900">{login?.email}</dd></div>
          <div><dt className="text-slate-500">Password</dt><dd className="break-all font-mono text-base font-semibold text-slate-900">{login?.password}</dd></div>
        </dl>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={copy} className="inline-flex items-center gap-2 rounded-lg bg-black px-4 py-2 text-sm text-white">
            <Copy className="h-4 w-4" /> Copy
          </button>
          <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-sm">Done</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Owner: set a new password for a staff ID. Calls onDone with the login to hand over. */
export default function StaffPasswordDialog({ staff, onClose, onDone }) {
  const [password, setPassword] = useState("")
  const [mustChange, setMustChange] = useState(true)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)

  const close = () => {
    setPassword("")
    setError("")
    setMustChange(true)
    onClose()
  }

  const save = async (e) => {
    e.preventDefault()
    const problem = passwordProblem(password)
    setError(problem)
    if (problem) return
    setSaving(true)
    try {
      await adminAPI.setStaffPassword(staff._id, { password, mustChange })
      toast.success("Password changed. They were signed out everywhere.")
      onDone({ name: staff.name, email: staff.email, password })
      close()
    } catch (err) {
      setError(err?.response?.data?.message || "Could not change the password")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={Boolean(staff)} onOpenChange={(open) => !open && close()}>
      <DialogContent className="bg-white p-6 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><KeyRound className="h-5 w-5" /> Change password</DialogTitle>
          <DialogDescription>For {staff?.name || staff?.email}. The old password stops working and they are signed out on every device.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <PasswordInput value={password} onChange={(v) => { setPassword(v); setError("") }} error={error} placeholder="New password" />
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
            <span>Ask them to choose their own password at the next sign-in <span className="text-slate-500">(safer: then only they know it)</span></span>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={close} className="rounded-lg border px-4 py-2 text-sm">Cancel</button>
            <button disabled={saving} className="rounded-lg bg-black px-4 py-2 text-sm text-white disabled:opacity-60">{saving ? "Saving..." : "Change password"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
