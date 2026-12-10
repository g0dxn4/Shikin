import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SUPPORTED_LANGUAGES } from '@/lib/constants'
import { useCategorizationStore } from '@/stores/categorization-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { getErrorMessage, isCorruptDatabaseError } from '@/lib/errors'
import { load } from '@/lib/storage'
import { exportDatabaseSnapshot, importDatabaseSnapshot } from '@/lib/database'
import { ThemeSettings } from '@/components/ThemeSettings'
import { RuntimeDiagnosticsPanel } from '@/components/settings/runtime-diagnostics-panel'
import { CurrencySettings } from '@/components/settings/currency-settings'
import { ClassificationTypesSettings } from '@/components/settings/classification-types-settings'
import { CategoriesSection } from '@/components/settings/categories-section'
import {
  SettingsDisclosureRow,
  SettingsRow,
  SettingsSection,
} from '@/components/settings/settings-rows'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ProgressBar } from '@/components/ui/progress-bar'
import { ErrorBanner } from '@/components/ui/error-banner'
import { useFirstLoad } from '@/hooks/use-first-load'
import { getAvailableUpdate, getCurrentAppVersion, relaunchToApplyUpdate } from '@/lib/updater'
import { installUpdateOnce, useUpdateInstallStore } from '@/stores/update-install-store'
import { isTauri } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import { applyWebServerSettings, getWebServerStatus } from '@/lib/web-server'
import type { AvailableUpdate } from '@/lib/updater'
import type { WebServerStatus } from '@/lib/web-server'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

const CLOSE_TO_TRAY_KEY = 'close_to_tray_enabled'
const DEFAULT_CLOSE_TO_TRAY_ENABLED = true
const WEB_SERVER_ENABLED_KEY = 'web_server_enabled'
const WEB_SERVER_PORT_KEY = 'web_server_port'
const DEFAULT_WEB_SERVER_ENABLED = false
const DEFAULT_WEB_SERVER_PORT = 8480
const MIN_WEB_SERVER_PORT = 1024
const MAX_WEB_SERVER_PORT = 65535

const SETTINGS_SECTIONS = ['general', 'money', 'categories', 'data', 'integrations'] as const
type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]
type SettingsTask =
  | 'manual-rates'
  | 'classification-types'
  | 'category-rules'
  | 'market-data'
  | 'hosted-access'
  | 'data-identity'

const HASH_SECTIONS: Record<string, SettingsSectionId> = {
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
  // Rules already listed stay while the list is read again (after a delete, say).
  const firstRulesLoad = useFirstLoad(isLoadingRules, rules.length > 0)

  const [alphaVantageKey, setAlphaVantageKey] = useState('')
  const [finnhubKey, setFinnhubKey] = useState('')
  const [isSavingDataKeys, setIsSavingDataKeys] = useState(false)
  const [isExportingData, setIsExportingData] = useState(false)
  const [isImportingData, setIsImportingData] = useState(false)
  const [importConfirmOpen, setImportConfirmOpen] = useState(false)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const [preImportBackupBytes, setPreImportBackupBytes] = useState<Uint8Array | null>(null)
  const isCorruptionRecovery = pendingImportFile !== null && preImportBackupBytes === null
  const [currentVersion, setCurrentVersion] = useState<string | null>(null)
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdate | null>(null)
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false)
  const [isRestartingForUpdate, setIsRestartingForUpdate] = useState(false)
  const updateCheckInFlightRef = useRef(false)
  const updateRestartInFlightRef = useRef(false)
  const [updateCheckedAt, setUpdateCheckedAt] = useState<string | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  // The install itself is app-wide: the startup prompt can run it too.
  const readyUpdateVersion = useUpdateInstallStore((s) => s.readyVersion)
  const isInstallingUpdate = useUpdateInstallStore((s) => s.installingVersion !== null)
  const downloadedBytes = useUpdateInstallStore((s) => s.downloadedBytes)
  const downloadTotalBytes = useUpdateInstallStore((s) => s.downloadTotalBytes)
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
    setLastUpdateAction('check')

    try {
      const update = await getAvailableUpdate()
      const alreadyInstalled =
        update && update.version === useUpdateInstallStore.getState().readyVersion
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
      !availableUpdate ||
      useUpdateInstallStore.getState().installingVersion ||
      availableUpdate.version === useUpdateInstallStore.getState().readyVersion
    )
      return

    setUpdateError(null)
    setLastUpdateAction('install')

    try {
      const version = availableUpdate.version
      await installUpdateOnce(availableUpdate)
      setAvailableUpdate(null)
      toast.success(t('updates.installedToast', { version }))
    } catch (error) {
      const message = getErrorMessage(error, t('updates.installErrorToast'))
      setUpdateError(message)
      toast.error(message)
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
      if (!isTauri || !isCorruptDatabaseError(error)) {
        if (importDbInputRef.current) importDbInputRef.current.value = ''
        toast.error(getErrorMessage(error, t('data.preImportBackupError')))
        return
      }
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
      {/* Wide windows pair the sections two by two; Categories spans the full row between the
          pairs so its lists use the whole width instead of leaving a half-empty neighbour. */}
      <div className="@container">
        <div className="grid grid-cols-1 gap-x-6 gap-y-8 @[112rem]:grid-cols-2">
          <SettingsSection id="settings-general" title={t('navigation.general')}>
            <SettingsRow title={t('theme.appearance')}>
              <ThemeSettings />
            </SettingsRow>
            <SettingsRow title={t('language.label')} titleFor="language-select">
              <select
                id="language-select"
                value={i18n.resolvedLanguage ?? i18n.language}
                onChange={(e) => i18n.changeLanguage(e.target.value)}
                className="native-select w-full max-w-xs"
              >
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection id="settings-money" title={t('navigation.money')}>
            <CurrencySettings
              manualRatesOpen={openTasks.has('manual-rates')}
              onManualRatesOpenChange={(open) => setTaskOpen('manual-rates', open)}
            />
            <SettingsDisclosureRow
              id="classification-types"
              title={t('sections.classificationTypes')}
              summary={t('classificationTypes.summary')}
              open={openTasks.has('classification-types')}
              onOpenChange={(open) => setTaskOpen('classification-types', open)}
            >
              <MethodNote label={t('methodDetails')}>
                {t('classificationTypes.sectionDescription')}
              </MethodNote>
              <ClassificationTypesSettings />
            </SettingsDisclosureRow>
            <SettingsDisclosureRow
              id="category-rules"
              title={t('sections.categoryRules')}
              summary={t('categoryRules.summary', { count: rules.length })}
              open={openTasks.has('category-rules')}
              onOpenChange={(open) => setTaskOpen('category-rules', open)}
            >
              <MethodNote label={t('methodDetails')}>
                {tTransactions('rules.description')}
              </MethodNote>
              {firstRulesLoad ? (
                <div className="flex items-center gap-2 py-2" role="status">
                  <Loader2
                    size={16}
                    className="text-muted-foreground animate-spin"
                    aria-hidden="true"
                  />
                  <span className="text-muted-foreground text-sm">{tCommon('status.loading')}</span>
                </div>
              ) : rules.length === 0 ? (
                <p className="text-muted-foreground text-sm">{tTransactions('rules.empty')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-muted-foreground border-border-hover border-b text-left text-xs font-medium">
                        <th scope="col" className="pr-4 pb-2 font-medium">
                          {tTransactions('rules.pattern')}
                        </th>
                        <th scope="col" className="pr-4 pb-2 font-medium">
                          {tTransactions('rules.category')}
                        </th>
                        <th scope="col" className="pr-4 pb-2 text-right font-medium">
                          {tTransactions('rules.hits')}
                        </th>
                        <th scope="col" className="w-11 pb-2 font-medium">
                          <span className="sr-only">{tTransactions('rules.actions')}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rules.map((rule) => (
                        <tr key={rule.id} className="border-border border-t first:border-t-0">
                          <td className="py-1.5 pr-4 font-mono text-sm break-all">
                            {rule.pattern}
                          </td>
                          <td className="py-1.5 pr-4">
                            <span className="inline-flex items-center gap-2">
                              {rule.category_color ? (
                                <span
                                  className="inline-block size-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: rule.category_color }}
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span className="break-words">
                                {rule.category_name ?? rule.category_id}
                              </span>
                            </span>
                          </td>
                          <td className="text-muted-foreground py-1.5 pr-4 text-right tabular-nums">
                            {rule.hit_count}
                          </td>
                          <td className="py-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                deleteRule(rule.id)
                                toast.success(tTransactions('rules.delete'))
                              }}
                              className="text-muted-foreground hover:text-destructive hover:bg-muted focus-visible:ring-ring grid size-11 place-items-center rounded-lg transition-colors focus-visible:ring-2 focus-visible:outline-none"
                              aria-label={`${tTransactions('rules.delete')}: ${rule.pattern}`}
                              title={tTransactions('rules.delete')}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SettingsDisclosureRow>
          </SettingsSection>

          <CategoriesSection
            id="settings-categories"
            title={t('navigation.categories')}
            className="@[112rem]:col-span-2"
          />

          <SettingsSection id="settings-data" title={t('navigation.data')}>
            <SettingsRow
              id="updates"
              title={t('sections.updates')}
              aside={<MethodNote label={t('methodDetails')}>{t('updates.description')}</MethodNote>}
            >
              {isTauri ? (
                <div className="space-y-4">
                  <dl className="grid grid-cols-1 gap-x-12 gap-y-3 sm:grid-cols-[repeat(2,minmax(0,max-content))]">
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">
                        {t('updates.currentVersion')}
                      </dt>
                      <dd className="mt-0.5 text-sm font-semibold tabular-nums">
                        {currentVersion ?? t('updates.loadingVersion')}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-muted-foreground text-xs">{t('updates.status')}</dt>
                      <dd className="mt-0.5 text-sm font-medium break-words">
                        {readyUpdateVersion
                          ? t('updates.readyShort')
                          : availableUpdate
                            ? t('updates.available', { version: availableUpdate.version })
                            : t('updates.idle')}
                      </dd>
                      {updateCheckedAt && (
                        <dd className="text-muted-foreground mt-0.5 text-xs">
                          {t('updates.lastChecked', {
                            timestamp: dateTimeFormat(formatLocale(i18n), {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }).format(new Date(updateCheckedAt)),
                          })}
                        </dd>
                      )}
                    </div>
                  </dl>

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
                    <div className="max-w-xl space-y-2">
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
                    <div className="native-callout" data-tone="income">
                      <CheckCircle2 aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="font-medium">
                          {t('updates.readyTitle', { version: readyUpdateVersion })}
                        </p>
                        <p className="text-muted-foreground mt-0.5 text-xs">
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

                    {availableUpdate && availableUpdate.version !== readyUpdateVersion && (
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
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">{t('updates.desktopOnly')}</p>
              )}
            </SettingsRow>

            <SettingsRow id="backups" title={t('sections.data')}>
              <div className="space-y-4">
                <p className="native-callout max-w-3xl" data-tone="warning">
                  <AlertTriangle aria-hidden="true" />
                  <span className="min-w-0">{t('data.description')}</span>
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
              </div>
            </SettingsRow>

            <SettingsRow
              title={t('appData.desktopTitle')}
              aside={
                isTauri ? (
                  <MethodNote label={t('methodDetails')}>
                    <p>{t('appData.desktopDescription')}</p>
                    <p className="mt-2">{t('desktop.closeToTrayDescription')}</p>
                  </MethodNote>
                ) : null
              }
            >
              {isTauri ? (
                <div className="flex max-w-xl min-w-0 items-center justify-between gap-4">
                  <Label htmlFor="close-to-tray-switch" className="leading-6 break-words">
                    {t('desktop.closeToTrayLabel')}
                  </Label>
                  <SettingsSwitch
                    id="close-to-tray-switch"
                    label={t('desktop.closeToTrayLabel')}
                    checked={closeToTrayEnabled}
                    disabled={isSavingDesktopSettings}
                    onToggle={() => {
                      void handleCloseToTrayToggle()
                    }}
                  />
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">{t('desktop.desktopOnly')}</p>
              )}
            </SettingsRow>
          </SettingsSection>

          <SettingsSection id="settings-integrations" title={t('navigation.integrations')}>
            <SettingsDisclosureRow
              id="market-data"
              title={t('sections.dataApis')}
              summary={t('dataApis.summary')}
              open={openTasks.has('market-data')}
              onOpenChange={(open) => setTaskOpen('market-data', open)}
            >
              <MethodNote label={t('methodDetails')}>{t('dataApis.description')}</MethodNote>
              <div className="grid max-w-5xl gap-x-6 gap-y-5 xl:grid-cols-2">
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="alpha-vantage-key">Alpha Vantage</Label>
                  <Input
                    id="alpha-vantage-key"
                    type="password"
                    placeholder="Alpha Vantage API key"
                    value={alphaVantageKey}
                    onChange={(e) => setAlphaVantageKey(e.target.value)}
                    aria-describedby="alpha-vantage-key-hint"
                  />
                  <p id="alpha-vantage-key-hint" className="text-muted-foreground text-xs">
                    {t('dataApis.alphaVantageHint')}
                  </p>
                </div>

                <div className="min-w-0 space-y-2">
                  <Label htmlFor="finnhub-key">Finnhub</Label>
                  <Input
                    id="finnhub-key"
                    type="password"
                    placeholder="Finnhub API key"
                    value={finnhubKey}
                    onChange={(e) => setFinnhubKey(e.target.value)}
                    aria-describedby="finnhub-key-hint"
                  />
                  <p id="finnhub-key-hint" className="text-muted-foreground text-xs">
                    {t('dataApis.finnhubHint')}
                  </p>
                </div>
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
            </SettingsDisclosureRow>

            <SettingsDisclosureRow
              id="hosted-access"
              title={t('desktop.webServer.label')}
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
              <MethodNote label={t('methodDetails')}>
                {t('desktop.webServer.description')}
              </MethodNote>
              {isTauri ? (
                <div className="space-y-5">
                  <div className="flex max-w-xl min-w-0 items-center justify-between gap-4">
                    <Label htmlFor="web-server-switch" className="leading-6 break-words">
                      {t('desktop.webServer.label')}
                    </Label>
                    <SettingsSwitch
                      id="web-server-switch"
                      label={t('desktop.webServer.label')}
                      checked={webServerEnabled}
                      disabled={isLoadingWebServerSettings || isApplyingWebServer}
                      onToggle={() => setWebServerEnabled((enabled) => !enabled)}
                    />
                  </div>

                  <div className="flex flex-wrap items-start gap-3">
                    <div className="w-full max-w-[14rem] min-w-0 space-y-2">
                      <Label htmlFor="web-server-port">{t('desktop.webServer.port')}</Label>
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
                      <p id="web-server-port-hint" className="text-muted-foreground text-xs">
                        {t('desktop.webServer.portHint', {
                          min: MIN_WEB_SERVER_PORT,
                          max: MAX_WEB_SERVER_PORT,
                        })}
                      </p>
                    </div>
                    <Button
                      className="sm:mt-6"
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
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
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
                      <span className="text-muted-foreground tabular-nums">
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

                  <div className="native-inset max-w-4xl min-w-0 space-y-3 p-4">
                    <p className="text-sm font-medium">{t('desktop.webServer.tailscaleTitle')}</p>
                    <code className="bg-surface block overflow-x-auto rounded-md px-3 py-2 font-mono text-xs whitespace-nowrap">
                      tailscale serve --bg http://127.0.0.1:{webServerDisplayPort}
                    </code>
                    <p className="text-muted-foreground text-sm">
                      {t('desktop.webServer.tailscaleHostIntro')}
                    </p>
                    <code className="bg-surface block overflow-x-auto rounded-md px-3 py-2 font-mono text-xs whitespace-nowrap">
                      SHIKIN_WEB_ALLOWED_HOSTS=&lt;your-machine&gt;.&lt;tailnet&gt;.ts.net
                    </code>
                    <p className="text-muted-foreground text-sm">
                      {t('desktop.webServer.tailscaleHostOutro')}
                    </p>
                    <p className="text-muted-foreground text-sm">
                      {t('desktop.webServer.tailscaleWarning')}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">{t('desktop.desktopOnly')}</p>
              )}
            </SettingsDisclosureRow>

            <SettingsDisclosureRow
              id="data-identity"
              title={t('diagnostics.title')}
              summary={t('integrations.diagnosticsDescription')}
              open={openTasks.has('data-identity')}
              onOpenChange={(open) => setTaskOpen('data-identity', open)}
            >
              <RuntimeDiagnosticsPanel />
            </SettingsDisclosureRow>
          </SettingsSection>
        </div>
      </div>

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
        title={t(isCorruptionRecovery ? 'data.recoveryConfirmTitle' : 'data.importConfirmTitle')}
        description={t(
          isCorruptionRecovery ? 'data.recoveryConfirmDescription' : 'data.importConfirmDescription'
        )}
        confirmLabel={t(
          isCorruptionRecovery ? 'data.recoveryConfirmLabel' : 'data.importConfirmLabel'
        )}
        cancelLabel={t('data.importCancelLabel')}
        variant="destructive"
        isLoading={isImportingData}
        onConfirm={handleConfirmImport}
      />
    </div>
  )
}

function getSettingsSection(search: string, hash: string): SettingsSectionId {
  const anchorSection = HASH_SECTIONS[hash.slice(1)]
  if (anchorSection) return anchorSection

  const requested = new URLSearchParams(search).get('section')
  return SETTINGS_SECTIONS.includes(requested as SettingsSectionId)
    ? (requested as SettingsSectionId)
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

function MethodNote({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group">
      <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -ml-1 inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md px-1 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <Info size={14} aria-hidden="true" />
        {label}
      </summary>
      <div className="text-muted-foreground max-w-prose pb-1 text-sm">{children}</div>
    </details>
  )
}

function SettingsSwitch({
  id,
  label,
  checked,
  disabled,
  onToggle,
}: {
  id: string
  label: string
  checked: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      className={cn(
        'focus-visible:ring-ring focus-visible:ring-offset-background relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-[3px] transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
        checked ? 'border-primary bg-primary' : 'border-input bg-surface-recessed'
      )}
    >
      <span
        className={cn(
          'block size-5 rounded-full shadow-sm transition-transform motion-reduce:transition-none',
          checked ? 'bg-primary-foreground translate-x-5' : 'bg-muted-foreground translate-x-0'
        )}
        aria-hidden="true"
      />
    </button>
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
