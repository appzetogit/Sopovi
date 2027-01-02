import React, { useEffect, useState } from "react"
import { adminAPI } from "@/services/api"
import { QUICK_IN_ADMIN } from "@store/components/admin/useAdminPanel"
import { Button } from "@store/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@store/components/ui/card"
import { Input } from "@store/components/ui/input"
import { Label } from "@store/components/ui/label"
import { Clock, KeyRound, Loader2, Save } from "lucide-react"
import { toast } from "sonner"

const MIN_MINUTES = 1
const MAX_MINUTES = 20
const DEFAULT_MINUTES = 4

const clampMinutes = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return DEFAULT_MINUTES
  return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Math.round(numeric)))
}

export default function SellerSettings() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savedMinutes, setSavedMinutes] = useState(DEFAULT_MINUTES)
  const [minutes, setMinutes] = useState(DEFAULT_MINUTES)

  useEffect(() => {
    const loadSettings = async () => {
      try {
        setLoading(true)
        const response = await adminAPI.getSellerOrderAcceptanceSettings()
        const value = clampMinutes(response?.data?.data?.orderAcceptanceTimeMinutes)
        setSavedMinutes(value)
        setMinutes(value)
      } catch (error) {
        toast.error(error?.response?.data?.message || "Failed to load seller settings.")
      } finally {
        setLoading(false)
      }
    }

    loadSettings()
  }, [])

  const handleSave = async () => {
    const value = clampMinutes(minutes)
    try {
      setSaving(true)
      const response = await adminAPI.updateSellerOrderAcceptanceSettings({
        orderAcceptanceTimeMinutes: value,
      })
      const updatedValue = clampMinutes(response?.data?.data?.orderAcceptanceTimeMinutes ?? value)
      setSavedMinutes(updatedValue)
      setMinutes(updatedValue)
      toast.success("Order acceptance time updated.")
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to update order acceptance time.")
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-[360px] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    )
  }

  const currentMinutes = clampMinutes(minutes)
  const isDirty = currentMinutes !== savedMinutes

  return (
    <div className="mx-auto max-w-3xl p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Seller Settings</h1>
        <p className="mt-1 text-sm text-gray-500">
          Set the order acceptance timer for all sellers.
        </p>
      </div>

      <Card className="border-slate-200 shadow-sm">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-slate-600" />
            <CardTitle className="text-lg">Order Acceptance Time</CardTitle>
          </div>
          <CardDescription>
            New seller order popups will use this value. Existing active orders keep their current timer.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="orderAcceptanceTimeMinutes">Timer duration</Label>
              <span className="text-sm font-semibold text-gray-900">{currentMinutes} minutes</span>
            </div>
            <Input
              id="orderAcceptanceTimeMinutes"
              type="range"
              min={MIN_MINUTES}
              max={MAX_MINUTES}
              value={currentMinutes}
              onChange={(event) => setMinutes(clampMinutes(event.target.value))}
              className="h-10"
            />
            <div className="flex items-center gap-3">
              <Input
                type="number"
                min={MIN_MINUTES}
                max={MAX_MINUTES}
                value={currentMinutes}
                onChange={(event) => setMinutes(clampMinutes(event.target.value))}
                className="w-28"
              />
              <span className="text-sm text-gray-500">Allowed range: 1 to 20 minutes</span>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="button" onClick={handleSave} disabled={!isDirty || saving} className="min-w-[120px]">
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save
            </Button>
          </div>
        </CardContent>
      </Card>

      {QUICK_IN_ADMIN && <PickupCodeSetting />}
    </div>
  )
}

/** Riders give the store's code before they take a Quick order. */
function PickupCodeSetting() {
  const [on, setOn] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    adminAPI.getPickupOtpSetting()
      .then((res) => setOn(res.data?.data?.requirePickupOtp === true))
      .catch((error) => toast.error(error?.response?.data?.message || "Failed to load the pickup code setting."))
  }, [])

  const change = async () => {
    setSaving(true)
    try {
      await adminAPI.savePickupOtpSetting(!on)
      setOn(!on)
      toast.success(on ? "Pickup code turned off." : "Pickup code turned on.")
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to save.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="mt-6 border-slate-200 shadow-sm">
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-slate-600" />
          <CardTitle className="text-lg">Rider pickup code</CardTitle>
        </div>
        <CardDescription>
          The store sees a 4 digit code on its Quick order. The rider must enter it to pick the order up.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-4">
        <p className="text-sm text-gray-700">
          {on ? "On: riders cannot pick up without the code." : "Off. Turn it on only after riders have an app version that asks for the code, or they will not be able to pick up."}
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={on === true}
          aria-label="Rider pickup code"
          disabled={on === null || saving}
          onClick={change}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${on ? "bg-green-600" : "bg-slate-300"}`}
        >
          <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
        </button>
      </CardContent>
    </Card>
  )
}
