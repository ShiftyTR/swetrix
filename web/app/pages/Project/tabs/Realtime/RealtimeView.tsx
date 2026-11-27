import {
  CaretDownIcon,
  DesktopIcon,
  DeviceMobileIcon,
  DeviceTabletIcon,
  EyeIcon,
  LightningIcon,
  QuestionIcon,
  XIcon,
} from '@phosphor-icons/react'
import React, {
  Suspense,
  lazy,
  memo,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import { getRealtime, getRealtimeSession } from '~/api/v2/endpoints'
import type {
  RealtimeData,
  RealtimeFeedItem,
  RealtimeFilterKey,
  RealtimeFilters,
  RealtimeTimelineEvent,
  RealtimeVisitor,
} from '~/api/v2/types'
import { PROJECT_TABS } from '~/lib/constants'
import type { Entry } from '~/lib/models/Entry'
import { MapLoader } from '~/pages/Project/View/components/MapLoader'
import Alert from '~/ui/Alert'
import Flag from '~/ui/Flag'
import PulsatingCircle from '~/ui/icons/PulsatingCircle'
import Loader from '~/ui/Loader'
import { Link } from '~/ui/Link'
import { Text } from '~/ui/Text'
import { cn } from '~/utils/generic'
import countries from '~/utils/isoCountries'

const InteractiveMap = lazy(
  () => import('~/pages/Project/View/components/InteractiveMap'),
)

const REFRESH_INTERVAL_MS = 10_000
const CLOCK_TICK_MS = 5_000
const VISITORS_PAGE_SIZE = 100
const VISITORS_MAX = 500

interface RealtimeViewProps {
  projectId: string
}

const parseTime = (iso: string) => Date.parse(iso)

const useRelativeTime = (language: string, justNow: string) => {
  const formatter = useMemo(
    () =>
      new Intl.RelativeTimeFormat(language, {
        numeric: 'always',
        style: 'narrow',
      }),
    [language],
  )

  return (iso: string, nowMs: number) => {
    const seconds = Math.max(0, Math.round((nowMs - parseTime(iso)) / 1000))
    if (seconds < 10) return justNow
    if (seconds < 60) return formatter.format(-seconds, 'second')
    if (seconds < 3600) {
      return formatter.format(-Math.floor(seconds / 60), 'minute')
    }
    return formatter.format(-Math.floor(seconds / 3600), 'hour')
  }
}

const formatDuration = (fromIso: string, toIso: string) => {
  const seconds = Math.max(
    0,
    Math.round((parseTime(toIso) - parseTime(fromIso)) / 1000),
  )
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${seconds % 60}s`
}

const formatClock = (iso: string, language: string) =>
  new Date(iso).toLocaleTimeString(language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

const DeviceIcon = ({
  device,
  className,
}: {
  device: string | null
  className?: string
}) => {
  const value = (device || '').toLowerCase()
  if (value === 'mobile') return <DeviceMobileIcon className={className} />
  if (value === 'tablet') return <DeviceTabletIcon className={className} />
  if (value === 'desktop') return <DesktopIcon className={className} />
  return <QuestionIcon className={className} />
}

const cardClass =
  'rounded-lg border border-gray-200 bg-white p-4 dark:border-slate-800/60 dark:bg-slate-900'

const Location = ({
  country,
  city,
  region,
  language,
}: {
  country: string | null
  city?: string | null
  region?: string | null
  language: string
}) => {
  const { t } = useTranslation('common')
  const countryName = country ? countries.getName(country, language) : null
  const label =
    [city, countryName].filter(Boolean).join(', ') ||
    region ||
    t('common.unknown')

  return (
    <span className='flex min-w-0 items-center gap-2'>
      <Flag
        className='shrink-0 rounded-xs'
        country={country}
        size={18}
        alt=''
        aria-hidden='true'
      />
      <span className='truncate'>{label}</span>
    </span>
  )
}

const StatCard = ({
  label,
  value,
  accent,
}: {
  label: string
  value: number
  accent?: boolean
}) => (
  <div className={cardClass}>
    <Text as='p' size='sm' colour='secondary'>
      {label}
    </Text>
    <div className='mt-2 flex items-center gap-2'>
      {accent ? <PulsatingCircle type='big' /> : null}
      <span className='text-4xl font-semibold text-gray-900 tabular-nums dark:text-gray-50'>
        {value.toLocaleString()}
      </span>
    </div>
  </div>
)

interface BreakdownRowData {
  key: string
  label: React.ReactNode
  value: number
  onSelect?: () => void
  selected?: boolean
}

const BreakdownCard = ({
  title,
  rows,
  emptyLabel,
}: {
  title: string
  rows: BreakdownRowData[]
  emptyLabel: string
}) => {
  const max = Math.max(1, ...rows.map((row) => row.value))

  return (
    <div className={cardClass}>
      <Text as='h3' size='sm' weight='semibold'>
        {title}
      </Text>
      {rows.length === 0 ? (
        <Text as='p' size='sm' colour='secondary' className='mt-3'>
          {emptyLabel}
        </Text>
      ) : (
        <ul className='mt-3 space-y-1.5'>
          {rows.map((row) => {
            const content = (
              <>
                <span
                  aria-hidden='true'
                  className={cn(
                    'absolute inset-y-0 left-0',
                    row.selected
                      ? 'bg-blue-200 dark:bg-blue-500/40'
                      : 'bg-blue-100 dark:bg-blue-500/20',
                  )}
                  style={{ width: `${(row.value / max) * 100}%` }}
                />
                <span className='relative min-w-0 flex-1 truncate text-left'>
                  {row.label}
                </span>
                <span className='relative font-medium tabular-nums'>
                  {row.value.toLocaleString()}
                </span>
              </>
            )
            const rowClass =
              'relative flex w-full items-center justify-between gap-3 overflow-hidden rounded-md px-2 py-1 text-sm text-gray-900 dark:text-gray-50'

            return (
              <li key={row.key}>
                {row.onSelect ? (
                  <button
                    type='button'
                    onClick={row.onSelect}
                    aria-pressed={row.selected}
                    className={cn(
                      rowClass,
                      'cursor-pointer hover:ring-1 hover:ring-blue-300 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-hidden dark:hover:ring-blue-500/60',
                    )}
                  >
                    {content}
                  </button>
                ) : (
                  <div className={rowClass}>{content}</div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

const MinuteChart = ({
  data,
  language,
}: {
  data: RealtimeData['perMinute']
  language: string
}) => {
  const { t } = useTranslation('common')
  const max = Math.max(1, ...data.map((point) => point.visitors))

  return (
    <div className={cardClass}>
      <Text as='h3' size='sm' weight='semibold'>
        {t('realtime.perMinute')}
      </Text>
      <div className='mt-4 flex h-52 items-end gap-1'>
        {data.map((point) => (
          <div
            key={point.minute}
            className='flex h-full flex-1 items-end'
            title={t('realtime.minuteTooltip', {
              time: new Date(point.minute).toLocaleTimeString(language, {
                hour: '2-digit',
                minute: '2-digit',
              }),
              visitors: point.visitors,
              views: point.pageviews,
            })}
          >
            <div
              className={cn(
                'w-full rounded-t-xs transition-all duration-300',
                point.visitors > 0
                  ? 'bg-blue-500 dark:bg-blue-400'
                  : 'bg-gray-200 dark:bg-slate-700',
              )}
              style={{
                height:
                  point.visitors > 0
                    ? `${(point.visitors / max) * 100}%`
                    : '2px',
              }}
            />
          </div>
        ))}
      </div>
      <div className='mt-2 flex justify-between text-xs text-gray-500 dark:text-gray-400'>
        <span>{t('realtime.minutesAgo', { count: data.length })}</span>
        <span>{t('realtime.now')}</span>
      </div>
    </div>
  )
}

const VisitorTimeline = ({
  projectId,
  sessionId,
  language,
}: {
  projectId: string
  sessionId: string
  language: string
}) => {
  const { t } = useTranslation('common')
  const [events, setEvents] = useState<RealtimeTimelineEvent[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()

    getRealtimeSession(projectId, sessionId, controller.signal)
      .then((response) => setEvents(response.data.events))
      .catch((reason) => {
        if ((reason as Error)?.name !== 'AbortError') setFailed(true)
      })

    return () => controller.abort()
  }, [projectId, sessionId])

  if (failed) {
    return (
      <Text as='p' size='sm' colour='secondary'>
        {t('realtime.timelineFailed')}
      </Text>
    )
  }

  if (!events) {
    return (
      <Text as='p' size='sm' colour='secondary'>
        {t('common.loading')}
      </Text>
    )
  }

  if (events.length === 0) {
    return (
      <Text as='p' size='sm' colour='secondary'>
        {t('realtime.timelineEmpty')}
      </Text>
    )
  }

  return (
    <ol className='space-y-2 border-l border-gray-200 pl-4 dark:border-slate-700'>
      {events.map((event, index) => {
        const next = events[index + 1]
        const isEvent = event.type === 'custom_event'

        return (
          <li
            key={`${event.created}-${index}`}
            className='relative flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm'
          >
            <span
              aria-hidden='true'
              className={cn(
                'absolute top-1.5 -left-[21px] size-2.5 rounded-full',
                isEvent ? 'bg-amber-500' : 'bg-blue-500',
              )}
            />
            <span className='text-xs text-gray-500 tabular-nums dark:text-gray-400'>
              {formatClock(event.created, language)}
            </span>
            <span className='min-w-0 truncate text-gray-900 dark:text-gray-50'>
              {isEvent
                ? `${t('realtime.event')}: ${event.eventName || t('common.unknown')}`
                : event.pageTitle
                  ? `${event.pageTitle} (${event.page || '/'})`
                  : event.page || '/'}
            </span>
            {next ? (
              <span className='text-xs text-gray-500 dark:text-gray-400'>
                {formatDuration(event.created, next.created)}
              </span>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

const VisitorDetails = ({
  projectId,
  visitor,
  language,
}: {
  projectId: string
  visitor: RealtimeVisitor
  language: string
}) => {
  const { t } = useTranslation('common')
  const location = useLocation()
  const countryName = visitor.country
    ? countries.getName(visitor.country, language)
    : null

  const sessionParams = new URLSearchParams(location.search)
  sessionParams.set('tab', PROJECT_TABS.sessions)
  sessionParams.set('psid', visitor.sessionId)

  const fields: [string, string | null | undefined][] = [
    [t('realtime.country'), countryName],
    [t('realtime.region'), visitor.region],
    [t('realtime.city'), visitor.city],
    [t('realtime.device'), visitor.device],
    [t('realtime.browser'), visitor.browser],
    [t('realtime.os'), visitor.osName],
    [t('realtime.source'), visitor.source || t('realtime.direct')],
    [t('realtime.medium'), visitor.medium],
    [t('realtime.campaign'), visitor.campaign],
    [t('realtime.entryPage'), visitor.entryPage],
    [t('realtime.currentPage'), visitor.currentPage],
    [t('realtime.firstSeen'), formatClock(visitor.firstSeen, language)],
    [t('realtime.lastActive'), formatClock(visitor.lastSeen, language)],
    [
      t('realtime.sessionLength'),
      formatDuration(visitor.firstSeen, visitor.lastSeen),
    ],
    [t('realtime.sessionId'), visitor.sessionId],
    [t('realtime.profileId'), visitor.profile],
  ]

  return (
    <div className='space-y-4'>
      <dl className='grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3'>
        {fields
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className='min-w-0'>
              <dt className='text-xs text-gray-500 dark:text-gray-400'>
                {label}
              </dt>
              <dd className='truncate text-gray-900 dark:text-gray-50'>
                {value}
              </dd>
            </div>
          ))}
      </dl>

      <div>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <Text as='h4' size='sm' weight='semibold'>
            {t('realtime.timeline')}
          </Text>
          <Link
            className='text-xs font-medium text-blue-600 hover:underline dark:text-blue-400'
            to={{ search: sessionParams.toString() }}
          >
            {t('realtime.openSession')}
          </Link>
        </div>
        <VisitorTimeline
          projectId={projectId}
          sessionId={visitor.sessionId}
          language={language}
        />
      </div>
    </div>
  )
}

const FeedRow = memo(
  ({
    item,
    nowMs,
    language,
    ago,
  }: {
    item: RealtimeFeedItem
    nowMs: number
    language: string
    ago: (iso: string, nowMs: number) => string
  }) => {
    const { t } = useTranslation('common')
    const isEvent = item.type === 'custom_event'

    return (
      <li className='flex items-start gap-3 py-2'>
        <span
          className={cn(
            'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full',
            isEvent
              ? 'bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400'
              : 'bg-blue-100 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400',
          )}
        >
          {isEvent ? (
            <LightningIcon className='size-3.5' />
          ) : (
            <EyeIcon className='size-3.5' />
          )}
        </span>
        <div className='min-w-0 flex-1'>
          <p className='truncate text-sm text-gray-900 dark:text-gray-50'>
            {isEvent
              ? `${t('realtime.event')}: ${item.eventName || t('common.unknown')}`
              : item.page || '/'}
          </p>
          <div className='mt-0.5 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400'>
            <Location
              country={item.country}
              city={item.city}
              language={language}
            />
            <span aria-hidden='true'>·</span>
            <DeviceIcon device={item.device} className='size-3.5 shrink-0' />
            <span className='truncate'>{item.browser}</span>
          </div>
        </div>
        <span
          className='shrink-0 text-xs text-gray-500 tabular-nums dark:text-gray-400'
          title={formatClock(item.created, language)}
        >
          {ago(item.created, nowMs)}
        </span>
      </li>
    )
  },
)
FeedRow.displayName = 'FeedRow'

const RealtimeView = ({ projectId }: RealtimeViewProps) => {
  const {
    t,
    i18n: { language },
  } = useTranslation('common')
  const [data, setData] = useState<RealtimeData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [expanded, setExpanded] = useState<string | null>(null)
  const [showInactive, setShowInactive] = useState(true)
  const [filters, setFilters] = useState<RealtimeFilters>({})
  const [visitorLimit, setVisitorLimit] = useState(VISITORS_PAGE_SIZE)
  const ago = useRelativeTime(language, t('realtime.justNow'))

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | null = null

    const load = async () => {
      clearTimeout(timer)
      controller?.abort()
      controller = new AbortController()

      if (!document.hidden) {
        try {
          const response = await getRealtime(
            projectId,
            { ...filters, limit: visitorLimit },
            controller.signal,
          )
          if (cancelled) return
          setData(response.data)
          setError(null)
          setNowMs(Date.now())
        } catch (reason) {
          if (cancelled || (reason as Error)?.name === 'AbortError') return
          setError((reason as Error)?.message || t('realtime.loadFailed'))
        }
      }

      if (!cancelled) timer = setTimeout(load, REFRESH_INTERVAL_MS)
    }

    const onVisibilityChange = () => {
      if (!document.hidden) void load()
    }

    void load()
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      clearTimeout(timer)
      controller?.abort()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [projectId, filters, visitorLimit, t])

  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS)
    return () => clearInterval(interval)
  }, [])

  const toggleFilter = (key: RealtimeFilterKey, value: string) => {
    setExpanded(null)
    setFilters((current) => {
      const next = { ...current }
      if (next[key] === value) {
        delete next[key]
      } else {
        next[key] = value
      }
      return next
    })
  }

  const filterLabel = (key: RealtimeFilterKey, value: string) => {
    if (key === 'country') return countries.getName(value, language) || value
    if (key === 'source' && value === '') return t('realtime.direct')
    return value
  }

  const pageviews30 = useMemo(
    () => (data ? data.perMinute.reduce((sum, p) => sum + p.pageviews, 0) : 0),
    [data],
  )

  const visibleVisitors = useMemo(
    () =>
      (data?.visitors ?? []).filter(
        (visitor) => showInactive || visitor.isActive,
      ),
    [data, showInactive],
  )

  const mapData = useMemo<Entry[]>(
    () =>
      (data?.topCountries ?? []).map((row) => ({
        name: row.country,
        cc: row.country,
        count: Number(row.visitors),
      })),
    [data],
  )
  const mapTotal = useMemo(
    () => mapData.reduce((sum, row) => sum + row.count, 0),
    [mapData],
  )

  if (!data) {
    return error ? (
      <Alert variant='error' title={t('realtime.loadFailed')}>
        {error}
      </Alert>
    ) : (
      <Loader className='min-h-including-header items-start' />
    )
  }

  const empty = t('realtime.noData')
  const activeFilters = Object.entries(filters) as [RealtimeFilterKey, string][]

  return (
    <div className='space-y-4 pb-6'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex items-center gap-2'>
          <PulsatingCircle type='big' />
          <Text as='h2' size='xl' weight='bold'>
            {t('realtime.title')}
          </Text>
        </div>
        <Text as='p' size='xs' colour='secondary'>
          {error ? t('realtime.reconnecting') : t('realtime.autoRefresh')}
        </Text>
      </div>

      {activeFilters.length > 0 ? (
        <div className='flex flex-wrap items-center gap-2'>
          <Text as='span' size='sm' colour='secondary'>
            {t('realtime.filteredBy')}
          </Text>
          {activeFilters.map(([key, value]) => (
            <button
              key={key}
              type='button'
              onClick={() => toggleFilter(key, value)}
              className='inline-flex items-center gap-1 rounded-full bg-blue-100 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-200 dark:bg-blue-500/20 dark:text-blue-200 dark:hover:bg-blue-500/30'
            >
              <span>
                {t(`realtime.filter.${key}`)}: {filterLabel(key, value)}
              </span>
              <XIcon
                className='size-3'
                aria-label={t('realtime.removeFilter')}
              />
            </button>
          ))}
          <button
            type='button'
            onClick={() => setFilters({})}
            className='text-xs font-medium text-gray-600 hover:underline dark:text-gray-300'
          >
            {t('realtime.clearFilters')}
          </button>
        </div>
      ) : null}

      <div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
        <StatCard
          label={t('realtime.activeNow')}
          value={data.activeNow}
          accent
        />
        <StatCard label={t('realtime.last30')} value={data.last30} />
        <StatCard label={t('realtime.pageviews30')} value={pageviews30} />
      </div>

      <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        <MinuteChart data={data.perMinute} language={language} />
        <div className={cardClass}>
          <Text as='h3' size='sm' weight='semibold'>
            {t('realtime.map')}
          </Text>
          <div className='mt-3 h-64 overflow-hidden rounded-md'>
            <Suspense fallback={<MapLoader />}>
              <InteractiveMap
                data={mapData}
                total={mapTotal}
                showFullscreenToggle={false}
                onClick={(type, key) => {
                  if (type === 'cc' && /^[A-Za-z]{2}$/.test(key)) {
                    toggleFilter('country', key.toUpperCase())
                  }
                }}
              />
            </Suspense>
          </div>
        </div>
      </div>

      <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        <BreakdownCard
          title={t('realtime.topPages')}
          emptyLabel={empty}
          rows={data.topPages.map((row) => ({
            key: row.page,
            label: (
              <span className='block min-w-0'>
                <span className='block truncate'>
                  {row.pageTitle || row.page}
                </span>
                {row.pageTitle ? (
                  <span className='block truncate text-xs text-gray-500 dark:text-gray-400'>
                    {row.page}
                  </span>
                ) : null}
              </span>
            ),
            value: row.visitors,
            selected: filters.page === row.page,
            onSelect: () => toggleFilter('page', row.page),
          }))}
        />
        <BreakdownCard
          title={t('realtime.topEvents')}
          emptyLabel={empty}
          rows={data.topEvents.map((row) => ({
            key: row.name,
            label: (
              <span className='flex items-center gap-2'>
                <LightningIcon className='size-4 shrink-0 text-amber-500' />
                <span className='truncate'>{row.name}</span>
              </span>
            ),
            value: row.count,
            selected: filters.event === row.name,
            onSelect: () => toggleFilter('event', row.name),
          }))}
        />
        <BreakdownCard
          title={t('realtime.sources')}
          emptyLabel={empty}
          rows={data.topSources.map((row) => ({
            key: row.source || 'direct',
            label: row.source || t('realtime.direct'),
            value: row.visitors,
            selected: filters.source === row.source,
            onSelect: () => toggleFilter('source', row.source),
          }))}
        />
        <BreakdownCard
          title={t('realtime.countries')}
          emptyLabel={empty}
          rows={data.topCountries.slice(0, 10).map((row) => ({
            key: row.country,
            label: <Location country={row.country} language={language} />,
            value: row.visitors,
            selected: filters.country === row.country,
            onSelect: () => toggleFilter('country', row.country),
          }))}
        />
        <BreakdownCard
          title={t('realtime.cities')}
          emptyLabel={empty}
          rows={data.topCities.map((row) => ({
            key: `${row.city}-${row.country}`,
            label: (
              <Location
                country={row.country}
                city={row.city}
                language={language}
              />
            ),
            value: row.visitors,
          }))}
        />
        <BreakdownCard
          title={t('realtime.devices')}
          emptyLabel={empty}
          rows={data.devices.map((row) => ({
            key: row.device,
            label: (
              <span className='flex items-center gap-2 capitalize'>
                <DeviceIcon device={row.device} className='size-4' />
                {row.device}
              </span>
            ),
            value: row.visitors,
            selected: filters.device === row.device,
            onSelect: () => toggleFilter('device', row.device),
          }))}
        />
        <BreakdownCard
          title={t('realtime.mediums')}
          emptyLabel={empty}
          rows={data.topMediums.map((row) => ({
            key: row.medium,
            label: row.medium,
            value: row.visitors,
            selected: filters.medium === row.medium,
            onSelect: () => toggleFilter('medium', row.medium),
          }))}
        />
        <BreakdownCard
          title={t('realtime.campaigns')}
          emptyLabel={empty}
          rows={data.topCampaigns.map((row) => ({
            key: row.campaign,
            label: row.campaign,
            value: row.visitors,
            selected: filters.campaign === row.campaign,
            onSelect: () => toggleFilter('campaign', row.campaign),
          }))}
        />
      </div>

      <div className='grid grid-cols-1 gap-4 xl:grid-cols-3'>
        <div className={cn(cardClass, 'xl:col-span-2')}>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Text as='h3' size='sm' weight='semibold'>
              {t('realtime.visitors')} ({visibleVisitors.length}
              {data.hasMoreVisitors ? `/${data.last30}` : ''})
            </Text>
            <label className='flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-300'>
              <input
                type='checkbox'
                checked={showInactive}
                onChange={(event) => setShowInactive(event.target.checked)}
              />
              {t('realtime.showRecent')}
            </label>
          </div>

          {visibleVisitors.length === 0 ? (
            <Text as='p' size='sm' colour='secondary' className='mt-3'>
              {t('realtime.noVisitors')}
            </Text>
          ) : (
            <div className='mt-3 overflow-x-auto'>
              <table className='min-w-full text-left text-sm'>
                <thead className='text-xs text-gray-500 dark:text-gray-400'>
                  <tr>
                    <th className='py-2 pr-3 font-medium'>
                      {t('realtime.visitor')}
                    </th>
                    <th className='px-3 py-2 font-medium'>
                      {t('realtime.source')}
                    </th>
                    <th className='px-3 py-2 font-medium'>
                      {t('realtime.currentPage')}
                    </th>
                    <th className='px-3 py-2 text-right font-medium'>
                      {t('realtime.views')}
                    </th>
                    <th className='px-3 py-2 text-right font-medium'>
                      {t('realtime.events')}
                    </th>
                    <th className='px-3 py-2 font-medium'>
                      {t('realtime.lastActive')}
                    </th>
                    <th className='w-6'>
                      <span className='sr-only'>{t('realtime.details')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-gray-100 dark:divide-slate-800'>
                  {visibleVisitors.map((visitor) => {
                    const isOpen = expanded === visitor.sessionId
                    return (
                      <React.Fragment key={visitor.sessionId}>
                        <tr
                          className='cursor-pointer text-gray-900 hover:bg-gray-50 dark:text-gray-50 dark:hover:bg-slate-800/50'
                          onClick={() =>
                            setExpanded(isOpen ? null : visitor.sessionId)
                          }
                        >
                          <td className='max-w-[220px] py-2 pr-3'>
                            <div className='flex items-center gap-2'>
                              <span
                                className={cn(
                                  'size-2 shrink-0 rounded-full',
                                  visitor.isActive
                                    ? 'bg-green-500'
                                    : 'bg-gray-300 dark:bg-slate-600',
                                )}
                                title={
                                  visitor.isActive
                                    ? t('realtime.activeBadge')
                                    : t('realtime.inactiveBadge')
                                }
                              >
                                <span className='sr-only'>
                                  {visitor.isActive
                                    ? t('realtime.activeBadge')
                                    : t('realtime.inactiveBadge')}
                                </span>
                              </span>
                              <div className='min-w-0'>
                                <Location
                                  country={visitor.country}
                                  city={visitor.city}
                                  region={visitor.region}
                                  language={language}
                                />
                                <div className='mt-0.5 flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400'>
                                  <DeviceIcon
                                    device={visitor.device}
                                    className='size-3.5 shrink-0'
                                  />
                                  <span className='truncate'>
                                    {[visitor.browser, visitor.osName]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className='max-w-[140px] truncate px-3 py-2'>
                            {visitor.source || t('realtime.direct')}
                          </td>
                          <td
                            className='max-w-[200px] truncate px-3 py-2'
                            title={visitor.currentTitle || undefined}
                          >
                            {visitor.currentPage || '—'}
                          </td>
                          <td className='px-3 py-2 text-right tabular-nums'>
                            {visitor.pageviews}
                          </td>
                          <td className='px-3 py-2 text-right tabular-nums'>
                            {visitor.events}
                          </td>
                          <td
                            className='px-3 py-2 whitespace-nowrap text-gray-500 tabular-nums dark:text-gray-400'
                            title={formatClock(visitor.lastSeen, language)}
                          >
                            {ago(visitor.lastSeen, nowMs)}
                          </td>
                          <td className='py-2 pr-1 text-gray-400'>
                            <button
                              type='button'
                              aria-label={t('realtime.details')}
                              aria-expanded={isOpen}
                              className='rounded-sm p-0.5 hover:text-gray-600 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-hidden dark:hover:text-gray-200'
                              onClick={(event) => {
                                event.stopPropagation()
                                setExpanded(isOpen ? null : visitor.sessionId)
                              }}
                            >
                              <CaretDownIcon
                                className={cn(
                                  'size-4 transition-transform',
                                  isOpen && 'rotate-180',
                                )}
                              />
                            </button>
                          </td>
                        </tr>
                        {isOpen ? (
                          <tr className='bg-gray-50 dark:bg-slate-800/30'>
                            <td colSpan={7} className='px-3 py-3'>
                              <VisitorDetails
                                projectId={projectId}
                                visitor={visitor}
                                language={language}
                              />
                            </td>
                          </tr>
                        ) : null}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {data.hasMoreVisitors && visitorLimit < VISITORS_MAX ? (
            <div className='mt-3 flex justify-center'>
              <button
                type='button'
                onClick={() =>
                  setVisitorLimit((limit) =>
                    Math.min(limit + VISITORS_PAGE_SIZE, VISITORS_MAX),
                  )
                }
                className='rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-slate-700 dark:text-gray-200 dark:hover:bg-slate-800'
              >
                {t('realtime.showMore')}
              </button>
            </div>
          ) : null}
          {data.hasMoreVisitors && visitorLimit >= VISITORS_MAX ? (
            <Text as='p' size='xs' colour='secondary' className='mt-3'>
              {t('realtime.limitReached', { count: VISITORS_MAX })}
            </Text>
          ) : null}
        </div>

        <div className={cardClass}>
          <Text as='h3' size='sm' weight='semibold'>
            {t('realtime.liveActivity')}
          </Text>
          {data.feed.length === 0 ? (
            <Text as='p' size='sm' colour='secondary' className='mt-3'>
              {t('realtime.noActivity')}
            </Text>
          ) : (
            <ul className='mt-2 max-h-[32rem] divide-y divide-gray-100 overflow-y-auto dark:divide-slate-800'>
              {data.feed.map((item) => (
                <FeedRow
                  key={`${item.sessionId}-${item.created}-${item.page}-${item.eventName}`}
                  item={item}
                  nowMs={nowMs}
                  language={language}
                  ago={ago}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

export default RealtimeView
