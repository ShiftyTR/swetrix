import {
  data,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from 'react-router'
import { serverFetch } from '~/api/api.server'
import {
  createHeadersWithCookies,
  redirectIfNotAuthenticated,
} from '~/utils/session.server'

const respond = (result: Awaited<ReturnType<typeof serverFetch>>) => {
  const headers = createHeadersWithCookies(result.cookies)
  headers.set('Cache-Control', 'no-store')
  return data(result.error ? { error: result.error } : result.data, {
    status: result.status,
    headers,
  })
}

export async function loader({ request }: LoaderFunctionArgs) {
  redirectIfNotAuthenticated(request)
  return respond(await serverFetch(request, 'ai-settings'))
}

export async function action({ request }: ActionFunctionArgs) {
  redirectIfNotAuthenticated(request)
  const origin = request.headers.get('origin')
  const fetchSite = request.headers.get('sec-fetch-site')
  if (
    fetchSite === 'cross-site' ||
    (fetchSite !== 'same-origin' &&
      origin &&
      origin !== new URL(request.url).origin) ||
    !request.headers.get('content-type')?.startsWith('application/json')
  ) {
    return data(
      { error: 'Invalid request origin or content type' },
      { status: 403 },
    )
  }

  let body: { operation?: string; input?: Record<string, unknown> } | null
  try {
    body = await request.json()
  } catch {
    return data({ error: 'Invalid request' }, { status: 400 })
  }

  if (body?.operation === 'test') {
    return respond(
      await serverFetch(request, 'ai-settings/test', {
        method: 'POST',
        body: {},
      }),
    )
  }

  if (body?.operation === 'save' && body.input) {
    return respond(
      await serverFetch(request, 'ai-settings', {
        method: 'PUT',
        body: body.input,
      }),
    )
  }

  return data({ error: 'Invalid request' }, { status: 400 })
}
