/**
 * Host half of permanent conversation deletion.
 *
 * The shipped host has archive and unarchive operations but no session-delete
 * API. This plugin adds one owner-only RPC operation that:
 *   1. resolves the target and its persisted/live subagent descendants;
 *   2. stops associated work through the existing workspace/session-stop providers;
 *   3. tears down live Agent lifecycles so their write handles close and sessions leave the registries;
 *   4. removes the persisted session directories, projection-cache rows, and search-index rows;
 *   5. removes workspace membership, archive, and pin records; and
 *   6. notifies connected clients that the conversations are gone.
 */

import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

const DELETE_ROUTE = '/api/conversation-delete/delete'
const EFFECT_META = Symbol.for('cordis.effect')

export const name = 'conversation-delete'
export const inject = ['connection', 'sessionPersistence', 'sessions', 'agents']

class ConversationDeleteError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ConversationDeleteError'
    this.code = code
  }
}

function failure(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

function formatError(error) {
  return error instanceof Error ? error.stack ?? error.message : String(error)
}

async function safeStat(persistence, sessionId) {
  try {
    return await persistence.stat(sessionId)
  } catch (error) {
    if (error?.name === 'SessionPersistenceNotFoundError' || error?.code === 'SESSION_PERSISTENCE_NOT_FOUND') {
      return undefined
    }
    throw error
  }
}

/**
 * Find the Cordis effect disposers that own a live agent's lifecycle.
 * The installed agent loop labels its composite lifecycle effect
 * `agentLoop.lifecycle(<sessionId>)` on the creating fiber and its nested
 * scope teardown `agentLoop.scope(<sessionId>)`. Disposing that effect runs
 * the same cancel -> idle -> close write handle -> detach session/agent path
 * as an AgentHandle disposer.
 */
function findLifecycleEffects(ctx, sessionId) {
  const lifecycleLabel = `agentLoop.lifecycle(${sessionId})`
  const scopeLabel = `agentLoop.scope(${sessionId})`
  const lifecycle = []
  const scopes = []
  const seen = new Set()
  const visit = (fiber) => {
    const disposables = fiber?._disposables
    if (!disposables) return
    for (const disposable of disposables) {
      if (seen.has(disposable)) continue
      seen.add(disposable)
      const meta = disposable?.[EFFECT_META]
      if (meta?.label === lifecycleLabel) lifecycle.push(disposable)
      else if (meta?.label === scopeLabel) scopes.push(disposable)
    }
  }
  visit(ctx.root?.fiber)
  for (const runtime of ctx.registry.values()) {
    for (const fiber of runtime.fibers) visit(fiber)
  }
  return lifecycle.length > 0 ? lifecycle : scopes
}

function collectSessionIds(headers, targetSessionId) {
  const ids = new Set([targetSessionId])
  let changed = true
  while (changed) {
    changed = false
    for (const [id, header] of headers) {
      if (ids.has(id)) continue
      if (header.origin !== 'subagent') continue
      if (header.parentSession === undefined || !ids.has(header.parentSession)) continue
      ids.add(id)
      changed = true
    }
  }
  const depthOf = (id) => {
    let depth = 0
    let cursor = id
    const seen = new Set()
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor)
      const header = headers.get(cursor)
      if (header?.origin !== 'subagent' || header.parentSession === undefined) break
      depth += 1
      cursor = header.parentSession
    }
    return depth
  }
  return [...ids].sort((left, right) => depthOf(right) - depthOf(left) || left.localeCompare(right))
}

async function performDelete(ctx, targetSessionId, options = {}) {
  if (options.signal?.aborted) {
    throw new ConversationDeleteError('conversation-delete/cancelled', 'conversation deletion was cancelled')
  }
  const persistence = ctx.sessionPersistence
  const sessions = ctx.sessions
  const agents = ctx.agents

  const headers = new Map()
  for (const snapshot of await persistence.list()) headers.set(snapshot.header.id, snapshot.header)
  for (const session of sessions.list()) headers.set(session.id, session.header)
  for (const agent of agents.list()) headers.set(agent.session.id, agent.session.header)

  if (!headers.has(targetSessionId)) {
    const snapshot = await safeStat(persistence, targetSessionId)
    if (snapshot === undefined) {
      return { targetSessionId, deletedSessionIds: [], notFound: true }
    }
    headers.set(targetSessionId, snapshot.header)
  }

  const orderedIds = collectSessionIds(headers, targetSessionId)
  const isLive = id => agents.get(id) !== undefined || sessions.get(id) !== undefined

  // Refuse unsupported storage layouts before changing any live state.
  for (const id of orderedIds) {
    const snapshot = await safeStat(persistence, id)
    if (snapshot?.location !== undefined && snapshot.location.kind !== 'jsonl') {
      throw new ConversationDeleteError(
        'conversation-delete/unsupported-storage',
        `cannot permanently delete session "${id}": storage backend "${snapshot.location.kind}" is not supported`,
      )
    }
  }

  // Ensure every live agent has a discoverable lifecycle disposer before stopping anything.
  const liveIds = orderedIds.filter(isLive)
  for (const id of liveIds) {
    if (findLifecycleEffects(ctx, id).length === 0) {
      throw new ConversationDeleteError(
        'conversation-delete/session-active',
        `cannot stop the running conversation "${id}"`,
      )
    }
  }

  // Stop turns, subagents, jobs, and scheduled tasks owned by each session.
  for (const id of orderedIds) {
    try {
      await ctx.parallel('workspace/session-stop', { sessionId: id })
    } catch (error) {
      ctx.logger?.warn?.(`conversation-delete: stopping session "${id}" reported failures: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Tear down live agents: children first, then their parent.
  for (const id of orderedIds) {
    if (!isLive(id)) continue
    const disposers = findLifecycleEffects(ctx, id)
    if (disposers.length === 0) {
      throw new ConversationDeleteError(
        'conversation-delete/session-active',
        `cannot stop the running conversation "${id}"`,
      )
    }
    for (const dispose of disposers) await dispose()
    if (isLive(id)) {
      throw new ConversationDeleteError(
        'conversation-delete/session-active',
        `conversation "${id}" is still live after its lifecycle teardown`,
      )
    }
  }

  // Delete materialized session directories (all format generations live inside one session directory).
  for (const id of orderedIds) {
    const snapshot = await safeStat(persistence, id)
    const location = snapshot?.location
    if (location === undefined) continue
    if (location.kind !== 'jsonl') {
      throw new ConversationDeleteError(
        'conversation-delete/unsupported-storage',
        `cannot permanently delete session "${id}": storage backend "${location.kind}" is not supported`,
      )
    }
    const filePath = location.path
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new ConversationDeleteError('conversation-delete/storage-failed', `session "${id}" has no stored artifact path`)
    }
    const sessionDirectory = dirname(filePath)
    if (sessionDirectory === filePath || basename(sessionDirectory).length === 0) {
      throw new ConversationDeleteError('conversation-delete/storage-failed', `session "${id}" resolved an invalid artifact directory`)
    }
    await rm(sessionDirectory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }

  // Remove workspace membership, archive, and pin records.
  const workspaceRegistry = ctx.get('workspaceRegistry')
  if (workspaceRegistry !== undefined) {
    for (const id of orderedIds) {
      try {
        await workspaceRegistry.unarchiveSession(id)
      } catch (error) {
        ctx.logger?.warn?.(`conversation-delete: unarchive cleanup for "${id}" failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      try {
        await workspaceRegistry.unpinSession(id)
      } catch (error) {
        ctx.logger?.warn?.(`conversation-delete: unpin cleanup for "${id}" failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      for (const workspace of workspaceRegistry.list()) {
        try {
          await workspace.detachSession(id)
        } catch (error) {
          ctx.logger?.warn?.(`conversation-delete: workspace detach cleanup for "${id}" failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  // Remove every remaining schedule row targeted at a deleted conversation,
  // including paused and ended rows that workspace/session-stop leaves behind.
  const schedule = ctx.get('schedule')
  if (schedule !== undefined && typeof schedule.catalog === 'function' && typeof schedule.edit === 'function') {
    try {
      const entries = await schedule.catalog()
      for (const entry of entries) {
        if (entry?.target?.kind !== 'session' || !orderedIds.includes(entry.target.sessionId)) continue
        try {
          await schedule.edit({ id: entry.id, action: 'delete' })
        } catch (error) {
          ctx.logger?.warn?.(`conversation-delete: schedule cleanup for "${entry.id}" failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      ctx.logger?.warn?.(`conversation-delete: schedule catalog cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Remove persisted projection-cache rows from memory and disk.
  const cacheDomain = ctx.get('storageDomain')?.get('session_projcache')
  if (cacheDomain !== undefined) {
    try {
      await cacheDomain.table('sessions').deleteMany(orderedIds)
    } catch (error) {
      ctx.logger?.warn?.(`conversation-delete: projection cache cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Trigger the search engine's public reconciliation so its SQLite/FTS rows
  // and generation state drop the deleted sessions immediately.
  const sessionQuery = ctx.get('sessionQuery')
  if (sessionQuery !== undefined && typeof sessionQuery.searchSessions === 'function') {
    try {
      await sessionQuery.searchSessions({ query: `conversation-delete-${randomUUID()}`, limit: 1 })
    } catch (error) {
      if (error?.code !== 'SESSION_QUERY_SEARCH_DISABLED') {
        ctx.logger?.warn?.(`conversation-delete: search index cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  // Notify connected clients after live teardown and storage cleanup have
  // completed. Live teardown also emitted removals through session/disposed;
  // repeating a removal is harmless and covers cold-only sessions.
  for (const id of orderedIds) {
    try {
      ctx.emit('api-session/removed', id)
    } catch (error) {
      ctx.logger?.warn?.(`conversation-delete: removal notification for "${id}" failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { targetSessionId, deletedSessionIds: orderedIds }
}

export function apply(ctx) {
  let tail = Promise.resolve()
  const enqueue = (operation) => {
    const result = tail.then(operation, operation)
    tail = result.then(() => undefined, () => undefined)
    return result
  }
  const deleteSession = (sessionId, options = {}) => enqueue(() => performDelete(ctx, sessionId, options))

  ctx.provide('conversationDelete', { deleteSession })

  ctx.effect(() => ctx.connection.fetch.register({
    path: DELETE_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let payload
      try {
        payload = await request.json()
      } catch {
        return Response.json(
          failure('conversation-delete/invalid-request', 'request body must be JSON'),
          { status: 400 },
        )
      }
      const sessionId = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? payload.sessionId
        : undefined
      if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.length > 512 || sessionId.includes('\0')) {
        return Response.json(
          failure('conversation-delete/invalid-request', 'sessionId must be a non-empty string'),
          { status: 400 },
        )
      }
      try {
        return Response.json({ ok: true, value: await deleteSession(sessionId) })
      } catch (error) {
        ctx.logger?.warn?.(`conversation-delete: failed to delete "${sessionId}": ${formatError(error)}`)
        return Response.json(
          failure(
            error instanceof ConversationDeleteError ? error.code : 'conversation-delete/failed',
            error instanceof Error ? error.message : String(error),
          ),
          { status: error instanceof ConversationDeleteError && error.code === 'conversation-delete/session-active' ? 409 : 500 },
        )
      }
    },
  }), 'conversation-delete: delete route')
}
