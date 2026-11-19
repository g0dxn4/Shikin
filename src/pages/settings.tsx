import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  AlertTriangle,
  BadgeDollarSign,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  Globe2,
  Info,
  KeyRound,
  Layers3,
  Loader2,
  MonitorUp,
  RefreshCw,
  RotateCcw,
  Settings2,
  Tags,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SUPPORTED_LANGUAGES } from '@/lib/constants'
import { useCategorizationStore } from '@/stores/categorization-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { getErrorMessage } from '@/lib/errors'
import { load } from '@/lib/storage'
import { exportDatabaseSnapshot, importDatabaseSnapshot } from '@/lib/database'
import { ThemeSettings } from '@/components/ThemeSettings'
import { RuntimeDiagnosticsPanel } from '@/components/settings/runtime-diagnostics-panel'
import { CurrencySettings } from '@/components/settings/currency-settings'
import { ClassificationTypesSettings } from '@/components/settings/classification-types-settings'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ProgressBar } from '@/components/ui/progress-bar'
import { ErrorBanner } from '@/components/ui/error-banner'
import { useUpdateDownloadProgress } from '@/hooks/use-update-download-progress'
import {
  getAvailableUpdate,
  getCurrentAppVersion,
  installUpdate,
  relaunchToApplyUpdate,
} from '@/lib/updater'
import { isTauri } from '@/lib/runtime'
import { applyWebServerSettings, getWebServerStatus } from '@/lib/web-server'
import type { AvailableUpdate } from '@/lib/updater'
import type { WebServerStatus } from '@/lib/web-server'

const CLOSE_TO_TRAY_KEY = 'close_to_tray_enabled'
const DEFAULT_CLOSE_TO_TRAY_ENABLED = true
const WEB_SERVER_ENABLED_KEY = 'web_server_enabled'
const WEB_SERVER_PORT_KEY = 'web_server_port'
const DEFAULT_WEB_SERVER_ENABLED = false
const DEFAULT_WEB_SERVER_PORT = 8480
const MIN_WEB_SERVER_PORT = 1024
const MAX_WEB_SERVER_PORT = 65535

const SETTINGS_SECTIONS = ['general', 'money', 'data', 'integrations'] as const
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]
type SettingsTask =
  | 'manual-rates'
  | 'classification-types'
  | 'category-rules'
  | 'market-data'
  | 'hosted-access'
  | 'data-identity'

const HASH_SECTIONS: Record<string, SettingsSection> = {
  'main-currency': 'money',
  'manual-rates': 'money',
  'classification-types': 'money',
  'category-rules': 'money',
  backups: 'data',
  updates: 'data',
  'market-data': 'integrations',
  'hosted-access': 'integrations',
  'data-identity': 'integrations',
}

export function SettingsPage() {
  const { t, i18n } = useTranslation('settings')
  const { t: tCommon } = useTranslation('common')
  const { t: tTransactions } = useTranslation('transactions')
  const location = useLocation()
  const navigate = useNavigate()

  const { rules, isLoading: isLoadingRules, loadRules, deleteRule } = useCategorizationStore()

  const [alphaVantageKey, setAlphaVantageKey] = useState('')
  const [finnhubKey, setFinnhubKey] = useState('')
  const [isSavingDataKeys, setIsSavingDataKeys] = useState(false)
  const [isExportingData, setIsExportingData] = useState(false)
  const [isImportingData, setIsImportingData] = useState(false)
  const [importConfirmOpen, setImportConfirmOpen] = useState(false)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [preImportBackupBytes, setPreImportBackupBytes] = useState<Uint8Array | null>(null)
  const [currentVersion, setCurrentVersion] = useState<string | null>(null)
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdate | null>(null)
  const [readyUpdateVersion, setReadyUpdateVersion] = useState<string | null>(null)
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false)
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false)
  const [isRestartingForUpdate, setIsRestartingForUpdate] = useState(false)
  const updateCheckInFlightRef = useRef(false)
  const updateInstallInFlightRef = useRef(false)
  const updateRestartInFlightRef = useRef(false)
  const readyUpdateVersionRef = useRef<string | null>(null)
  const [updateCheckedAt, setUpdateCheckedAt] = useState<string | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const { downloadedBytes, downloadTotalBytes, resetDownloadProgress, onDownloadProgress } =
    useUpdateDownloadProgress()
  const [closeToTrayEnabled, setCloseToTrayEnabled] = useState(DEFAULT_CLOSE_TO_TRAY_ENABLED)
  const [isSavingDesktopSettings, setIsSavingDesktopSettings] = useState(false)
  const [webServerEnabled, setWebServerEnabled] = useState(DEFAULT_WEB_SERVER_ENABLED)
  const [webServerPort, setWebServerPort] = useState(String(DEFAULT_WEB_SERVER_PORT))
  const [webServerStatus, setWebServerStatus] = useState<WebServerStatus>({
    running: false,
    port: null,
    error: null,
  })
  const [webServerError, setWebServerError] = useState<string | null>(null)
  const [isLoadingWebServerSettings, setIsLoadingWebServerSettings] = useState(isTauri)
  const [isApplyingWebServer, setIsApplyingWebServer] = useState(false)
  const [lastUpdateAction, setLastUpdateAction] = useState<'check' | 'install' | 'restart' | null>(
    null
  )
  const [lastCheckResult, setLastCheckResult] = useState<'available' | 'none' | null>(null)
  const [openTasks, setOpenTasks] = useState<Set<SettingsTask>>(() =>
    isSettingsTask(location.hash.slice(1))
      ? new Set([location.hash.slice(1) as SettingsTask])
      : new Set()
  )
  const importDbInputRef = useRef<HTMLInputElement>(null)

  const loadRates = useCurrencyStore((state) => state.loadRates)
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const preferredCurrency = useCurrencyStore((state) => state.preferredCurrency)
  const activeSection = getSettingsSection(location.search, location.hash)
  const webServerDisplayPort = isValidWebServerPort(Number(webServerPort))
    ? webServerPort
    : String(DEFAULT_WEB_SERVER_PORT)
  const webServerMessage = webServerError ?? webServerStatus.error

  useEffect(() => {
    loadRules()
    void loadRates().catch(() => {})
    if (isTauri) {
      void getCurrentAppVersion()
        .then((version) => setCurrentVersion(version))
        .catch(() => {})
    }
  }, [loadRules, loadRates])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    // Only normalize a conflicting deep link; the plain page should stay at its top.
    if (HASH_SECTIONS[location.hash.slice(1)] && params.get('section') !== activeSection) {
      params.set('section', activeSection)
      void navigate(
        { pathname: location.pathname, search: `?${params.toString()}`, hash: location.hash },
        { replace: true }
      )
    }
  }, [activeSection, location.hash, location.pathname, location.search, navigate])

  useEffect(() => {
    const anchor = location.hash.slice(1)
    const hasRequestedSection = new URLSearchParams(location.search).has('section')
    if (!anchor && !hasRequestedSection) return

    if (isSettingsTask(anchor)) {
      setOpenTasks((current) => {
        if (current.has(anchor)) return current
        const next = new Set(current)
        next.add(anchor)
        return next
      })
    }

    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(anchor || `settings-${activeSection}`)
      target?.scrollIntoView?.({ block: 'start' })
      target?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [location.hash, location.search, activeSection])

  useEffect(() => {
    if (isTauri) {
      void getWebServerStatus()
        .then((status) => {
          setWebServerStatus(status)
          setWebServerError(status.error)
        })
        .catch((error) => {
          setWebServerError(getErrorMessage(error, 'Could not get hosted web server status.'))
        })
    }

    load('settings.json')
      .then(async (store) => {
        setAlphaVantageKey(((await store.get('alpha_vantage_key')) as string) || '')
        setFinnhubKey(((await store.get('finnhub_key')) as string) || '')
        const storedCloseToTray = await store.get(CLOSE_TO_TRAY_KEY)
        setCloseToTrayEnabled(
          typeof storedCloseToTray === 'boolean' ? storedCloseToTray : DEFAULT_CLOSE_TO_TRAY_ENABLED
        )
        const storedWebServerEnabled = await store.get(WEB_SERVER_ENABLED_KEY)
        setWebServerEnabled(
          typeof storedWebServerEnabled === 'boolean'
            ? storedWebServerEnabled
            : DEFAULT_WEB_SERVER_ENABLED
        )
        const storedWebServerPort = await store.get(WEB_SERVER_PORT_KEY)
        setWebServerPort(
          isValidWebServerPort(storedWebServerPort)
            ? String(storedWebServerPort)
            : String(DEFAULT_WEB_SERVER_PORT)
        )
      })
      .catch(() => {})
      .finally(() => setIsLoadingWebServerSettings(false))
  }, [])

  const handleCloseToTrayToggle = async () => {
    const nextValue = !closeToTrayEnabled
    setIsSavingDesktopSettings(true)

    try {
      const store = await load('settings.json')
      await store.set(CLOSE_TO_TRAY_KEY, nextValue)
      await store.save()
      setCloseToTrayEnabled(nextValue)
      toast.success(nextValue ? t('desktop.closeToTrayEnabled') : t('desktop.closeToTrayDisabled'))
    } catch (error) {
      toast.error(getErrorMessage(error, tCommon('status.error')))
    } finally {
      setIsSavingDesktopSettings(false)
    }
  }

  const handleApplyWebServer = async () => {
    const port = Number(webServerPort)
    if (!isValidWebServerPort(port)) {
      const message = t('desktop.webServer.invalidPort', {
        min: MIN_WEB_SERVER_PORT,
        max: MAX_WEB_SERVER_PORT,
      })
      setWebServerError(message)
      toast.error(message)
      return
    }

    setIsApplyingWebServer(true)
    setWebServerError(null)
    try {
      const status = await applyWebServerSettings({ enabled: webServerEnabled, port })
      setWebServerStatus(status)
      if (status.error) {
        setWebServerError(status.error)
        toast.error(status.error)
        return
      }

      const store = await load('settings.json')
      await store.set(WEB_SERVER_ENABLED_KEY, webServerEnabled)
      await store.set(WEB_SERVER_PORT_KEY, port)
      await store.save()
      toast.success(t('desktop.webServer.applied'))
    } catch (error) {
      const message = getErrorMessage(error, t('desktop.webServer.applyError'))
      setWebServerError(message)
      toast.error(message)
    } finally {
      setIsApplyingWebServer(false)
    }
  }

  const handleCheckForUpdates = async () => {
    if (updateCheckInFlightRef.current) return
    updateCheckInFlightRef.current = true
    setIsCheckingUpdates(true)
    setUpdateError(null)
    resetDownloadProgress()
    setLastUpdateAction('check')

    try {
      const update = await getAvailableUpdate()
      const alreadyInstalled = update && update.version === readyUpdateVersionRef.current
      setAvailableUpdate(alreadyInstalled ? null : update)
      setUpdateCheckedAt(new Date().toISOString())
      setLastCheckResult(update ? 'available' : 'none')

      if (alreadyInstalled) {
        toast.success(t('updates.installedToast', { version: update.version }))
      } else if (update) {
        toast.success(t('updates.availableToast', { version: update.version }))
      } else {
        toast.success(t('updates.noneToast'))
      }
    } catch (error) {
      const message = getErrorMessage(error, t('updates.errorToast'))
      setUpdateError(message)
      setLastCheckResult(null)
      toast.error(message)
    } finally {
      updateCheckInFlightRef.current = false
      setIsCheckingUpdates(false)
    }
  }

  const handleInstallUpdate = async () => {
    if (
      updateInstallInFlightRef.current ||
      !availableUpdate ||
      availableUpdate.version === readyUpdateVersionRef.current
    )
      return
    updateInstallInFlightRef.current = true

    setIsInstallingUpdate(true)
    setUpdateError(null)
    resetDownloadProgress()
    setLastUpdateAction('install')

    try {
      const version = availableUpdate.version
      await installUpdate(availableUpdate, onDownloadProgress)
      readyUpdateVersionRef.current = version
      setAvailableUpdate(null)
      setReadyUpdateVersion(version)
      toast.success(t('updates.installedToast', { version }))
    } catch (error) {
      const message = getErrorMessage(error, t('updates.installErrorToast'))
      setUpdateError(message)
      toast.error(message)
    } finally {
      updateInstallInFlightRef.current = false
      setIsInstallingUpdate(false)
    }
  }

  const handleRestartToApplyUpdate = async () => {
    if (updateRestartInFlightRef.current) return
    updateRestartInFlightRef.current = true
    setIsRestartingForUpdate(true)
    setUpdateError(null)
    setLastUpdateAction('restart')

    try {
      await relaunchToApplyUpdate()
    } catch (error) {
      const message = getErrorMessage(error, t('updates.restartErrorToast'))
      setUpdateError(message)
      setIsRestartingForUpdate(false)
      toast.error(message)
    } finally {
      updateRestartInFlightRef.current = false
    }
  }

  const handleExportData = async () => {
    setIsExportingData(true)
    try {
      const bytes = await exportDatabaseSnapshot()
      const blob = new Blob([bytes], { type: 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `shikin-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(t('data.exportSuccess'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('data.exportError')))
    } finally {
      setIsExportingData(false)
    }
  }

  const handleImportClick = async (file: File) => {
    // Create pre-import backup before showing confirmation
    try {
      const backupBytes = await exportDatabaseSnapshot()
      setPreImportBackupBytes(backupBytes)
    } catch (error) {
      setPreImportBackupBytes(null)
      if (importDbInputRef.current) importDbInputRef.current.value = ''
      toast.error(getErrorMessage(error, t('data.preImportBackupError')))
      return
    }

    setPendingImportFile(file)
    setImportConfirmOpen(true)
  }

  const handleConfirmImport = async () => {
    if (!pendingImportFile) return

    setIsImportingData(true)
    try {
      const buffer = await pendingImportFile.arrayBuffer()
      await importDatabaseSnapshot(new Uint8Array(buffer))
      toast.success(t('data.importSuccess'))
      window.location.reload()
    } catch (error) {
      toast.error(getErrorMessage(error, t('data.importError')))
    } finally {
      setIsImportingData(false)
      setImportConfirmOpen(false)
      setPendingImportFile(null)
      setPreImportBackupBytes(null)
      if (importDbInputRef.current) {
        importDbInputRef.current.value = ''
      }
    }
  }

  const setTaskOpen = (task: SettingsTask, open: boolean) => {
    setOpenTasks((current) => {
      const next = new Set(current)
      if (open) next.add(task)
      else next.delete(task)
      return next
    })
  }

  return (
    <div className="page-content">
      <div className="flex justify-end">
        <Link
          to="/categories"
          className="border-border text-foreground hover:bg-muted focus-visible:ring-ring inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-xs font-medium focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          <Tags size={15} aria-hidden="true" />
          {tCommon('navigation.manageCategories')}
        </Link>
      </div>

      <section
        id="settings-general"
        tabIndex={-1}
        aria-labelledby="settings-general-title"
        className="scroll-mt-4 space-y-3"
      >
        <SettingsGroupTitle id="settings-general-title" title={t('navigation.general')} />
        <section className="native-panel p-3 sm:p-4">
          <ThemeSettings />
        </section>
        <section className="native-panel grid gap-4 p-4 lg:grid-cols-2 lg:items-end">
          <div className="min-w-0 space-y-1">
            <Label
              htmlFor="language-select"
              className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
            >
              {t('language.label')}
            </Label>
            <select
              id="language-select"
              value={i18n.resolvedLanguage ?? i18n.language}
              onChange={(e) => i18n.changeLanguage(e.target.value)}
              className="native-select mt-2 w-full"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
          </div>
          <SavedCurrencyStatus
            mainCurrency={mainCurrency}
            suggestion={t('general.suggestedCurrency', { currency: preferredCurrency })}
            statusLabel={t('general.mainCurrencyStatus')}
            notConfiguredLabel={t('general.notConfigured')}
            manageLabel={t('general.manageCurrency')}
          />
        </section>
      </section>

      <section
        id="settings-money"
        tabIndex={-1}
        aria-labelledby="settings-money-title"
        className="scroll-mt-4 space-y-3"
      >
        <SettingsGroupTitle id="settings-money-title" title={t('navigation.money')} />
        <section className="native-panel min-w-0 space-y-5 p-5 sm:p-6">
          <SectionTitle icon={<BadgeDollarSign size={18} />} title={t('sections.currency')} />
          <CurrencySettings
            manualRatesOpen={openTasks.has('manual-rates')}
            onManualRatesOpenChange={(open) => setTaskOpen('manual-rates', open)}
          />
        </section>

        <TaskDisclosure
          id="classification-types"
          icon={<Layers3 size={18} />}
          title={t('sections.classificationTypes')}
          description={t('classificationTypes.sectionDescription')}
          summary={t('classificationTypes.summary')}
          open={openTasks.has('classification-types')}
          onOpenChange={(open) => setTaskOpen('classification-types', open)}
        >
          <ClassificationTypesSettings />
        </TaskDisclosure>

        <TaskDisclosure
          id="category-rules"
          icon={<Tags size={18} />}
          title={t('sections.categoryRules')}
          description={tTransactions('rules.description')}
          summary={t('categoryRules.summary', { count: rules.length })}
          open={openTasks.has('category-rules')}
          onOpenChange={(open) => setTaskOpen('category-rules', open)}
        >
          {isLoadingRules ? (
            <div className="flex items-center gap-2 py-4">
              <Loader2 size={14} className="animate-spin" />
              <span className="text-muted-foreground text-sm">{tCommon('status.loading')}</span>
            </div>
          ) : rules.length === 0 ? (
            <p className="text-muted-foreground py-4 text-sm">{tTransactions('rules.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-foreground border-border border-b text-left font-mono text-xs tracking-wider uppercase">
                    <th scope="col" className="pr-4 pb-2">
                      {tTransactions('rules.pattern')}
                    </th>
                    <th scope="col" className="pr-4 pb-2">
                      {tTransactions('rules.category')}
                    </th>
                    <th scope="col" className="pr-4 pb-2">
                      {tTransactions('rules.hits')}
                    </th>
                    <th scope="col" className="pb-2">
                      {tTransactions('rules.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((rule) => (
                    <tr key={rule.id} className="border-border border-b">
                      <td className="py-2 pr-4 font-mono text-xs">{rule.pattern}</td>
                      <td className="py-2 pr-4">
                        <span className="inline-flex items-center gap-1.5">
                          {rule.category_color ? (
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: rule.category_color }}
                              aria-hidden="true"
                            />
                          ) : null}
                          <span className="text-xs">{rule.category_name ?? rule.category_id}</span>
                        </span>
                      </td>
                      <td className="text-muted-foreground py-2 pr-4 font-mono text-xs">
                        {rule.hit_count}
                      </td>
                      <td className="py-2">
                        <button
                          type="button"
                          onClick={() => {
                            deleteRule(rule.id)
                            toast.success(tTransactions('rules.delete'))
                          }}
                          className="text-muted-foreground hover:text-destructive focus-visible:ring-ring rounded transition-colors focus-visible:ring-2 focus-visible:outline-none"
                          aria-label={`${tTransactions('rules.delete')}: ${rule.pattern}`}
                          title={tTransactions('rules.delete')}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TaskDisclosure>
      </section>

      <section
        id="settings-data"
        tabIndex={-1}
        aria-labelledby="settings-data-title"
        className="scroll-mt-4 space-y-3"
      >
        <SettingsGroupTitle id="settings-data-title" title={t('navigation.data')} />
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
          <section id="updates" tabIndex={-1} className="native-panel space-y-5 p-5 sm:p-6">
            <SectionTitle icon={<MonitorUp size={18} />} title={t('sections.updates')} />
            <MethodNote label={t('methodDetails')}>{t('updates.description')}</MethodNote>

            {isTauri ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="border-border bg-muted/50 rounded-lg border px-4 py-3">
                    <p className="text-muted-foreground font-mono text-[10px] tracking-wider uppercase">
                      {t('updates.currentVersion')}
                    </p>
                    <p className="mt-1 text-base font-semibold">
                      {currentVersion ?? t('updates.loadingVersion')}
                    </p>
                  </div>
                  <div className="border-border bg-muted/50 rounded-lg border px-4 py-3">
                    <p className="text-muted-foreground font-mono text-[10px] tracking-wider uppercase">
                      {t('updates.status')}
                    </p>
                    <p className="mt-1 text-base font-semibold">
                      {readyUpdateVersion
                        ? t('updates.readyShort')
                        : availableUpdate
                          ? t('updates.available', { version: availableUpdate.version })
                          : t('updates.idle')}
                    </p>
                    {updateCheckedAt && (
                      <p className="text-muted-foreground mt-1 text-[11px]">
                        {t('updates.lastChecked', {
                          timestamp: new Date(updateCheckedAt).toLocaleString(),
                        })}
                      </p>
                    )}
                  </div>
                </div>

                {/* Live status announcements for screen readers */}
                <div aria-live="polite" aria-atomic="true" className="sr-only">
                  {isCheckingUpdates && t('updates.checking')}
                  {!isCheckingUpdates &&
                    lastCheckResult === 'available' &&
                    availableUpdate &&
                    t('updates.availableToast', { version: availableUpdate.version })}
                  {!isCheckingUpdates && lastCheckResult === 'none' && t('updates.noneToast')}
                  {isInstallingUpdate &&
                    downloadTotalBytes &&
                    t('updates.downloadProgress', {
                      downloaded: formatBytes(downloadedBytes),
                      total: formatBytes(downloadTotalBytes),
                    })}
                  {readyUpdateVersion && t('updates.readyTitle', { version: readyUpdateVersion })}
                  {updateError && t('updates.errorTitle')}
                </div>

                {downloadTotalBytes && isInstallingUpdate && (
                  <div className="space-y-2">
                    <ProgressBar
                      value={(downloadedBytes / downloadTotalBytes) * 100}
                      color="accent"
                      showLabel
                      size="md"
                      ariaLabel={t('updates.downloadProgressAria')}
                    />
                    <p className="text-muted-foreground text-xs">
                      {t('updates.downloadProgress', {
                        downloaded: formatBytes(downloadedBytes),
                        total: formatBytes(downloadTotalBytes),
                      })}
                    </p>
                  </div>
                )}

                {updateError && (
                  <ErrorBanner
                    title={t('updates.errorTitle')}
                    message={updateError}
                    retryLabel={t('updates.retry')}
                    onRetry={() => {
                      // Retry the explicitly tracked last action
                      if (lastUpdateAction === 'install') {
                        void handleInstallUpdate()
                      } else if (lastUpdateAction === 'restart') {
                        void handleRestartToApplyUpdate()
                      } else {
                        void handleCheckForUpdates()
                      }
                    }}
                  />
                )}

                {readyUpdateVersion && !updateError && (
                  <div className="border-success/20 bg-success/10 flex items-start gap-3 rounded-xl border px-4 py-3">
                    <CheckCircle2 size={18} className="text-success mt-0.5 shrink-0" />
                    <div className="flex-1">
                      <p className="text-foreground text-sm font-medium">
                        {t('updates.readyTitle', { version: readyUpdateVersion })}
                      </p>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {t('updates.readyDescription')}
                      </p>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      void handleCheckForUpdates()
                    }}
                    disabled={isCheckingUpdates || isInstallingUpdate || isRestartingForUpdate}
                  >
                    {isCheckingUpdates ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    {isCheckingUpdates ? t('updates.checking') : t('updates.check')}
                  </Button>

                  {availableUpdate && (
                    <Button
                      onClick={() => {
                        void handleInstallUpdate()
                      }}
                      disabled={isInstallingUpdate || isRestartingForUpdate}
                    >
                      {isInstallingUpdate ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Download size={14} />
                      )}
                      {isInstallingUpdate ? t('updates.installing') : t('updates.install')}
                    </Button>
                  )}

                  {readyUpdateVersion && (
                    <Button
                      onClick={() => {
                        void handleRestartToApplyUpdate()
                      }}
                      disabled={isRestartingForUpdate}
                    >
                      {isRestartingForUpdate ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <RotateCcw size={14} />
                      )}
                      {isRestartingForUpdate ? t('updates.restarting') : t('updates.restart')}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <p className="text-muted-foreground text-sm">{t('updates.desktopOnly')}</p>
            )}
          </section>
          <section id="backups" tabIndex={-1} className="native-panel space-y-5 p-5 sm:p-6">
            <SectionTitle icon={<Database size={18} />} title={t('sections.data')} />
            <p className="border-warning/30 bg-warning/10 text-foreground rounded-lg border px-3 py-2 text-xs leading-relaxed">
              {t('data.description')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={handleExportData}
                disabled={isExportingData || isImportingData}
              >
                {isExportingData ? '...' : t('data.export')}
              </Button>
              <Button
                variant="outline"
                onClick={() => importDbInputRef.current?.click()}
                disabled={isExportingData || isImportingData}
              >
                {isImportingData ? '...' : t('data.import')}
              </Button>
              <input
                ref={importDbInputRef}
                type="file"
                accept=".db,.sqlite,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    void handleImportClick(file)
                  }
                }}
              />
            </div>
          </section>
          {isTauri ? (
            <section className="native-panel space-y-5 p-5 sm:p-6 xl:col-span-2">
              <SectionTitle icon={<Settings2 size={18} />} title={t('appData.desktopTitle')} />
              <MethodNote label={t('methodDetails')}>
                <p>{t('appData.desktopDescription')}</p>
                <p className="mt-2">{t('desktop.closeToTrayDescription')}</p>
              </MethodNote>
              <div className="border-border bg-muted/50 flex items-center justify-between gap-4 rounded-lg border p-4">
                <div className="min-w-0">
                  <Label
                    htmlFor="close-to-tray-switch"
                    className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
                  >
                    {t('desktop.closeToTrayLabel')}
                  </Label>
                </div>
                <button
                  id="close-to-tray-switch"
                  type="button"
                  role="switch"
                  aria-checked={closeToTrayEnabled}
                  aria-label={t('desktop.closeToTrayLabel')}
                  onClick={() => {
                    void handleCloseToTrayToggle()
                  }}
                  disabled={isSavingDesktopSettings}
                  className={`focus-visible:ring-accent focus-visible:ring-offset-background relative h-8 w-14 shrink-0 rounded-full border p-1 transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                    closeToTrayEnabled ? 'border-primary bg-primary' : 'border-border bg-muted'
                  }`}
                >
                  <span
                    className={`block size-6 rounded-full bg-white shadow-sm transition-transform ${
                      closeToTrayEnabled ? 'translate-x-6' : 'translate-x-0'
                    }`}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </section>
          ) : (
            <p className="border-border bg-muted/40 text-muted-foreground rounded-lg border px-4 py-3 text-xs xl:col-span-2">
              {t('desktop.desktopOnly')}
            </p>
          )}
        </div>
      </section>

      <section
        id="settings-integrations"
        tabIndex={-1}
        aria-labelledby="settings-integrations-title"
        className="scroll-mt-4 space-y-3"
      >
        <SettingsGroupTitle id="settings-integrations-title" title={t('navigation.integrations')} />
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
          <TaskDisclosure
            id="market-data"
            icon={<KeyRound size={18} />}
            title={t('sections.dataApis')}
            description={t('dataApis.description')}
            summary={t('dataApis.summary')}
            open={openTasks.has('market-data')}
            onOpenChange={(open) => setTaskOpen('market-data', open)}
          >
            <div className="space-y-2">
              <Label
                htmlFor="alpha-vantage-key"
                className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
              >
                Alpha Vantage
              </Label>
              <p className="text-muted-foreground text-[10px]">{t('dataApis.alphaVantageHint')}</p>
              <Input
                id="alpha-vantage-key"
                type="password"
                placeholder="Alpha Vantage API key"
                value={alphaVantageKey}
                onChange={(e) => setAlphaVantageKey(e.target.value)}
                className="max-w-md"
              />
            </div>

            <div className="space-y-2">
              <Label
                htmlFor="finnhub-key"
                className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
              >
                Finnhub
              </Label>
              <p className="text-muted-foreground text-[10px]">{t('dataApis.finnhubHint')}</p>
              <Input
                id="finnhub-key"
                type="password"
                placeholder="Finnhub API key"
                value={finnhubKey}
                onChange={(e) => setFinnhubKey(e.target.value)}
                className="max-w-md"
              />
            </div>

            <Button
              onClick={async () => {
                setIsSavingDataKeys(true)
                try {
                  const store = await load('settings.json')
                  await store.set('alpha_vantage_key', alphaVantageKey)
                  await store.set('finnhub_key', finnhubKey)
                  await store.save()
                  toast.success(tCommon('status.success'))
                } catch (error) {
                  toast.error(getErrorMessage(error, tCommon('status.error')))
                } finally {
                  setIsSavingDataKeys(false)
                }
              }}
              disabled={isSavingDataKeys}
            >
              {isSavingDataKeys ? '...' : tCommon('actions.save')}
            </Button>
          </TaskDisclosure>
          <TaskDisclosure
            id="hosted-access"
            icon={<Globe2 size={18} />}
            title={t('desktop.webServer.label')}
            description={t('desktop.webServer.description')}
            summary={
              isTauri
                ? webServerStatus.running
                  ? t('desktop.webServer.running')
                  : t('desktop.webServer.stopped')
                : t('desktop.webServer.webSummary')
            }
            open={openTasks.has('hosted-access')}
            onOpenChange={(open) => setTaskOpen('hosted-access', open)}
          >
            {isTauri ? (
              <div className="border-border bg-muted/50 space-y-4 rounded-lg border p-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <Label
                      htmlFor="web-server-switch"
                      className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
                    >
                      {t('desktop.webServer.label')}
                    </Label>
                  </div>
                  <button
                    id="web-server-switch"
                    type="button"
                    role="switch"
                    aria-checked={webServerEnabled}
                    aria-label={t('desktop.webServer.label')}
                    onClick={() => setWebServerEnabled((enabled) => !enabled)}
                    disabled={isLoadingWebServerSettings || isApplyingWebServer}
                    className={`focus-visible:ring-accent focus-visible:ring-offset-background relative h-8 w-14 shrink-0 rounded-full border p-1 transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                      webServerEnabled ? 'border-primary bg-primary' : 'border-border bg-muted'
                    }`}
                  >
                    <span
                      className={`block size-6 rounded-full bg-white shadow-sm transition-transform ${
                        webServerEnabled ? 'translate-x-6' : 'translate-x-0'
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                </div>

                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[9rem] flex-1 space-y-1">
                    <Label
                      htmlFor="web-server-port"
                      className="text-muted-foreground font-mono text-xs tracking-wider uppercase"
                    >
                      {t('desktop.webServer.port')}
                    </Label>
                    <Input
                      id="web-server-port"
                      type="number"
                      inputMode="numeric"
                      min={MIN_WEB_SERVER_PORT}
                      max={MAX_WEB_SERVER_PORT}
                      step={1}
                      value={webServerPort}
                      onChange={(event) => setWebServerPort(event.target.value)}
                      disabled={isLoadingWebServerSettings || isApplyingWebServer}
                      aria-describedby="web-server-port-hint"
                    />
                    <p id="web-server-port-hint" className="text-muted-foreground text-[11px]">
                      {t('desktop.webServer.portHint', {
                        min: MIN_WEB_SERVER_PORT,
                        max: MAX_WEB_SERVER_PORT,
                      })}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      void handleApplyWebServer()
                    }}
                    disabled={isLoadingWebServerSettings || isApplyingWebServer}
                  >
                    {isApplyingWebServer ? <Loader2 size={14} className="animate-spin" /> : null}
                    {isApplyingWebServer
                      ? t('desktop.webServer.applying')
                      : t('desktop.webServer.apply')}
                  </Button>
                </div>

                <div
                  aria-live="polite"
                  aria-atomic="true"
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                >
                  <span
                    className={
                      webServerStatus.running
                        ? 'text-success font-semibold'
                        : 'text-muted-foreground font-semibold'
                    }
                  >
                    {webServerStatus.running
                      ? t('desktop.webServer.running')
                      : t('desktop.webServer.stopped')}
                  </span>
                  {webServerStatus.running && webServerStatus.port !== null && (
                    <span className="text-muted-foreground font-mono">
                      {t('desktop.webServer.statusPort', { port: webServerStatus.port })}
                    </span>
                  )}
                </div>

                {webServerMessage && (
                  <ErrorBanner
                    title={t('desktop.webServer.errorTitle')}
                    message={webServerMessage}
                  />
                )}

                <div className="border-accent/15 bg-accent/[0.06] space-y-2 rounded-xl border px-3 py-3">
                  <p className="text-foreground text-xs font-medium">
                    {t('desktop.webServer.tailscaleTitle')}
                  </p>
                  <code className="text-accent bg-muted block overflow-x-auto rounded-lg px-3 py-2 font-mono text-[11px]">
                    tailscale serve --bg http://127.0.0.1:{webServerDisplayPort}
                  </code>
                  <p className="text-muted-foreground text-[11px] leading-relaxed">
                    {t('desktop.webServer.tailscaleHostIntro')}
                  </p>
                  <code className="text-accent bg-muted block overflow-x-auto rounded-lg px-3 py-2 font-mono text-[11px]">
                    SHIKIN_WEB_ALLOWED_HOSTS=&lt;your-machine&gt;.&lt;tailnet&gt;.ts.net
                  </code>
                  <p className="text-muted-foreground text-[11px] leading-relaxed">
                    {t('desktop.webServer.tailscaleHostOutro')}
                  </p>
                  <p className="text-muted-foreground text-[11px] leading-relaxed">
                    {t('desktop.webServer.tailscaleWarning')}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">{t('desktop.desktopOnly')}</p>
            )}
          </TaskDisclosure>
          <div className="xl:col-span-2">
            <TaskDisclosure
              id="data-identity"
              icon={<Database size={18} />}
              title={t('diagnostics.title')}
              description={t('integrations.diagnosticsDescription')}
              open={openTasks.has('data-identity')}
              onOpenChange={(open) => setTaskOpen('data-identity', open)}
            >
              <RuntimeDiagnosticsPanel />
            </TaskDisclosure>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={importConfirmOpen}
        onOpenChange={(open) => {
          if (!open) {
            // Dialog closing without confirmation - download backup if available
            if (preImportBackupBytes) {
              const blob = new Blob([preImportBackupBytes], { type: 'application/octet-stream' })
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = `shikin-pre-import-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`
              a.click()
              URL.revokeObjectURL(url)
              toast.success(t('data.preImportBackupDownloaded'))
            }
            setPendingImportFile(null)
            setPreImportBackupBytes(null)
            if (importDbInputRef.current) {
              importDbInputRef.current.value = ''
            }
          }
          setImportConfirmOpen(open)
        }}
        title={t('data.importConfirmTitle')}
        description={t('data.importConfirmDescription')}
        confirmLabel={t('data.importConfirmLabel')}
        cancelLabel={t('data.importCancelLabel')}
        variant="destructive"
        isLoading={isImportingData}
        onConfirm={handleConfirmImport}
      />
    </div>
  )
}

function getSettingsSection(search: string, hash: string): SettingsSection {
  const anchorSection = HASH_SECTIONS[hash.slice(1)]
  if (anchorSection) return anchorSection

  const requested = new URLSearchParams(search).get('section')
  return SETTINGS_SECTIONS.includes(requested as SettingsSection)
    ? (requested as SettingsSection)
    : 'general'
}

function isSettingsTask(value: string): value is SettingsTask {
  return (
    value === 'manual-rates' ||
    value === 'classification-types' ||
    value === 'category-rules' ||
    value === 'market-data' ||
    value === 'hosted-access' ||
    value === 'data-identity'
  )
}

function TaskDisclosure({
  id,
  icon,
  title,
  description,
  summary,
  open,
  onOpenChange,
  children,
}: {
  id: SettingsTask
  icon: React.ReactNode
  title: string
  description: string
  summary?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}) {
  const { t } = useTranslation('settings')
  return (
    <details
      id={id}
      tabIndex={-1}
      open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return
        onOpenChange(event.currentTarget.open)
      }}
      className="native-panel focus-visible:ring-ring group min-w-0 scroll-mt-4 overflow-hidden focus-visible:ring-2 focus-visible:outline-none"
    >
      <summary className="focus-visible:ring-ring flex min-h-11 cursor-pointer list-none items-center gap-3 p-4 focus-visible:ring-2 focus-visible:outline-none sm:p-5 [&::-webkit-details-marker]:hidden">
        <div className="border-accent/20 bg-accent/10 text-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border">
          {icon}
        </div>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold break-words">{title}</span>
          {summary ? (
            <span className="text-accent mt-0.5 block text-xs font-medium break-words">
              {summary}
            </span>
          ) : null}
        </span>
        <ChevronRight
          size={18}
          className="text-muted-foreground shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="border-border space-y-4 border-t p-5 sm:p-6">
        <MethodNote label={t('methodDetails')}>{description}</MethodNote>
        {children}
      </div>
    </details>
  )
}

function SettingsGroupTitle({ id, title }: { id: string; title: string }) {
  return (
    <div className="px-1 pt-3">
      <h2 id={id} className="text-foreground text-lg font-semibold tracking-tight break-words">
        {title}
      </h2>
    </div>
  )
}

function MethodNote({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group">
      <summary className="text-muted-foreground focus-visible:ring-ring inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md px-1 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <Info size={14} aria-hidden="true" />
        {label}
      </summary>
      <div className="text-muted-foreground max-w-2xl pb-1 text-xs leading-relaxed">{children}</div>
    </details>
  )
}

function SavedCurrencyStatus({
  mainCurrency,
  suggestion,
  statusLabel,
  notConfiguredLabel,
  manageLabel,
}: {
  mainCurrency: string | null
  suggestion: string
  statusLabel: string
  notConfiguredLabel: string
  manageLabel: string
}) {
  return (
    <div
      id="main-currency-summary"
      className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 ${
        mainCurrency ? 'border-border' : 'border-warning/40 bg-warning/10'
      }`}
    >
      {mainCurrency ? (
        <BadgeDollarSign size={16} className="text-accent shrink-0" aria-hidden="true" />
      ) : (
        <AlertTriangle size={16} className="text-warning shrink-0" aria-hidden="true" />
      )}
      <div className="min-w-0">
        <p className="text-muted-foreground text-[11px]">{statusLabel}</p>
        <p
          className={`text-sm font-semibold break-words tabular-nums ${
            mainCurrency ? '' : 'text-warning'
          }`}
        >
          {mainCurrency ?? notConfiguredLabel}
        </p>
      </div>
      {!mainCurrency ? (
        <p className="text-muted-foreground min-w-0 text-xs break-words">{suggestion}</p>
      ) : null}
      <Link
        to="/settings?section=money#main-currency"
        className="text-accent focus-visible:ring-ring inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none"
      >
        {manageLabel}
        <ChevronRight size={14} aria-hidden="true" />
      </Link>
    </div>
  )
}

function isValidWebServerPort(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_WEB_SERVER_PORT &&
    value <= MAX_WEB_SERVER_PORT
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function SectionTitle({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode
  title: string
  description?: string
}) {
  return (
    <div className="flex items-start gap-3">
      <div className="border-accent/20 bg-accent/10 text-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border">
        {icon}
      </div>
      <div className="min-w-0">
        <h3 className="text-base font-semibold">{title}</h3>
        {description && <p className="text-muted-foreground mt-1 text-xs">{description}</p>}
      </div>
    </div>
  )
}
