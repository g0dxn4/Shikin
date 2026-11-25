/** Direct access to the e2e data server for owned synthetic fixtures and persisted-state checks. */

const BRIDGE_TOKEN = process.env.SHIKIN_DATA_SERVER_BRIDGE_TOKEN || 'shikin-e2e-bridge-token'

function dataServerUrl() {
  const configuredUrl = process.env.VITE_DATA_SERVER_URL || process.env.SHIKIN_DATA_SERVER_URL
  if (configuredUrl) return configuredUrl.replace(/\/+$/, '')
  return `http://localhost:${process.env.SHIKIN_DATA_SERVER_PORT || '1480'}`
}

async function dbRequest<T>(
  route: 'query' | 'execute',
  sql: string,
  params: unknown[] = []
): Promise<T> {
  const response = await fetch(`${dataServerUrl()}/api/db/${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: process.env.SHIKIN_E2E_ORIGIN || 'http://localhost:1420',
      'X-Shikin-Bridge': BRIDGE_TOKEN,
    },
    body: JSON.stringify({ sql, params }),
  })
  if (!response.ok) {
    throw new Error(`E2E database ${route} failed (${response.status}): ${await response.text()}`)
  }
  return response.json() as Promise<T>
}

export async function queryE2eSql<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  return dbRequest<T[]>('query', sql, params)
}

export async function executeE2eSql(sql: string, params: unknown[] = []): Promise<void> {
  await dbRequest('execute', sql, params)
}
